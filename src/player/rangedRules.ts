/**
 * 远程武器规则（纯逻辑，可单测）。
 *
 * 弓从「一键满伤」升级为 Java 式拉弦：按住开始拉弦，松开按蓄力发射。
 * 蓄力系数走幂曲线（前段收益低、后段陡），再分别映射到初速与伤害——
 * 低蓄力箭又慢又弱，满蓄力才达到原有满伤口径（RANGED.arrowDamage）。
 */

import { RANGED } from '../core/tuning';
import { type EnchantState, powerMultiplier, settleDurabilityLoss } from './enchanting';

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** 弓的装备 id（EQUIPMENT 注册，P5-8） */
export const BOW_ID = 'bow';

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

/** 弓射击结算依赖的耐久容器（EquipmentState 结构子集） */
export interface BowDurabilityTarget {
  initDurability(key: string, id: string): number;
  damageHeld(key: string, amount?: number): boolean;
}

/**
 * 一次发射的弓耐久结算（P5-12a）：wiki 口径每箭固定扣 1 点，耗尽返回 true。
 * 走统一「耐久」豁免入口（与工具 / 护甲同口径）；当前附魔池只允许弓附带「力量」，
 * 故正常游玩中不会触发豁免，但铁砧合并等路径写入的 unbreaking 也会被一致处理。
 *
 * @returns true 表示本次发射后弓损坏（调用方按既有破损路径清背包栈）
 */
export function settleBowShotDamage(eq: BowDurabilityTarget, ench: EnchantState | null, seed: number): boolean {
  return settleDurabilityLoss(eq, ench, seed, BOW_ID, 1);
}
