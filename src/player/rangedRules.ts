/**
 * 远程武器规则（纯逻辑，可单测）。
 *
 * 弓从「一键满伤」升级为 Java 式拉弦：按住开始拉弦，松开按蓄力发射。
 * 蓄力系数走幂曲线（前段收益低、后段陡），再分别映射到初速与伤害——
 * 低蓄力箭又慢又弱，满蓄力才达到原有满伤口径（RANGED.arrowDamage）。
 */

import { RANGED } from '../core/tuning';
import { powerMultiplier } from './enchanting';

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** 拉弦秒数 → 蓄力系数 0~1（曲线次幂 1.5：0.25s 约 12%，半秒约 35%，1s 满蓄） */
export function drawScale(seconds: number): number {
  const t = Math.max(0, Math.min(RANGED.bowDrawTime, seconds));
  return clamp01(t / RANGED.bowDrawTime) ** 1.5;
}

/** 蓄力系数 → 箭矢初速：最低档保留 35% 初速，避免软趴趴的无效箭 */
export function arrowSpeedAt(scale: number): number {
  const s = clamp01(scale);
  return RANGED.arrowSpeed * (RANGED.bowMinSpeedScale + (1 - RANGED.bowMinSpeedScale) * s);
}

/**
 * 蓄力系数 → 箭矢伤害：保底 20%（对齐近战蓄力下限），满蓄等于原满伤。
 * P5-8：「力量」乘算叠加在蓄力映射之上（wiki「Power」每级 +25%×(L+1)），
 * 无附魔 / 非法等级按 1 倍，保持既有调用方与原值不变。
 */
export function arrowDamageAt(scale: number, powerLevel = 0): number {
  const s = clamp01(scale);
  return (
    RANGED.arrowDamage * (RANGED.bowMinDamageScale + (1 - RANGED.bowMinDamageScale) * s) * powerMultiplier(powerLevel)
  );
}
