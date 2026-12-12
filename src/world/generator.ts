import { type BlockId, CHUNK_SIZE, clamp, lerp, mulberry32, SEA_LEVEL, smoothstep, WORLD_HEIGHT } from '../core/types';
import { villageHash } from '../core/village';
import { Noise } from './noise';
import {
  buildLamp,
  buildStructure,
  buildWell,
  DUNGEON_PALETTE,
  MINE_PALETTE,
  OCEAN_RUINS_PALETTE,
  paletteFor,
  rotateStructure,
  SHIPWRECK_PALETTE,
  STRUCTURE_BIOMES,
  STRUCTURE_BLOCK_NAMES,
  STRUCTURE_CELL,
  STRUCTURE_CHANCE,
  STRUCTURE_DEPTH,
  STRUCTURE_KINDS,
  STRUCTURE_SALT,
  type StructureTemplate,
  TROPIC_RUIN_PALETTE,
  VILLAGE,
  type VillageLayout,
  villageLayout,
  WASTELAND_RUIN_PALETTE,
} from './structures';
import { buildTree, type TreeSpecies } from './trees';
import { FLAT_GROUND, type TerrainMode, type WorldType } from './worldTypes';

/**
 * 生成器构造所需的「按名查 id」能力（BlockRegistry 的结构子集）。
 * Worker 内没有注册表实例，用纯数据表等价替代（见 blockIdSource）。
 */
export interface BlockIdSource {
  byNameGet(name: string): { readonly id: BlockId } | undefined;
}

/** 纯数据 id 表 → BlockIdSource：供 Worker 复刻 DefaultGenerator 使用 */
export function blockIdSource(ids: Record<string, BlockId>): BlockIdSource {
  return {
    byNameGet(name) {
      const id = ids[name];
      return id === undefined ? undefined : { id };
    },
  };
}

/**
 * 世界生成器接口（扩展点：CraftAPI.setGenerator 可整体替换地形算法）。
 * biomeAt / columnInfo 为可选能力，自定义生成器可不实现。
 */
export interface IWorldGenerator {
  readonly seed: number;
  /** 世界类型（可选能力；超平坦世界出生点与地形高度有特殊处理） */
  readonly worldType?: WorldType;
  generateChunk(cx: number, cz: number, data: Uint16Array): void;
  surfaceHeight(x: number, z: number): number;
  biomeAt?(x: number, z: number): BiomeId;
  columnInfo?(x: number, z: number): ColumnInfo;
  /** 候选格是否成村（实体侧复用同一判定，保证村民与地形一致）；可选能力 */
  villageAt?(gx: number, gz: number): VillageLayout | null;
}

export type BiomeId =
  | 'ocean'
  | 'beach'
  | 'desert'
  | 'plains'
  | 'forest'
  | 'taiga'
  | 'alpine'
  | 'mesa'
  | 'swamp'
  | 'savanna'
  | 'cherry'
  // 11 → 19 群系扩展：仅在末尾追加，既有 11 项顺序不动（存档 / 诊断按字符串记录 biome 名）
  | 'jungle'
  | 'snowy_tundra'
  | 'mushroom_grove'
  | 'bamboo_grove'
  | 'dark_forest'
  | 'birch_forest'
  | 'snowy_taiga'
  | 'flower_forest'
  // 1.6.1-alpha.1 极寒内容：冰川群系（末尾追加，既有 19 项顺序不动）
  | 'glacier'
  // 1.6.2-alpha.1 深邃之海：4 个海洋群系（末尾追加，既有 20 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'deep_ocean'
  | 'coral_reef'
  | 'kelp_forest'
  // 1.6.4 热带风光：3 个热带群系（末尾追加，既有 24 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'frozen_ocean'
  | 'palm_beach'
  | 'mangrove'
  // 1.6.5 荒芜的大陆：3 个荒芜群系（末尾追加，既有 27 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'volcano'
  | 'wasteland'
  | 'dead_forest'
  | 'salt_flat'
  // 1.6.6 沙漠与绿洲：2 个沙漠群系（末尾追加，既有 30 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'desert_dunes'
  | 'oasis'
  // 山地之王：雪峰群系（末尾追加，既有 32 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'snowpeak'
  // 遥远的地平线：远山脊 / 礁屿群岛（末尾追加，既有 33 项顺序不动）
  | 'distant_ridge'
  | 'skerry';

/** 地表一列的自然属性（不依赖区块是否已生成） */
export interface ColumnInfo {
  x: number;
  z: number;
  /** 地形高度（不含水、树、玩家建筑） */
  height: number;
  biome: BiomeId;
  /** 0~1，温度 */
  temperature: number;
  /** 0~1，湿度 */
  humidity: number;
  /** 0 平坦 ~ 1 陡峭 */
  slope: number;
}

/** 可调地形参数：构造时传入可整体换风格，也可做「平坦世界」等预设 */
export interface TerrainOptions {
  /** 域扭曲强度，打散值噪声的轴对齐方格感 */
  warp: number;
  baseHeight: number;
  continentAmp: number;
  hillAmp: number;
  mountainLift: number;
  mountainRidgeAmp: number;
  riverDepth: number;
  /** 出生点最低地形高出海平面的格数（平滑衰减，保证任意种子都能落在陆地） */
  spawnUplift: number;
  spawnRadius: number;
  /** 各群系每 6×6 格生成一棵树的概率 */
  treeDensity: Partial<Record<BiomeId, number>>;
  /** 矿脉数量倍率，0 可关闭矿物 */
  oreRichness: number;
  /** 3D 密度场地形：在近地表叠加体积雕刻与陡坡岩檐（densityTerrain 为旧版别名） */
  densityTerrain?: boolean;
  /** 世界类型：默认 / 超平坦（旧档缺省 default） */
  worldType?: WorldType;
  /** 地形生成方式：经典高度场 / 3D 密度场（仅默认世界生效） */
  terrainMode?: TerrainMode;
}

export const DEFAULT_TERRAIN: TerrainOptions = {
  warp: 26,
  baseHeight: 32,
  continentAmp: 19,
  hillAmp: 8,
  mountainLift: 16,
  mountainRidgeAmp: 27,
  riverDepth: 7,
  spawnUplift: 3,
  spawnRadius: 82,
  treeDensity: {
    plains: 0.08,
    forest: 0.42,
    taiga: 0.34,
    alpine: 0.05,
    mesa: 0,
    swamp: 0.1,
    savanna: 0.06,
    cherry: 0.3,
    // 11 → 19 群系扩展：雪原 / 竹林无乔木，其余按设计表逐群系给值
    jungle: 0.38,
    snowy_tundra: 0,
    mushroom_grove: 0.18,
    bamboo_grove: 0,
    dark_forest: 0.45,
    birch_forest: 0.4,
    snowy_taiga: 0.3,
    flower_forest: 0.16,
    glacier: 0,
    // 深邃之海：4 个海洋群系均无乔木
    deep_ocean: 0,
    coral_reef: 0,
    kelp_forest: 0,
    frozen_ocean: 0,
    // 热带风光：棕榈岛滩疏林、红树林密冠、火山岛无乔木
    palm_beach: 0.12,
    mangrove: 0.28,
    volcano: 0,
    // 荒芜的大陆：枯木林疏植枯木，荒原 / 盐碱滩无乔木
    wasteland: 0,
    dead_forest: 0.22,
    salt_flat: 0,
    // 沙漠与绿洲：沙丘无乔木，绿洲疏植绿洲棕榈
    desert_dunes: 0,
    oasis: 0.14,
    // 山地之王：雪峰无乔木（山巅只有霜岩与冰晶）
    snowpeak: 0,
    // 遥远的地平线：远山脊稀疏云杉、礁屿无乔木
    distant_ridge: 0.15,
    skerry: 0,
  },
  oreRichness: 1,
  densityTerrain: false,
  worldType: 'default',
  terrainMode: 'heightfield',
};

/**
 * 生成阶段：generateChunk 严格按此顺序执行。
 * 顺序本身是契约——矿石只替换石头，树木先于花草，装饰不能覆盖树冠；
 * 静态结构最后写入，地板 / 墙壁会盖掉先前的花草与树叶。
 */
export const TERRAIN_STAGES = ['columns', 'ores', 'trees', 'decorate', 'structures'] as const;
export type TerrainStage = (typeof TERRAIN_STAGES)[number];

/** 单个生成阶段的执行器：改写列数据，runStage 只负责按世界类型查表调度，无 per-type if。 */
export type StageRunner = (this: DefaultGenerator, ctx: GenContext, data: Uint16Array) => void;

/**
 * 群系配置表：地表 / 填充 / 装饰 / 浅滩黏土 / 仙人掌 / 甘蔗收进一张表，
 * 柱状生成与装饰阶段只读这张表，新增群系或地表方块不再散落在 if 分支里。
 */
export interface BiomeProfile {
  /** 地表方块名 */
  surface: string;
  /** 地表下 3 层方块名 */
  filler: string;
  /** 地表装饰权重（每列命中概率 = 权重之和） */
  plants: readonly { name: string; weight: number }[];
  /** 浅水海床生成黏土的概率（0 关闭） */
  clayChance: number;
  /** 沙漠每列生成仙人掌的概率（0 关闭） */
  cactusChance: number;
  /** 临水浅岸生成甘蔗的概率（0 关闭） */
  caneChance: number;
  /** 树种权重（缺省不生成树；是否生成仍由 treeDensity 决定） */
  trees?: readonly { species: TreeSpecies; weight: number }[];
  /** 水下植物（海草 / 海带 / 海葵 / 红藻）权重 */
  waterPlants?: readonly { name: string; weight: number }[];
  /** 水下植物命中概率（0 关闭） */
  waterPlantChance?: number;
  /** 浅水水面漂浮植物权重（睡莲 / 浮萍），为空时回退到睡莲 */
  floaters?: readonly { name: string; weight: number }[];
  /** 浅水水面生成漂浮植物的概率（0 关闭） */
  lilyChance?: number;
  /**
   * 花圃：以六格网格点为圆心成片生成花卉。
   * 一片花圃以同一花色为主，偶有混色，视觉效果比逐列随机更像「花海」。
   */
  flowerBeds?: {
    chance: number;
    radius: number;
    plants: readonly { name: string; weight: number }[];
  };
  /** 地下弱光植物权重（荧光苔 / 月光花 / 荧光蕨） */
  cavePlants?: readonly { name: string; weight: number }[];
  /** 地下弱光植物每列命中概率（0 关闭） */
  caveChance?: number;
  /** 地表生成南瓜的概率（0 关闭） */
  pumpkinChance?: number;
  /**
   * 层状填充方块（恶地彩色陶瓦）：按深度循环分层，替代 filler / stone；
   * 缺省走普通「石头 + 3 层 filler」地层。
   */
  strata?: readonly string[];
  /**
   * 珊瑚簇：暖海珊瑚礁在海底成小簇生成珊瑚块（1~2 层，颜色由列哈希挑）。
   * 先于水生植物落格：植物只在仍是水面的格子放置。
   */
  coralPatch?: {
    chance: number;
    blocks: readonly string[];
  };
  /** 浅滩贴面替换：珊瑚礁浅海床撒贝砂（与浅滩黏土同一条路径） */
  shallowPatch?: {
    chance: number;
    name: string;
  };
}

/** 深邃之海：4 个海洋细分群系。浅滩黏土等「海洋级共享规则」用这张小表判断 */
export const MARINE_BIOMES: readonly BiomeId[] = ['deep_ocean', 'coral_reef', 'kelp_forest', 'frozen_ocean'];

export const BIOME_PROFILES: Readonly<Record<BiomeId, BiomeProfile>> = {
  ocean: {
    surface: 'sand',
    filler: 'sand',
    plants: [],
    clayChance: 0.5,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'seagrass', weight: 0.35 },
      { name: 'kelp', weight: 0.2 },
      { name: 'red_algae', weight: 0.25 },
      { name: 'sea_anemone', weight: 0.2 },
    ],
    waterPlantChance: 0.2,
    floaters: [
      { name: 'lily_pad', weight: 0.72 },
      { name: 'duckweed', weight: 0.28 },
    ],
    lilyChance: 0.035,
  },
  // 深邃之海：4 个海洋群系配置。珊瑚 / 发光藻等深海装饰在后续版本顺延补入 waterPlants。
  deep_ocean: {
    // 海沟：海泥海床、沟壁露出海沟石（陡坡露石对 deep_ocean 不生效，见 stageColumns 的 sandy）
    surface: 'deep_mud',
    filler: 'trench_stone',
    plants: [],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'glow_algae', weight: 1 },
      { name: 'seagrass', weight: 0.35 },
      { name: 'sea_urchin', weight: 0.25 },
      { name: 'starfish', weight: 0.2 },
    ],
    waterPlantChance: 0.08,
  },
  coral_reef: {
    surface: 'sand',
    filler: 'sand',
    plants: [],
    clayChance: 0.3,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'tube_coral_fan', weight: 1 },
      { name: 'brain_coral_fan', weight: 1 },
      { name: 'bubble_coral_fan', weight: 1 },
      { name: 'fire_coral_fan', weight: 1 },
      { name: 'horn_coral_fan', weight: 1 },
      { name: 'seagrass', weight: 0.6 },
      { name: 'starfish', weight: 0.3 },
      { name: 'sea_urchin', weight: 0.3 },
    ],
    waterPlantChance: 0.16,
    coralPatch: {
      chance: 0.08,
      blocks: ['tube_coral', 'brain_coral', 'bubble_coral', 'fire_coral', 'horn_coral'],
    },
    shallowPatch: { chance: 0.12, name: 'shell_sand' },
  },
  kelp_forest: {
    surface: 'sand',
    filler: 'sand',
    plants: [],
    clayChance: 0.2,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'kelp', weight: 0.72 },
      { name: 'tall_seagrass', weight: 0.45 },
      { name: 'seagrass', weight: 0.28 },
    ],
    waterPlantChance: 0.5,
  },
  frozen_ocean: {
    surface: 'gravel',
    filler: 'gravel',
    plants: [],
    clayChance: 0.15,
    cactusChance: 0,
    caneChance: 0,
    // 海面浮冰由 decorate 阶段低频噪声铺装（见 stageDecorate 的 floe 场）
  },
  beach: {
    surface: 'sand',
    filler: 'sand',
    // 沙滩本身不长花草，但临水处是甘蔗最自然的落脚点；海岸草与海石竹只成片点缀
    plants: [
      { name: 'beach_grass', weight: 0.02 },
      { name: 'sea_thrift', weight: 0.012 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.08,
    flowerBeds: {
      chance: 0.04,
      radius: 1,
      plants: [
        { name: 'sea_thrift', weight: 3 },
        { name: 'beach_grass', weight: 2 },
      ],
    },
  },
  desert: {
    surface: 'sand',
    filler: 'sand',
    // 沙石地层：沙层之下按深度间隔出现砂岩 / 切制砂岩 / 平滑砂岩，
    // 仍以沙为主，不改变地表外观与仙人掌生成规则。
    strata: ['sand', 'sandstone', 'sand', 'sand', 'cut_sandstone', 'sand', 'smooth_sandstone', 'sand'],
    plants: [
      { name: 'dead_bush', weight: 0.006 },
      { name: 'desert_marigold', weight: 0.004 },
      { name: 'yucca', weight: 0.0025 },
      { name: 'ghost_flower', weight: 0.0012 },
    ],
    clayChance: 0,
    cactusChance: 0.02,
    caneChance: 0,
    flowerBeds: {
      chance: 0.05,
      radius: 1,
      plants: [
        { name: 'desert_marigold', weight: 3 },
        { name: 'ghost_flower', weight: 1 },
      ],
    },
  },
  plains: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.05 },
      // v1.6.5 草原生态：银草铺底、草甸蓟与金菊点缀
      { name: 'silvergrass', weight: 0.06 },
      { name: 'meadow_thistle', weight: 0.01 },
      { name: 'goldenrod', weight: 0.012 },
      { name: 'poppy', weight: 0.012 },
      { name: 'dandelion', weight: 0.012 },
      { name: 'fern', weight: 0.006 },
      { name: 'azure_bluet', weight: 0.012 },
      { name: 'oxeye_daisy', weight: 0.012 },
      { name: 'cornflower', weight: 0.01 },
      { name: 'tulip_red', weight: 0.006 },
      { name: 'tulip_orange', weight: 0.005 },
      { name: 'tulip_white', weight: 0.005 },
      { name: 'tulip_pink', weight: 0.005 },
      { name: 'bluebell', weight: 0.006 },
      { name: 'allium', weight: 0.004 },
      { name: 'sunflower', weight: 0.004 },
      { name: 'lavender', weight: 0.012 },
      { name: 'buttercup', weight: 0.014 },
      { name: 'forget_me_not', weight: 0.012 },
      { name: 'marigold', weight: 0.008 },
      { name: 'violet', weight: 0.01 },
      { name: 'foxglove', weight: 0.003 },
      { name: 'hollyhock', weight: 0.003 },
      // v1.7.0：经济作物零星野化在平原
      { name: 'cotton_bush', weight: 0.0035 },
      { name: 'grape_vine', weight: 0.0025 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.025,
    trees: [{ species: 'oak', weight: 1 }],
    pumpkinChance: 0.0015,
    flowerBeds: {
      chance: 0.16,
      radius: 2,
      plants: [
        { name: 'lavender', weight: 3 },
        { name: 'buttercup', weight: 3 },
        { name: 'forget_me_not', weight: 2 },
        { name: 'violet', weight: 2 },
        { name: 'marigold', weight: 2 },
        { name: 'oxeye_daisy', weight: 2 },
        { name: 'cornflower', weight: 1 },
        { name: 'poppy', weight: 1 },
        { name: 'foxglove', weight: 1 },
      ],
    },
  },
  forest: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.06 },
      { name: 'poppy', weight: 0.01 },
      { name: 'dandelion', weight: 0.01 },
      { name: 'fern', weight: 0.01 },
      { name: 'tall_fern', weight: 0.012 },
      { name: 'lily_of_the_valley', weight: 0.012 },
      { name: 'bluebell', weight: 0.012 },
      { name: 'rose_bush', weight: 0.006 },
      { name: 'lilac', weight: 0.005 },
      { name: 'peony', weight: 0.005 },
      { name: 'red_mushroom', weight: 0.004 },
      { name: 'brown_mushroom', weight: 0.004 },
      { name: 'wood_anemone', weight: 0.008 },
      { name: 'wild_garlic', weight: 0.007 },
      { name: 'hyacinth', weight: 0.005 },
      { name: 'ivy', weight: 0.0015 },
      // v1.7.0：葡萄藤与兰花长在林下
      { name: 'grape_vine', weight: 0.0035 },
      { name: 'orchid', weight: 0.003 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.03,
    trees: [
      { species: 'oak', weight: 0.65 },
      { species: 'birch', weight: 0.35 },
    ],
    pumpkinChance: 0.001,
    flowerBeds: {
      chance: 0.14,
      radius: 2,
      plants: [
        { name: 'wood_anemone', weight: 3 },
        { name: 'bluebell', weight: 2 },
        { name: 'lily_of_the_valley', weight: 2 },
        { name: 'forget_me_not', weight: 2 },
        { name: 'wild_garlic', weight: 2 },
        { name: 'hyacinth', weight: 1 },
        { name: 'poppy', weight: 1 },
      ],
    },
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      // v1.7.0：发光虫菌是荧光火把的野外来源
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.06,
  },
  taiga: {
    surface: 'podzol',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.01 },
      { name: 'fern', weight: 0.025 },
      { name: 'tall_fern', weight: 0.03 },
      { name: 'poppy', weight: 0.004 },
      { name: 'lily_of_the_valley', weight: 0.004 },
      { name: 'red_mushroom', weight: 0.004 },
      { name: 'brown_mushroom', weight: 0.006 },
      { name: 'sweet_berry_bush', weight: 0.008 },
      { name: 'lingonberry_bush', weight: 0.01 },
      { name: 'snowdrop', weight: 0.006 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.02,
    trees: [{ species: 'spruce', weight: 1 }],
    flowerBeds: {
      chance: 0.1,
      radius: 2,
      plants: [
        { name: 'snowdrop', weight: 3 },
        { name: 'lingonberry_bush', weight: 2 },
        { name: 'fern', weight: 2 },
        { name: 'wild_garlic', weight: 1 },
      ],
    },
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      // v1.7.0：发光虫菌是荧光火把的野外来源
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.055,
  },
  alpine: {
    surface: 'snow',
    filler: 'dirt',
    plants: [
      { name: 'edelweiss', weight: 0.012 },
      { name: 'crocus', weight: 0.014 },
      { name: 'gentian', weight: 0.008 },
      { name: 'snow_lily', weight: 0.007 },
      { name: 'snowdrop', weight: 0.006 },
      // v1.7.0：山鼠尾草点缀高山草甸
      { name: 'sage', weight: 0.005 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
    flowerBeds: {
      chance: 0.2,
      radius: 2,
      plants: [
        { name: 'crocus', weight: 3 },
        { name: 'edelweiss', weight: 3 },
        { name: 'snow_lily', weight: 2 },
        { name: 'gentian', weight: 2 },
      ],
    },
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      // v1.7.0：发光虫菌是荧光火把的野外来源
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.055,
  },
  mesa: {
    surface: 'red_sand',
    filler: 'terracotta_orange',
    strata: ['terracotta_red', 'terracotta_orange', 'terracotta_yellow', 'terracotta_white', 'terracotta_blue'],
    plants: [{ name: 'dead_bush', weight: 0.01 }],
    clayChance: 0,
    cactusChance: 0.015,
    caneChance: 0,
  },
  swamp: {
    surface: 'mud',
    filler: 'mud',
    // 植物只用地形装饰允许出现在沼泽的名单（fern / 蘑菇因乔木与生态指示角色留出）
    plants: [
      { name: 'moss_carpet', weight: 0.05 },
      { name: 'tall_grass', weight: 0.03 },
      // v1.7.0：沼泽是稻与猪笼草的原生地
      { name: 'rice_plant', weight: 0.006 },
      { name: 'pitcher_plant', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.06,
    lilyChance: 0.03,
    floaters: [
      { name: 'lily_pad', weight: 0.7 },
      { name: 'duckweed', weight: 0.18 },
      { name: 'lotus', weight: 0.12 },
    ],
    trees: [{ species: 'oak', weight: 1 }],
  },
  savanna: {
    surface: 'dry_grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.05 },
      // v1.6.5 草原生态：干热草地上的银草 / 草甸蓟 / 金菊
      { name: 'silvergrass', weight: 0.04 },
      { name: 'meadow_thistle', weight: 0.008 },
      { name: 'goldenrod', weight: 0.008 },
      { name: 'dead_bush', weight: 0.004 },
      // v1.7.0：辣椒丛适应干热气候
      { name: 'chili_bush', weight: 0.0045 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'acacia', weight: 1 }],
  },
  cherry: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.03 },
      { name: 'moss_carpet', weight: 0.03 },
      { name: 'poppy', weight: 0.006 },
      { name: 'dandelion', weight: 0.006 },
      // v1.7.0：兰花开在樱花林下
      { name: 'orchid', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.02,
    trees: [{ species: 'cherry', weight: 1 }],
  },

  // ---------- 11 → 19 群系扩展 ----------
  // 前 7 项（jungle ~ snowy_taiga）全部复用已注册方块，仅靠表层 / 填充 / 植物 / 树种组合做区分；
  // 第 19 项 flower_forest 额外引入签名方块 bloom_cluster（id 189）与其专属 tile。
  jungle: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'bamboo', weight: 0.03 },
      { name: 'tall_fern', weight: 0.02 },
      { name: 'vine', weight: 0.012 },
      { name: 'fern', weight: 0.01 },
      { name: 'moss_carpet', weight: 0.02 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.03,
    trees: [{ species: 'oak', weight: 1 }],
  },
  snowy_tundra: {
    surface: 'snow',
    filler: 'dirt',
    plants: [
      { name: 'snowdrop', weight: 0.01 },
      { name: 'edelweiss', weight: 0.008 },
      { name: 'snow_lily', weight: 0.006 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    // 新群系花圃权重按设计表口径取相对权重，总和 ≤ 1
    flowerBeds: {
      chance: 0.1,
      radius: 2,
      plants: [
        { name: 'snowdrop', weight: 0.5 },
        { name: 'edelweiss', weight: 0.3 },
        { name: 'snow_lily', weight: 0.2 },
      ],
    },
  },
  mushroom_grove: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'red_mushroom', weight: 0.02 },
      { name: 'brown_mushroom', weight: 0.02 },
      { name: 'moss_carpet', weight: 0.04 },
      { name: 'glow_moss', weight: 0.02 },
      { name: 'ivy', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'oak', weight: 1 }],
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.06,
  },
  bamboo_grove: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'bamboo', weight: 0.06 },
      { name: 'tall_grass', weight: 0.03 },
      { name: 'sugar_cane', weight: 0.01 },
      { name: 'vine', weight: 0.01 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.04,
  },
  dark_forest: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'ivy', weight: 0.006 },
      { name: 'moss_carpet', weight: 0.03 },
      { name: 'red_mushroom', weight: 0.008 },
      { name: 'brown_mushroom', weight: 0.008 },
      { name: 'fern', weight: 0.012 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [
      { species: 'oak', weight: 0.7 },
      { species: 'birch', weight: 0.3 },
    ],
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.06,
  },
  birch_forest: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'fern', weight: 0.015 },
      { name: 'tall_grass', weight: 0.03 },
      { name: 'azure_bluet', weight: 0.008 },
      { name: 'lily_of_the_valley', weight: 0.006 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'birch', weight: 1 }],
  },
  snowy_taiga: {
    surface: 'podzol',
    filler: 'dirt',
    plants: [
      { name: 'snowdrop', weight: 0.01 },
      { name: 'lingonberry_bush', weight: 0.012 },
      { name: 'fern', weight: 0.02 },
      { name: 'tall_fern', weight: 0.02 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
    flowerBeds: {
      chance: 0.1,
      radius: 2,
      plants: [
        { name: 'snowdrop', weight: 0.6 },
        { name: 'lingonberry_bush', weight: 0.4 },
      ],
    },
    cavePlants: [
      // 权重总和不得超过 1：生成按 [0,1) 均匀分布顺序累加选取
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.06,
  },
  // 第 19 个群系：温和中湿低地的密集花海，signature 方块 bloom_cluster 低权重点缀
  flower_forest: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.045 },
      { name: 'poppy', weight: 0.012 },
      { name: 'cornflower', weight: 0.01 },
      { name: 'lavender', weight: 0.016 },
      { name: 'buttercup', weight: 0.016 },
      { name: 'forget_me_not', weight: 0.014 },
      { name: 'oxeye_daisy', weight: 0.012 },
      { name: 'azure_bluet', weight: 0.012 },
      { name: 'tulip_red', weight: 0.006 },
      { name: 'tulip_orange', weight: 0.005 },
      { name: 'tulip_white', weight: 0.005 },
      { name: 'tulip_pink', weight: 0.005 },
      { name: 'marigold', weight: 0.006 },
      { name: 'foxglove', weight: 0.003 },
      { name: 'violet', weight: 0.008 },
      // 花之森林签名方块：簇花低权重野化作随机散布；每片花丘必有由 stageDecorate 的花丘逻辑显式种植保证，flowerBeds 负责花床混色
      { name: 'bloom_cluster', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    pumpkinChance: 0,
    trees: [
      { species: 'oak', weight: 0.7 },
      { species: 'birch', weight: 0.3 },
    ],
    flowerBeds: {
      chance: 0.3,
      radius: 3,
      plants: [
        { name: 'lavender', weight: 3 },
        { name: 'buttercup', weight: 3 },
        { name: 'forget_me_not', weight: 2 },
        { name: 'violet', weight: 2 },
        { name: 'marigold', weight: 2 },
        { name: 'oxeye_daisy', weight: 2 },
        { name: 'cornflower', weight: 1 },
        { name: 'poppy', weight: 1 },
        { name: 'foxglove', weight: 1 },
        // 签名簇花同时参与花床混色（与 plants 里的低权重野化散布互补）
        { name: 'bloom_cluster', weight: 1 },
      ],
    },
  },
  // 1.6.1-alpha.1 极寒内容：冰川——最冷域的冰面 / 分层冰体，无乔木无花草
  glacier: {
    surface: 'ice',
    filler: 'packed_ice',
    plants: [],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    strata: ['ice', 'frost_ice', 'packed_ice', 'blue_ice'],
  },
  // ---- 热带风光（3 个新群系，谓词见 base 级联「抢占台账」注释） ----
  palm_beach: {
    surface: 'sand',
    filler: 'sand',
    // 暖岸疏草 + 星砂贴面，主树是棕榈
    plants: [
      { name: 'tropical_grass', weight: 0.03 },
      { name: 'beach_grass', weight: 0.02 },
      { name: 'sea_thrift', weight: 0.01 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.1,
    trees: [{ species: 'palm', weight: 1 }],
    shallowPatch: { chance: 0.12, name: 'star_sand' },
  },
  mangrove: {
    surface: 'mangrove_mud',
    filler: 'mangrove_mud',
    // 湿地藤蔓与水边浮萍，红树密冠
    plants: [
      { name: 'vine', weight: 0.02 },
      { name: 'tropical_grass', weight: 0.02 },
      { name: 'fern', weight: 0.01 },
      { name: 'moss_carpet', weight: 0.02 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.05,
    trees: [{ species: 'mangrove', weight: 1 }],
    floaters: [{ name: 'duckweed', weight: 1 }],
    lilyChance: 0.06,
  },
  volcano: {
    surface: 'black_sand',
    filler: 'volcanic_rock',
    plants: [{ name: 'dead_bush', weight: 0.004 }],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    strata: ['black_sand', 'volcanic_rock', 'volcanic_rock', 'volcanic_scoria'],
  },
  // ---- 荒芜的大陆（3 个新群系，谓词见 base 级联「抢占台账」注释） ----
  wasteland: {
    surface: 'cracked_dirt',
    filler: 'barren_clay',
    // 干裂地表上的稀疏枯草 / 旱丛 / 骸骨散落，签名黑花凋零玫瑰低权重野化
    plants: [
      { name: 'dead_grass', weight: 0.03 },
      { name: 'dry_shrub', weight: 0.016 },
      { name: 'bone_shard', weight: 0.002 },
      { name: 'dead_bush', weight: 0.004 },
      { name: 'wither_rose', weight: 0.0015 },
      { name: 'ember_rock', weight: 0.0012 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    strata: ['cracked_dirt', 'barren_clay', 'coarse_stone'],
    shallowPatch: { chance: 0.09, name: 'dust_sand' },
  },
  dead_forest: {
    surface: 'withered_soil',
    filler: 'barren_clay',
    // 枯败腐殖层：断枝 / 枯草 / 稀有苍白百合，主体是枯木残株
    plants: [
      { name: 'dead_grass', weight: 0.034 },
      { name: 'dead_branch', weight: 0.012 },
      { name: 'dry_shrub', weight: 0.008 },
      { name: 'pale_lily', weight: 0.0016 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'dead', weight: 1 }],
  },
  salt_flat: {
    surface: 'salt_crust',
    filler: 'barren_clay',
    // 盐碱滩寸草不生，只有风蚀盐壳与偶入的骨片
    plants: [],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    strata: ['salt_crust', 'barren_clay', 'coarse_stone'],
  },
  // 1.6.6 沙漠与绿洲：2 个沙漠群系（末位追加，既有 30 群系配置一字不改）
  // 沙丘：极热干燥沙海，砂岩层理 + 高株仙人掌 / 夜开花点缀
  desert_dunes: {
    surface: 'dune_sand',
    filler: 'dune_sand',
    plants: [
      { name: 'desert_cactus', weight: 0.004 },
      { name: 'night_blooming_cactus', weight: 0.0012 },
      { name: 'desert_marigold', weight: 0.003 },
      { name: 'oasis_flower', weight: 0.0015 },
    ],
    clayChance: 0,
    cactusChance: 0.004,
    caneChance: 0,
    strata: ['dune_sand', 'sandstone', 'dune_sand', 'sand', 'cut_sandstone', 'dune_sand', 'smooth_sandstone'],
  },
  // 绿洲：沙漠里的湿谷——沙面 + 芦苇 / 椰枣 / 绿洲花 + 棕榈树，临水甘蔗
  oasis: {
    surface: 'sand',
    filler: 'dirt',
    plants: [
      { name: 'oasis_reed', weight: 0.05 },
      { name: 'oasis_flower', weight: 0.01 },
      { name: 'date_palm', weight: 0.004 },
      { name: 'oasis_palm_sapling', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.02,
    trees: [{ species: 'oasis_palm', weight: 1 }],
    waterPlants: [
      { name: 'oasis_reed', weight: 0.6 },
      { name: 'lily_pad', weight: 0.4 },
    ],
    waterPlantChance: 0.12,
  },
  // ---- 山地之王 / 遥远的地平线（1.6.7 集成，第 33~35 群系，末位追加） ----
  snowpeak: {
    surface: 'snow',
    filler: 'frost_stone',
    plants: [
      { name: 'snowpeak_flower', weight: 0.02 },
      { name: 'frost_grass', weight: 0.03 },
      { name: 'edelweiss', weight: 0.006 },
      { name: 'snow_lily', weight: 0.005 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    cavePlants: [
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.055,
  },
  distant_ridge: {
    surface: 'ridge_stone',
    filler: 'stone',
    plants: [
      { name: 'ridge_heather', weight: 0.02 },
      { name: 'moss_carpet', weight: 0.015 },
      { name: 'sage', weight: 0.008 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
    cavePlants: [
      { name: 'glow_moss', weight: 0.37 },
      { name: 'glow_fern', weight: 0.22 },
      { name: 'moonflower', weight: 0.15 },
      { name: 'glow_cordyceps', weight: 0.26 },
    ],
    caveChance: 0.055,
  },
  skerry: {
    surface: 'skerry_sand',
    filler: 'sand',
    plants: [],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'seagrass', weight: 0.4 },
      { name: 'kelp', weight: 0.2 },
      { name: 'tube_coral_fan', weight: 0.2 },
      { name: 'brain_coral_fan', weight: 0.2 },
    ],
    waterPlantChance: 0.3,
    coralPatch: {
      chance: 0.3,
      blocks: ['tube_coral', 'brain_coral', 'bubble_coral', 'fire_coral', 'horn_coral', 'skerry_coral'],
    },
    floaters: [{ name: 'lily_pad', weight: 1 }],
    lilyChance: 0.05,
  },
};

interface ColumnBase {
  height: number;
  biome: BiomeId;
  temperature: number;
  humidity: number;
}

/** 矿脉描述：只替换石头，biome 存在时限定群系（绿宝石仅高山） */
interface VeinSpec {
  id: number;
  min: number;
  max: number;
  count: number;
  size: number;
  salt: number;
  biome?: BiomeId;
}

interface ResolvedProfile {
  surface: number;
  filler: number;
  plants: { id: number; weight: number }[];
  plantTotal: number;
  clayChance: number;
  cactusChance: number;
  caneChance: number;
  trees: { species: TreeSpecies; weight: number }[];
  treeTotal: number;
  waterPlants: { id: number; weight: number }[];
  waterPlantTotal: number;
  waterPlantChance: number;
  floaters: { id: number; weight: number }[];
  floaterTotal: number;
  lilyChance: number;
  flowerBedChance: number;
  flowerBedRadius: number;
  flowerBedPlants: { id: number; weight: number }[];
  flowerBedTotal: number;
  cavePlants: { id: number; weight: number }[];
  cavePlantTotal: number;
  caveChance: number;
  pumpkinChance: number;
  strataIds: number[];
  coralPatchChance: number;
  coralPatchIds: number[];
  shallowPatchChance: number;
  shallowPatchId: number;
}

/** 单区块生成的共享上下文：列信息、高度网格与坐标换算只构建一次 */
interface GenContext {
  cx: number;
  cz: number;
  x0: number;
  z0: number;
  cols: ColumnInfo[];
  idx: (x: number, y: number, z: number) => number;
  at: (lx: number, lz: number) => ColumnInfo;
  groundAt: (wx: number, wz: number) => number;
}

const CACHE_LIMIT = 8192;

/**
 * 列缓存 key：把整数 (x, z) 打包成单个数值，避免每列 `` `${x},${z}` `` 的字符串分配
 * （generateChunk 每区块访问数百列，字符串分配是稳定 GC 压力源）。
 *
 * 打包范围 ±2^21（±209 万格）——远超任何玩法 / 远景 LOD 的坐标；
 * 跨距 KEY_SPAN 必须为 (2 * KEY_BIAS + 1)，使低位 (z + KEY_BIAS) 的上界 KEY_BIAS*2
 * 严格小于跨距、不会向高位进位；若取 KEY_BIAS*2 会在 z=+KEY_BIAS 边界与下一行串列。
 * 结果落在 [0, 2^42] 内，小于 Number.MAX_SAFE_INTEGER(2^53)，完全无损且无碰撞。
 * 越界坐标（理论不存在，防御性）回退字符串 key，数值与字符串永不相等，共存于同一 Map 不冲突。
 */
const KEY_BIAS = 1 << 21;
const KEY_SPAN = KEY_BIAS * 2 + 1;
export type ColumnKey = number | string;
export const columnKey = (x: number, z: number): ColumnKey => {
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < -KEY_BIAS || x > KEY_BIAS || z < -KEY_BIAS || z > KEY_BIAS) {
    return `${x},${z}`;
  }
  return (x + KEY_BIAS) * KEY_SPAN + (z + KEY_BIAS);
};

/**
 * 缓存超限时淘汰最旧的四分之一，而不是整表清空。
 * 整表清空会把邻区块仍会复用的高度/群系全部丢掉，制造周期性噪声重算尖峰。
 */
function evictOldest<K, V>(cache: Map<K, V>): void {
  if (cache.size < CACHE_LIMIT) return;
  let drop = cache.size >> 2;
  if (drop < 1) drop = 1;
  for (const k of cache.keys()) {
    cache.delete(k);
    if (--drop <= 0) break;
  }
}
const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;
/** 树冠半径 2，额外留 2 格扫描邻区块的树；甘蔗等岸边装饰也复用该边距 */
const PAD = 4;
const GRID = CS + PAD * 2;
const TREE_CELL = 6;
/** 花圃中心网格：6 格一个候选中心，半径 1~2 格，成片而不重叠 */
const FLOWER_CELL = 6;

/**
 * 默认地形：大陆/海洋 + 域扭曲丘陵 + 脊线山脉 + 河道 + 温度湿度群系
 * + 渐隐洞穴 + 分层矿脉 + 跨区块树木 + 按群系配置表的地表装饰。
 *
 * 设计要点：
 * - 所有特征都由世界坐标 + seed 决定，区块生成顺序不影响结果；
 * - 生成拆成 columns → ores → trees → decorate 四个显式阶段；
 * - 地表方块 / 装饰 / 浅滩黏土 / 仙人掌 / 甘蔗都来自 BIOME_PROFILES 一张表；
 * - 树木按「世界坐标候选点」扫描邻域后裁剪写入本区块，树冠可跨区块连续；
 * - 高度与群系带缓存，整区块只算一次 24×24 列信息。
 */
export class DefaultGenerator implements IWorldGenerator {
  private readonly opt: TerrainOptions;
  private readonly warpNoise: Noise;
  private readonly continent: Noise;
  private readonly hills: Noise;
  private readonly mountain: Noise;
  private readonly river: Noise;
  private readonly temperature: Noise;
  private readonly humidity: Noise;
  private readonly biomeJitter: Noise;
  private readonly cave: Noise;
  private readonly cave2: Noise;
  private readonly densityA: Noise;
  private readonly densityB: Noise;
  private readonly oceanDepth: Noise;
  private readonly floe: Noise;
  private readonly ids: Record<string, number>;
  private readonly profiles: Record<BiomeId, ResolvedProfile>;
  /** 候选格成村判定缓存（每个候选格只做一次整村判定） */
  private readonly villageCache = new Map<string, VillageLayout | null>();

  /** 生成阶段顺序（测试 / 调试可读） */
  readonly stageNames: readonly TerrainStage[] = TERRAIN_STAGES;
  /** 群系配置表（测试 / 调试可读；方块 id 在构造时解析） */
  readonly biomeProfiles = BIOME_PROFILES;
  /** 按世界类型声明各生成阶段的执行器；缺省阶段即跳过。runStage 仅查表调度，无 per-type if。 */
  readonly stageRunners: ReadonlyMap<TerrainStage, StageRunner>;

  /** 当前世界类型（超平坦世界会跳过矿脉 / 树木 / 结构，地表固定为草方块） */
  readonly worldType: WorldType;
  /** 当前地形生成方式（超平坦世界固定为高度场，不参与生成） */
  readonly terrainMode: TerrainMode;

  /** 是否超平坦世界（生成阶段与公开高度 / 群系查询共用） */
  get isFlat(): boolean {
    return this.worldType === 'flat';
  }

  /**
   * Worker 侧复刻同一份生成器所需的全部输入（种子 / 方块名→id / 地形参数）。
   * 噪声后端不影响逐位结果：WASM 内核接管前已通过 Object.is 等价自检。
   */
  get workerConfig(): { seed: number; ids: Record<string, BlockId>; options: TerrainOptions } {
    // 合并构造期解析出的「源名→id」映射：别名表（log / coal 等驼峰键）不含
    // oak_log / coal_ore 这类源名，Worker 侧复刻构造时按源名反查会全部落 0，
    // 导致 gen 池产物缺矿石 / 缺树（同 seed 逐位哈希回归 test/gen-hash-check.cjs 守护）。
    return { seed: this.seed, ids: { ...this.ids, ...this.resolvedNames }, options: this.opt };
  }

  /** 构造期解析出的全部「源名→id」（含别名表未覆盖的 oak_log 等源名），供 workerConfig 往返 */
  private readonly resolvedNames: Record<string, BlockId> = {};
  private readonly heightCache = new Map<ColumnKey, number>();
  private readonly baseCache = new Map<ColumnKey, ColumnBase>();

  /** 标记本生成器可由 Worker 逐位复刻（自定义生成器无此标记，调用方须回退主线程同步生成） */
  readonly supportsWorkerGeneration = true;

  constructor(
    readonly seed: number,
    ids: BlockIdSource,
    options: Partial<TerrainOptions> = {},
  ) {
    // 兼容旧调用：densityTerrain=true 等价于 terrainMode='density'；显式 terrainMode 优先。
    const legacyDensity = options.densityTerrain === true && options.terrainMode === undefined;
    this.worldType = options.worldType ?? 'default';
    this.terrainMode = legacyDensity ? 'density' : (options.terrainMode ?? 'heightfield');
    this.opt = {
      ...DEFAULT_TERRAIN,
      ...options,
      worldType: this.worldType,
      terrainMode: this.terrainMode,
      densityTerrain: this.terrainMode === 'density',
      treeDensity: { ...DEFAULT_TERRAIN.treeDensity, ...options.treeDensity },
    };
    const n = (salt: number) => new Noise(seed ^ salt);
    this.warpNoise = n(0x1a2b3c4d);
    this.continent = n(0x9e3779b9);
    this.hills = n(0x7f4a7c15);
    this.mountain = n(0x3c6ef372);
    this.river = n(0xd1b54a32);
    this.temperature = n(0x27d4eb2f);
    this.humidity = n(0x165667b1);
    this.biomeJitter = n(0x85ebca6b);
    this.cave = n(0xc2b2ae35);
    this.cave2 = n(0x5bf03675);
    this.densityA = n(0x4f1bbcdc);
    this.densityB = n(0xa54ff53a);
    // 深邃之海：海沟深度场与浮冰分布场
    this.oceanDepth = n(0x0cea7ea);
    this.floe = n(0x51ce5e);

    const id = (name: string): BlockId => {
      const v = ids.byNameGet(name)?.id ?? 0;
      this.resolvedNames[name] = v;
      return v;
    };
    this.ids = {
      stone: id('stone'),
      water: id('water'),
      bedrock: id('bedrock'),
      dirt: id('dirt'),
      grass: id('grass'),
      tallGrass: id('tall_grass'),
      log: id('oak_log'),
      leaves: id('oak_leaves'),
      birchLog: id('birch_log'),
      birchLeaves: id('birch_leaves'),
      spruceLog: id('spruce_log'),
      spruceLeaves: id('spruce_leaves'),
      coal: id('coal_ore'),
      iron: id('iron_ore'),
      gold: id('gold_ore'),
      diamond: id('diamond_ore'),
      glowstone: id('glowstone'),
      copper: id('copper_ore'),
      emerald: id('emerald_ore'),
      lapis: id('lapis_ore'),
      redstone: id('redstone_ore'),
      granite: id('granite'),
      // 矿产扩充：银 / 锡走常规矿脉，紫水晶用于地下晶洞
      silver: id('silver_ore'),
      tin: id('tin_ore'),
      amethyst: id('amethyst_ore'),
      clay: id('clay'),
      ice: id('ice'),
      frostIce: id('frost_ice'),
      thinIce: id('thin_ice'),
      cactus: id('cactus'),
      cane: id('sugar_cane'),
      seagrass: id('seagrass'),
      kelp: id('kelp'),
      lilyPad: id('lily_pad'),
      pumpkin: id('pumpkin'),
      acaciaLog: id('acacia_log'),
      acaciaLeaves: id('acacia_leaves'),
      cherryLog: id('cherry_log'),
      cherryLeaves: id('cherry_leaves'),
      palmLog: id('palm_log'),
      palmLeaves: id('palm_leaves'),
      mangroveLog: id('mangrove_log'),
      mangroveLeaves: id('mangrove_leaves'),
      deadLog: id('dead_log'),
      deadLeaves: id('dead_leaves'),
      bloom_cluster: id('bloom_cluster'),
      // 沙漠与绿洲：绿洲棕榈（树干 / 树苗共用同一纹理名）
      oasisPalm: id('oasis_palm'),
      oasisPalmSapling: id('oasis_palm_sapling'),
    };
    // 结构模板按方块名解析；Worker 用同一份全量 id 表复刻，缺方块时该方块静默跳过
    for (const name of STRUCTURE_BLOCK_NAMES) this.ids[name] = id(name);

    const resolved = {} as Record<BiomeId, ResolvedProfile>;
    for (const biome of Object.keys(BIOME_PROFILES) as BiomeId[]) {
      const p = BIOME_PROFILES[biome];
      const plants = p.plants.map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const waterPlants = (p.waterPlants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const trees = [...(p.trees ?? [])];
      const floaters = (p.floaters ?? [{ name: 'lily_pad', weight: 1 }]).map((pl) => ({
        id: id(pl.name),
        weight: pl.weight,
      }));
      const flowerBedPlants = (p.flowerBeds?.plants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      const cavePlants = (p.cavePlants ?? []).map((pl) => ({ id: id(pl.name), weight: pl.weight }));
      resolved[biome] = {
        surface: id(p.surface),
        filler: id(p.filler),
        plants,
        plantTotal: plants.reduce((sum, pl) => sum + pl.weight, 0),
        clayChance: p.clayChance,
        cactusChance: p.cactusChance,
        caneChance: p.caneChance,
        trees,
        treeTotal: trees.reduce((sum, t) => sum + t.weight, 0),
        waterPlants,
        waterPlantTotal: waterPlants.reduce((sum, pl) => sum + pl.weight, 0),
        waterPlantChance: p.waterPlantChance ?? 0,
        floaters,
        floaterTotal: floaters.reduce((sum, pl) => sum + pl.weight, 0),
        lilyChance: p.lilyChance ?? 0,
        flowerBedChance: p.flowerBeds?.chance ?? 0,
        flowerBedRadius: p.flowerBeds?.radius ?? 0,
        flowerBedPlants,
        flowerBedTotal: flowerBedPlants.reduce((sum, pl) => sum + pl.weight, 0),
        cavePlants,
        cavePlantTotal: cavePlants.reduce((sum, pl) => sum + pl.weight, 0),
        caveChance: p.caveChance ?? 0,
        pumpkinChance: p.pumpkinChance ?? 0,
        strataIds: (p.strata ?? []).map(id),
        coralPatchChance: p.coralPatch?.chance ?? 0,
        coralPatchIds: (p.coralPatch?.blocks ?? []).map(id),
        shallowPatchChance: p.shallowPatch?.chance ?? 0,
        shallowPatchId: p.shallowPatch ? id(p.shallowPatch.name) : 0,
      };
    }
    this.profiles = resolved;
    // 声明式阶段调度表：superflat 只执行 columns/decorate，其余跳过；default 全执行。
    this.stageRunners =
      this.worldType === 'flat'
        ? new Map<TerrainStage, StageRunner>([
            ['columns', this.stageFlatColumns],
            ['decorate', this.stageFlatDecorate],
          ])
        : new Map<TerrainStage, StageRunner>([
            ['columns', this.stageColumns],
            [
              'ores',
              (ctx, data) => {
                this.stageOres(ctx, data);
                this.stageGeodes(ctx, data);
              },
            ],
            ['trees', this.stageTrees],
            ['decorate', this.stageDecorate],
            ['structures', this.stageStructures],
          ]);
  }

  // ---------- 确定性哈希 ----------

  private hash2i(x: number, z: number, salt: number): number {
    let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(this.seed ^ salt, 144665)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  private hashInt(a: number, b: number, c: number, d: number): number {
    let h =
      (Math.imul(a, 73856093) ^
        Math.imul(b, 19349663) ^
        Math.imul(c, 83492791) ^
        Math.imul(d, 2654435761) ^
        this.seed) |
      0;
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h ^= h >>> 13;
    return h >>> 0;
  }

  // ---------- 高度场 ----------

  private warped(x: number, z: number): [number, number] {
    const a = this.opt.warp;
    return [
      x + a * this.warpNoise.noise2(x / 140 + 11, z / 140 - 7),
      z + a * this.warpNoise.noise2(x / 140 - 53, z / 140 + 29),
    ];
  }

  private rawHeight(x: number, z: number, wx: number, wz: number): number {
    const o = this.opt;
    const cont = this.continent.fbm2(wx / 220, wz / 220, 3);
    const detail = this.hills.fbm2(wx / 52 + 37, wz / 52 - 11, 3);
    const ridge = this.mountain.ridged2(wx / 190 - 90, wz / 190 + 40, 3);
    const mountMask = smoothstep(0.4, 0.72, ridge) * smoothstep(-0.16, 0.2, cont);

    let h = o.baseHeight + cont * o.continentAmp + detail * o.hillAmp;
    h += mountMask * (o.mountainLift + ridge * o.mountainRidgeAmp);

    // 河道：|n|≈0 的等值线形成蜿蜒低谷。
    // 按「距海平面的高度」平滑淡出，让河谷在海岸自然收口，
    // 而不是用硬阈值在海床上切出一条笔直深沟。
    const river = 1 - Math.abs(this.river.noise2(wx / 110, wz / 110));
    if (river > 0.93) {
      const landFade = smoothstep(SEA_LEVEL - 1, SEA_LEVEL + 4, h);
      h -= ((river - 0.93) / 0.07) * o.riverDepth * landFade;
    }

    // 出生点保底陆地：把低洼处平滑抬到「海平面 + spawnUplift」。
    // max(0, …) 保证只抬不压、任意 seed 都落在陆地；半径用噪声扰动，岛岸不是正圆。
    const wobble = 1 + 0.35 * this.biomeJitter.noise2(x / 45 + 9, z / 45 - 4);
    const radius = o.spawnRadius * wobble;
    const r2 = (x * x + z * z) / (radius * radius);
    const target = SEA_LEVEL + o.spawnUplift;
    h += Math.max(0, (target - h) * Math.exp(-1.5 * r2));

    return clamp(Math.floor(h), 4, H - 14);
  }

  private height(x: number, z: number): number {
    const key = columnKey(x, z);
    const cached = this.heightCache.get(key);
    if (cached !== undefined) return cached;
    const [wx, wz] = this.warped(x, z);
    const h = this.rawHeight(x, z, wx, wz);
    evictOldest(this.heightCache);
    this.heightCache.set(key, h);
    return h;
  }

  /**
   * 花丘抬升：花之森林按世界坐标确定性抬高 1..3 格，其余群系为 0。
   * 只影响地形网格与公开高度，气候（base / height / biomeAt）仍按原始高度计算。
   */
  private flowerLift(wx: number, wz: number, biome: BiomeId): number {
    if (biome !== 'flower_forest') return 0;
    const n = this.biomeJitter.fbm2(wx / 11 + 333, wz / 11 - 77, 2);
    if (n <= 0.18) return 0;
    return Math.min(3, 1 + Math.floor((n - 0.18) * 6));
  }

  /** 公开的地形高度（供水面/出生点/实体生成使用，含花丘抬升与海洋深度场，不受树冠影响） */
  surfaceHeight(x: number, z: number): number {
    if (this.isFlat) return FLAT_GROUND;
    return Math.min(H - 2, this.base(x, z).height + this.flowerLift(x, z, this.biomeAt(x, z)));
  }

  private base(x: number, z: number): ColumnBase {
    // 超平坦世界：整张地图都是平原，地表固定在 FLAT_GROUND，不受气候 / 海洋影响。
    if (this.isFlat) {
      return { height: FLAT_GROUND, biome: 'plains', temperature: 0.5, humidity: 0.5 };
    }
    const key = columnKey(x, z);
    const cached = this.baseCache.get(key);
    if (cached) return cached;

    const height = this.height(x, z);
    // 深邃之海：海洋深度场——只作用于海平面以下的列，把海沟区海床平滑压向 y≈9。
    // biome 判定、柱状填充与公开高度读的都是这里的最终 seabed；气候场（温度 / 湿度）不受影响。
    let seabed = height;
    if (height < SEA_LEVEL) {
      const d = clamp(0.5 + this.oceanDepth.fbm2(x / 190 + 41, z / 190 - 63, 3) * 1.2, 0, 1);
      const trench = smoothstep(0.58, 0.82, d);
      seabed = Math.max(4, Math.round(lerp(height, 9, trench)));
    }
    const temperature = clamp(0.5 + this.temperature.fbm2(x / 300 + 17, z / 300 - 29, 3) * 1.15, 0, 1);
    const humidity = clamp(0.5 + this.humidity.fbm2(x / 240 - 71, z / 240 + 13, 3) * 1.15, 0, 1);
    // 抖动边界，避免群系分界出现笔直线
    const jitter = this.biomeJitter.noise2(x / 22, z / 22) * 0.06;
    const t = clamp(temperature + jitter, 0, 1);
    const m = clamp(humidity + jitter, 0, 1);
    const alt = smoothstep(46, 60, seabed);

    // 11 → 19 群系扩展「抢占台账」：既有 11 条谓词与相对顺序一字不改，新规则只插在其间。
    // 级联穷举，新群系必然从旧群系取走格子；优先从宽泛兜底域（forest / plains）细分。
    // | 新规则          | 原本落到 | 理由                                                       |
    // | snowy_tundra    | taiga    | 寒冷干燥低地本应是苔原；taiga 保留中湿低温格                  |
    // | snowy_taiga     | taiga    | 最冷且较湿的格改为积雪针叶林；taiga 保留 0.20 ≤ t < 0.30       |
    // | jungle          | forest   | t>0.68 且 m≥0.62 是湿热阔叶林，原 forest 兜底过宽             |
    // | bamboo_grove    | forest   | cherry 湿度带以上（m>0.70）的暖区，cherry 谓词不变且优先      |
    // | mushroom_grove  | forest   | m>0.70 的温和高地；低海拔高湿仍归 swamp（ swamp 规则在前）    |
    // | dark_forest     | forest   | cherry 带之外的中温高湿林；cherry 谓词不变且优先              |
    // | birch_forest    | plains   | m∈(0.45,0.56] 的温和格从 plains 细化                           |
    // | flower_forest   | plains   | 温和中湿低地细分，旧谓词不动                                  |
    // | glacier        | 最冷域    | t<0.08 且高于海平面 +6：只从 alpine / snowy_tundra / snowy_taiga 取格 |
    //   1.6.1-alpha.1 极寒内容：条件刻意收窄，避免扰动既有群系坐标断言。
    // | wasteland    | plains   | 温带极干格（t 0.35~0.68 且 m<0.24）本应是荒原：域内只有 plains 兜底 |
    // | dead_forest  | plains   | 温带中干格（m 0.24~0.42）：插在 flower_forest 之后，重叠带 0.38~0.42 由花之森林优先 |
    // | salt_flat    | plains   | 近海平面干盆地（h∈(SEA+1, SEA+4] 且 m<0.2）：不碰 beach（h≤SEA+1）与 swamp（m>0.62） |
    //   1.6.5 荒芜的大陆：三条谓词都插在级联尾部的 plains 兜底域，既有 27 条谓词一字不改。

    let biome: BiomeId;
    // 热带风光：棕榈岛滩（抢占 beach 的暖岸格，旧 beach 谓词不动；height >= SEA_LEVEL 保证不抢浅海珊瑚礁格）
    if (height >= SEA_LEVEL && height <= SEA_LEVEL + 1 && t > 0.66) biome = 'palm_beach';
    else if (height < SEA_LEVEL) biome = 'ocean';
    else if (height <= SEA_LEVEL + 1) biome = 'beach';
    // 沼泽：高湿（m>0.62）中温（0.3~0.62）低平（海拔 +8 内）
    else if (m > 0.62 && t >= 0.3 && t <= 0.62 && height <= SEA_LEVEL + 8) biome = 'swamp';
    // 热带风光：红树林湿地（抢占 jungle 的最暖低洼格，旧 jungle 谓词不动）
    else if (t > 0.68 && m > 0.62 && height <= SEA_LEVEL + 4) biome = 'mangrove';
    // 山地之王：雪峰（抢占 alpine 的极冷山巅格；旧 alpine 谓词一字不改，新规则插在其前）
    else if (height >= 58 && t < 0.35) biome = 'snowpeak';
    // 遥远的地平线：远山脊（抢占 alpine 的极高暖脊格；旧 alpine 谓词一字不改，条件收窄保留充足 alpine）
    else if (alt > 0.74 && t >= 0.45) biome = 'distant_ridge';
    else if (alt > 0.55 || (t < 0.2 && height > 50)) biome = 'alpine';
    // 1.6.1-alpha.1 极寒：冰川（抢占最冷域，条件收窄）
    else if (t < 0.08 && height > SEA_LEVEL + 6) biome = 'glacier';
    // 新：寒冷干燥低地苔原（抢占 taiga 的干燥低温格）
    else if (t < 0.3 && m < 0.4 && height <= SEA_LEVEL + 12) biome = 'snowy_tundra';
    // 新：最冷且较湿的积雪针叶林（抢占 taiga 的最冷格）
    else if (t < 0.2 && m >= 0.4 && height <= 50) biome = 'snowy_taiga';
    else if (t < 0.3) biome = 'taiga';
    // 恶地：比沙漠更热更干
    // 热带风光：火山岛（抢占 mesa / desert 的极端热端格，旧谓词不动）
    else if (t > 0.82 && m < 0.5) biome = 'volcano';
    else if (t > 0.68 && m < 0.28) biome = 'mesa';
    else if (t > 0.68 && m < 0.45) biome = 'desert';
    // 樱花林：温和至暖 + 高湿度区，优先于高湿群系（湿度阈值靠末端增宽，稀有度归因）
    else if (m >= 0.6 && m < 0.7 && t >= 0.4 && t <= 0.68) biome = 'cherry';
    // 新：湿热阔叶林（原 forest 兜底过宽）
    else if (t > 0.68 && m >= 0.62 && m < 0.78) biome = 'jungle';
    // 新：cherry 湿度带以上的暖区竹林
    else if (t > 0.6 && t <= 0.68 && m > 0.7 && height <= SEA_LEVEL + 16) biome = 'bamboo_grove';
    // 新：m>0.70 的温和高地真菌林；低海拔高湿仍归 swamp
    else if (t >= 0.3 && t <= 0.6 && m > 0.7 && height <= SEA_LEVEL + 20) biome = 'mushroom_grove';
    // 新：cherry 带之外的中温高湿暗林
    else if (t >= 0.3 && t <= 0.55 && m > 0.56 && m <= 0.7 && height <= SEA_LEVEL + 24) biome = 'dark_forest';
    // 新：温和中湿的低地花海（从 plains 兜底域细分；m ≤ 0.45 不与 birch_forest 重叠）
    else if (t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest';
    // 新：m∈(0.45,0.56] 的温和格从 plains 细化
    else if (t >= 0.3 && t <= 0.55 && m > 0.45 && m <= 0.56 && height <= SEA_LEVEL + 24) biome = 'birch_forest';
    // 热带草原：暖且湿度中等（0.45~0.62）
    else if (t > 0.6 && m >= 0.45 && m < 0.62) biome = 'savanna';
    else if (m > 0.56) biome = 'forest';
    // 荒芜的大陆：三条谓词全部只从 plains 兜底域取格（域内与 forest / savanna / birch / flower 均不重叠）
    else if (height > SEA_LEVEL + 1 && height <= SEA_LEVEL + 4 && m < 0.2 && t >= 0.35) biome = 'salt_flat';
    else if (t >= 0.35 && t <= 0.68 && m < 0.24) biome = 'wasteland';
    else if (t >= 0.3 && t <= 0.55 && m > 0.24 && m <= 0.42 && height <= SEA_LEVEL + 24) biome = 'dead_forest';
    // 1.6.6 沙漠与绿洲：oasis 沙漠里的湿谷——暖且高湿（t>0.55 且 m>0.5）+ 列哈希 <0.08 的「绿洲岛」，
    // 只从 plains 兜底域取格，避免全图泛化。
    else if (t > 0.55 && m > 0.5 && this.hash2i(x, z, 0x0a51) < 0.08) biome = 'oasis';
    else biome = 'plains';

    // 深邃之海：海洋内部分层细化（1.6.2-alpha.1）。
    // 刻意不进上面的抢占级联——泛化 ocean 落格之后只改写 ocean 格，其余群系零扰动：
    // | frozen_ocean | 最冷海域（t<0.14）：海面浮冰成片、砾石海床，与冰川海岸衔接 |
    // | deep_ocean   | 深度场压出的海沟（h≤18）：黑暗深海                        |
    // | coral_reef   | 暖浅海（t>0.66 且海平面下 8 格内）                        |
    // | kelp_forest  | 温带中湿海域（m>0.62）                                   |
    if (biome === 'ocean') {
      if (t < 0.14) biome = 'frozen_ocean';
      else if (seabed <= 18) biome = 'deep_ocean';
      // 遥远的地平线：礁屿群岛——最浅（海平面下 1~2 格）的暖海独立成礁屿浅滩
      else if (SEA_LEVEL - seabed <= 2 && t > 0.55) biome = 'skerry';
      else if (t > 0.66 && SEA_LEVEL - seabed <= 8) biome = 'coral_reef';
      else if (m > 0.62) biome = 'kelp_forest';
    }

    // 沙漠与绿洲（1.6.6）：desert_dunes 极热沙海——刻意不进上面的抢占级联（与海洋分层同口径）：
    // 泛化 desert 落格之后，只把 desert 窗口里按列哈希 <0.06 抽出的干燥端改写为沙丘，
    // 其余群系零扰动。desert 仍是 94%，dunes 是 desert 的 6% 子集（旧 11 条谓词文本逐字保留）。
    if (biome === 'desert' && this.hash2i(x, z, 0x0d33) < 0.06) biome = 'desert_dunes';

    const info: ColumnBase = { height: seabed, biome, temperature, humidity };
    evictOldest(this.baseCache);
    this.baseCache.set(key, info);
    return info;
  }

  biomeAt(x: number, z: number): BiomeId {
    return this.base(x, z).biome;
  }

  private slopeAt(x: number, z: number): number {
    if (this.isFlat) return 0;
    const d = 2;
    const hx = this.height(x + d, z) - this.height(x - d, z);
    const hz = this.height(x, z + d) - this.height(x, z - d);
    return clamp(Math.hypot(hx, hz) / (2 * d * 1.4), 0, 1);
  }

  /** 供 CraftAPI / 调试使用的完整列信息（height 取抬升后的地面，其余字段来自气候 base） */
  columnInfo(x: number, z: number): ColumnInfo {
    const b = this.base(x, z);
    return { x, z, ...b, height: this.surfaceHeight(x, z), slope: this.slopeAt(x, z) };
  }

  // ---------- 区块生成 ----------

  generateChunk(cx: number, cz: number, data: Uint16Array): void {
    const ctx = this.buildContext(cx, cz);
    for (const stage of this.stageNames) this.runStage(stage, ctx, data);
  }

  private runStage(stage: TerrainStage, ctx: GenContext, data: Uint16Array): void {
    const runner = this.stageRunners.get(stage);
    if (!runner) return; // 该世界类型跳过此阶段（如超平坦不生成矿脉 / 树木 / 结构）
    runner.call(this, ctx, data);
  }

  /** 一次算出 (16+2×PAD)² 列的地形信息；坡度由高度网格差分，避免逐列重算高度 */
  private buildContext(cx: number, cz: number): GenContext {
    const x0 = cx * CS;
    const z0 = cz * CS;
    const cols: ColumnInfo[] = new Array(GRID * GRID);
    const heights = new Int16Array(GRID * GRID);
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const wx = x0 + gx - PAD;
        const wz = z0 + gz - PAD;
        const b = this.base(wx, wz);
        const k = gz * GRID + gx;
        // 花丘抬升先写回 heights（供坡度差分），再写回 cols（供各生成阶段取地面）
        const lift = this.flowerLift(wx, wz, b.biome);
        heights[k] = Math.min(H - 2, b.height + lift);
        cols[k] = { x: wx, z: wz, ...b, height: heights[k], slope: 0 };
      }
    }
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const k = gz * GRID + gx;
        const hx = heights[gz * GRID + Math.min(GRID - 1, gx + 1)] - heights[gz * GRID + Math.max(0, gx - 1)];
        const hz = heights[Math.min(GRID - 1, gz + 1) * GRID + gx] - heights[Math.max(0, gz - 1) * GRID + gx];
        cols[k].slope = clamp(Math.hypot(hx, hz) / (2 * 1.4), 0, 1);
      }
    }
    return {
      cx,
      cz,
      x0,
      z0,
      cols,
      idx: (x: number, y: number, z: number) => (y * CS + z) * CS + x,
      at: (lx: number, lz: number) => cols[(lz + PAD) * GRID + lx + PAD],
      groundAt: (wx: number, wz: number) => {
        const gx = wx - x0 + PAD;
        const gz = wz - z0 + PAD;
        if (gx >= 0 && gx < GRID && gz >= 0 && gz < GRID) return heights[gz * GRID + gx];
        return Math.min(H - 2, this.base(wx, wz).height + this.flowerLift(wx, wz, this.biomeAt(wx, wz)));
      },
    };
  }

  // ---------- 阶段 1（超平坦）：固定地层 ----------

  /**
   * 超平坦地层：基岩 → 2 层泥土 → 草方块。
   * 不生成水、洞穴、矿脉、树木与结构；地表装饰见 stageFlatDecorate。
   */
  private stageFlatColumns(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { idx } = ctx;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        data[idx(lx, 0, lz)] = I.bedrock;
        for (let y = 1; y < FLAT_GROUND; y++) data[idx(lx, y, lz)] = I.dirt;
        data[idx(lx, FLAT_GROUND, lz)] = I.grass;
      }
    }
  }

  /** 超平坦地表装饰：只铺草 / 花 / 偶发南瓜，不触发任何水生或洞穴分支。 */
  private stageFlatDecorate(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, idx } = ctx;
    const profile = this.profiles.plains;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        if (data[idx(lx, FLAT_GROUND, lz)] !== profile.surface) continue;
        if (data[idx(lx, FLAT_GROUND + 1, lz)] !== 0) continue;
        const wx = x0 + lx;
        const wz = z0 + lz;
        const r = this.hash2i(wx, wz, 0x51ed);
        // 超平坦以草丛为主、极少量野花 / 南瓜：默认 0.3% 的列有装饰。
        // 直接复用 plains 的花卉权重会铺成花海，不像“平整地皮”。
        if (r < 0.003 && profile.plantTotal > 0) {
          const pick = this.hash2i(wx, wz, 0x51ee);
          if (pick < 0.8 && I.tallGrass) {
            data[idx(lx, FLAT_GROUND + 1, lz)] = I.tallGrass;
          } else {
            let acc = 0;
            const flowerPick = this.hash2i(wx, wz, 0x51ef) * profile.plantTotal;
            for (const pl of profile.plants) {
              acc += pl.weight;
              if (flowerPick >= acc) continue;
              data[idx(lx, FLAT_GROUND + 1, lz)] = pl.id;
              break;
            }
          }
        }
      }
    }
  }
  // ---------- 阶段 1：地形柱 + 水 + 洞穴 ----------

  private stageColumns(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, at, idx } = ctx;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const c = at(lx, lz);
        const h = c.height;
        const wx = x0 + lx;
        const wz = z0 + lz;
        const profile = this.profiles[c.biome];
        // sandy：沙质海床 / 沙漠地表，陡坡不露石头。deep_ocean 计入，
        // 让海沟沟壁保持海沟石 / 深海泥材质而不是普通石头。
        const sandy =
          c.biome === 'ocean' ||
          c.biome === 'beach' ||
          c.biome === 'desert' ||
          c.biome === 'deep_ocean' ||
          c.biome === 'skerry';
        const snowy = c.biome === 'alpine' || c.biome === 'snowpeak';
        const steep = c.slope > 0.58;

        // 陡坡露石只作用于非沙质 / 非雪线群系（与旧行为一致）
        let filler = profile.filler;
        let top = profile.surface;
        if (steep && !sandy && !snowy) {
          filler = I.stone;
          top = I.stone;
        }
        // 浅水海床铺黏土：只在海平面下 3 格内的浅滩，深水保持各自海床材质。
        // 深邃之海起海洋群系共享这条浅滩规则（clayChance 由各群系配置表给值）。
        const marine = c.biome === 'ocean' || MARINE_BIOMES.includes(c.biome);
        if (
          marine &&
          profile.clayChance > 0 &&
          SEA_LEVEL - h <= 3 &&
          this.hash2i(wx, wz, 0x0c1a) < profile.clayChance
        ) {
          top = I.clay;
        }
        // 珊瑚礁浅滩贝砂贴面：与浅滩黏土同路径，走配置表
        if (
          marine &&
          profile.shallowPatchChance > 0 &&
          SEA_LEVEL - h <= 3 &&
          this.hash2i(wx, wz, 0x5be1) < profile.shallowPatchChance
        ) {
          top = profile.shallowPatchId;
        }
        // 荒芜的大陆：内陆风蚀地表贴面（荒原的灰沙斑块）。同一条 shallowPatch 配置，
        // 非海洋群系只在海平面以上的列生效，避免抢浅滩路径的语义
        if (
          !marine &&
          profile.shallowPatchChance > 0 &&
          h > SEA_LEVEL &&
          this.hash2i(wx, wz, 0x5be1) < profile.shallowPatchChance
        ) {
          top = profile.shallowPatchId;
        }

        const strata = profile.strataIds;
        // wobble 只依赖列坐标，是列常量：提到 y 循环外，避免每格重复做整数哈希
        const strataWobble = strata.length > 0 ? this.hash2i(wx, wz, 0x7c19) * 1.5 : 0;
        for (let y = 0; y <= h; y++) {
          let id: number;
          if (y === 0) {
            id = I.bedrock;
          } else if (y < h) {
            // 层状地貌（恶地）：按深度循环彩色陶瓦；其余群系保持「石头 + 3 层 filler」
            if (strata.length > 0) {
              id = strata[Math.floor((h - y) / 1.6 + strataWobble) % strata.length];
            } else {
              id = y < h - 3 ? I.stone : filler;
            }
            const cover = h - y;
            const minCover = 5;
            // 洞穴随「距地表深度」渐隐；水下地层完全不挖，
            // 否则会形成被海水压住的空气袋（玩家游过突然能呼吸、渲染出现水下空洞）
            const fade = h >= SEA_LEVEL ? smoothstep(minCover, minCover + 5, cover) : 0;
            if (fade > 0 && y > 3 && cover > 3) {
              const n1 = this.cave.noise3(wx / 26, y / 11, wz / 26);
              const n2 = this.cave2.noise3(wx / 16 + 50, y / 13, wz / 16 - 30);
              const tunnel = 1 - Math.abs(n1);
              if (tunnel > lerp(1.1, 0.905, fade) || n2 > lerp(1.1, 0.6, fade)) id = 0;
            }
          } else {
            id = top;
          }
          data[idx(lx, y, lz)] = id;
        }

        if (this.terrainMode === 'density' && h >= SEA_LEVEL) {
          this.applyDensityTerrain(ctx, data, lx, lz, c, wx, wz, top);
        }

        if (h < SEA_LEVEL) {
          for (let y = h + 1; y <= SEA_LEVEL; y++) data[idx(lx, y, lz)] = I.water;
        }
      }
    }
  }

  /**
   * 3D 密度场地形（v1.7 地形生成更新）。
   *
   * 设计约束（与 test/3d-experiments 的既有契约一致）：
   * - 保留 h 顶面作为树木 / 花草的稳定落脚点，h+1 / h+2 必须留空；
   * - 只在 h-3 以下挖三维洞穴，避免把地表挖成悬空薄片；
   * - 陡坡在 h+3 以上堆岩檐 / 岩桥，平地偶发浮空岩块，轮廓不再受高度场限制。
   */
  private applyDensityTerrain(
    ctx: GenContext,
    data: Uint16Array,
    lx: number,
    lz: number,
    c: ColumnInfo,
    wx: number,
    wz: number,
    top: number,
  ): void {
    const I = this.ids;
    const h = c.height;
    const idx = ctx.idx;

    // 1) 三维洞穴：在近地表以下用两组 3D 噪声掏出透镜状空腔，保留地表结壳；
    // 海洋列额外保留 5 格海床封顶，避免被海水压出的空气袋。
    const caveBottom = h < SEA_LEVEL ? h - 5 : h - 2;
    for (let y = Math.max(4, h - 18); y < caveBottom; y++) {
      const d = this.densityA.fbm3(wx / 18, y / 13, wz / 18, 2);
      const v = this.densityB.noise3(wx / 7.5 + y * 0.07, y / 5, wz / 7.5 - y * 0.05);
      if (d * 0.72 + v * 0.28 > 0.23) data[idx(lx, y, lz)] = 0;
    }

    // 2) 陡坡岩檐：坡度越大，向上方堆出的岩体越厚；顶面铺草，形成可站立的岩台。
    if (c.slope > 0.16 && h < H - 18) {
      const hill = smoothstep(0.16, 0.58, c.slope);
      const broad = this.densityA.fbm3(wx / 15 + 70, (h + 5) / 11, wz / 15 - 30, 2);
      const detail = this.densityB.noise3(wx / 9, (h + 3) / 7, wz / 9);
      const extra = Math.max(0, Math.floor((broad * 0.6 + detail * 0.4 + 0.24) * 7 * hill));
      const topY = Math.min(H - 2, h + extra);
      for (let y = h + 3; y <= topY; y++) {
        data[idx(lx, y, lz)] = y === topY ? top : I.stone;
      }
    }

    // 3) 浮空岩块：平地上方偶发的小岛，顶面铺草；概率低，避免遮天蔽日。
    if (h > SEA_LEVEL + 5) {
      const island = this.densityA.fbm3(wx / 27 + 140, (h + 16) / 19, wz / 27 - 90, 3);
      if (island > 0.47) {
        const lift = 5 + Math.floor((island - 0.47) * 18);
        const thick = 1 + Math.floor(this.densityB.noise3(wx / 8, (h + lift) / 6, wz / 8) * 2.2 + 2);
        const baseY = Math.min(H - 4, h + lift);
        const topY = Math.min(H - 2, baseY + thick);
        for (let y = baseY; y <= topY; y++) {
          data[idx(lx, y, lz)] = y === topY ? top : I.stone;
        }
      }
    }
  }

  // ---------- 阶段 2：矿脉 ----------

  private stageOres(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const veins: VeinSpec[] = [
      { id: I.coal, min: 6, max: 52, count: 16, size: 7, salt: 0x11a },
      { id: I.iron, min: 6, max: 40, count: 10, size: 6, salt: 0x22b },
      { id: I.gold, min: 5, max: 26, count: 5, size: 5, salt: 0x33c },
      { id: I.diamond, min: 4, max: 16, count: 2, size: 4, salt: 0x44d },
      // 深层偶发萤石晶洞，给地下一点自发光
      { id: I.glowstone, min: 8, max: 24, count: 2, size: 3, salt: 0x55e },
      // v1.4.0：铜 / 红石 / 青金石 / 花岗岩随深度分布，绿宝石只在高山
      { id: I.copper, min: 8, max: 50, count: 10, size: 7, salt: 0x66f },
      { id: I.redstone, min: 5, max: 22, count: 6, size: 5, salt: 0x77a },
      { id: I.lapis, min: 6, max: 32, count: 4, size: 5, salt: 0x88b },
      { id: I.emerald, min: 8, max: 42, count: 6, size: 4, salt: 0x99c, biome: 'alpine' },
      { id: I.granite, min: 5, max: 44, count: 8, size: 8, salt: 0xaad },
      // 矿产扩充：银偏中深层、锡偏浅中层，均受 oreRichness 统一控制
      { id: I.silver, min: 6, max: 30, count: 6, size: 5, salt: 0xbbe },
      { id: I.tin, min: 10, max: 46, count: 9, size: 7, salt: 0xccd },
    ];
    for (const v of veins) {
      if (v.id === 0) continue; // 自定义注册表缺少该方块时静默跳过
      const count = Math.round(v.count * this.opt.oreRichness);
      for (let i = 0; i < count; i++) {
        const rng = mulberry32(this.hashInt(ctx.cx, ctx.cz, v.salt, i));
        const lx = 1 + ((rng() * (CS - 2)) | 0);
        const lz = 1 + ((rng() * (CS - 2)) | 0);
        const wx = ctx.x0 + lx;
        const wz = ctx.z0 + lz;
        if (v.biome && this.biomeAt(wx, wz) !== v.biome) continue;
        // 用本区块中心的地形高度限制矿脉深度，避免穿出海床
        const h = this.height(wx, wz);
        const maxY = Math.min(v.max, h - 5);
        if (maxY < v.min) continue;
        let px = lx;
        let py = v.min + ((rng() * (maxY - v.min + 1)) | 0);
        let pz = lz;
        for (let k = 0; k < v.size; k++) {
          if (px < 0 || px >= CS || pz < 0 || pz >= CS || py < 1 || py >= H) break;
          // 限定群系的矿脉逐格校验，避免矿脉跨过群系边界（绿宝石不跑到山脚）
          if (!v.biome || this.biomeAt(ctx.x0 + px, ctx.z0 + pz) === v.biome) {
            const j = ctx.idx(px, py, pz);
            // 恶地用彩色陶瓦代替石头，允许煤 / 铁等替换底部的陶瓦层（废弃矿井效果）
            const top = data[j];
            const writable = top === I.stone || (ctx.at(px, pz).biome === 'mesa' && top !== 0 && top !== I.bedrock);
            if (writable) data[j] = v.id;
          }
          px += ((rng() * 3) | 0) - 1;
          py += ((rng() * 3) | 0) - 1;
          pz += ((rng() * 3) | 0) - 1;
        }
      }
    }
  }

  /**
   * 地下晶洞（矿产扩充）：球形空腔 + 内壁镶嵌紫水晶 + 中心萤石照明。
   * 作为矿脉阶段的附属结构，不新增 TERRAIN_STAGES 阶段、不动静态结构三件套契约。
   * 完全区块局部：中心限制在本区块内，半径不超过 3，跨区块边界不参与，
   * 因而无需邻块扫描且天然满足「生成顺序无关」。只替换石头，不碰地表 / 水 / 基岩。
   */
  private stageGeodes(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    if (!I.amethyst || !I.glowstone || this.opt.oreRichness <= 0) return;
    // 逐区块判定：约 12% 的区块藏一座晶洞，保持地下探索的稀有感
    if (this.hash2i(ctx.cx, ctx.cz, 0xd3e) >= 0.12) return;
    const rng = mulberry32(this.hashInt(ctx.cx, ctx.cz, 0xd4f, 0));
    // 球心固定在区块中部（≥4、≤11），半径 3，保证整个球在 [1,14] 内不跨界
    const cxl = 4 + ((rng() * 8) | 0);
    const czl = 4 + ((rng() * 8) | 0);
    const cy = 10 + ((rng() * 17) | 0); // 10~26 的地下深度
    const R = 3;
    const minY = Math.max(4, cy - R);
    const maxY = Math.min(H - 2, cy + R);
    // 第一遍：统计可替换石头数；不足则整座跳过，避免晶洞落在洞穴里只剩零星几格
    let stoneCount = 0;
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy + dz * dz > R * R) continue;
          const lx = cxl + dx,
            lz = czl + dz;
          if (lx < 1 || lx >= CS - 1 || lz < 1 || lz >= CS - 1) continue;
          if (data[ctx.idx(lx, y, lz)] === I.stone) stoneCount++;
        }
      }
    }
    // 中心必须是实心石头，否则第二遍的萤石光源会被跳过，违背「中心照明」契约
    if (stoneCount < 24 || data[ctx.idx(cxl, cy, czl)] !== I.stone) return;
    // 第二遍：外壳一圈紫水晶，内部掏空成晶洞；中心放萤石提供光源
    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > R * R) continue;
          const lx = cxl + dx;
          const lz = czl + dz;
          if (lx < 1 || lx >= CS - 1 || lz < 1 || lz >= CS - 1) continue;
          const j = ctx.idx(lx, y, lz);
          if (data[j] !== I.stone) continue; // 只吃石头，保留洞穴 / 水 / 其他矿脉
          if (d2 >= (R - 1) * (R - 1)) data[j] = I.amethyst;
          else if (d2 === 0) data[j] = I.glowstone;
          else data[j] = 0;
        }
      }
    }
  }

  // ---------- 阶段 3：跨区块树木 ----------

  private stageTrees(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, idx, groundAt } = ctx;
    // 多扫一个格子：邻区块中心的树冠可能伸进本区块
    const gx0 = Math.floor((x0 - PAD - TREE_CELL) / TREE_CELL);
    const gx1 = Math.floor((x0 + CS + PAD) / TREE_CELL);
    const gz0 = Math.floor((z0 - PAD - TREE_CELL) / TREE_CELL);
    const gz1 = Math.floor((z0 + CS + PAD) / TREE_CELL);
    const logOf = (s: TreeSpecies) =>
      s === 'birch'
        ? I.birchLog
        : s === 'spruce'
          ? I.spruceLog
          : s === 'acacia'
            ? I.acaciaLog
            : s === 'cherry'
              ? I.cherryLog
              : s === 'palm'
                ? I.palmLog
                : s === 'mangrove'
                  ? I.mangroveLog
                  : s === 'dead'
                    ? I.deadLog
                    : s === 'oasis_palm'
                      ? I.oasisPalm
                      : I.log;
    const leafOf = (s: TreeSpecies) =>
      s === 'birch'
        ? I.birchLeaves
        : s === 'spruce'
          ? I.spruceLeaves
          : s === 'acacia'
            ? I.acaciaLeaves
            : s === 'cherry'
              ? I.cherryLeaves
              : s === 'palm'
                ? I.palmLeaves
                : s === 'mangrove'
                  ? I.mangroveLeaves
                  : s === 'dead'
                    ? I.deadLeaves
                    : s === 'oasis_palm'
                      ? I.oasisPalm
                      : I.leaves;

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const rDen = this.hash2i(gx, gz, 0x7a1c);
        const rJx = this.hash2i(gx, gz, 0x1b33);
        const rJz = this.hash2i(gx, gz, 0x2c47);
        const wx = gx * TREE_CELL + 1 + ((rJx * (TREE_CELL - 2)) | 0);
        const wz = gz * TREE_CELL + 1 + ((rJz * (TREE_CELL - 2)) | 0);
        const b = this.base(wx, wz);
        const density = this.opt.treeDensity[b.biome] ?? 0;
        if (density <= 0 || rDen > density) continue;
        if (b.height <= SEA_LEVEL || b.height + 14 >= H) continue;
        if (this.slopeAt(wx, wz) > 0.45) continue;

        const species = this.pickTreeSpecies(b.biome, this.hash2i(gx, gz, 0x2f61));
        if (!species) continue;

        // 同一棵树在任何区块里都用同一随机序列，保证跨区块裁剪结果一致
        const rng = mulberry32((Math.imul(wx, 73856093) ^ Math.imul(wz, 19349663) ^ this.seed) | 0);
        const shape = buildTree(species, rng);
        const baseY = groundAt(wx, wz) + 1;
        let maxDy = 0;
        for (const blk of shape) if (blk.dy > maxDy) maxDy = blk.dy;
        if (baseY + maxDy >= H) continue;

        for (const blk of shape) {
          const lx = wx + blk.dx - x0;
          const lz = wz + blk.dz - z0;
          const yy = baseY + blk.dy;
          if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || yy < 1 || yy >= H) continue;
          if (blk.kind === 'log') {
            data[idx(lx, yy, lz)] = logOf(species);
            continue;
          }
          // 树冠不覆盖地形、不覆盖其他树干；只写入空气
          if (yy <= groundAt(wx + blk.dx, wz + blk.dz)) continue;
          const j = idx(lx, yy, lz);
          if (data[j] === 0) data[j] = leafOf(species);
        }
      }
    }
  }

  /** 按群系权重选择树种；该群系没有配置树种时返回 null */
  private pickTreeSpecies(biome: BiomeId, r: number): TreeSpecies | null {
    const p = this.profiles[biome];
    if (p.treeTotal <= 0 || p.trees.length === 0) return null;
    let acc = 0;
    for (const t of p.trees) {
      acc += t.weight;
      if (r < acc) return t.species;
    }
    return p.trees[p.trees.length - 1].species;
  }

  // ---------- 阶段 4：地表装饰（按群系配置表） ----------

  private stageDecorate(ctx: GenContext, data: Uint16Array): void {
    const I = this.ids;
    const { x0, z0, at, idx, groundAt } = ctx;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const c = at(lx, lz);
        const h = c.height;
        if (h + 1 >= H) continue;
        const profile = this.profiles[c.biome];
        const wx = x0 + lx;
        const wz = z0 + lz;

        // 地下弱光植物：深处空气洞穴里成片生长，给地下一点生气（不占用地表装饰）
        if (profile.caveChance > 0 && h > SEA_LEVEL + 6 && this.hash2i(wx, wz, 0xcafe) < profile.caveChance) {
          const span = h - 8;
          if (span > 1) {
            // 一列最多试 4 个深度，命中洞穴空洞就停；避免依赖单个采样点而几乎不生成
            for (let attempt = 0; attempt < 4; attempt++) {
              const y = 4 + ((this.hash2i(wx, wz, 0xcb01 + attempt) * span) | 0);
              if (y < 2 || y >= h - 3) continue;
              const j = idx(lx, y, lz);
              if (data[j] !== 0 || data[idx(lx, y - 1, lz)] === 0) continue;
              let acc = 0;
              const rc = this.hash2i(wx, wz, 0xcb00);
              for (const pl of profile.cavePlants) {
                acc += pl.weight;
                if (rc >= acc) continue;
                data[j] = pl.id;
                break;
              }
              break;
            }
          }
        }

        // 水下装饰：海草 / 海带长在海床上，浅水水面铺睡莲
        if (h < SEA_LEVEL) {
          // 珊瑚礁：海底撒珊瑚块小簇（1~2 层，颜色由列哈希挑）；先于水生植物落格
          if (
            profile.coralPatchChance > 0 &&
            this.hash2i(wx, wz, 0xc04a) < profile.coralPatchChance &&
            data[idx(lx, h + 1, lz)] === I.water
          ) {
            const cid = profile.coralPatchIds[(this.hash2i(wx, wz, 0xc04b) * profile.coralPatchIds.length) | 0];
            if (cid) {
              data[idx(lx, h + 1, lz)] = cid;
              if (this.hash2i(wx, wz, 0xc04c) < 0.4 && h + 2 < SEA_LEVEL && data[idx(lx, h + 2, lz)] === I.water) {
                data[idx(lx, h + 2, lz)] = cid;
              }
            }
          }
          // 冰冻海洋：海面浮冰——低频噪声铺成片，内部混霜冰、边缘退化成薄冰，冰下保持水体
          if (c.biome === 'frozen_ocean' && I.ice) {
            const floeN = this.floe.fbm2(wx / 64 + 11, wz / 64 - 7, 2);
            const surf = idx(lx, SEA_LEVEL, lz);
            if (floeN > 0.12 && data[surf] === I.water) {
              if (floeN > 0.2) {
                const frost = I.frostIce || I.ice;
                data[surf] = this.hash2i(wx, wz, 0x0f10) < 0.35 ? frost : I.ice;
              } else if (I.thinIce) {
                data[surf] = I.thinIce;
              }
            }
          }
          if (
            profile.waterPlantTotal > 0 &&
            profile.waterPlantChance > 0 &&
            data[idx(lx, h + 1, lz)] === I.water &&
            this.hash2i(wx, wz, 0x0cea) < profile.waterPlantChance
          ) {
            let acc = 0;
            const r = this.hash2i(wx, wz, 0x0ceb);
            for (const pl of profile.waterPlants) {
              acc += pl.weight;
              if (r >= acc) continue;
              if (pl.id === I.kelp) {
                // 海带成列向上生长，最多长到水面
                const n = 2 + ((this.hash2i(wx, wz, 0x0cec) * 4) | 0);
                for (let k = 0; k < n; k++) {
                  const y = h + 1 + k;
                  if (y > SEA_LEVEL) break;
                  const j = idx(lx, y, lz);
                  if (data[j] !== I.water) break;
                  data[j] = pl.id;
                }
              } else {
                data[idx(lx, h + 1, lz)] = pl.id;
              }
              break;
            }
          }
          if (
            profile.lilyChance > 0 &&
            SEA_LEVEL - h <= 3 &&
            profile.floaterTotal > 0 &&
            this.hash2i(wx, wz, 0x1a7e) < profile.lilyChance &&
            SEA_LEVEL + 1 < H &&
            data[idx(lx, SEA_LEVEL + 1, lz)] === 0
          ) {
            let acc = 0;
            const rf = this.hash2i(wx, wz, 0x1a7f);
            for (const fl of profile.floaters) {
              acc += fl.weight;
              if (rf >= acc) continue;
              if (fl.id) data[idx(lx, SEA_LEVEL + 1, lz)] = fl.id;
              break;
            }
          }
          continue;
        }

        // 顶面必须是本群系配置的地表方块：陡坡露石 / 雪线不会被花草覆盖
        if (data[idx(lx, h, lz)] !== profile.surface) continue;
        if (data[idx(lx, h + 1, lz)] !== 0) continue;

        // 花之森林签名花：花丘顶部显式种下簇花，抬升 3 必种、抬升 2 按哈希概率种。
        // 同一花丘至少一朵；上述空气检查保证不会覆盖树干或树叶。
        if (c.biome === 'flower_forest') {
          const lift = this.flowerLift(wx, wz, c.biome);
          if (lift >= 2 && h + 1 < H && (lift >= 3 || this.hash2i(wx, wz, 0xb100) < 0.6)) {
            data[idx(lx, h + 1, lz)] = I.bloom_cluster;
            continue;
          }
        }

        // 甘蔗：紧邻水面的浅岸（含与水面同高的沙滩），1~2 格高
        if (
          profile.caneChance > 0 &&
          h >= SEA_LEVEL &&
          h <= SEA_LEVEL + 3 &&
          this.hash2i(wx, wz, 0x6a1e) < profile.caneChance &&
          this.nearWater(wx, wz, h, groundAt)
        ) {
          const n = this.hash2i(wx, wz, 0x6a1f) < 0.5 ? 2 : 1;
          for (let k = 0; k < n && h + 1 + k < H; k++) {
            const j = idx(lx, h + 1 + k, lz);
            if (data[j] !== 0) break;
            data[j] = I.cane;
          }
          continue;
        }

        if (h <= SEA_LEVEL) continue;

        // 沙漠仙人掌：成列 1~3 格
        if (profile.cactusChance > 0 && c.slope <= 0.35 && this.hash2i(wx, wz, 0xcac7) < profile.cactusChance) {
          const n = 1 + ((this.hash2i(wx, wz, 0xcac8) * 3) | 0);
          for (let k = 0; k < n && h + 1 + k < H; k++) {
            const j = idx(lx, h + 1 + k, lz);
            if (data[j] !== 0) break;
            data[j] = I.cactus;
          }
          continue;
        }

        // 南瓜：草甸 / 森林地表的稀有野生成丛，也是南瓜藤生长机制的种子来源
        if (profile.pumpkinChance > 0 && c.slope <= 0.4 && this.hash2i(wx, wz, 0x9c3d) < profile.pumpkinChance) {
          data[idx(lx, h + 1, lz)] = I.pumpkin;
          continue;
        }

        // 花圃：以网格点为圆心成片生成花卉，同片以同一花色为主，观感更像花海
        if (profile.flowerBedTotal > 0 && c.slope <= 0.5) {
          const bed = this.bedPlantAt(wx, wz, profile);
          if (bed) {
            data[idx(lx, h + 1, lz)] = bed;
            continue;
          }
        }

        if (c.slope > 0.5) continue;
        if (profile.plantTotal <= 0) continue;
        const r = this.hash2i(wx, wz, 0x51ed);
        let acc = 0;
        for (const pl of profile.plants) {
          acc += pl.weight;
          if (r < acc) {
            data[idx(lx, h + 1, lz)] = pl.id;
            break;
          }
        }
      }
    }
  }

  /**
   * 花圃取样：检查本列附近的候选花圃中心，返回命中的花卉 id（0 表示不在花圃内）。
   * 中心与花色全部由世界坐标哈希决定，区块生成顺序不影响结果。
   */
  private bedPlantAt(wx: number, wz: number, profile: ResolvedProfile): number {
    const r = profile.flowerBedRadius;
    if (r <= 0) return 0;
    const gx0 = Math.floor((wx - r) / FLOWER_CELL);
    const gx1 = Math.floor((wx + r) / FLOWER_CELL);
    const gz0 = Math.floor((wz - r) / FLOWER_CELL);
    const gz1 = Math.floor((wz + r) / FLOWER_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        if (this.hash2i(gx, gz, 0x7b0c) >= profile.flowerBedChance) continue;
        const cx = gx * FLOWER_CELL + 1 + ((this.hash2i(gx, gz, 0x7b0d) * (FLOWER_CELL - 2)) | 0);
        const cz = gz * FLOWER_CELL + 1 + ((this.hash2i(gx, gz, 0x7b0e) * (FLOWER_CELL - 2)) | 0);
        const d = Math.max(Math.abs(wx - cx), Math.abs(wz - cz));
        if (d > r) continue;
        // 边缘稀疏：花圃轮廓不是方块，边缘按概率留白
        if (d === r && this.hash2i(wx, wz, 0x7b0f) < 0.45) continue;
        // 18% 的植株换成另一花色，避免整片颜色过于机械
        const mixed = this.hash2i(wx, wz, 0x7b10) < 0.18;
        const pick = (mixed ? this.hash2i(wx, wz, 0x7b11) : this.hash2i(gx, gz, 0x7b12)) * profile.flowerBedTotal;
        let acc = 0;
        for (const pl of profile.flowerBedPlants) {
          acc += pl.weight;
          if (pick >= acc) continue;
          if (pl.id) return pl.id;
          return 0;
        }
        return profile.flowerBedPlants[profile.flowerBedPlants.length - 1].id;
      }
    }
    return 0;
  }

  /** 四邻中是否有比自己更低的水面（甘蔗只长在临水浅岸） */
  private nearWater(wx: number, wz: number, height: number, groundAt: (wx: number, wz: number) => number): boolean {
    return (
      groundAt(wx + 1, wz) < height ||
      groundAt(wx - 1, wz) < height ||
      groundAt(wx, wz + 1) < height ||
      groundAt(wx, wz - 1) < height
    );
  }

  // ---------- 阶段 5：静态结构（世界网格哈希 + 跨区块裁剪） ----------

  private stageStructures(ctx: GenContext, data: Uint16Array): void {
    const { x0, z0, idx } = ctx;
    for (let ki = 0; ki < STRUCTURE_KINDS.length; ki++) {
      const kind = STRUCTURE_KINDS[ki];
      const cell = STRUCTURE_CELL[kind];
      const salt = STRUCTURE_SALT[kind];
      const depth = STRUCTURE_DEPTH[kind];
      // 多扫相邻的候选格：原点在邻格的结构也可能伸进本区块
      const gx0 = Math.floor((x0 - cell) / cell);
      const gx1 = Math.floor((x0 + CS + cell) / cell);
      const gz0 = Math.floor((z0 - cell) / cell);
      const gz1 = Math.floor((z0 + CS + cell) / cell);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          if (this.hash2i(gx, gz, salt) >= STRUCTURE_CHANCE[kind]) continue;
          const wx = gx * cell + 1 + ((this.hash2i(gx, gz, salt + 1) * (cell - 2)) | 0);
          const wz = gz * cell + 1 + ((this.hash2i(gx, gz, salt + 2) * (cell - 2)) | 0);
          // 深邃之海：沉船 / 海底遗迹走独立的水下放置路径（不掏空、不整平、覆盖水体）
          if (kind === 'shipwreck' || kind === 'ocean_ruins') {
            this.placeUnderwaterStructure(kind, wx, wz, ctx, data);
            continue;
          }
          const originBiome = this.biomeAt(wx, wz);
          if (originBiome === 'ocean' || originBiome === 'beach') continue;
          // v1.6.5 草原生态：列于 STRUCTURE_BIOMES 的结构只在指定群系出现
          const allowedBiomes = STRUCTURE_BIOMES[kind];
          if (allowedBiomes && !allowedBiomes.includes(originBiome)) continue;
          const originHeight = this.height(wx, wz);
          if (kind === 'village_house' || kind === 'tropical_ruin' || kind === 'wasteland_ruin') {
            if (originHeight <= SEA_LEVEL || this.slopeAt(wx, wz) > 0.35) continue;
          } else if (originHeight - depth < 5) {
            continue;
          }
          const palette =
            kind === 'village_house' || kind === 'haystack' || kind === 'abandoned_barn' || kind === 'ranch_paddock'
              ? paletteFor(originBiome)
              : kind === 'tropical_ruin'
                ? TROPIC_RUIN_PALETTE
                : kind === 'wasteland_ruin'
                  ? WASTELAND_RUIN_PALETTE
                  : kind === 'mineshaft'
                    ? MINE_PALETTE
                    : DUNGEON_PALETTE;
          const shape = buildStructure(kind, palette);
          const baseY = originHeight - depth;
          // 群系 / 出生点按整座结构判定一次：逐格跳过会让跨区块结构在群系边界
          // 上只写半座，接缝两侧同一座结构不一致。
          let unsuitable = false;
          for (let dz = 0; dz < shape.depth && !unsuitable; dz++) {
            for (let dx = 0; dx < shape.width; dx++) {
              const bx = wx + dx;
              const bz = wz + dz;
              const b = this.biomeAt(bx, bz);
              if (b === 'ocean' || b === 'beach' || (kind === 'village_house' && Math.hypot(bx, bz) <= 16)) {
                unsuitable = true;
                break;
              }
            }
          }
          if (unsuitable) continue;

          if (kind === 'village_house' || kind === 'tropical_ruin' || kind === 'wasteland_ruin') {
            // 按原点高度整平地基：低处补地板下的实心，高处削到基面 -1
            this.flattenFootprint(ctx, data, shape, wx, wz, baseY, this.ids[palette.floor]);
          } else {
            // 地下结构先掏空包围盒（基岩 y=0 不动），否则墙会被地形吞掉
            for (let dz = 0; dz < shape.depth; dz++) {
              for (let dx = 0; dx < shape.width; dx++) {
                const bx = wx + dx;
                const bz = wz + dz;
                const lx = bx - x0;
                const lz = bz - z0;
                if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) continue;
                for (let y = Math.max(1, baseY); y < Math.min(H, baseY + shape.height); y++) {
                  data[idx(lx, y, lz)] = 0;
                }
              }
            }
          }

          // 模板形状固定：所有区块对同一 (gx,gz) 写同一份方块，跨区块接缝自然一致
          this.writeTemplate(ctx, data, shape, wx, wz, baseY);
        }
      }
    }

    // 村庄簇：独立网格（VILLAGE.cell），候选格内的整村布局由 villageLayout 派生
    {
      const cell = VILLAGE.cell;
      const gx0 = Math.floor((x0 - cell) / cell);
      const gx1 = Math.floor((x0 + CS + cell) / cell);
      const gz0 = Math.floor((z0 - cell) / cell);
      const gz1 = Math.floor((z0 + CS + cell) / cell);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const layout = this.villageAt(gx, gz);
          if (layout) this.placeVillage(layout, ctx, data);
        }
      }
    }
  }

  /** 按 baseY 整平模板占地：低处补地板下的实心，高处削到基面以下（跨区块裁剪） */
  private flattenFootprint(
    ctx: GenContext,
    data: Uint16Array,
    shape: StructureTemplate,
    wx: number,
    wz: number,
    baseY: number,
    floor: number,
  ): void {
    const { x0, z0, idx, groundAt } = ctx;
    for (let dz = 0; dz < shape.depth; dz++) {
      for (let dx = 0; dx < shape.width; dx++) {
        const bx = wx + dx;
        const bz = wz + dz;
        const lx = bx - x0;
        const lz = bz - z0;
        if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) continue;
        const ground = groundAt(bx, bz);
        if (ground < baseY) {
          for (let y = ground + 1; y <= baseY; y++) data[idx(lx, y, lz)] = floor;
        } else {
          for (let y = baseY + 1; y <= ground; y++) data[idx(lx, y, lz)] = 0;
        }
      }
    }
  }

  /** 把模板方块写入区块（跨区块裁剪；同一 (wx,wz,baseY) 永远写同一份方块） */
  private writeTemplate(
    ctx: GenContext,
    data: Uint16Array,
    shape: StructureTemplate,
    wx: number,
    wz: number,
    baseY: number,
  ): void {
    const { x0, z0, idx } = ctx;
    for (const blk of shape.blocks) {
      const lx = wx + blk.dx - x0;
      const lz = wz + blk.dz - z0;
      const y = baseY + blk.dy;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) continue;
      const blockId = this.ids[blk.block];
      if (!blockId) continue;
      data[idx(lx, y, lz)] = blockId;
    }
  }

  /**
   * 候选格 (gx,gz) 是否成村；成村则返回布局（结果带缓存）。
   * 整村一次性判定：群系 / 坡度 / 出生点任一不满足则整村不生成，避免跨区块只写半村。
   * 实体侧（村民生成）与 Worker 区块生成都走这里，保证两边看到同一批村庄。
   */
  villageAt(gx: number, gz: number): VillageLayout | null {
    if (this.isFlat) return null;
    const key = `${gx},${gz}`;
    const cached = this.villageCache.get(key);
    if (cached !== undefined) return cached;
    const layout = this.resolveVillage(gx, gz);
    evictOldest(this.villageCache);
    this.villageCache.set(key, layout);
    return layout;
  }

  private resolveVillage(gx: number, gz: number): VillageLayout | null {
    if (villageHash(this.seed, gx, gz, VILLAGE.salt) >= VILLAGE.chance) return null;
    const layout = villageLayout(gx, gz, this.seed);
    if (Math.hypot(layout.cx, layout.cz) <= VILLAGE.spawnClear) return null;
    const centerBiome = this.biomeAt(layout.cx, layout.cz);
    if (centerBiome === 'ocean' || centerBiome === 'beach') return null;
    if (this.surfaceHeight(layout.cx, layout.cz) <= SEA_LEVEL) return null;
    if (this.slopeAt(layout.cx, layout.cz) > VILLAGE.maxSlope) return null;
    // 房屋占地逐列判定（与 house 结构同口径：整座不跨 ocean / beach）
    for (const slot of layout.houses) {
      const w = slot.rot % 2 === 0 ? 9 : 6;
      const d = slot.rot % 2 === 0 ? 6 : 9;
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          const b = this.biomeAt(slot.x + dx, slot.z + dz);
          if (b === 'ocean' || b === 'beach') return null;
        }
      }
    }
    // 村界圆内抽样（步长 2）：村道 / 村民活动范围不落水
    for (let dz = -layout.radius; dz <= layout.radius; dz += 2) {
      for (let dx = -layout.radius; dx <= layout.radius; dx += 2) {
        if (dx * dx + dz * dz > layout.radius * layout.radius) continue;
        const b = this.biomeAt(layout.cx + dx, layout.cz + dz);
        if (b === 'ocean' || b === 'beach') return null;
      }
    }
    return layout;
  }

  /** 落一座村：广场与小径铺砾石，水井 / 路灯 / 房屋各自整平后写模板 */
  private placeVillage(layout: VillageLayout, ctx: GenContext, data: Uint16Array): void {
    const palette = paletteFor(this.biomeAt(layout.cx, layout.cz));
    const gravel = this.ids.gravel;
    const cobble = this.ids.cobblestone;
    const { x0, z0, idx, groundAt } = ctx;

    // 村道只替换地表方块，不改高度
    const paint = (wx: number, wz: number) => {
      const lx = wx - x0;
      const lz = wz - z0;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) return;
      const g = groundAt(wx, wz);
      if (g < 1 || g >= H || !gravel) return;
      data[idx(lx, g, lz)] = gravel;
    };
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) paint(layout.cx + dx, layout.cz + dz);
    }

    const centerOf = (slot: { x: number; z: number; rot: number }) => ({
      x: slot.x + (slot.rot % 2 === 0 ? 4 : 3),
      z: slot.z + (slot.rot % 2 === 0 ? 3 : 4),
    });

    for (const slot of layout.houses) {
      const c = centerOf(slot);
      const steps = Math.max(Math.abs(c.x - layout.cx), Math.abs(c.z - layout.cz));
      for (let i = 0; i <= steps; i++) {
        const t = steps === 0 ? 0 : i / steps;
        paint(Math.round(layout.cx + (c.x - layout.cx) * t), Math.round(layout.cz + (c.z - layout.cz) * t));
      }
    }

    const well = buildWell(palette);
    const wellY = this.surfaceHeight(layout.cx, layout.cz);
    this.flattenFootprint(ctx, data, well, layout.cx - 1, layout.cz - 1, wellY, cobble);
    this.writeTemplate(ctx, data, well, layout.cx - 1, layout.cz - 1, wellY);

    const lamp = buildLamp();
    for (const l of layout.lamps) {
      const y = this.surfaceHeight(l.x, l.z);
      this.flattenFootprint(ctx, data, lamp, l.x, l.z, y, cobble);
      this.writeTemplate(ctx, data, lamp, l.x, l.z, y);
    }

    for (const slot of layout.houses) {
      const shape = rotateStructure(buildStructure('village_house', palette), slot.rot);
      const c = centerOf(slot);
      const baseY = this.surfaceHeight(c.x, c.z);
      this.flattenFootprint(ctx, data, shape, slot.x, slot.z, baseY, this.ids[palette.floor]);
      this.writeTemplate(ctx, data, shape, slot.x, slot.z, baseY);
    }
  }

  /**
   * 水下结构（深邃之海）：沉船 / 海底遗迹。
   * 与陆地结构三件套完全不同的放置语义：
   * - 原点海床必须淹没足够深（SEA_LEVEL - h ≥ 6）且坡度平缓；
   * - 整座脚印逐格校验「仍在水下且是海洋群系」，两侧区块对同一座结构结论一致；
   * - 不掏空包围盒：内部保持水体，模板方块直接覆盖水体落格（浸水遗迹质感）；
   * - 海底遗迹的中央气泡柱从模板顶延伸到海面，只写水格（不顶碎地形与浮冰）。
   */
  private placeUnderwaterStructure(
    kind: 'shipwreck' | 'ocean_ruins',
    wx: number,
    wz: number,
    ctx: GenContext,
    data: Uint16Array,
  ): void {
    const { x0, z0, idx } = ctx;
    const seabed = this.base(wx, wz).height;
    if (seabed < 4 || SEA_LEVEL - seabed < 6) return;
    if (this.slopeAt(wx, wz) > 0.3) return;
    const palette = kind === 'shipwreck' ? SHIPWRECK_PALETTE : OCEAN_RUINS_PALETTE;
    const shape = buildStructure(kind, palette);
    // 沉船半埋：基面下沉一格，龙骨埋进海床；遗迹平铺在海床上
    const baseY = Math.max(2, kind === 'shipwreck' ? seabed - 1 : seabed);
    for (let dz = 0; dz < shape.depth; dz++) {
      for (let dx = 0; dx < shape.width; dx++) {
        const b = this.base(wx + dx, wz + dz);
        const marine = b.biome === 'ocean' || MARINE_BIOMES.includes(b.biome);
        if (!marine || b.height >= SEA_LEVEL - 3) return;
      }
    }
    for (const blk of shape.blocks) {
      const lx = wx + blk.dx - x0;
      const lz = wz + blk.dz - z0;
      const y = baseY + blk.dy;
      if (lx < 0 || lx >= CS || lz < 0 || lz >= CS || y < 1 || y >= H) continue;
      const blockId = this.ids[blk.block];
      if (!blockId) continue;
      data[idx(lx, y, lz)] = blockId;
    }
    if (kind === 'ocean_ruins') {
      // 中央供氧柱：模板里已有 baseY+1/+2 两格，这里接到海面下沿
      const colId = this.ids.bubble_column;
      const clx = wx + 4 - x0;
      const clz = wz + 4 - z0;
      if (!colId || clx < 0 || clx >= CS || clz < 0 || clz >= CS) return;
      for (let y = baseY + 3; y < SEA_LEVEL; y++) {
        if (data[idx(clx, y, clz)] === this.ids.water) data[idx(clx, y, clz)] = colId;
      }
    }
  }
}
