/**
 * PR-1 战斗核心回归：蓄力曲线 / 武器冷却与击退 / 暴击条件 / 横扫系数 / 攻击结算缩放。
 */

import { describe, expect, it } from 'vitest';
import { COMBAT } from '../src/core/tuning';
import { knockbackStrength } from '../src/entity/entity';
import { BlockGuard } from '../src/player/blockRules';
import {
  attackTimeOf,
  chargeScale,
  isCritical,
  knockbackOf,
  sweepDamage,
  sweepMultiplier,
  sweepTargets,
} from '../src/player/combatRules';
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

describe('combat（P5-2 横扫接线）', () => {
  // yaw=0 → 面向 -Z；origin=(0,0,0)，主目标在 (0,0,0)
  const opts = {
    radius: 2.5,
    vertical: 1.5,
    originX: 0,
    originZ: 0,
    facingX: 0,
    facingZ: -1,
    arcCos: 0,
  };
  const main = { id: 1, x: 0, y: 0, z: 0 };
  const c = (id: number, x: number, y: number, z: number) => ({ id, x, y, z });

  it('半径 / 竖直边界：含等于上限，超出即排除', () => {
    // 主目标为圆心：恰好 2.5 格（3-4-5 三角形）在前方命中
    expect(sweepTargets(main, [c(2, 1.5, 0, -2)], opts).map((e) => e.id)).toEqual([2]);
    expect(sweepTargets(main, [c(2, 2.55, 0, -2)], opts)).toEqual([]);
    // 竖直恰好 1.5 命中，再高一点排除
    expect(sweepTargets(main, [c(2, 0, 1.5, -1)], opts).map((e) => e.id)).toEqual([2]);
    expect(sweepTargets(main, [c(2, 0, 1.55, -1)], opts)).toEqual([]);
  });

  it('面向判定：前半球内命中，正后方与纯侧后排除，正侧方（点积 0）算命中', () => {
    expect(sweepTargets(main, [c(2, 0, 0, -1.2)], opts).map((e) => e.id)).toEqual([2]);
    expect(sweepTargets(main, [c(2, 0, 0, 1.2)], opts)).toEqual([]);
    expect(sweepTargets(main, [c(2, 1.2, 0, 0.2)], opts)).toEqual([]);
    expect(sweepTargets(main, [c(2, 1.2, 0, 0)], opts).map((e) => e.id)).toEqual([2]);
  });

  it('排除主目标、按 id 去重且保持输入顺序', () => {
    const victims = sweepTargets(
      main,
      [c(1, 0, 0, -1), c(7, 0, 0, -1), c(8, 9, 9, -9), c(7, 0, 0, -0.5), c(9, 0, 0, -1)],
      opts,
    );
    expect(victims.map((e) => e.id)).toEqual([7, 9]);
  });

  it('横扫伤害 = 主伤害 × 系数；0 级为 0，与主伤害线性', () => {
    expect(sweepDamage(10, 0)).toBe(0);
    expect(sweepDamage(10, 1)).toBeCloseTo(5);
    expect(sweepDamage(7, 2)).toBeCloseTo(4.55);
    expect(sweepDamage(4, 3)).toBeCloseTo(3);
    expect(sweepDamage(0, 3)).toBe(0);
  });

  it('数值来源锁定：几何与格挡参数集中在 COMBAT，既有 PR-1 数值未被本批改动', () => {
    expect(COMBAT.sweepRadius).toBe(2.5);
    expect(COMBAT.sweepVertical).toBe(1.5);
    expect(COMBAT.sweepArcCos).toBe(0);
    expect(COMBAT.blockRaiseTime).toBe(0.25);
    expect(COMBAT.blockReduction).toBe(1);
    expect(COMBAT.blockArcCos).toBe(0);
    expect(COMBAT.blockMoveScale).toBe(0.5);
    expect(COMBAT.chargeFloor).toBe(0.2);
    expect(COMBAT.critMultiplier).toBe(1.5);
    expect(COMBAT.baseAttackTime).toBe(0.55);
  });
});

describe('combat（P5-2 盾牌格挡基础动作）', () => {
  it('抬起需要时间：未满 raiseTime 不生效，松手立即收盾', () => {
    const guard = new BlockGuard({ raiseTime: 0.25, reduction: 1 });
    guard.setHeld(true);
    guard.update(0.2);
    expect(guard.isHeld).toBe(true);
    expect(guard.isActive).toBe(false);
    guard.update(0.06);
    expect(guard.isActive).toBe(true);

    guard.setHeld(false);
    expect(guard.isHeld).toBe(false);
    expect(guard.isActive).toBe(false);
    guard.update(1);
    expect(guard.isActive).toBe(false);

    guard.setHeld(true);
    guard.update(0.1);
    expect(guard.isActive).toBe(false);
  });

  it('正面来袭被格挡：默认全免，blocked=true 且实伤为 0', () => {
    const guard = new BlockGuard({ raiseTime: 0, reduction: COMBAT.blockReduction });
    guard.setHeld(true);
    guard.update(0);
    // 玩家 yaw=0 朝 -Z，攻击来自正前方
    expect(guard.resolve(10, 0, 0, 0, 0, -3)).toEqual({ blocked: true, amount: 0 });
  });

  it('背面 / 方向未知不放行减免：绕后仍可伤', () => {
    const guard = new BlockGuard({ raiseTime: 0, reduction: 1 });
    guard.setHeld(true);
    guard.update(0);
    expect(guard.resolve(10, 0, 0, 0, 0, 3)).toEqual({ blocked: false, amount: 10 });
    expect(guard.resolve(10, 0, 0, 0)).toEqual({ blocked: false, amount: 10 });
  });

  it('自定义减伤系数按比例削减；未举起时原样通过', () => {
    const guard = new BlockGuard({ raiseTime: 0, reduction: 0.5 });
    expect(guard.resolve(10, 0, 0, 0, 0, -2)).toEqual({ blocked: false, amount: 10 });
    guard.setHeld(true);
    guard.update(0);
    expect(guard.resolve(10, 0, 0, 0, 0, -2)).toEqual({ blocked: true, amount: 5 });
  });
});
