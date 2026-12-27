/**
 * 深岩之脉：地下带插值的**唯一**纯逻辑实现（P7 声景 / P9 音乐共用）。
 *
 * 审查驱动的去重：P7 的入口淡入与跨带过渡原本写在 `deepstoneSoundscape.ts` 里；
 * P9 音乐层需要完全相同的曲线，若各写一份，两处常量 / 公式漂移会让
 * 同一深度的声音与音乐不同步。本模块把 `(w, t, idx)` 收敛成一次 Into 调用，
 * 声景与音乐都只负责把插值结果套到自己的参数上。
 *
 * 契约：
 * - 只依赖 `DeepstoneSense`（带判定已与生成期逐位同源）与 `CAVE_LAYERS` 常表；
 *   不读世界 / 存档、不引入随机源、不分配（Into 写复用对象）；
 * - `w` 入口淡入（地表→地下），`t` 向下一带过渡（带下界前若干格）；
 * - 常量与函数名保持与 P7 一致，`deepstoneSoundscape.ts` 重导出以兼容既有测试 / 实验。
 */

import { clamp } from '../core/types';
import { type CaveLayerId, CAVE_LAYERS } from './caveLayers';
import { type DeepstoneSense, SENSE_TOP_Y } from './deepstoneSense';

/** 进洞后氛围过渡的世界格数（y=52 向下）；越大越平滑 */
export const AMBIENCE_ENTRY_FADE = 8;
/**
 * 带边界前的跨带渐变格数：直接切带表会让参数单格突跳（P7 实测 muffled 跳 0.206）。
 * 按 `s.edge` 在带下界前若干格向下一带参数线性过渡，边界两侧同源相接、零突跳。
 */
export const AMBIENCE_BAND_BLEND = 4;

/** 带 id → CAVE_LAYERS 下标（由带表生成，不硬编码；与感知 / 粒子同口径） */
export const LAYER_INDEX: Readonly<Record<CaveLayerId, number>> = CAVE_LAYERS.reduce(
  (acc, l, i) => {
    acc[l.id] = i;
    return acc;
  },
  {} as Record<CaveLayerId, number>,
);

/** 入口淡入权重：地下带命中且按深度线性渐入，地表 / 基岩层恒 0 */
export function ambienceCaveWeight(s: DeepstoneSense): number {
  if (!s.visible || !s.layer) return 0;
  return clamp(s.depth / AMBIENCE_ENTRY_FADE, 0, 1);
}

export interface CaveBlendResult {
  /** 入口淡入权重 0~1 */
  w: number;
  /** 命中带向下一带的过渡权重 0~1（最下带恒 0） */
  t: number;
  /** 命中带下标，带外 -1 */
  idx: number;
  layer: CaveLayerId | null;
}

export function makeCaveBlendResult(): CaveBlendResult {
  return { w: 0, t: 0, idx: -1, layer: null };
}

/**
 * 逐帧插值决策（Into 版本，写复用对象、零分配）。
 * 返回 out 本身；带外时 `w=0` / `t=0` / `idx=-1`，调用方应直接透传原参数。
 */
export function caveBlendInto(out: CaveBlendResult, s: DeepstoneSense): CaveBlendResult {
  out.layer = s.layer;
  const w = ambienceCaveWeight(s);
  out.w = w;
  if (w <= 0 || s.layer === null) {
    out.t = 0;
    out.idx = -1;
    return out;
  }
  const idx = LAYER_INDEX[s.layer];
  out.idx = idx;
  if (idx >= CAVE_LAYERS.length - 1) {
    out.t = 0;
    return out;
  }
  const depthEdge = SENSE_TOP_Y - s.edge; // 命中带实际下边界对应的深度
  out.t = clamp((s.depth - (depthEdge - AMBIENCE_BAND_BLEND)) / AMBIENCE_BAND_BLEND, 0, 1);
  return out;
}
