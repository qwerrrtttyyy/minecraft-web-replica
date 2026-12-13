/**
 * 「农夫乐事」（1.6.9）纯逻辑回归。
 *
 * 覆盖：16 个新方块（沃土 / 四种作物各 3 阶段 / 灶台 / 汤锅 / 砧板，id 333~348）、
 * 22 个新物品与食物数值、4 条合成配方、砧板切配、9 条菜谱的严格匹配、
 * 汤锅运行时（容量 / 受热 / 进度 / 出锅 / 存档往返 / 降级）、存档校验，
 * 以及作物生长链（沃土概率翻倍 / 成熟期停长 / 失去支撑枯萎）与图集纹理。
 *
 * 全部直吃 src TS，不需要 WebGL；图集用假 canvas 脚手架验证 tile 真的画上了像素。
 */

import { describe, expect, it } from 'vitest';
import { foodValueOf } from '../src/core/tuning';
import { CHUNK_SIZE } from '../src/core/types';
import { TextureAtlas } from '../src/gfx/atlas';
import {
  COOK_SECONDS,
  COOKING_RECIPES,
  CookingPots,
  CUTTING_RECIPES,
  cutOutputOf,
  filterPotSaves,
  isKnownDish,
  isKnownPotMaterial,
  matchCookingRecipe,
  POT_CAPACITY,
  useCookingPot,
  useCuttingBoard,
} from '../src/player/cooking';
import { CRAFTING_RECIPES, matchRecipe, type Recipe } from '../src/player/crafting';
import { ITEMS, itemKey, type Stack, SurvivalState } from '../src/player/survival';
import { normalizeSave, sanitizePotSlots, validateSave } from '../src/save/save';
import { EventService } from '../src/services/events/EventService';
import { BlockRegistry, MOD_BLOCK_ID_CAPACITY, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import { Botany } from '../src/world/botany';
import { World } from '../src/world/world';

const CROPS = ['tomato', 'cabbage', 'onion', 'corn'] as const;
const DISHES = [
  'tomato_soup',
  'onion_omelette',
  'tomato_egg_stirfry',
  'garlic_cabbage',
  'corn_chowder',
  'cabbage_roll',
  'corn_porridge',
  'country_stew',
  'farmers_feast',
] as const;
const KITCHEN_BLOCKS = ['rich_soil', 'stove', 'cooking_pot', 'cutting_board'] as const;

const makeRegistry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};

const makeSurvival = (reg: BlockRegistry) => new SurvivalState(new EventService(), reg);
const itemStack = (id: string): Stack => ({ kind: 'item', id });

const recipeById = (id: string): Recipe => {
  const r = CRAFTING_RECIPES.find((x) => x.id === id);
  if (!r) throw new Error(`缺少配方 ${id}`);
  return r;
};

describe('农夫乐事：方块与 id', () => {
  const reg = makeRegistry();

  it('16 个新方块全部注册，id 落在 333~348 且无空洞', () => {
    const ids = [
      reg.byNameGet('rich_soil')?.id,
      ...CROPS.flatMap((c) => [0, 1, 2].map((s) => reg.byNameGet(`${c}_stage${s}`)?.id)),
      reg.byNameGet('stove')?.id,
      reg.byNameGet('cooking_pot')?.id,
      reg.byNameGet('cutting_board')?.id,
    ];
    expect(ids.every((id) => typeof id === 'number')).toBe(true);
    expect([...ids].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(Array.from({ length: 16 }, (_, i) => 333 + i));
  });

  it('内置最大 id 为 348，mod 分配器起点顺延到 349', () => {
    const max = Math.max(...reg.all().map((d) => d.id));
    expect(max).toBe(348);
    expect(MOD_BLOCK_ID_START).toBe(349);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65187);
  });

  it('沃土与厨房三件套是实心立方体并掉落自身', () => {
    for (const name of KITCHEN_BLOCKS) {
      const def = reg.byNameGet(name);
      expect(def, name).toBeTruthy();
      expect(def!.shape, name).toBe('cube');
      expect(def!.solid, name).toBe(true);
      expect(def!.drops, name).toEqual([{ name: 'self' }]);
    }
  });

  it('作物是十字形非实心方块，株高随阶段递增', () => {
    for (const crop of CROPS) {
      const heights = [0, 1, 2].map((s) => reg.byNameGet(`${crop}_stage${s}`)!.crossHeight ?? 1);
      expect(heights[0]).toBeLessThan(heights[1]);
      expect(heights[1]).toBeLessThan(heights[2]);
      for (const s of [0, 1, 2]) {
        const def = reg.byNameGet(`${crop}_stage${s}`)!;
        expect(def.shape, def.name).toBe('cross');
        expect(def.solid, def.name).toBe(false);
      }
    }
  });

  it('成熟作物掉落 1 份食材 + 2 粒种子，幼苗与成长中只掉种子', () => {
    for (const crop of CROPS) {
      expect(reg.byNameGet(`${crop}_stage2`)!.drops).toEqual([
        { name: `item:${crop}` },
        { name: `item:${crop}_seeds`, count: 2 },
      ]);
      expect(reg.byNameGet(`${crop}_stage0`)!.drops).toEqual([{ name: `item:${crop}_seeds` }]);
      expect(reg.byNameGet(`${crop}_stage1`)!.drops).toEqual([{ name: `item:${crop}_seeds` }]);
    }
  });

  it('草丛零星掉落四种蔬菜种子（开荒即可开垦菜园）', () => {
    const drops = reg.byNameGet('tall_grass')!.drops.map((d) => d.name);
    for (const crop of CROPS) expect(drops).toContain(`item:${crop}_seeds`);
    expect(drops).toContain('item:wheat_seeds');
  });
});

describe('农夫乐事：物品与食物数值', () => {
  it('22 个新物品全部定义，且 tile 名与物品名一致', () => {
    const names = [
      ...CROPS.map((c) => `${c}_seeds`),
      ...CROPS,
      'diced_tomato',
      'shredded_cabbage',
      'sliced_onion',
      'corn_kernels',
      'minced_garlic',
      ...DISHES,
    ];
    expect(names.length).toBe(22);
    for (const name of names) {
      expect(ITEMS[name], name).toBeTruthy();
      expect(ITEMS[name].tile, name).toBe(name);
      expect(ITEMS[name].label.length, name).toBeGreaterThan(0);
    }
  });

  it('四种种子都能种出对应作物的幼苗', () => {
    for (const crop of CROPS) expect(ITEMS[`${crop}_seeds`].plant).toBe(`${crop}_stage0`);
  });

  it('生鲜食材与九道菜肴有食物数值，半成品不可食用', () => {
    for (const name of [...CROPS, ...DISHES]) {
      const def = ITEMS[name];
      expect(def.food, name).toBeGreaterThan(0);
      expect(def.saturation, name).toBeGreaterThan(0);
      expect(def.saturation!, name).toBeLessThanOrEqual(def.food!);
      expect(def.food, name).toBe(foodValueOf(name)!.food);
    }
    for (const name of ['diced_tomato', 'shredded_cabbage', 'sliced_onion', 'corn_kernels', 'minced_garlic']) {
      expect(ITEMS[name].food, name).toBeUndefined();
    }
  });

  it('农夫盛宴是全更新最顶饿的一道菜', () => {
    const best = Math.max(...DISHES.map((d) => ITEMS[d].food!));
    expect(ITEMS.farmers_feast.food).toBe(best);
    expect(ITEMS.farmers_feast.food).toBe(12);
  });
});

describe('农夫乐事：合成配方', () => {
  it('沃土：泥土 + 有机肥（无序，2×2 可做）', () => {
    const r = recipeById('rich_soil');
    expect(r.shapeless).toEqual(['dirt', 'item:fertilizer']);
    expect(matchRecipe(['dirt', 'item:fertilizer', null, null], 2, [r])?.result.material).toBe('rich_soil');
  });

  it('砧板：2 木板 + 2 木棍（2×2）', () => {
    const r = recipeById('cutting_board');
    expect(matchRecipe(['oak_planks', 'oak_planks', 'item:stick', 'item:stick'], 2, [r])?.result.material).toBe(
      'cutting_board',
    );
  });

  it('灶台：5 圆石 + 1 煤，且与熔炉的围圈形状不同', () => {
    const r = recipeById('stove');
    const grid = ['cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', 'item:coal', 'cobblestone'];
    expect(matchRecipe([...grid, null, null, null], 3, [r])?.result.material).toBe('stove');
    expect(r.pattern).not.toEqual(recipeById('furnace').pattern);
  });

  it('汤锅：5 铁锭', () => {
    const r = recipeById('cooking_pot');
    const grid = ['item:iron_ingot', null, 'item:iron_ingot', 'item:iron_ingot', 'item:iron_ingot', 'item:iron_ingot'];
    expect(matchRecipe([...grid, null, null, null], 3, [r])?.result.material).toBe('cooking_pot');
  });
});

describe('农夫乐事：砧板切配', () => {
  it('切配表覆盖四种作物与大蒜', () => {
    expect(CUTTING_RECIPES).toEqual({
      tomato: 'diced_tomato',
      cabbage: 'shredded_cabbage',
      onion: 'sliced_onion',
      corn: 'corn_kernels',
      garlic: 'minced_garlic',
    });
    expect(cutOutputOf('stone')).toBeNull();
  });

  it('空手 / 不可切配 / 背包满时给出原因且不改变背包', () => {
    const reg = makeRegistry();
    const s = makeSurvival(reg);
    expect(useCuttingBoard(s, null)).toEqual({ ok: false, reason: 'empty' });
    s.addItem('porkchop', 2);
    expect(useCuttingBoard(s, itemStack('porkchop'))).toEqual({ ok: false, reason: 'not-cuttable' });
    expect(s.countKey(itemKey('porkchop'))).toBe(2);
    s.addItem('diced_tomato', 999);
    s.addItem('tomato', 1);
    expect(useCuttingBoard(s, itemStack('tomato'))).toEqual({ ok: false, reason: 'full' });
    expect(s.countKey(itemKey('tomato'))).toBe(1);
  });

  it('切配成功：扣 1 份食材、加 1 份半成品', () => {
    const reg = makeRegistry();
    const s = makeSurvival(reg);
    s.addItem('cabbage', 3);
    expect(useCuttingBoard(s, itemStack('cabbage'))).toEqual({
      ok: true,
      input: 'cabbage',
      output: 'shredded_cabbage',
    });
    expect(s.countKey(itemKey('cabbage'))).toBe(2);
    expect(s.countKey(itemKey('shredded_cabbage'))).toBe(1);
  });
});

describe('农夫乐事：菜谱与严格匹配', () => {
  it('9 条菜谱 id / 产出唯一，且用料份数不超过锅容量', () => {
    expect(COOKING_RECIPES.length).toBe(9);
    expect(new Set(COOKING_RECIPES.map((r) => r.id)).size).toBe(9);
    expect(new Set(COOKING_RECIPES.map((r) => r.output)).size).toBe(9);
    for (const r of COOKING_RECIPES) {
      const total = Object.values(r.ingredients).reduce((a, b) => a + b, 0);
      expect(total, r.id).toBeGreaterThan(0);
      expect(total, r.id).toBeLessThanOrEqual(POT_CAPACITY);
      expect(ITEMS[r.output], r.output).toBeTruthy();
      for (const material of Object.keys(r.ingredients)) expect(ITEMS[material], material).toBeTruthy();
    }
  });

  it('用料完全一致才出菜', () => {
    const stew = COOKING_RECIPES.find((r) => r.id === 'country_stew')!;
    expect(matchCookingRecipe(new Map(Object.entries(stew.ingredients)))?.id).toBe('country_stew');
  });

  it('多放一种不相干的材料就不出菜（严格匹配）', () => {
    const soup = COOKING_RECIPES.find((r) => r.id === 'tomato_soup')!;
    const withExtra = new Map<string, number>(Object.entries(soup.ingredients));
    withExtra.set('corn_kernels', 1);
    expect(matchCookingRecipe(withExtra)).toBeNull();
  });

  it('少放一份 / 多放一份都不出菜', () => {
    const soup = COOKING_RECIPES.find((r) => r.id === 'tomato_soup')!;
    expect(soup.ingredients.diced_tomato).toBe(2);
    expect(matchCookingRecipe(new Map([['diced_tomato', 1]]))).toBeNull();
    expect(matchCookingRecipe(new Map([['diced_tomato', 3]]))).toBeNull();
  });

  it('材料 / 菜肴白名单与菜谱表一致', () => {
    expect(isKnownPotMaterial('diced_tomato')).toBe(true);
    expect(isKnownPotMaterial('tomato')).toBe(false); // 整颗食材要先上砧板
    expect(isKnownDish('farmers_feast')).toBe(true);
    expect(isKnownDish('tomato_soup_xyz')).toBe(false);
  });
});

describe('农夫乐事：汤锅运行时', () => {
  const setup = () => {
    const reg = makeRegistry();
    return { reg, s: makeSurvival(reg), pots: new CookingPots() };
  };

  it('下锅扣背包并计入锅内', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 2);
    expect(pots.add(s, 1, 2, 3, 'diced_tomato', 2, itemStack('diced_tomato'))).toBe(2);
    expect(pots.total(1, 2, 3)).toBe(2);
    expect(s.countKey(itemKey('diced_tomato'))).toBe(0);
  });

  it('容量上限 6 份，超出部分拒绝入锅', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 10);
    expect(pots.add(s, 1, 2, 3, 'diced_tomato', 8, itemStack('diced_tomato'))).toBe(POT_CAPACITY);
    expect(pots.room(1, 2, 3)).toBe(0);
    expect(pots.add(s, 1, 2, 3, 'diced_tomato', 1, itemStack('diced_tomato'))).toBe(0);
  });

  it('不在任何菜谱用料里的材料入不了锅', () => {
    const { s, pots } = setup();
    s.addItem('tomato', 2);
    expect(pots.add(s, 1, 2, 3, 'tomato', 1, itemStack('tomato'))).toBe(0);
    expect(pots.total(1, 2, 3)).toBe(0);
  });

  it('未受热不推进进度；受热后累计到 COOK_SECONDS 出菜并清空食材', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 2);
    s.addItem('sliced_onion', 1);
    pots.add(s, 1, 2, 3, 'diced_tomato', 2, itemStack('diced_tomato'));
    pots.add(s, 1, 2, 3, 'sliced_onion', 1, itemStack('sliced_onion'));
    pots.tick(COOK_SECONDS, () => false);
    expect(pots.cell(1, 2, 3).progress).toBe(0);
    expect(pots.cell(1, 2, 3).output).toBeNull();

    const cooked: string[] = [];
    pots.tick(
      COOK_SECONDS - 1,
      () => true,
      (info) => cooked.push(info.recipe.id),
    );
    expect(cooked).toEqual([]);
    pots.tick(
      1,
      () => true,
      (info) => cooked.push(info.recipe.id),
    );
    expect(cooked).toEqual(['tomato_soup']);
    expect(pots.cell(1, 2, 3).output).toEqual({ material: 'tomato_soup', count: 1 });
    expect(pots.cell(1, 2, 3).ingredients.size).toBe(0);
  });

  it('锅端离热源保留已有进度（不白煮）', () => {
    const { s, pots } = setup();
    s.addItem('sliced_onion', 1);
    s.addItem('egg', 2);
    pots.add(s, 0, 1, 0, 'sliced_onion', 1, itemStack('sliced_onion'));
    pots.add(s, 0, 1, 0, 'egg', 2, itemStack('egg'));
    pots.tick(COOK_SECONDS / 2, () => true);
    const before = pots.cell(0, 1, 0).progress;
    pots.tick(COOK_SECONDS / 2, () => false);
    expect(pots.cell(0, 1, 0).progress).toBe(before);
  });

  it('用料不成菜谱时进度归零', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 1);
    pots.add(s, 0, 1, 0, 'diced_tomato', 1, itemStack('diced_tomato'));
    pots.tick(3, () => true);
    expect(pots.cell(0, 1, 0).progress).toBe(0);
    expect(pots.cell(0, 1, 0).output).toBeNull();
  });

  it('连续烹煮两道同款菜时产出槽堆叠', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 4);
    s.addItem('sliced_onion', 2);
    pots.add(s, 2, 2, 2, 'diced_tomato', 2, itemStack('diced_tomato'));
    pots.add(s, 2, 2, 2, 'sliced_onion', 1, itemStack('sliced_onion'));
    pots.tick(COOK_SECONDS, () => true);
    expect(pots.cell(2, 2, 2).output).toEqual({ material: 'tomato_soup', count: 1 });
    // 第二锅：严格匹配下必须重新放满一份用料（锅里不会攒着半份）
    pots.add(s, 2, 2, 2, 'diced_tomato', 2, itemStack('diced_tomato'));
    pots.add(s, 2, 2, 2, 'sliced_onion', 1, itemStack('sliced_onion'));
    pots.tick(COOK_SECONDS, () => true);
    expect(pots.cell(2, 2, 2).output).toEqual({ material: 'tomato_soup', count: 2 });
  });

  it('空手可把最后放入的一份食材取回（放多了不至于砸锅）', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 3);
    pots.add(s, 4, 4, 4, 'diced_tomato', 3, itemStack('diced_tomato'));
    // 三份番茄丁不成任何菜谱（番茄浓汤只要两份 + 一份洋葱片）
    expect(matchCookingRecipe(pots.cell(4, 4, 4).ingredients)).toBeNull();
    expect(useCookingPot(s, pots, 4, 4, 4, null)).toEqual({
      ok: true,
      action: 'return',
      material: 'diced_tomato',
      count: 1,
    });
    expect(pots.cell(4, 4, 4).ingredients.get('diced_tomato')).toBe(2);
    expect(s.countKey(itemKey('diced_tomato'))).toBe(1);
  });

  it('右键汤锅：下锅 / 出锅 / 拒绝原因', () => {
    const { s, pots } = setup();
    s.addItem('corn_kernels', 2);
    s.addItem('rice', 1);
    expect(useCookingPot(s, pots, 1, 1, 1, null)).toEqual({ ok: false, reason: 'nothing-to-take' });
    expect(useCookingPot(s, pots, 1, 1, 1, itemStack('cabbage'))).toEqual({ ok: false, reason: 'not-ingredient' });
    expect(useCookingPot(s, pots, 1, 1, 1, itemStack('corn_kernels'))).toEqual({
      ok: true,
      action: 'add',
      material: 'corn_kernels',
      count: 1,
    });
    useCookingPot(s, pots, 1, 1, 1, itemStack('corn_kernels'));
    useCookingPot(s, pots, 1, 1, 1, itemStack('rice'));
    pots.tick(COOK_SECONDS, () => true);
    // 锅里已有菜时优先收菜（即使手里还拿着别的食材）
    expect(useCookingPot(s, pots, 1, 1, 1, itemStack('corn_kernels'))).toEqual({
      ok: true,
      action: 'take',
      material: 'corn_porridge',
      count: 1,
    });
    expect(s.countKey(itemKey('corn_porridge'))).toBe(1);
    expect(pots.cell(1, 1, 1).output).toBeNull();
  });

  it('挖掉汤锅时食材与菜肴全部交还', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 2);
    pots.add(s, 5, 5, 5, 'diced_tomato', 2, itemStack('diced_tomato'));
    pots.cell(5, 5, 5).output = { material: 'tomato_soup', count: 1 };
    expect(pots.take(5, 5, 5)).toEqual([
      { material: 'diced_tomato', count: 2 },
      { material: 'tomato_soup', count: 1 },
    ]);
    expect(pots.cells.size).toBe(0);
    expect(pots.take(5, 5, 5)).toEqual([]);
  });

  it('serialize / restore 往返一致，空锅不写入存档', () => {
    const { s, pots } = setup();
    s.addItem('diced_tomato', 2);
    s.addItem('sliced_onion', 1);
    pots.add(s, 3, 4, 5, 'diced_tomato', 2, itemStack('diced_tomato'));
    pots.add(s, 3, 4, 5, 'sliced_onion', 1, itemStack('sliced_onion'));
    pots.tick(2, () => true);
    pots.cell(0, 0, 0); // 空锅：不应进存档
    const saved = pots.serialize();
    expect(saved.length).toBe(1);
    expect(saved[0].pos).toEqual([3, 4, 5]);
    expect(saved[0].progress).toBe(2);

    const next = new CookingPots();
    next.restore(saved);
    expect(next.cell(3, 4, 5).ingredients.get('diced_tomato')).toBe(2);
    expect(next.cell(3, 4, 5).progress).toBe(2);
  });

  it('degradeUnknown 清掉未注册的材料与产出', () => {
    const pots = new CookingPots();
    pots.restore([
      { pos: [1, 2, 3], ingredients: [['mod:unknown_meat', 2]], output: ['mod:unknown_dish', 1], progress: 0 },
    ]);
    const warnings: string[] = [];
    expect(pots.degradeUnknown(warnings)).toBe(2);
    expect(pots.cell(1, 2, 3).ingredients.size).toBe(0);
    expect(pots.cell(1, 2, 3).output).toBeNull();
    expect(warnings.length).toBe(2);
  });

  it('filterPotSaves 只保留仍是汤锅的坐标', () => {
    const potId = makeRegistry().byNameGet('cooking_pot')!.id;
    const edits = new Map<string, number>([
      ['1,2,3', potId],
      ['4,5,6', 0],
    ]);
    const cells = [
      { pos: [1, 2, 3] as [number, number, number], ingredients: [] as [string, number][], output: null, progress: 0 },
      { pos: [4, 5, 6] as [number, number, number], ingredients: [] as [string, number][], output: null, progress: 0 },
      { pos: [7, 8, 9] as [number, number, number], ingredients: [] as [string, number][], output: null, progress: 0 },
    ];
    expect(filterPotSaves(cells, edits, potId).map((c) => c.pos)).toEqual([
      [1, 2, 3],
      [7, 8, 9],
    ]);
  });
});

describe('农夫乐事：存档', () => {
  const baseSave = () => ({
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
    savedAt: 1700000000000,
  });

  it('validateSave 接受带 cookingPots 的新档，旧档缺省仍通过', () => {
    expect(validateSave(baseSave())).toBe(true);
    const d = baseSave() as ReturnType<typeof baseSave> & { cookingPots?: unknown };
    d.cookingPots = {
      v: 1,
      cells: [{ pos: [1, 2, 3], ingredients: [['diced_tomato', 2]], output: ['tomato_soup', 1], progress: 3.5 }],
    };
    expect(validateSave(d)).toBe(true);
    expect(normalizeSave(d)!.cookingPots!.cells.length).toBe(1);
  });

  it('validateSave 拒绝损坏的 cookingPots 形状', () => {
    const withPots = (cells: unknown) => {
      const d = baseSave() as ReturnType<typeof baseSave> & { cookingPots?: unknown };
      d.cookingPots = { v: 1, cells };
      return validateSave(d);
    };
    expect(withPots([{ pos: [1, 2], ingredients: [], output: null, progress: 0 }])).toBe(false);
    expect(withPots([{ pos: [1, 300, 3], ingredients: [], output: null, progress: 0 }])).toBe(false);
    expect(withPots([{ pos: [1, 2, 3], ingredients: [['diced_tomato', 0]], output: null, progress: 0 }])).toBe(false);
    expect(withPots([{ pos: [1, 2, 3], ingredients: [], output: null, progress: -1 }])).toBe(false);
    const badVersion = baseSave() as ReturnType<typeof baseSave> & { cookingPots?: unknown };
    badVersion.cookingPots = { v: 2, cells: [] };
    expect(validateSave(badVersion)).toBe(false);
  });

  it('导入存档时只降级未注册槽位，其余原样保留', () => {
    const pots = {
      v: 1 as const,
      cells: [
        {
          pos: [1, 2, 3] as [number, number, number],
          ingredients: [
            ['diced_tomato', 2],
            ['mod:unknown_meat', 1],
          ] as [string, number][],
          output: ['mod:unknown_dish', 1] as [string, number] | null,
          progress: 0,
        },
      ],
    };
    const warnings: string[] = [];
    expect(sanitizePotSlots(pots, warnings)).toBe(2);
    expect(pots.cells[0].ingredients).toEqual([['diced_tomato', 2]]);
    expect(pots.cells[0].output).toBeNull();
    expect(warnings.length).toBe(2);
  });
});

describe('农夫乐事：作物生长链', () => {
  const makeWorld = (seed: number) => {
    const reg = makeRegistry();
    const ids = {
      bedrock: reg.byNameGet('bedrock')!.id,
      stone: reg.byNameGet('stone')!.id,
      dirt: reg.byNameGet('dirt')!.id,
      grass: reg.byNameGet('grass')!.id,
    };
    const generator = {
      seed,
      surfaceHeight: () => 20,
      biomeAt: () => 'plains',
      generateChunk(_cx: number, _cz: number, data: Uint16Array) {
        const idx = (x: number, y: number, z: number) => (y * CHUNK_SIZE + z) * CHUNK_SIZE + x;
        for (let z = 0; z < CHUNK_SIZE; z++) {
          for (let x = 0; x < CHUNK_SIZE; x++) {
            data[idx(x, 0, z)] = ids.bedrock;
            for (let y = 1; y <= 18; y++) data[idx(x, y, z)] = ids.stone;
            data[idx(x, 19, z)] = ids.dirt;
            data[idx(x, 20, z)] = ids.grass;
          }
        }
      },
    };
    const events = new EventService();
    const world = new World(reg, generator, events);
    world.ensureChunk(0, 0);
    const botany = new Botany(world, reg, seed, events, { interval: 0.35, attempts: 1, radius: 8 });
    const id = (name: string) => reg.byNameGet(name)!.id;
    return { reg, world, botany, id };
  };

  const until = (t: ReturnType<typeof makeWorld>, x: number, y: number, z: number, want: number, max = 400) => {
    for (let i = 0; i < max; i++) {
      if (t.world.getBlock(x, y, z) === want) return true;
      t.botany.tickAt(x, y, z, 1);
    }
    return t.world.getBlock(x, y, z) === want;
  };

  it('幼苗 → 成长中 → 成熟，成熟后不再变化', () => {
    const t = makeWorld(20261115);
    t.world.setBlock(3, 21, 3, t.id('tomato_stage0'));
    expect(until(t, 3, 21, 3, t.id('tomato_stage1'))).toBe(true);
    expect(until(t, 3, 21, 3, t.id('tomato_stage2'))).toBe(true);
    t.botany.tickAt(3, 21, 3, 1);
    expect(t.world.getBlock(3, 21, 3)).toBe(t.id('tomato_stage2'));
  });

  it('四种作物都能从幼苗长到成熟', () => {
    for (const crop of CROPS) {
      const t = makeWorld(7);
      t.world.setBlock(5, 21, 5, t.id(`${crop}_stage0`));
      expect(until(t, 5, 21, 5, t.id(`${crop}_stage1`)), crop).toBe(true);
      expect(until(t, 5, 21, 5, t.id(`${crop}_stage2`)), crop).toBe(true);
    }
  });

  it('沃土上的生长速度明显快于普通土壤（0.44 vs 0.22）', () => {
    const ticksToGrow = (soil: string, seed: number) => {
      const t = makeWorld(seed);
      t.world.setBlock(3, 20, 3, t.id(soil));
      t.world.setBlock(3, 21, 3, t.id('corn_stage0'));
      for (let i = 1; i <= 400; i++) {
        t.botany.tickAt(3, 21, 3, 1);
        if (t.world.getBlock(3, 21, 3) !== t.id('corn_stage0')) return i;
      }
      return 401;
    };
    let normal = 0;
    let rich = 0;
    for (let seed = 1; seed <= 30; seed++) {
      normal += ticksToGrow('grass', seed);
      rich += ticksToGrow('rich_soil', seed);
    }
    expect(rich).toBeLessThan(normal * 0.8);
  });

  it('失去支撑的作物随之枯萎', () => {
    const t = makeWorld(99);
    t.world.setBlock(4, 21, 4, t.id('onion_stage1'));
    t.world.setBlock(4, 20, 4, 0);
    t.botany.tickAt(4, 21, 4, 1);
    expect(t.world.getBlock(4, 21, 4)).toBe(0);
  });
});

describe('农夫乐事：图集纹理', () => {
  it('新增 43 张纹理全部注册并画上了像素，内置 tile 数 444', () => {
    class FakeImageData {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    }
    const painted = new Map<string, number>();
    const makeContext = () => ({
      clearRect() {},
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      fillRect() {},
      drawImage() {},
      imageSmoothingEnabled: false,
      putImageData(image: InstanceType<typeof FakeImageData>, dx: number, dy: number) {
        for (let y = 0; y < image.height; y++) {
          for (let x = 0; x < image.width; x++) {
            const i = (y * image.width + x) * 4;
            painted.set(`${dx + x},${dy + y}`, (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2]);
          }
        }
      },
      getImageData() {
        return new FakeImageData(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
      },
    });
    (globalThis as unknown as { ImageData: unknown }).ImageData = FakeImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) =>
        tag === 'canvas' ? { width: 0, height: 0, style: {}, getContext: () => makeContext() } : {},
    };

    const atlas = new TextureAtlas();
    const names = [
      'rich_soil_top',
      'rich_soil_side',
      ...CROPS.flatMap((c) => [0, 1, 2].map((s) => `${c}_stage${s}`)),
      'stove_top',
      'stove_side',
      'cooking_pot_top',
      'cooking_pot_side',
      'cooking_pot_bottom',
      'cutting_board_top',
      'cutting_board_side',
      ...CROPS.map((c) => `${c}_seeds`),
      ...CROPS,
      'diced_tomato',
      'shredded_cabbage',
      'sliced_onion',
      'corn_kernels',
      'minced_garlic',
      ...DISHES,
    ];
    expect(names.length).toBe(43);
    for (const name of names) {
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      const idx = atlas.tileNames().indexOf(name);
      expect(idx, name).toBeGreaterThanOrEqual(0);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      expect(nonZero, `tile ${name} 像素为空`).toBeGreaterThan(20);
    }
    // 独立实例化的图集只含内置 painter：444（另 36 张来自插件启动时 registerTile，
    // 合计 480 由 scripts/mod-schema.mjs 基线门禁单独守卫）
    expect(atlas.tileCount).toBe(444);
  });
});
