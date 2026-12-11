/**
 * 内置插件：「飘摇的植物」（1.6.7 内容更新）。
 *
 * 8 种风摇植物 + 7 条风场联动生态规则 + 按群系自然生成，全部经公开 API 注册。
 * 刻意与 botanyContent（core:botany-expansion）拆成独立插件：
 * - id 段 307~314 紧接内置方块末位（306）之后、mod 分配器起点（315）之前，
 *   仍属内置段；内置插件先于 mod 注册，分配器从 315 起线性扫描，两端结果一致；
 * - 停用本插件后规则与特性注销，方块退回静态装饰，mod id 不受影响。
 *
 * 摇曳几何：全部 cross 十字面 + 差异化 crossHeight，摇曳权重由 mesher 现有
 * aSway 顶点通道按高度渐变（底部 0 → 顶部 = 植物高度），不新增 shader 通道。
 */
import { CHUNK_SIZE } from '../../core/types';
import type { PluginDefinition } from '../../services/plugins';
import type { BlockInput } from '../../world/blocks';
import type { PlantRule } from '../../world/plantRules';
import type { PlantTrait } from '../../world/plantTraits';

/** 插件 id：按「作者:名称」约定 */
export const SWAY_PLUGIN_ID = 'core:sway-plants';
/** 单列生成权重累加的上界；与 botanyContent 同口径，先做一次廉价 roll 过滤再查世界 */
export const SWAY_ROLL_CEILING = 0.06;

type Painter = (setPixel: (x: number, y: number, hex: number, alpha?: number) => void, rng: () => number) => void;

export interface SwayPlant {
  name: string;
  label: string;
  /** 显式固定 id：307~314 段；存档差分按方块名（palette）持久化，不依赖 id 稳定 */
  id: number;
  trait: PlantTrait;
  /** 群系 → 每列生成权重（0 / 缺省表示不生成） */
  spawn: Partial<Record<string, number>>;
  /** 只在紧邻水体时生成 */
  nearWater?: boolean;
  /** 十字面可视高度（0~1），驱动 mesher aSway 的摇曳权重渐变 */
  crossHeight?: number;
  paint: Painter;
}

const nectar = { item: 'item:nectar', count: 1 };
const wheatSeeds = { item: 'item:wheat_seeds', count: 1 };

// ---- 机制阈值：Trait 与规则共用，避免同一数字散落在多处 ----
/** 风苇：长高的最低持续风强度 */
const SWAY_REED_WIND_MIN = 0.5;
/** 风苇：阵风到达该值才允许借势拔高 */
const SWAY_REED_GUST_MIN = 0.6;
/** 风苇：拔高所需蓄能 */
const SWAY_REED_TALLER_ENERGY = 80;
/** 垂藤：朝树冠攀升的最低持续风强度 */
const VINE_WIND_MIN = 0.35;
/** 垂藤：随机刻攀升概率上界 */
const VINE_GROW_CHANCE = 0.3;
/** 蒲苇：蓄能加成的最低持续风强度 */
const PAMPAS_WIND_MIN = 0.45;
/** 蒲苇：强风蓄能加成 */
const PAMPAS_GAIN = 6;
/** 气生藓：孢子附着的最低持续风强度 */
const MOSS_WIND_MIN = 0.4;
/** 气生藓：贴干蓄能加成 */
const MOSS_TRUNK_GAIN = 4;
/** 风絮草：远距飘散的概率上界（×季节倍率） */
const PUFF_DISPERSE_CHANCE = 0.05;
/** 风絮草：沿下风最远飘散格数 */
const PUFF_DISPERSE_DISTANCE = 3;
/** 风絮草：阵风包络到达该值才启动飘散 */
const PUFF_GUST_MIN = 0.5;
/** 风絮草：飘散概率的季节倍率（冬季草木萧疏，传播减半） */
const SEASON_GROWTH_MULTIPLIER: Readonly<Record<string, number>> = {
  spring: 1,
  summer: 1,
  autumn: 0.8,
  winter: 0.6,
};
/** 飘带草：雨天蓄能加成 */
const RIBBON_RAIN_GAIN = 8;
/** 飘带草：起风日的额外蓄能加成 */
const RIBBON_WIND_GAIN = 4;
/** 翠帷蕨：遮荫窗口 [0.15, 0.5)，两界皆含判断由规则内完成 */
const VEIL_SHADE_MIN = 0.15;
const VEIL_SHADE_MAX = 0.5;
/** 翠帷蕨：遮荫蓄能加成 */
const VEIL_SHADE_GAIN = 5;
/** 风郁金香：阵风到达该值时背风面落种 */
const TULIP_GUST_MIN = 0.65;
/** 风郁金香：背风落种概率上界 */
const TULIP_SOW_CHANCE = 0.1;

/**
 * 8 种风摇植物（插件 id 307~314 末位追加）。
 * 设计分工：风苇高秆借风拔高 / 垂藤向树冠攀垂 / 蒲苇强风蓄能 / 气生藓贴干附生 /
 * 风絮草远距飘散 / 飘带草风雨同补 / 翠帷蕨栖荫 / 风郁金香背风落种，
 * 全部繁殖与生长动作都以 WindSystem 采样为唯一真源。
 */
export const SWAY_PLANTS: readonly SwayPlant[] = [
  {
    name: 'sway_reed',
    label: '风苇',
    id: 307,
    trait: {
      metabolism: 'hydro',
      bloom: 78,
      growthCost: 14,
      shareRadius: 2,
      sharePower: 10,
      harvest: wheatSeeds,
    },
    // 河岸高秆：只在临水处成丛，顶格风摆最明显
    nearWater: true,
    spawn: { plains: 0.0032, beach: 0.0026, mangrove: 0.002 },
    crossHeight: 1,
    paint: (set) => {
      for (let y = 2; y < 16; y++) {
        set(5, y, y % 3 === 0 ? 0x6a9a4a : 0x7ab05a);
        set(8, y, y % 3 === 1 ? 0x5a8a3a : 0x6a9a4a);
        set(11, y, y % 3 === 2 ? 0x7ab05a : 0x8ac06a);
      }
      // 穗头随风倾向一侧
      for (const [x, y] of [
        [10, 2],
        [9, 1],
        [8, 0],
        [7, 1],
      ] as const)
        set(x, y, 0xd8c878);
      set(9, 0, 0xe8d890);
      set(4, 1, 0xc8b868);
      set(5, 0, 0xd8c878);
    },
  },
  {
    name: 'hanging_vine',
    label: '垂藤',
    id: 308,
    trait: {
      metabolism: 'solar',
      bloom: 74,
      growthCost: 12,
      shareRadius: 1,
      sharePower: 8,
      harvest: wheatSeeds,
    },
    // 林下藤蔓：风起才向上朝树冠攀垂，静风时贴地成丛
    spawn: { forest: 0.0024, birch_forest: 0.0028, flower_forest: 0.0012 },
    crossHeight: 0.95,
    paint: (set) => {
      for (let y = 0; y < 16; y++) {
        const sway = y > 8 ? 1 : 0;
        set(8 + sway, y, y % 4 === 0 ? 0x3f7a2f : 0x4f8f3a);
      }
      for (const [x, y] of [
        [6, 13],
        [10, 12],
        [5, 9],
        [11, 7],
        [6, 5],
        [10, 3],
      ] as const)
        set(x, y, 0x5aa845);
      for (const [x, y] of [
        [7, 11],
        [9, 8],
        [7, 6],
      ] as const)
        set(x, y, 0x6ab04a);
    },
  },
  {
    name: 'pampas',
    label: '蒲苇',
    id: 309,
    trait: {
      metabolism: 'solar',
      bloom: 82,
      growthCost: 15,
      shareRadius: 2,
      sharePower: 9,
      harvest: wheatSeeds,
    },
    // 观赏羽絮：不开花也结果，强风天整丛银白
    spawn: { plains: 0.0018, beach: 0.0022, flower_forest: 0.0008 },
    crossHeight: 0.9,
    paint: (set) => {
      for (let y = 6; y < 16; y++) set(7, y, 0x8a9a58);
      for (let y = 7; y < 16; y++) set(9, y, 0x9aaa68);
      // 银白羽絮
      for (let y = 1; y <= 6; y++) {
        const half = y < 3 ? 1 : 2;
        for (let x = 8 - half; x <= 7 + half; x++) set(x, y, (x + y) % 2 === 0 ? 0xf0ead8 : 0xd8d0b8);
      }
      set(8, 0, 0xf8f4e8);
      set(6, 5, 0xe8e0c8);
      set(10, 4, 0xe8e0c8);
    },
  },
  {
    name: 'gust_moss',
    label: '气生藓',
    id: 310,
    trait: {
      metabolism: 'hydro',
      bloom: 70,
      growthCost: 10,
      shareRadius: 1,
      sharePower: 7,
    },
    // 附生藓垫：孢子随风上树，只在贴着实心（树干 / 岩壁）时活跃
    spawn: { forest: 0.002, birch_forest: 0.0022, alpine: 0.0015 },
    crossHeight: 0.35,
    paint: (set) => {
      for (const [dx, dy] of [
        [0, 0],
        [-1, 1],
        [1, 1],
        [-2, 2],
        [2, 2],
        [0, 2],
        [-1, 3],
        [1, 3],
      ] as const)
        set(8 + dx, 9 + dy, (dx + dy) % 2 === 0 ? 0x4a9a3a : 0x5fa84a);
      set(8, 8, 0x6ab85a);
      set(7, 10, 0x3a8a2a);
      set(9, 10, 0x3a8a2a);
    },
  },
  {
    name: 'drift_puff',
    label: '风絮草',
    id: 311,
    trait: {
      metabolism: 'solar',
      bloom: 76,
      growthCost: 13,
      shareRadius: 2,
      sharePower: 9,
    },
    // 絮球远播：阵风一到整团絮球乘风，落点比风信草更远
    spawn: { plains: 0.0022, flower_forest: 0.0015, birch_forest: 0.0012 },
    crossHeight: 0.55,
    paint: (set) => {
      for (let y = 10; y < 16; y++) set(8, y, 0x5a9a4a);
      for (const [dx, dy] of [
        [0, -4],
        [-2, -3],
        [2, -3],
        [-1, -2],
        [1, -2],
        [0, -1],
      ] as const)
        set(8 + dx, 8 + dy, 0xe8e8d8);
      for (const [dx, dy] of [
        [-1, -4],
        [1, -4],
        [-2, -2],
        [2, -2],
        [0, -3],
      ] as const)
        set(8 + dx, 8 + dy, 0xd0d0b0);
    },
  },
  {
    name: 'ribbon_grass',
    label: '飘带草',
    id: 312,
    trait: {
      metabolism: 'hydro',
      bloom: 72,
      growthCost: 11,
      shareRadius: 1,
      sharePower: 8,
    },
    // 水岸飘带：雨得天时、风得地利，风雨交加的日子长得最快
    nearWater: true,
    spawn: { plains: 0.0024, beach: 0.0018, forest: 0.0006 },
    crossHeight: 0.75,
    paint: (set) => {
      for (let y = 3; y < 16; y++) {
        const bend = y > 10 ? 1 : 0;
        set(6 + bend, y, 0x4a9a3a);
        set(9 - bend, y, y % 2 === 0 ? 0x5fa84a : 0x4a9a3a);
      }
      for (const [x, y] of [
        [7, 12],
        [8, 11],
        [8, 7],
        [7, 6],
      ] as const)
        set(x, y, 0x6ab85a);
      set(5, 4, 0x3f8a2f);
      set(10, 5, 0x3f8a2f);
    },
  },
  {
    name: 'veil_fern',
    label: '翠帷蕨',
    id: 313,
    trait: {
      metabolism: 'solar',
      bloom: 74,
      growthCost: 12,
      shareRadius: 2,
      sharePower: 9,
    },
    // 树荫帷幔：只在树荫的柔光里舒展，直晒反而不长
    spawn: { forest: 0.0026, flower_forest: 0.0014 },
    crossHeight: 0.8,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x3f7a2f);
      // 左右对生的羽状复叶
      for (const [x0, dir] of [
        [8, -1],
        [8, 1],
      ] as const) {
        for (let i = 1; i <= 5; i++) {
          const y = 14 - i * 2;
          set(x0 + dir * i, y, 0x4a9a3a);
          set(x0 + dir * (i + 1), y - 1, 0x5fa84a);
        }
      }
      set(8, 8, 0x6ab85a);
      set(7, 13, 0x5fa84a);
      set(9, 13, 0x5fa84a);
    },
  },
  {
    name: 'wind_tulip',
    label: '风郁金香',
    id: 314,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 15,
      shareRadius: 2,
      sharePower: 11,
      flower: true,
      beeAttract: 3,
      harvest: nectar,
    },
    // 背风落种：阵风越大，种子越安稳地落在植株背风面，与风铃草的迎风策略互补
    spawn: { plains: 0.0026, flower_forest: 0.0052, beach: 0.0012 },
    crossHeight: 0.7,
    paint: (set) => {
      for (let y = 8; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 13],
        [10, 13],
      ] as const)
        set(x, y, 0x5a9a3a);
      // 杯状花冠
      for (let y = 2; y <= 7; y++) {
        const half = y < 4 ? 1 : 2;
        for (let x = 8 - half; x <= 7 + half; x++) set(x, y, 0xe87830);
      }
      for (let x = 6; x <= 9; x++) set(x, 2, 0xf8a050);
      set(7, 5, 0xd85818);
      set(8, 4, 0xf8c880);
    },
  },
];

/** 方块注册入参：与内置 cross 植物同构（透明通道、无碰撞、掉落自身） */
export function swayBlockInput(p: SwayPlant): BlockInput {
  return {
    id: p.id,
    name: p.name,
    label: p.label,
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 0,
    sound: 'plant',
    crossHeight: p.crossHeight,
    tiles: { top: p.name, bottom: p.name, side: p.name },
    drops: [{ name: 'self' }],
  };
}

/** 水平四邻的绝对坐标（规则里统一取 y 与自身相同的邻居） */
function horizontal(ctx: Parameters<PlantRule['tick']>[0]): [number, number, number][] {
  return ctx.neighbors(ctx.x, ctx.y, ctx.z).filter(([, ny]) => ny === ctx.y) as [number, number, number][];
}

/**
 * 7 条风场联动生态规则，全部通过 CraftAPI.botany.registerRule 注入。
 * 风向 / 强度 / 阵风一律取自 ctx.wind()（WindSystem 唯一真源）。
 */
export const SWAY_RULES: readonly PlantRule[] = [
  {
    id: 'core:sway-plants:sway-reed-tall',
    owner: SWAY_PLUGIN_ID,
    plants: ['sway_reed'],
    /**
     * 借风拔高：持续风 ≥0.5 时补能；阵风 ≥0.6 且蓄能充足时向上拔高一节。
     * 目标格必须为空，且只允许竖直生长，绝不横向蔓延。
     */
    tick(ctx) {
      const wind = ctx.wind();
      if (wind.strength < SWAY_REED_WIND_MIN) return false;
      if (ctx.rng() > 0.4) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, 5);
      if (wind.gust < SWAY_REED_GUST_MIN) return false;
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < SWAY_REED_TALLER_ENERGY) return false;
      if (ctx.rng() > 0.15) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      if (ctx.get(ctx.x, ctx.y + 1, ctx.z) !== 0) return false;
      return ctx.grow(ctx.x, ctx.y + 1, ctx.z, ctx.id, 'grow');
    },
  },
  {
    id: 'core:sway-plants:hanging-vine-droop',
    owner: SWAY_PLUGIN_ID,
    plants: ['hanging_vine'],
    /**
     * 朝树冠攀垂：静风时贴地成丛；持续风 ≥0.35 才向上攀垂，
     * 目标格需有顶棚（上上方实心）或侧向支撑（水平邻格实心）才可继续。
     */
    tick(ctx) {
      if (ctx.wind().strength < VINE_WIND_MIN) return false;
      if (ctx.rng() > VINE_GROW_CHANCE) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      const tx = ctx.x;
      const ty = ctx.y + 1;
      const tz = ctx.z;
      if (ctx.get(tx, ty, tz) !== 0) return false;
      const hasCanopy = ctx.isSolid(tx, ty + 1, tz);
      const hasWall = horizontal(ctx).some(([nx, ny, nz]) => ny === ty && ctx.isSolid(nx, ny, nz));
      if (!hasCanopy && !hasWall) return false;
      return ctx.grow(tx, ty, tz, ctx.id, 'grow');
    },
  },
  {
    id: 'core:sway-plants:pampas-wind',
    owner: SWAY_PLUGIN_ID,
    plants: ['pampas'],
    /** 强风蓄能：持续风 ≥0.45 时羽絮捕风补能，风越大长得越快 */
    tick(ctx) {
      if (ctx.wind().strength < PAMPAS_WIND_MIN) return false;
      if (ctx.rng() > 0.4) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, PAMPAS_GAIN);
      return false;
    },
  },
  {
    id: 'core:sway-plants:moss-trunk',
    owner: SWAY_PLUGIN_ID,
    plants: ['gust_moss'],
    /** 孢子上树：起风天贴着实心（树干 / 岩壁）的藓垫补能，离干则停滞 */
    tick(ctx) {
      if (ctx.wind().strength < MOSS_WIND_MIN) return false;
      if (ctx.rng() > 0.35) return false;
      const onTrunk = horizontal(ctx).some(([nx, ny, nz]) => ctx.isSolid(nx, ny, nz));
      if (onTrunk) ctx.boost(ctx.x, ctx.y, ctx.z, MOSS_TRUNK_GAIN);
      return false;
    },
  },
  {
    id: 'core:sway-plants:drift-puff-disperse',
    owner: SWAY_PLUGIN_ID,
    plants: ['drift_puff'],
    /**
     * 絮球远播：阵风 ≥0.5 才启动，沿下风 1~3 格找「空位 + 下方实心」落种，
     * 概率受季节倍率调制（冬季草木萧疏，传播减慢）。
     */
    tick(ctx) {
      const wind = ctx.wind();
      if (wind.gust < PUFF_GUST_MIN) return false;
      const multiplier = SEASON_GROWTH_MULTIPLIER[ctx.season()] ?? 1;
      if (ctx.rng() > PUFF_DISPERSE_CHANCE * multiplier) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      for (let step = 1; step <= PUFF_DISPERSE_DISTANCE; step++) {
        const nx = ctx.x + wind.dx * step;
        const nz = ctx.z + wind.dz * step;
        if (ctx.get(nx, ctx.y, nz) !== 0) continue;
        if (!ctx.isSolid(nx, ctx.y - 1, nz)) continue;
        if (ctx.grow(nx, ctx.y, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  {
    id: 'core:sway-plants:ribbon-storm',
    owner: SWAY_PLUGIN_ID,
    plants: ['ribbon_grass'],
    /** 风雨同补：雨天 +8、起风 +4，可以叠加——风雨交加的日子长得最快 */
    tick(ctx) {
      if (ctx.rng() > 0.35) return false;
      let gain = 0;
      if (ctx.weather() === 'rain') gain += RIBBON_RAIN_GAIN;
      if (ctx.wind().strength >= PAMPAS_WIND_MIN) gain += RIBBON_WIND_GAIN;
      if (gain <= 0) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, gain);
      return false;
    },
  },
  {
    id: 'core:sway-plants:veil-shade',
    owner: SWAY_PLUGIN_ID,
    plants: ['veil_fern'],
    /**
     * 树荫帷幔：柔光窗口 [0.15, 0.5) 内补能；蓄能充足时同窗内向邻格空位扩散，
     * 直晒（≥0.5）完全不动作，翠帷蕨因此总留在树冠底下。
     */
    tick(ctx) {
      if (ctx.daylight < VEIL_SHADE_MIN || ctx.daylight >= VEIL_SHADE_MAX) return false;
      if (ctx.rng() > 0.35) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, VEIL_SHADE_GAIN);
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < 88 || ctx.rng() > 0.15) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      for (const [nx, ny, nz] of horizontal(ctx)) {
        if (ctx.get(nx, ny, nz) !== 0 || !ctx.isSolid(nx, ny - 1, nz)) continue;
        if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  {
    id: 'core:sway-plants:tulip-leeward',
    owner: SWAY_PLUGIN_ID,
    plants: ['wind_tulip'],
    /**
     * 背风落种：阵风 ≥0.65 时种子落在植株背风面（下风反向一格），
     * 与风铃草的「迎风播种」互补——两者混种可铺满风道两侧。
     */
    tick(ctx) {
      const wind = ctx.wind();
      if (wind.gust < TULIP_GUST_MIN) return false;
      if (ctx.rng() > TULIP_SOW_CHANCE) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      const nx = ctx.x - wind.dx;
      const nz = ctx.z - wind.dz;
      if (ctx.get(nx, ctx.y, nz) !== 0) return false;
      if (!ctx.isSolid(nx, ctx.y - 1, nz)) return false;
      return ctx.grow(nx, ctx.y, nz, ctx.id, 'spread');
    },
  },
];

/**
 * 自然生成选种（纯函数）：roll 为 0~1 的确定性哈希。
 * 按 SWAY_PLANTS 顺序累加权重，命中即返回；nearWater 为 false 时
 * 临水物种直接跳过，不会挤占后面物种的权重。
 */
export function planSwaySpawn(biome: string, roll: number, nearWater: boolean): string | null {
  if (roll >= SWAY_ROLL_CEILING) return null;
  let acc = 0;
  for (const p of SWAY_PLANTS) {
    const weight = p.spawn[biome] ?? 0;
    if (weight <= 0) continue;
    if (p.nearWater && !nearWater) continue;
    acc += weight;
    if (roll < acc) return p.name;
  }
  return null;
}

/** 坐标哈希：只依赖 world seed 与世界坐标，区块生成顺序不影响结果 */
export function swaySpawnHash(x: number, z: number, seed: number): number {
  let h = (x * 374761393 + z * 668265263 + seed * 1442695041 + 0x5f3b) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 内置插件：飘摇的植物。
 * 权限按最小原则声明（与 botany-expansion 同口径）：注册纹理与方块、
 * 注册特性与规则、在 chunk:generated 时经 decorate 补种（生成期写入）。
 */
export const swayPlantsPlugin: PluginDefinition = {
  manifest: {
    id: SWAY_PLUGIN_ID,
    version: '1.0.0',
    description: '8 种风摇植物 + 7 条风场联动规则 + 按群系自然生成，摇曳几何由 crossHeight 驱动 aSway',
    permissions: ['blocks:register', 'botany:register', 'world:write'],
  },
  setup(ctx) {
    const api = ctx.api;

    // 1) 纹理与方块：registerTile 同名覆盖、方块按名字判重，保证 disable→enable 幂等
    for (const p of SWAY_PLANTS) {
      api.registerTile(p.name, p.paint);
      if (!api.blocks.byNameGet(p.name)) api.registerBlock(swayBlockInput(p));
    }

    // 2) 特性与规则：先按 owner 清一遍，重复启用不会触发「规则重复注册」
    api.botany.unregisterRules(SWAY_PLUGIN_ID);
    for (const p of SWAY_PLANTS) api.botany.registerPlant(p.name, p.trait);
    for (const rule of SWAY_RULES) api.botany.registerRule(rule);

    // 3) 自然生成：订阅 chunk:generated 按群系补种，坐标哈希保证确定性
    const waterId = api.blocks.byNameGet('water')?.id ?? 0;
    ctx.events.on('chunk:generated', ({ cx, cz }) => {
      const seed = api.world.seed();
      const x0 = cx * CHUNK_SIZE;
      const z0 = cz * CHUNK_SIZE;
      for (let dz = 0; dz < CHUNK_SIZE; dz++) {
        for (let dx = 0; dx < CHUNK_SIZE; dx++) {
          const x = x0 + dx;
          const z = z0 + dz;
          const roll = swaySpawnHash(x, z, seed);
          if (roll >= SWAY_ROLL_CEILING) continue;

          const biome = api.world.biomeAt(x, z);
          const y = api.world.surfaceHeight(x, z) + 1;
          const current = api.world.getBlock(x, y, z);
          if (current !== 0 && !api.blocks.get(current).liquid) continue;

          const nearWater =
            waterId !== 0 &&
            (api.world.getBlock(x - 1, y, z) === waterId ||
              api.world.getBlock(x + 1, y, z) === waterId ||
              api.world.getBlock(x, y, z - 1) === waterId ||
              api.world.getBlock(x, y, z + 1) === waterId);
          const name = planSwaySpawn(biome, roll, nearWater);
          if (!name) continue;

          const def = api.blocks.byNameGet(name);
          if (!def) continue;
          const below = api.blocks.get(api.world.getBlock(x, y - 1, z));
          if (!below.solid && !below.liquid) continue;
          // 生成期写入：不记录存档差分、不标脏、不触发光照增量
          api.world.decorate(x, y, z, def.id);
        }
      }
    });

    ctx.onDispose(() => {
      api.botany.unregisterRules(SWAY_PLUGIN_ID);
      for (const p of SWAY_PLANTS) api.botany.unregisterPlant(p.name);
      ctx.log('飘摇的植物已停用：规则与特性已注销，方块保留为静态装饰');
    });

    ctx.log('飘摇的植物已启用', {
      plants: SWAY_PLANTS.length,
      rules: SWAY_RULES.length,
    });
  },
};
