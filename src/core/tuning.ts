/**
 * 内容体系数值中心（C01）。
 *
 * 既有数值原样搬入（种群 / 交互距离），新数值全部来自内容体系设计文档 §6.1：
 * 以后放松上限、调食物 / 掉落 / 繁殖参数只改这一处，各调用方零改动。
 * 纯数据模块：不依赖 three / DOM，可编译进快照测试。
 */

import { type ContentRegistry, createRegistry } from './registry';

/** 既有种群上限原样搬入 */
export const POPULATION = { targetDay: 6, targetNight: 9, hostileCap: 4, cap: 24 } as const;

/**
 * 敌对刷新（对齐原版「暗处才刷怪」）。
 *
 * 有效光照 = max(方块光, 天空光 × 昼夜系数)，低于 maxLight 才落怪：
 * 露天只在夜里刷、洞穴全天刷、火把照亮处不刷。
 * 落点要求脚下是实心非液体方块、头顶两格净空，优先落在玩家脚下的地下层。
 */
export const HOSTILE_SPAWN = {
  /** 全局敌对池；群系专属敌对生物（蝎子 / 雪豹 / 金雕）各有独立刷新器，不进这里 */
  pool: ['zombie', 'skeleton', 'creeper', 'spider'] as readonly string[],
  /** 刷新距离环（格）：贴身可见范围内不刷 */
  distMin: 24,
  distMax: 48,
  /** 单次 tick 的取点尝试次数 */
  attempts: 14,
  /** 落怪所需的最高有效光照（0~15，低于该值才刷） */
  maxLight: 4,
  /** 地下落点的竖向范围（相对玩家脚底）：向下 depthBelow、向上 heightAbove */
  depthBelow: 18,
  heightAbove: 6,
  /** 落地下（洞穴）的概率，其余落地表 */
  caveChance: 0.5,
  /** 每个种群维护 tick 尝试刷怪的概率 */
  chance: 0.7,
  /** 白天清退敌对生物的距离（格） */
  dayDespawnDist: 24,
  /** 任意生物的强制清退距离（格） */
  hardDespawnDist: 88,
  /** 白天灼烧只对露天生物生效：头顶天空光达到该值才算「在天空下」 */
  burnSkyLight: 12,
} as const;

/**
 * 苦力怕引信（对齐原版：贴近后嘶嘶作响并膨胀冒白烟，引信走完才爆炸）。
 * 玩家退到 cancelRange 之外或死亡时引信复位，给玩家留出逃离窗口。
 */
export const CREEPER_FUSE = {
  /** 引信时长（秒） */
  seconds: 1.5,
  /** 点燃距离（格）：进入后开始嘶嘶并膨胀 */
  triggerRange: 3.2,
  /** 取消距离（格）：超出后引信复位 */
  cancelRange: 5,
  /** 竖直判定高度（格）：高差过大不点燃 */
  reachHeight: 2.6,
  /** 引信走完时额外的膨胀比例 */
  swell: 0.28,
  /** 白烟闪烁间隔（秒） */
  puffInterval: 0.12,
} as const;

/**
 * 敌对生物 AI 的通用参数（行为树 JSON 与实体层共用）。
 */
export const MOB_AI = {
  /** 目标记忆（秒）：丢失视线后仍朝最后看见的位置追击多久 */
  memory: 8,
} as const;

/**
 * 怪物远程攻击（骷髅射箭）。
 *
 * AI 层只负责瞄准与冷却，箭矢经 `entity:shoot` 事件交给组装根的 ArrowManager 结算。
 */
export const MOB_RANGED = {
  /** 射击冷却（秒） */
  cooldown: 2.2,
  /** 射程（格）：超出或没有视线就不射 */
  range: 16,
  /** 箭矢初速（格/秒） */
  speed: 22,
  /** 命中伤害 */
  damage: 3,
  /** 保持距离（格）：玩家进入此距离后不再逼近 */
  keepDist: 9,
} as const;

export const BREED = {
  loveDuration: 30, // 秒：求爱状态有效窗口
  cooldown: 120, // 秒：双亲冷却
  growTime: 120, // 秒：幼崽长成
  babyScale: 0.55,
  mateRadius: 8,
  feedReach: 4.2, // 复用 player.ts 的 ENTITY_REACH
  /** 幼崽跟随：只认这个半径内的成年同类；单次跟随最长秒数；重选目标节流 */
  follow: {
    radius: 8,
    stopDist: 1.4,
    duration: 6,
    recheckSec: 0.5,
    speed: 1.4,
  },
} as const;

export const DROPS = {
  pickupRadius: 1.2,
  pickupDelay: 0.4,
  mergeRadius: 0.8,
  stackLimit: 999,
  lifetime: 300, // 秒，仅 playing 计时
  scale: 0.28,
  spin: 1.5, // rad/s
  bobAmp: 0.08,
  bobSpeed: 3,
  waterSink: 0.6, // 入水终端下沉速度（格/秒）
  scatter: 0.35, // 生成时水平散开半径
  popSpeed: 2.2,
} as const;

/** 键是 EntityType id，值是材料标识（方块名 / item:xxx），与 inventoryKeyToMaterial 同口径 */
export const BREED_FOODS: Record<string, string[]> = {
  pig: ['wheat', 'item:apple', 'item:sweet_berries'],
  sheep: ['item:wheat_seeds', 'tall_grass', 'fern', 'dandelion'],
  cow: ['wheat', 'tall_grass', 'fern', 'dandelion', 'item:apple'],
  chicken: ['item:wheat_seeds', 'item:sweet_berries', 'seagrass'],
  rabbit: [
    'dandelion',
    'poppy',
    'tulip_red',
    'tulip_orange',
    'tulip_white',
    'tulip_pink',
    'cornflower',
    'bluebell',
    'allium',
    'azure_bluet',
    'oxeye_daisy',
    'lily_of_the_valley',
    'sunflower',
    'lilac',
    'rose_bush',
    'peony',
    'dead_bush',
  ],
};

/**
 * 新动物的属性与掉落（新物品一律 item: 前缀，保证与既有物品同键可堆叠）。
 * 猪 / 羊的既有数值由 C02 从 entity.ts 原样补入，这里先只放三种新动物。
 */
export const ANIMALS = {
  cow: {
    width: 0.9,
    height: 1.4,
    speed: 0.9,
    health: 10,
    weight: 3,
    drops: [
      { name: 'item:leather', min: 1, max: 2 },
      { name: 'item:beef', min: 1, max: 2 },
    ],
  },
  chicken: {
    width: 0.5,
    height: 0.7,
    speed: 1.1,
    health: 4,
    weight: 2,
    drops: [{ name: 'item:feather', min: 1, max: 2 }, { name: 'item:egg' }],
  },
  rabbit: {
    width: 0.6,
    height: 0.6,
    speed: 1.4,
    health: 3,
    weight: 2,
    drops: [{ name: 'item:rabbit_meat' }],
  },
  // 猪 / 羊既有数值与掉落原样补入（C02），用于被动动物加权生成表；实体注册仍沿用 entity.ts 原定义
  pig: {
    width: 0.9,
    height: 0.95,
    speed: 1.15,
    health: 8,
    weight: 3,
    drops: [
      { name: 'item:porkchop' },
      { name: 'item:fertilizer', chance: 0.12 },
      { name: 'item:leather', chance: 0.5 },
    ],
  },
  sheep: {
    width: 0.9,
    height: 1.15,
    speed: 1.0,
    health: 8,
    weight: 3,
    drops: [{ name: 'white_wool' }, { name: 'item:fertilizer', chance: 0.12 }, { name: 'item:leather', chance: 0.3 }],
  },
};

/**
 * 草原生态：草原专属动物数值（马 / 野牛 / 羊驼 / 狐狸）。
 * 不进 ANIMALS 全局加权表——只在大草甸 / 热带草原由 trySpawnPrairie 刷新，
 * 与热带蟹 / 鹦鹉同款「按群系限定」框架。weight 用于该群系内的加权抽取。
 */
export const GRASSLAND = {
  /** 同屏草原动物总上限（四种共享） */
  cap: 4,
  horse: {
    width: 0.9,
    height: 1.6,
    speed: 1.6,
    health: 14,
    weight: 2,
    drops: [{ name: 'item:leather', min: 1, max: 2 }],
  },
  bison: {
    width: 1.15,
    height: 1.5,
    speed: 0.85,
    // 1.7.0 大陆集成：与 CONTINENT_MOBS.bison.health 对齐，草原与大陆共用同一头野牛
    health: 20,
    weight: 3,
    drops: [
      { name: 'item:beef', min: 1, max: 2 },
      { name: 'item:leather', min: 1, max: 2 },
    ],
  },
  alpaca: {
    width: 0.85,
    height: 1.5,
    speed: 0.9,
    health: 10,
    weight: 2,
    drops: [
      { name: 'white_wool', min: 1, max: 2 },
      { name: 'item:leather', chance: 0.3 },
    ],
  },
  fox: {
    width: 0.5,
    height: 0.7,
    speed: 1.3,
    health: 6,
    weight: 1,
    drops: [{ name: 'item:leather', chance: 0.4 }],
  },
} as const;

/** 食物数值条目：`id` 是物品名（与 ITEMS 键同口径，不带 'item:' 前缀） */
export interface FoodValueEntry {
  id: string;
  /** 进食恢复的饥饿值 */
  food: number;
  /** 进食恢复的饱和度 */
  saturation: number;
}

/**
 * 可食物品的饥饿 / 饱和度数值中心（PR2 完整饱和度）。
 *
 * saturation 采用近似系数 food * 0.6（保留 1 位小数），并非原版精确值，
 * 目的是让「饱和度缓冲」在数值上可预测、便于后续只改这一处调参。
 * 不可食物品（煤炭 / 皮革 / 羽毛 / 玫瑰果等）不列入本表。
 */
export const FOOD_VALUES: Record<string, { food: number; saturation: number }> = {
  apple: { food: 4, saturation: 2.4 },
  porkchop: { food: 6, saturation: 3.6 },
  sweet_berries: { food: 2, saturation: 1.2 },
  nectar: { food: 3, saturation: 1.8 },
  rice: { food: 5, saturation: 3.0 },
  grapes: { food: 2, saturation: 1.2 },
  chili: { food: 3, saturation: 1.8 },
  beef: { food: 7, saturation: 4.2 },
  egg: { food: 3, saturation: 1.8 },
  rabbit_meat: { food: 5, saturation: 3.0 },
  // 熟食：采用远端「矿物→材料→熔炼」口径（熟牛 / 熟猪排 8，熟兔肉 7）
  cooked_beef: { food: 8, saturation: 4.8 },
  cooked_porkchop: { food: 8, saturation: 4.8 },
  cooked_rabbit: { food: 7, saturation: 4.2 },
  garlic: { food: 2, saturation: 1.2 },
  garlic_rice: { food: 8, saturation: 4.8 },
  // 沙漠与绿洲：椰枣（绿洲群系的主力食物）与椰枣蜜饯
  date_palm: { food: 3, saturation: 1.8 },
  date_preserve: { food: 6, saturation: 3.6 },
  rose_tea: { food: 6, saturation: 3.6 },
  // 愿春风永续：蜂蜜由蜜蜂掉落的蜂巢合成，甜度高于花蜜
  honey: { food: 6, saturation: 3.6 },
  // 深邃之海：鱼肉（生鱼微量食物，熟鱼接近熟肉档；河豚 / 热带鱼只可微量充饥）
  crab_leg: { food: 3, saturation: 1.8 },
  cooked_crab_leg: { food: 6, saturation: 3.6 },
  cod: { food: 2, saturation: 1.2 },
  salmon: { food: 2, saturation: 1.2 },
  tropical_fish: { food: 1, saturation: 0.6 },
  pufferfish: { food: 1, saturation: 0.6 },
  cooked_cod: { food: 5, saturation: 3.0 },
  cooked_salmon: { food: 6, saturation: 3.6 },
  // 1.7.0 大陆：大型食草动物的肉比普通牛肉更顶饿，烤熟后接近熟肉档
  venison: { food: 5, saturation: 3.0 },
  cooked_venison: { food: 8, saturation: 4.8 },
  bison_meat: { food: 7, saturation: 4.2 },
  cooked_bison_meat: { food: 10, saturation: 6.0 },
  // 农夫乐事：生鲜蔬菜只是「能填肚子」，真正顶饿的是切配 + 下锅后的菜
  tomato: { food: 2, saturation: 1.2 },
  cabbage: { food: 2, saturation: 1.2 },
  onion: { food: 2, saturation: 1.2 },
  corn: { food: 3, saturation: 1.8 },
  tomato_soup: { food: 6, saturation: 3.6 },
  onion_omelette: { food: 7, saturation: 4.2 },
  tomato_egg_stirfry: { food: 7, saturation: 4.2 },
  garlic_cabbage: { food: 6, saturation: 3.6 },
  corn_chowder: { food: 6, saturation: 3.6 },
  cabbage_roll: { food: 8, saturation: 4.8 },
  corn_porridge: { food: 7, saturation: 4.2 },
  country_stew: { food: 9, saturation: 5.4 },
  farmers_feast: { food: 12, saturation: 7.2 },
  // 原版体验还原工程 PR-4：农作物收获物（生食档，量级对齐原版口感）
  carrot: { food: 3, saturation: 1.8 },
  potato: { food: 1, saturation: 0.6 },
  beetroot: { food: 1, saturation: 0.6 },
  melon_slice: { food: 2, saturation: 1.2 },
  // PR-5：土豆烤熟后接近主食档
  baked_potato: { food: 5, saturation: 3.6 },
  // 1.6.12 行星式内容更新：星莓——星辉草甸浆果，甜度对齐甜浆果
  starberry: { food: 2, saturation: 1.2 },
  // 1.6.13 溶洞更新：发光菇——溶洞洞穴菇，清淡菌香
  glowcap: { food: 2, saturation: 1.2 },
  // 内容更新「灌木丛与草丛」：灌木果实（生食小食物档，量级对齐甜浆果 / 葡萄）
  hazelnut: { food: 3, saturation: 1.8 },
  currant: { food: 2, saturation: 1.2 },
  gooseberry: { food: 2, saturation: 1.2 },
};

/**
 * 食物数值注册表：内置表在模块加载时登记，mod 经 CraftAPI.registerFood 追加。
 * 查询一律走 `foodValueOf`，缺键返回 undefined（调用方按「非食物」处理，不抛错）。
 */
export const foodRegistry: ContentRegistry<FoodValueEntry> = createRegistry<FoodValueEntry>({
  kind: '食物数值',
  seed: Object.entries(FOOD_VALUES).map(([id, v]) => ({ id, food: v.food, saturation: v.saturation })),
});

export const foodValueOf = (name: string): FoodValueEntry | undefined => foodRegistry.get(name);

/**
 * 新物品的食物值：beef 7 / rabbit_meat 5 / egg 3；煤炭 / 皮革 / 羽毛不可食。
 * 数值从 FOOD_VALUES 派生，避免同一物品两处维护。
 */
export const NEW_ITEMS: Record<string, { food?: number }> = {
  coal: {},
  leather: {},
  beef: { food: FOOD_VALUES.beef.food },
  feather: {},
  egg: { food: FOOD_VALUES.egg.food },
  rabbit_meat: { food: FOOD_VALUES.rabbit_meat.food },
  // ---- 矿物→材料→熔炼闭环（远端新增，与烧炼配方对应）----
  // 原矿由对应矿石方块掉落，需入熔炉烧炼成锭；锭 / 矿物材料均不可食
  raw_iron: {},
  raw_gold: {},
  raw_copper: {},
  iron_ingot: {},
  gold_ingot: {},
  copper_ingot: {},
  // 青铜时代：合金锭不可食，只作材料
  bronze_ingot: {},
  diamond: {},
  lapis: {},
  redstone: {},
  emerald: {},
  charcoal: {},
  // 熟肉比生肉高 2 点饥饿（原版：生猪排 6→熟猪排 8，生牛肉 7→熟牛肉 8）
  cooked_porkchop: { food: 8 },
  cooked_beef: { food: 8 },
  // ---- 生物 / 弓箭内容更新：全部不可食，统一走材料闭环 ----
  gunpowder: {},
  string: {},
  ink_sac: {},
  flint: {},
  bow: {},
  arrow: {},
  // ---- 深邃之海：鱼肉食物（生鱼可食、熔炉 / 营火可烤成熟鱼）----
  cod: { food: FOOD_VALUES.cod.food },
  salmon: { food: FOOD_VALUES.salmon.food },
  tropical_fish: { food: FOOD_VALUES.tropical_fish.food },
  pufferfish: { food: FOOD_VALUES.pufferfish.food },
  cooked_cod: { food: FOOD_VALUES.cooked_cod.food },
  cooked_salmon: { food: FOOD_VALUES.cooked_salmon.food },
  // ---- 荒芜的大陆：盐粒不可食（合成盐块的中间材料）----
  salt: {},
  // ---- 1.7.0 大陆：麋鹿 / 野牛 / 雪豹 / 金雕材料与肉类 ----
  venison: { food: FOOD_VALUES.venison.food },
  cooked_venison: { food: FOOD_VALUES.cooked_venison.food },
  bison_meat: { food: FOOD_VALUES.bison_meat.food },
  cooked_bison_meat: { food: FOOD_VALUES.cooked_bison_meat.food },
  fur: {},
  horn: {},
  eagle_talon: {},
  // ---- 1.6.12 行星式内容更新：星铁材料链与星礁掉落物（星莓可食，其余作材料）----
  raw_star_iron: {},
  star_ingot: {},
  star_dust: {},
  aurora_shard: {},
  starberry: { food: FOOD_VALUES.starberry.food },
  star_pearl: {},
  // ---- 1.6.13 溶洞更新：方解石碎片 / 溶洞珍珠 / 发光菇 / 蝙蝠翼 / 甲虫壳 ----
  calcite_shard: {},
  cave_pearl: {},
  glowcap: { food: FOOD_VALUES.glowcap.food },
  bat_wing: {},
  beetle_shell: {},
  // ---- 1.6.14 岩浆湖洞与熔岩喷涌：岩浆碎块 / 岩浆碎片 / 岩浆珠 ----
  magma_clump: {},
  lava_shard: {},
  lava_pearl: {},
};

/**
 * 新增生物属性 / 掉落（内容更新：更多生物）。
 * 键是 EntityType id；被动动物进入 ANIMALS 的加权生成表，敌对生物走夜间生成。
 * 掉落名一律 item: 前缀，与既有物品同键可堆叠。
 */
export const NEW_MOBS = {
  creeper: {
    width: 0.6,
    height: 1.7,
    speed: 1.0,
    health: 12,
    damage: 0,
    attackRange: 1.9,
    explodeRadius: 2.6,
    weight: 3,
    burnInDay: false,
    drops: [{ name: 'item:gunpowder', min: 1, max: 2 }],
  },
  spider: {
    width: 1.1,
    height: 0.9,
    speed: 1.55,
    health: 12,
    damage: 3,
    attackRange: 1.8,
    weight: 3,
    burnInDay: true,
    drops: [{ name: 'item:string', min: 1, max: 2 }],
  },
  squid: {
    width: 0.8,
    height: 0.8,
    speed: 0.55,
    health: 6,
    weight: 2,
    aquatic: true,
    drops: [{ name: 'item:ink_sac', min: 1, max: 2 }],
  },
  // ---- 深邃之海：4 种水生生物（aquatic 物理，水域群刷）----
  cod: {
    width: 0.5,
    height: 0.35,
    speed: 1.15,
    health: 3,
    weight: 4,
    aquatic: true,
    drops: [{ name: 'item:cod', min: 1, max: 1 }],
  },
  salmon: {
    width: 0.55,
    height: 0.4,
    speed: 1.25,
    health: 3,
    weight: 3,
    aquatic: true,
    drops: [{ name: 'item:salmon', min: 1, max: 1 }],
  },
  tropical_fish: {
    width: 0.4,
    height: 0.3,
    speed: 1.4,
    health: 3,
    weight: 3,
    aquatic: true,
    drops: [{ name: 'item:tropical_fish', min: 1, max: 1 }],
  },
  // 河豚：平时缓慢巡游，玩家靠近时膨胀并造成接触毒素伤害
  pufferfish: {
    width: 0.5,
    height: 0.45,
    speed: 0.65,
    health: 3,
    weight: 1,
    aquatic: true,
    damage: 2,
    drops: [{ name: 'item:pufferfish', min: 1, max: 1 }],
  },
} as const;

/**
 * 鱼群数值（「深邃之海」内容更新）。
 * 鱼不进入 ANIMALS 加权表：由 trySpawnFish 在水域按同种小群刷新，
 * 全部鱼类共享一个种群上限，避免把海洋刷满。
 */
export const FISH = {
  /** 同屏鱼类总上限 */
  cap: 12,
  /** 每群数量范围（闭区间） */
  schoolMin: 3,
  schoolMax: 5,
  /** 刷新检查间隔（秒） */
  spawnInterval: 2.5,
  /** 生成落点距玩家的距离范围 */
  distMin: 10,
  distMax: 28,
} as const;

/** 远程战斗数值（弓箭）：速度与伤害在单一来源，便于平衡调整 */
/**
 * 蜜蜂数值（「愿春风永续」内容更新）。
 * 蜜蜂不进入 ANIMALS 加权表：白天只在花朵附近少量刷新，夜晚 / 雨天消散。
 */
export const BEES = {
  /** 同屏蜜蜂上限 */
  cap: 4,
  /** 刷新检查间隔（秒） */
  spawnInterval: 3.5,
  width: 0.5,
  height: 0.45,
  speed: 2.1,
  health: 4,
  /** 单次访花给花补的能量 */
  pollinateAmount: 10,
  /** 访花停留秒数 */
  pollinateTime: 1.6,
  /** 寻花半径（格） */
  forageRadius: 9,
} as const;

/** 星蛾数值（1.6.12 行星式内容更新）：夜行飞行生物，星象群系夜里绕晶簇飞舞 */
export const STAR_MOTH = {
  /** 同屏星蛾上限 */
  cap: 3,
  width: 0.4,
  height: 0.35,
  speed: 1.5,
  health: 3,
} as const;

/** 陨星浮灵数值（1.6.12 行星式内容更新）：陨星荒原夜间的敌对浮游残响 */
export const METEOR_WISP = {
  /** 同屏浮灵上限 */
  cap: 3,
  width: 0.6,
  height: 0.55,
  speed: 1.15,
  health: 8,
  damage: 3,
  attackRange: 1.7,
} as const;

/** 洞穴蝙蝠数值（1.6.13 溶洞更新）：夜行飞行生物，喀斯特群系夜里出现 */
export const CAVE_BAT = {
  /** 同屏洞穴蝙蝠上限 */
  cap: 3,
  width: 0.45,
  height: 0.35,
  speed: 1.8,
  health: 3,
} as const;

/** 溶洞甲虫数值（1.6.13 溶洞更新）：喀斯特群系夜间敌对，硬壳慢行 */
export const KARST_BEETLE = {
  /** 同屏甲虫上限 */
  cap: 3,
  width: 0.6,
  height: 0.4,
  speed: 0.95,
  health: 7,
  damage: 2,
  attackRange: 1.5,
} as const;

/** 蟹数值（热带风光）：沙滩被动生物，低矮小体；只在热带群系地表少量刷新 */
export const CRAB = {
  /** 同屏蟹上限 */
  cap: 3,
  width: 0.6,
  height: 0.35,
  speed: 0.9,
  health: 4,
} as const;

/** 鹦鹉数值（热带风光）：飞行日行生物，镜像蜜蜂的刷新与夜晚清退框架 */
export const PARROT = {
  /** 同屏鹦鹉上限 */
  cap: 2,
  width: 0.45,
  height: 0.4,
  speed: 1.8,
  health: 4,
} as const;

/** 秃鹫数值（荒芜的大陆）：荒芜群系上空的飞行日行食腐者，镜像鹦鹉框架 */
export const VULTURE = {
  /** 同屏秃鹫上限 */
  cap: 3,
  width: 0.8,
  height: 0.55,
  speed: 1.6,
  health: 6,
} as const;

/**
 * 蝎子数值（荒芜的大陆）：荒芜群系的夜行敌对生物。
 * 不进全局敌对池（僵尸 / 骷髅 / 苦力怕 / 蜘蛛不变），只在荒芜群系夜间单独刷新，
 * 白天随敌对生物清退逻辑（daylight > 0.7 且距离 > 24）自然消失。
 */
export const SCORPION = {
  /** 同屏蝎子上限 */
  cap: 4,
  width: 0.7,
  height: 0.3,
  speed: 1.35,
  health: 8,
  damage: 2,
  attackRange: 1.6,
} as const;

/**
 * 大陆生物数值（1.7.0）。
 * 四种生物各自有独立生态域与刷新上限，不进入旧猪羊 / 夜间怪物资池。
 */
export const CONTINENT_MOBS = {
  elk: {
    cap: 4,
    width: 0.85,
    height: 2.3,
    speed: 1.25,
    health: 12,
    fleeSpeed: 1.85,
  },
  bison: {
    cap: 3,
    width: 1.05,
    height: 1.65,
    speed: 0.95,
    health: 20,
    damage: 4,
    attackRange: 2.1,
  },
  snow_leopard: {
    cap: 2,
    width: 0.8,
    height: 0.85,
    speed: 1.65,
    health: 14,
    damage: 4,
    attackRange: 1.9,
  },
  golden_eagle: {
    cap: 2,
    width: 0.65,
    height: 0.55,
    speed: 1.9,
    health: 8,
    damage: 2,
    attackRange: 1.7,
  },
  spawnInterval: 3,
  distMin: 12,
  distMax: 30,
} as const;

export const RANGED = {
  arrowSpeed: 28,
  arrowGravity: 12,
  arrowDamage: 5,
  arrowLifetime: 6,
  /** 拉弦口径：拉满所需秒数，松开后按蓄力缩放初速 / 伤害（详见 player/rangedRules.ts） */
  bowDrawTime: 1.0,
  bowMinSpeedScale: 0.35,
  bowMinDamageScale: 0.2,
  bowCooldown: 0.72,
  bowExhaust: 0.06,
  /** 雪球：0 伤害但击退拉满（投射物参数，ArrowManager 消费） */
  snowballSpeed: 18,
  snowballGravity: 8,
  snowballKnockback: 2.2,
  // 熟肉数值从 FOOD_VALUES 派生，避免与食物数值中心双源
  cooked_porkchop: { food: FOOD_VALUES.cooked_porkchop.food },
  cooked_beef: { food: FOOD_VALUES.cooked_beef.food },
  cooked_rabbit: { food: FOOD_VALUES.cooked_rabbit.food },
};

/**
 * 可燃表（PR3 火焰蔓延）：方块名 → 每次蔓延 tick 的引燃概率（0~1）。
 * 只收录 blocks.ts 真实存在的方块名，分三档（对齐设计契约 §4.1）：
 * - 慢 0.10：原木 / 木板 / 工作台 / 书架
 * - 中 0.30：树叶 / 各色羊毛 / 棉花块
 * - 快 0.50：草方块 / 干草方块 / 仙人掌 / 全部十字面植物
 * 非固体（空气 / 水）、石材、金属矿石等不燃；火焰本身不是可燃方块。
 */
export const FLAMMABLE: Record<string, number> = {
  // 慢：原木 / 木板 / 木类建材
  oak_log: 0.1,
  birch_log: 0.1,
  spruce_log: 0.1,
  acacia_log: 0.1,
  cherry_log: 0.1,
  oak_planks: 0.1,
  birch_planks: 0.1,
  spruce_planks: 0.1,
  crafting_table: 0.1,
  bookshelf: 0.1,
  // 中：树叶 / 羊毛 / 棉
  oak_leaves: 0.3,
  birch_leaves: 0.3,
  spruce_leaves: 0.3,
  acacia_leaves: 0.3,
  cherry_leaves: 0.3,
  white_wool: 0.3,
  red_wool: 0.3,
  blue_wool: 0.3,
  yellow_wool: 0.3,
  orange_wool: 0.3,
  green_wool: 0.3,
  purple_wool: 0.3,
  black_wool: 0.3,
  cotton_block: 0.3,
  // 快：草 / 干草 / 仙人掌
  grass: 0.5,
  dry_grass: 0.5,
  cactus: 0.5,
  // 快：十字面植物（花卉 / 蕨 / 藤 / 作物 / 树苗 / 菌类 / 水生植物）
  tall_grass: 0.5,
  poppy: 0.5,
  dandelion: 0.5,
  red_mushroom: 0.5,
  brown_mushroom: 0.5,
  dead_bush: 0.5,
  sugar_cane: 0.5,
  fern: 0.5,
  bamboo: 0.5,
  bluebell: 0.5,
  allium: 0.5,
  azure_bluet: 0.5,
  oxeye_daisy: 0.5,
  cornflower: 0.5,
  lily_of_the_valley: 0.5,
  tulip_red: 0.5,
  tulip_orange: 0.5,
  tulip_white: 0.5,
  tulip_pink: 0.5,
  sunflower: 0.5,
  lilac: 0.5,
  rose_bush: 0.5,
  peony: 0.5,
  tall_fern: 0.5,
  vine: 0.5,
  lily_pad: 0.5,
  glow_lichen: 0.5,
  moss_carpet: 0.5,
  wheat_seedling: 0.5,
  wheat_growing: 0.5,
  wheat: 0.5,
  sweet_berry_bush: 0.5,
  sweet_berry_bush_ripe: 0.5,
  pumpkin_stem: 0.5,
  oak_sapling: 0.5,
  birch_sapling: 0.5,
  spruce_sapling: 0.5,
  lavender: 0.5,
  buttercup: 0.5,
  forget_me_not: 0.5,
  marigold: 0.5,
  foxglove: 0.5,
  hollyhock: 0.5,
  violet: 0.5,
  wood_anemone: 0.5,
  wild_garlic: 0.5,
  hyacinth: 0.5,
  ivy: 0.5,
  glow_moss: 0.5,
  lingonberry_bush: 0.5,
  snowdrop: 0.5,
  edelweiss: 0.5,
  snow_lily: 0.5,
  crocus: 0.5,
  gentian: 0.5,
  yucca: 0.5,
  desert_marigold: 0.5,
  ghost_flower: 0.5,
  beach_grass: 0.5,
  sea_thrift: 0.5,
  duckweed: 0.5,
  sea_anemone: 0.5,
  red_algae: 0.5,
  moonflower: 0.5,
  glow_fern: 0.5,
  cotton_bush: 0.5,
  rice_plant: 0.5,
  grape_vine: 0.5,
  chili_bush: 0.5,
  lotus: 0.5,
  orchid: 0.5,
  sage: 0.5,
  pitcher_plant: 0.5,
  glow_cordyceps: 0.5,
  seagrass: 0.5,
  kelp: 0.5,
};

/** 可燃条目：`id` 是方块名，`chance` 是每次蔓延 tick 的引燃概率（0~1） */
export interface FlammableEntry {
  id: string;
  chance: number;
}

/**
 * 可燃表注册表：内置表在模块加载时登记，mod 经 CraftAPI.registerFlammable 追加。
 * 查不到即视为不燃（安全缺省），因此这里返回 undefined 而不是抛错。
 */
export const flammableRegistry: ContentRegistry<FlammableEntry> = createRegistry<FlammableEntry>({
  kind: '可燃表',
  seed: Object.entries(FLAMMABLE).map(([id, chance]) => ({ id, chance })),
});

export const flammableChanceOf = (name: string): number | undefined => flammableRegistry.get(name)?.chance;

/**
 * 火焰系统数值中心（PR3）：
 * - lifetime：火焰寿命（秒），实际按 rng ±30% 波动；
 * - spreadScale：蔓延概率全局系数（平衡 / 基准用）；
 * - scanRadius：玩家周围扫描半径（格，水平）；
 * - scanTick：扫描 / 蔓延 / 寿命节拍（秒）；
 * - maxPerTick：每拍最多处理的火源数，避免单帧卡顿；
 * - damageInterval：玩家 / 实体灼烧伤害间隔（秒）；
 * - damage：每次灼烧伤害；
 * - particleBudget：每拍粒子预算（火星 + 烟雾合计），超限跳过，避免火势大时粒子爆炸；
 * - sparkChance / smokeChance：每拍每个热源发射火星 / 烟雾的概率。
 */
export const FIRE = {
  lifetime: 18,
  spreadScale: 1,
  scanRadius: 12,
  scanTick: 0.25,
  maxPerTick: 48,
  damageInterval: 0.5,
  damage: 1,
  particleBudget: 24,
  sparkChance: 0.3,
  smokeChance: 0.5,
} as const;

/**
 * 岩浆 / 熔岩喷涌数值中心（1.6.14 岩浆湖洞与熔岩喷涌）：
 * 伤害与引燃走 LavaSystem，喷涌周期与窗口见 world/lavaEruption.ts（纯逻辑单真源）。
 */
export const LAVA = {
  scanRadius: 6,
  scanVertical: 4,
  scanTick: 0.25,
  damageInterval: 0.5,
  damage: 4,
  magmaDamage: 1,
  particleBudget: 24,
  sparkChance: 0.4,
  igniteChance: 0.5,
  igniteRadius: 2,
  maxIgnitePerTick: 16,
} as const;

/**
 * 温暖系统数值中心（PR5 轻量温暖）：
 * - radius：热源扫描切比雪夫半径（格）；
 * - rise / fall：每秒向目标值靠近的比例系数（指数逼近）；
 * - regenThreshold：温暖值达到该值时回血饥饿门槛降低；
 * - regenHunger：温暖时的回血饥饿门槛；
 * - coldHunger：常温（未达阈值）时的回血饥饿门槛；
 * - exhaustionScale：温暖达标时饥饿消耗（exhaustion）的缩放系数（< 1 表示消耗降低）。
 *
 * 只做「靠近热源更暖」的轻量增益，不含体温 / 冻伤 / 寒冷伤害 / 天气联动。
 */
export const WARMTH = {
  radius: 6,
  rise: 0.5,
  fall: 0.25,
  regenThreshold: 50,
  regenHunger: 14,
  coldHunger: 18,
  exhaustionScale: 0.8,
} as const;

/**
 * 薄雪多层堆叠 + 踩踏反馈数值中心（P5-13）：
 * - heightStep / maxLayers：每层高度 1/8、上限 8 层（8 层 = 整块高，碰撞按实心处理）；
 * - stepGain / mist*：踩踏雪面的雪声增益与雪雾粒子（数量 / 散布 / 速度 / 寿命）；
 * - track*：短时雪面贴花的存续秒数、池容量、尺寸与透明度。
 *
 * 贴花是纯表现层（环形池 + 单次 draw call），不进存档、不改 Chunk 主存储，
 * 淡化到 0 后槽位循环复用，即「随 tick 恢复」。
 */
export const SNOW_LAYER = {
  heightStep: 0.125,
  maxLayers: 8,
  stepGain: 0.12,
  mistCount: 6,
  mistSpread: 0.34,
  mistSpeed: 1.35,
  mistLife: 0.5,
  trackLife: 8,
  trackPool: 96,
  trackLength: 0.3,
  trackWidth: 0.17,
  trackAlpha: 0.55,
  /** P5-15：被动生物每累计这么多米位移踩实一次脚下雪层（每帧写库会放大联机广播量） */
  mobTrampleStep: 1.6,
} as const;

/**
 * 薄雪层融化数值中心（P5-12b）：
 * - tempThreshold：群系温度（0~1）高于该值才可能融化，对齐原版 0.15 量级；
 * - minSkyLight：天空光（0~15）低于该值视为地下 / 浓阴，不融化（避免误杀阴影处薄雪）；
 * - sunSkyLight：达到该值且白天算「直射」，概率乘以 sunBoost；否则按 shadeFactor 衰减；
 * - baseChance / fullChance：温度刚过阈值 / 达到 1 时的每拍融化概率（线性插值）；
 * - heatRadius：热源（火 / 营火 / 灶台 / 灯笼 / 蜡烛）切比雪夫半径，命中即必化；
 * - interval：融化节拍（秒），tickIndex 驱动确定性哈希重掷；
 * - scanRadiusChunks / chunksPerTick：每拍扫描的区块环半径与轮换块数；
 * - maxEvalPerTick / maxMeltsPerTick：每拍评估 / 融化格数上限（分帧预算）。
 *
 * 纯环境行为：融化写 air 走 record=false，不进玩家编辑差分。
 */
export const SNOW_MELT = {
  tempThreshold: 0.15,
  minSkyLight: 9,
  sunSkyLight: 14,
  sunBoost: 1.6,
  shadeFactor: 0.55,
  baseChance: 0.1,
  fullChance: 0.9,
  heatRadius: 1,
  interval: 0.5,
  scanRadiusChunks: 2,
  /** 每拍总扫描区块数（聚焦区 + 全局轮换共用） */
  chunksPerTick: 6,
  /** 其中留给聚焦区（玩家周围 scanRadiusChunks）的额度，其余给全局轮换 */
  focusChunksPerTick: 4,
  maxEvalPerTick: 256,
  maxMeltsPerTick: 64,
} as const;

/**
 * 天候系统数值中心（四季与天候内容更新）：
 * - snowTemperature：温度低于该值（0~1）时降水转为雪；
 * - thunderChance：雨天转为雷暴的概率；
 * - lightningChance / lightningInterval：闪电节拍（秒）与触发概率；
 * - blend：天气状态指数逼近系数（帧率无关）；
 * - darkness：各天气的环境亮度因子（唯一变暗源的基准）；
 * - intensity：各天气的降水强度（0 表示无降水）；
 * - rainBudget / snowBudget：降水粒子容量上限。
 */
export const WEATHER = {
  snowTemperature: 0.35,
  thunderChance: 0.3,
  lightningChance: 0.35,
  lightningInterval: 6,
  blend: 2.5,
  darkness: { clear: 1, rain: 0.72, snow: 0.8, thunder: 0.58 },
  intensity: { clear: 0, rain: 0.6, snow: 0.5, thunder: 0.9 },
  rainBudget: 220,
  snowBudget: 140,
} as const;

/**
 * 凋落物循环数值中心（从 src/world/litter.ts 原样提取）：
 * - decayTicks：分解所需拍数（插件每拍推进一次）；
 * - nutrientPerUnit：每单位凋落物归还的养分；
 * - maxAmount：同一格 + 同一来源的堆积上限，防止长期不分解时无限增长。
 */
export const LITTER = {
  decayTicks: 8,
  nutrientPerUnit: 4,
  maxAmount: 8,
} as const;

/**
 * 寒冷数值中心（四季与天候内容更新）：
 * - rainPenalty / snowPenalty / stormPenalty：各天气每秒温暖惩罚；
 * - winterPenalty / nightPenalty / nightDaylight：冬季与夜晚附加惩罚及夜晚判定；
 * - shelterMultiplier：有遮蔽（头顶实心）时惩罚缩放；
 * - warmthThreshold：低于该温暖值才可能冻伤；
 * - damageInterval / damage：冻伤节拍（秒）与每次伤害。
 */
export const COLD = {
  rainPenalty: 4,
  snowPenalty: 8,
  stormPenalty: 10,
  winterPenalty: 3,
  nightPenalty: 3,
  nightDaylight: 0.2,
  shelterMultiplier: 0.25,
  warmthThreshold: 15,
  damageInterval: 4,
  damage: 1,
} as const;

/**
 * 极寒寒潮数值中心（1.6.1-alpha.1 极寒来袭内容更新）：
 * - periodDays：一轮寒潮的游戏日周期；startOffsetDays：周期内的寒潮起点（给开局留喘息）；
 * - warningDays / activeDays / fadingDays：预警 / 极寒 / 消退时长；
 * - minIntensity：基础强度下限（配合 seed 哈希在 minIntensity~1 之间浮动）；
 * - penalty：极寒期每秒额外温暖惩罚；
 * - damageRateBoost / damageBonus：冻伤节拍加速倍率与每次额外伤害；
 * - minDarkness：暴风雪变暗下限；blend：强度指数逼近系数。
 */
export const COLD_WAVE = {
  periodDays: 4,
  startOffsetDays: 1,
  warningDays: 0.25,
  activeDays: 0.5,
  fadingDays: 0.25,
  minIntensity: 0.6,
  penalty: 6,
  damageRateBoost: 1.5,
  damageBonus: 1,
  minDarkness: 0.55,
  blend: 2,
} as const;

/**
 * 村民数值中心（1.6.3-alpha.1「村民与村庄」内容更新）：
 * - 体型 / 速度 / 生命与既有生物同口径；
 * - reach：准星交互距离（与 player 的 ENTITY_REACH 对齐）；
 * - lookRange：玩家进入该距离时转头注视；
 * - nightDaylight：日照低于该值视为夜晚，村民归巢；
 * - fleeSeconds：被攻击后的逃跑持续时间。
 */
export const VILLAGER = {
  width: 0.6,
  height: 1.9,
  speed: 1.0,
  health: 20,
  reach: 4.2,
  lookRange: 5,
  nightDaylight: 0.35,
  fleeSeconds: 4,
} as const;

/**
 * 村民职业（1.6.8-alpha.2「村民职业与工作站」）：
 * - 职业由村内工作站决定（结构布局派生，见 world/structures.ts 的 villageLayout）；
 * - station 是内置方块名，村庄生成时按布局摆放；
 * - badge 是图集 tile 名，交易面板用它渲染职业徽标；
 * - robe / robeDark / gem 是模型材质色（走 modelResources 的共享缓存，不按实例克隆）；
 * - particle 是在岗环境粒子的颜色（表现层，0~1）。
 */
export interface ProfessionDef {
  /** 稳定 id（报价表 profession 键 / 实体 profession 字段 / 测试断言用） */
  id: string;
  label: string;
  station: string;
  badge: string;
  robe: number;
  robeDark: number;
  gem: number;
  particle: readonly [number, number, number];
}

export const PROFESSIONS: readonly ProfessionDef[] = [
  {
    id: 'farmer',
    label: '农夫',
    station: 'farmer_station',
    badge: 'badge_farmer',
    robe: 0x6f7f35,
    robeDark: 0x4f5c25,
    gem: 0xd9c14a,
    particle: [0.55, 0.75, 0.3],
  },
  {
    id: 'smith',
    label: '铁匠',
    station: 'smith_station',
    badge: 'badge_smith',
    robe: 0x4a4a52,
    robeDark: 0x2f2f36,
    gem: 0xff8a3c,
    particle: [1.0, 0.55, 0.15],
  },
  {
    id: 'fisher',
    label: '渔夫',
    station: 'fisher_station',
    badge: 'badge_fisher',
    robe: 0x3f6f86,
    robeDark: 0x2c4f61,
    gem: 0x7fd0e8,
    particle: [0.45, 0.75, 0.95],
  },
  {
    id: 'butcher',
    label: '屠夫',
    station: 'butcher_station',
    badge: 'badge_butcher',
    robe: 0x8c3b34,
    robeDark: 0x632621,
    gem: 0xf2e6dc,
    particle: [0.85, 0.35, 0.3],
  },
  {
    id: 'librarian',
    label: '图书管理员',
    station: 'librarian_station',
    badge: 'badge_librarian',
    robe: 0x7a4f8c,
    robeDark: 0x573664,
    gem: 0xe8d9a0,
    particle: [0.9, 0.85, 0.65],
  },
  {
    id: 'cartographer',
    label: '制图师',
    station: 'cartographer_station',
    badge: 'badge_cartographer',
    robe: 0x8a6b3f,
    robeDark: 0x624a2a,
    gem: 0x6fd0c0,
    particle: [0.8, 0.7, 0.5],
  },
];

/**
 * 村庄实体侧参数（结构布局参数在 world/structures.ts，这里只管「人」）：
 * - radius：村界半径，村民徘徊与落点范围；
 * - capPerVillage / capTotal：单村与全局容量（商人不单列，共享 capTotal）；
 * - spawnRange：玩家距村中心多近才补生成；
 * - offersPerVillager：单个村民抽取的报价条数；
 * - workRange：村民距自己的工作站多近算「在岗」（表现层在岗动作与粒子的判定距离）。
 */
export const VILLAGES = {
  radius: 26,
  capPerVillage: 6,
  capTotal: 12,
  spawnRange: 56,
  offersPerVillager: 5,
  workRange: 2.4,
} as const;

/**
 * 流浪商人数值中心：
 * - checkInterval：刷新检查节拍；cooldown：两次出现之间的最短间隔；
 * - lifetime：单次存在时长，到点自行离开；
 * - spawnMin / spawnMax：相对玩家的生成距离范围；radius：活动半径；
 * - offers：抽取的报价条数。
 * 计时一律走游戏内秒数（确定性），不使用 Date.now。
 */
export const TRADER = {
  width: 0.6,
  height: 1.9,
  speed: 1.0,
  health: 20,
  checkInterval: 20,
  cooldown: 600,
  lifetime: 420,
  spawnMin: 28,
  spawnMax: 40,
  radius: 8,
  offers: 4,
  /** 每个到访窗口的出现概率（确定性哈希，避免玩家干等） */
  chance: 0.55,
  /** 同时存在的商人数上限（1 = 同一时刻最多一位流浪商人） */
  max: 1,
} as const;

/**
 * 交易报价：玩家付出 give、获得 get。
 * 材料标识与 inventoryKeyToMaterial 同口径（方块名或 'item:xxx'）。
 */
export interface TradeOffer {
  /** 稳定 id（事件负载与测试断言用） */
  id: string;
  /** 按职业过滤的键；缺省 = 通用报价（任何职业 / 无职业村民都可见） */
  profession?: string;
  give: { mat: string; count: number };
  get: { mat: string; count: number };
  /** give.count 的确定性浮动幅度（格）；省略或 0 = 固定价 */
  jitter?: number;
}

/**
 * 村民报价池：以绿宝石为货币，末尾少量以物易物。
 * 抽取与价格浮动见 core/village.ts（必须确定性，禁止 Math.random）。
 */
export const TRADES: readonly TradeOffer[] = [
  // —— 收购：物资换绿宝石 ——
  { id: 'sell_wheat', give: { mat: 'wheat', count: 18 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_beef', give: { mat: 'item:beef', count: 10 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_porkchop', give: { mat: 'item:porkchop', count: 10 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_leather', give: { mat: 'item:leather', count: 6 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_feather', give: { mat: 'item:feather', count: 12 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_egg', give: { mat: 'item:egg', count: 12 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_honeycomb', give: { mat: 'item:honeycomb', count: 4 }, get: { mat: 'item:emerald', count: 1 } },
  { id: 'sell_coal', give: { mat: 'item:coal', count: 15 }, get: { mat: 'item:emerald', count: 1 } },
  // —— 出售：绿宝石换物资 ——
  { id: 'buy_apple', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'item:apple', count: 6 } },
  {
    id: 'buy_cooked_beef',
    give: { mat: 'item:emerald', count: 1 },
    get: { mat: 'item:cooked_beef', count: 4 },
    jitter: 1,
  },
  { id: 'buy_torch', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'torch', count: 8 } },
  { id: 'buy_bone_meal', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'item:bone_meal', count: 4 } },
  { id: 'buy_iron', give: { mat: 'item:emerald', count: 2 }, get: { mat: 'item:iron_ingot', count: 1 }, jitter: 1 },
  // —— 以物易物：不经过货币 ——
  { id: 'barter_string_feather', give: { mat: 'item:string', count: 8 }, get: { mat: 'item:feather', count: 4 } },
  {
    id: 'barter_berries_seeds',
    give: { mat: 'item:sweet_berries', count: 12 },
    get: { mat: 'item:wheat_seeds', count: 6 },
  },
  { id: 'barter_cotton_string', give: { mat: 'item:cotton', count: 4 }, get: { mat: 'item:string', count: 4 } },
  // —— 职业专属（1.6.8-alpha.2）：只对绑定该职业的村民可见，通用池之外各加 2 条 ——
  {
    id: 'farmer_sell_rice',
    profession: 'farmer',
    give: { mat: 'item:rice', count: 10 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'farmer_buy_seeds',
    profession: 'farmer',
    give: { mat: 'item:emerald', count: 1 },
    get: { mat: 'item:wheat_seeds', count: 8 },
  },
  {
    id: 'smith_sell_raw_iron',
    profession: 'smith',
    give: { mat: 'item:raw_iron', count: 4 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'smith_buy_bronze',
    profession: 'smith',
    give: { mat: 'item:emerald', count: 2 },
    get: { mat: 'item:bronze_ingot', count: 1 },
    jitter: 1,
  },
  {
    id: 'fisher_sell_cod',
    profession: 'fisher',
    give: { mat: 'item:cod', count: 8 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'fisher_buy_cooked_salmon',
    profession: 'fisher',
    give: { mat: 'item:emerald', count: 1 },
    get: { mat: 'item:cooked_salmon', count: 3 },
  },
  {
    id: 'butcher_sell_porkchop',
    profession: 'butcher',
    give: { mat: 'item:porkchop', count: 6 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'butcher_buy_cooked_porkchop',
    profession: 'butcher',
    give: { mat: 'item:emerald', count: 1 },
    get: { mat: 'item:cooked_porkchop', count: 4 },
  },
  {
    id: 'librarian_sell_ink',
    profession: 'librarian',
    give: { mat: 'item:ink_sac', count: 6 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'librarian_buy_lapis',
    profession: 'librarian',
    give: { mat: 'item:emerald', count: 2 },
    get: { mat: 'item:lapis', count: 4 },
    jitter: 1,
  },
  {
    id: 'cartographer_sell_glow_spore',
    profession: 'cartographer',
    give: { mat: 'item:glow_spore', count: 6 },
    get: { mat: 'item:emerald', count: 1 },
  },
  {
    id: 'cartographer_buy_lantern',
    profession: 'cartographer',
    give: { mat: 'item:emerald', count: 2 },
    get: { mat: 'lantern', count: 2 },
  },
];

/** 流浪商人报价池：偏向别处难稳定获取的货，一律收绿宝石 */
export const TRADER_TRADES: readonly TradeOffer[] = [
  {
    id: 'trader_amethyst',
    give: { mat: 'item:emerald', count: 2 },
    get: { mat: 'item:amethyst', count: 1 },
    jitter: 1,
  },
  { id: 'trader_honey', give: { mat: 'item:emerald', count: 3 }, get: { mat: 'item:honey', count: 1 } },
  { id: 'trader_rose_tea', give: { mat: 'item:emerald', count: 2 }, get: { mat: 'item:rose_tea', count: 2 } },
  { id: 'trader_garlic', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'item:garlic', count: 4 } },
  { id: 'trader_bluebell', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'bluebell', count: 2 } },
  { id: 'trader_allium', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'allium', count: 2 } },
  { id: 'trader_lily', give: { mat: 'item:emerald', count: 1 }, get: { mat: 'lily_of_the_valley', count: 2 } },
  { id: 'trader_diamond', give: { mat: 'item:emerald', count: 6 }, get: { mat: 'item:diamond', count: 1 }, jitter: 1 },
];

/**
 * 中暑数值中心（1.6.4 热带风光）：镜像 COLD 的热端对偶。
 * - tempThreshold：列温度超过该值才开始积累暴晒惩罚；
 * - noonPenalty：正午满日晒的基准每秒热应激（按温度超出幅度线性缩放）；
 * - shelterMultiplier：树荫 / 屋檐下的衰减（复用寒冷侧同款遮蔽判定）；
 * - damageInterval / damage：中暑节拍与每次伤害。
 */
export const HEAT = {
  tempThreshold: 0.62,
  noonPenalty: 5,
  shelterMultiplier: 0.25,
  damageInterval: 4,
  damage: 1,
} as const;

/**
 * 热浪数值中心（1.6.4 热带风光）：镜像 COLD_WAVE 的周期性热浪。
 * 字段语义与 COLD_WAVE 一致；penalty 是热浪期每秒额外热应激。
 */
export const HEAT_WAVE = {
  periodDays: 4,
  startOffsetDays: 2,
  warningDays: 0.25,
  activeDays: 0.5,
  fadingDays: 0.25,
  minIntensity: 0.6,
  penalty: 5,
  damageRateBoost: 1.5,
  damageBonus: 1,
  blend: 2,
} as const;

/**
 * 干燥应激数值中心（1.6.5 荒芜的大陆）：
 * - baseDrain：荒芜群系白天正午的基准每秒 exhaustion（4 点折算 1 点饥饿）；
 * - nightDrain：夜间只剩夜风消耗；
 * - shelterMultiplier：树荫 / 屋檐下的衰减（复用寒冷 / 中暑侧同款遮蔽判定）；
 * - stormPenalty：沙尘暴强度 1 时叠加的每秒额外消耗。
 */
export const ARIDITY = {
  baseDrain: 0.05,
  nightDrain: 0.02,
  shelterMultiplier: 0.3,
  stormPenalty: 0.08,
} as const;

/**
 * 沙尘暴数值中心（1.6.5 荒芜的大陆）：镜像 COLD_WAVE / HEAT_WAVE
 * 的周期性灾害，周期更长（5 日一轮回）、活动期更久（0.7 日）。
 */
export const DUST_STORM = {
  periodDays: 5,
  startOffsetDays: 2.5,
  warningDays: 0.3,
  activeDays: 0.7,
  fadingDays: 0.3,
  minIntensity: 0.55,
  blend: 2,
} as const;

/**
 * 战斗核心数值中心（1.7.0-alpha.1「带上兵甲」PR-1；P5-2 补横扫几何与格挡基础动作）。
 * - chargeFloor / chargeCurve：蓄力伤害系数 = floor + (1-floor) * p^curve；
 * - minInterval：最小出手间隔（允许提前出手，但限制连点刷帧）；
 * - critMultiplier：暴击（会心一击）伤害倍率；
 * - baseAttackTime：徒手攻击完整冷却（秒）；
 * - knockbackBase / knockbackMax：近战基础击退速度与倍率封顶；
 * - sweepRadius / sweepVertical / sweepArcCos：横扫候选筛选几何（项目口径，见 combatRules）；
 * - blockRaiseTime / blockReduction / blockArcCos / blockMoveScale：盾牌格挡基础动作。
 *
 * 新增字段只追加，PR-1 既有数值一律不动。
 */
export const COMBAT = {
  chargeFloor: 0.2,
  chargeCurve: 2,
  minInterval: 0.15,
  critMultiplier: 1.5,
  baseAttackTime: 0.55,
  knockbackBase: 3.2,
  knockbackMax: 6.4,
  /**
   * 横扫候选几何（P5-2）：以主目标为中心的水平半径 / 竖直容差（格），
   * 以及相对玩家面向的前半球判定（点积 ≥ arcCos）。设计案只要求命中多实体框架，
   * 未冻结具体几何；这里取保守的前半球，附魔「横扫之刃」实装后如有需要再调。
   */
  sweepRadius: 2.5,
  sweepVertical: 1.5,
  sweepArcCos: 0,
  /**
   * 盾牌格挡（P5-2 基础动作；P5-5 收紧为必须持盾，并补耐久消耗与斧破防）。
   * - raiseTime 0.25s：策划案 PR-2「手持右键举盾（约 0.25s 抬起）」；
   * - reduction 1.0：wiki 盾牌「完全抵挡来自正面的近战与弹射物」，此处全额削减；
   * - arcCos 0：正面 ±90° 半球，背击 / 侧后方绕过举盾；
   * - moveScale 0.5：wiki 举盾时移动减速；
   * - durability 336 / blockCost 1：wiki 盾牌耐久 336，每次成功格挡固定扣 1 点；
   * - disableTime 5：wiki 斧（含下界合金斧）命中举盾者会使其盾牌失效 5 秒。
   */
  blockRaiseTime: 0.25,
  blockReduction: 1.0,
  blockArcCos: 0,
  blockMoveScale: 0.5,
  blockDurability: 336,
  blockCost: 1,
  blockDisableTime: 5,
} as const;

/**
 * 地质活动数值中心（1.7.0-alpha.2「地脉苏醒」）。
 *
 * 周期骨架镜像 COLD_WAVE / HEAT_WAVE，但周期略长、预警略早（灾害要留出躲避时间）。
 * 改写预算写死在这里：每帧只消费 writesPerFrame 条，避免集中 setBlock 拉爆脏区块。
 */
export const GEO = {
  periodDays: 5,
  startOffsetDays: 1.5,
  warningDays: 0.3,
  activeDays: 0.45,
  fadingDays: 0.3,
  minIntensity: 0.55,
  blend: 1.8,
  /** 震中相对玩家的偏移半径（格） */
  epicenterRadius: 22,
  /** 断层噪声格尺度 / 开裂阈值 */
  faultScale: 26,
  faultThreshold: 0.42,
  /** 地震裂缝半长 / 火山铺开半径 / 海啸波前跨度 */
  quakeRadius: 9,
  eruptionRadius: 5,
  tsunamiSpan: 10,
  tsunamiHeight: 3,
  /** 单次事件最多排入队列的条目数；每帧消费上限 */
  maxWritesPerEvent: 96,
  writesPerFrame: 12,
  /**
   * 联动阈值：本轮基础强度（minIntensity~1 均匀分布）达标后，
   * 火山带 / 海域才升级为火山 / 海啸。阈值必须高于 minIntensity，
   * 否则每轮必定升级，「有时只是地震」的层次会失效。
   */
  eruptionThreshold: 0.7,
  tsunamiThreshold: 0.75,
  /** 生存挑战：主震范围内按节拍掉血（走 survival.damage 的无敌帧） */
  damageRadius: 14,
  damageInterval: 1.2,
  damage: 1,
} as const;

/** 实体 AI 感知参数（1.6.10-alpha.1「心智觉醒」）。 */
export const AI_PERCEPTION = {
  /** 水平视野角（度）；实体无朝向信息时不限制视野 */
  fovDeg: 120,
  /** 垂直视野角（度） */
  verticalFovDeg: 90,
  /** 听觉基准半径（格） */
  hearingRadius: 14,
  /** 邻近实体采样半径（格） */
  nearbyRadius: 8,
  /** 感知刷新间隔（tick）：每 N tick 拉一次邻近实体快照 */
  refreshTicks: 4,
  /** 可跨越的高度差（格） */
  stepHeight: 1,
  /** 可承受的落差（格） */
  maxFall: 3,
  /** A* 单次展开上限（超限视为不可达，退化为直冲） */
  pathMaxExpansions: 512,
  /** 路径节点的到达半径（格） */
  pathNodeRadius: 0.45,
  /** 卡住判定：连续多少 tick 位移不足即视为卡住 */
  stuckTicks: 12,
  /** 卡住判定的位移阈值（格） */
  stuckEpsilon: 0.05,
  /** 每秒重规划次数上限 */
  replanPerSecond: 2,
} as const;

/**
 * 难度档系数（1.6.10-alpha.1）。
 *
 * normal 档对齐升级前的手感基线：敌对上限 4（= 旧 POPULATION.hostileCap）、
 * 伤害 1、记忆 12 秒、攻击冷却 1 倍。
 */
export const AI_DIFFICULTY = {
  peaceful: { vision: 0, hearing: 0, damage: 0, hostileCap: 0, memoryTtl: 0, attackCooldown: 1 },
  easy: { vision: 14, hearing: 10, damage: 0.75, hostileCap: 2, memoryTtl: 8, attackCooldown: 1.1 },
  normal: { vision: 24, hearing: 14, damage: 1, hostileCap: 4, memoryTtl: 12, attackCooldown: 1 },
  hard: { vision: 32, hearing: 20, damage: 1.25, hostileCap: 7, memoryTtl: 18, attackCooldown: 0.9 },
} as const;

/** 难度档名。 */
export type Difficulty = keyof typeof AI_DIFFICULTY;

/** 生物跳跃初速（格 / 秒）：与玩家跳跃量级一致，够跨 1 格高差。 */
export const AI_JUMP_VELOCITY = 8.4;

/**
 * 手感参数（P5-11 跳跃缓冲 / 土狼时间）。
 *
 * Minecraft Java 原版没有这两个机制，属社区通行改进；只影响「何时允许起跳」，
 * 不改变起跳速度 / 重力 / 疾跑跳距离等数值契约（见 player.ts 的 JUMP_VEL / GRAVITY）。
 * 主循环按帧 dt 积分（60fps 下 1 帧 ≈ 16.7ms），窗口按秒存储：
 * 120ms ≈ 7 帧、100ms ≈ 6 帧，均落在常见的 80~120ms 量级。两值置 0 即关闭对应机制。
 */
export const FEEL = {
  /** 跳跃缓冲（秒）：落地前该窗口内按下跳跃键，落地瞬间自动起跳 */
  jumpBufferSeconds: 0.12,
  /** 土狼时间（秒）：离开可站立面后该窗口内仍允许起跳 */
  coyoteSeconds: 0.1,
} as const;
