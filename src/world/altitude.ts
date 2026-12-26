/**
 * 高原环境纯逻辑（1.7.0「大陆」）。
 *
 * 256 格是工程硬顶，不是免费的生存空间：海拔越高，寒冷与体力消耗越明显。
 * 这里只做可复现的数值计算，不直接访问 World / three，便于测试和组装根复用。
 */
import { clamp, WORLD_HEIGHT } from '../core/types';

export const ALTITUDE = {
  /** 低于此高度与旧版生存消耗完全一致 */
  fatigueStart: 70,
  /** 达到此高度后疲劳倍率封顶 */
  fatigueMaxAt: 180,
  /** 封顶时移动 / 挖掘 exhaustion 的额外倍率 */
  fatigueMaxBonus: 0.85,
  /** 高寒起点：在常规天气寒冷之外追加温暖流失 */
  coldStart: 96,
  coldMaxAt: 188,
  /** 封顶时每秒额外温暖惩罚，大致相当于一场小雪 */
  coldMaxPenalty: 7,
  /** 云端以上不再提供“继续无限升高”的玩法收益 */
  thinAirStart: 140,
} as const;

/** 0 表示普通高度，1 表示达到疲劳封顶高度；负值按 0 处理。 */
export function altitudeFatigue(y: number): number {
  if (!Number.isFinite(y) || y <= ALTITUDE.fatigueStart) return 0;
  return clamp((y - ALTITUDE.fatigueStart) / (ALTITUDE.fatigueMaxAt - ALTITUDE.fatigueStart), 0, 1);
}

/** 移动 / 挖掘消耗倍率；疾跑的额外消耗也走同一倍率。 */
export function altitudeExhaustionScale(y: number): number {
  return 1 + altitudeFatigue(y) * ALTITUDE.fatigueMaxBonus;
}

/** 额外寒冷惩罚；遮蔽只衰减天气部分，高原风仍保留 35%。 */
export function altitudeColdPenalty(y: number, sheltered = false): number {
  if (!Number.isFinite(y) || y <= ALTITUDE.coldStart) return 0;
  const t = clamp((y - ALTITUDE.coldStart) / (ALTITUDE.coldMaxAt - ALTITUDE.coldStart), 0, 1);
  return t * ALTITUDE.coldMaxPenalty * (sheltered ? 0.35 : 1);
}

/** 高海拔是否限制疾跑：饥饿 / 饱和过低时不能持续冲刺，避免无限登高。 */
export function altitudeSprintAllowed(y: number, hunger: number, saturation: number): boolean {
  if (y < ALTITUDE.thinAirStart) return hunger > 6;
  return hunger > 10 && saturation > 0;
}

/** 玩家脚部允许的最高位置：可站在 y=WORLD_HEIGHT-1 的方块顶面，再高则交出世界。 */
export function clampPlayerY(y: number): number {
  return Math.min(WORLD_HEIGHT, y);
}
