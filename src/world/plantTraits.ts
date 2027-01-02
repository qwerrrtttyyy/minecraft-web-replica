/**
 * 植物特性表（v1.4.1 植物能量体系）。
 *
 * 每种植物不再只是「长出来 / 不掉东西」的装饰：
 * - metabolism 决定能量来源：solar 靠光、hydro 靠水、fungal 靠阴暗；
 * - bloom 是「蓄能开花」阈值，达到后可采集额外产物；
 * - growthCost 是每次生长 / 蔓延消耗的能量，能量不足时规则不会执行；
 * - shareRadius / sharePower 构成根系能量网络，蓄满的植物会把富余能量输送给同类。
 *
 * 纯数据 + 纯函数，不依赖 World / DOM，便于测试与后续扩展新植物。
 */
export type PlantMetabolism = 'solar' | 'hydro' | 'fungal';

export interface PlantHarvest {
  /** 物品名，形如 item:nectar */
  item: string;
  count: number;
  /** 品系附加产出（如莓穗额外掉一串甜浆果）；缺省无 */
  extra?: PlantHarvest;
}

export interface PlantTrait {
  metabolism: PlantMetabolism;
  /** 蓄能开花阈值（0~100） */
  bloom: number;
  /** 每次生长 / 蔓延消耗的能量 */
  growthCost: number;
  /** 根系共享半径（0 不共享） */
  shareRadius: number;
  /** 单次共享的能量 */
  sharePower: number;
  /** 每次生长 / 蔓延消耗的土壤养分；缺省按 ceil(growthCost/3) 推导 */
  growthNutrient?: number;
  /** 能量枢纽：共享范围更大，是花园的「中心」 */
  hub?: boolean;
  /**
   * 花卉标记：蜜蜂寻花、花朵粒子与「花海」统计只认这个标记，
   * 避免把小麦 / 树苗 / 蘑菇误当成花。继承 flower 基类的条目自动为 true。
   */
  flower?: boolean;
  /**
   * 蜜蜂引力（0~8，单位≈格）：寻花评分时按 `距离² − 引力²` 扣减，
   * 让蜜蜂宁可多飞几格也优先落在蜜源花上。0 表示无偏好。
   */
  beeAttract?: number;
  /** 蓄能后右键 / 破坏时额外掉落的物品 */
  harvest?: PlantHarvest;
}

export const MAX_PLANT_ENERGY = 100;
/** 新植物 / 未跟踪植物的初始储能 */
export const START_PLANT_ENERGY = 32;
/** 夜间呼吸的能量下限：不会因为天黑而枯死 */
export const NIGHT_ENERGY_FLOOR = 20;
/** 采集一次消耗的能量 */
export const HARVEST_ENERGY_COST = 45;

const flower: PlantTrait = {
  metabolism: 'solar',
  bloom: 80,
  growthCost: 18,
  shareRadius: 2,
  sharePower: 12,
  flower: true,
  harvest: { item: 'item:nectar', count: 1 },
};

const crop: PlantTrait = { metabolism: 'solar', bloom: 80, growthCost: 20, shareRadius: 2, sharePower: 10 };
const sapling: PlantTrait = { metabolism: 'solar', bloom: 90, growthCost: 90, shareRadius: 2, sharePower: 12 };

/** 各植物特性；未列出的方块（空气 / 泥土 / 火把等）不参与能量循环 */
export const PLANT_TRAITS: Readonly<Record<string, PlantTrait>> = {
  // 花卉：蓄能开花后可采集花蜜
  // 花卉：逐株独立参数——早开 / 蓄能 / 枢纽 / 独特采收物各有分工
  poppy: { ...flower, bloom: 78, growthCost: 16, shareRadius: 2, sharePower: 11 },
  dandelion: { ...flower, bloom: 72, growthCost: 14, shareRadius: 2, sharePower: 10 },
  bluebell: { ...flower, bloom: 83, growthCost: 18, shareRadius: 2, sharePower: 12 },
  allium: { ...flower, bloom: 84, growthCost: 20, shareRadius: 2, sharePower: 13 },
  azure_bluet: { ...flower, bloom: 74, growthCost: 14, shareRadius: 1, sharePower: 8 },
  oxeye_daisy: { ...flower, bloom: 76, growthCost: 16, shareRadius: 2, sharePower: 10 },
  cornflower: {
    ...flower,
    bloom: 80,
    growthCost: 18,
    shareRadius: 2,
    sharePower: 12,
    harvest: { item: 'item:nectar', count: 2 },
  },
  lily_of_the_valley: {
    ...flower,
    bloom: 86,
    growthCost: 20,
    shareRadius: 2,
    sharePower: 13,
    harvest: { item: 'item:nectar', count: 2 },
  },
  tulip_red: { ...flower, bloom: 80, growthCost: 17, shareRadius: 2, sharePower: 11 },
  tulip_orange: { ...flower, bloom: 82, growthCost: 18, shareRadius: 2, sharePower: 12 },
  tulip_white: { ...flower, bloom: 79, growthCost: 17, shareRadius: 2, sharePower: 11 },
  tulip_pink: { ...flower, bloom: 84, growthCost: 19, shareRadius: 2, sharePower: 12 },
  lilac: { ...flower, bloom: 88, growthCost: 24, shareRadius: 3, sharePower: 15 },
  rose_bush: {
    ...flower,
    bloom: 86,
    growthCost: 22,
    shareRadius: 3,
    sharePower: 14,
    // 玫瑰果：玫瑰丛的独特产物，可酿玫瑰果茶
    harvest: { item: 'item:rose_hips', count: 2 },
  },
  peony: { ...flower, bloom: 84, growthCost: 21, shareRadius: 3, sharePower: 13 },
  // 向日葵是能量枢纽：共享半径 4、单次 24，给整片花园供能
  sunflower: {
    ...flower,
    bloom: 90,
    shareRadius: 4,
    sharePower: 24,
    hub: true,
    beeAttract: 4,
    harvest: { item: 'item:nectar', count: 2 },
  },
  // v1.6.0 花海扩充：温带 / 林下 / 雪线 / 沙岸花卉统一走太阳能开花体系
  // 薰衣草是温带花园的第二枢纽：半径 3、供能 14，撑起香草园的能量网络
  lavender: { ...flower, bloom: 84, growthCost: 19, shareRadius: 3, sharePower: 14, hub: true, beeAttract: 2 },
  buttercup: { ...flower, bloom: 70, growthCost: 12, shareRadius: 1, sharePower: 8 },
  forget_me_not: { ...flower, bloom: 68, growthCost: 12, shareRadius: 1, sharePower: 7 },
  marigold: { ...flower, bloom: 74, growthCost: 15, shareRadius: 2, sharePower: 9 },
  foxglove: { ...flower, bloom: 85, growthCost: 20, shareRadius: 3, sharePower: 14 },
  hollyhock: {
    ...flower,
    bloom: 88,
    growthCost: 24,
    shareRadius: 4,
    sharePower: 22,
    hub: true,
    harvest: { item: 'item:nectar', count: 2 },
  },
  violet: { ...flower, bloom: 70, growthCost: 14, shareRadius: 1, sharePower: 8 },
  wood_anemone: { ...flower, bloom: 71, growthCost: 14, shareRadius: 2, sharePower: 10 },
  wild_garlic: {
    ...flower,
    bloom: 70,
    growthCost: 14,
    shareRadius: 2,
    sharePower: 9,
    // 野蒜：林下药草，采收整株大蒜（可食 / 可入菜）
    harvest: { item: 'item:garlic', count: 1 },
  },
  hyacinth: {
    ...flower,
    bloom: 81,
    growthCost: 18,
    shareRadius: 2,
    sharePower: 12,
    harvest: { item: 'item:nectar', count: 2 },
  },
  snowdrop: { ...flower, bloom: 66, growthCost: 12, shareRadius: 1, sharePower: 8 },
  edelweiss: { metabolism: 'solar', bloom: 78, growthCost: 16, shareRadius: 2, sharePower: 10 },
  snow_lily: {
    ...flower,
    bloom: 86,
    growthCost: 22,
    shareRadius: 3,
    sharePower: 16,
    harvest: { item: 'item:nectar', count: 2 },
  },
  crocus: { ...flower, bloom: 62, growthCost: 12, shareRadius: 1, sharePower: 8 },
  gentian: { ...flower, bloom: 74, growthCost: 16, shareRadius: 2, sharePower: 10 },
  desert_marigold: { ...flower, bloom: 68, growthCost: 12, shareRadius: 1, sharePower: 8 },
  sea_thrift: { ...flower, bloom: 64, growthCost: 12, shareRadius: 1, sharePower: 8 },
  // 幽灵花在沙漠夜里发光，但仍靠阳光蓄能（发光只是观赏特性）
  ghost_flower: { ...flower, bloom: 76, growthCost: 18, shareRadius: 3, sharePower: 14 },
  // 草类：低阈值、低消耗，负责把能量网络铺开
  tall_grass: { metabolism: 'solar', bloom: 55, growthCost: 12, shareRadius: 1, sharePower: 8 },
  fern: { metabolism: 'solar', bloom: 50, growthCost: 10, shareRadius: 1, sharePower: 6 },
  tall_fern: { metabolism: 'solar', bloom: 58, growthCost: 13, shareRadius: 1, sharePower: 8 },
  beach_grass: { metabolism: 'solar', bloom: 52, growthCost: 10, shareRadius: 1, sharePower: 7 },
  // 作物与灌木
  wheat_seedling: crop,
  wheat_growing: crop,
  wheat: { ...crop, harvest: { item: 'item:wheat_seeds', count: 2 } },
  sweet_berry_bush: { ...crop, bloom: 75, growthCost: 26 },
  sweet_berry_bush_ripe: {
    ...crop,
    bloom: 75,
    growthCost: 26,
    harvest: { item: 'item:sweet_berries', count: 2 },
  },
  // 越橘丛：针叶林下的小浆果灌木，蓄能后可采甜浆果
  lingonberry_bush: {
    ...crop,
    bloom: 72,
    growthCost: 22,
    harvest: { item: 'item:sweet_berries', count: 2 },
  },
  // 丝兰：沙丘上的高茎旱生植物，开花后同样产蜜
  yucca: { ...crop, bloom: 82, growthCost: 26, shareRadius: 3, sharePower: 14 },
  pumpkin_stem: { metabolism: 'solar', bloom: 75, growthCost: 20, shareRadius: 2, sharePower: 10 },
  // 柱状 / 攀附植物
  sugar_cane: { metabolism: 'solar', bloom: 70, growthCost: 20, shareRadius: 2, sharePower: 10 },
  bamboo: { metabolism: 'solar', bloom: 70, growthCost: 16, shareRadius: 2, sharePower: 12 },
  cactus: { metabolism: 'solar', bloom: 60, growthCost: 14, shareRadius: 1, sharePower: 8 },
  vine: { metabolism: 'solar', bloom: 60, growthCost: 12, shareRadius: 2, sharePower: 10 },
  ivy: { metabolism: 'solar', bloom: 58, growthCost: 12, shareRadius: 2, sharePower: 10 },
  // 树苗：树种成长节奏不同——橡木稳、白桦快蓄能、云杉慢热高储能
  // 注意 growthCost 不得超过能量上限 100，否则 canGrow 永远不满足、树苗无法成树
  oak_sapling: sapling,
  birch_sapling: { ...sapling, bloom: 92, growthCost: 95, sharePower: 13 },
  spruce_sapling: { ...sapling, bloom: 96, growthCost: 100, sharePower: 15 },
  // 水生植物：靠水而不是阳光，夜间也能蓄能
  lily_pad: { metabolism: 'hydro', bloom: 70, growthCost: 16, shareRadius: 2, sharePower: 12 },
  duckweed: { metabolism: 'hydro', bloom: 54, growthCost: 8, shareRadius: 1, sharePower: 6 },
  seagrass: { metabolism: 'hydro', bloom: 60, growthCost: 12, shareRadius: 2, sharePower: 10 },
  kelp: { metabolism: 'hydro', bloom: 70, growthCost: 18, shareRadius: 2, sharePower: 12 },
  sea_anemone: { metabolism: 'hydro', bloom: 66, growthCost: 14, shareRadius: 2, sharePower: 12 },
  red_algae: { metabolism: 'hydro', bloom: 58, growthCost: 10, shareRadius: 2, sharePower: 10 },
  // 真菌：靠阴暗蓄能，暴露在强光下会枯萎
  // 真菌：靠阴暗蓄能，暴露在强光下会枯萎；红菌耐蓄能、褐菌周转快
  red_mushroom: { metabolism: 'fungal', bloom: 64, growthCost: 15, shareRadius: 2, sharePower: 12 },
  brown_mushroom: { metabolism: 'fungal', bloom: 58, growthCost: 12, shareRadius: 2, sharePower: 10 },
  // 发光地衣是菌类网络枢纽：光照越暗，供能越强
  glow_lichen: {
    metabolism: 'fungal',
    bloom: 70,
    growthCost: 16,
    shareRadius: 3,
    sharePower: 16,
    hub: true,
  },
  moss_carpet: { metabolism: 'fungal', bloom: 50, growthCost: 10, shareRadius: 2, sharePower: 8 },
  // 洞穴发光植物：把地下的菌类网络连成一片
  glow_moss: { metabolism: 'fungal', bloom: 52, growthCost: 10, shareRadius: 3, sharePower: 10 },
  glow_fern: {
    metabolism: 'fungal',
    bloom: 64,
    growthCost: 14,
    shareRadius: 3,
    sharePower: 14,
    hub: true,
  },
  moonflower: {
    metabolism: 'fungal',
    bloom: 72,
    growthCost: 16,
    shareRadius: 3,
    sharePower: 16,
    hub: true,
    harvest: { item: 'item:nectar', count: 1 },
  },
  // v1.7.0 内容植物扩充：作物走太阳能采收，花卉走花蜜循环，真菌走阴暗蓄能
  cotton_bush: { ...crop, bloom: 78, growthCost: 24, shareRadius: 3, sharePower: 14 },
  rice_plant: { ...crop, bloom: 76, growthCost: 22, harvest: { item: 'item:rice', count: 2 } },
  grape_vine: { ...crop, bloom: 80, growthCost: 26, shareRadius: 3, sharePower: 14 },
  chili_bush: { ...crop, bloom: 74, growthCost: 22 },
  lotus: {
    metabolism: 'hydro',
    bloom: 74,
    growthCost: 14,
    shareRadius: 2,
    sharePower: 12,
    harvest: { item: 'item:nectar', count: 1 },
  },
  // 兰花：丛林稀有花卉，开花成本高、花蜜收益也高
  orchid: {
    ...flower,
    bloom: 87,
    growthCost: 20,
    shareRadius: 2,
    sharePower: 13,
    harvest: { item: 'item:nectar', count: 2 },
  },
  // 山鼠尾草是高山雪线的能量枢纽：半径 4 的强供能，撑起高山花甸
  sage: { ...flower, bloom: 78, growthCost: 16, shareRadius: 4, sharePower: 20, hub: true },
  pitcher_plant: { ...flower, bloom: 78, growthCost: 18, shareRadius: 2, sharePower: 12 },
  glow_cordyceps: {
    metabolism: 'fungal',
    bloom: 68,
    growthCost: 15,
    shareRadius: 3,
    sharePower: 14,
    harvest: { item: 'item:glow_spore', count: 2 },
  },
  // 农夫乐事：四种蔬菜的三阶段作物，成熟阶段蓄能后可额外采收一份食材
  tomato_stage0: crop,
  tomato_stage1: crop,
  tomato_stage2: { ...crop, harvest: { item: 'item:tomato', count: 1 } },
  cabbage_stage0: crop,
  cabbage_stage1: crop,
  cabbage_stage2: { ...crop, harvest: { item: 'item:cabbage', count: 1 } },
  onion_stage0: crop,
  onion_stage1: crop,
  onion_stage2: { ...crop, harvest: { item: 'item:onion', count: 1 } },
  corn_stage0: crop,
  corn_stage1: crop,
  corn_stage2: { ...crop, harvest: { item: 'item:corn', count: 1 } },
  // ---- 内容更新「灌木丛与草丛」：灌木与草丛 ----
  // 灌木：采收后掉落坚果 / 浆果，走农作物能量体系
  hazel_bush: {
    ...crop,
    bloom: 76,
    growthCost: 22,
    shareRadius: 2,
    sharePower: 10,
    harvest: { item: 'item:hazelnut', count: 2 },
  },
  currant_bush: {
    ...crop,
    bloom: 74,
    growthCost: 20,
    shareRadius: 2,
    sharePower: 10,
    harvest: { item: 'item:currant', count: 2 },
  },
  gooseberry_bush: {
    ...crop,
    bloom: 78,
    growthCost: 24,
    shareRadius: 2,
    sharePower: 12,
    harvest: { item: 'item:gooseberry', count: 2 },
  },
  // 草丛：低阈值低消耗的地被草，负责把能量网络铺开
  blue_fescue: { metabolism: 'solar', bloom: 52, growthCost: 10, shareRadius: 1, sharePower: 7 },
  tufted_hairgrass: { metabolism: 'solar', bloom: 54, growthCost: 11, shareRadius: 1, sharePower: 7 },
  fountain_grass: { metabolism: 'solar', bloom: 58, growthCost: 13, shareRadius: 1, sharePower: 8 },
  clumping_grass: { metabolism: 'solar', bloom: 50, growthCost: 9, shareRadius: 1, sharePower: 6 },
};

export function plantTrait(name: string): PlantTrait | undefined {
  return PLANT_TRAITS[name];
}
