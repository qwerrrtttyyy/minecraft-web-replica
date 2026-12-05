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
 *
 * 本文件内的注册会污染共享注册表，因此一律用 `test:` 前缀的独立键，
 * 且不覆盖任何内置条目（避免影响同进程内的其它断言）。
 */
import { describe, expect, it } from 'vitest';
import { createRegistry, type RegistryEntry } from '../src/core/registry';
import { flammableChanceOf, flammableRegistry, foodRegistry, foodValueOf } from '../src/core/tuning';
import { matchRecipe, type Recipe, recipeRegistry } from '../src/player/crafting';
import { JEIIndex } from '../src/player/jei';
import { fuelRegistry, isKnownMaterial, smeltRegistry } from '../src/player/smelting';
import { SurvivalState } from '../src/player/survival';
import { normalizeSave } from '../src/save/save';
import { EventService } from '../src/services/events/index';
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

    const warnings: string[] = [];
    const out = normalizeSave(save, warnings);
    expect(out).not.toBeNull();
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
