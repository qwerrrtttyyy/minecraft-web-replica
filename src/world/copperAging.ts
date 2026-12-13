/**
 * 铜的氧化与涂蜡（纯逻辑层，不依赖 World / DOM / three.js）。
 *
 * 铜块暴露在空气中会随时间氧化：铜块 → 斑驳铜块 → 锈蚀铜块 → 氧化铜块；
 * 切制铜走同样的四阶段。涂蜡（蜂巢合成）后停止氧化，蜡层本身也可以再被刮掉。
 * 随机刻由 `Botany` 调度：每次采样命中铜材时按概率推进一格，雨天加速。
 */

/** 完整铜块的四个氧化阶段（索引即阶段序号） */
export const COPPER_FULL_STAGES = ['copper_block', 'exposed_copper', 'weathered_copper', 'oxidized_copper'] as const;

/** 切制铜的四个氧化阶段 */
export const COPPER_CUT_STAGES = [
  'cut_copper',
  'exposed_cut_copper',
  'weathered_cut_copper',
  'oxidized_cut_copper',
] as const;

/** 全部可氧化铜材（两条四阶段链） */
export const COPPER_OXIDIZABLE: readonly string[] = [...COPPER_FULL_STAGES, ...COPPER_CUT_STAGES];

/** 阶段推进表：当前方块名 → 下一阶段；末级与涂蜡方块不在表中 */
const NEXT_STAGE: Readonly<Record<string, string>> = {
  copper_block: 'exposed_copper',
  exposed_copper: 'weathered_copper',
  weathered_copper: 'oxidized_copper',
  cut_copper: 'exposed_cut_copper',
  exposed_cut_copper: 'weathered_cut_copper',
  weathered_cut_copper: 'oxidized_cut_copper',
};

/** 未涂蜡铜材 → 下一个氧化阶段；末级 / 涂蜡 / 非铜材返回 null */
export function nextCopperStage(name: string): string | null {
  return NEXT_STAGE[name] ?? null;
}

/** 是否为可氧化的铜材（涂蜡方块不算） */
export function isOxidizableCopper(name: string): boolean {
  return name in NEXT_STAGE;
}

/** 铜材 → 对应涂蜡方块（仅完整铜块有涂蜡版本） */
export const COPPER_WAXED: Readonly<Record<string, string>> = {
  copper_block: 'waxed_copper_block',
  exposed_copper: 'waxed_exposed_copper',
  weathered_copper: 'waxed_weathered_copper',
  oxidized_copper: 'waxed_oxidized_copper',
};

/** 铜材的涂蜡版本名；非完整铜块返回 null */
export function waxedCopperOf(name: string): string | null {
  return COPPER_WAXED[name] ?? null;
}

/** 全部涂蜡方块名（COPPER_WAXED 的值集），判定不依赖字符串形态 */
const WAXED_COPPER_BLOCKS: ReadonlySet<string> = new Set(Object.values(COPPER_WAXED));

/** 是否为涂蜡铜材（涂蜡后不再氧化） */
export function isWaxedCopper(name: string): boolean {
  return WAXED_COPPER_BLOCKS.has(name);
}

/**
 * 每次随机刻的氧化概率。
 *
 * 0.05 是「暴露铜材在一次随机刻采样中被推进」的概率；Botany 每轮只采样玩家附近
 * 少量方块，因此实际观感是「几天后逐渐变绿」，而不是瞬间锈完。
 */
export const COPPER_OXIDATION_CHANCE = 0.05;

/** 雨天氧化加速倍率（雨水把铜绿反应往前推） */
export const COPPER_RAIN_CHANCE_MULT = 2;

/** 按天气换算后的单次氧化概率 */
export function copperOxidationChance(weather: string): number {
  const w = weather.toLowerCase();
  return w === 'rain' || w === 'storm' ? COPPER_OXIDATION_CHANCE * COPPER_RAIN_CHANCE_MULT : COPPER_OXIDATION_CHANCE;
}

/** 六个面方向（与世界坐标一致，供暴露判定复用） */
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * 铜材是否暴露在空气中：六邻至少一格为空气（id 0）。
 * 被实心方块或水完全包住的铜材不氧化——这也是「涂蜡 / 埋进墙里」的实际差别。
 */
export function copperExposedToAir(
  getBlock: (x: number, y: number, z: number) => number,
  x: number,
  y: number,
  z: number,
): boolean {
  for (const [dx, dy, dz] of DIRS) {
    if (getBlock(x + dx, y + dy, z + dz) === 0) return true;
  }
  return false;
}

export interface CopperOxidationInput {
  /** 当前方块名 */
  name: string;
  /** 随机数回调（0~1） */
  rng: () => number;
  /** 当前天气（rain / storm 时加速） */
  weather: string;
  /** 是否暴露在空气中 */
  exposed: boolean;
}

/**
 * 随机刻推进：命中则返回下一阶段方块名，否则返回 null。
 * 纯函数：不写世界，调用方（Botany）负责 setBlock 与事件。
 */
export function tickCopperOxidation(input: CopperOxidationInput): string | null {
  const next = nextCopperStage(input.name);
  if (!next || !input.exposed) return null;
  if (input.rng() >= copperOxidationChance(input.weather)) return null;
  return next;
}
