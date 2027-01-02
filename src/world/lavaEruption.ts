/**
 * 岩浆喷涌调度（1.6.14「岩浆湖洞与熔岩喷涌」）：喷涌窗口与每口喷涌口的
 * 周期偏移，均为「种子 + 游戏日」的确定性纯逻辑。
 *
 * 与流星雨 / 溶洞滴水同口径：不读系统时间、不含 Math.random，任意进程重放同一
 * 输入得到同一结果。独立实现整数哈希，不 import 生成器（生成与调度互不依赖）。
 */

/** 喷涌周期：每 13 个游戏日一个循环，第 10~12 日（0 起 9~11）为窗口，第 11 日峰值 */
export const LAVA_PERIOD_DAYS = 13;

/** 窗口首日（0 起）/ 峰值日 / 末日：0 起 9 / 10 / 11 */
export const LAVA_WINDOW_START = 9;
export const LAVA_WINDOW_PEAK = 10;
export const LAVA_WINDOW_END = 11;

/** 稳定整数哈希 → [0,1)（与生成器 hashInt 同构，独立实现避免相互依赖） */
function hashLava(seed: number, a: number, b: number): number {
  let h = (Math.imul(seed ^ (a + 3), 2246822519) + Math.imul(a ^ b, 3266489917) + Math.imul(b + 5, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 15), 668265263);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** 稳定整数哈希（用于把方块坐标映射成喷涌口偏移 / 强度） */
function hashCoord(seed: number, x: number, y: number, z: number): number {
  let h = Math.imul(seed ^ 0x1a5e, 2246822519);
  h = Math.imul(h ^ Math.imul(x + 1013, 3266489917), 668265263);
  h = Math.imul(h ^ Math.imul(y + 211, 2246822519), 668265263);
  h = Math.imul(h ^ Math.imul(z + 307, 3266489917), 668265263);
  h ^= h >>> 15;
  return h >>> 0;
}

export interface LavaEruptionPhase {
  /** 是否处于全球喷涌窗口（用于 HUD toast / 事件） */
  active: boolean;
  /** 0~1 强度：窗口内沿包络起落（0.7 / 1 / 0.7），并带每轮自己的性格系数 */
  intensity: number;
  /** 周期内相位（0~LAVA_PERIOD_DAYS-1） */
  phase: number;
  /** 当前周期序号 */
  cycle: number;
}

/**
 * 全局喷涌调度：每 13 日周期第 10~12 日为窗口（第 11 日峰值）。
 * 性格系数由「本轮峰值日」的 seed + 周期哈希抽取（0.55~1），
 * 同一轮三个窗口日共用同一系数，强度只随包络起落。
 */
export function lavaEruptionAt(seed: number, day: number): LavaEruptionPhase {
  const period = LAVA_PERIOD_DAYS;
  const cycle = Math.floor(day / period);
  const phase = ((day % period) + period) % period;
  const envelope =
    phase === LAVA_WINDOW_START ? 0.7 : phase === LAVA_WINDOW_PEAK ? 1 : phase === LAVA_WINDOW_END ? 0.7 : 0;
  if (envelope === 0) return { active: false, intensity: 0, phase, cycle };
  const roll = hashLava(seed, cycle * 10003 + 7, 0x1a5e);
  const intensity = envelope * (0.55 + roll * 0.45);
  return { active: true, intensity, phase, cycle };
}

export interface LavaVentPhase extends LavaEruptionPhase {
  /** 本口喷涌的周期偏移（0~12），使不同喷涌口在同一全局窗口内错峰 */
  offset: number;
}

/**
 * 单口喷涌：每口有自己的 13 日相位偏移（由坐标 + 种子哈希确定），
 * 只有当「本日 - 偏移」落在窗口内时才喷涌。强度含每口性格系数。
 */
export function lavaVentErupts(seed: number, x: number, y: number, z: number, day: number): LavaVentPhase {
  const period = LAVA_PERIOD_DAYS;
  const cycle = Math.floor(day / period);
  const salt = hashCoord(seed, x, y, z) % 100000;
  const offset = Math.floor(hashLava(seed, salt, 0x5ea) * period);
  const local = (((day - offset) % period) + period) % period;
  const envelope =
    local === LAVA_WINDOW_START ? 0.7 : local === LAVA_WINDOW_PEAK ? 1 : local === LAVA_WINDOW_END ? 0.7 : 0;
  if (envelope === 0) return { active: false, intensity: 0, phase: local, cycle, offset };
  const roll = hashLava(seed, salt, 0x5ea1);
  const intensity = envelope * (0.55 + roll * 0.45);
  return { active: true, intensity, phase: local, cycle, offset };
}
