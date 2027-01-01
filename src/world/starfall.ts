/**
 * 天象调度（1.6.12 行星式内容更新）：流星雨与极光的确定性纯逻辑。
 *
 * 与潮汐 / 洋流同口径：输入只依赖世界种子与天数（以及极光的纬度 / 夜色），
 * 不读系统时间、不含 Math.random——任意进程重放同一输入序列得到同一结果。
 * 独立实现整数哈希，不 import 生成器（世界生成与天象互不依赖）。
 */

/** 流星雨周期：每 9 个游戏日一个循环，第 6~8 日为窗口 */
export const STARFALL_PERIOD_DAYS = 9;

/** 稳定整数哈希 → [0,1)（与生成器 hashInt 同构，独立实现避免相互依赖） */
function hashStarfall(seed: number, day: number): number {
  let h = (Math.imul(seed ^ (day + 1), 374761393) + Math.imul(day + 2, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export interface StarfallPhase {
  /** 本日是否处于流星雨窗口 */
  active: boolean;
  /** 0~1 强度：窗口内沿包络起落（0.55 / 1 / 0.75），并带每次流星雨自己的性格系数 */
  intensity: number;
  /** 周期内相位（0..STARFALL_PERIOD_DAYS-1） */
  phase: number;
}

/**
 * 流星雨调度：每 9 日周期的第 6 / 7 / 8 日为窗口（第 7 日峰值）。
 * 性格系数由「本场流星雨峰值日」的 seed + day 哈希抽取（0.55~1），
 * 同一场流星雨三个窗口日共用同一系数，强度只随包络起落。
 */
export function meteorShowerAt(seed: number, day: number): StarfallPhase {
  const phase = ((day % STARFALL_PERIOD_DAYS) + STARFALL_PERIOD_DAYS) % STARFALL_PERIOD_DAYS;
  const envelope = phase === 6 ? 0.55 : phase === 7 ? 1 : phase === 8 ? 0.75 : 0;
  if (envelope === 0) return { active: false, intensity: 0, phase };
  const roll = hashStarfall(seed, day - phase + 7);
  return { active: true, intensity: envelope * (0.55 + roll * 0.45), phase };
}

/**
 * 极光强度：行星世界按纬度计算（两极高纬夜里可见），无限世界（latitude=null）恒为 0。
 * lat01 ∈ [0,1]：0 赤道 → 1 极地；纬度 0.62 起现、0.9 满强度，再乘夜色系数（夜越深越亮）。
 */
export function auroraIntensityAt(lat01: number | null, night: number): number {
  if (lat01 === null) return 0;
  const clampedLat = Math.min(Math.max(lat01, 0), 1);
  const latGate = Math.min(Math.max((clampedLat - 0.62) / 0.28, 0), 1);
  const nightGate = Math.min(Math.max(night, 0), 1);
  return latGate * nightGate;
}
