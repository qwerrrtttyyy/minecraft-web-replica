/**
 * 深岩之脉 P9：地下带音乐层（纯逻辑，不依赖 three / DOM / WebAudio）。
 *
 * 听觉层的另一半：P7 已把 Y 轴接进环境声景，本模块把同一条曲线接进
 * 「留白流」BGM。越深，音符越稀、越慢、越低、铺底越厚。
 *
 * 只调制 `musicMoodAt` 已返回的 `MusicMood` 数据：
 * - 不新增 `MusicMoodName` / 音阶表 / WebAudio 节点 / 采样 / 依赖，
 *   `MusicPlayer` 与 `SoundEngine.updateMusic` 逐字符不变；
 * - `name` / `scale` 原样保留（音阶仍是既有五声 / 调式，只整体移调）；
 * - 插值曲线与 P7 声景**共用** `deepstoneBlend` 的 `(w, t, idx)`，
 *   同一深度的声音与音乐同步淡入 / 跨带，不各自漂移；
 * - Into 写复用对象，逐帧零分配；关闭态直接传原 mood，零影响。
 *
 * 契约：不引入随机源 / 存档字段 / 方块 id / tile；`root` / `low` / `high` 必须保持整数
 * （`pitchesFor` 以整数 MIDI 循环），且 `low <= high` 始终成立。
 */

import { clamp, lerp } from '../core/types';
import type { CaveLayerId } from '../world/caveLayers';
import { CAVE_LAYERS } from '../world/caveLayers';
import { caveBlendInto, makeCaveBlendResult } from '../world/deepstoneBlend';
import type { DeepstoneSense } from '../world/deepstoneSense';
import type { MusicMood } from './music';

export interface DeepstoneMusicDef {
  /** 音符密度倍率（越深越稀） */
  readonly densityMul: number;
  /** 速度倍率（越深越慢） */
  readonly tempoMul: number;
  /** 铺底 Pad 混合增量（越深越厚） */
  readonly padAdd: number;
  /** 整体移调（半音，负数 = 更低沉） */
  readonly pitchShift: number;
}

/** 三带调制表（纯数据、可进快照） */
export const DEEPSTONE_MUSIC: Readonly<Record<CaveLayerId, DeepstoneMusicDef>> = {
  dripstone: { densityMul: 0.72, tempoMul: 0.92, padAdd: 0.15, pitchShift: -3 },
  fungal: { densityMul: 0.55, tempoMul: 0.85, padAdd: 0.28, pitchShift: -5 },
  core: { densityMul: 0.4, tempoMul: 0.78, padAdd: 0.4, pitchShift: -7 },
};

/** 数据契约：三带齐全、倍率 / 增量合法、随深度单调更沉更静、移调为整数 */
export function deepstoneMusicContractOk(): boolean {
  if (Object.keys(DEEPSTONE_MUSIC).length !== CAVE_LAYERS.length) return false;
  let prevDensity = 1;
  let prevTempo = 1;
  let prevPad = -1;
  let prevPitch = 0;
  for (const layer of CAVE_LAYERS) {
    const d = DEEPSTONE_MUSIC[layer.id];
    if (!d) return false;
    if (!(d.densityMul > 0 && d.densityMul <= 1)) return false;
    if (!(d.tempoMul > 0 && d.tempoMul <= 1)) return false;
    if (!(d.padAdd >= 0 && d.padAdd <= 1)) return false;
    if (!Number.isInteger(d.pitchShift) || d.pitchShift > 0 || d.pitchShift < -12) return false;
    if (d.densityMul > prevDensity || d.tempoMul > prevTempo || d.padAdd <= prevPad || d.pitchShift >= prevPitch) return false;
    prevDensity = d.densityMul;
    prevTempo = d.tempoMul;
    prevPad = d.padAdd;
    prevPitch = d.pitchShift;
  }
  return true;
}

/** 模块级复用的插值结果容器（每次调用由 caveBlendInto 覆盖，语义与逐次新建一致） */
const blendResult = makeCaveBlendResult();

/**
 * 写复用对象：零分配。帧循环持有一个 `MusicMood` 缓冲反复覆盖。
 * 返回 out 本身；带外 / 关闭态等价于 base 的逐字段拷贝。
 */
export function deepstoneMusicInto(base: MusicMood, s: DeepstoneSense, out: MusicMood): MusicMood {
  // 先整份拷贝，保证任何字段都不漏（含未来新增字段）；scale 是只读引用，不分配
  out.name = base.name;
  out.scale = base.scale;
  out.root = base.root;
  out.low = base.low;
  out.high = base.high;
  out.density = base.density;
  out.tempo = base.tempo;
  out.padMix = base.padMix;

  // 与 P7 声景共用同一条 (w, t, idx) 曲线
  const blend = caveBlendInto(blendResult, s);
  const w = blend.w;
  if (w <= 0 || s.layer === null) return out;
  const d = DEEPSTONE_MUSIC[s.layer];
  let density = d.densityMul;
  let tempo = d.tempoMul;
  let pad = d.padAdd;
  let pitch = d.pitchShift;
  if (blend.t > 0) {
    const next = DEEPSTONE_MUSIC[CAVE_LAYERS[blend.idx + 1].id];
    density = lerp(d.densityMul, next.densityMul, blend.t);
    tempo = lerp(d.tempoMul, next.tempoMul, blend.t);
    pad = lerp(d.padAdd, next.padAdd, blend.t);
    pitch = lerp(d.pitchShift, next.pitchShift, blend.t);
  }
  out.density = clamp(base.density * lerp(1, density, w), 0, 1);
  // 速度仍在既有 [50,70] 慢速自由感区间内
  out.tempo = clamp(base.tempo * lerp(1, tempo, w), 50, 70);
  out.padMix = clamp(base.padMix + pad * w, 0, 1);
  // 移调取整：pitchesFor 以整数 MIDI 循环，非整数会让音高变成小数
  const shift = Math.round(pitch * w);
  out.root = base.root + shift;
  out.low = base.low + shift;
  out.high = base.high + shift;
  if (out.low > out.high) out.low = out.high;
  return out;
}

/** 便捷入口（每次新建对象；逐帧热路径请用 Into 版本） */
export function deepstoneMusic(base: MusicMood, s: DeepstoneSense): MusicMood {
  return deepstoneMusicInto(base, s, { ...base });
}
