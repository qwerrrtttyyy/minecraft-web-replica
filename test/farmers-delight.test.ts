/**
 * 农夫乐事（1.6.9）纯逻辑回归：方块 / 物品 / 配方 / 切配 / 汤锅 / 存档 / 作物链 / 图集。
 * 直吃 src TS，不需要 WebGL / three 运行时（与 test:vitest 其余入口同一口径）。
 */

import { describe, expect, it } from 'vitest';
import { FOOD_VALUES } from '../src/core/tuning';
import { CHUNK_SIZE as CS } from '../src/core/types';
import { TextureAtlas } from '../src/gfx/atlas';
import {
  COOK_SECONDS,
  COOKING_RECIPES,
  CookingPots,
  CUTTING_RECIPES,
  cutOutputOf,
  filterPotSaves,
  isHeatSource,
  isKnownDish,
  isKnownPotMaterial,
  matchCookingRecipe,
  POT_CAPACITY,
  useCookingPot,
  useCuttingBoard,
} from '../src/player/cooking';
import { CRAFTING_RECIPES, matchRecipe } from '../src/player/crafting';
import { ITEMS, SurvivalState } from '../src/player/survival';
import { normalizeSave, sanitizePotSlots } from '../src/save/save';
import { EventService } from '../src/services/events/EventService';
import { BlockRegistry, MOD_BLOCK_ID_CAPACITY, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import { Botany } from '../src/world/botany';
import { PLANT_TRAITS } from '../src/world/plantTraits';
import { World } from '../src/world/world';

const registry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};

const makeSurvival = () => {
  const reg = registry();
  const survival = new SurvivalState(new EventService(), reg);
  survival.mode = 'survival';
  return { reg, survival };
};

const CROPS = ['tomato', 'cabbage', 'onion', 'corn'] as const;

describe('农夫乐事 · 方块与 id 账本', () => {
  it('16 个方块末位追加在 333~348（后续原版还原 / 绘画台 / 村民职业与工作站 / 动态海洋 365~376 / 箱子 377），mod 分配器顺延到 390（雪层家族、潮涌核心与信标之后）', () => {
    const reg = registry();
    const ids = [
      'rich_soil',
      'tomato_stage0',
      'tomato_stage1',
      'tomato_stage2',
      'cabbage_stage0',
      'cabbage_stage1',
      'cabbage_stage2',
      'onion_stage0',
      'onion_stage1',
      'onion_stage2',
      'corn_stage0',
      'corn_stage1',
      'corn_stage2',
      'stove',
      'cooking_pot',
      'cutting_board',
    ].map((name) => reg.byNameGet(name)?.id);
    expect(ids).toEqual(Array.from({ length: 16 }, (_, i) => 333 + i));
    expect(MOD_BLOCK_ID_START).toBe(390);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65146);
    expect(reg.all().length).toBe(346);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(389);
  });

  it('作物是十字面且不可碰撞，厨房三件套是立方体', () => {
    const reg = registry();
    for (const crop of CROPS) {
      for (const stage of [0, 1, 2]) {
        const def = reg.byNameGet(`${crop}_stage${stage}`);
        expect(def?.shape).toBe('cross');
        expect(def?.solid).toBe(false);
        expect(def?.sound).toBe('plant');
        expect(def?.tiles.side).toBe(`${crop}_stage${stage}`);
      }
    }
    expect(reg.byNameGet('tomato_stage0')?.crossHeight).toBe(0.3);
    expect(reg.byNameGet('corn_stage2')?.crossHeight).toBe(1);
    expect(reg.byNameGet('stove')?.tiles.top).toBe('stove_top');
    expect(reg.byNameGet('cooking_pot')?.tiles.bottom).toBe('cooking_pot_bottom');
    expect(reg.byNameGet('cutting_board')?.sound).toBe('wood');
    expect(reg.byNameGet('rich_soil')?.tiles.bottom).toBe('dirt');
  });

  it('未成熟只掉种子，成熟掉食材 + 2 份种子', () => {
    const reg = registry();
    for (const crop of CROPS) {
      const young = reg.byNameGet(`${crop}_stage0`)!.drops;
      const ripe = reg.byNameGet(`${crop}_stage2`)!.drops;
      expect(young).toEqual([{ name: `item:${crop}_seeds` }]);
      expect(ripe).toEqual([{ name: `item:${crop}` }, { name: `item:${crop}_seeds`, count: 2 }]);
    }
    // 草丛是四种蔬菜种子的野外来源
    const grass = reg.byNameGet('tall_grass')!.drops;
    for (const crop of CROPS) expect(grass.some((d) => d.name === `item:${crop}_seeds`)).toBe(true);
  });
});

describe('农夫乐事 · 物品与食物数值', () => {
  it('22 个物品全部注册，种子指向 stage0 方块', () => {
    const names = [
      'tomato_seeds',
      'cabbage_seeds',
      'onion_seeds',
      'corn_seeds',
      'tomato',
      'cabbage',
      'onion',
      'corn',
      'diced_tomato',
      'shredded_cabbage',
      'sliced_onion',
      'corn_kernels',
      'minced_garlic',
      'tomato_soup',
      'onion_omelette',
      'tomato_egg_stirfry',
      'garlic_cabbage',
      'corn_chowder',
      'cabbage_roll',
      'corn_porridge',
      'country_stew',
      'farmers_feast',
    ];
    for (const name of names) expect(ITEMS[name], `缺物品 ${name}`).toBeDefined();
    for (const crop of CROPS) expect(ITEMS[`${crop}_seeds`].plant).toBe(`${crop}_stage0`);
  });

  it('食材与菜肴可食用且数值取自 FOOD_VALUES，半成品不可食用', () => {
    for (const name of ['tomato', 'cabbage', 'onion', 'corn', ...COOKING_RECIPES.map((r) => r.output)]) {
      expect(ITEMS[name].food).toBe(FOOD_VALUES[name].food);
      expect(ITEMS[name].saturation).toBe(FOOD_VALUES[name].saturation);
    }
    for (const name of ['diced_tomato', 'shredded_cabbage', 'sliced_onion', 'corn_kernels', 'minced_garlic']) {
      expect(ITEMS[name].food).toBeUndefined();
    }
    // 农夫盛宴是全游戏最顶的一档（12 / 7.2），高于农家炖菜
    expect(FOOD_VALUES.farmers_feast.food).toBe(12);
    expect(FOOD_VALUES.country_stew.food).toBe(9);
  });
});

describe('农夫乐事 · 合成配方', () => {
  const grid3 = (rows: string[], map: Record<string, string>) =>
    rows
      .join('')
      .split('')
      .map((ch) => (ch === ' ' ? null : map[ch]));

  it('沃土 / 砧板 / 灶台 / 汤锅四条配方按设计匹配', () => {
    const recipes = CRAFTING_RECIPES.filter((r) =>
      ['rich_soil', 'cutting_board', 'stove', 'cooking_pot'].includes(r.id),
    );
    expect(recipes).toHaveLength(4);

    // 沃土：无序，泥土 + 肥料（顺序无关）
    expect(matchRecipe(['item:fertilizer', 'dirt', null, null], 2)?.recipe.id).toBe('rich_soil');
    // 砧板：2×2，上木板下木棍
    expect(matchRecipe(['oak_planks', 'oak_planks', 'item:stick', 'item:stick'], 2)?.recipe.id).toBe('cutting_board');
    // 灶台：上排圆石 + 中间嵌煤
    const stove = grid3(['CCC', 'CFC'], { C: 'cobblestone', F: 'item:coal' });
    expect(matchRecipe(stove, 3)?.recipe.id).toBe('stove');
    // 汤锅：铁锭围出锅口
    const pot = grid3(['I I', 'III'], { I: 'item:iron_ingot' });
    expect(matchRecipe(pot, 3)?.recipe.id).toBe('cooking_pot');
  });

  it('灶台与熔炉形状不同，3×3 网格不会撞车', () => {
    const furnace = grid3(['CCC', 'C C', 'CCC'], { C: 'cobblestone' });
    expect(matchRecipe(furnace, 3)?.recipe.id).toBe('furnace');
    // 多一个不相干材料就不该匹配灶台
    const wrong = grid3(['CCC', 'CFX'], { C: 'cobblestone', F: 'item:coal', X: 'dirt' });
    expect(matchRecipe(wrong, 3)?.recipe.id).not.toBe('stove');
  });
});

describe('农夫乐事 · 砧板切配', () => {
  it('五种食材可切，产物唯一', () => {
    expect(CUTTING_RECIPES).toEqual({
      tomato: 'diced_tomato',
      cabbage: 'shredded_cabbage',
      onion: 'sliced_onion',
      corn: 'corn_kernels',
      garlic: 'minced_garlic',
    });
    expect(cutOutputOf('porkchop')).toBeNull();
  });

  it('空手 / 不可切 / 产出堆满 999 的边界', () => {
    const { survival } = makeSurvival();
    expect(useCuttingBoard(survival, null).result).toBe('empty');
    survival.addItem('porkchop', 1);
    expect(useCuttingBoard(survival, { kind: 'item', id: 'porkchop' }).result).toBe('not-cuttable');
    expect(survival.countStack({ kind: 'item', id: 'porkchop' })).toBe(1);

    survival.addItem('tomato', 1);
    const cut = useCuttingBoard(survival, { kind: 'item', id: 'tomato' });
    expect(cut).toEqual({ result: 'cut', input: 'tomato', output: 'diced_tomato' });
    expect(survival.countStack({ kind: 'item', id: 'tomato' })).toBe(0);
    expect(survival.countStack({ kind: 'item', id: 'diced_tomato' })).toBe(1);

    // 产出已堆满 999：先查满再扣料，原料不能白扣
    survival.addItem('tomato', 1);
    survival.addItem('diced_tomato', 999);
    expect(useCuttingBoard(survival, { kind: 'item', id: 'tomato' }).result).toBe('full');
    expect(survival.countStack({ kind: 'item', id: 'tomato' })).toBe(1);
  });
});

describe('农夫乐事 · 汤锅严格匹配', () => {
  it('多重集严格相等才出菜', () => {
    const needs = (recipe: CookingRecipe) => recipe.needs.map(([material, count]) => ({ material, count }));
    const soup = COOKING_RECIPES.find((r) => r.output === 'tomato_soup')!;
    expect(matchCookingRecipe(needs(soup))?.output).toBe('tomato_soup');
    // 缺一份
    expect(
      matchCookingRecipe([
        { material: 'diced_tomato', count: 1 },
        { material: 'sliced_onion', count: 1 },
      ]),
    ).toBeNull();
    // 多一份不相干材料
    expect(
      matchCookingRecipe([
        { material: 'diced_tomato', count: 2 },
        { material: 'sliced_onion', count: 1 },
        { material: 'egg', count: 1 },
      ]),
    ).toBeNull();
    // 空锅
    expect(matchCookingRecipe([])).toBeNull();
    // 份数对但材料不对
    expect(
      matchCookingRecipe([
        { material: 'diced_tomato', count: 2 },
        { material: 'corn_kernels', count: 1 },
      ]),
    ).toBeNull();
  });

  it('九道菜的每种材料都可下锅、每个菜名都已注册', () => {
    expect(COOKING_RECIPES).toHaveLength(9);
    for (const recipe of COOKING_RECIPES) {
      expect(isKnownDish(recipe.output)).toBe(true);
      expect(ITEMS[recipe.output]).toBeDefined();
      for (const [material] of recipe.needs) {
        expect(isKnownPotMaterial(material), `材料 ${material} 不可下锅`).toBe(true);
        expect(ITEMS[material], `材料 ${material} 未注册`).toBeDefined();
      }
    }
    expect(isKnownPotMaterial('dirt')).toBe(false);
    // 农夫盛宴刚好用满容量
    expect(COOKING_RECIPES.find((r) => r.output === 'farmers_feast')!.needs.reduce((n, [, c]) => n + c, 0)).toBe(
      POT_CAPACITY,
    );
  });
});

type CookingRecipe = (typeof COOKING_RECIPES)[number];

describe('农夫乐事 · 汤锅运行时', () => {
  it('下锅受容量限制，空手可取回最后放入的一份', () => {
    const { survival } = makeSurvival();
    const pots = new CookingPots();
    survival.addItem('diced_tomato', 10);
    survival.addItem('egg', 10);

    expect(useCookingPot(pots, survival, 1, 2, 3, { kind: 'item', id: 'diced_tomato' })).toEqual({
      result: 'added',
      material: 'diced_tomato',
      count: 6,
    });
    expect(pots.total(1, 2, 3)).toBe(POT_CAPACITY);
    expect(survival.countStack({ kind: 'item', id: 'diced_tomato' })).toBe(4);
    // 满了：再放不进去，背包也不扣
    expect(useCookingPot(pots, survival, 1, 2, 3, { kind: 'item', id: 'egg' }).result).toBe('full');
    expect(survival.countStack({ kind: 'item', id: 'egg' })).toBe(10);

    // 不可下锅的材料
    survival.addItem('dirt', 1);
    expect(useCookingPot(pots, survival, 1, 2, 3, { kind: 'item', id: 'dirt' }).result).toBe('not-ingredient');

    // 空手：取回最后放入的一份（这里是番茄丁），放错料不至于卡死整口锅
    expect(useCookingPot(pots, survival, 1, 2, 3, null)).toEqual({
      result: 'returned',
      material: 'diced_tomato',
      count: 1,
    });
    expect(pots.total(1, 2, 3)).toBe(POT_CAPACITY - 1);
    expect(survival.countStack({ kind: 'item', id: 'diced_tomato' })).toBe(5);
    // 空锅 + 空手：什么都不发生
    expect(useCookingPot(pots, survival, 9, 9, 9, null).result).toBe('empty');
  });

  it('受热才推进；未受热保留进度；成菜后清空材料并可取走', () => {
    const { survival } = makeSurvival();
    const pots = new CookingPots();
    pots.add(0, 0, 0, 'diced_tomato', 2);
    pots.add(0, 0, 0, 'sliced_onion', 1);
    const cold = () => false;
    const hot = () => true;

    pots.tick(5, cold);
    expect(pots.cell(0, 0, 0).progress).toBe(0);
    pots.tick(4, hot);
    expect(pots.cell(0, 0, 0).progress).toBe(4);
    // 挪开灶台：进度保留不丢
    pots.tick(10, cold);
    expect(pots.cell(0, 0, 0).progress).toBe(4);

    const cooked: string[] = [];
    pots.tick(COOK_SECONDS - 4, hot, (_x, _y, _z, recipe) => cooked.push(recipe.output));
    expect(cooked).toEqual(['tomato_soup']);
    expect(pots.cell(0, 0, 0).ingredients).toEqual([]);
    expect(pots.cell(0, 0, 0).output).toEqual({ material: 'tomato_soup', count: 1 });

    // 有产出时优先取菜
    expect(useCookingPot(pots, survival, 0, 0, 0, { kind: 'item', id: 'diced_tomato' })).toEqual({
      result: 'took-output',
      material: 'tomato_soup',
      count: 1,
    });
    expect(survival.countStack({ kind: 'item', id: 'tomato_soup' })).toBe(1);
    expect(pots.cell(0, 0, 0).output).toBeNull();
  });

  it('放错料进度归零；产出槽堆着别的菜时暂停', () => {
    const pots = new CookingPots();
    pots.add(0, 0, 0, 'diced_tomato', 2);
    pots.add(0, 0, 0, 'sliced_onion', 1);
    pots.tick(6, () => true);
    expect(pots.cell(0, 0, 0).progress).toBe(6);
    pots.add(0, 0, 0, 'egg', 1); // 多一份不相干材料 → 不成菜
    pots.tick(1, () => true);
    expect(pots.cell(0, 0, 0).progress).toBe(0);

    const pots2 = new CookingPots();
    pots2.add(1, 0, 0, 'corn_kernels', 2);
    pots2.add(1, 0, 0, 'rice', 1);
    pots2.cell(1, 0, 0).output = { material: 'tomato_soup', count: 1 };
    pots2.tick(COOK_SECONDS + 1, () => true);
    expect(pots2.cell(1, 0, 0).output).toEqual({ material: 'tomato_soup', count: 1 });
    expect(pots2.cell(1, 0, 0).ingredients).toHaveLength(2);
  });

  it('汤锅被挖掉时内容整体返回，状态释放', () => {
    const pots = new CookingPots();
    pots.add(2, 3, 4, 'diced_tomato', 2);
    pots.add(2, 3, 4, 'sliced_onion', 1);
    pots.cell(2, 3, 4).output = { material: 'tomato_soup', count: 2 };
    const contents = pots.take(2, 3, 4);
    expect(contents.ingredients).toEqual([
      { material: 'diced_tomato', count: 2 },
      { material: 'sliced_onion', count: 1 },
    ]);
    expect(contents.output).toEqual({ material: 'tomato_soup', count: 2 });
    expect(pots.cells.size).toBe(0);
  });

  it('受热判据：只有正下方是灶台 / 营火才算受热', () => {
    expect(isHeatSource('stove')).toBe(true);
    expect(isHeatSource('campfire')).toBe(true);
    expect(isHeatSource('furnace')).toBe(false);
    expect(isHeatSource('air')).toBe(false);
  });
});

describe('农夫乐事 · 存档', () => {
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

  it('cookingPots 可选；结构校验拒绝越界 y / 非法份数 / 越界进度', () => {
    // 旧档没有该字段：照常通过
    expect(normalizeSave(baseSave())).not.toBeNull();

    const cell = { pos: [1, 2, 3], ingredients: [['diced_tomato', 2]], output: null, progress: 3.5 };
    const withPots = { ...baseSave(), cookingPots: { v: 1 as const, cells: [cell] } };
    expect(normalizeSave(withPots)).not.toBeNull();

    const bad = (patch: Record<string, unknown>) =>
      normalizeSave({ ...baseSave(), cookingPots: { v: 1, cells: [{ ...cell, ...patch }] } });
    expect(bad({ pos: [1, 256, 3] })).toBeNull(); // y 越界
    expect(bad({ pos: [1, -1, 3] })).toBeNull();
    expect(bad({ ingredients: [['diced_tomato', 0]] })).toBeNull(); // 份数下限
    expect(bad({ ingredients: [['diced_tomato', 1000]] })).toBeNull(); // 份数上限
    expect(bad({ progress: 61 })).toBeNull(); // 进度上限
    expect(bad({ progress: -1 })).toBeNull();
  });

  it('导入降级只清未注册材料，其余内容完好并留下警告', () => {
    const save = {
      ...baseSave(),
      cookingPots: {
        v: 1 as const,
        cells: [
          {
            pos: [1, 2, 3] as [number, number, number],
            ingredients: [
              ['mod:unknown_spice', 1],
              ['diced_tomato', 2],
            ] as [string, number][],
            output: ['mod:unknown_dish', 1] as [string, number],
            progress: 4.2,
          },
        ],
      },
    };
    const out = normalizeSave(save);
    expect(out).not.toBeNull();
    // 载档只做结构校验：材料原样保留（此刻 mod 还没注册）
    expect(out!.cookingPots!.cells[0].ingredients).toEqual([
      ['mod:unknown_spice', 1],
      ['diced_tomato', 2],
    ]);

    const warnings: string[] = [];
    expect(sanitizePotSlots(out!.cookingPots!, warnings)).toBe(2);
    const cell = out!.cookingPots!.cells[0];
    expect(cell.ingredients).toEqual([['diced_tomato', 2]]);
    expect(cell.output).toBeNull();
    expect(cell.progress).toBe(4.2);
    expect(warnings).toHaveLength(2);
    expect(out!.seed).toBe(12345);
  });

  it('filterPotSaves 按存档差分过滤：不再是汤锅的坐标直接丢弃', () => {
    const cells = [
      {
        pos: [1, 2, 3] as [number, number, number],
        ingredients: [['diced_tomato', 2]] as [string, number][],
        output: null,
        progress: 0,
      },
      {
        pos: [4, 5, 6] as [number, number, number],
        ingredients: [] as [string, number][],
        output: ['tomato_soup', 1] as [string, number],
        progress: 0,
      },
    ];
    const edits = new Map<string, number>([
      ['1,2,3', 999], // 该坐标已被改成别的方块
      ['4,5,6', 347], // 仍是汤锅
    ]);
    const kept = filterPotSaves(cells, edits, 347);
    expect(kept).toHaveLength(1);
    expect(kept[0].pos).toEqual([4, 5, 6]);
    // 差分里没有的坐标（区块未生成时 getBlock 返回 air，不能据此丢弃）保留
    expect(filterPotSaves(cells, new Map(), 347)).toHaveLength(2);
  });
});

describe('农夫乐事 · 作物链', () => {
  function makeWorld(seed = 20261115) {
    const reg = registry();
    const id = (name: string) => {
      const def = reg.byNameGet(name);
      if (!def) throw new Error(`缺少方块 ${name}`);
      return def.id;
    };
    const bedrock = id('bedrock');
    const stone = id('stone');
    const dirt = id('dirt');
    const grass = id('grass');
    const generator = {
      seed,
      surfaceHeight: () => 20,
      biomeAt: () => 'plains',
      generateChunk(_cx: number, _cz: number, data: Uint16Array) {
        const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
        for (let z = 0; z < CS; z++) {
          for (let x = 0; x < CS; x++) {
            data[idx(x, 0, z)] = bedrock;
            for (let y = 1; y <= 18; y++) data[idx(x, y, z)] = stone;
            data[idx(x, 19, z)] = dirt;
            data[idx(x, 20, z)] = grass;
          }
        }
      },
    };
    const events = new EventService();
    const world = new World(reg, generator as never, events);
    world.ensureChunk(0, 0);
    world.ensureChunk(1, 0);
    const botany = new Botany(world, reg, seed, events, { interval: 0.35, attempts: 1, radius: 8 });
    return { reg, world, botany, id };
  }

  it('作物按 stage0 → stage1 → stage2 生长，成熟后停住', () => {
    const t = makeWorld();
    t.world.setBlock(5, 21, 5, t.id('tomato_stage0'));
    const until = (pred: () => boolean, tries = 4000) => {
      for (let i = 0; i < tries; i++) {
        t.botany.tickAt(5, 21, 5, 1);
        if (pred()) return true;
      }
      return false;
    };
    expect(until(() => t.world.getBlock(5, 21, 5) === t.id('tomato_stage1'))).toBe(true);
    expect(until(() => t.world.getBlock(5, 21, 5) === t.id('tomato_stage2'))).toBe(true);
    // 成熟后不再推进
    for (let i = 0; i < 50; i++) t.botany.tickAt(5, 21, 5, 1);
    expect(t.world.getBlock(5, 21, 5)).toBe(t.id('tomato_stage2'));
    // 成熟阶段登记了可采收的食材
    expect(PLANT_TRAITS.tomato_stage2.harvest).toEqual({ item: 'item:tomato', count: 1 });
    expect(PLANT_TRAITS.tomato_stage0.harvest).toBeUndefined();
  });

  it('失去支撑即枯萎', () => {
    const t = makeWorld();
    t.world.setBlock(6, 21, 6, t.id('cabbage_stage0'));
    t.world.setBlock(6, 20, 6, 0); // 挖掉脚下
    t.botany.tickAt(6, 21, 6, 1);
    expect(t.world.getBlock(6, 21, 6)).toBe(0);
  });

  it('沃土生长概率翻倍（0.22 → 0.44，实测统计）', () => {
    const t = makeWorld();
    const rich = t.id('rich_soil');
    let onDirt = 0;
    let onRich = 0;
    // 每个坐标只刻一次：能量预充到 100，保证这次刻一定「够能量」，差异只来自概率
    for (let z = 0; z < CS; z++) {
      for (let x = 0; x < CS; x++) {
        t.world.setBlock(x, 21, z, t.id('onion_stage0'));
        t.botany.setEnergy(x, 21, z, 100);
        t.botany.tickAt(x, 21, z, 1);
        if (t.world.getBlock(x, 21, z) === t.id('onion_stage1')) onDirt++;

        const rx = x + CS;
        t.world.setBlock(rx, 20, z, rich);
        t.world.setBlock(rx, 21, z, t.id('onion_stage0'));
        t.botany.setEnergy(rx, 21, z, 100);
        t.botany.tickAt(rx, 21, z, 1);
        if (t.world.getBlock(rx, 21, z) === t.id('onion_stage1')) onRich++;
      }
    }
    // 期望约 56 / 113（256 个样本），沃土明显更高但不是必中
    expect(onDirt).toBeGreaterThan(25);
    expect(onRich).toBeGreaterThan(onDirt * 1.5);
    expect(onRich).toBeLessThan(256);
  });
});

describe('农夫乐事 · 图集', () => {
  // 43 张农夫乐事 tile 全部真实注册且有像素；连同原版体验 / 绘画台 / 工作站 / 动态海洋 / 基础体验 tile，内置 tile 总数 502
  it('43 张农夫乐事 tile + 20 张原版体验 tile + 4 张绘画台 tile + 19 张工作站 tile + 12 张动态海洋 tile + 3 张基础体验 tile，内置 tile 总数 502', {
    timeout: 20000,
  }, () => {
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
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) =>
        tag === 'canvas' ? { width: 0, height: 0, style: {}, getContext: () => makeContext() } : {},
    };

    const atlas = new TextureAtlas();
    const names = [
      'rich_soil_top',
      'rich_soil_side',
      ...CROPS.flatMap((crop) => [0, 1, 2].map((stage) => `${crop}_stage${stage}`)),
      'stove_top',
      'stove_side',
      'cooking_pot_top',
      'cooking_pot_bottom',
      'cooking_pot_side',
      'cutting_board_top',
      'cutting_board_side',
      'tomato_seeds',
      'cabbage_seeds',
      'onion_seeds',
      'corn_seeds',
      'tomato',
      'cabbage',
      'onion',
      'corn',
      'diced_tomato',
      'shredded_cabbage',
      'sliced_onion',
      'corn_kernels',
      'minced_garlic',
      'tomato_soup',
      'onion_omelette',
      'tomato_egg_stirfry',
      'garlic_cabbage',
      'corn_chowder',
      'cabbage_roll',
      'corn_porridge',
      'country_stew',
      'farmers_feast',
    ];
    expect(names).toHaveLength(43);
    for (const name of names) {
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      const idx = atlas.tileNames().indexOf(name);
      expect(idx).toBeGreaterThanOrEqual(0);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      expect(nonZero, `tile ${name} 像素为空`).toBeGreaterThan(20);
    }
    // 独立实例化的图集只含内置 painter：502 + P5-3 附魔台 / 铁砧 5 + P5-5 盾牌 1 + P4-F 草侧 overlay 1 = 509；P4-G 薄雪层 +1 = 510；
    // P6 展示框 +1、盔甲架 +1、潮涌核心 +1、P8-A 信标 +1 = 514（另 36 张来自插件启动时 registerTile，合计 550 由 scripts/mod-schema.mjs 基线门禁单独守卫）
    expect(atlas.tileCount).toBe(514);
  });
});
