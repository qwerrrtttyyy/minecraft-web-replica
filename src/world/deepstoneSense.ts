/**
 * 深岩之脉 P5：地下带感知 / 暗适应（纯逻辑，不依赖 three / DOM / World）。
 *
 * 给 `?deepstone=1` 补上「人在哪条带、眼睛适应到什么程度」的可观测层：
 * - 带判定复用 `caveColumnAtInto` + `depthBandInColumnInto`，与生成期**完全同源**
 *   （都是「世界坐标 + seed」的确定性函数，Worker / 区块顺序无关）；
 * - 暗适应是一个**无状态的一阶趋近**：模块不持有状态，进度由调用方传入并回写，
 *   因此可以随时重建、随时进快照，不新增存档字段；
 * - 全部走 Into 缓冲，逐帧**零分配**（与 `caveLayers` 的列缓冲同口径）；列边界缓存键
 *   也只存在调用方持有的缓冲里，键变即重算，对任意输入序列与逐次计算逐位等价；
 * - 零新增随机源 / 方块 id / tile / 依赖；文案与色值真源是 `CAVE_LAYERS[].label/tint`。
 *
 * 为什么单独成模块而不塞进 HUD：HUD 是 DOM 层，感知是纯数据层，
 * 这样 `test:deepstone-sense` 可以离线跑完整契约，不需要浏览器。
 */

import {
  CAVE_LAYERS,
  type CaveBandResult,
  type CaveColumn,
  type CaveLayerId,
  caveColumnAtInto,
  depthBandInColumnInto,
  makeCaveBandResult,
  makeCaveColumn,
} from './caveLayers';

/** 地下带顶部（名义值），用于算「地表以下深度」 */
export const SENSE_TOP_Y = CAVE_LAYERS[0].maxY;
/** 进入地下后暗适应趋近 1 的时间常数（秒）；离开时更快回落 */
export const ADAPT_TAU_ENTER = 3.5;
export const ADAPT_TAU_LEAVE = 1.2;
/** HUD veil 的初始最大压暗量：刚进洞时最暗，适应后回到 0 */
export const VEIL_MAX = 0.26;
/** veil 写入量化级数：只有量化值变化才碰 DOM，避免每帧样式写入 */
export const VEIL_QUANTUM = 32;

/** 每带的环境提示（纯数据；真源带名仍取 CAVE_LAYERS[].label） */
export const DEEPSTONE_HINTS: Readonly<Record<CaveLayerId, string>> = {
  dripstone: '洞顶渗水 · 留意钟乳石',
  fungal: '菌光微明 · 结晶簇在洞底',
  core: '熔核灼热 · 岩层坚硬',
};

export interface DeepstoneSense {
  layer: CaveLayerId | null;
  /** 带中文名；地表 / 基岩层为空串 */
  label: string;
  /** 环境提示；地表 / 基岩层为空串 */
  hint: string;
  /** 带色（直接引用 CAVE_LAYERS[].tint，不分配） */
  tint: readonly [number, number, number];
  /** 距地下带顶部的格数（地表为 0） */
  depth: number;
  /** 暗适应进度 0~1 */
  adapt: number;
  /** 是否应显示地下带横幅 */
  visible: boolean;
  /** 命中带的实际下边界（供 F3 / 调试） */
  edge: number;
  /** 暗角不透明度 0~VEIL_MAX（关闭态恒为 0） */
  veil: number;
  /** 横幅文案（纯数据派生，HUD 直接取用） */
  banner: string;
}

/** 复用缓冲：整个帧循环持有一个，逐帧零分配 */
/**
 * 带 id → CAVE_LAYERS 下标，逐帧直查替代 find（与 layerById 同口径）。
 * 审查修正：由带表本身生成，不能硬编码 —— CAVE_LAYERS 契约允许在末尾追加新带，
 * 硬编码表会让新带查到 undefined 从而取错 label / tint。模块加载期一次构造。
 */
const LAYER_INDEX: Readonly<Record<CaveLayerId, number>> = CAVE_LAYERS.reduce(
  (acc, l, i) => {
    acc[l.id] = i;
    return acc;
  },
  {} as Record<CaveLayerId, number>,
);

export interface DeepstoneSenseBuffer {
  result: DeepstoneSense;
  col: CaveColumn;
  band: CaveBandResult;
  /**
   * 审查优化：列边界只依赖 (x, z, seed)，玩家在同一列内移动时无需重算 12 次哈希。
   * 缓存键显式存在**调用方持有**的缓冲里（模块仍无全局状态），键变化即重算，
   * 因此对任何输入序列都与逐次 `caveColumnAtInto` 逐位等价、可随时丢弃重建。
   */
  colSeed: number;
  colX: number;
  colZ: number;
}

export function makeDeepstoneSenseBuffer(): DeepstoneSenseBuffer {
  return {
    result: {
      layer: null,
      label: '',
      hint: '',
      tint: CAVE_LAYERS[0].tint,
      depth: 0,
      adapt: 0,
      visible: false,
      edge: SENSE_TOP_Y,
      veil: 0,
      banner: '',
    },
    col: makeCaveColumn(),
    band: makeCaveBandResult(),
    // NaN 必然不等于任何有效坐标 / seed，保证首次调用一定计算列边界
    colSeed: Number.NaN,
    colX: Number.NaN,
    colZ: Number.NaN,
  };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 一阶趋近：dt=0 时严格不变，dt→∞ 时趋近目标，恒在 [0,1] */
export function adaptToward(adapt: number, target: number, dt: number): number {
  if (!(dt > 0)) return clamp01(adapt);
  const tau = target > adapt ? ADAPT_TAU_ENTER : ADAPT_TAU_LEAVE;
  const k = 1 - Math.exp(-dt / tau);
  return clamp01(adapt + (target - adapt) * k);
}

/**
 * 逐帧感知（Into 版本，返回 buf.result 本身）。
 *
 * `x/z` 由调用方做规范坐标（有限行星 `planet.wrapBlock`）；`y` 用玩家脚部高度。
 * `daylight` 不参与带判定，只作未来扩展保留 —— 避免「白天地下不算地下」这种
 * 与生成期不一致的口径，带判定必须与 `decorateDeepstone` 逐位同源。
 */
export function senseDeepstoneInto(
  buf: DeepstoneSenseBuffer,
  seed: number,
  x: number,
  y: number,
  z: number,
  dt: number,
  adaptIn: number,
): DeepstoneSense {
  const out = buf.result;
  // 同列跳过列边界重算（3 条边界 × 4 次哈希 = 12 次）；键由调用方持有、语义无状态
  if (buf.colSeed !== seed || buf.colX !== x || buf.colZ !== z) {
    caveColumnAtInto(x, z, seed, buf.col);
    buf.colSeed = seed;
    buf.colX = x;
    buf.colZ = z;
  }
  // humidity 只影响 intensity，layer 判定只看 y 与列边界；传中性值避免引入噪声后端
  depthBandInColumnInto(Math.floor(y), buf.col, 0.5, buf.band);
  const layer = buf.band.layer;
  const adapt = adaptToward(adaptIn, layer ? 1 : 0, dt);
  const def = layer ? CAVE_LAYERS[LAYER_INDEX[layer]] : null;
  out.layer = layer;
  out.label = def ? def.label : '';
  out.hint = layer ? DEEPSTONE_HINTS[layer] : '';
  out.tint = def ? def.tint : CAVE_LAYERS[0].tint;
  out.edge = buf.band.edge;
  out.depth = layer ? Math.max(0, Math.floor(SENSE_TOP_Y - y)) : 0;
  out.adapt = adapt;
  out.visible = layer !== null;
  // 暗角：刚下洞（adapt≈0）最暗，眼睛适应后（adapt→1）恢复；地表恒 0
  out.veil = layer ? VEIL_MAX * (1 - adapt) : 0;
  out.banner = def ? `${def.label} · 深度 ${out.depth} 格 · ${out.hint}` : '';
  return out;
}

/** 便捷入口（每次新建缓冲；逐帧热路径请用 Into 版本） */
export function senseDeepstone(
  seed: number,
  x: number,
  y: number,
  z: number,
  dt: number,
  adaptIn: number,
): DeepstoneSense {
  return senseDeepstoneInto(makeDeepstoneSenseBuffer(), seed, x, y, z, dt, adaptIn);
}

/** veil 量化：0~VEIL_QUANTUM 的整数，供 HUD 节流 DOM 写入 */
export function veilStep(veil: number): number {
  return Math.round((clamp01(veil / VEIL_MAX) * VEIL_QUANTUM));
}
