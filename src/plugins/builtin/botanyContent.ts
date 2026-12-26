/**
 * 植物扩展包内容（v1.4.3）——纯数据 + 纯函数，不含任何引擎运行时依赖。
 *
 * 单独成文件的原因：scripts/build-test-snapshot.mjs 会把它编译成 CommonJS
 * 快照，test/botany-rules-check.cjs 可以直接 require 同一份数据，避免
 * 「测试里的植物和线上插件里的植物不是同一份定义」。
 *
 * 所有纹理沿用项目约定：代码逐像素绘制 16×16，不含任何原版资源。
 */
import type { BlockInput } from '../../world/blocks';
import type { BiomeId } from '../../world/generator';
import type { PlantRule } from '../../world/plantRules';
import type { PlantTrait } from '../../world/plantTraits';
import { windDirectionAt } from '../../world/wind';

export const EXPANSION_PLUGIN_ID = 'core:botany-expansion';
/** 历史遗留常量：插件植物现用显式 id 159~164 / 181~188，均 ≤255 且不与内置 1~180 冲突 */
export const EXPANSION_FIRST_ID = 139;
/** 单列生成权重累加的上界；插件据此先做一次廉价 roll 过滤再查世界 */
export const SPAWN_ROLL_CEILING = 0.06;

type Painter = (setPixel: (x: number, y: number, hex: number, alpha?: number) => void, rng: () => number) => void;

export interface ExpansionPlant {
  name: string;
  label: string;
  /** 显式固定 id：插件植物之间互不冲突；存档差分按方块名（palette）持久化，不依赖 id 稳定 */
  id: number;
  trait: PlantTrait;
  /** 群系 → 每列生成权重（0 / 缺省表示不生成） */
  spawn: Partial<Record<BiomeId, number>>;
  /** 只在紧邻水体时生成 */
  nearWater?: boolean;
  /** 自发光 0~15 */
  lightEmission?: number;
  /** 水生植物：占据水格，玩家在其中仍视为入水 */
  waterPlant?: boolean;
  /**
   * 十字面可视高度（0~1，默认 1）。mesher 的 aSway 按此高度从底部 0 渐变到顶部，
   * 供垂直攀援 / 矮丛 / 高穗 / 花盘做几何差异化，不新增 shader 通道。
   */
  crossHeight?: number;
  paint: Painter;
}

const nectar = { item: 'item:nectar', count: 1 };
/** 缢丝花采集：复用 survival.ts 已有的 glow_spore key，不新增 item */
const glowSpore = { item: 'item:glow_spore', count: 1 };
/** 风信草采集：复用已有的 wheat_seeds key */
const wheatSeeds = { item: 'item:wheat_seeds', count: 1 };
/** 日晷花采集：复用 nectar key，用 ×2 的数量体现其蓄能优势 */
const nectarDouble = { item: 'item:nectar', count: 2 };

// ---- 机制阈值：Trait 与规则共用，避免同一数字散落在多处 ----
/** 缢丝花 bloom：trait 与「无宿主不得越界」判定共用 */
const PARASITE_BLOOM = 70;
/** 日晷花 bloom：trait 与「正午成熟」判定共用 */
const SUNDIAL_BLOOM = 84;

/** 攀墙藤：随机刻向上攀援的概率上界 */
const CLIMB_CHANCE = 0.08;
/** 攀墙藤：相对地表的最高攀爬格数（y ≤ surface + 6） */
const CLIMB_MAX_HEIGHT = 6;
/** 攀墙藤：攀援成功后的向光增益 */
const CLIMB_LIGHT_BONUS = 2;

/** 缢丝花：每 tick 扫描水平邻格的概率上界 */
const PARASITE_SCAN_CHANCE = 0.1;
/** 缢丝花：宿主能量 ≤ 该值即停止吸取并退回营养体 */
const PARASITE_HOST_FLOOR = 15;
/** 缢丝花：单次从宿主抽走的能量 */
const PARASITE_DRAIN = 4;
/** 缢丝花：单次自身补能的标准值（尚未触及 85 上限时） */
const PARASITE_GAIN = 6;
/** 缢丝花：自身能量硬上限（框架 boost 只钳 0~100，规则内再钳到 85） */
const PARASITE_SELF_CAP = 85;

/** 风信草：基础传播概率上界（再乘季节倍率，故实际概率恒 ≤ 0.05） */
const WIND_SPREAD_CHANCE = 0.05;
/** 风信草：沿下风最多传播的格数 */
const WIND_SPREAD_DISTANCE = 2;

/** 报春花：黎明窗口 [0.18, 0.45) 的蓄能加成 */
const PRIMROSE_DAWN_GAIN = 7;
/** 鸢尾：雨天蓄能加成 */
const IRIS_RAIN_GAIN = 6;
/** 风铃草 / 波斯菊：借风传粉的最低持续风强度 */
const WIND_POLLINATION_MIN_STRENGTH = 0.55;
/** 风铃草 / 波斯菊：借风传粉概率上界 */
const WIND_POLLINATION_CHANCE = 0.08;
/** 风铃草 / 波斯菊：阵风超过该值时额外沿下风播种一格 */
const WIND_GUST_SOW_THRESHOLD = 0.65;
/** 油菜花 / 蜜蜂花：蜜蜂花园的日间蓄能加成 */
const BEE_GARDEN_GAIN = 4;
/** 蜜蜂花园：蓄能达到该值（接近开花阈值）才允许经授粉扩散 */
const BEE_SPREAD_ENERGY = 90;
/** 蜜蜂花园：授粉扩散概率上界（乘以日间门控，实际恒 ≤ 该值） */
const BEE_SPREAD_CHANCE = 0.06;
/** 翠菊：秋季蓄能加成 */
const ASTER_AUTUMN_GAIN = 8;
/** 三色堇：邻格存在另一种非实心植物时的异花传粉加成 */
const PANSY_CROSS_GAIN = 7;

/** 日晷花：黎明窗口 [0.15, 0.4) 的蓄能加成 */
const PHASE_NIGHT_END = 0.15;
const PHASE_DAWN_END = 0.4;
const SUNDIAL_DAWN_GAIN = 8;
/** 日晷花：黄昏窗口 [0.25, 0.5) 的播种概率上界 */
const PHASE_DUSK_START = 0.25;
const PHASE_DUSK_END = 0.5;
const SUNDIAL_SPREAD_CHANCE = 0.04;
/** 日晷花：正午窗口 [0.7, 1] 才允许成熟 */
const PHASE_NOON_START = 0.7;

/**
 * 22 种新植物（159~164 首批、181~184 补移植四轴、185~188 花卉差异化、190~197 愿春风永续；165~180 为内置方块）。
 * 代谢类型沿用 plantTraits.ts 的 solar / hydro / fungal 三分类，
 * 因此自动接入蓄能、开花、根系共享与采集结算，无需改 Botany 的能量模型。
 */
export const EXPANSION_PLANTS: readonly ExpansionPlant[] = [
  {
    name: 'thistle',
    label: '蓟',
    id: 159,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 18,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: nectar,
    },
    // 11 → 18 群系扩展：仅追加新群系权重，既有 plains / forest 键不动
    spawn: {
      plains: 0.008,
      forest: 0.004,
      jungle: 0.006,
      bamboo_grove: 0.004,
      dark_forest: 0.004,
      birch_forest: 0.004,
      mushroom_grove: 0.003,
    },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x4a7c3f);
      for (let y = 3; y < 9; y++) {
        set(7, y, 0x8a5cc8);
        set(8, y, 0xa77bdd);
        set(9, y, 0x7b4dbb);
        if (y % 2 === 0) {
          set(6, y, 0x9b6bd0);
          set(10, y, 0x6f43ad);
        }
      }
      set(8, 2, 0xc9a2e8);
    },
  },
  {
    name: 'cattail',
    label: '香蒲',
    id: 160,
    trait: { metabolism: 'hydro', bloom: 70, growthCost: 16, shareRadius: 2, sharePower: 10 },
    spawn: {
      beach: 0.02,
      plains: 0.012,
      forest: 0.008,
      jungle: 0.008,
      bamboo_grove: 0.012,
      mushroom_grove: 0.006,
    },
    nearWater: true,
    waterPlant: true,
    paint: (set) => {
      for (let y = 4; y < 16; y++) set(8, y, 0x4c7a3a);
      for (let y = 2; y < 7; y++) {
        set(7, y, 0x6b4526);
        set(8, y, 0x8a5a2f);
        set(9, y, 0x5c3a20);
      }
      for (let y = 9; y < 16; y++) {
        set(5, y, 0x3f6b32);
        set(11, y, 0x356028);
      }
    },
  },
  {
    name: 'glow_mushroom',
    label: '荧光菇',
    id: 161,
    trait: { metabolism: 'fungal', bloom: 65, growthCost: 14, shareRadius: 3, sharePower: 16, hub: true },
    spawn: {
      forest: 0.005,
      taiga: 0.004,
      mushroom_grove: 0.012,
      dark_forest: 0.008,
      jungle: 0.005,
      snowy_taiga: 0.004,
      birch_forest: 0.003,
    },
    lightEmission: 5,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0xd8e8d0);
      for (let y = 4; y < 9; y++) {
        for (let x = 4; x < 12; x++) {
          if (Math.abs(x - 8) <= y - 3) set(x, y, y < 6 ? 0x6ff0d8 : 0x2fc4b0);
        }
      }
      set(6, 5, 0xd8fff4);
      set(9, 6, 0xd8fff4);
    },
  },
  {
    name: 'frost_bloom',
    label: '霜花',
    id: 162,
    trait: {
      metabolism: 'solar',
      bloom: 75,
      growthCost: 20,
      shareRadius: 2,
      sharePower: 10,
      flower: true,
      harvest: nectar,
    },
    spawn: { alpine: 0.012, snowy_tundra: 0.014, snowy_taiga: 0.008 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x5f8f6a);
      const petals = [
        [8, 3],
        [5, 5],
        [11, 5],
        [4, 8],
        [12, 8],
        [6, 11],
        [10, 11],
      ];
      for (const [x, y] of petals) {
        set(x, y, 0xdff2ff);
        set(x, y + 1, 0xa9d8f5);
      }
      set(8, 7, 0xfff3b0);
      set(8, 8, 0xffe27a);
    },
  },
  {
    name: 'ember_fern',
    label: '余烬蕨',
    id: 163,
    trait: { metabolism: 'fungal', bloom: 60, growthCost: 12, shareRadius: 2, sharePower: 10 },
    spawn: {
      forest: 0.006,
      taiga: 0.006,
      jungle: 0.006,
      dark_forest: 0.006,
      bamboo_grove: 0.004,
      mushroom_grove: 0.005,
    },
    paint: (set) => {
      for (let y = 4; y < 16; y++) {
        set(8, y, 0x8a3a24);
        const w = Math.max(0, 4 - Math.floor((16 - y) / 3));
        for (let d = 1; d <= w; d++) {
          set(8 - d, y, 0xc45a2a);
          set(8 + d, y, 0xa8441f);
        }
      }
    },
  },
  {
    name: 'moonlotus',
    label: '月莲',
    id: 164,
    trait: {
      metabolism: 'hydro',
      bloom: 80,
      growthCost: 18,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: nectar,
    },
    spawn: {
      ocean: 0.006,
      beach: 0.01,
      jungle: 0.006,
      bamboo_grove: 0.006,
      mushroom_grove: 0.004,
    },
    nearWater: true,
    waterPlant: true,
    paint: (set) => {
      for (let x = 3; x < 13; x++) {
        set(x, 12, 0x2f6f8a);
        set(x, 13, 0x245b73);
      }
      for (let x = 4; x < 12; x++) {
        for (let y = 6; y < 11; y++) {
          if (Math.abs(x - 8) <= 11 - y) set(x, y, y < 8 ? 0xd7e9ff : 0x8fb8e8);
        }
      }
      set(8, 8, 0xfff6c9);
      set(7, 9, 0xf2e2a8);
      set(9, 9, 0xf2e2a8);
    },
  },
  // ---- 以下 4 种为补移植（181~184）：垂直 / 能量 / 方向 / 时间四轴 ----
  {
    // 攀墙藤：贴实心墙面向上攀援，越高越向光；paint 用单侧气生根暗示「贴墙」方向。
    name: 'climbing_vine',
    label: '攀墙藤',
    id: 181,
    trait: {
      metabolism: 'solar',
      bloom: 76,
      growthCost: 16,
      shareRadius: 2,
      sharePower: 11,
      harvest: nectar,
    },
    spawn: { forest: 0.006, taiga: 0.004, plains: 0.002 },
    // 顶满整格：沿墙攀援需要最高的几何与最大的顶部风摆权重
    crossHeight: 1,
    paint: (set) => {
      // 主茎：下半深褐、上半褐绿，体现「越高越向光」
      for (let y = 0; y < 16; y++) set(8, y, y < 5 ? 0x5a4326 : 0x4f6b32);
      // 贴墙侧气生根：每隔 3 行向左伸出 2 像素
      for (let y = 2; y < 15; y += 3) {
        set(7, y, 0x6b5233);
        set(6, y, 0x7a5f3b);
      }
      // 顶部两片亮叶：左右对称、由外向内渐亮
      for (let d = 1; d <= 3; d++) {
        set(8 - d, 14 - d, 0x8fd05a);
        set(8 + d, 14 - d, 0x7cc04b);
        set(8 - d, 15 - d, 0xa6e070);
        set(8 + d, 15 - d, 0x92d45f);
      }
      set(8, 15, 0xb6e884);
    },
  },
  {
    // 缢丝花：苍白缠绕茎 + 指向邻格的暗红吸器；无宿主时靠 decay tile 表达闭合花冠。
    name: 'parasite_bloom',
    label: '缢丝花',
    id: 182,
    trait: {
      metabolism: 'fungal',
      bloom: PARASITE_BLOOM,
      growthCost: 12,
      shareRadius: 1,
      sharePower: 6,
      flower: true,
      harvest: glowSpore,
    },
    spawn: { forest: 0.005, taiga: 0.003 },
    // 矮花冠：贴地缠绕，风摆幅度最小
    crossHeight: 0.6,
    paint: (set) => {
      // 缠绕茎：每 4 行左右交替一格，形成 S 形
      for (let y = 0; y < 12; y++) set(y % 4 < 2 ? 8 : 9, y, 0xd9d2c4);
      // 暗红吸器：分别指向左右邻格的两对短刺
      set(7, 3, 0x8f2f38);
      set(6, 3, 0xa63c45);
      set(10, 5, 0x8f2f38);
      set(11, 5, 0xa63c45);
      // 不对称花冠：右侧花瓣比左侧少一层
      for (let d = 1; d <= 3; d++) {
        set(8 - d, 13, 0xe6d9d2);
        set(8 + d, 13, 0xcfb9b4);
        set(8 - d, 12, 0xf1e6df);
        if (d <= 2) set(8 + d, 12, 0xdcc5bf);
      }
      set(8, 14, 0x7d2b33);
      set(8, 15, 0x9a3a42);
    },
  },
  {
    // 风信草：茎顶穗固定向右（下风侧）倾斜，成熟穗头转浅金。
    name: 'windseed_grass',
    label: '风信草',
    id: 183,
    trait: {
      metabolism: 'solar',
      bloom: 68,
      growthCost: 14,
      shareRadius: 2,
      sharePower: 9,
      harvest: wheatSeeds,
    },
    spawn: { plains: 0.01, beach: 0.006, alpine: 0.004 },
    // 高穗：穗头高于普通花草，顶部风摆倾斜最明显
    crossHeight: 0.95,
    paint: (set) => {
      // 主茎：越高越向右倾
      for (let y = 0; y < 12; y++) set(7 + Math.floor(y / 5), y, 0x5f8f3f);
      // 叶片沿风向排列：左叶短、右叶长
      for (let y = 2; y < 11; y += 3) {
        const x = 7 + Math.floor(y / 5);
        set(x - 1, y, 0x74a64b);
        set(x + 1, y, 0x86b955);
        set(x + 2, y, 0x9ac968);
      }
      // 穗头：向右上倾斜的浅金色穗
      for (let d = 0; d < 4; d++) {
        set(9 + d, 12 + Math.floor(d / 2), d % 2 ? 0xe8cf72 : 0xf2dd8c);
        set(8 + d, 14, 0xd9be62);
      }
      set(8, 15, 0xf6e6a4);
    },
  },
  {
    // 日晷花：金色放射花瓣 + 深色花盘，同一 tile 内外圈做暖→冷渐层。
    name: 'sundial_flower',
    label: '日晷花',
    id: 184,
    trait: {
      metabolism: 'solar',
      bloom: SUNDIAL_BLOOM,
      growthCost: 20,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: nectarDouble,
    },
    spawn: { plains: 0.004, forest: 0.003, alpine: 0.003 },
    // 中等花茎：花盘抬升但不过分遮挡邻近花草
    crossHeight: 0.75,
    paint: (set) => {
      // 花茎与两片叶
      for (let y = 0; y < 10; y++) set(8, y, 0x4e7c39);
      set(7, 5, 0x6b9c4b);
      set(9, 7, 0x76a852);
      // 放射花瓣：外圈暖金、内圈浅金
      const petals: [number, number][] = [
        [8, 8],
        [8, 9],
        [5, 10],
        [11, 10],
        [4, 12],
        [12, 12],
        [6, 14],
        [10, 14],
      ];
      for (const [x, y] of petals) {
        set(x, y, 0xf5cf5c);
        set(x + (x < 8 ? 1 : x > 8 ? -1 : 0), y + (y < 12 ? 1 : -1), 0xffe08a);
      }
      // 外圈冷暖渐层：左半偏暖橙、右半偏冷金
      for (let x = 5; x <= 11; x++) {
        set(x, 11, x < 8 ? 0xe89a3c : 0xf0b64a);
        set(x, 13, x < 8 ? 0xf3d06a : 0xd9c452);
      }
      // 深色花盘
      set(8, 12, 0x5b3a1e);
      set(7, 12, 0x734825);
      set(9, 12, 0x734825);
      set(8, 11, 0x6b4423);
      set(8, 13, 0x6b4423);
    },
  },
  {
    name: 'indigo_bell',
    label: '靛铃草',
    id: 185,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 18,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: { item: 'item:dye_indigo', count: 2 },
    },
    // 染料花：林下与针叶林的蓝紫色钟形花，不与既有花卉抢 plains 权重
    spawn: { forest: 0.006, birch_forest: 0.005, taiga: 0.004, bamboo_grove: 0.003 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x3f6b3a);
      for (let y = 4; y < 9; y++) {
        for (let x = 5; x <= 11; x++) {
          if (Math.abs(x - 8) <= 9 - y) set(x, y, y < 6 ? 0x4a3fa8 : 0x6d5fd6);
        }
      }
      set(8, 3, 0xb9a8f0);
      set(7, 6, 0xd8cffb);
      set(9, 6, 0x2e2773);
    },
  },
  {
    name: 'mint_herb',
    label: '薄荷草',
    id: 186,
    trait: {
      metabolism: 'solar',
      bloom: 70,
      growthCost: 13,
      shareRadius: 2,
      sharePower: 9,
      harvest: { item: 'item:herb_mint', count: 2 },
    },
    // 药草：阴湿林下低阈值早熟，秋季落叶休眠（见 season-phenology 规则）
    spawn: { forest: 0.006, birch_forest: 0.005, mushroom_grove: 0.004, dark_forest: 0.003 },
    paint: (set) => {
      for (let y = 5; y < 16; y++) set(8, y, 0x3f9b63);
      for (let y = 6; y < 14; y += 2) {
        set(6, y, 0x63c584);
        set(10, y + 1, 0x4fae70);
        set(7, y + 1, 0x79d99a);
        set(9, y, 0x368a55);
      }
      set(8, 4, 0xd7f5dc);
      set(7, 4, 0xbbe8c8);
      set(9, 5, 0xbbe8c8);
    },
  },
  {
    name: 'nectar_star',
    label: '蜜星花',
    id: 187,
    trait: {
      metabolism: 'solar',
      bloom: 84,
      growthCost: 20,
      shareRadius: 4,
      sharePower: 22,
      hub: true,
      flower: true,
      beeAttract: 4,
      harvest: { item: 'item:nectar', count: 2 },
    },
    // 蜜源花：半径 4 的强供能枢纽，产蜜翻倍，撑起整片花田的能量网络
    spawn: { savanna: 0.01, cherry: 0.008, forest: 0.004, jungle: 0.003 },
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x4a7c3f);
      const petals = [
        [8, 3],
        [5, 5],
        [11, 5],
        [4, 8],
        [12, 8],
        [6, 11],
        [10, 11],
      ];
      for (const [x, y] of petals) {
        set(x, y, 0xffd85c);
        set(x, y + 1, 0xf5a623);
      }
      set(8, 7, 0xfff4c4);
      set(8, 8, 0xffc447);
    },
  },
  {
    name: 'lumen_orchid',
    label: '夜光兰',
    id: 188,
    trait: {
      metabolism: 'fungal',
      bloom: 76,
      growthCost: 17,
      shareRadius: 3,
      sharePower: 15,
      flower: true,
      harvest: { item: 'item:nectar', count: 1 },
    },
    // 夜光花：暗处蓄能、自发光 9，加入夜间开花蔓延规则
    spawn: { dark_forest: 0.008, jungle: 0.005, mushroom_grove: 0.006, bamboo_grove: 0.003 },
    lightEmission: 9,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x355c4a);
      for (let y = 4; y < 9; y++) {
        set(6, y, 0x2fd2c0);
        set(8, y, 0x8cf9e8);
        set(10, y, 0x1fa892);
        if (y === 5 || y === 7) {
          set(5, y, 0xb8fff0);
          set(11, y, 0x5fe5d0);
        }
      }
      set(8, 3, 0xe6fff8);
    },
  },
  // ---- 「愿春风永续」内容更新：8 种新花卉（插件 id 190~197 末位追加） ----
  // 设计分工：报春花早春早开 / 鸢尾喜湿 / 三色堇异花传粉 / 风铃草借风 /
  // 波斯菊高秆大花 / 油菜花蜜源 / 翠菊秋开 / 蜜蜂花招蜂，共同撑起花海的层次。
  {
    name: 'primrose',
    label: '报春花',
    id: 190,
    trait: {
      metabolism: 'solar',
      bloom: 64,
      growthCost: 10,
      shareRadius: 1,
      sharePower: 8,
      flower: true,
      harvest: nectar,
    },
    // 早春花：低阈值早开，平原 / 桦木林 / 花之森林的林缘地被
    spawn: { plains: 0.0035, forest: 0.001, birch_forest: 0.006, flower_forest: 0.009 },
    crossHeight: 0.46,
    paint: (set) => {
      const stem = 0x4a7c3f;
      for (let y = 10; y < 16; y++) set(8, y, stem);
      for (const [x, y] of [
        [5, 13],
        [6, 13],
        [9, 14],
        [10, 14],
        [4, 12],
        [11, 12],
      ] as const)
        set(x, y, 0x5a9a3a);
      for (const [cx, cy] of [
        [6, 7],
        [9, 6],
        [7, 10],
      ] as const) {
        for (const [dx, dy] of [
          [0, -1],
          [0, 1],
          [-1, 0],
          [1, 0],
        ] as const)
          set(cx + dx, cy + dy, 0xf7e27a);
        set(cx, cy, 0xf0b429);
        set(cx - 1, cy - 1, 0xfff4b0);
      }
    },
  },
  {
    name: 'iris',
    label: '鸢尾',
    id: 191,
    trait: {
      metabolism: 'hydro',
      bloom: 76,
      growthCost: 16,
      shareRadius: 2,
      sharePower: 10,
      flower: true,
      harvest: nectar,
    },
    // 喜湿：只在紧邻水体时生成，花之森林湿地与平原河岸的紫色竖线
    nearWater: true,
    spawn: { plains: 0.0021, forest: 0.0006, flower_forest: 0.0057, beach: 0.003 },
    crossHeight: 0.86,
    paint: (set) => {
      for (let y = 3; y < 16; y++) {
        set(6, y, y % 3 === 0 ? 0x4f8f3a : 0x5aa845);
        set(10, y, y % 3 === 1 ? 0x3f7a2f : 0x4f8f3a);
      }
      for (let y = 6; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 6],
        [7, 7],
        [8, 7],
        [9, 7],
        [10, 6],
      ] as const)
        set(x, y, 0x7a4ac8);
      for (const [x, y] of [
        [7, 4],
        [8, 3],
        [9, 4],
      ] as const)
        set(x, y, 0xb08ae8);
      set(8, 6, 0xf0d24a);
      set(7, 6, 0xe8c030);
      set(10, 7, 0x9a6ae0);
    },
  },
  {
    name: 'pansy',
    label: '三色堇',
    id: 192,
    trait: {
      metabolism: 'solar',
      bloom: 70,
      growthCost: 12,
      shareRadius: 1,
      sharePower: 9,
      flower: true,
      harvest: nectar,
    },
    // 异花传粉：邻格有另一种非实心植物时额外蓄能，花境里的混色担当
    spawn: { plains: 0.0035, forest: 0.0008, flower_forest: 0.0074 },
    crossHeight: 0.5,
    paint: (set) => {
      for (let y = 10; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 13],
        [10, 13],
        [5, 12],
        [11, 12],
      ] as const)
        set(x, y, 0x5a9a3a);
      // 上瓣紫
      for (let x = 5; x <= 10; x++)
        for (let y = 3; y <= 5; y++) if (!((x === 5 || x === 10) && y === 3)) set(x, y, 0x7a4ac8);
      // 侧瓣白
      for (let y = 6; y <= 8; y++) {
        set(4, y, 0xf0f0e8);
        set(5, y, 0xd8d8c8);
        set(10, y, 0xd8d8c8);
        set(11, y, 0xf0f0e8);
      }
      // 中央黄脸
      for (let x = 6; x <= 9; x++) for (let y = 6; y <= 8; y++) set(x, y, 0xe8c030);
      set(7, 7, 0x5a3a1a);
      set(8, 7, 0x5a3a1a);
      set(6, 6, 0xf0d860);
    },
  },
  {
    name: 'campanula',
    label: '风铃草',
    id: 193,
    trait: {
      metabolism: 'solar',
      bloom: 78,
      growthCost: 15,
      shareRadius: 2,
      sharePower: 11,
      flower: true,
      harvest: nectar,
    },
    // 借风：强风时沿下风方向播种，风铃草因此总在花田的迎风侧先出现
    spawn: { plains: 0.0028, forest: 0.0008, birch_forest: 0.006, flower_forest: 0.0057 },
    crossHeight: 0.78,
    paint: (set) => {
      for (const [x, y] of [
        [8, 15],
        [8, 14],
        [8, 13],
        [8, 12],
        [9, 11],
        [9, 10],
        [10, 9],
        [10, 8],
      ] as const)
        set(x, y, 0x4a7c3f);
      set(7, 14, 0x5a9a3a);
      set(11, 12, 0x5a9a3a);
      set(6, 13, 0x4f8f3a);
      // 铃铛一
      for (let x = 4; x <= 6; x++) set(x, 5, 0x4a6ad8);
      set(4, 6, 0x7a9af0);
      set(5, 6, 0x4a6ad8);
      set(6, 6, 0x7a9af0);
      set(5, 7, 0x2a3f9a);
      // 铃铛二
      for (let x = 8; x <= 10; x++) set(x, 4, 0x6a8ae8);
      set(8, 5, 0x9ab4ff);
      set(9, 5, 0x4a6ad8);
      set(10, 5, 0x9ab4ff);
      set(9, 6, 0x2a3f9a);
      set(11, 7, 0x8fb0ff);
    },
  },
  {
    name: 'cosmos',
    label: '波斯菊',
    id: 194,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 16,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      beeAttract: 2,
      harvest: nectar,
    },
    // 高秆大花：顶部风摆最明显，花海的「高层」
    spawn: { plains: 0.0031, forest: 0.0006, flower_forest: 0.0066 },
    crossHeight: 1,
    paint: (set) => {
      for (let y = 8; y < 16; y++) set(8, y, 0x4a7c3f);
      for (let y = 10; y < 15; y++) {
        if (y % 2 !== 0) continue;
        set(5, y, 0x5a9a3a);
        set(6, y, 0x6ab04a);
        set(10, y, 0x6ab04a);
        set(11, y, 0x5a9a3a);
      }
      for (const [x, y] of [
        [8, 2],
        [5, 3],
        [11, 3],
        [4, 5],
        [12, 5],
        [5, 7],
        [11, 7],
        [8, 8],
      ] as const) {
        set(x, y, 0xe878a8);
        set(x + (x < 8 ? -1 : 1), y + 1, 0xf8b0d0);
      }
      set(7, 5, 0xf8d0e4);
      set(9, 5, 0xf8d0e4);
      set(8, 5, 0xf0c030);
      set(8, 1, 0xf8e8f0);
    },
  },
  {
    name: 'rapeseed',
    label: '油菜花',
    id: 195,
    trait: {
      metabolism: 'solar',
      bloom: 74,
      growthCost: 14,
      shareRadius: 2,
      sharePower: 10,
      flower: true,
      beeAttract: 4,
      harvest: nectarDouble,
    },
    // 蜜源：产蜜翻倍、蜜蜂引力 4，成片时形成明黄色带
    spawn: { plains: 0.0042, forest: 0.0006, flower_forest: 0.009 },
    crossHeight: 0.88,
    paint: (set) => {
      for (let y = 7; y < 16; y++) set(6, y, 0x4f8f2a);
      for (let y = 5; y < 16; y++) set(9, y, 0x5aa832);
      set(7, 10, 0x4f8f2a);
      set(8, 9, 0x5aa832);
      for (const [cx, cy] of [
        [5, 5],
        [7, 6],
        [10, 4],
        [11, 6],
        [4, 8],
        [8, 12],
      ] as const) {
        set(cx, cy - 1, 0xf6d020);
        set(cx, cy + 1, 0xf6d020);
        set(cx - 1, cy, 0xf6d020);
        set(cx + 1, cy, 0xf6d020);
        set(cx, cy, 0xe8a010);
        set(cx - 1, cy - 1, 0xfff080);
      }
    },
  },
  {
    name: 'aster',
    label: '翠菊',
    id: 196,
    trait: {
      metabolism: 'solar',
      bloom: 82,
      growthCost: 17,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: nectar,
    },
    // 秋花：秋季蓄能加成，给萧瑟季相补一块紫色
    spawn: { forest: 0.0008, birch_forest: 0.009, flower_forest: 0.0049 },
    crossHeight: 0.84,
    paint: (set) => {
      for (let y = 8; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 13],
        [10, 13],
        [5, 12],
        [11, 12],
      ] as const)
        set(x, y, 0x5a9a3a);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        set(Math.round(8 + Math.cos(a) * 3.2), Math.round(5 + Math.sin(a) * 3.0), 0x8a5ad0);
        set(Math.round(8 + Math.cos(a) * 2.1), Math.round(5 + Math.sin(a) * 2.0), 0xb08ae8);
      }
      set(7, 5, 0xf0c030);
      set(8, 5, 0xf0c030);
      set(9, 5, 0xf0c030);
    },
  },
  {
    name: 'bee_balm',
    label: '蜜蜂花',
    id: 197,
    trait: {
      metabolism: 'solar',
      bloom: 72,
      growthCost: 13,
      shareRadius: 3,
      sharePower: 16,
      flower: true,
      hub: true,
      beeAttract: 7,
      harvest: nectarDouble,
    },
    // 招蜂枢纽：半径 3 供能 + 产蜜翻倍 + 引力 7，蜜蜂宁可多飞几格也先落这里
    spawn: { plains: 0.0028, forest: 0.0008, flower_forest: 0.0066 },
    crossHeight: 0.9,
    paint: (set) => {
      for (let y = 9; y < 16; y++) set(8, y, 0x3f7a2f);
      for (const [x, y] of [
        [6, 13],
        [10, 13],
        [5, 12],
        [11, 12],
      ] as const)
        set(x, y, 0x5a9a3a);
      for (let y = 2; y <= 7; y++) {
        const half = y < 4 ? 1 : y < 6 ? 2 : 3;
        for (let x = 8 - half; x <= 7 + half; x++) set(x, y, (x + y) % 3 === 0 ? 0xf06a5a : 0xd03a3a);
      }
      set(8, 3, 0xffb0a0);
      set(7, 4, 0xffb0a0);
      set(9, 4, 0xffb0a0);
      set(6, 7, 0x3f7a2f);
      set(10, 7, 0x3f7a2f);
      set(5, 8, 0x4f8f3a);
      set(11, 8, 0x4f8f3a);
    },
  },
  // ---- 热带风光：6 种热带花卉（id 92~97，内置 1..158 段的历史洞位，≤255 且不与内置 / 既有插件冲突） ----
  {
    name: 'hibiscus',
    label: '朱槿',
    id: 92,
    trait: {
      metabolism: 'solar',
      bloom: 66,
      growthCost: 11,
      shareRadius: 1,
      sharePower: 9,
      flower: true,
      beeAttract: 6,
      harvest: nectar,
    },
    // 海岸灌丛：棕榈岛滩的红色大花，蜜源引力高
    spawn: { palm_beach: 0.0038 },
    crossHeight: 0.72,
    paint: (set) => {
      for (let y = 10; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 13],
        [10, 12],
        [5, 11],
      ] as const)
        set(x, y, 0x5a9a3a);
      // 五瓣大红冠 + 伸出的花柱
      for (const [dx, dy] of [
        [0, -2],
        [-2, -1],
        [2, -1],
        [-1, 1],
        [1, 1],
      ] as const) {
        set(8 + dx, 6 + dy, 0xd42a3a);
        set(8 + dx * 2, 6 + dy * 2, 0xb81a2a);
      }
      set(8, 5, 0xf0d24a);
      set(8, 3, 0xf8e8b0);
    },
  },
  {
    name: 'plumeria',
    label: '鸡蛋花',
    id: 93,
    trait: {
      metabolism: 'solar',
      bloom: 70,
      growthCost: 12,
      shareRadius: 2,
      sharePower: 10,
      flower: true,
      harvest: nectar,
    },
    // 海滩林缘：白瓣黄心的香味花，偏爱临水处
    nearWater: true,
    spawn: { palm_beach: 0.0026, mangrove: 0.0018 },
    crossHeight: 0.62,
    paint: (set) => {
      for (let y = 11; y < 16; y++) set(8, y, 0x6a8a4a);
      for (const [x, y] of [
        [6, 14],
        [10, 13],
      ] as const)
        set(x, y, 0x7a9a52);
      // 五瓣白花，中心蛋黄
      for (const [cx, cy] of [
        [8, 4],
        [6, 6],
        [10, 6],
        [7, 9],
        [9, 9],
      ] as const) {
        set(cx, cy, 0xf8ecd0);
        set(cx, cy + 1, 0xfff8e8);
      }
      set(8, 6, 0xf0c04a);
      set(7, 7, 0xf0c04a);
      set(9, 7, 0xf0c04a);
    },
  },
  {
    name: 'bird_of_paradise',
    label: '天堂鸟',
    id: 94,
    trait: {
      metabolism: 'solar',
      bloom: 78,
      growthCost: 15,
      shareRadius: 2,
      sharePower: 11,
      flower: true,
      beeAttract: 5,
      harvest: nectar,
    },
    // 湿地高株：橙萼蓝蕊的鹤望兰，红树林林隙的醒目竖穗
    spawn: { mangrove: 0.0022, palm_beach: 0.0009 },
    crossHeight: 0.95,
    paint: (set) => {
      // 宽叶两片
      for (let y = 8; y < 16; y++) {
        set(5, y, y % 2 === 0 ? 0x3f7a2f : 0x4f8f3a);
        set(11, y, y % 2 === 1 ? 0x3f7a2f : 0x4f8f3a);
      }
      for (let y = 6; y < 16; y++) set(8, y, 0x4a7c3f);
      // 橙色苞片（水平舟形）+ 蓝色花蕊尖
      for (let x = 6; x <= 10; x++) set(x, 5, 0xf08a2a);
      for (let x = 6; x <= 10; x++) set(x, 4, 0xf0a84a);
      set(7, 3, 0x4a5ad0);
      set(8, 3, 0x4a5ad0);
      set(8, 2, 0x6a7ae8);
    },
  },
  {
    name: 'anthurium',
    label: '红掌',
    id: 95,
    trait: {
      metabolism: 'hydro',
      bloom: 74,
      growthCost: 13,
      shareRadius: 2,
      sharePower: 10,
      flower: true,
      harvest: nectar,
    },
    // 湿地阴生：红蜡质佛焰苞，只长在临水阴湿处
    nearWater: true,
    spawn: { mangrove: 0.002 },
    crossHeight: 0.58,
    paint: (set) => {
      for (let y = 10; y < 16; y++) set(8, y, 0x4a7c3f);
      for (const [x, y] of [
        [6, 13],
        [10, 12],
      ] as const)
        set(x, y, 0x5a9a3a);
      // 心形佛焰苞（红）+ 肉穗（黄）
      for (const [dx, dy] of [
        [-2, 0],
        [2, 0],
        [-1, -1],
        [1, -1],
        [0, 1],
        [-1, 1],
        [1, 1],
        [0, -2],
      ] as const)
        set(8 + dx, 7 + dy, 0xd8303a);
      set(8, 7, 0xd8303a);
      for (let y = 4; y <= 6; y++) set(8, y, 0xf0d24a);
    },
  },
  {
    name: 'torch_ginger',
    label: '火炬姜',
    id: 96,
    trait: {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 16,
      shareRadius: 2,
      sharePower: 12,
      flower: true,
      harvest: nectarDouble,
    },
    // 火山岛边缘：耐热的火炬状花穗，火山灰土上的高株
    spawn: { volcano: 0.0024, mangrove: 0.001 },
    crossHeight: 1,
    paint: (set) => {
      for (let y = 9; y < 16; y++) {
        set(7, y, 0x4f8f3a);
        set(9, y, 0x3f7a2f);
      }
      // 火炬花穗：层层红苞裹住亮黄芯
      for (let y = 2; y <= 8; y++) {
        const half = y < 4 ? 1 : y < 7 ? 2 : 3;
        for (let x = 8 - half; x <= 7 + half; x++) set(x, y, (x + y) % 2 === 0 ? 0xe04a2a : 0xc03a1a);
      }
      set(8, 3, 0xf8c868);
      set(7, 4, 0xf8c868);
      set(9, 4, 0xf8c868);
    },
  },
  {
    name: 'bromeliad',
    label: '积水凤梨',
    id: 97,
    trait: {
      metabolism: 'hydro',
      bloom: 72,
      growthCost: 12,
      shareRadius: 1,
      sharePower: 9,
      flower: true,
      harvest: nectar,
    },
    // 叶腋积水：莲座状紧贴地面，雨后火山岩缝隙的一点红
    spawn: { volcano: 0.0018, mangrove: 0.0012 },
    crossHeight: 0.36,
    paint: (set) => {
      // 莲座叶轮：由外向内的带尖叶片
      for (const [dx, dy] of [
        [0, -3],
        [0, 3],
        [-3, 0],
        [3, 0],
        [-2, -2],
        [2, -2],
        [-2, 2],
        [2, 2],
      ] as const)
        set(8 + dx, 11 + dy, 0x4f8f3a);
      for (const [dx, dy] of [
        [0, -2],
        [0, 2],
        [-2, 0],
        [2, 0],
      ] as const)
        set(8 + dx, 11 + dy, 0x5fa84a);
      // 中心积水反光 + 红色花序尖
      set(8, 11, 0xa8e0f0);
      set(8, 10, 0xd84a4a);
      set(8, 9, 0xf06a5a);
    },
  },
];

export const EXPANSION_PLANT_COUNT = EXPANSION_PLANTS.length;

export function expansionBlockInput(p: ExpansionPlant): BlockInput {
  return {
    id: p.id,
    name: p.name,
    label: p.label,
    shape: 'cross',
    solid: false,
    opaque: false,
    liquid: false,
    transparentPass: false,
    lightEmission: p.lightEmission ?? 0,
    hardness: 0,
    sound: 'plant',
    waterPlant: p.waterPlant,
    crossHeight: p.crossHeight,
    tiles: { top: p.name, bottom: p.name, side: p.name },
    drops: [{ name: 'self' }],
  };
}

/**
 * 自然生成选种（纯函数）：roll 为 0~1 的确定性哈希。
 * 按 EXPANSION_PLANTS 顺序累加权重，命中即返回；nearWater 为 false 时
 * 临水物种直接跳过，不会挤占后面物种的权重。
 */
export function planSpawn(biome: string, roll: number, nearWater: boolean): string | null {
  if (roll >= SPAWN_ROLL_CEILING) return null;
  let acc = 0;
  for (const p of EXPANSION_PLANTS) {
    const weight = p.spawn[biome as BiomeId] ?? 0;
    if (weight <= 0) continue;
    if (p.nearWater && !nearWater) continue;
    acc += weight;
    if (roll < acc) return p.name;
  }
  return null;
}

/** 坐标哈希：只依赖 world seed 与世界坐标，区块生成顺序不影响结果 */
export function spawnHash(x: number, z: number, seed: number): number {
  let h = (x * 374761393 + z * 668265263 + seed * 1442695041 + 0x5f3a) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 花田条带（「愿春风永续」深化）：以 5 格网格为聚类单元，
 * 同一聚类单元内必为同一种新花卉，单元内按次级哈希铺填，
 * 视觉上形成「一片报春花 → 一片风铃草」的色块，而不是逐列均匀散布。
 *
 * 刻意只在 flower_forest 启用：其它群系仍走 planSpawn 的预算散布；
 * 聚类是显式装饰（与生成器 stageDecorate 的签名簇花同级），不占 planSpawn 预算。
 */
export const FLOWER_CLUSTER = {
  /** 聚类单元边长（格） */
  cell: 5,
  /** 每个单元成为花田的概率上界 */
  chance: 0.5,
  /** 花田内每列被铺填的概率 */
  fill: 0.5,
  /** 参与聚类的 8 种新花卉（id 190~197，顺序即选种顺序） */
  flowers: ['primrose', 'iris', 'pansy', 'campanula', 'cosmos', 'rapeseed', 'aster', 'bee_balm'] as readonly string[],
} as const;

/**
 * 花田条带选种（纯函数）：只依赖 biome + 世界坐标 + seed，区块生成顺序无关。
 * 返回 null 表示该列不属于任何聚类（回退到 planSpawn 散布路径）。
 */
export function planFlowerCluster(biome: string, x: number, z: number, seed: number): string | null {
  if (biome !== 'flower_forest') return null;
  const cellX = Math.floor(x / FLOWER_CLUSTER.cell);
  const cellZ = Math.floor(z / FLOWER_CLUSTER.cell);
  // 单元级哈希：决定「是否有花田 + 是哪种花」
  const pick = spawnHash(cellX, cellZ, seed ^ 0x51ab);
  if (pick >= FLOWER_CLUSTER.chance) return null;
  const index = Math.floor((pick / FLOWER_CLUSTER.chance) * FLOWER_CLUSTER.flowers.length);
  const flower = FLOWER_CLUSTER.flowers[Math.min(index, FLOWER_CLUSTER.flowers.length - 1)] ?? null;
  // 列级哈希：决定单元内这一列是否被铺填
  const fill = spawnHash(x, z, seed ^ 0x7e3d);
  return fill < FLOWER_CLUSTER.fill ? flower : null;
}

/** 水平四邻的绝对坐标（规则里统一取 y 与自身相同的邻居） */
function horizontal(ctx: Parameters<PlantRule['tick']>[0]): [number, number, number][] {
  return ctx.neighbors(ctx.x, ctx.y, ctx.z).filter(([, ny]) => ny === ctx.y) as [number, number, number][];
}

/**
 * 当日风向：唯一真源已提升到 `src/world/wind.ts`（区块 shader / 花粉粒子 /
 * 生态规则共用）。这里保留同名 re-export，旧测试与外部调用点零改动。
 */
export const windDirection = windDirectionAt;
export type { WindVector } from '../../world/wind';

/**
 * 风信草传播概率的季节倍率：调制频率而非方向，且恒 ≤1，
 * 保证实际概率不超过 WIND_SPREAD_CHANCE 的上界。
 */
const SEASON_GROWTH_MULTIPLIER: Readonly<Record<string, number>> = {
  spring: 1,
  summer: 1,
  autumn: 0.8,
  winter: 0.6,
};

/**
 * 16 条生态规则，全部通过 CraftAPI.botany.registerRule 注入。
 * Botany 在内置规则未命中时才分派，因此不会改动既有 57 组生态回归。
 */
export const EXPANSION_RULES: readonly PlantRule[] = [
  {
    id: 'core:botany-expansion:cross-pollination',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['thistle', 'frost_bloom'],
    /** 异花传粉：水平相邻存在「另一种非实心植物」时额外蓄能 */
    tick(ctx) {
      if (ctx.rng() > 0.5) return false;
      const hasOther = horizontal(ctx).some(([nx, ny, nz]) => {
        const n = ctx.get(nx, ny, nz);
        return n !== 0 && n !== ctx.id && !ctx.isSolid(nx, ny, nz);
      });
      if (hasOther) ctx.boost(ctx.x, ctx.y, ctx.z, 6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:nocturnal-bloom',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['glow_mushroom', 'ember_fern', 'moonlotus'],
    /** 夜间开花蔓延：暗光 + 蓄能充足时向邻近可站立空地扩散 */
    tick(ctx) {
      // 三重门槛（深夜 / 接近蓄满 / 低概率）：避免规则持续 setBlock 让流式加载队列无法收敛
      if (ctx.daylight >= 0.25) return false;
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < 90) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id) || ctx.rng() > 0.06) return false;
      for (const [nx, ny, nz] of horizontal(ctx)) {
        if (ctx.get(nx, ny, nz) !== 0 || !ctx.isSolid(nx, ny - 1, nz)) continue;
        if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  {
    id: 'core:botany-expansion:frostline',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['frost_bloom'],
    /** 高山霜线：霜花只在 alpine 且贴近地表存活，其余群系整列枯萎 */
    tick(ctx) {
      const alpine = ctx.biome(ctx.x, ctx.z) === 'alpine';
      const nearSurface = ctx.y >= ctx.surface(ctx.x, ctx.z) - 1;
      if (alpine && nearSurface) return false;
      return ctx.write(ctx.x, ctx.y, ctx.z, 0, 'decay');
    },
  },
  {
    id: 'core:botany-expansion:rain-boost',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['cattail', 'moonlotus'],
    priority: 5,
    /** 雨天给水生植物额外蓄能；深夜 + 蓄能充足 + 低概率三重门槛避免脏标记刷屏 */
    tick(ctx) {
      if (ctx.weather() !== 'rain') return false;
      if (ctx.daylight >= 0.25) return false;
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < 85) return false;
      if (ctx.rng() > 0.05) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, 6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:climbing',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['climbing_vine'],
    /**
     * 垂直攀援：只有水平四邻存在实心墙才向上延伸，且不超过地表 +6 格。
     * 无墙时直接返回 false（退化为贴地矮丛），绝不横向蔓延。
     */
    tick(ctx) {
      // 廉价的随机门槛放最前：绝大多数随机刻在这里就返回，避免无谓的世界查询
      if (ctx.rng() > CLIMB_CHANCE) return false;
      // 高度硬上限：目标是 y+1，因此当前 y 达到 surface+6 时不再生长
      if (ctx.y + 1 > ctx.surface(ctx.x, ctx.z) + CLIMB_MAX_HEIGHT) return false;
      if (!ctx.canGrow(ctx.x, ctx.y + 1, ctx.z, ctx.id)) return false;
      if (!horizontal(ctx).some(([nx, ny, nz]) => ctx.isSolid(nx, ny, nz))) return false;
      if (!ctx.grow(ctx.x, ctx.y + 1, ctx.z, ctx.id, 'grow')) return false;
      // 向光增益只写在攀援成功之后，避免「无墙也偷蓄能」
      ctx.boost(ctx.x, ctx.y, ctx.z, CLIMB_LIGHT_BONUS);
      return true;
    },
  },
  {
    id: 'core:botany-expansion:parasitism',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['parasite_bloom'],
    /**
     * 负相互作用：priority = -1（框架越小越先），确保先于默认 0 的异花传粉等规则执行，
     * 避免同株命中多规则时「先加能再被吸」的顺序歧义。
     *
     * 自限由规则内部完成，不修改 PlantRuleContext：boost 只钳 0~100，
     * 这里按 85 上限算出实际可补量（80 → +5，85 → 0），宿主 ≤15 即停吸并退回营养体。
     */
    priority: -1,
    tick(ctx) {
      if (ctx.rng() > PARASITE_SCAN_CHANCE) return false;
      // 邻株 = 水平四邻中非空且非自身的方块；空气与自身都不算宿主
      const plants = horizontal(ctx).filter(([nx, ny, nz]) => {
        const id = ctx.get(nx, ny, nz);
        return id !== 0 && id !== ctx.id;
      });
      if (plants.length === 0) {
        // 无宿主：能量不得越过 bloom，越界则退回不开花的营养体
        if (ctx.energy(ctx.x, ctx.y, ctx.z) > PARASITE_BLOOM) {
          return ctx.write(ctx.x, ctx.y, ctx.z, ctx.id, 'decay');
        }
        return false;
      }
      // 只从仍有能量可供吸取的邻株中取一株（按 neighbors 顺序，结果确定）
      const host = plants.find(([nx, ny, nz]) => ctx.energy(nx, ny, nz) > PARASITE_HOST_FLOOR);
      if (!host) {
        // 邻株尚在但已衰弱到阈值以下：停吸，花冠闭合
        return ctx.write(ctx.x, ctx.y, ctx.z, ctx.id, 'decay');
      }
      const selfEnergy = ctx.energy(ctx.x, ctx.y, ctx.z);
      const gain = Math.min(PARASITE_GAIN, Math.max(0, PARASITE_SELF_CAP - selfEnergy));
      if (gain <= 0) return false;
      ctx.boost(host[0], host[1], host[2], -PARASITE_DRAIN);
      ctx.boost(ctx.x, ctx.y, ctx.z, gain);
      // boost 不改方块，返回 false 与既有「加成类规则」一致
      return false;
    },
  },
  {
    id: 'core:botany-expansion:wind_dispersal',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['windseed_grass'],
    /**
     * 方向轴：风向只由 windDirection(season, day) 决定，与 rng 无关；
     * 概率受季节倍率调制且恒 ≤0.05，只在下风 1~2 格的空地且下方实心时播种。
     */
    tick(ctx) {
      const multiplier = SEASON_GROWTH_MULTIPLIER[ctx.season()] ?? 1;
      if (ctx.rng() > WIND_SPREAD_CHANCE * multiplier) return false;
      const { dx, dz } = windDirection(ctx.season(), ctx.day());
      for (let step = 1; step <= WIND_SPREAD_DISTANCE; step++) {
        const nx = ctx.x + dx * step;
        const nz = ctx.z + dz * step;
        if (ctx.get(nx, ctx.y, nz) !== 0) continue;
        if (!ctx.isSolid(nx, ctx.y - 1, nz)) continue;
        if (ctx.grow(nx, ctx.y, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  // ---- 「愿春风永续」：新花卉的 6 条生态规则 ----
  {
    id: 'core:botany-expansion:primrose-dawn',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['primrose'],
    /** 早春黎明蓄能：报春花在 [0.18, 0.45) 的晨光里额外补能，开花阈值全场最低 */
    tick(ctx) {
      if (ctx.daylight < 0.18 || ctx.daylight >= 0.45) return false;
      if (ctx.rng() > 0.5) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, PRIMROSE_DAWN_GAIN);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:iris-rain',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['iris'],
    /** 喜湿：雨天给鸢尾补能，和香蒲 / 月莲的雨天规则同源但阈值更低 */
    tick(ctx) {
      if (ctx.weather() !== 'rain') return false;
      if (ctx.rng() > 0.4) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, IRIS_RAIN_GAIN);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:pansy-cross',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['pansy'],
    /** 异花传粉：邻格有另一种非实心植物时补能；花境混种比单一种植更活跃 */
    tick(ctx) {
      if (ctx.rng() > 0.4) return false;
      const hasOther = horizontal(ctx).some(([nx, ny, nz]) => {
        const n = ctx.get(nx, ny, nz);
        return n !== 0 && n !== ctx.id && !ctx.isSolid(nx, ny, nz);
      });
      if (hasOther) ctx.boost(ctx.x, ctx.y, ctx.z, PANSY_CROSS_GAIN);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:wind-pollination',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['campanula', 'cosmos'],
    /**
     * 借风传粉：持续风 ≥0.55 时补能；阵风 ≥0.65 时额外沿下风播种一格。
     * 方向取自 WindSystem 的唯一真源，概率只决定「是否发生」。
     */
    tick(ctx) {
      const wind = ctx.wind();
      if (wind.strength < WIND_POLLINATION_MIN_STRENGTH) return false;
      if (ctx.rng() > WIND_POLLINATION_CHANCE) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, 5);
      if (wind.gust < WIND_GUST_SOW_THRESHOLD) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      const nx = ctx.x + wind.dx;
      const nz = ctx.z + wind.dz;
      if (ctx.get(nx, ctx.y, nz) !== 0) return false;
      if (!ctx.isSolid(nx, ctx.y - 1, nz)) return false;
      return ctx.grow(nx, ctx.y, nz, ctx.id, 'spread');
    },
  },
  {
    id: 'core:botany-expansion:bee-garden',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['rapeseed', 'bee_balm'],
    /**
     * 蜜蜂花园：白天给蜜源花补能；蓄能接近开花阈值后小概率向邻格扩散。
     * 这条规则闭合「花越多 → 蜂越多 → 花更旺」的正循环：
     * 蜜蜂 pollinate 补能 → 本规则扩散新株 → 新株又吸引蜜蜂。
     */
    tick(ctx) {
      if (ctx.daylight < 0.5) return false;
      if (ctx.rng() > 0.25) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, BEE_GARDEN_GAIN);
      if (ctx.energy(ctx.x, ctx.y, ctx.z) < BEE_SPREAD_ENERGY) return false;
      if (ctx.rng() > BEE_SPREAD_CHANCE) return false;
      if (!ctx.canGrow(ctx.x, ctx.y, ctx.z, ctx.id)) return false;
      for (const [nx, ny, nz] of horizontal(ctx)) {
        if (ctx.get(nx, ny, nz) !== 0 || !ctx.isSolid(nx, ny - 1, nz)) continue;
        if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
      }
      return false;
    },
  },
  {
    id: 'core:botany-expansion:aster-autumn',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['aster'],
    /** 秋花：秋季补能，其他季节只给极少量维持，避免翠菊在春季抢开 */
    tick(ctx) {
      if (ctx.season() === 'autumn') {
        if (ctx.rng() > 0.4) return false;
        ctx.boost(ctx.x, ctx.y, ctx.z, ASTER_AUTUMN_GAIN);
        return false;
      }
      if (ctx.rng() > 0.15) return false;
      ctx.boost(ctx.x, ctx.y, ctx.z, 2);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:circadian_phase',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['sundial_flower'],
    /**
     * 时间轴：按 daylight 分相，每 tick 至多执行一类动作。
     *
     * 判定顺序固定为 夜 → 正午 → 黎明 → 黄昏：PRD 的黎明 [0.15,0.4) 与
     * 黄昏 [0.25,0.5) 在 [0.25,0.4) 重叠，先判定者（黎明）胜出，保证确定性。
     * 夜间直接返回，既不写世界也不 boost。
     */
    tick(ctx) {
      const light = ctx.daylight;
      // 夜：休眠，零写入
      if (light < PHASE_NIGHT_END) return false;
      // 正午：蓄满才允许成熟
      if (light >= PHASE_NOON_START) {
        if (ctx.energy(ctx.x, ctx.y, ctx.z) < SUNDIAL_BLOOM) return false;
        return ctx.write(ctx.x, ctx.y, ctx.z, ctx.id, 'ripen');
      }
      // 黎明：蓄能加成，不改方块
      if (light < PHASE_DAWN_END) {
        ctx.boost(ctx.x, ctx.y, ctx.z, SUNDIAL_DAWN_GAIN);
        return false;
      }
      // 黄昏：低概率向邻近可站立空地播种
      if (light >= PHASE_DUSK_START && light < PHASE_DUSK_END) {
        if (ctx.rng() > SUNDIAL_SPREAD_CHANCE) return false;
        for (const [nx, ny, nz] of horizontal(ctx)) {
          if (ctx.get(nx, ny, nz) !== 0 || !ctx.isSolid(nx, ny - 1, nz)) continue;
          if (ctx.grow(nx, ny, nz, ctx.id, 'spread')) return true;
        }
      }
      // [0.5, 0.7) 为相位空档：不动作，避免与 nocturnal-bloom 的夜间窗口打架
      return false;
    },
  },
  {
    id: 'core:botany-expansion:competition',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['indigo_bell', 'mint_herb', 'nectar_star', 'lumen_orchid'],
    /**
     * 植物竞争：水平四邻里同类 ≥3 株视为过密。规则层拿不到生长概率，
     * 改以「扣能」压低其蓄能——能量不足则 canGrow 门槛自然不满足，
     * 等效于降低生长 / 蔓延概率。土壤越贫瘠竞争越强。
     */
    tick(ctx) {
      const crowd = horizontal(ctx).filter(([nx, ny, nz]) => ctx.get(nx, ny, nz) === ctx.id).length;
      if (crowd < 3 || ctx.rng() > 0.5) return false;
      const soil = ctx.soil(ctx.x, ctx.y - 1, ctx.z);
      ctx.boost(ctx.x, ctx.y, ctx.z, soil < 40 ? -12 : -6);
      return false;
    },
  },
  {
    id: 'core:botany-expansion:season-phenology',
    owner: EXPANSION_PLUGIN_ID,
    plants: ['indigo_bell', 'mint_herb'],
    /**
     * 季节物候：只读 ctx.season()，不碰 ecology.ts 的 SEASON_MODIFIERS。
     * 冬季休眠 —— 缓慢失能，蓄能停滞；秋季低能时落叶回田（整列 decay 事件）。
     */
    tick(ctx) {
      const season = ctx.season();
      if (season === 'winter') {
        if (ctx.rng() > 0.25) return false;
        ctx.boost(ctx.x, ctx.y, ctx.z, -14);
        return false;
      }
      if (season === 'autumn' && ctx.energy(ctx.x, ctx.y, ctx.z) < 30 && ctx.rng() <= 0.12) {
        return ctx.write(ctx.x, ctx.y, ctx.z, 0, 'decay');
      }
      return false;
    },
  },
];
