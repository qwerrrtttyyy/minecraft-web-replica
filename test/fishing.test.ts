/**
 * 基础体验还原工程 第二轮：钓鱼纯逻辑回归。
 *
 * 覆盖：物品与配方登记、战利品表权重 / 边界 / 数量、等待时长范围与确定性、
 * 状态机（抛竿 → 咬钩 → 收竿 / 提前拉回 / 窗口过期跑掉）与经验常量一致。
 */

import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/types';
import { matchRecipe, recipeFits } from '../src/player/crafting';
import { FISHING_XP as XP_FROM_EXPERIENCE } from '../src/player/experience';
import {
  FISHING_BITE_WINDOW,
  FISHING_LOOT,
  FISHING_LOOT_TOTAL,
  FISHING_ROD,
  FISHING_WAIT_MAX,
  FISHING_WAIT_MIN,
  FISHING_XP,
  Fishing,
  fishingWaitSeconds,
  rollFishingLoot,
} from '../src/player/fishing';
import { ITEMS } from '../src/player/survival';

describe('钓鱼竿物品与配方', () => {
  it('ITEMS 登记 fishing_rod，使用独立图集贴图', () => {
    expect(ITEMS.fishing_rod).toBeDefined();
    expect(ITEMS.fishing_rod.label).toBe('钓鱼竿');
    expect(ITEMS.fishing_rod.tile).toBe('fishing_rod');
    expect(FISHING_ROD).toBe('fishing_rod');
  });

  it('木棍 + 线合成钓鱼竿（3×3 工作台）', () => {
    // 配方 pattern: ['  S', ' ST', 'T S']，S=string，T=stick
    const grid = [null, null, 'item:string', null, 'item:string', 'item:stick', 'item:stick', null, 'item:string'];
    const hit = matchRecipe(grid, 3);
    expect(hit).not.toBeNull();
    expect(hit!.recipe.id).toBe('fishing_rod');
    expect(hit!.result.material).toBe('item:fishing_rod');
    expect(hit!.result.count).toBe(1);
    expect(recipeFits(hit!.recipe, 3)).toBe(true);
    expect(recipeFits(hit!.recipe, 2)).toBe(false);
    expect(matchRecipe(['item:string', 'item:stick', null, null], 2)).toBeNull();
  });
});

describe('战利品表与等待时长', () => {
  it('权重表总和与各条目一致，抽取覆盖全部条目', () => {
    expect(FISHING_LOOT_TOTAL).toBe(FISHING_LOOT.reduce((s, e) => s + e.weight, 0));
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) seen.add(rollFishingLoot(i / 1000, 0).item);
    for (const entry of FISHING_LOOT) expect(seen.has(entry.item), entry.item).toBe(true);
  });

  it('边界 roll：0 命中首项，1 附近命中末项，越界输入被钳制', () => {
    expect(rollFishingLoot(0, 0)).toEqual({ item: 'cod', count: 1 });
    expect(rollFishingLoot(0.5999, 0)).toEqual({ item: 'cod', count: 1 });
    expect(rollFishingLoot(0.6, 0)).toEqual({ item: 'salmon', count: 1 });
    expect(rollFishingLoot(0.99, 0)).toEqual({ item: 'diamond', count: 1 });
    expect(rollFishingLoot(1, 0)).toEqual(rollFishingLoot(0.999999, 0));
    expect(rollFishingLoot(-1, 0)).toEqual(rollFishingLoot(0, 0));
    expect(rollFishingLoot(5, 0)).toEqual(rollFishingLoot(0.999999, 0));
  });

  it('数量抽取：固定 1 个的条目不受 countRoll 影响；stick 1~2 随 countRoll 变化', () => {
    // stick 区间 [0.9, 0.95)
    expect(rollFishingLoot(0.9, 0)).toEqual({ item: 'stick', count: 1 });
    expect(rollFishingLoot(0.9, 0.999)).toEqual({ item: 'stick', count: 2 });
    expect(rollFishingLoot(0, 0.999)).toEqual({ item: 'cod', count: 1 });
  });

  it('等待时长落在 [FISHING_WAIT_MIN, FISHING_WAIT_MAX)，同一 rng 结果确定', () => {
    const a = fishingWaitSeconds(() => 0);
    const b = fishingWaitSeconds(() => 0.999999);
    expect(a).toBe(FISHING_WAIT_MIN);
    expect(b).toBeGreaterThan(FISHING_WAIT_MIN);
    expect(b).toBeLessThanOrEqual(FISHING_WAIT_MAX);
    const r1 = mulberry32(123);
    const r2 = mulberry32(123);
    expect(fishingWaitSeconds(r1)).toBe(fishingWaitSeconds(r2));
  });
});

describe('Fishing 状态机', () => {
  it('idle → 抛竿 cast → 到点 bite → 收竿 caught，战利品与 rng 确定性一致', () => {
    const f = new Fishing();
    expect(f.phase).toBe('idle');
    expect(f.active).toBe(false);
    expect(f.tick(1)).toEqual({ kind: 'none' });

    const cast = f.press(() => 0.25);
    expect(cast.kind).toBe('cast');
    if (cast.kind === 'cast') {
      expect(cast.wait).toBeCloseTo(FISHING_WAIT_MIN + 0.25 * (FISHING_WAIT_MAX - FISHING_WAIT_MIN), 6);
    }
    expect(f.phase).toBe('cast');
    expect(f.active).toBe(true);

    // 还没到点：保持 cast
    expect(f.tick(1)).toEqual({ kind: 'none' });
    expect(f.phase).toBe('cast');
    // 到点进入 bite，窗口重置
    const bite = f.tick(10);
    expect(bite).toEqual({ kind: 'bite' });
    expect(f.phase).toBe('bite');
    expect(f.timer).toBeCloseTo(FISHING_BITE_WINDOW, 6);

    // 窗口内收竿：按 rng 抽战利品
    const caught = f.press(() => 0);
    expect(caught).toEqual({ kind: 'caught', item: 'cod', count: 1 });
    expect(f.phase).toBe('idle');
    expect(f.timer).toBe(0);
  });

  it('等待期间再点一次 = 提前收竿（reel），不产出', () => {
    const f = new Fishing();
    expect(f.press(() => 0.5).kind).toBe('cast');
    const reel = f.press(() => 0.5);
    expect(reel).toEqual({ kind: 'reel' });
    expect(f.phase).toBe('idle');
  });

  it('咬钩窗口过期 = 鱼跑掉（escape）并回到 idle', () => {
    const f = new Fishing();
    f.press(() => 0);
    expect(f.tick(100)).toEqual({ kind: 'bite' });
    expect(f.phase).toBe('bite');
    // 窗口内尚未过期
    expect(f.tick(FISHING_BITE_WINDOW / 2)).toEqual({ kind: 'none' });
    expect(f.phase).toBe('bite');
    // 超窗
    expect(f.tick(FISHING_BITE_WINDOW)).toEqual({ kind: 'escape' });
    expect(f.phase).toBe('idle');
  });

  it('reset 随时回到 idle；非正 dt 不推进', () => {
    const f = new Fishing();
    f.press(() => 0.5);
    expect(f.tick(0)).toEqual({ kind: 'none' });
    expect(f.tick(-5)).toEqual({ kind: 'none' });
    expect(f.phase).toBe('cast');
    f.reset();
    expect(f.phase).toBe('idle');
    expect(f.timer).toBe(0);
  });

  it('钓鱼经验常量与 experience.ts 单一真源一致', () => {
    expect(FISHING_XP).toBe(XP_FROM_EXPERIENCE);
    expect(FISHING_XP).toBeGreaterThan(0);
  });
});
