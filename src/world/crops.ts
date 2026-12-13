/**
 * 农作物物种表（1.6.8-alpha.2「原版体验还原工程」PR-4）。
 *
 * 纯数据：把「苗期 → 成熟」两阶段作物的光照门槛 / 生长概率集中一处，
 * Botany 按方块名解析成 id 表后统一驱动，新增作物只需往这里加一行。
 * 与既有小麦三阶段实现并存，不改小麦行为。
 */

export interface CropSpecies {
  /** 苗期方块名（玩家种下的那一格） */
  seedling: string;
  /** 成熟方块名（可收获） */
  mature: string;
  /** 最低生长光照（与 tickWheat 同口径，0~15 折算后比较） */
  light: number;
  /** 每次随机刻的生长概率（缩放前基准值） */
  chance: number;
}

export const CROP_SPECIES: readonly CropSpecies[] = [
  { seedling: 'carrot_seedling', mature: 'carrot', light: 9, chance: 0.24 },
  { seedling: 'potato_seedling', mature: 'potato', light: 9, chance: 0.2 },
  { seedling: 'beetroot_seedling', mature: 'beetroot', light: 9, chance: 0.18 },
];

/** 瓜类：藤 + 果（与南瓜同构，但独立藤种，避免与南瓜共用同一串 id） */
export const MELON_STEM_BLOCK = 'melon_stem';
export const MELON_BLOCK = 'melon';

/** 成熟作物 / 瓜的收获物（物品名），供提示与图鉴复用 */
export const CROP_PRODUCE = {
  carrot: 'carrot',
  potato: 'potato',
  beetroot: 'beetroot',
  beetrootSeeds: 'beetroot_seeds',
  melonSlice: 'melon_slice',
  melonSeeds: 'melon_seeds',
} as const;
