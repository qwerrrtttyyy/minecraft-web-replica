/**
 * 溶洞水文调度（1.6.13 溶洞更新）：溶洞滴水季与地下河水位节律的确定性纯逻辑。
 *
 * 与潮汐 / 洋流 / 流星雨同口径：输入只依赖世界种子与天数，
 * 不读系统时间、不含 Math.random——任意进程重放同一输入序列得到同一结果。
 * 独立实现整数哈希，不 import 生成器（世界生成与水文调度互不依赖）。
 */

/** 溶洞水文周期：每 7 个游戏日一个循环，第 3~5 日为滴水 / 涨水窗口 */
export const KARST_FLOW_PERIOD_DAYS = 7;

/** 稳定整数哈希 → [0,1)（与生成器 hashInt 同构，独立实现避免相互依赖） */
function hashKarst(seed: number, day: number): number {
  let h = (Math.imul(seed ^ (day + 3), 2246822519) + Math.imul(day + 5, 3266489917)) | 0;
  h = Math.imul(h ^ (h >>> 15), 668265263);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export interface KarstFlowPhase {
  /** 本日是否处于滴水 / 涨水窗口 */
  active: boolean;
  /** 0~1 滴水强度：窗口内沿包络起落（0.6 / 1 / 0.7），并带每轮自己的性格系数 */
  intensity: number;
  /** 0.35~1 地下河相对水位（窗口外回落到 0，窗口内随强度抬升） */
  riverLevel: number;
  /** 周期内相位（0..KARST_FLOW_PERIOD_DAYS-1） */
  phase: number;
}

/**
 * 溶洞水文调度：每 7 日周期的第 3 / 4 / 5 日为窗口（第 4 日峰值）。
 * 性格系数由「本轮峰值日」的 seed + day 哈希抽取（0.5~1），
 * 同一轮三个窗口日共用同一系数，强度只随包络起落。
 */
export function karstFlowAt(seed: number, day: number): KarstFlowPhase {
  const phase = ((day % KARST_FLOW_PERIOD_DAYS) + KARST_FLOW_PERIOD_DAYS) % KARST_FLOW_PERIOD_DAYS;
  const envelope = phase === 3 ? 0.6 : phase === 4 ? 1 : phase === 5 ? 0.7 : 0;
  if (envelope === 0) return { active: false, intensity: 0, riverLevel: 0, phase };
  const roll = hashKarst(seed, day - phase + 4);
  const intensity = envelope * (0.5 + roll * 0.5);
  const riverLevel = 0.35 + intensity * 0.65;
  return { active: true, intensity, riverLevel, phase };
}
