/**
 * 「农夫乐事」（1.6.9）纯逻辑回归。
 *
 * 覆盖：16 个新方块（沃土 + 四种三阶段作物 + 厨锅 / 砧板 / 灶台）、22 个物品与食物数值、
 * 沃土 / 厨房三件套 / 水果沙拉合成、玉米熔炼、砧板切配、厨锅炖煮（投料 / 加热 / 出菜 /
 * 存档往返 / 未注册降级）、作物生长链与沃土加速、图集 tile 像素。
 *
 * 运行：npm run test:farmers-delight
 */

import { describe, expect, it } from 'vitest';

import { FOOD_VALUES } from '../src/core/tuning';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { TextureAtlas } from '../src/gfx/atlas';
import {
  COOKING_RECIPES,
  CookingPots,
  CUTTING_RECIPES,
  cookRegistry,
  cutOutputOf,
  cutRegistry,
  filterPotSaves,
  isCookingIngredient,
  isHeatSourceName,
  matchCooking,
  POT_CAPACITY,
  potTotal,
} from '../src/player/cooking';
import { CRAFTING_GROUPS, CRAFTING_RECIPES, matchRecipe, recipeFits } from '../src/player/crafting';
import { smeltOutputOf } from '../src/player/smelting';
import { ITEMS } from '../src/player/survival';
import { validateSave } from '../src/save/save';
import { EventService } from '../src/services/events/EventService';
import { BlockRegistry, MOD_BLOCK_ID_CAPACITY, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import { Botany } from '../src/world/botany';
import { PLANT_TRAITS } from '../src/world/plantTraits';
import { World } from '../src/world/world';

const NEW_BLOCKS = [
  'rich_soil',
  'tomato_seedling',
  'tomato_growing',
  'tomato',
  'cabbage_seedling',
  'cabbage_growing',
  'cabbage',
  'onion_seedling',
  'onion_growing',
  'onion',
  'corn_seedling',
  'corn_growing',
  'corn',
  'cooking_pot',
  'cutting_board',
  'stove',
] as const;

const CROPS = [
  { crop: 'tomato', label: '番茄', firstId: 334 },
  { crop: 'cabbage', label: '卷心菜', firstId: 337 },
  { crop: 'onion', label: '洋葱', firstId: 340 },
  { crop: 'corn', label: '玉米', firstId: 343 },
] as const;

const SEEDS = {
  tomato_seeds: 'tomato_seedling',
  cabbage_seeds: 'cabbage_seedling',
  onion_seeds: 'onion_seedling',
  corn_seeds: 'corn_seedling',
} as const;

/** 可食用物品（食材 + 半成品 + 菜肴） */
const FOODS = [
  'tomato',
  'cabbage',
  'onion',
  'corn',
  'tomato_slices',
  'shredded_cabbage',
  'onion_slices',
  'corn_kernels',
  'minced_meat',
  'tomato_soup',
  'cabbage_roll',
  'corn_chowder',
  'vegetable_stew',
  'beef_stew',
  'fried_rice',
  'fish_stew',
  'roasted_corn',
  'fruit_salad',
] as const;

function registry() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

describe('农夫乐事 · 方块账本', () => {
  it('16 个新方块按 333~348 末位追加，旧 id 不漂移', () => {
    const reg = registry();
    const ids = NEW_BLOCKS.map((n) => reg.byNameGet(n)?.id);
    expect(ids).toEqual(NEW_BLOCKS.map((_, i) => 333 + i));
    // 青铜时代段收尾不动：旧存档 edits 差分仍指向同一方块
    expect(reg.byNameGet('malachite_ore')?.id).toBe(332);
    expect(reg.all().length).toBe(312);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(348);
  });

  it('mod 分配器起点顺延到 349，容量同步收缩', () => {
    expect(MOD_BLOCK_ID_START).toBe(349);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65535 - 349 + 1);
  });

  it('沃土是实心可挖掘方块，灶台是发光热源', () => {
    const reg = registry();
    const soil = reg.byNameGet('rich_soil');
    expect(soil.shape).toBe('cube');
    expect(soil.solid).toBe(true);
    expect(soil.hardness).toBe(0.6);
    expect(soil.drops).toEqual([{ name: 'self' }]);
    const stove = reg.byNameGet('stove');
    expect(stove.lightEmission).toBe(13);
    expect(stove.solid).toBe(true);
  });

  it('四种作物均为十字面植物，三阶段逐级长高', () => {
    const reg = registry();
    for (const { crop, firstId } of CROPS) {
      const stages = [`${crop}_seedling`, `${crop}_growing`, crop].map((n) => reg.byNameGet(n));
      expect(stages.map((d) => d?.id)).toEqual([firstId, firstId + 1, firstId + 2]);
      for (const def of stages) {
        expect(def.shape).toBe('cross');
        expect(def.solid).toBe(false);
        expect(def.hardness).toBe(0);
      }
      expect(stages[0].crossHeight).toBeLessThan(stages[1].crossHeight);
      expect(stages[1].crossHeight).toBeLessThan(stages[2].crossHeight);
    }
  });

  it('未成熟作物只掉种子，成熟作物掉 2 份食材 + 1~2 粒种子', () => {
    const reg = registry();
    for (const { crop } of CROPS) {
      const seedling = reg.byNameGet(`${crop}_seedling`);
      const growing = reg.byNameGet(`${crop}_growing`);
      const mature = reg.byNameGet(crop);
      expect(seedling.drops).toEqual([{ name: `item:${crop}_seeds`, chance: 0.6 }]);
      expect(growing.drops).toEqual([{ name: `item:${crop}_seeds`, chance: 0.9 }]);
      expect(mature.drops).toEqual([
        { name: `item:${crop}`, count: 2 },
        { name: `item:${crop}_seeds`, min: 1, max: 2 },
      ]);
    }
  });

  it('厨锅 / 砧板为半高板：不挡路、不透光、可挖回自身', () => {
    const reg = registry();
    for (const name of ['cooking_pot', 'cutting_board']) {
      const def = reg.byNameGet(name);
      expect(def.shape).toBe('slab');
      expect(def.solid).toBe(false);
      expect(def.opaque).toBe(false);
      expect(def.drops).toEqual([{ name: 'self' }]);
    }
  });
});

describe('农夫乐事 · 物品与食物数值', () => {
  it('四种种子可种植且不可食用', () => {
    for (const [seed, target] of Object.entries(SEEDS)) {
      expect(ITEMS[seed]?.plant).toBe(target);
      expect(ITEMS[seed]?.food).toBeUndefined();
      expect(FOOD_VALUES[seed]).toBeUndefined();
    }
  });

  it('18 种食材 / 半成品 / 菜肴都带食物值与专属贴图', () => {
    for (const name of FOODS) {
      const item = ITEMS[name];
      expect(item, `缺少物品 ${name}`).toBeTruthy();
      expect(item.food, `${name} 缺食物值`).toBeGreaterThan(0);
      expect(item.tile, `${name} 缺贴图`).toBeTruthy();
      expect(FOOD_VALUES[name]?.food, `${name} 未进 FOOD_VALUES`).toBe(item.food);
    }
    expect(FOODS.length).toBe(18);
  });

  it('食材图标与同名成熟作物方块的贴图区分（*_item）', () => {
    const reg = registry();
    for (const { crop } of CROPS) {
      expect(ITEMS[crop].tile).toBe(`${crop}_item`);
      expect(reg.byNameGet(crop).tiles.side).toBe(crop);
    }
  });

  it('厨锅菜肴比生鲜食材顶饱', () => {
    for (const recipe of COOKING_RECIPES) {
      expect(ITEMS[recipe.output].food).toBeGreaterThan(ITEMS[recipe.ingredients[0]].food);
    }
  });
});

describe('农夫乐事 · 合成与熔炼', () => {
  const grid = (size: number) => new Array<string | null>(size * size).fill(null);

  it('沃土：泥土 + 干草捆无序合成（2 格个人格可做）', () => {
    const cells = grid(2);
    cells[0] = 'dirt';
    cells[3] = 'hay_bale';
    const m = matchRecipe(cells, 2);
    expect(m?.recipe.id).toBe('rich_soil');
    expect(m?.result).toEqual({ material: 'rich_soil', count: 1 });
    // 无序：交换位置同样成立
    const swapped = grid(2);
    swapped[1] = 'hay_bale';
    swapped[2] = 'dirt';
    expect(matchRecipe(swapped, 2)?.recipe.id).toBe('rich_soil');
  });

  it('厨锅：铁锭 3×3 图案，2×2 个人格放不下', () => {
    const cells = grid(3);
    cells[0] = 'item:iron_ingot';
    cells[2] = 'item:iron_ingot';
    cells[3] = 'item:iron_ingot';
    cells[4] = 'item:iron_ingot';
    cells[5] = 'item:iron_ingot';
    expect(matchRecipe(cells, 3)?.recipe.id).toBe('cooking_pot');
    // 2×2 放不下：个人合成格里同样摆放不匹配
    const small = grid(2);
    small[0] = 'item:iron_ingot';
    small[1] = 'item:iron_ingot';
    small[2] = 'item:iron_ingot';
    small[3] = 'item:iron_ingot';
    expect(matchRecipe(small, 2)?.recipe.id).not.toBe('cooking_pot');
  });

  it('砧板：木板 + 木棍 2×2，任意木板都算', () => {
    for (const planks of CRAFTING_GROUPS.planks) {
      const cells = grid(2);
      cells[0] = planks;
      cells[1] = planks;
      cells[2] = 'item:stick';
      cells[3] = 'item:stick';
      expect(matchRecipe(cells, 2)?.recipe.id).toBe('cutting_board');
    }
  });

  it('灶台：圆石 + 煤（3×3 工作台）', () => {
    const cells = grid(3);
    cells[0] = 'cobblestone';
    cells[1] = 'cobblestone';
    cells[2] = 'cobblestone';
    cells[3] = 'cobblestone';
    cells[4] = 'item:coal';
    cells[5] = 'cobblestone';
    expect(matchRecipe(cells, 3)?.recipe.id).toBe('stove');
  });

  it('水果沙拉：四种水果无序合成，不下锅', () => {
    const cells = grid(2);
    cells[0] = 'item:sweet_berries';
    cells[1] = 'item:grapes';
    cells[2] = 'item:apple';
    cells[3] = 'item:nectar';
    const m = matchRecipe(cells, 2);
    expect(m?.recipe.id).toBe('fruit_salad');
    expect(m?.result.material).toBe('item:fruit_salad');
  });

  it('厨房配方严格：多放一个不相干材料就不匹配', () => {
    const cells = grid(3);
    cells[0] = 'cobblestone';
    cells[1] = 'cobblestone';
    cells[2] = 'cobblestone';
    cells[3] = 'cobblestone';
    cells[4] = 'item:coal';
    cells[5] = 'cobblestone';
    cells[7] = 'item:coal'; // 图案覆盖范围之外的第 5 块材料：整格作废
    expect(matchRecipe(cells, 3)?.recipe.id).not.toBe('stove');
  });

  it('厨房三件套的产物都是已注册方块', () => {
    const reg = registry();
    for (const name of ['cooking_pot', 'cutting_board', 'stove']) {
      const recipe = CRAFTING_RECIPES.find((r) => r.id === name);
      expect(recipe, `缺少配方 ${name}`).toBeTruthy();
      expect(recipe.result.material).toBe(name);
      expect(reg.byNameGet(name)).toBeTruthy();
    }
  });

  it('玉米可烤成烤玉米', () => {
    expect(smeltOutputOf('corn')).toBe('roasted_corn');
    expect(ITEMS.roasted_corn.food).toBeGreaterThan(ITEMS.corn.food);
  });

  it('recipeFits：厨锅 / 灶台需要 3×3，砧板 / 沃土 2×2 即可', () => {
    const recipe = (id: string) => {
      const r = CRAFTING_RECIPES.find((x) => x.id === id);
      expect(r, `缺少配方 ${id}`).toBeTruthy();
      return r;
    };
    expect(recipeFits(recipe('cooking_pot'), 2)).toBe(false);
    expect(recipeFits(recipe('cooking_pot'), 3)).toBe(true);
    expect(recipeFits(recipe('stove'), 2)).toBe(false);
    expect(recipeFits(recipe('stove'), 3)).toBe(true);
    expect(recipeFits(recipe('cutting_board'), 2)).toBe(true);
    expect(recipeFits(recipe('rich_soil'), 2)).toBe(true);
  });
});

describe('农夫乐事 · 砧板切配', () => {
  it('七条切配配方全部指向已注册的可食用半成品', () => {
    expect(Object.keys(CUTTING_RECIPES)).toEqual([
      'tomato',
      'cabbage',
      'onion',
      'corn',
      'beef',
      'porkchop',
      'rabbit_meat',
    ]);
    for (const [input, output] of Object.entries(CUTTING_RECIPES)) {
      expect(ITEMS[input], `缺少食材 ${input}`).toBeTruthy();
      expect(cutOutputOf(input)).toBe(output);
      expect(ITEMS[output], `缺少半成品 ${output}`).toBeTruthy();
    }
    expect(cutRegistry.all().length).toBe(7);
    expect(cutRegistry.get('beef')?.output).toBe('minced_meat');
  });

  it('不可切的材料返回 null', () => {
    expect(cutOutputOf('stone')).toBeNull();
    expect(cutOutputOf('item:iron_ingot')).toBeNull();
    expect(cutOutputOf('tomato_slices')).toBeNull();
  });
});

describe('农夫乐事 · 厨锅炖煮', () => {
  it('菜谱表自洽：id 唯一、食材与产物都已注册', () => {
    expect(new Set(COOKING_RECIPES.map((r) => r.id)).size).toBe(COOKING_RECIPES.length);
    expect(cookRegistry.all().length).toBe(7);
    for (const r of COOKING_RECIPES) {
      expect(r.seconds).toBeGreaterThan(0);
      expect(r.ingredients.length).toBeLessThanOrEqual(POT_CAPACITY);
      expect(ITEMS[r.output], `缺少菜品 ${r.output}`).toBeTruthy();
      for (const name of r.ingredients) expect(ITEMS[name], `缺少食材 ${name}`).toBeTruthy();
    }
  });

  it('热源只有营火与灶台', () => {
    expect(isHeatSourceName('campfire')).toBe(true);
    expect(isHeatSourceName('stove')).toBe(true);
    expect(isHeatSourceName('furnace')).toBe(false);
    expect(isHeatSourceName('dirt')).toBe(false);
  });

  it('只有菜谱里的食材能入锅', () => {
    expect(isCookingIngredient('tomato_slices')).toBe(true);
    expect(isCookingIngredient('rice')).toBe(true);
    expect(isCookingIngredient('iron_ingot')).toBe(false);
    const pots = new CookingPots();
    expect(pots.add(1, 2, 3, 'iron_ingot')).toBe(false);
    expect(potTotal(pots.cell(1, 2, 3))).toBe(0);
  });

  it('匹配严格：缺料、多料、份数不对都不出菜', () => {
    const soup = COOKING_RECIPES.find((r) => r.id === 'tomato_soup');
    expect(soup.ingredients).toEqual(['tomato_slices', 'tomato_slices', 'onion_slices']);
    const exact = new Map([
      ['tomato_slices', 2],
      ['onion_slices', 1],
    ]);
    expect(matchCooking(exact)?.id).toBe('tomato_soup');
    // 缺一份
    expect(
      matchCooking(
        new Map([
          ['tomato_slices', 1],
          ['onion_slices', 1],
        ]),
      ),
    ).toBeNull();
    // 多一样不相干的食材
    expect(
      matchCooking(
        new Map([
          ['tomato_slices', 2],
          ['onion_slices', 1],
          ['salt', 1],
        ]),
      ),
    ).toBeNull();
    // 份数不对
    expect(
      matchCooking(
        new Map([
          ['tomato_slices', 3],
          ['onion_slices', 1],
        ]),
      ),
    ).toBeNull();
    // 空锅
    expect(matchCooking(new Map())).toBeNull();
  });

  it('锅有容量上限，满了就投不进去', () => {
    const pots = new CookingPots();
    for (let i = 0; i < POT_CAPACITY; i++) expect(pots.add(0, 0, 0, 'tomato_slices')).toBe(true);
    expect(pots.canAdd(0, 0, 0, 'tomato_slices')).toBe(false);
    expect(pots.add(0, 0, 0, 'tomato_slices')).toBe(false);
    expect(potTotal(pots.cell(0, 0, 0))).toBe(POT_CAPACITY);
    // 另一口锅互不影响
    expect(pots.canAdd(1, 0, 0, 'tomato_slices')).toBe(true);
    expect(pots.add(1, 0, 0, 'tomato_slices')).toBe(true);
    // 非菜谱食材 canAdd 直接拒绝
    expect(pots.canAdd(2, 0, 0, 'iron_ingot')).toBe(false);
  });

  it('有热源才计时：到点出菜并回调，食材清空', () => {
    const pots = new CookingPots();
    for (const name of ['tomato_slices', 'tomato_slices', 'onion_slices']) pots.add(2, 5, 7, name);
    expect(pots.recipeOf(pots.cell(2, 5, 7))?.id).toBe('tomato_soup');

    // 没有热源：进度始终为 0
    pots.tick(30, () => false);
    expect(pots.cell(2, 5, 7).progress).toBe(0);
    expect(pots.cell(2, 5, 7).output).toBeNull();

    const cooked: string[] = [];
    pots.tick(
      4,
      () => true,
      (_x, _y, _z, r) => cooked.push(r.id),
    );
    expect(pots.cell(2, 5, 7).progress).toBe(4);
    expect(cooked).toEqual([]);
    pots.tick(
      4,
      () => true,
      (_x, _y, _z, r) => cooked.push(r.id),
    );
    expect(cooked).toEqual(['tomato_soup']);
    const cell = pots.cell(2, 5, 7);
    expect(cell.ingredients.size).toBe(0);
    expect(cell.progress).toBe(0);
    expect(cell.output).toEqual({ material: 'tomato_soup', count: 1 });
  });

  it('更久的菜按各自秒数出锅', () => {
    const pots = new CookingPots();
    for (const name of ['shredded_cabbage', 'shredded_cabbage', 'minced_meat', 'rice']) pots.add(0, 1, 0, name);
    pots.tick(9.9, () => true);
    expect(pots.cell(0, 1, 0).output).toBeNull();
    pots.tick(0.2, () => true);
    expect(pots.cell(0, 1, 0).output?.material).toBe('cabbage_roll');
  });

  it('锅里有出菜时不能再投料；取走后可以继续做', () => {
    const pots = new CookingPots();
    for (const name of ['cod', 'tomato_slices', 'onion_slices']) pots.add(3, 3, 3, name);
    pots.tick(8, () => true);
    expect(pots.add(3, 3, 3, 'tomato_slices')).toBe(false);
    expect(pots.takeOutput(3, 3, 3)).toEqual({ material: 'fish_stew', count: 1 });
    expect(pots.cell(3, 3, 3).output).toBeNull();
    expect(pots.takeOutput(3, 3, 3)).toBeNull();
    expect(pots.add(3, 3, 3, 'tomato_slices')).toBe(true);
  });

  it('食材对不上菜谱时不攒半熟进度', () => {
    const pots = new CookingPots();
    pots.add(0, 0, 0, 'tomato_slices');
    pots.tick(5, () => true);
    expect(pots.cell(0, 0, 0).progress).toBe(0);
    // 撤走热源同样清零
    for (const name of ['tomato_slices', 'tomato_slices', 'onion_slices']) pots.add(1, 0, 0, name);
    pots.tick(5, () => true);
    expect(pots.cell(1, 0, 0).progress).toBe(5);
    pots.tick(1, () => false);
    expect(pots.cell(1, 0, 0).progress).toBe(0);
  });

  it('挖掉厨锅时释放状态并返回锅里全部东西', () => {
    const pots = new CookingPots();
    pots.add(4, 4, 4, 'tomato');
    pots.add(4, 4, 4, 'cabbage');
    expect(pots.take(4, 4, 4)).toEqual({
      ingredients: [
        ['cabbage', 1],
        ['tomato', 1],
      ],
      output: null,
    });
    expect(pots.take(4, 4, 4)).toBeNull();
    expect(pots.cell(4, 4, 4).ingredients.size).toBe(0);
  });

  it('存档往返：食材 / 出菜 / 进度保持一致', () => {
    const pots = new CookingPots();
    for (const name of ['rice', 'egg', 'onion_slices', 'corn_kernels']) pots.add(-3, 40, 12, name);
    pots.tick(2.345, () => true);
    pots.add(5, 5, 5, 'tomato');
    pots.cell(5, 5, 5).output = { material: 'tomato_soup', count: 1 };

    const data = JSON.parse(JSON.stringify(pots.serialize()));
    const restored = new CookingPots();
    restored.restore(data);
    expect(restored.serialize()).toEqual(pots.serialize());
    expect(restored.cell(-3, 40, 12).progress).toBe(2.35);
    expect(restored.recipeOf(restored.cell(-3, 40, 12))?.id).toBe('fried_rice');
    expect(restored.cell(5, 5, 5).output).toEqual({ material: 'tomato_soup', count: 1 });
    // 空锅不进存档
    expect(restored.serialize().length).toBe(2);
  });

  it('未注册食材在注册完成后降级取出，不吞也不报错', () => {
    const pots = new CookingPots();
    pots.add(0, 0, 0, 'tomato_slices');
    // 模拟旧档里来自已卸载 mod 的食材 / 出菜（add 只收菜谱食材，这里直接写入存档形态）
    pots.cell(0, 0, 0).ingredients.set('ghost_pepper', 1);
    pots.cell(1, 0, 0).output = { material: 'ghost_soup', count: 1 };
    pots.cell(1, 0, 0).progress = 3;
    const warnings: string[] = [];
    const degraded = pots.degradeUnknown((m) => m in ITEMS, warnings);
    expect(degraded).toBe(2);
    expect(warnings.length).toBe(2);
    expect(pots.cell(0, 0, 0).ingredients.has('tomato_slices')).toBe(true);
    expect(pots.cell(0, 0, 0).ingredients.has('ghost_pepper')).toBe(false);
    expect(pots.cell(1, 0, 0).output).toBeNull();
    expect(pots.cell(1, 0, 0).progress).toBe(0);
  });

  it('载档过滤：差分里该坐标已不是厨锅的条目丢弃', () => {
    const pots = new CookingPots();
    pots.add(1, 1, 1, 'tomato');
    pots.add(2, 2, 2, 'cabbage');
    const cells = pots.serialize();
    const potId = registry().byNameGet('cooking_pot').id;
    const edits = new Map<string, number>([
      ['1,1,1', potId], // 仍是厨锅：保留
      ['2,2,2', 5], // 已被换成别的方块：丢弃
    ]);
    const kept = filterPotSaves(cells, edits, potId);
    expect(kept.map((c) => c.pos)).toEqual([[1, 1, 1]]);
    // 差分里没有该坐标（方块实体未被编辑过）：保留
    expect(filterPotSaves(cells, new Map(), potId).length).toBe(2);
  });
});

describe('农夫乐事 · 存档校验', () => {
  const base = () => ({
    version: 3,
    seed: 1,
    mode: 'survival',
    palette: ['air', 'cooking_pot'],
    edits: [['1,1,1', 1]],
    player: { x: 0, y: 40, z: 0, yaw: 0, pitch: 0, fly: false },
    survival: { health: 20, hunger: 20, breath: 10, inventory: [], spawn: { x: 0, y: 40, z: 0 } },
    dayTime: 0.5,
    hotbar: new Array(9).fill(null),
    slot: 0,
    settings: { sound: true, renderDistance: 8, sensitivity: 1, fov: 70 },
    savedAt: 1,
  });

  it('旧档缺省 cookingPots 仍通过', () => {
    expect(validateSave(base())).toBe(true);
  });

  it('合法的厨锅快照通过，形状不对的拒绝', () => {
    const ok = base() as Record<string, unknown>;
    ok.cookingPots = {
      v: 1,
      cells: [{ pos: [1, 1, 1], ingredients: [['tomato_slices', 2]], output: null, progress: 3.5 }],
    };
    expect(validateSave(ok)).toBe(true);

    const badVersion = base() as Record<string, unknown>;
    badVersion.cookingPots = { v: 2, cells: [] };
    expect(validateSave(badVersion)).toBe(false);

    const badSlot = base() as Record<string, unknown>;
    badSlot.cookingPots = {
      v: 1,
      cells: [{ pos: [1, 1, 1], ingredients: [['tomato_slices', 0]], output: null, progress: 0 }],
    };
    expect(validateSave(badSlot)).toBe(false);

    const badY = base() as Record<string, unknown>;
    badY.cookingPots = {
      v: 1,
      cells: [{ pos: [1, WORLD_HEIGHT, 1], ingredients: [], output: null, progress: 0 }],
    };
    expect(validateSave(badY)).toBe(false);

    const badProgress = base() as Record<string, unknown>;
    badProgress.cookingPots = {
      v: 1,
      cells: [{ pos: [1, 1, 1], ingredients: [], output: null, progress: 999 }],
    };
    expect(validateSave(badProgress)).toBe(false);
  });
});

describe('农夫乐事 · 作物生长（随机刻）', () => {
  function makeWorld(seed = 20261113) {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const ids = {
      bedrock: reg.byNameGet('bedrock').id,
      stone: reg.byNameGet('stone').id,
      dirt: reg.byNameGet('dirt').id,
      grass: reg.byNameGet('grass').id,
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
    const id = (n: string) => reg.byNameGet(n).id;
    const botany = new Botany(world, reg, seed, events, { interval: 0.35, attempts: 1, radius: 8 });
    return { reg, world, botany, id };
  }
  const get = (t: ReturnType<typeof makeWorld>, x: number, y: number, z: number) => t.world.getBlock(x, y, z);
  const put = (t: ReturnType<typeof makeWorld>, x: number, y: number, z: number, name: string) =>
    t.world.setBlock(x, y, z, t.id(name));
  const until = (
    t: ReturnType<typeof makeWorld>,
    x: number,
    y: number,
    z: number,
    pred: () => boolean,
    tries = 4000,
  ) => {
    for (let i = 0; i < tries; i++) {
      t.botany.tickAt(x, y, z, 1);
      if (pred()) return i + 1;
    }
    return -1;
  };

  it('四种作物沿「苗 → 生长 → 成熟」推进，且不会越级', () => {
    const t = makeWorld();
    for (const { crop } of CROPS) {
      put(t, 3, 21, 3, `${crop}_seedling`);
      until(t, 3, 21, 3, () => get(t, 3, 21, 3) === t.id(`${crop}_growing`));
      expect(get(t, 3, 21, 3), `${crop} 苗未长成生长株`).toBe(t.id(`${crop}_growing`));
      until(t, 3, 21, 3, () => get(t, 3, 21, 3) === t.id(crop));
      expect(get(t, 3, 21, 3), `${crop} 未成熟`).toBe(t.id(crop));
      // 成熟后不再变化
      for (let i = 0; i < 50; i++) t.botany.tickAt(3, 21, 3, 1);
      expect(get(t, 3, 21, 3)).toBe(t.id(crop));
      t.world.setBlock(3, 21, 3, 0);
    }
  });

  it('光照不足不生长', () => {
    const t = makeWorld();
    put(t, 6, 21, 6, 'tomato_seedling');
    for (let i = 0; i < 300; i++) t.botany.tickAt(6, 21, 6, 0);
    expect(get(t, 6, 21, 6)).toBe(t.id('tomato_seedling'));
  });

  it('支撑方块被拆后枯萎', () => {
    const t = makeWorld();
    put(t, 8, 21, 8, 'corn_seedling');
    t.world.setBlock(8, 20, 8, 0);
    until(t, 8, 21, 8, () => get(t, 8, 21, 8) === 0);
    expect(get(t, 8, 21, 8)).toBe(0);
  });

  it('沃土让作物生长明显更快', () => {
    const t = makeWorld();
    const measure = (soil: string, x0: number): number => {
      let total = 0;
      for (let i = 0; i < 8; i++) {
        const x = x0 + i;
        put(t, x, 20, 12, soil);
        put(t, x, 21, 12, 'cabbage_seedling');
        const n = until(t, x, 21, 12, () => get(t, x, 21, 12) === t.id('cabbage_growing'));
        expect(n).toBeGreaterThan(0);
        total += n;
        t.world.setBlock(x, 21, 12, 0);
      }
      return total;
    };
    const onDirt = measure('dirt', 0);
    const onRich = measure('rich_soil', 8);
    expect(onRich).toBeLessThan(onDirt);
  });

  it('成熟株带采集特性：蓄能后右键可再采 1 份食材', () => {
    for (const { crop } of CROPS) {
      expect(PLANT_TRAITS[`${crop}_seedling`]?.harvest).toBeUndefined();
      expect(PLANT_TRAITS[crop]?.harvest).toEqual({ item: `item:${crop}`, count: 1 });
    }
  });
});

describe('农夫乐事 · 图集 tile 动态核验', () => {
  it('22 张方块面 + 22 张物品图标全部真实注册且有像素', () => {
    class FakeImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
    (globalThis as unknown as { ImageData: unknown }).ImageData = FakeImageData;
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
    const fakeCanvas = () => ({
      width: 0,
      height: 0,
      style: {},
      getContext: () => makeContext(),
    });
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
    };

    const atlas = new TextureAtlas();
    const reg = registry();
    const blockTiles = new Set<string>();
    for (const name of NEW_BLOCKS) {
      const def = reg.byNameGet(name);
      for (const tile of [def.tiles.top, def.tiles.bottom, def.tiles.side]) blockTiles.add(tile);
    }
    const itemTiles = new Set<string>([...Object.keys(SEEDS), ...FOODS.map((n) => ITEMS[n].tile)]);
    expect(blockTiles.size).toBe(22);
    expect(itemTiles.size).toBe(22);
    for (const name of [...blockTiles, ...itemTiles]) {
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      const idx = atlas.tileNames().indexOf(name);
      expect(idx).toBeGreaterThanOrEqual(0);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      // 幼苗贴图本来就只有十几个像素，门槛取 10：空 tile / 只画了一两像素的算失败
      expect(nonZero, `tile ${name} 像素为空`).toBeGreaterThan(10);
    }
  });
});
