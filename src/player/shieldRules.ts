import { COMBAT } from '../core/tuning';
import { type EnchantState, settleDurabilityLoss } from './enchanting';
import { equipmentDef } from './equipment';

/**
 * 盾牌相关判定（P5-5，纯逻辑层）。
 *
 * - 盾牌是 EQUIPMENT 中的无槽位装备（kind 'shield'），item id / atlas tile 均为 `shield`；
 * - 斧类攻击用于触发 BlockGuard 的破防计时；
 * - 格挡固定消耗取自 COMBAT.blockCost（wiki 口径 1 点 / 次）；
 * - P5-12a 起该次消耗走统一「耐久」豁免入口，与工具 / 护甲同口径。
 */

export const SHIELD_ID = 'shield';

/** 去掉联机协议可能携带的 'i:' / 'item:' 前缀，统一到 EQUIPMENT 的 id 口径 */
function bareItemId(id: string | null | undefined): string {
  if (!id) return '';
  if (id.startsWith('i:')) return id.slice(2);
  if (id.startsWith('item:')) return id.slice(5);
  return id;
}

/** 物品 id 是否为盾牌（未来若有多款盾牌可扩展为前缀 / 表匹配） */
export function isShieldId(id: string | null | undefined): boolean {
  return bareItemId(id) === SHIELD_ID;
}

/** 手持工具是否为斧（含木 / 石 / 铁 / 金 / 钻石 / 铜 / 青铜各档） */
export function isAxeId(id: string | null | undefined): boolean {
  return equipmentDef(bareItemId(id))?.kind === 'axe';
}

/** 一次成功格挡消耗的耐久（wiki 口径：固定 1 点） */
export const SHIELD_BLOCK_COST = COMBAT.blockCost;

/** 盾牌格挡结算依赖的耐久容器（EquipmentState 结构子集） */
export interface ShieldDurabilityTarget {
  initDurability(key: string, id: string): number;
  damageHeld(key: string, amount?: number): boolean;
}

/**
 * 一次成功格挡的耐久结算（P5-12a）：走统一「耐久」豁免入口，与工具 / 护甲同口径
 * （L/(L+1)，rolls 连续持久化）；无附魔时逐字节等价于 `damageHeld(i:shield, 1)`。
 *
 * @returns true 表示本次格挡后盾牌损坏（调用方按既有破损路径清背包栈）
 */
export function settleShieldBlockDamage(eq: ShieldDurabilityTarget, ench: EnchantState | null, seed: number): boolean {
  return settleDurabilityLoss(eq, ench, seed, SHIELD_ID, SHIELD_BLOCK_COST);
}
