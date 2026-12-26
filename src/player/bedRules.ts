import type { Vec3Like } from '../core/types';

/**
 * 床与就寝规则（纯逻辑层，1.6.8-alpha.2「原版体验还原工程」）。
 *
 * 只负责「什么时候算夜晚 / 就寝跳到哪一刻 / 重生点落在哪」，
 * 不碰 DOM、three.js 与世界写入，便于单测与联机侧复用同口径。
 * 时间口径与 `Sky` 一致：0=午夜 0.25=日出 0.5=正午 0.75=日落。
 */

/** 床方块名（与 `blocks.ts` 的注册名一致） */
export const BED_BLOCK = 'bed';

/** 夜晚起点（日落之后）：0.775 ≈ 18:36 */
export const NIGHT_START = 0.775;
/** 夜晚终点（日出之前）：0.225 ≈ 05:24 */
export const NIGHT_END = 0.225;
/** 日出时刻：就寝后醒来落在这一刻 */
export const DAWN = 0.25;

/** 归一化到 [0,1)，避免外部传入越界或负值 */
export function normalizeDayTime(dayTime: number): number {
  return ((dayTime % 1) + 1) % 1;
}

/** 是否处于可就寝的夜晚 */
export function isNight(dayTime: number): boolean {
  const t = normalizeDayTime(dayTime);
  return t >= NIGHT_START || t < NIGHT_END;
}

export interface DawnTime {
  /** 醒来时的 dayTime（恒为 DAWN） */
  dayTime: number;
  /** 相对当前累计天数的增量（0 = 当天清晨，1 = 次日清晨） */
  dayDelta: number;
}

/**
 * 由当前时刻推导「下一个日出」。
 * 午夜后到日出前 → 当天清晨；日落到午夜前 → 次日清晨。
 */
export function nextDawn(dayTime: number): DawnTime {
  const t = normalizeDayTime(dayTime);
  return t < NIGHT_END ? { dayTime: DAWN, dayDelta: 0 } : { dayTime: DAWN, dayDelta: 1 };
}

/** 床格中心的重生点（玩家站在床面高度起跳，落点与床格对齐） */
export function bedSpawn(x: number, y: number, z: number): Vec3Like {
  return { x: x + 0.5, y, z: z + 0.5 };
}
