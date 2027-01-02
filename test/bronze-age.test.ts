/**
 * 「铜矿工艺与青铜时代」（1.6.8）纯逻辑回归。
 *
 * 覆盖：18 个新方块（铜氧化 / 切制 / 涂蜡 / 铜灯 / 格栅 / 青铜建材 / 孔雀石）、
 * 青铜锭与 9 件青铜装备、合金与建材合成、孔雀石熔炼、铜氧化随机刻规则、
 * 孔雀石矿脉生成与青铜遗迹结构；另含装备端到端实证（真实 EquipmentState
 * 穿戴 / 耐久 / 事件与图集 tile 像素，假 DOM 脚手架，不碰 WebGL）。
 */

import { describe, expect, it } from 'vitest';

import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { TextureAtlas } from '../src/gfx/atlas';
import { CRAFTING_RECIPES, matchRecipe, recipeFits } from '../src/player/crafting';
import { EQUIPMENT, equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { smeltOutputOf } from '../src/player/smelting';
import { ITEMS } from '../src/player/survival';
import { blockToolRule, toolTierOf } from '../src/player/toolRules';
import { BlockRegistry, MOD_BLOCK_ID_CAPACITY, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import {
  COPPER_OXIDATION_CHANCE,
  COPPER_RAIN_CHANCE_MULT,
  copperExposedToAir,
  copperOxidationChance,
  isOxidizableCopper,
  isWaxedCopper,
  nextCopperStage,
  tickCopperOxidation,
  waxedCopperOf,
} from '../src/world/copperAging';
import { DefaultGenerator } from '../src/world/generator';
import { BRONZE_RUIN_PALETTE, buildStructure, STRUCTURE_BLOCK_NAMES, STRUCTURE_KINDS } from '../src/world/structures';

const NEW_BLOCKS = [
  'exposed_copper',
  'weathered_copper',
  'oxidized_copper',
  'waxed_copper_block',
  'waxed_exposed_copper',
  'waxed_weathered_copper',
  'waxed_oxidized_copper',
  'cut_copper',
  'exposed_cut_copper',
  'weathered_cut_copper',
  'oxidized_cut_copper',
  'copper_grate',
  'copper_bulb',
  'chiseled_copper',
  'bronze_block',
  'cut_bronze',
  'chiseled_bronze',
  'malachite_ore',
] as const;

const BRONZE_EQUIPMENT = [
  'bronze_sword',
  'bronze_pickaxe',
  'bronze_axe',
  'bronze_shovel',
  'bronze_hoe',
  'bronze_helmet',
  'bronze_chestplate',
  'bronze_leggings',
  'bronze_boots',
] as const;

function registry() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

describe('铜矿工艺与青铜时代 · 方块账本', () => {
  it('18 个新方块按 315~332 末位追加，旧 id 不漂移', () => {
    const reg = registry();
    const ids = NEW_BLOCKS.map((n) => reg.byNameGet(n)?.id);
    expect(ids).toEqual(NEW_BLOCKS.map((_, i) => 315 + i));
    expect(reg.byNameGet('skerry_coral')?.id).toBe(306);
    expect(reg.all().length).toBe(436);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(479);
  });

  it('mod 分配器起点顺延到 480，容量同步收缩', () => {
    expect(MOD_BLOCK_ID_START).toBe(480);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65535 - 480 + 1);
  });

  it('铜氧化阶段方块为可挖掘实心方块，涂蜡版同样如此', () => {
    const reg = registry();
    for (const name of NEW_BLOCKS.slice(0, 11)) {
      const def = reg.byNameGet(name);
      expect(def).toBeTruthy();
      expect(def.shape).toBe('cube');
      expect(def.solid).toBe(true);
      expect(def.hardness).toBe(3);
      expect(def.drops.length).toBeGreaterThan(0);
    }
  });

  it('铜格栅为半透明带孔建材，铜灯发光 15', () => {
    const reg = registry();
    const grate = reg.byNameGet('copper_grate');
    expect(grate.opaque).toBe(false);
    expect(grate.transparentPass).toBe(true);
    expect(grate.solid).toBe(true);
    const bulb = reg.byNameGet('copper_bulb');
    expect(bulb.lightEmission).toBe(15);
    expect(bulb.sound).toBe('glass');
  });

  it('青铜建材硬度高于铜，孔雀石掉 2~3 粗铜', () => {
    const reg = registry();
    for (const name of ['bronze_block', 'cut_bronze', 'chiseled_bronze']) {
      expect(reg.byNameGet(name).hardness).toBe(4);
    }
    const malachite = reg.byNameGet('malachite_ore');
    expect(malachite.drops[0].name).toBe('item:raw_copper');
    expect(malachite.drops[0].min).toBe(2);
    expect(malachite.drops[0].max).toBe(3);
  });
});

describe('铜矿工艺与青铜时代 · 物品与装备', () => {
  it('青铜锭与 9 件青铜装备条目齐全', () => {
    expect(ITEMS.bronze_ingot).toBeTruthy();
    expect(ITEMS.bronze_ingot.food).toBeUndefined();
    for (const id of BRONZE_EQUIPMENT) {
      expect(ITEMS[id]).toBeTruthy();
      expect(EQUIPMENT[id]).toBeTruthy();
    }
  });

  it('青铜工具档位落在铁与钻石之间', () => {
    const iron = equipmentDef('iron_sword');
    const bronze = equipmentDef('bronze_sword');
    const diamond = equipmentDef('diamond_sword');
    expect(bronze.attack).toBeGreaterThan(iron.attack);
    expect(bronze.attack).toBeLessThan(diamond.attack);
    expect(bronze.durability).toBe(400);
    expect(equipmentDef('bronze_pickaxe')?.miningSpeed).toBe(7);
    expect(equipmentDef('bronze_axe')?.miningSpeed).toBe(7);
    expect(toolTierOf('bronze_pickaxe')).toBe(3);
    expect(toolTierOf('iron_pickaxe')).toBe(3);
    expect(toolTierOf('diamond_pickaxe')).toBe(4);
  });

  it('青铜盔甲护甲点 17，介于铁与钻石之间', () => {
    const points = (prefix: string) =>
      (['helmet', 'chestplate', 'leggings', 'boots'] as const).reduce(
        (sum, kind) => sum + (equipmentDef(`${prefix}_${kind}`)?.armor ?? 0),
        0,
      );
    expect(points('iron')).toBe(15);
    expect(points('bronze')).toBe(17);
    expect(points('diamond')).toBe(20);
    expect(equipmentDef('bronze_helmet')?.slot).toBe('head');
    expect(equipmentDef('bronze_boots')?.slot).toBe('feet');
  });

  it('孔雀石按 1 级镐采集，青铜镐可采', () => {
    expect(blockToolRule('malachite_ore', 'stone').harvestTier).toBe(1);
    expect(blockToolRule('malachite_ore', 'stone').tool).toBe('pickaxe');
    expect(toolTierOf('bronze_pickaxe')).toBeGreaterThanOrEqual(1);
  });
});

describe('铜矿工艺与青铜时代 · 合成与熔炼', () => {
  it('青铜合金：2 铜 + 1 锡 → 2 青铜锭（2×2 可做）', () => {
    const grid = ['item:copper_ingot', 'item:copper_ingot', 'item:tin_ingot', null];
    const match = matchRecipe(grid, 2);
    expect(match?.recipe.id).toBe('bronze_alloy');
    expect(match?.result.count).toBe(2);
    expect(recipeFits(CRAFTING_RECIPES.find((r) => r.id === 'bronze_alloy')!, 2)).toBe(true);
  });

  it('青铜块与拆解闭环', () => {
    const ingots = Array.from({ length: 9 }, () => 'item:bronze_ingot');
    expect(matchRecipe(ingots, 3)?.recipe.id).toBe('bronze_block');
    expect(matchRecipe(['bronze_block', null, null, null], 2)?.result.count).toBe(9);
  });

  it('切制铜 / 切制青铜 / 錾制建材闭环', () => {
    expect(
      matchRecipe(['item:copper_ingot', 'item:copper_ingot', 'item:copper_ingot', 'item:copper_ingot'], 2)?.recipe.id,
    ).toBe('cut_copper');
    expect(
      matchRecipe(['item:bronze_ingot', 'item:bronze_ingot', 'item:bronze_ingot', 'item:bronze_ingot'], 2)?.recipe.id,
    ).toBe('cut_bronze');
    expect(matchRecipe(['cut_copper', 'cut_copper', null, null], 2)?.recipe.id).toBe('chiseled_copper');
    expect(matchRecipe(['cut_bronze', 'cut_bronze', null, null], 2)?.recipe.id).toBe('chiseled_bronze');
    expect(matchRecipe(['cut_copper', 'cut_copper', 'cut_copper', 'cut_copper'], 2)?.recipe.id).toBe('copper_grate');
  });

  it('铜灯需要 3×3 工作台，4 铜锭 + 1 萤石', () => {
    const recipe = CRAFTING_RECIPES.find((r) => r.id === 'copper_bulb')!;
    expect(recipeFits(recipe, 2)).toBe(false);
    expect(recipeFits(recipe, 3)).toBe(true);
    const grid = [
      null,
      'item:copper_ingot',
      null,
      'item:copper_ingot',
      'glowstone',
      'item:copper_ingot',
      null,
      'item:copper_ingot',
      null,
    ];
    expect(matchRecipe(grid, 3)?.recipe.id).toBe('copper_bulb');
  });

  it('四个氧化阶段都能用蜂巢涂蜡', () => {
    const pairs: [string, string][] = [
      ['copper_block', 'waxed_copper_block'],
      ['exposed_copper', 'waxed_exposed_copper'],
      ['weathered_copper', 'waxed_weathered_copper'],
      ['oxidized_copper', 'waxed_oxidized_copper'],
    ];
    for (const [base, waxed] of pairs) {
      const match = matchRecipe([base, 'item:honeycomb', null, null], 2);
      expect(match?.result.material).toBe(waxed);
    }
  });

  it('青铜工具与盔甲配方齐全', () => {
    const ids = new Set(CRAFTING_RECIPES.map((r) => r.id));
    for (const id of BRONZE_EQUIPMENT) expect(ids.has(id)).toBe(true);
    const hoeGrid = [
      'item:bronze_ingot',
      'item:bronze_ingot',
      null,
      'item:stick',
      null,
      null,
      'item:stick',
      null,
      null,
    ];
    expect(matchRecipe(hoeGrid, 3)?.recipe.id).toBe('bronze_hoe');
  });

  it('孔雀石矿石可直接入炉炼铜', () => {
    expect(smeltOutputOf('malachite_ore')).toBe('copper_ingot');
  });
});

describe('铜矿工艺与青铜时代 · 铜氧化规则', () => {
  it('完整铜块与切制铜各有四阶段推进链', () => {
    expect(nextCopperStage('copper_block')).toBe('exposed_copper');
    expect(nextCopperStage('exposed_copper')).toBe('weathered_copper');
    expect(nextCopperStage('weathered_copper')).toBe('oxidized_copper');
    expect(nextCopperStage('oxidized_copper')).toBeNull();
    expect(nextCopperStage('cut_copper')).toBe('exposed_cut_copper');
    expect(nextCopperStage('weathered_cut_copper')).toBe('oxidized_cut_copper');
    expect(nextCopperStage('oxidized_cut_copper')).toBeNull();
  });

  it('涂蜡方块不氧化，且能从对应铜材查到涂蜡版本', () => {
    for (const name of NEW_BLOCKS.slice(3, 7)) {
      expect(isWaxedCopper(name)).toBe(true);
      expect(isOxidizableCopper(name)).toBe(false);
      expect(nextCopperStage(name)).toBeNull();
    }
    expect(waxedCopperOf('exposed_copper')).toBe('waxed_exposed_copper');
    expect(waxedCopperOf('cut_copper')).toBeNull();
    expect(isOxidizableCopper('stone')).toBe(false);
  });

  it('暴露判定：六邻至少一格空气；被实心 / 水包住不氧化', () => {
    const air = () => 0;
    const stone = () => 1;
    expect(copperExposedToAir(air, 0, 0, 0)).toBe(true);
    expect(copperExposedToAir(stone, 0, 0, 0)).toBe(false);
    // 只有上方一格是空气
    const aboveOnly = (x: number, y: number, z: number) => (x === 0 && y === 1 && z === 0 ? 0 : 1);
    expect(copperExposedToAir(aboveOnly, 0, 0, 0)).toBe(true);
  });

  it('随机刻：未暴露或骰子未命中时不变，命中后推进一个阶段', () => {
    expect(
      tickCopperOxidation({
        name: 'copper_block',
        rng: () => 0,
        weather: 'clear',
        exposed: false,
      }),
    ).toBeNull();
    expect(
      tickCopperOxidation({
        name: 'copper_block',
        rng: () => 0,
        weather: 'clear',
        exposed: true,
      }),
    ).toBe('exposed_copper');
    expect(
      tickCopperOxidation({
        name: 'copper_block',
        rng: () => 1,
        weather: 'clear',
        exposed: true,
      }),
    ).toBeNull();
  });

  it('雨天氧化概率翻倍', () => {
    expect(copperOxidationChance('clear')).toBe(COPPER_OXIDATION_CHANCE);
    expect(copperOxidationChance('rain')).toBe(COPPER_OXIDATION_CHANCE * COPPER_RAIN_CHANCE_MULT);
    expect(copperOxidationChance('storm')).toBe(COPPER_OXIDATION_CHANCE * COPPER_RAIN_CHANCE_MULT);
  });
});

describe('铜矿工艺与青铜时代 · 世界生成与结构', () => {
  it('孔雀石矿脉在固定种子下真实生成，且仍生成铜矿', () => {
    const reg = registry();
    const gen = new DefaultGenerator(20261212, reg);
    const malachite = reg.byNameGet('malachite_ore').id;
    const copper = reg.byNameGet('copper_ore').id;
    let malachiteCount = 0;
    let copperCount = 0;
    for (let cx = 0; cx < 12; cx++) {
      for (let cz = 0; cz < 12; cz++) {
        const data = new Uint16Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
        gen.generateChunk(cx, cz, data);
        for (let i = 0; i < data.length; i++) {
          if (data[i] === malachite) malachiteCount++;
          else if (data[i] === copper) copperCount++;
        }
      }
    }
    expect(malachiteCount).toBeGreaterThan(0);
    expect(copperCount).toBeGreaterThan(0);
  }, 120000);

  it('青铜遗迹结构：7×7 残垣，含青铜块 / 孔雀石 / 铜灯 / 熔炉', () => {
    expect(STRUCTURE_KINDS).toContain('bronze_ruin');
    const shape = buildStructure('bronze_ruin', BRONZE_RUIN_PALETTE);
    expect(shape.width).toBe(7);
    expect(shape.depth).toBe(7);
    expect(shape.height).toBe(4);
    const blocks = new Set(shape.blocks.map((b) => b.block));
    expect(blocks.has('bronze_block')).toBe(true);
    expect(blocks.has('malachite_ore')).toBe(true);
    expect(blocks.has('copper_bulb')).toBe(true);
    expect(blocks.has('furnace')).toBe(true);
    expect(blocks.has('crafting_table')).toBe(true);
    // 模板坐标必须在包围盒内
    expect(shape.blocks.every((b) => b.dx >= 0 && b.dx < 7 && b.dz >= 0 && b.dz < 7 && b.dy >= 0 && b.dy < 4)).toBe(
      true,
    );
    for (const name of blocks) expect(STRUCTURE_BLOCK_NAMES.has(name)).toBe(true);
  });
});

// ---- 装备端到端实证：合成 → 穿戴 → 属性 → 耐久 → 挖矿门槛 → 图集 tile ----

/** 最小事件总线：收集 equipment:change / equipment:broken 供断言 */
function newBus() {
  const events: { name: string; payload: unknown }[] = [];
  return { events, bus: { emit: (name: string, payload: unknown) => events.push({ name, payload }) } };
}

describe('铜矿工艺与青铜时代 · 装备端到端', () => {
  it('链路 1：合金 → 青铜锭 → 9 件装备全部可真实合成', () => {
    const alloy = matchRecipe(['item:copper_ingot', 'item:copper_ingot', 'item:tin_ingot', null], 2);
    expect(alloy?.recipe.id).toBe('bronze_alloy');
    expect(alloy?.result.count).toBe(2);

    // 按真实工作台模板逐件摆放（剑 M/M/S 单列，斧 MM/MS/_S，甲按盔甲模板）
    const I = 'item:bronze_ingot';
    const S = 'item:stick';
    const recipes: Record<string, (string | null)[]> = {
      bronze_sword: [I, null, null, I, null, null, S, null, null],
      bronze_pickaxe: [I, I, I, null, S, null, null, S, null],
      bronze_axe: [I, I, null, I, S, null, null, S, null],
      bronze_shovel: [I, null, null, S, null, null, S, null, null],
      bronze_hoe: [I, I, null, S, null, null, S, null, null],
      bronze_helmet: [I, I, I, I, null, I, null, null, null],
      bronze_chestplate: [I, null, I, I, I, I, I, I, I],
      bronze_leggings: [I, I, I, I, null, I, I, null, I],
      bronze_boots: [I, null, I, I, null, I, null, null, null],
    };
    for (const [id, g] of Object.entries(recipes)) {
      expect(matchRecipe(g, 3)?.result.material).toBe(`item:${id}`);
      expect(EQUIPMENT[id]).toBeTruthy();
    }
  });

  it('链路 2：真实 EquipmentState 穿齐 4 件青铜甲 → 护甲点 = 17', () => {
    const { bus } = newBus();
    const eq = new EquipmentState(bus);
    const pieces: [Parameters<EquipmentState['equip']>[0], string][] = [
      ['head', 'bronze_helmet'],
      ['chest', 'bronze_chestplate'],
      ['legs', 'bronze_leggings'],
      ['feet', 'bronze_boots'],
    ];
    for (const [slot, id] of pieces) {
      expect(eq.equip(slot, id, equipmentDef(id)!.durability)).toBe(true);
    }
    // 槽位语义不能糊掉：靴子进不了头盔槽
    expect(eq.equip('head', 'bronze_boots', 240)).toBe(false);
    expect(eq.armorPoints).toBe(17); // 2 + 7 + 6 + 2
  });

  it('链路 3：耐久真实扣减 —— 青铜镐 400 起步，青铜甲 220/320/300/240', () => {
    const { events, bus } = newBus();
    const eq = new EquipmentState(bus);
    eq.initDurability('i:bronze_pickaxe', 'bronze_pickaxe');
    expect(eq.durabilityOf('i:bronze_pickaxe')).toBe(400);
    for (let i = 0; i < 398; i++) eq.damageHeld('i:bronze_pickaxe', 1);
    expect(eq.damageHeld('i:bronze_pickaxe', 1)).toBe(false); // 还剩 1
    expect(eq.damageHeld('i:bronze_pickaxe', 1)).toBe(true); // 归零 → 损坏
    expect(eq.durabilityOf('i:bronze_pickaxe')).toBeNull();
    expect(
      events.some((e) => e.name === 'equipment:broken' && (e.payload as { id: string }).id === 'bronze_pickaxe'),
    ).toBe(true);

    // 盔甲路径：受击一次 4 槽各扣 1
    const eq2 = new EquipmentState(bus);
    eq2.equip('head', 'bronze_helmet', 220);
    eq2.equip('chest', 'bronze_chestplate', 320);
    eq2.equip('legs', 'bronze_leggings', 300);
    eq2.equip('feet', 'bronze_boots', 240);
    eq2.damageArmor(1);
    expect(eq2.slots.head?.durability).toBe(219);
    expect(eq2.slots.chest?.durability).toBe(319);
    expect(eq2.slots.legs?.durability).toBe(299);
    expect(eq2.slots.feet?.durability).toBe(239);
  });

  it('链路 4：挖掘门槛 —— 青铜镐可采孔雀石/铁矿/钻石矿，采不动黑曜石', () => {
    const reg = registry();
    const rule = (name: string) => blockToolRule(name, reg.byNameGet(name)!.sound);
    expect(toolTierOf('bronze_pickaxe')).toBe(3);
    for (const [name, harvestable] of [
      ['malachite_ore', true], // 1 级
      ['iron_ore', true], // 2 级
      ['diamond_ore', true], // 3 级
      ['obsidian', false], // 4 级：钻石专属
    ] as const) {
      const under = rule(name).harvestTier > 0 && toolTierOf('bronze_pickaxe') < rule(name).harvestTier;
      expect(!under).toBe(harvestable);
    }
    expect(equipmentDef('iron_pickaxe')!.miningSpeed).toBeLessThan(7);
    expect(equipmentDef('bronze_pickaxe')!.miningSpeed).toBe(7);
    expect(equipmentDef('diamond_pickaxe')!.miningSpeed).toBeGreaterThan(7);
  });

  it('链路 5：攻击档位 —— 青铜剑 6.5，铁 6 与钻石 7 之间', () => {
    expect(equipmentDef('iron_sword')!.attack).toBe(6);
    expect(equipmentDef('bronze_sword')!.attack).toBe(6.5);
    expect(equipmentDef('diamond_sword')!.attack).toBe(7);
  });
});

// ---- 图集动态核验：假 DOM 脚手架（同 texture-spec.test.ts 手法，只记录 putImageData 像素） ----

interface FakeCanvas {
  width: number;
  height: number;
  style: Record<string, unknown>;
  getContext(kind: string): unknown;
}

describe('铜矿工艺与青铜时代 · 图集 tile 动态核验', () => {
  it('9 件青铜装备 + 青铜锭 tile 全部真实注册且有像素', () => {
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
    const fakeCanvas = (): FakeCanvas => ({
      width: 0,
      height: 0,
      style: {},
      getContext: () => makeContext(),
    });
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
    };

    const atlas = new TextureAtlas();
    const names = [...BRONZE_EQUIPMENT, 'bronze_ingot'];
    for (const name of names) {
      // 装备定义引用的 tile 名与图集注册名一致，且索引真实存在
      expect(equipmentDef(name)?.tile ?? name).toBe(name);
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      // 像素真实画上：该 tile 区域内至少 20 个非零像素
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
    // 独立实例化的图集只含内置 painter：502（444 基线 + 原版体验还原工程 20 + 绘画台 4 + 工作站 13 + 徽标 6 + 动态海洋 12 + 基础体验还原工程 3）
    // + P5-3 附魔台 / 铁砧 5 + P5-5 盾牌 1 + P4-F 草侧 overlay 1 = 509；P4-G 薄雪层 +1 = 510；另 36 张来自插件启动时 registerTile，
    // 合计 546 由 scripts/mod-schema.mjs 基线门禁单独守卫
    // P6 展示框 +1、盔甲架 +1 = 512；1.6.13 / 1.6.14 后内置基线 627；另 36 张插件 tile，合计 663 由 scripts/mod-schema.mjs 基线门禁
    // 1.6.12 行星式内容更新 +47（方块 tile 37 + 物品 6 + 星铁工具 4）= 598；
    // 1.6.14 岩浆湖洞与熔岩喷涌 +13（方块 tile 10 + 物品 3）= 627（另 36 张插件 tile，合计 663 由 scripts/mod-schema.mjs 门禁）
    expect(atlas.tileCount).toBe(627);
  });
});
