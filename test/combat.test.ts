/**
 * PR-1 战斗核心回归：蓄力曲线 / 武器冷却与击退 / 暴击条件 / 横扫系数 / 攻击结算缩放。
 */

import { describe, expect, it } from 'vitest';

import { knockbackStrength } from '../src/entity/entity';
import { attackTimeOf, chargeScale, isCritical, knockbackOf, sweepMultiplier } from '../src/player/combatRules';
import { EQUIPMENT_IDS, equipmentDef } from '../src/player/equipment';
import { BASE_ATTACK, resolveAttack } from '../src/player/playerHooks';
import { EXTENSION_POINTS, ExtensionRegistry } from '../src/services/plugins/extensions';

describe('combat（PR-1 战斗核心）', () => {
  it('蓄力伤害系数：二次曲线，0 → 下限、0.5 → 0.4、1 → 1，越界截断', () => {
    expect(chargeScale(0)).toBeCloseTo(0.2);
    expect(chargeScale(0.5)).toBeCloseTo(0.4);
    expect(chargeScale(1)).toBeCloseTo(1);
    expect(chargeScale(-1)).toBeCloseTo(0.2);
    expect(chargeScale(2)).toBeCloseTo(1);
  });

  it('武器冷却按类别：剑最快、斧最慢；徒手 / 未知物品取基准', () => {
    expect(attackTimeOf(null)).toBeCloseTo(0.55);
    expect(attackTimeOf('wooden_sword')).toBeCloseTo(0.63);
    expect(attackTimeOf('diamond_axe')).toBeCloseTo(1.0);
    expect(attackTimeOf('copper_hoe')).toBeCloseTo(0.9);
    expect(attackTimeOf('not_an_item')).toBeCloseTo(0.55);
  });

  it('击退倍率：斧重于剑；非武器为基准 1', () => {
    expect(knockbackOf('wooden_sword')).toBeCloseTo(1);
    expect(knockbackOf('stone_axe')).toBeCloseTo(1.2);
    expect(knockbackOf(null)).toBeCloseTo(1);
  });

  it('所有武器都声明了 attackTime；基础剑横扫等级为 0（由附魔解锁）', () => {
    for (const id of EQUIPMENT_IDS) {
      const def = equipmentDef(id);
      if (!def || (!def.attack && !def.miningSpeed)) continue;
      expect(def.attackTime, `${id} 缺 attackTime`).toBeGreaterThan(0);
    }
    expect(equipmentDef('iron_sword')?.sweepLevel).toBe(0);
  });

  it('暴击条件：空中下落 + 非水 + 非潜行 + 非飞行', () => {
    const base = { onGround: false, velY: -1, inWater: false, sneaking: false, flying: false };
    expect(isCritical(base)).toBe(true);
    expect(isCritical({ ...base, onGround: true })).toBe(false);
    expect(isCritical({ ...base, velY: 0 })).toBe(false);
    expect(isCritical({ ...base, inWater: true })).toBe(false);
    expect(isCritical({ ...base, sneaking: true })).toBe(false);
    expect(isCritical({ ...base, flying: true })).toBe(false);
  });

  it('横扫系数：0 级不触发，1/2/3 级对齐 Java 版比例', () => {
    expect(sweepMultiplier(0)).toBe(0);
    expect(sweepMultiplier(1)).toBeCloseTo(0.5);
    expect(sweepMultiplier(2)).toBeCloseTo(0.65);
    expect(sweepMultiplier(3)).toBeCloseTo(0.75);
    expect(sweepMultiplier(9)).toBeCloseTo(0.75);
  });

  it('击退强度封顶：倍率 0 → 0，倍率 1 为基准，超过 2 倍触顶', () => {
    expect(knockbackStrength(0)).toBe(0);
    expect(knockbackStrength(1)).toBeCloseTo(3.2);
    expect(knockbackStrength(2)).toBeCloseTo(6.4);
    expect(knockbackStrength(3)).toBeCloseTo(6.4);
  });

  it('攻击结算：无插件按徒手 × 蓄力；有插件按插件基础伤 × 蓄力', () => {
    expect(resolveAttack(null, null, 'zombie', 1)).toBeCloseTo(BASE_ATTACK);
    expect(resolveAttack(null, null, 'zombie', 0.5)).toBeCloseTo(BASE_ATTACK * 0.4);

    const ext = new ExtensionRegistry();
    ext.register(EXTENSION_POINTS.PLAYER_ATTACK, 'test', () => ({ amount: 10 }));
    expect(resolveAttack(ext, null, 'zombie', 1)).toBeCloseTo(10);
    expect(resolveAttack(ext, null, 'zombie', 0.5)).toBeCloseTo(4);
    ext.dispose();
  });
});
