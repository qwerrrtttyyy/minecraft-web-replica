/**
 * 盾牌与格挡（P5-5，Vitest 纯逻辑）。
 *
 * 覆盖：盾牌注册（EQUIPMENT → ITEMS）与配方、格挡需持盾、斧破防计时、
 * 格挡耐久消耗与破损事件、横扫之刃等级读取接口（P5-6 口径）、物品 id 判定。
 * 运行：npx vitest run test/shield.test.ts
 */
import { describe, expect, it } from 'vitest';
import { COMBAT } from '../src/core/tuning';
import { BlockGuard } from '../src/player/blockRules';
import { resolveSweepLevel, sweepDamage } from '../src/player/combatRules';
import { CRAFTING_RECIPES, matchRecipe } from '../src/player/crafting';
import { ENCHANTMENTS, EnchantState, effectLevel, enchantMapKeyOf } from '../src/player/enchanting';
import { EQUIPMENT, equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { isAxeId, isShieldId, SHIELD_BLOCK_COST, SHIELD_ID } from '../src/player/shieldRules';
import { ITEMS } from '../src/player/survival';

const gridOf = (rows: string[], symbols: Record<string, string>) =>
  rows
    .join('')
    .split('')
    .map((c) => symbols[c] ?? null);

describe('盾牌注册与配方', () => {
  it('EQUIPMENT / ITEMS 同步登记，耐久取 wiki 口径', () => {
    const def = equipmentDef(SHIELD_ID);
    expect(def).toBeTruthy();
    expect(def?.kind).toBe('shield');
    expect(def?.tile).toBe('shield');
    expect(def?.material).toBe('iron');
    expect(def?.durability).toBe(COMBAT.blockDurability);
    expect(COMBAT.blockDurability).toBe(336);

    const item = ITEMS[SHIELD_ID];
    expect(item).toBeTruthy();
    expect(item?.label).toBe('盾牌');
    expect(item?.tile).toBe('shield');
  });

  it('原版造型配方可匹配（木板 + 铁锭）', () => {
    const recipe = CRAFTING_RECIPES.find((r) => r.id === 'shield');
    expect(recipe).toBeTruthy();
    expect(recipe?.result.material).toBe('item:shield');
    expect(recipe?.result.count).toBe(1);
    expect(recipe?.key.P).toBe('#planks');

    const wood = { P: 'birch_planks', I: 'item:iron_ingot' };
    const hit = matchRecipe(gridOf(['PPP', 'PIP', ' P '], wood), 3);
    expect(hit?.recipe.id).toBe('shield');
  });
});

describe('格挡必须持盾', () => {
  it('空手按住不可进入格挡态', () => {
    const guard = new BlockGuard({ raiseTime: 0.25 });
    guard.setShieldEquipped(false);
    guard.setHeld(true);
    guard.update(1);
    expect(guard.isShieldEquipped).toBe(false);
    expect(guard.isActive).toBe(false);
    expect(guard.resolve(4, 0, 0, 0, 0, -1)).toEqual({ blocked: false, amount: 4 });
  });

  it('放下盾牌会清空已抬起进度，重新持盾需重新抬起', () => {
    const guard = new BlockGuard({ raiseTime: 0.25 });
    guard.setHeld(true);
    guard.update(0.3);
    expect(guard.isActive).toBe(true);

    guard.setShieldEquipped(false);
    expect(guard.isActive).toBe(false);
    guard.update(0.3);
    expect(guard.isActive).toBe(false);

    guard.setShieldEquipped(true);
    expect(guard.isActive).toBe(false);
    guard.update(0.3);
    expect(guard.isActive).toBe(true);
  });

  it('满抬起的持盾正面来袭可格挡', () => {
    const guard = new BlockGuard({ raiseTime: 0.25, reduction: 1 });
    guard.setHeld(true);
    guard.update(0.3);
    expect(guard.resolve(4, 0, 0, 0, 0, -1)).toEqual({ blocked: true, amount: 0 });
  });
});

describe('斧类破防', () => {
  it('破防期间无法格挡，计时按较大值刷新并逐帧递减', () => {
    const guard = new BlockGuard({ raiseTime: 0.25 });
    guard.setHeld(true);
    guard.update(0.3);
    expect(guard.isActive).toBe(true);

    guard.disable(COMBAT.blockDisableTime);
    expect(COMBAT.blockDisableTime).toBe(5);
    expect(guard.isDisabled).toBe(true);
    expect(guard.isActive).toBe(false);
    expect(guard.disabledRemainingTime).toBe(5);

    guard.disable(2); // 不叠加刷新，取较大值
    expect(guard.disabledRemainingTime).toBe(5);

    guard.update(4.9);
    expect(guard.isDisabled).toBe(true);
    guard.update(0.2);
    expect(guard.isDisabled).toBe(false);
    expect(guard.isActive).toBe(false); // 本次更新只累计 0.2s，未满 0.25s
  });
});

describe('格挡耐久与破损', () => {
  it('每次格挡扣 1 点，耗尽发出 equipment:broken', () => {
    expect(SHIELD_BLOCK_COST).toBe(1);
    const emitted: Array<{ type: string; payload: { id?: string; source?: string } | undefined }> = [];
    const eq = new EquipmentState({
      emit: (type, payload) => emitted.push({ type, payload: payload as { id?: string; source?: string } }),
    });
    const key = `i:${SHIELD_ID}`;
    expect(eq.initDurability(key, SHIELD_ID)).toBe(COMBAT.blockDurability);

    for (let i = 0; i < COMBAT.blockDurability - 1; i += 1) {
      expect(eq.damageHeld(key, SHIELD_BLOCK_COST)).toBe(false);
    }
    expect(eq.durabilityOf(key)).toBe(1);
    expect(eq.damageHeld(key, SHIELD_BLOCK_COST)).toBe(true);
    expect(eq.durabilityOf(key)).toBeNull();

    const broken = emitted.find((e) => e.type === 'equipment:broken');
    expect(broken?.payload?.id).toBe('shield');
    expect(broken?.payload?.source).toBe('held');
  });
});

describe('横扫之刃接口（P5-6 口径）', () => {
  it('附魔定义与读取键一致', () => {
    const def = ENCHANTMENTS.find((e) => e.id === 'sweeping_edge');
    expect(def?.maxLevel).toBe(3);
    expect(def?.targets).toContain('sword');

    const state = new EnchantState();
    const key = enchantMapKeyOf('iron_sword');
    expect(effectLevel(state.enchantMap(key), 'sweeping_edge')).toBe(0);
    state.applyEnchant(key, 'sweeping_edge', 2);
    expect(effectLevel(state.enchantMap(key), 'sweeping_edge')).toBe(2);
  });

  it('基础等级与附魔等级取较大值，非法输入归一为 0', () => {
    expect(resolveSweepLevel(0, 2)).toBe(2);
    expect(resolveSweepLevel(1, 2)).toBe(2);
    expect(resolveSweepLevel(1.9, 0)).toBe(1);
    expect(resolveSweepLevel(null, undefined)).toBe(0);
    expect(resolveSweepLevel(Number.NaN, -3)).toBe(0);
    expect(EQUIPMENT.iron_sword.sweepLevel ?? 0).toBe(0);
  });

  it('横扫伤害随附魔等级缩放，无附魔不触发', () => {
    expect(sweepDamage(10, resolveSweepLevel(0, 2))).toBeCloseTo(6.5);
    expect(sweepDamage(10, resolveSweepLevel(0, 0))).toBe(0);
  });
});

describe('盾牌 / 斧判定辅助', () => {
  it('isShieldId 容忍背包键前缀', () => {
    expect(isShieldId('shield')).toBe(true);
    expect(isShieldId('i:shield')).toBe(true);
    expect(isShieldId('item:shield')).toBe(true);
    expect(isShieldId('iron_shield')).toBe(false);
    expect(isShieldId(null)).toBe(false);
  });

  it('isAxeId 覆盖各档斧与非斧工具', () => {
    for (const id of ['wooden_axe', 'stone_axe', 'iron_axe', 'golden_axe', 'diamond_axe', 'copper_axe', 'bronze_axe']) {
      expect(isAxeId(id)).toBe(true);
    }
    expect(isAxeId('i:iron_axe')).toBe(true);
    expect(isAxeId('item:wooden_axe')).toBe(true);
    expect(isAxeId('iron_sword')).toBe(false);
    expect(isAxeId('iron_pickaxe')).toBe(false);
    expect(isAxeId('shield')).toBe(false);
    expect(isAxeId(null)).toBe(false);
  });
});
