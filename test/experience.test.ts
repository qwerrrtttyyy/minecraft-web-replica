/**
 * 基础体验还原工程 第二轮：经验与等级系统纯逻辑回归。
 *
 * 覆盖：经验曲线 / 等级进度推导 / 方块与生物经验表 / 生存状态机 addXp 与事件 /
 * 存档可选字段 xp 的往返与校验。
 */

import { describe, expect, it } from 'vitest';
import {
  BLOCK_XP,
  blockXp,
  FISHING_XP,
  levelProgressOf,
  MAX_LEVEL,
  MOB_XP,
  mobXp,
  totalXpForLevel,
  xpToNextLevel,
} from '../src/player/experience';
import { SurvivalState } from '../src/player/survival';
import { normalizeSave, validateSave } from '../src/save/save';
import { EventService } from '../src/services/events/index';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

const makeSurvival = () => {
  const events = new EventService();
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const survival = new SurvivalState(events, reg);
  survival.mode = 'survival';
  return { survival, events };
};

describe('经验曲线与等级推导', () => {
  it('分段公式对齐原版：0~15 级 2L+7，16~30 级 5L-38，31 级以上 9L-158', () => {
    expect(xpToNextLevel(0)).toBe(7);
    expect(xpToNextLevel(15)).toBe(37);
    expect(xpToNextLevel(16)).toBe(42);
    expect(xpToNextLevel(30)).toBe(112);
    expect(xpToNextLevel(31)).toBe(121);
    // 负数 / 小数按 0 / 向下取整处理
    expect(xpToNextLevel(-5)).toBe(7);
    expect(xpToNextLevel(3.9)).toBe(xpToNextLevel(3));
  });

  it('levelProgressOf：0 经验为 0 级，达到阈值逐级跃升', () => {
    const p0 = levelProgressOf(0);
    expect(p0).toEqual({ level: 0, into: 0, next: 7, progress: 0 });
    const p1 = levelProgressOf(7);
    expect(p1.level).toBe(1);
    expect(p1.into).toBe(0);
    expect(p1.next).toBe(xpToNextLevel(1));
    // 进度 = into / next，落在 [0,1)
    const mid = levelProgressOf(10);
    expect(mid.level).toBe(1);
    expect(mid.progress).toBeCloseTo(3 / 9, 6);
    expect(mid.progress).toBeGreaterThanOrEqual(0);
    expect(mid.progress).toBeLessThan(1);
  });

  it('totalXpForLevel 与 levelProgressOf 互逆：每级累计经验回到同一等级', () => {
    for (const lv of [0, 1, 5, 15, 16, 30, 31, 60]) {
      const total = totalXpForLevel(lv);
      const p = levelProgressOf(total);
      expect(p.level, `level ${lv}`).toBe(lv);
      expect(p.into).toBe(0);
    }
    expect(totalXpForLevel(0)).toBe(0);
    expect(totalXpForLevel(1)).toBe(7);
    expect(totalXpForLevel(2)).toBe(7 + 9);
  });

  it('非法 / 越界总经验收敛到合法区间；满级 next 为 0', () => {
    expect(levelProgressOf(-100).level).toBe(0);
    expect(levelProgressOf(Number.NaN).level).toBe(0);
    expect(levelProgressOf(Number.POSITIVE_INFINITY).level).toBe(0);
    const cap = levelProgressOf(totalXpForLevel(MAX_LEVEL));
    expect(cap.level).toBe(MAX_LEVEL);
    expect(cap.next).toBe(0);
    expect(cap.progress).toBe(0);
  });
});

describe('经验奖励表', () => {
  it('方块经验：矿石给经验，普通方块 0；表内数值与函数一致', () => {
    expect(blockXp('coal_ore')).toBe(1);
    expect(blockXp('iron_ore')).toBe(2);
    expect(blockXp('diamond_ore')).toBe(4);
    expect(blockXp('emerald_ore')).toBe(4);
    expect(blockXp('stone')).toBe(0);
    expect(blockXp('oak_log')).toBe(0);
    for (const [name, xp] of Object.entries(BLOCK_XP)) expect(blockXp(name)).toBe(xp);
  });

  it('生物经验：敌对高于被动，村民 / 商人为 0，未列出按敌对性兜底', () => {
    expect(mobXp('zombie')).toBe(5);
    expect(mobXp('snow_leopard')).toBe(8);
    expect(mobXp('vulture')).toBe(2);
    expect(mobXp('cow')).toBe(1);
    expect(mobXp('villager')).toBe(0);
    expect(mobXp('trader')).toBe(0);
    expect(mobXp('unknown_mob', true)).toBe(5);
    expect(mobXp('unknown_mob', false)).toBe(1);
    for (const [id, xp] of Object.entries(MOB_XP)) expect(mobXp(id)).toBe(xp);
    expect(FISHING_XP).toBe(2);
  });
});

describe('生存状态机经验接入', () => {
  it('addXp：累加总经验、升级时返回 true，并发出 experience:change 事件', () => {
    const { survival, events } = makeSurvival();
    const payloads: unknown[] = [];
    events.on('experience:change', (p) => payloads.push(p));

    expect(survival.level).toBe(0);
    expect(survival.addXp(4)).toBe(false);
    expect(survival.xp).toBe(4);
    expect(survival.level).toBe(0);
    expect(survival.levelProgress).toBeCloseTo(4 / 7, 6);

    // 4 + 3 = 7：从 0 级升到 1 级
    expect(survival.addXp(3)).toBe(true);
    expect(survival.level).toBe(1);
    expect(survival.xp).toBe(7);
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).toMatchObject({ xp: 7, level: 1, gained: 3, leveledUp: true });
    expect(survival.xpToNext).toBe(xpToNextLevel(1));
  });

  it('addXp：创造模式 / 死亡 / 非正数 / 非有限数一律不入账、不发事件', () => {
    const { survival, events } = makeSurvival();
    const payloads: unknown[] = [];
    events.on('experience:change', (p) => payloads.push(p));

    expect(survival.addXp(0)).toBe(false);
    expect(survival.addXp(-5)).toBe(false);
    expect(survival.addXp(Number.NaN)).toBe(false);
    expect(survival.addXp(Number.POSITIVE_INFINITY)).toBe(false);
    expect(survival.xp).toBe(0);

    survival.mode = 'creative';
    expect(survival.addXp(10)).toBe(false);
    expect(survival.xp).toBe(0);

    survival.mode = 'survival';
    survival.dead = true;
    expect(survival.addXp(10)).toBe(false);
    expect(survival.xp).toBe(0);
    expect(payloads).toHaveLength(0);
  });

  it('总经验封顶在 MAX_LEVEL 对应值', () => {
    const { survival } = makeSurvival();
    const cap = totalXpForLevel(MAX_LEVEL);
    survival.addXp(cap + 999);
    expect(survival.xp).toBe(cap);
    expect(survival.level).toBe(MAX_LEVEL);
    expect(survival.addXp(10)).toBe(false);
    expect(survival.xp).toBe(cap);
  });

  it('存档往返：xp 随 survival.serialize / restore 保留；旧档缺省为 0', () => {
    const { survival } = makeSurvival();
    survival.addXp(42);
    const saved = survival.serialize();
    expect(saved.xp).toBe(42);

    const { survival: fresh } = makeSurvival();
    fresh.restore(saved);
    expect(fresh.xp).toBe(42);
    expect(fresh.level).toBe(levelProgressOf(42).level);

    // 旧档没有 xp 字段：按 0 恢复
    const legacy = { ...saved } as Partial<typeof saved>;
    delete legacy.xp;
    const { survival: old } = makeSurvival();
    old.restore(legacy);
    expect(old.xp).toBe(0);
    expect(old.level).toBe(0);

    // 越界 / 非法值收敛
    const { survival: weird } = makeSurvival();
    weird.restore({ xp: -50 });
    expect(weird.xp).toBe(0);
    weird.restore({ xp: 1e12 });
    expect(weird.xp).toBe(totalXpForLevel(MAX_LEVEL));
  });

  it('validateSave：xp 为可选整数字段，非法值拒收', () => {
    const base = {
      version: 3 as const,
      palette: ['stone'],
      seed: 1,
      mode: 'survival' as const,
      edits: [] as [string, number][],
      player: { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, fly: false },
      survival: {
        health: 20,
        hunger: 20,
        saturation: 20,
        warmth: 0,
        breath: 15,
        inventory: [] as [string, number][],
        spawn: { x: 0, y: 64, z: 0 },
      },
      dayTime: 0.3,
      hotbar: Array.from({ length: 9 }, () => null),
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      savedAt: 1,
    };
    expect(validateSave(base)).toBe(true);
    expect(validateSave({ ...base, survival: { ...base.survival, xp: 42 } })).toBe(true);
    expect(validateSave({ ...base, survival: { ...base.survival, xp: 0 } })).toBe(true);
    expect(validateSave({ ...base, survival: { ...base.survival, xp: -1 } })).toBe(false);
    expect(validateSave({ ...base, survival: { ...base.survival, xp: 1.5 } })).toBe(false);
    expect(validateSave({ ...base, survival: { ...base.survival, xp: 1e12 } })).toBe(false);
    expect(normalizeSave({ ...base, survival: { ...base.survival, xp: 42 } })?.survival.xp).toBe(42);
  });
});
