/**
 * 深岩之脉 P7：地下带环境声景（纯逻辑，不依赖 three / DOM / WebAudio）。
 *
 * 把 Y 轴分层接进既有「感官沉浸层」：地下越深，风声越闷越暗、鸟鸣 / 虫鸣 /
 * 雨声 / 海浪退场，室内闷音按带加码。不新增任何 WebAudio 节点 / 采样 / 依赖，
 * 只调制 `soundscapeAt` 已经算出的 `SoundscapeParams` —— `SoundEngine.updateAmbience`
 * 与 `applyAmbience` 逐字符不变，关闭态直接传原 params，零影响。
 *
 * 契约（与前几批一致）：
 * - 输入是 P5 感知层 `DeepstoneSense`（带判定已与生成期逐位同源），本模块不再
 *   重算列边界、不引入新随机源、不读世界 / 存档；
 * - `Into` 版本写复用对象，逐帧零分配；`underwater` 由既有大气检测独占，
 *   本模块用 `max` 而不是覆盖 `muffled`，保证水下 / 室内闷音语义不被削弱；
 * - 入口 4 格线性淡入（`w`），避免跨 y=52 时声景参数突跳；
 * - 带参数真源只有 `DEEPSTONE_AMBIENCE` 一张纯数据表，新增带时漏配会被契约自检抓到。
 */

import { clamp, lerp } from '../core/types';
import type { CaveLayerId } from '../world/caveLayers';
import { CAVE_LAYERS } from '../world/caveLayers';
import {
  caveBlendInto,
  makeCaveBlendResult,
} from '../world/deepstoneBlend';
// 常量与权重函数重导出，保持 P7 既有测试 / 实验 / 文档的导入路径不变
export { AMBIENCE_BAND_BLEND, AMBIENCE_ENTRY_FADE, ambienceCaveWeight } from '../world/deepstoneBlend';
import type { DeepstoneSense } from '../world/deepstoneSense';
import type { SoundscapeParams } from './soundscape';

/** 单带声景调制：风增益倍率 / 风频倍率 / 室内闷音目标 */
export interface DeepstoneAmbienceDef {
  windGain: number;
  windFreq: number;
  muffled: number;
}

/**
 * 三带调制表（纯数据、可进快照）：越深越封闭。
 * 滴水带仍有渗水洞穴的微弱气流，菌光带近乎静寂，熔核带只剩低频闷响。
 */
export const DEEPSTONE_AMBIENCE: Readonly<Record<CaveLayerId, DeepstoneAmbienceDef>> = {
  dripstone: { windGain: 0.35, windFreq: 0.55, muffled: 0.55 },
  fungal: { windGain: 0.25, windFreq: 0.42, muffled: 0.72 },
  core: { windGain: 0.18, windFreq: 0.3, muffled: 0.88 },
};

/** 数据契约：三带齐全、倍率在 (0,1]、闷音在 [0,1]，且随深度单调更封闭 */
export function deepstoneAmbienceContractOk(): boolean {
  if (Object.keys(DEEPSTONE_AMBIENCE).length !== CAVE_LAYERS.length) return false;
  let prevGain = 1;
  let prevFreq = 1;
  let prevMuffled = -1;
  for (const layer of CAVE_LAYERS) {
    const d = DEEPSTONE_AMBIENCE[layer.id];
    if (!d) return false;
    if (!(d.windGain > 0 && d.windGain <= 1)) return false;
    if (!(d.windFreq > 0 && d.windFreq <= 1)) return false;
    if (!(d.muffled >= 0 && d.muffled <= 1)) return false;
    if (d.windGain > prevGain || d.windFreq > prevFreq || d.muffled <= prevMuffled) return false;
    prevGain = d.windGain;
    prevFreq = d.windFreq;
    prevMuffled = d.muffled;
  }
  return true;
}

/** 模块级复用的插值结果容器（每次调用由 caveBlendInto 覆盖，语义与逐次新建一致） */
const blendResult = makeCaveBlendResult();

/**
 * 写复用对象：零分配。帧循环持有一个 `SoundscapeParams` 缓冲反复覆盖。
 * 返回 out 本身；带外 / 关闭态等价于 base 的逐字段拷贝。
 */
export function deepstoneAmbienceInto(
  base: SoundscapeParams,
  s: DeepstoneSense,
  out: SoundscapeParams,
): SoundscapeParams {
  // 先整份拷贝，保证任何字段都不漏（含未来新增字段）
  out.windGain = base.windGain;
  out.windFreq = base.windFreq;
  out.windQ = base.windQ;
  out.oceanGain = base.oceanGain;
  out.oceanFreq = base.oceanFreq;
  out.birdRate = base.birdRate;
  out.insectGain = base.insectGain;
  out.rainGain = base.rainGain;
  out.muffled = base.muffled;
  out.underwater = base.underwater;

  // 审查去重：入口淡入与跨带过渡统一走 deepstoneBlend，与 P9 音乐层共用同一曲线
  const blend = caveBlendInto(blendResult, s);
  const w = blend.w;
  if (w <= 0 || !s.layer) return out;
  const d = DEEPSTONE_AMBIENCE[s.layer];
  // 三个标量直接 lerp，不构造临时对象，维持逐帧零分配
  let gainMul = d.windGain;
  let freqMul = d.windFreq;
  let muffTarget = d.muffled;
  if (blend.t > 0) {
    const next = DEEPSTONE_AMBIENCE[CAVE_LAYERS[blend.idx + 1].id];
    gainMul = lerp(d.windGain, next.windGain, blend.t);
    freqMul = lerp(d.windFreq, next.windFreq, blend.t);
    muffTarget = lerp(d.muffled, next.muffled, blend.t);
  }
  const keep = 1 - w;
  out.windGain = clamp(base.windGain * lerp(1, gainMul, w), 0, 1);
  out.windFreq = clamp(base.windFreq * lerp(1, freqMul, w), 120, 3600);
  // 地表声源退场：鸟鸣 / 虫鸣 / 雨声 / 海浪
  out.birdRate = clamp(base.birdRate * keep, 0, 0.5);
  out.insectGain = clamp(base.insectGain * keep, 0, 0.5);
  out.rainGain = clamp(base.rainGain * keep, 0, 1);
  out.oceanGain = clamp(base.oceanGain * keep, 0, 1);
  // 用 max 叠加而非覆盖：既有「室内 / 水下」闷音语义优先
  out.muffled = clamp(Math.max(base.muffled, muffTarget * w), 0, 1);
  // windQ / oceanFreq / underwater 保持不变：不引入新的滤波维度
  return out;
}

/** 便捷入口（每次新建对象；逐帧热路径请用 Into 版本） */
export function deepstoneAmbience(base: SoundscapeParams, s: DeepstoneSense): SoundscapeParams {
  return deepstoneAmbienceInto(base, s, { ...base });
}
