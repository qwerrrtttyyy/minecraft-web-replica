/**
 * 盾牌格挡损耗 × 耐久豁免、弓射击耐久（P5-12a，Vitest 纯逻辑）。
 *
 * 覆盖两条核心层损耗路径接入统一豁免入口后的边界：
 *  - 盾牌：无附魔 = 原行为基线；L=1/2/3 逐次结果与确定性序列一致（rolls 连续）；
 *    同种子确定性；rolls 随存档持久化；豁免只推迟耗尽，不改变破损语义；
 *  - 弓：满耐久 384 连射次数、第 N 箭破损、无附魔基线；创造模式口径与盾牌一致；
 *  - 「力量」命中与耐久结算解耦；弓的附魔池契约不变。
 *
 * 生产同口径：Player.damageShieldOnBlock / fireBow 分别调用
 * shieldRules.settleShieldBlockDamage / rangedRules.settleBowShotDamage，
 * 二者最终都走 enchanting.settleDurabilityLoss（与工具 / 护甲共用 unbreakingSkip）。
 */
import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import { EnchantState, eligibleEnchantments, unbreakingRoll, unbreakingSkipChance } from '../src/player/enchanting';
import { equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { arrowDamageAt, BOW_ID, settleBowShotDamage } from '../src/player/rangedRules';
import { SHIELD_BLOCK_COST, SHIELD_ID, settleShieldBlockDamage } from '../src/player/shieldRules';
import { SurvivalState } from '../src/player/survival';

const KEY = `i:${SHIELD_ID}`;
const BOW_KEY = `i:${BOW_ID}`;
const SHIELD_MAX = equipmentDef(SHIELD_ID)!.durability; // wiki 336
const BOW_MAX = equipmentDef(BOW_ID)!.durability; // wiki 384

interface BrokenEvent {
  id?: string;
  source?: string;
}

function makeEquipment(): { eq: EquipmentState; broken: BrokenEvent[] } {
  const events = new EventBus();
  const broken: BrokenEvent[] = [];
  events.on('equipment:broken', (p) => broken.push(p));
  return { eq: new EquipmentState(events), broken };
}

/** 接入前旧口径：initDurability + damageHeld(cost)，用于「无附魔 = 原行为」对拍 */
function baselineDamage(eq: EquipmentState, key: string, id: string, cost: number): boolean {
  eq.initDurability(key, id);
  return eq.damageHeld(key, cost);
}

describe('盾牌格挡损耗纳入耐久豁免（P5-12a）', () => {
  it('耐久上限与单次扣损符合 wiki 口径', () => {
    expect(SHIELD_MAX).toBe(336);
    expect(SHIELD_BLOCK_COST).toBe(1);
  });

  it('无附魔 = 原行为基线：与「initDurability + damageHeld(1)」逐次一致，且不消耗豁免计数', () => {
    const base = makeEquipment();
    const emptyEnch = makeEquipment();
    const nullEnch = makeEquipment();
    const ench = new EnchantState();

    for (let i = 0; i < SHIELD_MAX + 5; i += 1) {
      const expected = baselineDamage(base.eq, KEY, SHIELD_ID, SHIELD_BLOCK_COST);
      expect(settleShieldBlockDamage(emptyEnch.eq, ench, 2026)).toBe(expected);
      expect(settleShieldBlockDamage(nullEnch.eq, null, 2026)).toBe(expected);
      expect(emptyEnch.eq.durabilityOf(KEY)).toBe(base.eq.durabilityOf(KEY));
      expect(nullEnch.eq.durabilityOf(KEY)).toBe(base.eq.durabilityOf(KEY));
    }
    expect(ench.record(KEY)).toBeUndefined(); // 无附魔不产生豁免掷点记录
  });

  it('L=1/2/3 豁免期望：扣除次数 = N − Σ roll<L/(L+1)，rolls 连续', () => {
    for (const level of [1, 2, 3]) {
      const seed = 20260707 + level;
      const h = makeEquipment();
      const ench = new EnchantState();
      ench.applyEnchant(KEY, 'unbreaking', level);

      const n = 120;
      let skips = 0;
      for (let roll = 1; roll <= n; roll += 1) {
        if (unbreakingRoll(seed, 'local', KEY, roll) < unbreakingSkipChance(level)) skips += 1;
      }
      expect(skips).toBeGreaterThan(0);

      for (let i = 0; i < n; i += 1) settleShieldBlockDamage(h.eq, ench, seed);
      expect(h.eq.durabilityOf(KEY)).toBe(SHIELD_MAX - (n - skips));
      expect(ench.record(KEY)!.rolls).toBe(n);
    }
  });

  it('同种子确定性：两个宿主同序列完全一致；不同种子序列可不同', () => {
    const run = (seed: number): number[] => {
      const h = makeEquipment();
      const ench = new EnchantState();
      ench.applyEnchant(KEY, 'unbreaking', 2);
      const out: number[] = [];
      for (let i = 0; i < 25; i += 1) {
        settleShieldBlockDamage(h.eq, ench, seed);
        out.push(h.eq.durabilityOf(KEY) ?? 0);
      }
      return out;
    };
    expect(run(31337)).toEqual(run(31337));
    expect(run(1)).not.toEqual(run(2));
  });

  it('rolls 随存档持久化：serialize / restore 后接着同一序列继续判定', () => {
    const seed = 555;
    const a = makeEquipment();
    const enchA = new EnchantState();
    enchA.applyEnchant(KEY, 'unbreaking', 3);
    for (let i = 0; i < 7; i += 1) settleShieldBlockDamage(a.eq, enchA, seed);

    const b = makeEquipment();
    const enchB = new EnchantState();
    enchB.restore(enchA.serialize());
    expect(enchB.record(KEY)!.rolls).toBe(7);
    // 耐久本身归 EquipmentState 管（不随附魔袋走），对齐起点以单独验证 roll 序列连续
    b.eq.setDurability(KEY, a.eq.durabilityOf(KEY)!);

    for (let i = 0; i < 20; i += 1) {
      settleShieldBlockDamage(a.eq, enchA, seed);
      settleShieldBlockDamage(b.eq, enchB, seed);
      expect(b.eq.durabilityOf(KEY)).toBe(a.eq.durabilityOf(KEY));
    }
  });

  it('豁免只推迟耗尽：剩余 1 点时首投豁免则存活，后续按实际序列结算', () => {
    let seed = 1;
    while (unbreakingRoll(seed, 'local', KEY, 1) >= unbreakingSkipChance(3)) seed += 1;
    const h = makeEquipment();
    const ench = new EnchantState();
    ench.applyEnchant(KEY, 'unbreaking', 3);
    h.eq.setDurability(KEY, 1);

    expect(settleShieldBlockDamage(h.eq, ench, seed)).toBe(false); // 第 1 投豁免
    expect(h.eq.durabilityOf(KEY)).toBe(1);

    const secondSkipped = unbreakingRoll(seed, 'local', KEY, 2) < unbreakingSkipChance(3);
    expect(settleShieldBlockDamage(h.eq, ench, seed)).toBe(!secondSkipped);
    if (secondSkipped) {
      expect(h.eq.durabilityOf(KEY)).toBe(1);
    } else {
      expect(h.eq.durabilityOf(KEY)).toBeNull(); // 耗尽即破损，语义与无附魔一致
      expect(h.broken.some((e) => e.id === SHIELD_ID && e.source === 'held')).toBe(true);
    }
  });
});

describe('弓按原版消耗耐久（P5-12a）', () => {
  it('满耐久可连射 384 箭；第 384 箭（耐久归零）发射后破损并清条目', () => {
    const h = makeEquipment();
    const ench = new EnchantState();
    for (let i = 1; i < BOW_MAX; i += 1) {
      expect(settleBowShotDamage(h.eq, ench, 2026)).toBe(false);
      expect(h.eq.durabilityOf(BOW_KEY)).toBe(BOW_MAX - i);
    }
    // 第 384 箭：Player 先射出再结算耐久，故这一箭仍有效，随后弓损坏
    expect(settleBowShotDamage(h.eq, ench, 2026)).toBe(true);
    expect(h.eq.durabilityOf(BOW_KEY)).toBeNull();
    expect(h.broken.some((e) => e.id === BOW_ID && e.source === 'held')).toBe(true);
  });

  it('第 N 箭后破损：剩余 k 点时第 k 箭损坏', () => {
    const h = makeEquipment();
    const k = 5;
    h.eq.setDurability(BOW_KEY, k);
    for (let i = 1; i < k; i += 1) {
      expect(settleBowShotDamage(h.eq, null, 1)).toBe(false);
      expect(h.eq.durabilityOf(BOW_KEY)).toBe(k - i);
    }
    expect(settleBowShotDamage(h.eq, null, 1)).toBe(true);
    expect(h.eq.durabilityOf(BOW_KEY)).toBeNull();
  });

  it('无附魔 = 原行为基线：与「initDurability + damageHeld(1)」逐次一致', () => {
    const base = makeEquipment();
    const actual = makeEquipment();
    const ench = new EnchantState();
    for (let i = 0; i < BOW_MAX + 3; i += 1) {
      const expected = baselineDamage(base.eq, BOW_KEY, BOW_ID, 1);
      expect(settleBowShotDamage(actual.eq, ench, 2026)).toBe(expected);
      expect(actual.eq.durabilityOf(BOW_KEY)).toBe(base.eq.durabilityOf(BOW_KEY));
    }
    expect(ench.record(BOW_KEY)).toBeUndefined();
  });

  it('创造模式口径与盾牌一致：结算不做模式门控，损坏后重新初始化为无限使用', () => {
    const survival = new SurvivalState(new EventBus(), {} as never);
    survival.mode = 'creative';

    const bow = makeEquipment();
    let bowBrokenAt = -1;
    for (let i = 1; i <= BOW_MAX; i += 1) {
      if (settleBowShotDamage(bow.eq, null, 7)) {
        bowBrokenAt = i;
        break;
      }
    }
    expect(bowBrokenAt).toBe(BOW_MAX);
    // 与 Player 同一步：consume 恒真且不删物（count 保持 0）
    expect(survival.consume({ kind: 'item', id: BOW_ID }, 1)).toBe(true);
    expect(survival.countStack({ kind: 'item', id: BOW_ID })).toBe(0);
    // 下次射击重新初始化满耐久（创造 = 无限弓）
    expect(settleBowShotDamage(bow.eq, null, 7)).toBe(false);
    expect(bow.eq.durabilityOf(BOW_KEY)).toBe(BOW_MAX - 1);

    // 盾牌同口径：创造模式格挡照样结算、损坏后重置
    const shield = makeEquipment();
    let shieldBrokenAt = -1;
    for (let i = 1; i <= SHIELD_MAX; i += 1) {
      if (settleShieldBlockDamage(shield.eq, null, 7)) {
        shieldBrokenAt = i;
        break;
      }
    }
    expect(shieldBrokenAt).toBe(SHIELD_MAX);
    expect(survival.consume({ kind: 'item', id: SHIELD_ID }, 1)).toBe(true);
    expect(settleShieldBlockDamage(shield.eq, null, 7)).toBe(false);
    expect(shield.eq.durabilityOf(KEY)).toBe(SHIELD_MAX - 1);
  });

  it('弓同样走统一豁免入口：rolls 连续（铁砧写入的「耐久」也一致生效）', () => {
    const seed = 8080;
    const h = makeEquipment();
    const ench = new EnchantState();
    ench.applyEnchant(BOW_KEY, 'unbreaking', 2); // 附魔台不出，仅铁砧合并等路径可能写入

    const n = 60;
    let skips = 0;
    for (let roll = 1; roll <= n; roll += 1) {
      if (unbreakingRoll(seed, 'local', BOW_KEY, roll) < unbreakingSkipChance(2)) skips += 1;
    }
    expect(skips).toBeGreaterThan(0);

    for (let i = 0; i < n; i += 1) settleBowShotDamage(h.eq, ench, seed);
    expect(h.eq.durabilityOf(BOW_KEY)).toBe(BOW_MAX - (n - skips));
    expect(ench.record(BOW_KEY)!.rolls).toBe(n);
  });

  it('「力量」命中与耐久解耦：箭伤公式不受耐久状态影响；弓的附魔池契约不变', () => {
    const samples = [0, 0.25, 0.5, 1].map((s) => arrowDamageAt(s, 5));
    const h = makeEquipment();
    for (let i = 0; i < 3; i += 1) settleBowShotDamage(h.eq, null, 3);
    // 耐久已扣但伤害公式无状态耦合
    expect([0, 0.25, 0.5, 1].map((s) => arrowDamageAt(s, 5))).toEqual(samples);
    // 弓在附魔台只能出「力量」，既有契约不动
    expect(eligibleEnchantments(BOW_ID).map((e) => e.id)).toEqual(['power']);
  });
});
