/**
 * 深岩之脉 P8：地下带氛围粒子（纯逻辑，不依赖 three / DOM / 粒子池）。
 *
 * 给三条地下带各一种"空气感"：滴水带的冷蓝水滴下落、菌光带的青绿孢子缓升、
 * 熔核带的暖橙余烬上飘。只在玩家所在的带发射，颜色真源直接取
 * `DeepstoneSense.tint`（即 `CAVE_LAYERS[].tint`），本模块不复制色值。
 *
 * 契约（与前几批一致）：
 * - 带判定完全来自 P5 感知结果（已与生成期逐位同源），不重算列边界、不读世界；
 * - 发射时刻由**固定速率累加器**决定，位置抖动走 `villageHash`（确定性哈希族），
 *   **零新增随机源**；粒子池内部的 Math.random jitter 是既有纯表现语义
 *   （见 `Particles.shoreFoam` 注释），不进存档、不影响任何确定性逻辑；
 * - 状态（累加器、上一带、tick）全部放在**调用方持有**的缓冲里，模块无全局状态、
 *   可随时丢弃重建；Into 写复用对象，逐帧零分配；
 * - 复用既有单个 Points 池（单 draw call），不新增系统 / 材质 / 几何 / 依赖。
 */

import { villageHash } from '../core/village';
import type { CaveLayerId } from './caveLayers';
import { CAVE_LAYERS } from './caveLayers';
import type { DeepstoneSense } from './deepstoneSense';

export interface DeepstoneMoteDef {
  /** 每秒发射簇数 */
  readonly rate: number;
  /** 每簇粒子数 */
  readonly count: number;
  /** 簇内散布半径（交给粒子池 jitter） */
  readonly spread: number;
  /** 竖直漂移速度：负=下落、正=上飘 */
  readonly driftY: number;
  /** 粒子寿命（秒） */
  readonly life: number;
}

/**
 * 三带粒子表（纯数据、可进快照）。
 * 越深越"活"：熔核带余烬最密，菌光带孢子最慢最长寿，滴水带是短促下落的水滴。
 */
export const DEEPSTONE_MOTES: Readonly<Record<CaveLayerId, DeepstoneMoteDef>> = {
  dripstone: { rate: 2.2, count: 3, spread: 0.7, driftY: -1.6, life: 1.4 },
  fungal: { rate: 1.6, count: 3, spread: 0.9, driftY: 0.35, life: 2.2 },
  core: { rate: 2.6, count: 4, spread: 0.8, driftY: 0.9, life: 1.6 },
};

/** 抖动半径（格）：围绕玩家的小立方体，避免粒子糊在脸上 */
export const MOTE_JITTER = 3;
/** 带 id → 下标（由带表生成，不硬编码；与感知 / 声景同口径） */
const LAYER_INDEX: Readonly<Record<CaveLayerId, number>> = CAVE_LAYERS.reduce(
  (acc, l, i) => {
    acc[l.id] = i;
    return acc;
  },
  {} as Record<CaveLayerId, number>,
);
/** 单簇粒子数上限守卫（既有池容量 800，留出充足余量） */
export const MOTE_COUNT_CAP = 8;

export interface DeepstoneMoteBuffer {
  acc: number;
  tick: number;
  layer: CaveLayerId | null;
}

export function makeDeepstoneMoteBuffer(): DeepstoneMoteBuffer {
  return { acc: 0, tick: 0, layer: null };
}

export interface MoteEmission {
  /** 本帧是否发射 */
  emit: boolean;
  /** 发射簇数（速率很高 / dt 很大时可能 >1，仍逐簇发射） */
  bursts: number;
  def: DeepstoneMoteDef;
  x: number;
  y: number;
  z: number;
  /** 色值真源：直接引用 sense.tint，不复制不分配 */
  color: readonly [number, number, number];
  /** 供粒子池调用的可变元组（复用，避免发射时分配小数组） */
  colorTuple: [number, number, number];
  /** 供调试 / F3：当前带 */
  layer: CaveLayerId | null;
}

/** 复用对象初始态（字段由 moteEmissionInto 覆盖） */
export function makeMoteEmission(): MoteEmission {
  return {
    emit: false,
    bursts: 0,
    def: DEEPSTONE_MOTES.dripstone,
    x: 0,
    y: 0,
    z: 0,
    color: CAVE_LAYERS[0].tint,
    colorTuple: [0, 0, 0],
    layer: null,
  };
}

/** 数据契约：三带齐全、参数合法、主题单调（水滴下落 / 孢子缓升 / 余烬上飘） */
export function deepstoneMoteContractOk(): boolean {
  if (Object.keys(DEEPSTONE_MOTES).length !== CAVE_LAYERS.length) return false;
  for (const layer of CAVE_LAYERS) {
    const d = DEEPSTONE_MOTES[layer.id];
    if (!d) return false;
    if (!(d.rate > 0 && d.rate <= 8)) return false;
    if (!(d.count > 0 && d.count <= MOTE_COUNT_CAP)) return false;
    if (!(d.spread > 0 && d.spread <= 2)) return false;
    if (!(d.life > 0 && d.life <= 4)) return false;
    if (Math.abs(d.driftY) > 3) return false;
  }
  return DEEPSTONE_MOTES.dripstone.driftY < 0 && DEEPSTONE_MOTES.fungal.driftY > 0 && DEEPSTONE_MOTES.core.driftY > DEEPSTONE_MOTES.fungal.driftY;
}

const SALT_X = 0x5f10a1;
const SALT_Z = 0x5f10a2;
const SALT_Y = 0x5f10a3;

/**
 * 逐帧发射决策（Into 版本，写复用对象、零分配）。
 *
 * 切带 / 离开地下时累加器清零，跨带不串味；`dt<=0` 严格不推进。
 * 位置由 `(seed, tick, layer)` 的确定性哈希抖动，不引入新随机源。
 * 返回 out 本身；带外时 `emit=false` 且 `bursts=0`。
 */
export function moteEmissionInto(
  buf: DeepstoneMoteBuffer,
  out: MoteEmission,
  sense: DeepstoneSense,
  seed: number,
  x: number,
  y: number,
  z: number,
  dt: number,
): MoteEmission {
  out.emit = false;
  out.bursts = 0;
  out.layer = sense.layer;
  out.color = sense.tint;
  const layer = sense.layer;
  if (layer === null || !sense.visible) {
    buf.acc = 0;
    buf.layer = null;
    return out;
  }
  // 切带重置：避免上一带的累加器相位延续到新带
  if (buf.layer !== layer) {
    buf.layer = layer;
    buf.acc = 0;
  }
  if (!(dt > 0)) return out;
  const def = DEEPSTONE_MOTES[layer];
  out.def = def;
  buf.acc += def.rate * dt;
  let bursts = Math.floor(buf.acc);
  if (bursts <= 0) return out;
  buf.acc -= bursts;
  // 单帧上限：低帧率 / 后台恢复时不要一次灌满粒子池
  if (bursts > 4) {
    bursts = 4;
    buf.acc = 0;
  }
  buf.tick++;
  // 确定性抖动：tick 递增保证同帧多次发射位置不同，且可完整复现
  const t = buf.tick;
  const li = LAYER_INDEX[layer];
  out.x = x + (villageHash(seed, t, li, SALT_X) - 0.5) * 2 * MOTE_JITTER;
  out.y = y + (villageHash(seed, t, li, SALT_Y) - 0.5) * 2 * MOTE_JITTER;
  out.z = z + (villageHash(seed, t, li, SALT_Z) - 0.5) * 2 * MOTE_JITTER;
  out.colorTuple[0] = out.color[0];
  out.colorTuple[1] = out.color[1];
  out.colorTuple[2] = out.color[2];
  out.emit = true;
  out.bursts = bursts;
  return out;
}
