/**
 * 刷怪门槛纯规则（1.6.8-alpha.2「原版体验还原工程」PR-2）。
 *
 * 只回答两个问题，不碰世界 / three.js / DOM：
 * 1. 某个位置够不够暗，能不能刷敌意生物；
 * 2. 这个位置是否落在出生点安全区之外。
 *
 * 与实体系统的耦合点只有一个：调用方按坐标询问，自行决定放不放行。
 */

import { clamp } from '../core/types';

/**
 * 敌意生物可生成的有效光照上限。
 * 口径简化：原版 1.18+ 要求光照 0，这里放宽到 7，避免把「有月亮的夜里」也变成不刷怪。
 */
export const HOSTILE_MAX_LIGHT = 7;

/** 出生点安全区半径（格）：距重生点该范围内不刷敌意生物，避免出生即被围 */
export const SAFE_SPAWN_RADIUS = 24;

/**
 * 有效光照：天空光按当前日照线性折算（夜晚趋近 0），与方块光（火把等）取大。
 * 注意与 `Botany.lightAt` 的曲线不同（后者是 0.3+0.7*daylight）：两者都让夜晚趋暗，
 * 但数值口径各自独立，勿互相套用。
 */
export function effectiveLight(skyLight: number, blockLight: number, daylight: number): number {
  return Math.max(clamp(blockLight, 0, 15), clamp(skyLight, 0, 15) * clamp(daylight, 0, 1));
}

/** 该位置是否允许刷敌意生物（足够暗） */
export function canHostileSpawnAt(
  skyLight: number,
  blockLight: number,
  daylight: number,
  maxLight: number = HOSTILE_MAX_LIGHT,
): boolean {
  return effectiveLight(skyLight, blockLight, daylight) <= maxLight;
}

/** 是否落在出生点安全区之外（距离平方比较，不开根号） */
export function isOutsideSafeZone(
  x: number,
  z: number,
  centerX: number,
  centerZ: number,
  radius: number = SAFE_SPAWN_RADIUS,
): boolean {
  const dx = x - centerX;
  const dz = z - centerZ;
  return dx * dx + dz * dz >= radius * radius;
}
