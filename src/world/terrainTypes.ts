/**
 * 地形类型与群系档案（自 generator.ts 拆分，纯声明 + 纯数据，无生成器运行时依赖）。
 *
 * 拆分动机（架构改进 R1）：generator.ts 曾超 2600 行，类型声明 / 群系表 / 生成器主体
 * 三类职责混在一处；本模块只承载「声明」。generator.ts 以 export * re-export 全部符号，
 * 所有既有 import 路径（src / test / mesh.worker）保持不变。
 */
import type { BlockId } from '../core/types';
import type { GeneratorVersionId } from './generatorVersion';
import type { WorldDescriptor } from './planet';
import type { StructureLootKind } from './structureLoot';
import type { VillageLayout } from './structures';
import type { TreeSpecies } from './trees';
import type { TerrainMode, WorldType } from './worldTypes';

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
  /**
   * P5-4：查询某坐标是否为本生成器放置的结构箱锚点（用于初始战利品池路由）；
   * 可选能力，自定义生成器不提供即不播种结构战利品。
   */
  structureChestKindAt?(x: number, y: number, z: number): StructureLootKind | null;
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
  | 'skerry'
  // 1.7.0 大陆：3 个大陆高地群系（末尾追加，既有 35 项顺序不动）
  | 'continental_plateau'
  | 'cloud_peaks'
  | 'continental_forest'
  // 岛屿更新：环礁群系（末尾追加，既有 38 项顺序不动）
  | 'atoll'
  // 1.6.12 行星式内容更新：4 个星象群系（末尾追加，既有 39 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'aurora_tundra'
  | 'starlit_meadow'
  | 'meteor_wastes'
  | 'star_reef'
  // 1.6.13 溶洞更新：2 个喀斯特群系（末尾追加，既有 43 项顺序不动；存档 / 诊断按字符串记录 biome 名）
  | 'karst_peak'
  | 'karst_spring';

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
  /** 1.7.0 大陆：稀有大陆板块数量，0 关闭；旧档缺省 1 */
  continents?: number;
  /** 1.7.0 大陆：大陆山体抬升倍率；旧档缺省 1 */
  continentHeight?: number;
  /** 1.7.0 行星：有限双轴环绕的世界描述；旧档缺省 infinite */
  planet?: WorldDescriptor;
  /** 岛屿更新：显式生成器版本；仅 classic-v3-islands 叠加岛屿剖面，旧档缺省回推旧版本 */
  generatorVersion?: GeneratorVersionId;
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
  continents: 1,
  continentHeight: 1,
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
    // 岛屿更新：环礁为低平珊瑚岛，无乔木
    atoll: 0,
    // 1.6.12 行星式内容更新：极光冻原疏植云杉、星辉草甸疏植白桦，陨星荒原 / 星辉礁无乔木
    aurora_tundra: 0.06,
    starlit_meadow: 0.1,
    meteor_wastes: 0,
    star_reef: 0,
    // 1.6.13 溶洞更新：峰林石山疏植橡树、溶洞泉谷疏林
    karst_peak: 0.05,
    karst_spring: 0.12,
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
  /** 洞穴顶部悬挂植物权重（钟乳石 / 滴藤）：在空气格上方有实心支撑的洞顶放置 */
  ceilingPlants?: readonly { name: string; weight: number }[];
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
export const MARINE_BIOMES: readonly BiomeId[] = [
  'deep_ocean',
  'coral_reef',
  'kelp_forest',
  'frozen_ocean',
  'star_reef',
];

/**
 * 薄雪覆盖群系（P4-G）：属于寒冷气候、地表会被薄雪层覆盖的群系。
 *
 * 规则细节在 generator.stageSnowLayer：地表为完整实心方块、且不是冰雪家族时，
 * 在装饰阶段之后追加一层 1/8 高的薄雪（snow_layer）。已有整块雪 / 冰地表的群系
 * （alpine / snowpeak / cloud_peaks / glacier 等）由「非冰雪」判定自然跳过，
 * 因此既有雪原表现不变；列表包含它们只是显式声明气候归属。
 */
export const SNOW_COVER_BIOMES: readonly BiomeId[] = [
  'snowy_tundra',
  'snowy_taiga',
  'alpine',
  'snowpeak',
  'cloud_peaks',
  'glacier',
  'frozen_ocean',
  'distant_ridge',
  'continental_forest',
  'continental_plateau',
];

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
      // 「灌木丛与草丛」：平原草甸上的灌木与草丛
      { name: 'hazel_bush', weight: 0.003 },
      { name: 'currant_bush', weight: 0.0025 },
      { name: 'blue_fescue', weight: 0.02 },
      { name: 'tufted_hairgrass', weight: 0.018 },
      { name: 'fountain_grass', weight: 0.012 },
      { name: 'clumping_grass', weight: 0.015 },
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
      // 「灌木丛与草丛」：林下醋栗灌木与丛生草
      { name: 'gooseberry_bush', weight: 0.003 },
      { name: 'tufted_hairgrass', weight: 0.015 },
      { name: 'fountain_grass', weight: 0.01 },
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
      { name: 'gooseberry_bush', weight: 0.0025 },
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
  // ---- 1.7.0 大陆：稀有大陆板块的高地群系，追加在末尾，既有 profile 不变 ----
  continental_plateau: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'tall_grass', weight: 0.025 },
      { name: 'fern', weight: 0.012 },
      { name: 'sage', weight: 0.008 },
      { name: 'edelweiss', weight: 0.006 },
      { name: 'gentian', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
  },
  cloud_peaks: {
    surface: 'snow',
    filler: 'stone',
    plants: [
      { name: 'edelweiss', weight: 0.004 },
      { name: 'snow_lily', weight: 0.003 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
    cavePlants: [
      { name: 'glow_moss', weight: 0.4 },
      { name: 'glow_lichen', weight: 0.25 },
    ],
    caveChance: 0.04,
  },
  continental_forest: {
    surface: 'podzol',
    filler: 'dirt',
    plants: [
      { name: 'fern', weight: 0.035 },
      { name: 'tall_fern', weight: 0.025 },
      { name: 'sweet_berry_bush', weight: 0.01 },
      { name: 'lingonberry_bush', weight: 0.012 },
      { name: 'moss_carpet', weight: 0.015 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [
      { species: 'spruce', weight: 0.55 },
      { species: 'oak', weight: 0.3 },
      { species: 'birch', weight: 0.15 },
    ],
  },
  // ---- 岛屿更新：环礁（末尾追加，既有 profile 不变；字段齐全以过 biome-guard） ----
  atoll: {
    surface: 'sand',
    filler: 'sand',
    plants: [],
    clayChance: 0.25,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'tube_coral_fan', weight: 1 },
      { name: 'brain_coral_fan', weight: 0.8 },
      { name: 'bubble_coral_fan', weight: 0.6 },
      { name: 'seagrass', weight: 0.5 },
      { name: 'starfish', weight: 0.3 },
    ],
    waterPlantChance: 0.22,
    floaters: [{ name: 'lily_pad', weight: 1 }],
    lilyChance: 0.04,
    coralPatch: {
      chance: 0.12,
      blocks: ['tube_coral', 'brain_coral', 'bubble_coral', 'fire_coral', 'horn_coral'],
    },
    shallowPatch: { chance: 0.15, name: 'shell_sand' },
  },
  // ---- 行星式内容更新（1.6.12，4 个星象群系，末尾追加；改写谓词见 base 级联尾部）----
  // 极光冻原：积雪冻原的高纬变体——永冻土地表 + 极光晶簇荧光 + 极光冰斑
  aurora_tundra: {
    surface: 'permafrost',
    filler: 'permafrost',
    plants: [
      { name: 'aurora_moss', weight: 0.03 },
      { name: 'frost_lichen', weight: 0.022 },
      { name: 'polar_fern', weight: 0.014 },
      { name: 'aurora_crystal', weight: 0.006 },
      { name: 'ice_shards', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'spruce', weight: 1 }],
    shallowPatch: { chance: 0.08, name: 'aurora_ice' },
  },
  // 星辉草甸：平原温和带的荧光花海——草地 + 月华石浅斑 + 星辉晶簇夜光
  starlit_meadow: {
    surface: 'grass',
    filler: 'dirt',
    plants: [
      { name: 'glow_grass', weight: 0.05 },
      { name: 'starwort', weight: 0.02 },
      { name: 'moon_daisy', weight: 0.02 },
      { name: 'starberry_bush', weight: 0.012 },
      { name: 'star_crystal', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0.04,
    trees: [{ species: 'birch', weight: 1 }],
    shallowPatch: { chance: 0.07, name: 'moonlit_stone' },
  },
  // 陨星荒原：平原旱地的陨击遗迹——陨渣地表 + 陨星岩层 + 矿石 / 玻璃散落
  meteor_wastes: {
    surface: 'meteor_slag',
    filler: 'meteorite_rock',
    plants: [
      { name: 'meteorite_rock', weight: 0.006 },
      { name: 'meteorite_iron_ore', weight: 0.0035 },
      { name: 'crater_glass', weight: 0.003 },
      { name: 'star_crystal', weight: 0.002 },
      { name: 'dead_bush', weight: 0.003 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    strata: ['meteor_slag', 'meteorite_rock', 'meteor_slag', 'stone'],
  },
  // 星辉礁：暖浅海珊瑚礁的荧光变体——星辉珊瑚 + 海葵 + 星珠浅斑
  star_reef: {
    surface: 'sand',
    filler: 'sand',
    plants: [],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    waterPlants: [
      { name: 'star_coral_fan', weight: 0.8 },
      { name: 'glow_anemone', weight: 0.5 },
      { name: 'seagrass', weight: 0.4 },
    ],
    waterPlantChance: 0.3,
    coralPatch: {
      chance: 0.4,
      blocks: ['star_coral', 'tube_coral', 'brain_coral', 'bubble_coral'],
    },
    shallowPatch: { chance: 0.12, name: 'star_pearl_block' },
  },
  // ---- 溶洞更新（1.6.13，2 个喀斯特群系，末尾追加；改写谓词见 base 级联尾部）----
  // 峰林石山：石灰岩峰丛 + 钙华层理 + 溶洞晶簇 / 石笋，地下洞穴荧光植物丰富
  karst_peak: {
    surface: 'limestone',
    filler: 'limestone',
    plants: [
      { name: 'cave_fern', weight: 0.03 },
      { name: 'cave_mushroom', weight: 0.014 },
      { name: 'stalagmite', weight: 0.012 },
      { name: 'karst_crystal', weight: 0.004 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'oak', weight: 1 }],
    strata: ['limestone', 'limestone', 'travertine', 'limestone', 'dripstone_block', 'stone'],
    cavePlants: [
      { name: 'cave_moss', weight: 0.28 },
      { name: 'cave_fern', weight: 0.24 },
      { name: 'cave_mushroom', weight: 0.17 },
      { name: 'karst_crystal', weight: 0.12 },
      { name: 'stalagmite', weight: 0.1 },
      { name: 'cave_crystal_block', weight: 0.05 },
      { name: 'cave_moss_block', weight: 0.06 },
      { name: 'moonflower', weight: 0.05 },
      { name: 'glow_moss', weight: 0.05 },
      { name: 'glow_fern', weight: 0.04 },
    ],
    ceilingPlants: [
      { name: 'stalactite', weight: 0.55 },
      { name: 'drip_vine', weight: 0.45 },
    ],
    caveChance: 0.32,
    shallowPatch: { chance: 0.1, name: 'travertine' },
  },
  // 溶洞泉谷：草地覆盖的溶蚀谷地，石灰岩 / 钙华层理，地下溶洞生态最密
  karst_spring: {
    surface: 'grass',
    filler: 'limestone',
    plants: [
      { name: 'cave_fern', weight: 0.04 },
      { name: 'cave_mushroom', weight: 0.02 },
      { name: 'stalagmite', weight: 0.01 },
      { name: 'karst_crystal', weight: 0.005 },
    ],
    clayChance: 0,
    cactusChance: 0,
    caneChance: 0,
    trees: [{ species: 'oak', weight: 1 }],
    strata: ['limestone', 'limestone', 'river_stone', 'travertine', 'limestone', 'dripstone_block', 'stone'],
    cavePlants: [
      { name: 'cave_moss', weight: 0.26 },
      { name: 'cave_fern', weight: 0.22 },
      { name: 'cave_mushroom', weight: 0.19 },
      { name: 'karst_crystal', weight: 0.14 },
      { name: 'stalagmite', weight: 0.12 },
      { name: 'cave_crystal_block', weight: 0.05 },
      { name: 'cave_moss_block', weight: 0.07 },
      { name: 'blind_reed', weight: 0.05 },
      { name: 'moonflower', weight: 0.05 },
      { name: 'glow_moss', weight: 0.05 },
      { name: 'glow_fern', weight: 0.04 },
    ],
    ceilingPlants: [
      { name: 'stalactite', weight: 0.5 },
      { name: 'drip_vine', weight: 0.5 },
    ],
    caveChance: 0.4,
    shallowPatch: { chance: 0.08, name: 'travertine' },
  },
};

export interface ColumnBase {
  height: number;
  biome: BiomeId;
  temperature: number;
  humidity: number;
  /** 1.7.0 大陆板块权重 0~1；非大陆列为 0，未开启大陆的旧档也保持 0 */
  continental?: number;
}

/** 矿脉描述：只替换石头，biome 存在时限定群系（绿宝石仅高山） */
export interface VeinSpec {
  id: number;
  min: number;
  max: number;
  count: number;
  size: number;
  salt: number;
  biome?: BiomeId;
}

export interface ResolvedProfile {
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
  ceilingPlants: { id: number; weight: number }[];
  ceilingPlantTotal: number;
  caveChance: number;
  pumpkinChance: number;
  strataIds: number[];
  coralPatchChance: number;
  coralPatchIds: number[];
  shallowPatchChance: number;
  shallowPatchId: number;
}
