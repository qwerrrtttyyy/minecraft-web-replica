/**
 * 附魔台与铁砧（P5-3）纯逻辑回归。
 *
 * 覆盖：确定性三选一（同输入两次一致；异种子 / 异玩家 / 异台坐标 / 异尝试序号均有差异）、
 * 三档等级与青金石消耗、可附魔类别、铁砧修理与合并（耐久 / 附魔取最大 / 成本递增 / 39 封顶）、
 * 经验消费口径 spendLevels、EnchantState 与附魔台计数的存档往返。
 */

import { describe, expect, it } from 'vitest';
import {
  ANVIL_MAX_COST,
  anvilPlan,
  ENCHANT_SLOT_LAPIS,
  ENCHANT_SLOT_LEVELS,
  EnchantState,
  eligibleEnchantments,
  enchantOption,
  enchantOptions,
  isRepairMaterial,
  MERGE_BONUS_RATIO,
  REPAIR_RESTORE_RATIO,
  repairAmount,
  repairMaterialOf,
  romanLevel,
  unbreakingRoll,
  unbreakingSkips,
  workPenalty,
} from '../src/player/enchanting';
import { totalXpForLevel } from '../src/player/experience';
import { SurvivalState } from '../src/player/survival';
import { EventService } from '../src/services/events/index';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

const BASE = { seed: 123456, x: 12, y: 64, z: -8, itemId: 'iron_sword', attempt: 0, playerKey: 'local' };

const opts = (over: Partial<typeof BASE> = {}) => enchantOptions({ ...BASE, ...over });

describe('附魔定义与选项生成', () => {
  it('三档门槛固定为 [1, 15, 30]，青金石 [1, 2, 3]（无书架扫描的简化）', () => {
    expect(ENCHANT_SLOT_LEVELS).toEqual([1, 15, 30]);
    expect(ENCHANT_SLOT_LAPIS).toEqual([1, 2, 3]);
  });

  it('可附魔类别：剑=锋利+耐久，盔甲=保护+耐久，工具=效率+耐久；非装备为空', () => {
    const sword = eligibleEnchantments('iron_sword').map((d) => d.id);
    expect(sword).toContain('sharpness');
    expect(sword).toContain('unbreaking');
    expect(sword).not.toContain('protection');

    const helmet = eligibleEnchantments('iron_helmet').map((d) => d.id);
    expect(helmet).toContain('protection');
    expect(helmet).not.toContain('sharpness');

    const pick = eligibleEnchantments('iron_pickaxe').map((d) => d.id);
    expect(pick).toContain('efficiency');

    expect(eligibleEnchantments('stick')).toEqual([]);
  });

  it('同一输入两次生成逐项相等（世界种子 + 台坐标 + 物品 + 尝试序号 + 玩家 key）', () => {
    expect(JSON.stringify(opts())).toBe(JSON.stringify(opts()));
  });

  it('不同世界种子产生不同结果（至少一个槽位不同）', () => {
    const ref = JSON.stringify(opts({ seed: BASE.seed }));
    let diffs = 0;
    for (let s = 1; s <= 8; s++) if (JSON.stringify(opts({ seed: s })) !== ref) diffs++;
    expect(diffs).toBeGreaterThan(0);
  });

  it('不同玩家 key / 台坐标 / 尝试序号都会改变结果（同座台不同人不同结果）', () => {
    const ref = JSON.stringify(opts());
    expect(JSON.stringify(opts({ playerKey: 'remote' }))).not.toBe(ref);
    expect(JSON.stringify(opts({ x: BASE.x + 1 }))).not.toBe(ref);
    expect(JSON.stringify(opts({ attempt: 1 }))).not.toBe(ref);
  });

  it('每个槽位的等级不超过该附魔满级，且费用档位与槽位一致', () => {
    for (const slot of [0, 1, 2]) {
      const o = enchantOption({ ...BASE, slot })!;
      expect(o).not.toBeNull();
      expect(o.costLevel).toBe(ENCHANT_SLOT_LEVELS[slot]);
      expect(o.lapis).toBe(ENCHANT_SLOT_LAPIS[slot]);
      expect(o.level).toBeGreaterThanOrEqual(1);
      const def = eligibleEnchantments('iron_sword').find((d) => d.id === o.enchant)!;
      expect(o.level).toBeLessThanOrEqual(def.maxLevel);
    }
  });

  it('满级上限锚点：锋利 V / 效率 V / 保护 IV / 耐久 III，罗马数字正确', () => {
    expect(eligibleEnchantments('iron_sword').find((d) => d.id === 'sharpness')!.maxLevel).toBe(5);
    expect(eligibleEnchantments('iron_pickaxe').find((d) => d.id === 'efficiency')!.maxLevel).toBe(5);
    expect(eligibleEnchantments('iron_chestplate').find((d) => d.id === 'protection')!.maxLevel).toBe(4);
    expect(eligibleEnchantments('iron_sword').find((d) => d.id === 'unbreaking')!.maxLevel).toBe(3);
    expect(romanLevel(1)).toBe('I');
    expect(romanLevel(5)).toBe('V');
  });
});

describe('经验消费 spendLevels', () => {
  const makeSurvival = () => {
    const events = new EventService();
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const survival = new SurvivalState(events, reg);
    survival.mode = 'survival';
    return { survival, events };
  };

  it('扣到「当前等级 - n」对应总经验，事件 gained 为负、leveledUp=false', () => {
    const { survival, events } = makeSurvival();
    survival.xp = totalXpForLevel(30);
    let emitted: { gained: number; leveledUp: boolean } | null = null;
    events.on('experience:change', (p) => {
      emitted = { gained: p.gained, leveledUp: p.leveledUp };
    });
    expect(survival.spendLevels(15)).toBe(true);
    expect(survival.level).toBe(15);
    expect(survival.xp).toBe(totalXpForLevel(15));
    expect(emitted).not.toBeNull();
    expect(emitted!.gained).toBeLessThan(0);
    expect(emitted!.leveledUp).toBe(false);
  });

  it('等级不足 / 创造模式 / 死亡 / 非正数一律不扣', () => {
    const { survival } = makeSurvival();
    survival.xp = totalXpForLevel(5);
    expect(survival.spendLevels(6)).toBe(false);
    expect(survival.level).toBe(5);

    survival.mode = 'creative';
    expect(survival.spendLevels(1)).toBe(false);
    survival.mode = 'survival';

    survival.dead = true;
    expect(survival.spendLevels(1)).toBe(false);
    survival.dead = false;

    expect(survival.spendLevels(0)).toBe(false);
    expect(survival.level).toBe(5);
  });
});

describe('铁砧：修理与合并', () => {
  it('材料修理：恢复 25% 上限耐久，成本 1 + 惩罚，保留目标附魔', () => {
    const max = 250; // iron_sword
    const out = anvilPlan({
      target: { key: 'i:iron_sword', id: 'iron_sword', durability: 100, enchants: { sharpness: 2 } },
      sacrifice: { key: 'i:iron_ingot', id: 'iron_ingot', durability: 0 },
      targetUses: 0,
    });
    expect(out.kind).toBe('repair');
    expect(out.durability).toBe(100 + Math.ceil(max * REPAIR_RESTORE_RATIO));
    expect(out.xpCost).toBe(1);
    expect(out.materialCount).toBe(1);
    expect(out.enchants).toEqual({ sharpness: 2 });
    expect(out.tooExpensive).toBe(false);
  });

  it('材料不匹配 / 非装备组合一律无效（kind none、零成本）', () => {
    const out = anvilPlan({
      target: { key: 'i:iron_sword', id: 'iron_sword', durability: 100 },
      sacrifice: { key: 'i:diamond', id: 'diamond', durability: 0 },
      targetUses: 0,
    });
    expect(out.kind).toBe('none');
    expect(out.xpCost).toBe(0);
    expect(out.materialCount).toBe(0);

    const noSac = anvilPlan({
      target: { key: 'i:iron_sword', id: 'iron_sword', durability: 100 },
      sacrifice: null,
      targetUses: 0,
    });
    expect(noSac.kind).toBe('none');
  });

  it('同名合并：耐久相加 + 12% 上限奖励，附魔逐项取最大，成本 2 + 总等级 + 惩罚', () => {
    const max = 250;
    const out = anvilPlan({
      target: { key: 'i:iron_sword', id: 'iron_sword', durability: 100, enchants: { sharpness: 2 } },
      sacrifice: { key: 'i:iron_sword#2', id: 'iron_sword', durability: 50, enchants: { sharpness: 3, unbreaking: 1 } },
      targetUses: 0,
    });
    expect(out.kind).toBe('merge');
    expect(out.durability).toBe(100 + 50 + Math.ceil(max * MERGE_BONUS_RATIO));
    expect(out.enchants).toEqual({ sharpness: 3, unbreaking: 1 });
    expect(out.xpCost).toBe(2 + 4);
    expect(out.materialCount).toBe(1);
  });

  it('重复使用惩罚按 2^n-1 递增并封顶 31；成本超过 39 即过于昂贵', () => {
    expect(workPenalty(0)).toBe(0);
    expect(workPenalty(1)).toBe(1);
    expect(workPenalty(2)).toBe(3);
    expect(workPenalty(3)).toBe(7);
    expect(workPenalty(4)).toBe(15);
    expect(workPenalty(5)).toBe(31);
    expect(workPenalty(99)).toBe(31);

    const out = anvilPlan({
      target: { key: 'i:iron_sword', id: 'iron_sword', durability: 100, enchants: { sharpness: 5, unbreaking: 3 } },
      sacrifice: { key: 'i:iron_sword#2', id: 'iron_sword', durability: 100, enchants: {} },
      targetUses: 5,
    });
    expect(out.xpCost).toBe(2 + 8 + 31);
    expect(out.xpCost).toBeGreaterThan(ANVIL_MAX_COST);
    expect(out.tooExpensive).toBe(true);
    expect(ANVIL_MAX_COST).toBe(39);
  });

  it('修理材料映射按材质近似表；未知装备返回 null', () => {
    expect(repairMaterialOf('iron_sword')).toBe('iron_ingot');
    expect(repairMaterialOf('wooden_pickaxe')).toBe('stick');
    expect(repairMaterialOf('diamond_chestplate')).toBe('diamond');
    expect(repairMaterialOf('stick')).toBeNull();
    expect(isRepairMaterial('iron_ingot')).toBe(true);
    expect(isRepairMaterial('iron_sword')).toBe(false);
    expect(repairAmount(250)).toBe(Math.ceil(250 * REPAIR_RESTORE_RATIO));
  });

  it('耐久豁免掷点确定：同输入同结果；0 级永不豁免；高等级更易豁免', () => {
    const h1 = unbreakingRoll(123, 'local', 'i:iron_sword', 7);
    expect(unbreakingRoll(123, 'local', 'i:iron_sword', 7)).toBe(h1);
    expect(unbreakingRoll(123, 'local', 'i:iron_sword', 8)).not.toBe(h1);
    expect(unbreakingSkips(0, 0)).toBe(false);
    expect(unbreakingSkips(3, 0)).toBe(true);
    // 单调性：同一哈希下等级越高越容易命中豁免阈值 L/(L+1)
    const h = 0.6;
    expect(unbreakingSkips(1, h)).toBe(false); // 阈值 0.5
    expect(unbreakingSkips(3, h)).toBe(true); // 阈值 0.75
  });
});

describe('EnchantState 存档与生命周期', () => {
  it('applyEnchant 同名取最高，bumpUses / bumpRolls 单调递增', () => {
    const s = new EnchantState();
    s.applyEnchant('i:iron_sword', 'sharpness', 2);
    s.applyEnchant('i:iron_sword', 'sharpness', 4);
    s.applyEnchant('i:iron_sword', 'sharpness', 1);
    expect(s.enchantMap('i:iron_sword')).toEqual({ sharpness: 4 });
    s.bumpUses('i:iron_sword');
    s.bumpUses('i:iron_sword');
    expect(s.usesOf('i:iron_sword')).toBe(2);
    expect(s.bumpRolls('i:iron_sword')).toBe(1);
  });

  it('serialize / restore 往返一致，且非法附魔等级在恢复时被丢弃', () => {
    const s = new EnchantState();
    s.applyEnchant('i:iron_sword', 'sharpness', 3);
    s.bumpUses('i:iron_sword');
    s.bumpRolls('i:iron_sword');
    s.bumpAttempt(EnchantState.tableKey(12, 64, -8));
    const raw = s.serialize();
    const attempts = s.serializeAttempts();

    const t = new EnchantState();
    t.restore(raw.map(([k, v]) => [k, { ...v, enchants: { sharpness: 99 } }]));
    expect(t.enchantMap('i:iron_sword')).toEqual({}); // 99 > maxLevel 5，丢弃
    t.restore(raw);
    t.restoreAttempts(attempts);
    expect(t.enchantMap('i:iron_sword')).toEqual({ sharpness: 3 });
    expect(t.usesOf('i:iron_sword')).toBe(1);
    expect(t.record('i:iron_sword')!.rolls).toBe(1);
    expect(t.attemptOf(EnchantState.tableKey(12, 64, -8))).toBe(1);
  });

  it('removeId 按 id 清、removeKey 精确清（避免误删同名目标），prune 清背包外记录', () => {
    const s = new EnchantState();
    s.applyEnchant('i:iron_sword', 'sharpness', 2);
    s.applyEnchant('i:iron_ingot', 'unbreaking', 1);
    s.removeKey('i:iron_ingot');
    expect(s.enchantMap('i:iron_ingot')).toEqual({});
    expect(s.enchantMap('i:iron_sword')).toEqual({ sharpness: 2 });

    s.prune(['i:iron_sword']);
    expect(s.record('i:iron_ingot')).toBeUndefined();

    s.removeId('iron_sword');
    expect(s.record('i:iron_sword')).toBeUndefined();
  });

  it('附魔台计数按台坐标独立保存，重进世界不重置（跨会话可复现）', () => {
    const s = new EnchantState();
    const k = EnchantState.tableKey(3, 4, 5);
    expect(s.attemptOf(k)).toBe(0);
    expect(s.bumpAttempt(k)).toBe(1);
    expect(s.bumpAttempt(k)).toBe(2);
    const t = new EnchantState();
    t.restoreAttempts(s.serializeAttempts());
    expect(t.attemptOf(k)).toBe(2);
    expect(t.attemptOf(EnchantState.tableKey(4, 4, 5))).toBe(0);
  });
});
