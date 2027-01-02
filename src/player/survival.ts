import { foodValueOf, NEW_ITEMS, WARMTH } from '../core/tuning';
import { type BlockId, clamp, type GameMode, type Vec3Like } from '../core/types';
import type { EventService } from '../services/events';
import { type DamageKind, EXTENSION_POINTS } from '../services/plugins/extensions';
import { altitudeExhaustionScale } from '../world/altitude';
import type { BlockRegistry } from '../world/blocks';
import type { BuffId } from '../world/buffs';
import { paintingIdOf } from '../world/paintings';
import { parseEnchantedBook } from './enchanting';
import { EQUIPMENT } from './equipment';
import { levelProgressOf, MAX_LEVEL, totalXpForLevel, xpToNextLevel } from './experience';

/**
 * 生存模式状态机：生命 / 饥饿 / 氧气 / 背包 / 进食 / 死亡与重生。
 * 纯逻辑层，不依赖 three.js 与 DOM，便于测试与替换 UI。
 */

export const MAX_HEALTH = 20;
/** 生存模式更新（v1.6.14）：奶桶饮用数值（不走饥饿 food 分支，满饥饿也可喝） */
export const MILK_HEAL = 2;
export const MILK_WARMTH_GAIN = 12;
export const MILK_WARMTH_CAP = 60;
export const MAX_HUNGER = 20;
export const MAX_BREATH = 15;

export type StackKind = 'block' | 'item';

/** 快捷栏 / 背包里的一格：方块（数字 id）或物品（字符串名） */
export interface Stack {
  kind: StackKind;
  id: number | string;
}

export interface ItemDefinition {
  name: string;
  label: string;
  /** 图集中的纹理名 */
  tile: string;
  /** 进食恢复的饥饿值（0~20） */
  food?: number;
  /** 进食恢复的饱和度（0~20，不超过当前饥饿值） */
  saturation?: number;
  /** 右键时种植的方块名（种子 / 浆果等可种植物品） */
  plant?: string;
  /** 铁桶三件套标记：bucket / water_bucket / milk_bucket（由 player.tryBucketUse 处理交互） */
  bucket?: 'empty' | 'water' | 'milk';
}

/** 由装备定义表生成物品条目，保证 id / label / tile 与 EQUIPMENT 单一来源一致 */
const EQUIP_ITEMS: Record<string, ItemDefinition> = {};
for (const def of Object.values(EQUIPMENT)) {
  EQUIP_ITEMS[def.id] = { name: def.id, label: def.label, tile: def.tile };
}

/**
 * 由食物数值注册表派生可食物品的 food / saturation，避免数值两处维护。
 * 取不到数值时按「非食物」处理（不抛错）：mod 食物走运行时注册，不在内置表里。
 */
const foodDef = (name: string, extra: Partial<ItemDefinition> = {}): ItemDefinition => {
  const v = foodValueOf(name);
  return {
    name,
    label: extra.label ?? name,
    tile: extra.tile ?? name,
    ...(v ? { food: v.food, saturation: v.saturation } : {}),
    ...extra,
  };
};

export const ITEMS: Record<string, ItemDefinition> = {
  apple: foodDef('apple', { label: '苹果', tile: 'apple' }),
  /** 世界内可拍打 / 投掷的篮球：创造模式靠 consume 恒 true 天然无限取用 */
  basketball: { name: 'basketball', label: '篮球', tile: 'basketball' },
  porkchop: foodDef('porkchop', { label: '生猪排', tile: 'porkchop' }),
  wheat_seeds: { name: 'wheat_seeds', label: '小麦种子', tile: 'wheat_seeds', plant: 'wheat_seedling' },
  sweet_berries: foodDef('sweet_berries', {
    label: '甜浆果',
    tile: 'sweet_berries',
    plant: 'sweet_berry_bush',
  }),
  nectar: foodDef('nectar', { label: '花蜜', tile: 'nectar' }),
  stick: { name: 'stick', label: '木棍', tile: 'stick' },
  // ---- 生物 / 弓箭内容更新：材料与远程武器（数值在 core/tuning.ts 的 NEW_ITEMS / RANGED）----
  gunpowder: { name: 'gunpowder', label: '火药', tile: 'gunpowder', food: NEW_ITEMS.gunpowder.food },
  string: { name: 'string', label: '线', tile: 'string', food: NEW_ITEMS.string.food },
  ink_sac: { name: 'ink_sac', label: '墨囊', tile: 'ink_sac', food: NEW_ITEMS.ink_sac.food },
  flint: { name: 'flint', label: '燧石', tile: 'flint', food: NEW_ITEMS.flint.food },
  bow: { name: 'bow', label: '弓', tile: 'bow', food: NEW_ITEMS.bow.food },
  /** 基础体验还原工程 第二轮：钓鱼竿（右键对水面抛竿，咬钩窗口收竿得鱼） */
  fishing_rod: { name: 'fishing_rod', label: '钓鱼竿', tile: 'fishing_rod' },
  // ---- 生存模式更新（v1.6.14）铁桶三件套：均不设 food 字段，避免走普通 eat() 满饥饿拒吃分支 ----
  bucket: { name: 'bucket', label: '铁桶', tile: 'bucket', bucket: 'empty' },
  water_bucket: { name: 'water_bucket', label: '水桶', tile: 'water_bucket', bucket: 'water' },
  milk_bucket: { name: 'milk_bucket', label: '奶桶', tile: 'milk_bucket', bucket: 'milk' },
  // ---- 「生存模式更新」（v1.6.14）纸书与附魔书闭环：纸 / 书为普通物品，附魔书走编码键 ----
  paper: { name: 'paper', label: '纸', tile: 'paper' },
  book: { name: 'book', label: '书', tile: 'book' },
  /** 附魔书的「基名」；实际库存键形如 `i:enchanted_book:<ench>:<lvl>`，由 itemDef 前缀解析 */
  enchanted_book: { name: 'enchanted_book', label: '附魔书', tile: 'enchanted_book' },
  arrow: { name: 'arrow', label: '箭', tile: 'arrow', food: NEW_ITEMS.arrow.food },
  /** 雪球：0 伤害但击退拉满的投掷物（PR-2；复用雪块贴图，不新增图集） */
  snowball: { name: 'snowball', label: '雪球', tile: 'snow' },
  /** 堆肥 / 动物掉落的有机肥：给土壤补 35 养分 */
  fertilizer: { name: 'fertilizer', label: '肥料', tile: 'fertilizer' },
  /** 骷髅掉落的骨粉：补 55 养分并给目标植物 15 能量 */
  bone_meal: { name: 'bone_meal', label: '骨粉', tile: 'bone_meal' },
  // v1.7.0：内容植物产出（葡萄可种回，其余按用途进入合成）
  cotton: { name: 'cotton', label: '棉花', tile: 'cotton' },
  rice: foodDef('rice', { label: '稻米', tile: 'rice' }),
  grapes: foodDef('grapes', { label: '葡萄', tile: 'grapes', plant: 'grape_vine' }),
  chili: foodDef('chili', { label: '辣椒', tile: 'chili' }),
  glow_spore: { name: 'glow_spore', label: '荧光孢子', tile: 'glow_spore' },
  /** 内容体系新增物品：食物 / 饱和度统一取自 tuning.ts 的食物数值注册表 */
  coal: { name: 'coal', label: '煤炭', tile: 'coal' },
  leather: { name: 'leather', label: '皮革', tile: 'leather' },
  beef: foodDef('beef', { label: '生牛肉', tile: 'beef' }),
  feather: { name: 'feather', label: '羽毛', tile: 'feather' },
  egg: foodDef('egg', { label: '鸡蛋', tile: 'egg' }),
  rabbit_meat: foodDef('rabbit_meat', { label: '兔肉', tile: 'rabbit_meat' }),
  // 熔炉 / 营火烤熟后的产物（营火直接烤、熔炉烧炼共用）
  cooked_beef: foodDef('cooked_beef', { label: '熟牛肉', tile: 'cooked_beef' }),
  cooked_porkchop: foodDef('cooked_porkchop', { label: '熟猪排', tile: 'cooked_porkchop' }),
  cooked_rabbit: foodDef('cooked_rabbit', { label: '熟兔肉', tile: 'cooked_rabbit' }),
  // 螃蟹掉落：食物数值早在 core/tuning.ts 登记、图集也有贴图，但物品表漏登，
  // 导致 JEI / 合成 / 营火面板取不到图标与中文名（显示破图 + 英文 id）。
  crab_leg: foodDef('crab_leg', { label: '蟹腿', tile: 'crab_leg' }),
  cooked_crab_leg: foodDef('cooked_crab_leg', { label: '烤蟹腿', tile: 'cooked_crab_leg' }),
  // v1.7.0 重点株特化产物：野蒜与玫瑰果及其合成菜式
  garlic: foodDef('garlic', { label: '大蒜', tile: 'garlic' }),
  rose_hips: { name: 'rose_hips', label: '玫瑰果', tile: 'rose_hips' },
  garlic_rice: foodDef('garlic_rice', { label: '蒜香米饭', tile: 'garlic_rice' }),
  rose_tea: foodDef('rose_tea', { label: '玫瑰果茶', tile: 'rose_tea' }),
  // 愿春风永续：蜜蜂掉落的蜂巢，4 个合成 1 份蜂蜜
  honeycomb: { name: 'honeycomb', label: '蜂巢', tile: 'honeycomb' },
  honey: foodDef('honey', { label: '蜂蜜', tile: 'honey' }),
  // 荒芜的大陆：盐碱滩的盐壳破坏后掉落的盐粒（合成盐块的材料）
  salt: { name: 'salt', label: '盐粒', tile: 'salt' },
  // 沙漠与绿洲：椰枣丛掉落的椰枣（可食）；仙人掌刺 / 月光花走材料与装饰闭环
  date_palm: foodDef('date_palm', { label: '椰枣', tile: 'date_palm_item' }),
  date_preserve: foodDef('date_preserve', { label: '椰枣蜜饯', tile: 'date_palm_item' }),
  cactus_spine: { name: 'cactus_spine', label: '仙人掌刺', tile: 'cactus_spine' },
  moonlight_flower: { name: 'moonlight_flower', label: '月光花', tile: 'moonlight_flower' },
  // ---- 矿物→材料→熔炼闭环（远端新增）：原矿 / 锭 / 矿物材料 ----
  raw_iron: { name: 'raw_iron', label: '粗铁', tile: 'raw_iron' },
  raw_gold: { name: 'raw_gold', label: '粗金', tile: 'raw_gold' },
  raw_copper: { name: 'raw_copper', label: '粗铜', tile: 'raw_copper' },
  iron_ingot: { name: 'iron_ingot', label: '铁锭', tile: 'iron_ingot' },
  gold_ingot: { name: 'gold_ingot', label: '金锭', tile: 'gold_ingot' },
  copper_ingot: { name: 'copper_ingot', label: '铜锭', tile: 'copper_ingot' },
  // 青铜时代：铜锡合金锭，青铜工具 / 盔甲 / 建材的统一材料
  bronze_ingot: { name: 'bronze_ingot', label: '青铜锭', tile: 'bronze_ingot' },
  diamond: { name: 'diamond', label: '钻石', tile: 'diamond' },
  lapis: { name: 'lapis', label: '青金石', tile: 'lapis' },
  redstone: { name: 'redstone', label: '红石粉', tile: 'redstone' },
  emerald: { name: 'emerald', label: '绿宝石', tile: 'emerald' },
  // 矿产扩充：银 / 锡粗矿烧炼成锭，紫水晶直接作宝石
  raw_silver: { name: 'raw_silver', label: '粗银', tile: 'raw_silver' },
  raw_tin: { name: 'raw_tin', label: '粗锡', tile: 'raw_tin' },
  silver_ingot: { name: 'silver_ingot', label: '银锭', tile: 'silver_ingot' },
  tin_ingot: { name: 'tin_ingot', label: '锡锭', tile: 'tin_ingot' },
  amethyst: { name: 'amethyst', label: '紫水晶', tile: 'amethyst' },
  charcoal: { name: 'charcoal', label: '木炭', tile: 'charcoal' },
  // ---- 深邃之海：鱼肉食物（生鱼微量充饥，熟鱼接近熟肉档）----
  cod: foodDef('cod', { label: '鳕鱼', tile: 'cod' }),
  salmon: foodDef('salmon', { label: '鲑鱼', tile: 'salmon' }),
  tropical_fish: foodDef('tropical_fish', { label: '热带鱼', tile: 'tropical_fish' }),
  pufferfish: foodDef('pufferfish', { label: '河豚', tile: 'pufferfish' }),
  cooked_cod: foodDef('cooked_cod', { label: '烤鳕鱼', tile: 'cooked_cod' }),
  cooked_salmon: foodDef('cooked_salmon', { label: '烤鲑鱼', tile: 'cooked_salmon' }),
  // ---- 1.7.0 大陆：猎物肉 / 毛皮 / 牛角 / 金雕爪 ----
  venison: foodDef('venison', { label: '鹿肉', tile: 'venison' }),
  cooked_venison: foodDef('cooked_venison', { label: '烤鹿肉', tile: 'cooked_venison' }),
  bison_meat: foodDef('bison_meat', { label: '野牛肉', tile: 'bison_meat' }),
  cooked_bison_meat: foodDef('cooked_bison_meat', { label: '烤野牛肉', tile: 'cooked_bison_meat' }),
  fur: { name: 'fur', label: '毛皮', tile: 'fur' },
  horn: { name: 'horn', label: '牛角', tile: 'horn' },
  eagle_talon: { name: 'eagle_talon', label: '金雕爪', tile: 'eagle_talon' },
  // ---- 农夫乐事：种子 → 食材 → 半成品 → 菜肴（数值见 tuning.ts FOOD_VALUES） ----
  tomato_seeds: { name: 'tomato_seeds', label: '番茄种子', tile: 'tomato_seeds', plant: 'tomato_stage0' },
  cabbage_seeds: { name: 'cabbage_seeds', label: '卷心菜种子', tile: 'cabbage_seeds', plant: 'cabbage_stage0' },
  onion_seeds: { name: 'onion_seeds', label: '洋葱种子', tile: 'onion_seeds', plant: 'onion_stage0' },
  corn_seeds: { name: 'corn_seeds', label: '玉米种子', tile: 'corn_seeds', plant: 'corn_stage0' },
  tomato: foodDef('tomato', { label: '番茄', tile: 'tomato' }),
  cabbage: foodDef('cabbage', { label: '卷心菜', tile: 'cabbage' }),
  onion: foodDef('onion', { label: '洋葱', tile: 'onion' }),
  corn: foodDef('corn', { label: '玉米', tile: 'corn' }),
  // 半成品：砧板切配的产物，不可直接食用
  diced_tomato: { name: 'diced_tomato', label: '番茄丁', tile: 'diced_tomato' },
  shredded_cabbage: { name: 'shredded_cabbage', label: '卷心菜丝', tile: 'shredded_cabbage' },
  sliced_onion: { name: 'sliced_onion', label: '洋葱丝', tile: 'sliced_onion' },
  corn_kernels: { name: 'corn_kernels', label: '玉米粒', tile: 'corn_kernels' },
  minced_garlic: { name: 'minced_garlic', label: '蒜末', tile: 'minced_garlic' },
  // 九道菜：汤锅按「材料多重集严格相等」出菜
  tomato_soup: foodDef('tomato_soup', { label: '番茄汤', tile: 'tomato_soup' }),
  onion_omelette: foodDef('onion_omelette', { label: '洋葱煎蛋', tile: 'onion_omelette' }),
  tomato_egg_stirfry: foodDef('tomato_egg_stirfry', { label: '番茄炒蛋', tile: 'tomato_egg_stirfry' }),
  garlic_cabbage: foodDef('garlic_cabbage', { label: '蒜蓉卷心菜', tile: 'garlic_cabbage' }),
  corn_chowder: foodDef('corn_chowder', { label: '玉米浓汤', tile: 'corn_chowder' }),
  cabbage_roll: foodDef('cabbage_roll', { label: '卷心菜卷', tile: 'cabbage_roll' }),
  corn_porridge: foodDef('corn_porridge', { label: '玉米粥', tile: 'corn_porridge' }),
  country_stew: foodDef('country_stew', { label: '农家炖菜', tile: 'country_stew' }),
  farmers_feast: foodDef('farmers_feast', { label: '农夫盛宴', tile: 'farmers_feast' }),
  // ---- 原版体验还原工程：农作物与收获物（种植入口见 plant 字段）----
  carrot: foodDef('carrot', { label: '胡萝卜', tile: 'carrot_item', plant: 'carrot_seedling' }),
  potato: foodDef('potato', { label: '土豆', tile: 'potato_item', plant: 'potato_seedling' }),
  beetroot: foodDef('beetroot', { label: '甜菜根', tile: 'beetroot_item' }),
  beetroot_seeds: {
    name: 'beetroot_seeds',
    label: '甜菜种子',
    tile: 'beetroot_seeds',
    plant: 'beetroot_seedling',
  },
  melon_slice: foodDef('melon_slice', { label: '西瓜片', tile: 'melon_slice' }),
  melon_seeds: { name: 'melon_seeds', label: '西瓜种子', tile: 'melon_seeds', plant: 'melon_stem' },
  baked_potato: foodDef('baked_potato', { label: '烤土豆', tile: 'baked_potato' }),
  // 内容更新「灌木丛与草丛」：灌木采收的坚果 / 浆果（可生食，数值在 tuning.ts FOOD_VALUES）
  hazelnut: foodDef('hazelnut', { label: '榛子', tile: 'hazelnut' }),
  currant: foodDef('currant', { label: '红醋栗', tile: 'currant' }),
  gooseberry: foodDef('gooseberry', { label: '醋栗', tile: 'gooseberry' }),
  /** 绘画台耗材：一张空白画布，在绘画台上画成「画」 */
  canvas: { name: 'canvas', label: '画布', tile: 'canvas' },
  /** P6 展示框：手持右键竖直墙面挂出，可放入任意物品 / 空手旋转（框内物品不占堆叠） */
  item_frame: { name: 'item_frame', label: '展示框', tile: 'item_frame' },
  /** P6 盔甲架：放在实心块顶面，可右手持物 / 空手转向；生存模式取下必掉回物品 */
  armor_stand: { name: 'armor_stand', label: '盔甲架', tile: 'armor_stand' },
  /**
   * P7-2 潮涌核心：手持右键水格放入水体（需实心底面），激活后范围增益。
   * 它是「物品形态」：放置走 Player.tryPlaceConduit 的专用水格校验，故必须在 ITEMS 登记，
   * 否则合成产物 / 掉落拾取无法以 i:conduit 入包。
   */
  conduit: { name: 'conduit', label: '潮涌核心', tile: 'conduit' },
  // 注意：信标（beacon）刻意不登记在 ITEMS —— 它是普通方块，合成产物与掉落都必须是
  // b:<id> 方块栈，才能走通用 doPlace 放置到金字塔顶。若在此登记同名物品，addDrop 会因
  // itemDef 优先而把掉落物路由成 i:beacon，而物品形态没有放置处理器，导致信标无法放置 / 回收再放。

  // ---- 1.6.12 行星式内容更新：星铁材料链与星礁掉落物（星铁工具由 EQUIP_ITEMS 自动并入）----
  raw_star_iron: { name: 'raw_star_iron', label: '粗星铁', tile: 'raw_star_iron' },
  star_ingot: { name: 'star_ingot', label: '星铁锭', tile: 'star_ingot' },
  star_dust: { name: 'star_dust', label: '星尘', tile: 'star_dust' },
  aurora_shard: { name: 'aurora_shard', label: '极光碎片', tile: 'aurora_shard' },
  starberry: foodDef('starberry', { label: '星莓', tile: 'starberry' }),
  star_pearl: { name: 'star_pearl', label: '星珠', tile: 'star_pearl' },
  // ---- 1.6.13 溶洞更新：方解石碎片 / 溶洞珍珠 / 发光菇（食物）/ 蝙蝠翼 / 甲虫壳 ----
  calcite_shard: { name: 'calcite_shard', label: '方解石碎片', tile: 'calcite_shard' },
  cave_pearl: { name: 'cave_pearl', label: '溶洞珍珠', tile: 'cave_pearl' },
  glowcap: foodDef('glowcap', { label: '发光菇', tile: 'glowcap' }),
  bat_wing: { name: 'bat_wing', label: '蝙蝠翼', tile: 'bat_wing' },
  beetle_shell: { name: 'beetle_shell', label: '甲虫壳', tile: 'beetle_shell' },
  // ---- 1.6.14 岩浆湖洞与熔岩喷涌：岩浆碎块 / 岩浆碎片 / 岩浆珠 ----
  magma_clump: { name: 'magma_clump', label: '岩浆碎块', tile: 'magma_clump' },
  lava_shard: { name: 'lava_shard', label: '岩浆碎片', tile: 'lava_shard' },
  lava_pearl: { name: 'lava_pearl', label: '岩浆珠', tile: 'lava_pearl' },
  ...EQUIP_ITEMS,
};

/** 画物品的通用图标 tile（真正的画面由 HUD 的图标提供方按像素绘制） */
const PAINTING_TILE = 'painting_item';

/**
 * 物品名 → 定义。
 *
 * 静态表 `ITEMS` 查不到时再解析动态物品（附魔书编码键、`painting:<id>`）：
 * 画是玩家在绘画台上现画的，附魔书的组合无穷，都不能往静态表里塞记录；
 * 动态定义让它们和普通物品一样能入包 / 堆叠 / 消耗 / 显示，
 * 而静态表（方块库、JEI、配方）保持只有真正的内置物品。
 */
export function itemDef(name: string): ItemDefinition | undefined {
  const base = ITEMS[name];
  if (base) return base;
  const book = parseEnchantedBook(name);
  if (book) return { name, label: `附魔书 · ${book.label}`, tile: 'enchanted_book' };
  const id = paintingIdOf(name);
  return id === null ? undefined : { name, label: `画 #${id}`, tile: PAINTING_TILE };
}

export const itemKey = (name: string) => `i:${name}`;
export const blockKeyOf = (id: BlockId) => `b:${id}`;
export const stackKey = (s: Stack) => (s.kind === 'block' ? blockKeyOf(s.id as BlockId) : itemKey(s.id as string));

export function parseKey(key: string): Stack {
  return key.startsWith('i:') ? { kind: 'item', id: key.slice(2) } : { kind: 'block', id: Number(key.slice(2)) };
}

export interface SurvivalSave {
  health: number;
  hunger: number;
  /** 饱和度（0~20，旧档缺省按 MAX_HUNGER 恢复） */
  saturation: number;
  /** 温暖值（0~100，旧档缺省 0；由 WarmthSystem 驱动） */
  warmth: number;
  breath: number;
  inventory: [string, number][];
  spawn: Vec3Like;
  /** 总经验点（基础体验还原工程 第二轮；旧档缺省按 0 恢复） */
  xp?: number;
}

export interface SurvivalContext {
  moving: boolean;
  sprinting: boolean;
  mining: boolean;
  underwater: boolean;
  /** 深邃之海：玩家处于气泡柱内——水下也能快速回氧（缺省视为不在柱内） */
  inBubbleColumn?: boolean;
  /** 1.7.0 大陆：脚部海拔；缺省 0，旧测试与插件调用保持原有消耗 */
  altitude?: number;
  /** P7-2 状态效果查询（潮涌核心 / 信标等授予）；缺省视为无任何 buff */
  hasBuff?: (id: BuffId) => boolean;
}

export class SurvivalState {
  mode: GameMode = 'survival';
  health = MAX_HEALTH;
  hunger = MAX_HUNGER;
  saturation = MAX_HUNGER;
  breath = MAX_BREATH;
  /** 温暖值 0~100：靠近热源上升、远离下降；只由 WarmthSystem 写入 */
  warmth = 0;
  dead = false;
  deathCause = '';
  /** 总经验点（等级 / 经验条由它推导；旧档缺省 0） */
  xp = 0;
  spawn: Vec3Like = { x: 0.5, y: 40, z: 0.5 };
  /**
   * 实验性玩法「死亡保留物品」（对应 /gamerule keepInventory）。
   * 默认 false 对齐原版；开启后死亡保留背包，关闭时背包内容物掉落到死亡点。
   */
  keepInventory = false;

  /** 重生点写入唯一入口（世界出生点与床共用），避免外部直接改字段绕过存档标脏 */
  setSpawn(pos: Vec3Like) {
    this.spawn = { ...pos };
  }

  /** key -> 数量，key 形如 b:12 / i:apple */
  readonly inventory = new Map<string, number>();

  private exhaustion = 0;
  private regenAcc = 0;
  /** P8-A 信标「生命恢复」累加器（秒）：独立于饱食回血，不消耗饥饿 */
  private beaconRegenAcc = 0;
  private starveAcc = 0;
  private drownAcc = 0;
  private iframes = 0;
  /**
   * P8-B：外部状态效果查询（信标等来源授予，由组装根注入玩家 buffs）；未注入时视为无效果。
   * 目前只用于「抗性 I」：受到伤害 -20%。
   */
  buffs: { has(id: BuffId): boolean; clear?(): void } | null = null;

  constructor(
    private events: EventService,
    private registry: BlockRegistry,
    /** 可选扩展注册表：注册后伤害结算前经 combat:damage-incoming 管道改写 */
    private extensions?: {
      has(p: string): boolean;
      reduce<P extends object>(p: string, payload: P): { payload: P };
    },
  ) {}

  get isSurvival() {
    return this.mode === 'survival';
  }

  /** 当前等级（由总经验推导） */
  get level(): number {
    return levelProgressOf(this.xp).level;
  }

  /** 当前等级内进度 0~1（HUD 经验条） */
  get levelProgress(): number {
    return levelProgressOf(this.xp).progress;
  }

  /** 升到下一级所需经验（满级为 0） */
  get xpToNext(): number {
    return xpToNextLevel(this.level);
  }

  /**
   * 增加经验（仅生存模式）。返回本次是否升级，供反馈层播放音效 / 提示。
   * 经验只入账到总经验，等级与进度条实时派生，不存在两份状态。
   */
  addXp(amount: number): boolean {
    if (!this.isSurvival || this.dead || !Number.isFinite(amount) || amount <= 0) return false;
    const before = this.level;
    const cap = totalXpForLevel(MAX_LEVEL);
    this.xp = Math.min(cap, Math.floor(this.xp + amount));
    const after = this.level;
    this.events.emit('experience:change', {
      xp: this.xp,
      level: after,
      progress: this.levelProgress,
      gained: Math.floor(amount),
      leveledUp: after > before,
    });
    return after > before;
  }

  /**
   * 消费经验等级（附魔台 / 铁砧）。仅生存模式、未死亡、且当前等级足够时生效。
   * 与 addXp 同口径：只改总经验真源，等级与进度实时派生；gained 记负值，
   * 反馈层据此区分「入账」与「消费」（粒子 / 升级提示不触发）。
   */
  spendLevels(levels: number): boolean {
    if (!this.isSurvival || this.dead || !Number.isFinite(levels)) return false;
    const n = Math.floor(levels);
    if (n <= 0) return false;
    const current = this.level;
    if (current < n) return false;
    const before = this.xp;
    this.xp = totalXpForLevel(current - n);
    this.events.emit('experience:change', {
      xp: this.xp,
      level: this.level,
      progress: this.levelProgress,
      gained: this.xp - before,
      leveledUp: false,
    });
    return true;
  }

  // ---------- 背包 ----------

  addBlock(id: BlockId, count = 1) {
    if (!this.isSurvival) return;
    const def = this.registry.get(id);
    if (def.id === 0 || count <= 0) return;
    this.addKey(blockKeyOf(id), count);
  }

  addItem(name: string, count = 1): boolean {
    if (!this.isSurvival) return false;
    if (!itemDef(name) || count <= 0) return false;
    this.addKey(itemKey(name), count);
    return true;
  }

  /** 按掉落表名加入背包：'self' 需调用方换成方块名；返回是否真的加入 */
  addDrop(name: string, count = 1): boolean {
    if (name.startsWith('item:')) return this.addItem(name.slice(5), count);
    if (itemDef(name)) return this.addItem(name, count); // CraftAPI.survival.give('apple') 也能用
    const def = this.registry.byNameGet(name);
    if (!def) return false;
    this.addBlock(def.id, count);
    return true;
  }

  private addKey(key: string, count: number) {
    const n = clamp((this.inventory.get(key) ?? 0) + count, 0, 999);
    this.inventory.set(key, n);
    this.events.emit('inventory:change', { key, count: n });
  }

  countKey(key: string) {
    return this.inventory.get(key) ?? 0;
  }

  countStack(s: Stack) {
    return this.countKey(stackKey(s));
  }

  has(s: Stack, n = 1) {
    return !this.isSurvival || this.countStack(s) >= n;
  }

  /** 生存模式消耗 1 个；创造模式永远成功 */
  consume(s: Stack, n = 1) {
    if (!this.isSurvival) return true;
    const key = stackKey(s);
    const have = this.countKey(key);
    if (have < n) return false;
    this.addKey(key, -n);
    if (this.countKey(key) <= 0) this.inventory.delete(key);
    return true;
  }

  ownedBlockIds(): BlockId[] {
    const ids: BlockId[] = [];
    for (const [key, n] of this.inventory) {
      if (!key.startsWith('b:') || n <= 0) continue;
      const id = Number(key.slice(2));
      if (this.registry.get(id).id === id) ids.push(id);
    }
    return ids;
  }

  /**
   * 一键整理：把背包按「方块（id 升序）→ 物品（键名字典序）→ 未知键」重排，
   * 纯确定性排序（无随机源），用于合成界面「整理」按钮。已按该顺序排列时为无操作。
   */
  sortInventory(): void {
    if (!this.isSurvival) return;
    const entries = [...this.inventory.entries()];
    if (entries.length < 2) return;
    const rankOf = (key: string): { kind: number; num: number; name: string } => {
      if (key.startsWith('b:')) {
        const n = Number(key.slice(2));
        return { kind: 0, num: Number.isInteger(n) ? n : Number.MAX_SAFE_INTEGER, name: '' };
      }
      if (key.startsWith('i:')) return { kind: 1, num: 0, name: key.slice(2) };
      return { kind: 2, num: 0, name: key };
    };
    entries.sort((a, b) => {
      const ra = rankOf(a[0]);
      const rb = rankOf(b[0]);
      if (ra.kind !== rb.kind) return ra.kind - rb.kind;
      if (ra.num !== rb.num) return ra.num - rb.num;
      return ra.name < rb.name ? -1 : ra.name > rb.name ? 1 : 0;
    });
    let changed = false;
    let i = 0;
    for (const [key] of this.inventory) {
      if (entries[i][0] !== key) {
        changed = true;
        break;
      }
      i++;
    }
    if (!changed) return;
    // Map 的遍历序即插入序，UI 直接按序渲染；整表重插并逐条广播，监听方只需刷新
    this.inventory.clear();
    for (const [key, count] of entries) {
      this.inventory.set(key, count);
      this.events.emit('inventory:change', { key, count });
    }
  }

  // ---------- 生命 ----------

  damage(amount: number, cause = '未知', useIframes = true, kind: DamageKind = 'other') {
    if (!this.isSurvival || this.dead || amount <= 0) return false;
    // 先检查已有无敌帧；写入推迟到减伤管道之后，完全吸收的攻击不应赠送无敌窗口
    if (useIframes && this.iframes > 0) return false;
    // 管道扩展点（如护甲减伤）在落账前改写伤害；无处理器时零行为变化
    if (this.extensions?.has(EXTENSION_POINTS.COMBAT_DAMAGE_INCOMING)) {
      const { payload } = this.extensions.reduce(EXTENSION_POINTS.COMBAT_DAMAGE_INCOMING, {
        amount,
        source: cause,
        kind,
      });
      amount = Math.max(0, payload.amount);
    }
    // P8-B 信标「抗性 I」：在护甲 / 附魔管道结算后再减免 20%
    // （饥饿 / 摔落等也一并减，属简化口径；原版对虚空与饥饿有例外）
    if (this.buffs?.has('resistance')) amount *= 0.8;
    if (amount <= 0) return false;
    if (useIframes) this.iframes = 0.32;
    this.health = Math.max(0, this.health - amount);
    this.events.emit('survival:damage', { amount, health: this.health, cause, kind });
    if (this.health <= 0) this.die(cause);
    return true;
  }

  heal(amount: number) {
    this.health = clamp(this.health + amount, 0, MAX_HEALTH);
  }

  private die(cause: string) {
    if (this.dead) return;
    this.dead = true;
    this.deathCause = cause;
    // 原版默认：死亡掉落（把背包内容物变成掉落物，由组装根生成实体）；开启 keepInventory 则保留。
    let lost = 0;
    const lostStacks: { key: string; count: number }[] = [];
    if (!this.keepInventory && this.isSurvival) {
      for (const [key, count] of this.inventory) {
        this.events.emit('inventory:change', { key, count: 0 });
        lostStacks.push({ key, count });
        lost++;
      }
      this.inventory.clear();
    }
    this.events.emit('survival:death', {
      cause,
      itemsLost: lost,
      keepInventory: this.keepInventory,
      lost: lostStacks,
    });
  }

  respawn(pos: Vec3Like) {
    this.health = MAX_HEALTH;
    this.hunger = MAX_HUNGER;
    this.saturation = MAX_HUNGER;
    this.breath = MAX_BREATH;
    this.warmth = 0;
    this.dead = false;
    this.deathCause = '';
    this.exhaustion = 0;
    this.regenAcc = 0;
    this.beaconRegenAcc = 0;
    this.starveAcc = 0;
    this.drownAcc = 0;
    this.iframes = 1.5;
    this.events.emit('survival:respawn', { position: pos });
  }

  /** 额外消耗（跳跃、攻击等一次性动作） */
  exhaust(amount: number) {
    if (!this.isSurvival) return;
    this.exhaustion += amount;
  }

  eat(name: string) {
    const item = ITEMS[name];
    // 内置物品优先，其次查食物注册表：mod 注册的食物不需要进 ITEMS 也能吃
    const reg = foodValueOf(name);
    const food = item?.food ?? reg?.food;
    if (!this.isSurvival || !food) return false;
    if (this.hunger >= MAX_HUNGER) return false;
    this.hunger = clamp(this.hunger + food, 0, MAX_HUNGER);
    // 饱和度不超过当前饥饿值（Minecraft 语义）
    const sat = item?.saturation ?? reg?.saturation ?? 0;
    this.saturation = clamp(Math.min(this.hunger, this.saturation + sat), 0, MAX_HUNGER);
    this.events.emit('survival:eat', { item: name, hunger: this.hunger, saturation: this.saturation });
    return true;
  }

  /**
   * 饮用奶桶（v1.6.14）：不受饥饿值上限限制，回复生命 MILK_HEAL 并温和暖身（不超过 MILK_WARMTH_CAP），
   * 发出 survival:eat 事件；铁桶返还由调用方（convertHeldBucket）处理。
   */
  drinkMilk(): boolean {
    if (!this.isSurvival || this.dead) return false;
    this.heal(MILK_HEAL);
    if (this.warmth < MILK_WARMTH_CAP) {
      this.warmth = clamp(Math.min(MILK_WARMTH_CAP, this.warmth + MILK_WARMTH_GAIN), 0, 100);
    }
    // 饮用奶制品清除自身全部状态效果（潮涌核心 / 信标等来源的 buff 一并解除）
    this.buffs?.clear?.();
    this.events.emit('survival:eat', { item: 'milk_bucket', hunger: this.hunger, saturation: this.saturation });
    return true;
  }

  tick(dt: number, ctx: SurvivalContext) {
    this.iframes = Math.max(0, this.iframes - dt);
    if (!this.isSurvival) {
      this.health = MAX_HEALTH;
      this.hunger = MAX_HUNGER;
      this.saturation = MAX_HUNGER;
      this.breath = MAX_BREATH;
      this.warmth = 0;
      return;
    }
    if (this.dead) return;

    // 氧气
    if (ctx.inBubbleColumn) {
      // 气泡柱供氧（深邃之海）：眼在柱内即快速回充，溺伤计时一并清零
      this.breath = Math.min(MAX_BREATH, this.breath + dt * 6);
      this.drownAcc = 0;
    } else if (ctx.underwater) {
      // P7-2 水下呼吸（潮涌核心）：持续回氧并清空溺水累积
      if (ctx.hasBuff?.('waterBreathing')) {
        this.breath = Math.min(MAX_BREATH, this.breath + dt * 8);
        this.drownAcc = 0;
      } else {
        this.breath = Math.max(0, this.breath - dt);
        if (this.breath <= 0) {
          this.drownAcc += dt;
          if (this.drownAcc >= 1) {
            this.drownAcc = 0;
            this.damage(2, '溺水', false, 'drown');
          }
        }
      }
    } else {
      this.breath = Math.min(MAX_BREATH, this.breath + dt * 4);
      this.drownAcc = 0;
    }

    // 饥饿消耗（疾跑 > 挖掘 > 行走）
    let drain = 0;
    if (ctx.mining) drain += 0.09;
    if (ctx.moving) drain += ctx.sprinting ? 0.2 : 0.06;
    // 温暖达标时消耗降低（PR5 轻量温暖增益）；大陆高原再叠加体力消耗。
    const warmthScale = this.warmth >= WARMTH.regenThreshold ? WARMTH.exhaustionScale : 1;
    const altitudeScale = altitudeExhaustionScale(ctx.altitude ?? 0);
    this.exhaustion += drain * warmthScale * altitudeScale * dt;
    while (this.exhaustion >= 4) {
      this.exhaustion -= 4;
      // 饱和度优先充当缓冲：先扣 saturation，耗尽后才扣 hunger。
      // 钳到 0：FOOD_VALUES 含 1.2 / 2.4 等小数，直接减 1 会扣成负数写进存档。
      if (this.saturation > 0) this.saturation = Math.max(0, this.saturation - 1);
      else this.hunger = Math.max(0, this.hunger - 1);
    }

    // 饱食回血 / 饥饿掉血
    // H10：每次回血额外产生消耗（等效 0.75 饥饿点）——满饥饿不再免费永动回血
    // PR5：温暖达标时回血饥饿门槛从常温值降到 regenHunger（其余逻辑不变）
    const regenHunger = this.warmth >= WARMTH.regenThreshold ? WARMTH.regenHunger : WARMTH.coldHunger;
    if (this.hunger >= regenHunger && this.saturation > 0 && this.health < MAX_HEALTH) {
      this.regenAcc += dt;
      if (this.regenAcc >= 4) {
        this.regenAcc = 0;
        this.exhaustion += 3;
        this.heal(1);
      }
    } else {
      this.regenAcc = 0;
    }
    // P8-A 信标（四级金字塔）：生命恢复，1 点 / 2.5s（原版 Regeneration I 口径），
    // 与饱食回血分开累计，也不产生饥饿消耗——信标是外部能源。
    if (ctx.hasBuff?.('regeneration')) {
      this.beaconRegenAcc += dt;
      if (this.beaconRegenAcc >= 2.5) {
        this.beaconRegenAcc = 0;
        this.heal(1);
      }
    } else {
      this.beaconRegenAcc = 0;
    }

    if (this.hunger <= 0) {
      this.starveAcc += dt;
      if (this.starveAcc >= 4) {
        this.starveAcc = 0;
        this.damage(1, '饥饿', false, 'starve');
      }
    } else {
      this.starveAcc = 0;
    }
  }

  // ---------- 存档 ----------

  /** 温暖值写入唯一入口（clamp 0~100），由 WarmthSystem 每 0.2s 调用 */
  setWarmth(v: number) {
    this.warmth = clamp(v, 0, 100);
  }

  serialize(): SurvivalSave {
    return {
      health: this.health,
      hunger: this.hunger,
      saturation: this.saturation,
      warmth: this.warmth,
      breath: this.breath,
      inventory: [...this.inventory.entries()],
      spawn: { ...this.spawn },
      xp: this.xp,
    };
  }

  restore(data: Partial<SurvivalSave> | undefined | null) {
    if (!data) return;
    if (typeof data.health === 'number') this.health = clamp(data.health, 0, MAX_HEALTH);
    if (typeof data.hunger === 'number') this.hunger = clamp(data.hunger, 0, MAX_HUNGER);
    // 旧档无 saturation 字段时按满值恢复
    this.saturation = typeof data.saturation === 'number' ? clamp(data.saturation, 0, MAX_HUNGER) : MAX_HUNGER;
    // 旧档无 warmth 字段时按 0 恢复；越界 clamp 到 0~100
    this.warmth = typeof data.warmth === 'number' ? clamp(data.warmth, 0, 100) : 0;
    if (typeof data.breath === 'number') this.breath = clamp(data.breath, 0, MAX_BREATH);
    if (Array.isArray(data.inventory)) {
      this.inventory.clear();
      for (const [k, v] of data.inventory) {
        if (typeof k === 'string' && typeof v === 'number' && v > 0) this.inventory.set(k, v);
      }
    }
    if (data.spawn) this.spawn = { ...data.spawn };
    // 旧档无 xp 字段按 0 恢复；越界 / 非整数按合法区间收敛
    this.xp =
      typeof data.xp === 'number' && Number.isFinite(data.xp)
        ? clamp(Math.floor(data.xp), 0, totalXpForLevel(MAX_LEVEL))
        : 0;
    this.dead = this.health <= 0;
  }

  resetInventory() {
    this.inventory.clear();
  }
}
