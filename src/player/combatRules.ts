import { COMBAT } from '../core/tuning';
import { equipmentDef } from './equipment';

/**
 * 战斗核心规则（1.7.0-alpha.1「带上兵甲」PR-1，纯逻辑层）。
 *
 * 口径对齐 Java 版但简化数值：蓄力伤害系数、暴击条件、击退强度、横扫系数。
 * 玩家侧只调用这里，UI / 实体表现不参与计算。
 */

/** 蓄力完成度 p（0~1）→ 伤害系数：floor + (1-floor) * p^curve（Java 版二次曲线） */
export function chargeScale(charge: number): number {
  const p = Math.max(0, Math.min(1, charge));
  return COMBAT.chargeFloor + (1 - COMBAT.chargeFloor) * p ** COMBAT.chargeCurve;
}

/** 手持武器的完整攻击冷却（秒）；徒手 / 未知物品用基准值 */
export function attackTimeOf(toolId: string | null | undefined): number {
  if (!toolId) return COMBAT.baseAttackTime;
  return equipmentDef(toolId)?.attackTime ?? COMBAT.baseAttackTime;
}

/** 手持武器的近战击退倍率；徒手 / 非武器为 1 */
export function knockbackOf(toolId: string | null | undefined): number {
  if (!toolId) return 1;
  return equipmentDef(toolId)?.knockback ?? 1;
}

export interface CriticalContext {
  onGround: boolean;
  /** 竖直速度（y 分量），下落时为负 */
  velY: number;
  inWater: boolean;
  sneaking: boolean;
  flying: boolean;
}

/**
 * 暴击（会心一击）条件：空中下落、未入水、未潜行、未飞行。
 * Java 版还要求未骑乘 / 未失明，本项目暂无对应状态，留待后续机制补足。
 */
export function isCritical(c: CriticalContext): boolean {
  return !c.onGround && c.velY < 0 && !c.inWater && !c.sneaking && !c.flying;
}

/** 横扫伤害系数：0 级不触发；1 / 2 / 3 级对齐 Java 版 50% / 65% / 75% */
export function sweepMultiplier(level: number): number {
  if (level <= 0) return 0;
  if (level === 1) return 0.5;
  if (level === 2) return 0.65;
  return 0.75;
}
