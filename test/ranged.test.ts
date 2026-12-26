/**
 * 远程武器规则（PR-2）：弓蓄力曲线、初速 / 伤害映射，以及雪球投掷物的物品与配方登记。
 * 纯逻辑，不依赖 three.js 与 DOM。
 */

import { describe, expect, it } from 'vitest';
import { RANGED } from '../src/core/tuning';
import { matchRecipe, recipeFits } from '../src/player/crafting';
import {
  EnchantState,
  effectTierOf,
  eligibleEnchantments,
  enchantOptions,
  powerMultiplier,
} from '../src/player/enchanting';
import { equipmentDef } from '../src/player/equipment';
import { arrowDamageAt, arrowSpeedAt, drawScale } from '../src/player/rangedRules';
import { ITEMS } from '../src/player/survival';

describe('弓蓄力曲线', () => {
  it('未拉弦为 0，拉满为 1，超出时长截断在 1', () => {
    expect(drawScale(0)).toBe(0);
    expect(drawScale(-1)).toBe(0);
    expect(drawScale(RANGED.bowDrawTime)).toBe(1);
    expect(drawScale(RANGED.bowDrawTime * 3)).toBe(1);
  });

  it('幂次 1.5：前段收益低、后段陡（0.25s≈12.5%，半秒≈35.4%）', () => {
    expect(drawScale(0.25)).toBeCloseTo(0.125, 6);
    expect(drawScale(0.5)).toBeCloseTo(0.5 ** 1.5, 6);
    expect(drawScale(0.5)).toBeLessThan(0.5);
    expect(drawScale(0.75)).toBeGreaterThan(drawScale(0.5));
  });
});

describe('蓄力 → 初速 / 伤害映射', () => {
  it('满蓄保持原有满伤口径（速度 28、伤害 5）', () => {
    expect(arrowSpeedAt(1)).toBeCloseTo(RANGED.arrowSpeed, 6);
    expect(arrowDamageAt(1)).toBeCloseTo(RANGED.arrowDamage, 6);
  });

  it('最低档保留 35% 初速 / 20% 伤害，且随蓄力单调不减', () => {
    expect(arrowSpeedAt(0)).toBeCloseTo(RANGED.arrowSpeed * RANGED.bowMinSpeedScale, 6);
    expect(arrowDamageAt(0)).toBeCloseTo(RANGED.arrowDamage * RANGED.bowMinDamageScale, 6);
    let prevSpeed = -1;
    let prevDamage = -1;
    for (let s = 0; s <= 1.0001; s += 0.1) {
      const speed = arrowSpeedAt(s);
      const damage = arrowDamageAt(s);
      expect(speed).toBeGreaterThanOrEqual(prevSpeed);
      expect(damage).toBeGreaterThanOrEqual(prevDamage);
      prevSpeed = speed;
      prevDamage = damage;
    }
  });

  it('越界输入截断到 [0,1]，不外泄', () => {
    expect(arrowSpeedAt(-3)).toBe(arrowSpeedAt(0));
    expect(arrowSpeedAt(9)).toBe(arrowSpeedAt(1));
    expect(arrowDamageAt(-3)).toBe(arrowDamageAt(0));
    expect(arrowDamageAt(9)).toBe(arrowDamageAt(1));
  });
});

describe('力量（Power）接入箭矢伤害（P5-8）', () => {
  it('弓已注册为可附魔装备，且附魔池只含力量（不改既有装备的抽取顺序）', () => {
    const bow = equipmentDef('bow');
    expect(bow?.kind).toBe('bow');
    expect(bow?.durability).toBe(384); // wiki「Bow」
    const ids = eligibleEnchantments('bow').map((e) => e.id);
    expect(ids).toEqual(['power']);
    // 既有条目末位追加，剑 / 工具池长度与顺序不变（回归保护）
    expect(eligibleEnchantments('iron_sword').map((e) => e.id)).toEqual(['sharpness', 'unbreaking', 'sweeping_edge']);
    expect(eligibleEnchantments('iron_pickaxe').map((e) => e.id)).toEqual(['efficiency', 'unbreaking']);
  });

  it('倍率公式 1+0.25×(L+1)：0 级为 1，I~V = 1.5 / 1.75 / 2 / 2.25 / 2.5', () => {
    expect([0, 1, 2, 3, 4, 5].map(powerMultiplier)).toEqual([1, 1.5, 1.75, 2, 2.25, 2.5]);
    expect(powerMultiplier(-2)).toBe(1);
    expect(powerMultiplier(2.9)).toBe(powerMultiplier(2)); // 取整后再代入
  });

  it('无附魔 = 原值：arrowDamageAt 单参调用与旧口径逐点一致', () => {
    for (const s of [0, 0.25, 0.5, 0.75, 1]) {
      const base = RANGED.arrowDamage * (RANGED.bowMinDamageScale + (1 - RANGED.bowMinDamageScale) * s);
      expect(arrowDamageAt(s)).toBeCloseTo(base, 10);
      expect(arrowDamageAt(s, 0)).toBeCloseTo(base, 10);
    }
  });

  it('满蓄力 I~V：5 × 倍率 = 7.5 / 8.75 / 10 / 11.25 / 12.5', () => {
    const expected = [7.5, 8.75, 10, 11.25, 12.5];
    for (const [i, level] of [1, 2, 3, 4, 5].entries()) {
      expect(arrowDamageAt(1, level)).toBeCloseTo(expected[i], 10);
    }
  });

  it('低蓄力同样乘算：0 蓄力保底伤害 × 倍率（未蓄力也有加成）', () => {
    const min = RANGED.arrowDamage * RANGED.bowMinDamageScale;
    expect(arrowDamageAt(0, 1)).toBeCloseTo(min * 1.5, 10);
    expect(arrowDamageAt(0, 5)).toBeCloseTo(min * 2.5, 10);
  });

  it('非法等级归一（负 / NaN / 小数），越界蓄力仍截断到 [0,1]', () => {
    expect(arrowDamageAt(1, -5)).toBe(arrowDamageAt(1));
    expect(arrowDamageAt(1, Number.NaN)).toBe(arrowDamageAt(1));
    expect(arrowDamageAt(1, 2.9)).toBe(arrowDamageAt(1, 2));
    expect(arrowDamageAt(9, 5)).toBe(arrowDamageAt(1, 5));
    expect(arrowDamageAt(-3, 5)).toBe(arrowDamageAt(0, 5));
  });

  it('管道读取：effectTierOf(state, i:bow, power) → 最终伤害，与 Player.fireBow 同口径', () => {
    const state = new EnchantState();
    expect(effectTierOf(state, 'i:bow', 'power')).toBe(0); // 未注入附魔状态等价于无附魔
    state.applyEnchant('i:bow', 'power', 3);
    const tier = effectTierOf(state, 'i:bow', 'power');
    expect(tier).toBe(3);
    expect(arrowDamageAt(drawScale(RANGED.bowDrawTime), tier)).toBeCloseTo(10, 10);
    expect(arrowDamageAt(drawScale(0), tier)).toBeCloseTo(2, 10);
  });

  it('附魔台对弓只出力量、确定性：同输入两次选项一致', () => {
    const base = {
      seed: 20260707,
      x: 12,
      y: 64,
      z: -8,
      itemId: 'bow',
      attempt: 3,
      playerKey: 'local',
    };
    const a = enchantOptions(base);
    const b = enchantOptions(base);
    expect(a).toEqual(b);
    for (const opt of a) {
      expect(opt).not.toBeNull();
      expect(opt!.enchant).toBe('power');
      expect(opt!.level).toBeGreaterThanOrEqual(1);
      expect(opt!.level).toBeLessThanOrEqual(5);
    }
  });
});

describe('雪球：物品与合成登记', () => {
  it('ITEMS 有 snowball，且复用雪块贴图（不新增图集）', () => {
    expect(ITEMS.snowball).toBeDefined();
    expect(ITEMS.snowball.tile).toBe('snow');
    expect(ITEMS.snowball.label).toBe('雪球');
  });

  it('1 个雪块合成 4 个雪球，2×2 个人格可放', () => {
    const hit = matchRecipe([null, null, null, 'snow'], 2);
    expect(hit).not.toBeNull();
    expect(hit!.recipe.id).toBe('snowball');
    expect(hit!.result.material).toBe('item:snowball');
    expect(hit!.result.count).toBe(4);
    expect(recipeFits(hit!.recipe, 2)).toBe(true);
  });

  it('不消耗无关材料（网格多放即不匹配）', () => {
    expect(matchRecipe(['snow', 'stick', null, null], 2)).toBeNull();
  });
});
