import { clamp, smoothstep, WORLD_HEIGHT } from '../core/types';

/**
 * 深岩之脉（Deepstone Veins）—— 地下垂直分带纯逻辑。
 *
 * 现有 39 个群系全部按「温度 × 湿度」铺在水平方向，地下只有洞穴噪声与矿脉；
 * 本模块把 **Y 轴** 变成可内容化的维度：三条地下带，带边界由低频值噪声扰动。
 *
 * 契约（与地形生成同口径）：
 * - 全部由「世界坐标 + seed」决定，区块生成顺序不影响结果，Worker 逐位一致；
 * - 不依赖 three / DOM / World / TextureAtlas，纯数据可进快照（DATA-010）；
 * - 不引入新随机源：整数哈希族与 `generator.hash2i` 同源，无 `Math.random`；
 * - 不动 `BiomeId` 联合类型与 `BIOME_PROFILES` 谓词级联，独立成表。
 *
 * 性能口径（列预计算）：
 * 边界偏移只依赖 `(x, z, seed)`，与 `y` 无关。生成管线按列扫描 y 时用
 * `caveColumnAt` 在列外层算一次三条边界，列内用 `depthBandInColumnInto`
 * 写入复用对象——零噪声调用、零分配。逐格便捷入口 `depthBand` 保留兼容，
 * 内部短路到「只算命中带之前的边界」。
 */

export type CaveLayerId = 'dripstone' | 'fungal' | 'core';
/** 带判定结果：地表之上 / 三条地下带 / 基岩层 */
export type CaveBand = CaveLayerId | 'surface' | 'bedrock';

export interface CaveLayer {
  readonly id: CaveLayerId;
  readonly label: string;
  /** 名义下界（含），实际边界由 `caveBoundaryOffset` 扰动 */
  readonly minY: number;
  /** 名义上界（不含） */
  readonly maxY: number;
  /** 湿度适配区间 [0,1]，决定该带内容密度 */
  readonly humidity: readonly [number, number];
  /** 该带方块光基准（0~15），供后续彩色光源色表读取 */
  readonly light: number;
  /** 光源色（线性 RGB，0~1）；P0 只定数据契约，P2 才接 shader */
  readonly tint: readonly [number, number, number];
}

/** 自上而下（高 y → 低 y）排列，新增带只能在末尾追加低 y 段 */
export const CAVE_LAYERS: readonly CaveLayer[] = [
  {
    id: 'dripstone',
    label: '滴水带',
    minY: 24,
    maxY: 52,
    humidity: [0.45, 1],
    light: 3,
    tint: [0.62, 0.78, 0.95],
  },
  {
    id: 'fungal',
    label: '菌光带',
    minY: 8,
    maxY: 24,
    humidity: [0.3, 0.85],
    light: 9,
    tint: [0.55, 0.95, 0.78],
  },
  {
    id: 'core',
    label: '熔核带',
    minY: 1,
    maxY: 8,
    humidity: [0, 0.45],
    light: 14,
    tint: [1, 0.62, 0.35],
  },
];

/** 边界噪声的特征波长（格）：越大越低频，避免带界面碎成锯齿 */
export const CAVE_WAVELENGTH = 12;
/** 边界扰动上限（格），±2 保证相邻带（间距 ≥ 8）永不交叉 */
export const CAVE_BOUNDARY_WOBBLE = 2;
/** 湿度偏离适配区间的衰减宽度 */
const HUMIDITY_FALLOFF = 0.35;
/** 三条带的名义下界，热路径免去 `CAVE_LAYERS[i].minY` 的逐层取属性 */
const MIN_Y = CAVE_LAYERS.map((l) => l.minY);
/** 湿度适配区间按带 id 直查，热路径免 `find` */
const HUMIDITY: Record<CaveLayerId, readonly [number, number]> = {
  dripstone: CAVE_LAYERS[0].humidity,
  fungal: CAVE_LAYERS[1].humidity,
  core: CAVE_LAYERS[2].humidity,
};
const TOP_Y = CAVE_LAYERS[0].maxY;

/** 与 `generator.hash2i` 同族的确定性整数哈希，返回 [0,1) */
function hash2i(x: number, z: number, seed: number, salt: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed ^ salt, 144665)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * 格点哈希 + smoothstep fade 双线性插值，返回 [-1,1]。
 * fade 与 `noiseMath` 的 `t²(3-2t)` 同形；格点值走整数哈希而非 perm 查表，
 * 因此与 `Noise` 实例数值不同，但确定性、低频与插值语义一致。
 */
export function caveValueNoise2(x: number, z: number, seed: number, salt = 0): number {
  const fx = x / CAVE_WAVELENGTH;
  const fz = z / CAVE_WAVELENGTH;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const ax = fx - ix;
  const az = fz - iz;
  const tx = ax * ax * (3 - 2 * ax);
  const tz = az * az * (3 - 2 * az);
  const n00 = hash2i(ix, iz, seed, salt) * 2 - 1;
  const n10 = hash2i(ix + 1, iz, seed, salt) * 2 - 1;
  const n01 = hash2i(ix, iz + 1, seed, salt) * 2 - 1;
  const n11 = hash2i(ix + 1, iz + 1, seed, salt) * 2 - 1;
  const a = n00 + (n10 - n00) * tx;
  const b = n01 + (n11 - n01) * tx;
  return a + (b - a) * tz;
}

/** 某条名义边界在当前水平坐标上的扰动量（整数格，±CAVE_BOUNDARY_WOBBLE） */
export function caveBoundaryOffset(x: number, z: number, seed: number, boundary: number): number {
  return Math.round(caveValueNoise2(x, z, seed, 0x5eed ^ boundary) * CAVE_BOUNDARY_WOBBLE);
}

/** 一条列的三个实际边界（自上而下严格递减），纯数据、可进快照 */
export interface CaveColumn {
  readonly e0: number;
  readonly e1: number;
  readonly e2: number;
}

/** 可写列缓冲：区块的列循环复用同一个对象，连列外层也不分配 */
export interface CaveColumnBuffer {
  e0: number;
  e1: number;
  e2: number;
}

export function makeCaveColumn(): CaveColumnBuffer {
  return { e0: 0, e1: 0, e2: 0 };
}

function boundaryEdge(x: number, z: number, seed: number, nominal: number): number {
  return clamp(nominal + caveBoundaryOffset(x, z, seed, nominal), 1, WORLD_HEIGHT - 1);
}

/** 列外层零分配：写入复用缓冲，列内 y 循环不再触碰噪声（P1 接线的入口） */
export function caveColumnAtInto(x: number, z: number, seed: number, out: CaveColumnBuffer): CaveColumnBuffer {
  out.e0 = boundaryEdge(x, z, seed, MIN_Y[0]);
  out.e1 = boundaryEdge(x, z, seed, MIN_Y[1]);
  out.e2 = boundaryEdge(x, z, seed, MIN_Y[2]);
  return out;
}

/** 列外层一次算出三条边界（便捷入口，每次返回一个小对象） */
export function caveColumnAt(x: number, z: number, seed: number): CaveColumn {
  return caveColumnAtInto(x, z, seed, makeCaveColumn());
}

/** 三条带在该列的实际边界（自上而下严格递减），供 F3 / 结构 / 测试复用 */
export function caveBandEdges(x: number, z: number, seed: number): readonly { id: CaveLayerId; edge: number }[] {
  const col = caveColumnAt(x, z, seed);
  return [
    { id: CAVE_LAYERS[0].id, edge: col.e0 },
    { id: CAVE_LAYERS[1].id, edge: col.e1 },
    { id: CAVE_LAYERS[2].id, edge: col.e2 },
  ];
}

/** 直查，不 `find`：热路径与结构阶段都会调 */
export function layerById(id: CaveLayerId): CaveLayer {
  switch (id) {
    case 'dripstone':
      return CAVE_LAYERS[0];
    case 'fungal':
      return CAVE_LAYERS[1];
    case 'core':
      return CAVE_LAYERS[2];
    default:
      throw new Error(`[caveLayers] 未知地下带：${id}`);
  }
}

/** 湿度适配度 0~1：带内为 1，偏离适配区间按 smoothstep 衰减，供 decorate 概率使用 */
export function bandIntensity(id: CaveLayerId, humidity: number): number {
  const [lo, hi] = HUMIDITY[id];
  const h = clamp(humidity, 0, 1);
  const distance = h < lo ? lo - h : h > hi ? h - hi : 0;
  return 1 - smoothstep(0, HUMIDITY_FALLOFF, distance);
}

export interface CaveBandResult {
  band: CaveBand;
  /** 命中地下带时为带 id，否则 null */
  layer: CaveLayerId | null;
  /** 内容密度权重 0~1 */
  intensity: number;
  /** 命中带的实际下边界（surface / bedrock 时为邻近边界） */
  edge: number;
}

/** 复用这个对象即可让列内循环零分配（调用方持有，模块不缓存） */
export function makeCaveBandResult(): CaveBandResult {
  return { band: 'surface', layer: null, intensity: 0, edge: 0 };
}

/** 写入复用结果对象：零噪声调用、零分配 */
export function depthBandInColumnInto(
  y: number,
  col: CaveColumn,
  humidity: number,
  out: CaveBandResult,
): CaveBandResult {
  if (y >= TOP_Y) {
    out.band = 'surface';
    out.layer = null;
    out.intensity = 0;
    out.edge = TOP_Y;
    return out;
  }
  if (y < 1) {
    out.band = 'bedrock';
    out.layer = null;
    out.intensity = 0;
    out.edge = 1;
    return out;
  }
  let id: CaveLayerId;
  let edge: number;
  if (y >= col.e0) {
    id = CAVE_LAYERS[0].id;
    edge = col.e0;
  } else if (y >= col.e1) {
    id = CAVE_LAYERS[1].id;
    edge = col.e1;
  } else {
    // 最下带边界被扰动到 y=1 之上时钳回最下带，保证地下无空洞
    id = CAVE_LAYERS[2].id;
    edge = col.e2;
  }
  out.band = id;
  out.layer = id;
  out.intensity = bandIntensity(id, humidity);
  out.edge = edge;
  return out;
}

/** 列路径便捷入口（每次返回新对象；热路径请用 Into 版本） */
export function depthBandInColumn(y: number, col: CaveColumn, humidity: number): CaveBandResult {
  return depthBandInColumnInto(y, col, humidity, makeCaveBandResult());
}

/**
 * 垂直带判定：给定世界坐标、seed 与湿度，返回所属带及内容权重。
 * 纯函数、无状态，可安全用于生成 Worker 与快照断言。
 * 逐格便捷入口：短路到「只算命中带之前的边界」，命中上带时不碰下带噪声。
 */
export function depthBand(y: number, x: number, z: number, seed: number, humidity: number): CaveBandResult {
  if (y >= TOP_Y) return { band: 'surface', layer: null, intensity: 0, edge: TOP_Y };
  if (y < 1) return { band: 'bedrock', layer: null, intensity: 0, edge: 1 };

  let lastEdge = 1;
  for (let i = 0; i < MIN_Y.length; i++) {
    const edge = boundaryEdge(x, z, seed, MIN_Y[i]);
    lastEdge = edge;
    if (y >= edge) {
      const id = CAVE_LAYERS[i].id;
      return { band: id, layer: id, intensity: bandIntensity(id, humidity), edge };
    }
  }
  // 地下无空洞：三条边界都不命中也归最下带
  const id = CAVE_LAYERS[MIN_Y.length - 1].id;
  return { band: id, layer: id, intensity: bandIntensity(id, humidity), edge: lastEdge };
}

/** 名义带（不依赖 x/z/seed）：结构阶段 / 快速裁剪用，零噪声 */
export function nominalLayerAtY(y: number): CaveLayerId | null {
  for (let i = 0; i < CAVE_LAYERS.length; i++) {
    if (y >= CAVE_LAYERS[i].minY && y < CAVE_LAYERS[i].maxY) return CAVE_LAYERS[i].id;
  }
  return null;
}

/**
 * 各地下带用于「替换纯石头格」的候选方块（纯数据、可进快照）。
 * 只收立方块：十字面装饰（钟乳石 / 菌光菇 / 结晶簇）留给后续洞穴壁接线，
 * 避免把需要支撑的十字面直接塞进地层。生成阶段按世界坐标哈希确定性挑选。
 */
export const DEEPSTONE_BLOCKS: Readonly<Record<CaveLayerId, readonly string[]>> = {
  dripstone: ['dripstone_block', 'calcite', 'seep_stone', 'cave_moss'],
  fungal: ['cave_glow_lichen', 'echo_geode', 'spore_block'],
  core: ['deepslate', 'rift_blackstone', 'magma_vein', 'core_brick', 'core_glass'],
};

/**
 * 洞穴壁十字面装饰候选（纯数据、可进快照，P3 补完）。
 *
 * 与 `DEEPSTONE_BLOCKS` 分开的原因：十字面 `solid: false`，必须挂在洞穴的
 * 顶 / 底面而不是塞进地层，所以要单独走「空气格 + 上下支撑校验」的第二遍扫描。
 * - `hang`：上方为实心支撑时挂在洞顶（钟乳石）；
 * - `stand`：下方为实心支撑时立在洞底（石笋 / 菌光菇 / 结晶簇）；
 * - 两者皆空表示本带不生成十字面（熔核带是硬岩与自发光，如实留空）。
 *
 * 支撑判定只读取 y±1 邻居，不读水平邻居 —— 水平邻居跨区块边界会引发接缝不一致，
 * 而 y 不跨区块，天然保证 Worker / 区块顺序无关（DATA-010）。
 */
export interface CaveDecorations {
  hang: readonly string[];
  stand: readonly string[];
}
export const DEEPSTONE_DECORATIONS: Readonly<Record<CaveLayerId, CaveDecorations>> = {
  dripstone: { hang: ['stalactite'], stand: ['stalagmite'] },
  fungal: { hang: ['stalactite'], stand: ['fungal_cap', 'crystal_cluster'] },
  core: { hang: [], stand: [] },
};

/** 供生成器构造期建「非支撑集合」的全量十字面名字（顺序稳定） */
export const DEEPSTONE_DECORATION_NAMES: readonly string[] = [
  ...new Set(Object.values(DEEPSTONE_DECORATIONS).flatMap((d) => [...d.hang, ...d.stand])),
];

/** 供生成器构造期解析 id 的全量名字表（顺序稳定，与带表同源） */
export const DEEPSTONE_BLOCK_NAMES: readonly string[] = [
  'dripstone_block',
  'stalactite',
  'stalagmite',
  'cave_moss',
  'calcite',
  'seep_stone',
  'cave_glow_lichen',
  'fungal_cap',
  'crystal_cluster',
  'echo_geode',
  'spore_block',
  'deepslate',
  'rift_blackstone',
  'core_glass',
  'magma_vein',
  'core_brick',
];

/** P2 彩色光源色表：带 id → { light, tint }，纯数据、可进快照 */
export function caveLightPalette(): Record<CaveLayerId, { light: number; tint: readonly [number, number, number] }> {
  return {
    dripstone: { light: CAVE_LAYERS[0].light, tint: CAVE_LAYERS[0].tint },
    fungal: { light: CAVE_LAYERS[1].light, tint: CAVE_LAYERS[1].tint },
    core: { light: CAVE_LAYERS[2].light, tint: CAVE_LAYERS[2].tint },
  };
}
