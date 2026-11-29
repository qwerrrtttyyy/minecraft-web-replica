/**
 * 植物扩展包内容（v1.4.3）——纯数据 + 纯函数，不含任何引擎运行时依赖。
 *
 * 单独成文件的原因：scripts/build-test-snapshot.mjs 会把它编译成 CommonJS
 * 快照，test/botany-rules-check.cjs 可以直接 require 同一份数据，避免
 * 「测试里的植物和线上插件里的植物不是同一份定义」。
 *
 * 所有纹理沿用项目约定：代码逐像素绘制 16×16，不含任何原版资源。
 */
import type { BlockInput } from '../../world/blocks';
import type { BiomeId } from '../../world/generator';
import type { PlantRule } from '../../world/plantRules';
import type { PlantTrait } from '../../world/plantTraits';

export const EXPANSION_PLUGIN_ID = 'core:botany-expansion';
/** 单列生成权重累加的上界；插件据此先做一次廉价 roll 过滤再查世界 */
export const SPAWN_ROLL_CEILING = 0.04;

type Painter = (setPixel: (x: number, y: number, hex: number, alpha?: number) => void, rng: () => number) => void;

export interface ExpansionPlant {
  name: string;
  label: string;
  /** 显式固定 id，保证存档 edits 差分在插件重启后仍指向同一方块 */
  id: number;
  trait: PlantTrait;
  /** 群系 → 每列生成权重（0 / 缺省表示不生成） */
  spawn: Partial<Record<BiomeId, number>>;
  /** 只在紧邻水体时生成 */
  nearWater?: boolean;
  /** 自发光 0~15 */
  lightEmission?: number;
  /** 水生植物：占据水格，玩家在其中仍视为入水 */
  waterPlant?: boolean;
  paint: Painter;
}

const nectar = { item: 'item:nectar', count: 1 };

/**
 * 10 种新植物（id 159~164 为首批；181~184 为花卉差异化批次，内置方块最大 id 180）。
 * id 全部显式固定，保证存档 edits 差分在插件重启后仍指向同一方块。
 * 代谢类型沿用 plantTraits.ts 的 solar / hydro / fungal 三分类，
 * 因此自动接入蓄能、开花、根系共享与采集结算，无需改 Botany 的能量模型。
 *
 * 181~184 每种都有明确定位与独立产物 / 纹理 / 群系权重，不再只是 bloom 数值微调：
 * - indigo_bell  染料花：靛蓝染料，林下 / 针叶林
 * - mint_herb    药草：薄荷药草，林下 / 菌菇林
 * - nectar_star  蜜源花：花蜜×2 + 半径 4 根系枢纽，草原 / 樱桃林
 * - lumen_orchid 夜光花：自发光 + 夜间开花，暗森林 / 丛林
 */
export const EXPANSION_PLANTS: readonly ExpansionPlant[] = [
  {
    name: 'thistle',
    label: '蓟',
    id: 159,
    trait: { metabolism: 'solar', bloom: 80, growthCost: 18, shareRadius: 2, sharePower: 12, harvest: nectar },
    // 11 → 18 群系扩展：仅追加新群系权重，既有 plains / forest 键不动
    spawn: {
      plains: 0.008,
      forest: 0.004,
      jungle: 0.006,
      bamboo_grove: 0.004,
      dark_forest: 0.004,
      birch_forest: 0.004,
      mushroom_grove: 0.003,
    },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x4a7c3f);
      for (let y = 3; y < 9; y++) {
        set(7, y, 0x8a5cc8);
        set(8, y, 0xa77bdd);
        set(9, y, 0x7b4dbb);
        if (y % 2 === 0) {
          set(6, y, 0x9b6bd0);
          set(10, y, 0x6f43ad);
        }
      }
      set(8, 2, 0xc9a2e8);
    },
  },
  {
    name: 'cattail',
    label: '香蒲',
    id: 160,
    trait: { metabolism: 'hydro', bloom: 70, growthCost: 16, shareRadius: 2, sharePower: 10 },
    spawn: {
      beach: 0.02,
      plains: 0.012,
      forest: 0.008,
      jungle: 0.008,
      bamboo_grove: 0.012,
      mushroom_grove: 0.006,
    },
    nearWater: true,
    waterPlant: true,
    paint: (set) => {
      for (let y = 4; y < 16; y++) set(8, y, 0x4c7a3a);
      for (let y = 2; y < 7; y++) {
        set(7, y, 0x6b4526);
        set(8, y, 0x8a5a2f);
        set(9, y, 0x5c3a20);
      }
      for (let y = 9; y < 16; y++) {
        set(5, y, 0x3f6b32);
        set(11, y, 0x356028);
      }
    },
  },
  {
    name: 'glow_mushroom',
    label: '荧光菇',
    id: 161,
    trait: { metabolism: 'fungal', bloom: 65, growthCost: 14, shareRadius: 3, sharePower: 16, hub: true },
    spawn: {
      forest: 0.005,
      taiga: 0.004,
      mushroom_grove: 0.012,
      dark_forest: 0.008,
      jungle: 0.005,
      snowy_taiga: 0.004,
      birch_forest: 0.003,
    },
    lightEmission: 5,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0xd8e8d0);
      for (let y = 4; y < 9; y++) {
        for (let x = 4; x < 12; x++) {
          if (Math.abs(x - 8) <= y - 3) set(x, y, y < 6 ? 0x6ff0d8 : 0x2fc4b0);
        }
      }
      set(6, 5, 0xd8fff4);
      set(9, 6, 0xd8fff4);
    },
  },
  {
    name: 'frost_bloom',
    label: '霜花',
    id: 162,
    trait: { metabolism: 'solar', bloom: 75, growthCost: 20, shareRadius: 2, sharePower: 10, harvest: nectar },
    spawn: { alpine: 0.012, snowy_tundra: 0.014, snowy_taiga: 0.008 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x5f8f6a);
      const petals = [
        [8, 3],
        [5, 5],
        [11, 5],
        [4, 8],
        [12, 8],
        [6, 11],
        [10, 11],
      ];
      for (const [x, y] of petals) {
        set(x, y, 0xdff2ff);
        set(x, y + 1, 0xa9d8f5);
      }
      set(8, 7, 0xfff3b0);
      set(8, 8, 0xffe27a);
    },
  },
  {
    name: 'ember_fern',
    label: '余烬蕨',
    id: 163,
    trait: { metabolism: 'fungal', bloom: 60, growthCost: 12, shareRadius: 2, sharePower: 10 },
    spawn: {
      forest: 0.006,
      taiga: 0.006,
      jungle: 0.006,
      dark_forest: 0.006,
      bamboo_grove: 0.004,
      mushroom_grove: 0.005,
    },
    paint: (set) => {
      for (let y = 4; y < 16; y++) {
        set(8, y, 0x8a3a24);
        const w = Math.max(0, 4 - Math.floor((16 - y) / 3));
        for (let d = 1; d <= w; d++) {
          set(8 - d, y, 0xc45a2a);
          set(8 + d, y, 0xa8441f);
        }
      }
    },
  },
  {
    name: 'moonlotus',
    label: '月莲',
    id: 164,
    trait: { metabolism: 'hydro', bloom: 80, growthCost: 18, shareRadius: 2, sharePower: 12, harvest: nectar },
    spawn: {
      ocean: 0.006,
      beach: 0.01,
      jungle: 0.006,
      bamboo_grove: 0.006,
      mushroom_grove: 0.004,
    },
    nearWater: true,
    waterPlant: true,
    paint: (set) => {
      for (let x = 3; x < 13; x++) {
        set(x, 12, 0x2f6f8a);
        set(x, 13, 0x245b73);
      }
      for (let x = 4; x < 12; x++) {
        for (let y = 6; y < 11; y++) {
          if (Math.abs(x - 8) <= 11 - y) set(x, y, y < 8 ? 0xd7e9ff : 0x8fb8e8);
        }
      }
      set(8, 8, 0xfff6c9);
      set(7, 9, 0xf2e2a8);
      set(9, 9, 0xf2e2a8);
    },
  },
  {
    name: 'indigo_bell',
    label: '靛铃草',
    id: 181,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 18,
      shareRadius: 2,
      sharePower: 12,
      harvest: { item: 'item:dye_indigo', count: 2 },
    },
    // 染料花：林下与针叶林的蓝紫色钟形花，不与既有花卉抢 plains 权重
    spawn: { forest: 0.006, birch_forest: 0.005, taiga: 0.004, bamboo_grove: 0.003 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x3f6b3a);
      for (let y = 4; y < 9; y++) {
        for (let x = 5; x <= 11; x++) {
          if (Math.abs(x - 8) <= 9 - y) set(x, y, y < 6 ? 0x4a3fa8 : 0x6d5fd6);
        }
      }
      set(8, 3, 0xb9a8f0);
      set(7, 6, 0xd8cffb);
      set(9, 6, 0x2e2773);
    },
  },
  {
    name: 'mint_herb',
    label: '薄荷草',
    id: 182,
    trait: {
      metabolism: 'solar',
      bloom: 70,
      growthCost: 13,
      shareRadius: 2,
      sharePower: 9,
      harvest: { item: 'item:herb_mint', count: 2 },
    },
    // 药草：阴湿林下低阈值早熟，秋季落叶休眠（见 season-phenology 规则）
    spawn: { forest: 0.006, birch_forest: 0.005, mushroom_grove: 0.004, dark_forest: 0.003 },
    paint: (set) => {
      for (let y = 5; y < 16; y++) set(8, y, 0x3f9b63);
      for (let y = 6; y < 14; y += 2) {
        set(6, y, 0x63c584);
        set(10, y + 1, 0x4fae70);
        set(7, y + 1, 0x79d99a);
        set(9, y, 0x368a55);
      }
      set(8, 4, 0xd7f5dc);
      set(7, 4, 0xbbe8c8);
      set(9, 5, 0xbbe8c8);
    },
  },
  {
    name: 'nectar_star',
    label: '蜜星花',
    id: 183,
    trait: {
      metabolism: 'solar',
      bloom: 84,
      growthCost: 20,
      shareRadius: 4,
      sharePower: 22,
      hub: true,
      harvest: { item: 'item:nectar', count: 2 },
    },
    // 蜜源花：半径 4 的强供能枢纽，产蜜翻倍，撑起整片花田的能量网络
    spawn: { savanna: 0.01, cherry: 0.008, forest: 0.004, jungle: 0.003 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x4a7c3f);
      const petals = [
        [8, 3],
        [5, 5],
        [11, 5],
        [4, 8],
        [12, 8],
        [6, 11],
        [10, 11],
      ];
      for (const [x, y] of petals) {
        set(x, y, 0xffd85c);
        set(x, y + 1, 0xf5a623);
      }
      set(8, 7, 0xfff4c4);
      set(8, 8, 0xffc447);
    },
  },
  {
    name: 'lumen_orchid',
    label: '夜光兰',
    id: 184,
    trait: {
      metabolism: 'fungal',
      bloom: 76,
      growthCost: 17,
      shareRadius: 3,
      sharePower: 15,
      harvest: { item: 'item:nectar', count: 1 },
    },
    // 夜光花：暗处蓄能、自发光 9，加入夜间开花蔓延规则
    spawn: { dark_forest: 0.008, jungle: 0.005, mushroom_grove: 0.006, bamboo_grove: 0.003 },
    lightEmission: 9,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x355c4a);
      for (let y = 4; y < 9; y++) {
        set(6, y, 0x2fd2c0);
        set(8, y, 0x8cf9e8);
        set(10, y, 0x1fa892);
        if (y === 5 || y === 7) {
          set(5, y, 0xb8fff0);
          set(11, y, 0x5fe5d0);
        }
      }
      set(8, 3, 0xe6fff8);
    },
  },
];

export const EXPANSION_PLANT_COUNT = EXPANSION_PLANTS.length;

export function expansionBlockInput(p: ExpansionPlant): BlockInput {
  return {
    id: p.id,
    name: p.name,
    label: p.label,
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: p.lightEmission ?? 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: p.waterPlant,
    tiles: { top: p.name, bottom: p.name, side: p.name },
    drops: [{ name: 'self' }],
  };
}

/**
 * 自然生成选种（纯函数）：roll 为 0~1 的确定性哈希。
 * 按 EXPANSION_PLANTS 顺序累加权重，命中即返回；nearWater 为 false 时
 * 临水物种直接跳过，不会挤占后面物种的权重。
 */
export function planSpawn(biome: string, roll: number, nearWater: boolean): string | null {
  if (roll >= SPAWN_ROLL_CEILING) return null;
  let acc = 0;
  for (const p of EXPANSION_PLANTS) {
    const weight = p.spawn[biome as BiomeId] ?? 0;
    if (weight <= 0) continue;
    if (p.nearWater && !nearWater) continue;
    acc += weight;
    if (roll < acc) return p.name;
  }
  return null;
}

/** 坐标哈希：只依赖 world seed 与世界坐标，区块生成顺序不影响结果 */
export function spawnHash(x: number, z: number, seed: number): number {
  let h = (x * 374761393 + z * 668265263 + seed * 1442695041 + 0x5f3a) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 水平四邻的绝对坐标（规则里统一取 y 与自身相同的邻居） */
function horizontal(ctx: Parameters<PlantRule['tick']>[0]): [number, number, number][] {
  return ctx.neighbors(ctx.x, ctx.y, ctx.z).filter(([, ny]) => ny === ctx.y) as [number, number, number][];
}

/**
 * 6 条生态规则，全部通过 CraftAPI.botany.registerRule 注入。
 * Botany 在内置规则未命中时才分派，因此不会改动既有 57 组生态回归。
 */
export const EXPANSION_RULES: readonly PlantRule[] = [
  {
    id: 'core:botany-expansion:cross-pollination',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['thistle', 'frost_bloom'],
    /** 异花传粉：水平相邻存在「另一种非实心植物」时额外蓄能 */
    tick(ctx) {
      if (ctx.rng() > 0.5) return false;
      const hasOther = horizontal(ctx).some(([nx, ny, nz]) => {
        const n = ctx.get(nx, ny, nz);
        return n !== 0 && n !== ctx.id && !ctx.isSolid(nx, ny, nz);
      });
      if (hasOther) ctx.boost(ctx.x, ctx.y, ctx.z, 6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:nocturnal-bloom',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['glow_mushroom', 'ember_fern', 'moonlotus', 'lumen_orchid'],
    /** 夜间开花蔓延：暗光 + 蓄能充足时向邻近可站立空地扩散 */
    tick(ctx) {
      // 三重门槛（深夜 / 接近蓄满 / 低概率）：避免规则持续 setBlock 让流式加载队列无法收敛
      if (ctx.daylight >= 0.25) return false;
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < 90) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id) || ctx.rng() > 0.06) return false;
      for (const [nx, ny, nz] of horizontal(ctx)) {
        if (ctx.get(nx, ny, nz) !== 0 || !ctx.isSolid(nx, ny - 1, nz)) continue;
        if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  {
    id: 'core:botany-expansion:frostline',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['frost_bloom'],
    /** 高山霜线：霜花只在 alpine 且贴近地表存活，其余群系整列枯萎 */
    tick(ctx) {
      const alpine = ctx.biome(ctx.x, ctx.z) === 'alpine';
      const nearSurface = ctx.y >= ctx.surface(ctx.x, ctx.z) - 1;
      if (alpine && nearSurface) return false;
      return ctx.write(ctx.x, ctx.y, ctx.z, 0, 'decay');
    },
  },
  {
    id: 'core:botany-expansion:rain-boost',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['cattail', 'moonlotus'],
    priority: 5,
    /** 雨天给水生植物额外蓄能；深夜 + 蓄能充足 + 低概率三重门槛避免脏标记刷屏 */
    tick(ctx) {
      if (ctx.weather() !== 'rain') return false;
      if (ctx.daylight >= 0.25) return false;
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < 85) return false;
      if (ctx.rng() > 0.05) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, 6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:competition',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['indigo_bell', 'mint_herb', 'nectar_star', 'lumen_orchid'],
    /**
     * 植物竞争：水平四邻里同类 ≥3 株视为过密。规则层拿不到生长概率，
     * 改以「扣能」压低其蓄能——能量不足则 canGrow 门槛自然不满足，
     * 等效于降低生长 / 蔓延概率。土壤越贫瘠竞争越强。
     */
    tick(ctx) {
      const crowd = horizontal(ctx).filter(([nx, ny, nz]) => ctx.get(nx, ny, nz) === ctx.id).length;
      if (crowd < 3 || ctx.rng() > 0.5) return false;
      const soil = ctx.soil(ctx.x, ctx.y - 1, ctx.z);
      ctx.boost(ctx.x, ctx.y, ctx.z, soil < 40 ? -12 : -6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:season-phenology',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['indigo_bell', 'mint_herb'],
    /**
     * 季节物候：只读 ctx.season()，不碰 ecology.ts 的 SEASON_MODIFIERS。
     * 冬季休眠 —— 缓慢失能，蓄能停滞；秋季低能时落叶回田（整列 decay 事件）。
     */
    tick(ctx) {
      const season = ctx.season();
      if (season === 'winter') {
        if (ctx.rng() > 0.25) return false;
        ctx.boost(ctx.x, ctx.y, ctx.z, -14);
        return false;
      }
      if (season === 'autumn' && ctx.energy(ctx.x, ctx.y, ctx.z) < 30 && ctx.rng() <= 0.12) {
        return ctx.write(ctx.x, ctx.y, ctx.z, 0, 'decay');
      }
      return false;
    },
  },
];
