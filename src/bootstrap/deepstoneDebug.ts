/**
 * 深岩之脉 P10：地下带 F3 可观测层（纯逻辑，不依赖 three / DOM / WebAudio）。
 *
 * 兑现 P5 `DeepstoneSense.edge` 注释里预留的「供 F3 / 调试」：把带判定、
 * 共享插值相位 (w,t)、以及声景 / 音乐 / 粒子 / 刷怪四张带表**当前生效值**
 * 收敛成一条稳定可比对的单行诊断文本，让「跨系统同源」在真机上肉眼可验。
 *
 * 契约（与前几批一致）：
 * - 只读 `DeepstoneSense` + 既有带表，不写世界 / 存档、不引入随机源；
 * - 带插值复用 `caveBlendInto`（唯一实现），刷怪复用 `deepstoneMobAtInto`，
 *   不复制任何公式；层索引由带表生成，不硬编码；
 * - 全部状态在**调用方持有**的 `DeepstoneDebugBuffer` 里，Into 写复用对象；
 *   唯一分配是 `deepstoneDebugLine` 返回的字符串，且 F3 是 5Hz 节流而非逐帧；
 * - 关闭态 frame 不调用，HUD 的 `setDebug` 逐字符走原路径（见 hud.ts）。
 */

import { DEEPSTONE_AMBIENCE } from '../audio/deepstoneSoundscape';
import { DEEPSTONE_MUSIC } from '../audio/deepstoneMusic';
import { lerp } from '../core/types';
import { CAVE_LAYERS } from '../world/caveLayers';
import { caveBlendInto, makeCaveBlendResult } from '../world/deepstoneBlend';
import { DEEPSTONE_MOTES } from '../world/deepstoneMotes';
import type { DeepstoneSense } from '../world/deepstoneSense';
import { DEEPSTONE_SPAWNS, deepstoneMobAtInto, makeDeepstoneSpawnBuffer } from '../world/deepstoneSpawns';

export interface DeepstoneDebugSnapshot {
  layer: string | null;
  label: string;
  depth: number;
  edge: number;
  /** 入口淡入 / 跨带过渡权重（共享曲线） */
  w: number;
  t: number;
  adapt: number;
  veil: number;
  /** 当前带 / 过渡后的生效表值（带外为 0 / 中性） */
  windGain: number;
  windFreq: number;
  muffled: number;
  densityMul: number;
  tempoMul: number;
  pitchShift: number;
  padAdd: number;
  moteRate: number;
  moteCount: number;
  moteDrift: number;
  spawnPool: number;
  /** 当前规范坐标确定性选出的既有实体类型（带外 null） */
  spawnType: string | null;
}

export interface DeepstoneDebugBuffer {
  blend: ReturnType<typeof makeCaveBlendResult>;
  spawn: ReturnType<typeof makeDeepstoneSpawnBuffer>;
}

export function makeDeepstoneDebugBuffer(): DeepstoneDebugBuffer {
  return { blend: makeCaveBlendResult(), spawn: makeDeepstoneSpawnBuffer() };
}

export function makeDeepstoneDebugSnapshot(): DeepstoneDebugSnapshot {
  return {
    layer: null,
    label: '',
    depth: 0,
    edge: 0,
    w: 0,
    t: 0,
    adapt: 0,
    veil: 0,
    windGain: 0,
    windFreq: 0,
    muffled: 0,
    densityMul: 0,
    tempoMul: 0,
    pitchShift: 0,
    padAdd: 0,
    moteRate: 0,
    moteCount: 0,
    moteDrift: 0,
    spawnPool: 0,
    spawnType: null,
  };
}

/** 按共享跨带相位取「当前带 → 下一带」的插值表值，三个标量直接 lerp、零分配 */
function blended<T>(table: Readonly<Record<string, T>>, layer: string, idx: number, t: number, pick: (v: T) => number): number {
  const cur = pick(table[layer]);
  if (t <= 0 || idx >= CAVE_LAYERS.length - 1) return cur;
  return lerp(cur, pick(table[CAVE_LAYERS[idx + 1].id]), t);
}

/** 数据契约：四张带表 / 共享插值 / 刷怪表齐全且契约自检通过 */
export function deepstoneDebugContractOk(): boolean {
  if (Object.keys(DEEPSTONE_AMBIENCE).length !== CAVE_LAYERS.length) return false;
  if (Object.keys(DEEPSTONE_MUSIC).length !== CAVE_LAYERS.length) return false;
  if (Object.keys(DEEPSTONE_MOTES).length !== CAVE_LAYERS.length) return false;
  if (Object.keys(DEEPSTONE_SPAWNS).length !== CAVE_LAYERS.length) return false;
  return true;
}

/**
 * 逐次诊断快照（Into 写复用对象、除字符串外零分配）。返回 out 本身。
 * `x/z` 由调用方做规范坐标（与刷怪接线同口径）。
 */
export function deepstoneDebugInto(
  buf: DeepstoneDebugBuffer,
  out: DeepstoneDebugSnapshot,
  sense: DeepstoneSense,
  seed: number,
  x: number,
  y: number,
  z: number,
): DeepstoneDebugSnapshot {
  const b = caveBlendInto(buf.blend, sense);
  out.layer = sense.layer;
  out.label = sense.label;
  out.depth = sense.depth;
  out.edge = sense.edge;
  out.w = b.w;
  out.t = b.t;
  out.adapt = sense.adapt;
  out.veil = sense.veil;
  if (!sense.layer) {
    out.windGain = 0;
    out.windFreq = 0;
    out.muffled = 0;
    out.densityMul = 0;
    out.tempoMul = 0;
    out.pitchShift = 0;
    out.padAdd = 0;
    out.moteRate = 0;
    out.moteCount = 0;
    out.moteDrift = 0;
    out.spawnPool = 0;
    out.spawnType = null;
    return out;
  }
  const layer = sense.layer;
  const t = b.t;
  const idx = b.idx;
  const amb = blended(DEEPSTONE_AMBIENCE, layer, idx, t, (d) => d.windGain);
  out.windGain = amb;
  out.windFreq = blended(DEEPSTONE_AMBIENCE, layer, idx, t, (d) => d.windFreq);
  out.muffled = blended(DEEPSTONE_AMBIENCE, layer, idx, t, (d) => d.muffled);
  out.densityMul = blended(DEEPSTONE_MUSIC, layer, idx, t, (d) => d.densityMul);
  out.tempoMul = blended(DEEPSTONE_MUSIC, layer, idx, t, (d) => d.tempoMul);
  out.pitchShift = blended(DEEPSTONE_MUSIC, layer, idx, t, (d) => d.pitchShift);
  out.padAdd = blended(DEEPSTONE_MUSIC, layer, idx, t, (d) => d.padAdd);
  out.moteRate = blended(DEEPSTONE_MOTES, layer, idx, t, (d) => d.rate);
  out.moteCount = blended(DEEPSTONE_MOTES, layer, idx, t, (d) => d.count);
  out.moteDrift = blended(DEEPSTONE_MOTES, layer, idx, t, (d) => d.driftY);
  out.spawnPool = DEEPSTONE_SPAWNS[layer].length;
  out.spawnType = deepstoneMobAtInto(buf.spawn, seed, x, Math.floor(y), z);
  return out;
}

/** 便捷入口（每次新建缓冲；F3 热路径请用 Into 版本） */
export function deepstoneDebug(sense: DeepstoneSense, seed: number, x: number, y: number, z: number): DeepstoneDebugSnapshot {
  return deepstoneDebugInto(makeDeepstoneDebugBuffer(), makeDeepstoneDebugSnapshot(), sense, seed, x, y, z);
}

const f2 = (v: number) => v.toFixed(2);

/**
 * 稳定单行文本（量化到两位小数 / 整数，便于真机比对与回归快照）。
 * 关闭态由调用方传 null，不调用本函数。
 */
export function deepstoneDebugLine(s: DeepstoneDebugSnapshot): string {
  if (!s.layer) return '深岩: 地表（无地下带）';
  return (
    `深岩: ${s.label} · 深度 ${s.depth} / 边界 ${s.edge} · 暗适应 ${f2(s.adapt)} / 暗角 ${f2(s.veil)}` +
    ` · 曲线 w=${f2(s.w)} t=${f2(s.t)}` +
    ` | 声景 ${f2(s.windGain)}/${f2(s.windFreq)}/${f2(s.muffled)}` +
    ` 音乐 ${f2(s.densityMul)}/${f2(s.tempoMul)}/${f2(s.pitchShift)}/${f2(s.padAdd)}` +
    ` 粒子 ${f2(s.moteRate)}×${f2(s.moteCount)}/${f2(s.moteDrift)}` +
    ` 刷怪 ${s.spawnPool}选·${s.spawnType ?? '-'}`
  );
}
