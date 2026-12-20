/**
 * 经验与等级（基础体验还原工程 第二轮，纯逻辑层）。
 *
 * 口径对齐 Java 版经验曲线：
 * - 0~15 级：每级需要 2L + 7 点；
 * - 16~30 级：每级需要 5L - 38 点；
 * - 31 级以上：每级需要 9L - 158 点。
 *
 * 总经验 `totalXp` 是唯一真源（存档只存它），等级 / 进度条都由它推导，
 * 避免「等级 + 当前进度」两份状态漂移。纯数据模块，不依赖 DOM / three.js。
 */

/** 等级上限（防止异常大数值把推导循环拖死；正常游玩远达不到） */
export const MAX_LEVEL = 1000;

/** 从 level 升到 level+1 所需经验 */
export function xpToNextLevel(level: number): number {
  const l = Math.max(0, Math.floor(level));
  if (l <= 15) return 2 * l + 7;
  if (l <= 30) return 5 * l - 38;
  return 9 * l - 158;
}

export interface LevelProgress {
  level: number;
  /** 当前等级内已积累的经验 */
  into: number;
  /** 升到下一级所需经验（满级为 0） */
  next: number;
  /** 当前等级进度 0~1 */
  progress: number;
}

/** 总经验 → 等级 / 当前进度 / 下一级需求 */
export function levelProgressOf(totalXp: number): LevelProgress {
  let xp = Math.max(0, Math.floor(Number.isFinite(totalXp) ? totalXp : 0));
  let level = 0;
  while (level < MAX_LEVEL) {
    const need = xpToNextLevel(level);
    if (xp < need) {
      return { level, into: xp, next: need, progress: need > 0 ? xp / need : 0 };
    }
    xp -= need;
    level++;
  }
  return { level: MAX_LEVEL, into: 0, next: 0, progress: 0 };
}

/** 达到某一等级所需的总经验（测试与展示用） */
export function totalXpForLevel(level: number): number {
  let total = 0;
  const l = Math.max(0, Math.min(MAX_LEVEL, Math.floor(level)));
  for (let i = 0; i < l; i++) total += xpToNextLevel(i);
  return total;
}

/**
 * 方块经验奖励表：对齐原版「只有部分矿石给经验」，铁 / 金 / 铜等原矿不给。
 * 键是方块注册名，未列出的方块返回 0。
 */
export const BLOCK_XP: Readonly<Record<string, number>> = {
  coal_ore: 1,
  copper_ore: 1,
  malachite_ore: 1,
  tin_ore: 1,
  iron_ore: 2,
  lapis_ore: 2,
  silver_ore: 2,
  gold_ore: 3,
  redstone_ore: 3,
  diamond_ore: 4,
  emerald_ore: 4,
  amethyst_ore: 2,
};

/** 生物经验奖励表：键是 EntityType id；未列出时敌对 5 / 被动 1 */
export const MOB_XP: Readonly<Record<string, number>> = {
  zombie: 5,
  skeleton: 5,
  creeper: 5,
  spider: 5,
  scorpion: 5,
  snow_leopard: 8,
  golden_eagle: 8,
  bison: 2,
  elk: 2,
  cow: 1,
  sheep: 1,
  pig: 1,
  chicken: 1,
  rabbit: 1,
  horse: 1,
  alpaca: 1,
  fox: 1,
  cod: 1,
  salmon: 1,
  tropical_fish: 1,
  pufferfish: 1,
  crab: 1,
  parrot: 1,
  vulture: 2,
  bee: 1,
  squid: 1,
  villager: 0,
  trader: 0,
};

/** 钓鱼收竿的经验奖励（原版 1~6，这里取确定值 2，避免为经验再引入随机源） */
export const FISHING_XP = 2;

export function blockXp(blockName: string): number {
  return BLOCK_XP[blockName] ?? 0;
}

export function mobXp(typeId: string, hostile = false): number {
  const listed = MOB_XP[typeId];
  if (listed !== undefined) return listed;
  return hostile ? 5 : 1;
}
