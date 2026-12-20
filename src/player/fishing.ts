/**
 * 钓鱼（纯逻辑层，不依赖 three.js / DOM / World）。
 *
 * 状态机：`idle` → 右键抛竿 `cast`（等待咬钩）→ 到点 `bite`（收竿窗口）→
 * 窗口内收竿 `caught`（结算战利品），窗口过期鱼跑掉回到 `idle`；
 * 等待期间再点一次收竿则提前拉回（`reel`），不产出。
 *
 * 随机源由调用方注入（`rng: () => number`，项目硬规则禁止新增 Math.random），
 * 等待时长与战利品表都按 rng 确定性抽取，便于单测。
 */

/** 钓鱼竿物品名 */
export const FISHING_ROD = 'fishing_rod';

/** 抛竿后等待咬钩的时长范围（秒） */
export const FISHING_WAIT_MIN = 2;
export const FISHING_WAIT_MAX = 6;
/** 咬钩后的收竿窗口（秒） */
export const FISHING_BITE_WINDOW = 1.5;

import { FISHING_XP } from './experience';

/** 每次成功钓鱼获得的经验点（单一真源在 experience.ts） */
export { FISHING_XP };

export type FishingPhase = 'idle' | 'cast' | 'bite';

/** 战利品表：权重按顺序累加，`roll ∈ [0,1)` 命中其中一项 */
export interface FishingLootEntry {
  item: string;
  min: number;
  max: number;
  weight: number;
}

export const FISHING_LOOT: FishingLootEntry[] = [
  { item: 'cod', min: 1, max: 1, weight: 60 },
  { item: 'salmon', min: 1, max: 1, weight: 25 },
  { item: 'leather', min: 1, max: 1, weight: 5 },
  { item: 'stick', min: 1, max: 2, weight: 5 },
  { item: 'iron_ingot', min: 1, max: 1, weight: 3 },
  { item: 'diamond', min: 1, max: 1, weight: 2 },
];

/** 战利品总权重 */
export const FISHING_LOOT_TOTAL = FISHING_LOOT.reduce((sum, e) => sum + e.weight, 0);

/** 按 `roll ∈ [0,1)` 抽取战利品（纯函数，便于测试边界） */
export function rollFishingLoot(roll: number, countRoll: number): { item: string; count: number } {
  let r = Math.min(Math.max(roll, 0), 0.999999) * FISHING_LOOT_TOTAL;
  let hit = FISHING_LOOT[FISHING_LOOT.length - 1];
  for (const entry of FISHING_LOOT) {
    if (r < entry.weight) {
      hit = entry;
      break;
    }
    r -= entry.weight;
  }
  const span = hit.max - hit.min + 1;
  const count = hit.min + Math.min(span - 1, Math.floor(Math.min(Math.max(countRoll, 0), 0.999999) * span));
  return { item: hit.item, count };
}

/** 等待咬钩时长：rng 注入，区间 [FISHING_WAIT_MIN, FISHING_WAIT_MAX) */
export function fishingWaitSeconds(rng: () => number): number {
  return FISHING_WAIT_MIN + Math.min(Math.max(rng(), 0), 0.999999) * (FISHING_WAIT_MAX - FISHING_WAIT_MIN);
}

/** 收竿 / 抛竿的结果类型 */
export type FishingResult =
  | { kind: 'none' }
  | { kind: 'cast'; wait: number }
  | { kind: 'reel' }
  | { kind: 'bite' }
  | { kind: 'escape' }
  | { kind: 'caught'; item: string; count: number };

export class Fishing {
  phase: FishingPhase = 'idle';
  /** 当前阶段剩余秒数（cast: 距咬钩；bite: 收竿窗口剩余） */
  timer = 0;

  /** 右键：idle → 抛竿；cast → 提前收竿；bite → 成功收竿 */
  press(rng: () => number): FishingResult {
    if (this.phase === 'idle') {
      const wait = fishingWaitSeconds(rng);
      this.phase = 'cast';
      this.timer = wait;
      return { kind: 'cast', wait };
    }
    if (this.phase === 'cast') {
      this.reset();
      return { kind: 'reel' };
    }
    // bite：在收竿窗口内 → 结算战利品
    const loot = rollFishingLoot(rng(), rng());
    this.reset();
    return { kind: 'caught', item: loot.item, count: loot.count };
  }

  /** 推进计时：cast 到点进入 bite，bite 窗口过期则鱼跑掉 */
  tick(dt: number): FishingResult {
    if (this.phase === 'idle' || dt <= 0) return { kind: 'none' };
    this.timer -= dt;
    if (this.timer > 0) return { kind: 'none' };
    if (this.phase === 'cast') {
      this.phase = 'bite';
      this.timer = FISHING_BITE_WINDOW;
      return { kind: 'bite' };
    }
    this.reset();
    return { kind: 'escape' };
  }

  /** 收竿 / 切换物品 / 死亡等打断 */
  reset(): void {
    this.phase = 'idle';
    this.timer = 0;
  }

  get active(): boolean {
    return this.phase !== 'idle';
  }
}
