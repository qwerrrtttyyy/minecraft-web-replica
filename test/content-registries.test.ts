/**
 * 内容注册表（配方 / 熔炼 / 燃料 / 食物 / 可燃表）回归。
 *
 * 覆盖 P1a「三个数据表的运行时注册口」：
 * a. 配方重复 id 抛错 / 显式 override / 覆盖后匹配到新配方
 * b. 配方优先级：同形状两条，高 priority 先命中
 * c. JEI 索引可重建：注册后重建能按产物与材料搜到
 * d. 熔炼：mod 材料进白名单；存档里的未注册材料降级为空槽且其余内容完好
 * e. 数值：注册新食物后 survival 能取到；未注册食物取不到且不抛异常
 * f. 确定性：同一组注册顺序跑两次结果一致
 * g. 注册口权限：五个写入口在未声明权限时抛错、声明后成功
 *
 * 本文件内的注册会污染共享注册表，因此一律用 `test:` 前缀的独立键，
 * 且不覆盖任何内置条目（避免影响同进程内的其它断言）。
 */
import { describe, expect, it } from 'vitest';
import { type APIDeps, createCraftAPI } from '../src/api/CraftAPI';
import { createRegistry, type RegistryEntry } from '../src/core/registry';
import { flammableChanceOf, flammableRegistry, foodRegistry, foodValueOf } from '../src/core/tuning';
import { matchRecipe, type Recipe, recipeRegistry } from '../src/player/crafting';
import { JEIIndex } from '../src/player/jei';
import { filterFurnaceSaves, fuelRegistry, isKnownMaterial, Smelting, smeltRegistry } from '../src/player/smelting';
import { SurvivalState } from '../src/player/survival';
import { normalizeSave, sanitizeFurnaceSlots } from '../src/save/save';
import { EventService } from '../src/services/events/index';
import { scopeAPI } from '../src/services/plugins/PluginService';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

/** 一条最小无序配方：单材料 → 单产物 */
const shapeless = (id: string, input: string, output: string, priority?: number): Recipe => ({
  id,
  label: id,
  shapeless: [input],
  result: { material: output, count: 1 },
  ...(priority === undefined ? {} : { priority }),
});

const one = (material: string) => [material];

describe('配方注册表', () => {
  it('重复 id 抛错并报出冲突的两个来源，{ override: true } 才允许覆盖', () => {
    recipeRegistry.register(shapeless('test:dup', 'item:test_dust', 'item:test_first'), { source: 'mod_a' });
    let message = '';
    try {
      recipeRegistry.register(shapeless('test:dup', 'item:test_dust', 'item:test_second'), { source: 'mod_b' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('test:dup');
    expect(message).toContain('mod_a');
    expect(message).toContain('mod_b');
    expect(message).toContain('override');
    // 抛错后原条目不变
    expect(matchRecipe(one('item:test_dust'), 1)?.result.material).toBe('item:test_first');

    recipeRegistry.register(shapeless('test:dup', 'item:test_dust', 'item:test_second'), {
      override: true,
      source: 'mod_b',
    });
    expect(matchRecipe(one('item:test_dust'), 1)?.result.material).toBe('item:test_second');
    expect(recipeRegistry.size).toBeGreaterThan(0);
  });

  it('优先级高的配方先命中（matchRecipe 遍历排序视图）', () => {
    recipeRegistry.register(shapeless('test:low', 'item:test_powder', 'item:low_out'));
    recipeRegistry.register(shapeless('test:high', 'item:test_powder', 'item:high_out', 5));
    expect(matchRecipe(one('item:test_powder'), 1)?.recipe.id).toBe('test:high');
    expect(matchRecipe(one('item:test_powder'), 1)?.result.material).toBe('item:high_out');
  });

  it('同优先级按注册顺序命中（不依赖 Map 迭代顺序）', () => {
    recipeRegistry.register(shapeless('test:order_a', 'item:test_order', 'item:order_a_out'));
    recipeRegistry.register(shapeless('test:order_b', 'item:test_order', 'item:order_b_out'));
    expect(matchRecipe(one('item:test_order'), 1)?.recipe.id).toBe('test:order_a');
  });
});

describe('JEI 索引重建', () => {
  it('注册新配方后 rebuild 能按产物与材料搜到', () => {
    const index = new JEIIndex();
    expect(index.recipesFor('item:test_jei_out')).toHaveLength(0);

    recipeRegistry.register({
      id: 'test:jei_recipe',
      label: '测试配方',
      shapeless: ['item:test_jei_in'],
      result: { material: 'item:test_jei_out', count: 1 },
    });

    // 旧索引仍是旧快照
    expect(index.recipesFor('item:test_jei_out')).toHaveLength(0);
    index.rebuild();
    expect(index.recipesFor('item:test_jei_out').map((v) => v.id)).toContain('test:jei_recipe');
    expect(index.usesFor('item:test_jei_in').map((v) => v.id)).toContain('test:jei_recipe');
    expect(index.keys).toContain('item:test_jei_out');
    // 重建后仍保持有序去重
    expect(index.keys).toEqual([...index.keys].sort());
    // 新建索引直接吃到注册表当前状态
    expect(new JEIIndex().recipesFor('item:test_jei_out').map((v) => v.id)).toContain('test:jei_recipe');
  });
});

describe('熔炼 / 燃料注册表与存档降级', () => {
  it('mod 材料注册后进入白名单，未注册材料仍为 false', () => {
    expect(isKnownMaterial('test:mod_ore')).toBe(false);
    smeltRegistry.register({ id: 'test:mod_ore', output: 'item:mod_ingot' }, { source: 'mod' });
    fuelRegistry.register({ id: 'item:mod_fuel', units: 4 }, { source: 'mod' });
    expect(isKnownMaterial('test:mod_ore')).toBe(true);
    expect(isKnownMaterial('item:mod_ingot')).toBe(true);
    expect(isKnownMaterial('item:mod_fuel')).toBe(true);
    expect(isKnownMaterial('test:never_registered')).toBe(false);
  });

  it('存档里的未注册材料降级为空槽，其余内容完好并留下警告', () => {
    const save = {
      version: 3,
      palette: ['stone'],
      seed: 12345,
      mode: 'survival',
      edits: [['1,2,3', 0]],
      player: { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, fly: false },
      survival: {
        health: 20,
        hunger: 20,
        saturation: 20,
        breath: 15,
        inventory: [['i:apple', 2]],
        spawn: { x: 1, y: 2, z: 3 },
      },
      dayTime: 0.32,
      hotbar: Array.from({ length: 9 }, () => null),
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      furnaces: {
        v: 1 as const,
        cells: [
          {
            pos: [1, 2, 3] as [number, number, number],
            input: ['test:missing_ore', 3] as [string, number],
            fuel: ['coal', 2] as [string, number],
            output: ['item:mod_ingot', 1] as [string, number],
            burn: 12.5,
            burnMax: 80,
            progress: 4.2,
          },
        ],
      },
      savedAt: 1700000000000,
    };

    // 载档只做结构校验：材料原样保留（此刻 mod 还没注册，不能判未知）
    const out = normalizeSave(save);
    expect(out).not.toBeNull();
    expect(out!.furnaces!.cells[0].input).toEqual(['test:missing_ore', 3]);

    // 注册完成后才降级
    const warnings: string[] = [];
    expect(sanitizeFurnaceSlots(out!.furnaces!, warnings)).toBe(1);
    const cell = out!.furnaces!.cells[0];
    // 未注册材料 → 空槽（不是整档判坏）
    expect(cell.input).toBeNull();
    // 已注册的燃料 / 产物与进度原样保留
    expect(cell.fuel).toEqual(['coal', 2]);
    expect(cell.output).toEqual(['item:mod_ingot', 1]);
    expect(cell.progress).toBe(4.2);
    // 存档其余部分完好
    expect(out!.seed).toBe(12345);
    expect(out!.edits).toEqual([['1,2,3', 0]]);
    expect(out!.survival.inventory).toEqual([['i:apple', 2]]);
    // 降级留下可诊断的痕迹
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('test:missing_ore');
    expect(warnings[0]).toContain('input');
  });
});

describe('载档时序：熔炉材料降级推迟到注册之后', () => {
  it('载档先 restore、注册后降级：mod 熔炉内容原样保留', () => {
    const smelting = new Smelting();
    // 1) 载档：restore 不校验材料（此时 registry 里还没有 mod 条目）
    smelting.restore([
      {
        pos: [1, 2, 3],
        input: ['test:boot_ore', 2],
        fuel: ['coal', 1],
        output: ['item:boot_ingot', 1],
        burn: 5,
        burnMax: 80,
        progress: 3,
      },
    ]);
    expect(isKnownMaterial('test:boot_ore')).toBe(false);

    // 2) 插件 / mod 注册
    smeltRegistry.register({ id: 'test:boot_ore', output: 'item:boot_ingot' }, { source: 'mod' });

    // 3) 注册完成后才跑降级：一个槽都不该被清
    const warnings: string[] = [];
    expect(smelting.degradeUnknownSlots(warnings)).toBe(0);
    expect(warnings).toHaveLength(0);
    const cell = smelting.cell(1, 2, 3);
    expect(cell.input).toEqual({ material: 'test:boot_ore', count: 2 });
    expect(cell.fuel).toEqual({ material: 'coal', count: 1 });
    expect(cell.output).toEqual({ material: 'item:boot_ingot', count: 1 });
    expect(cell.progress).toBe(3);
  });

  it('载档恢复按存档差分过滤：不依赖尚未生成的区块，也不误丢插件放的炉子', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const furnaceId = reg.byNameGet('furnace')!.id;
    const stoneId = reg.byNameGet('stone')!.id;
    const cell = (x: number, y: number, z: number) => ({
      pos: [x, y, z] as [number, number, number],
      input: ['coal', 1] as [string, number],
      fuel: null,
      output: null,
      burn: 0,
      burnMax: 0,
      progress: 0,
    });
    const cells = [cell(1, 2, 3), cell(4, 5, 6), cell(7, 8, 9)];
    // 1,2,3 差分仍是熔炉；4,5,6 被改成了石头；7,8,9 没有差分（插件 decorate 放的）
    const edits = new Map<string, number>([
      ['1,2,3', furnaceId],
      ['4,5,6', stoneId],
    ]);
    expect(filterFurnaceSaves(cells, edits, furnaceId).map((c) => c.pos.join(','))).toEqual(['1,2,3', '7,8,9']);
  });

  it('完整开机顺序：过滤 → restore → 注册 → 降级，mod 材料原样保留', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const furnaceId = reg.byNameGet('furnace')!.id;
    const saves = [
      {
        pos: [2, 30, 2] as [number, number, number],
        input: ['test:boot_ore2', 4] as [string, number],
        fuel: ['coal', 2] as [string, number],
        output: ['item:boot_ingot2', 3] as [string, number],
        burn: 40,
        burnMax: 80,
        progress: 6,
      },
    ];
    const kept = filterFurnaceSaves(saves, new Map([['2,30,2', furnaceId]]), furnaceId);
    const smelting = new Smelting();
    smelting.restore(kept);
    smeltRegistry.register({ id: 'test:boot_ore2', output: 'item:boot_ingot2' }, { source: 'mod' });
    const warnings: string[] = [];
    expect(smelting.degradeUnknownSlots(warnings)).toBe(0);
    expect(warnings).toHaveLength(0);
    expect(smelting.cell(2, 30, 2)).toMatchObject({
      input: { material: 'test:boot_ore2', count: 4 },
      fuel: { material: 'coal', count: 2 },
      output: { material: 'item:boot_ingot2', count: 3 },
      progress: 6,
    });
  });

  it('真正未注册的材料在注册完成后仍降级为空槽', () => {
    const smelting = new Smelting();
    smelting.restore([
      {
        pos: [4, 5, 6],
        input: ['test:absent_ore', 1],
        fuel: ['coal', 1],
        output: ['item:absent_ingot', 1],
        burn: 0,
        burnMax: 0,
        progress: 0,
      },
    ]);
    const warnings: string[] = [];
    // 输入与产物都不认识，燃料认识
    expect(smelting.degradeUnknownSlots(warnings)).toBe(2);
    const cell = smelting.cell(4, 5, 6);
    expect(cell.input).toBeNull();
    expect(cell.output).toBeNull();
    expect(cell.fuel).toEqual({ material: 'coal', count: 1 });
    expect(warnings).toHaveLength(2);
  });
});

describe('注册口权限裁剪', () => {
  /** 真实门面 + 桩依赖：只用到 rebuildContentIndex，其余成员不会被触碰 */
  const makeApi = () => {
    let rebuilds = 0;
    const api = createCraftAPI({
      rebuildContentIndex: () => {
        rebuilds++;
      },
    } as unknown as APIDeps);
    return { api, rebuilds: () => rebuilds };
  };

  it('未声明权限时五个注册口都抛权限错误，且注册表不被写入', () => {
    const scoped = scopeAPI(makeApi().api, []);
    expect(() => scoped.registerRecipe(shapeless('test:perm_recipe', 'item:perm', 'item:perm_out'))).toThrow(
      /缺少权限 recipes:register/,
    );
    expect(() => scoped.registerSmelt({ id: 'test:perm_ore', output: 'item:perm_ingot' })).toThrow(
      /缺少权限 recipes:register/,
    );
    expect(() => scoped.registerFuel({ id: 'item:perm_fuel', units: 1 })).toThrow(/缺少权限 recipes:register/);
    expect(() => scoped.registerFood({ id: 'test:perm_food', food: 1, saturation: 0.6 })).toThrow(
      /缺少权限 tuning:register/,
    );
    expect(() => scoped.registerFlammable({ id: 'test:perm_block', chance: 0.5 })).toThrow(/缺少权限 tuning:register/);
    expect(recipeRegistry.has('test:perm_recipe')).toBe(false);
    expect(smeltRegistry.has('test:perm_ore')).toBe(false);
    expect(fuelRegistry.has('item:perm_fuel')).toBe(false);
    expect(foodRegistry.has('test:perm_food')).toBe(false);
    expect(flammableRegistry.has('test:perm_block')).toBe(false);
  });

  it('声明权限后五个注册口都成功，并逐个触发内容索引重建', () => {
    const { api, rebuilds } = makeApi();
    const recipes = scopeAPI(api, ['recipes:register']);
    const tuning = scopeAPI(api, ['tuning:register']);
    expect(() => recipes.registerRecipe(shapeless('test:perm_recipe', 'item:perm', 'item:perm_out'))).not.toThrow();
    expect(() => recipes.registerSmelt({ id: 'test:perm_ore', output: 'item:perm_ingot' })).not.toThrow();
    expect(() => recipes.registerFuel({ id: 'item:perm_fuel', units: 1 })).not.toThrow();
    expect(() => tuning.registerFood({ id: 'test:perm_food', food: 1, saturation: 0.6 })).not.toThrow();
    expect(() => tuning.registerFlammable({ id: 'test:perm_block', chance: 0.5 })).not.toThrow();
    expect(recipeRegistry.has('test:perm_recipe')).toBe(true);
    expect(smeltRegistry.get('test:perm_ore')?.output).toBe('item:perm_ingot');
    expect(fuelRegistry.get('item:perm_fuel')?.units).toBe(1);
    expect(foodValueOf('test:perm_food')?.food).toBe(1);
    expect(flammableChanceOf('test:perm_block')).toBe(0.5);
    expect(rebuilds()).toBe(5);
    // 只声明 recipes 时，tuning 口仍被拦截
    expect(() => recipes.registerFood({ id: 'test:perm_food2', food: 1, saturation: 0.6 })).toThrow(
      /缺少权限 tuning:register/,
    );
  });
});

describe('数值注册表', () => {
  it('注册新食物后 survival 能取到；未注册食物取不到且不抛异常', () => {
    foodRegistry.register({ id: 'test:stew', food: 6, saturation: 3.6 }, { source: 'mod' });
    expect(foodValueOf('test:stew')).toEqual({ id: 'test:stew', food: 6, saturation: 3.6 });
    expect(foodValueOf('test:not_food')).toBeUndefined();

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const survival = new SurvivalState(new EventService(), reg);
    survival.mode = 'survival';
    survival.hunger = 10;
    survival.saturation = 0;

    expect(survival.eat('test:stew')).toBe(true);
    expect(survival.hunger).toBe(16);
    // 未注册食物：返回 false，不抛 TypeError
    expect(() => survival.eat('test:not_food')).not.toThrow();
    expect(survival.eat('test:not_food')).toBe(false);
    expect(survival.hunger).toBe(16);
  });

  it('可燃表注册后可查到，未注册方块视为不燃（安全缺省）', () => {
    expect(flammableChanceOf('test:mod_planks')).toBeUndefined();
    flammableRegistry.register({ id: 'test:mod_planks', chance: 0.3 }, { source: 'mod' });
    expect(flammableChanceOf('test:mod_planks')).toBe(0.3);
    expect(flammableChanceOf('test:not_a_block')).toBeUndefined();
  });
});

describe('确定性', () => {
  it('同一组注册顺序跑两次结果一致', () => {
    const build = () => {
      const reg = createRegistry<Recipe>({ kind: '配方', priorityOf: (r) => r.priority ?? 0 });
      const entries: [string, number][] = [
        ['a', 0],
        ['b', 3],
        ['c', 0],
        ['d', 3],
      ];
      for (const [id, p] of entries) reg.register(shapeless(`test:det_${id}`, 'item:det', `item:det_${id}`, p));
      return reg.all().map((e) => e.id);
    };
    const first = build();
    expect(build()).toEqual(first);
    // priority 降序，同 priority 按注册顺序
    expect(first).toEqual(['test:det_b', 'test:det_d', 'test:det_a', 'test:det_c']);
  });

  it('注册表视图在覆盖后仍按原插入位次排序', () => {
    const reg = createRegistry<RegistryEntry & { priority?: number }>({
      kind: '测试',
      priorityOf: (e) => e.priority ?? 0,
    });
    reg.register({ id: 'x' });
    reg.register({ id: 'y' });
    reg.register({ id: 'x', priority: 0 }, { override: true });
    expect(reg.all().map((e) => e.id)).toEqual(['x', 'y']);
    expect(reg.get('x')).toBeTruthy();
    expect(reg.has('y')).toBe(true);
  });
});
