import { type ContentRegistry, createRegistry } from '../core/registry';
import type { EquipMaterial } from './equipment';

/**
 * 合成系统核心（纯逻辑层，不依赖 DOM / three.js）。
 *
 * 与 survival.ts 同构：只管规则，不管怎么显示。
 * UI 层（src/ui/crafting.ts）负责 3×3 网格、结果槽与背包区的呈现。
 *
 * 术语：
 * - 材料：可放进合成格的东西。方块用方块名（'oak_planks'），
 *   物品用 'item:' 前缀（'item:stick'）。
 * - 材料组：配方里用 '#组名' 引用，组内任一材料都可满足该格。
 * - 配方：有序（pattern）或无序（shapeless）两种。
 *
 * 匹配规则刻意做得严格：网格里多放一个不相干的材料就不该匹配，
 * 否则玩家会拿到「看起来对但其实错了」的产物。
 */

/** 可交互方块名：空手右键它会打开合成界面 */
export const INTERACTIVE_BLOCK = 'crafting_table';
/** 可交互方块名：右键打开画板（不要求空手，见 player.tryPaintingTable） */
export const PAINTING_TABLE_BLOCK = 'painting_table';

/** 材料组：配方里用 '#组名' 引用，组内任一材料都可满足该格 */
export const CRAFTING_GROUPS: Record<string, string[]> = {
  // 木板：合成工作台 / 木棍时任一木板均可（金合欢 / 樱花按末位追加；枯木随荒芜的大陆末位追加）
  planks: ['oak_planks', 'birch_planks', 'spruce_planks', 'acacia_planks', 'cherry_planks', 'dead_planks'],
  // 六种原木：营火等配方任选一种原木
  log: ['oak_log', 'birch_log', 'spruce_log', 'acacia_log', 'cherry_log', 'dead_log'],
  // 八色羊毛：床配方任选一种（原版床按羊毛颜色染色，本轮简化为单一床）
  wool: [
    'white_wool',
    'red_wool',
    'blue_wool',
    'yellow_wool',
    'orange_wool',
    'green_wool',
    'purple_wool',
    'black_wool',
  ],
};

/** 材料标识：方块名，或带 'item:' 前缀的物品名 */
export type MaterialId = string;

/** 配方产物 */
export interface RecipeResult {
  /** 方块名或 'item:xxx' */
  material: MaterialId;
  /** 产出数量 */
  count: number;
}

export interface Recipe {
  /** 稳定 id，用于事件负载与测试断言 */
  id: string;
  /** 中文显示名 */
  label: string;
  /** 有序配方：pattern 每行等长，' ' 表示空位 */
  pattern?: string[];
  /** pattern 字符 → 材料名或材料组（'#planks'） */
  key?: Record<string, string>;
  /** 无序配方：材料列表，顺序无关 */
  shapeless?: string[];
  result: RecipeResult;
  /**
   * 匹配优先级（默认 0）。数值大的先参与匹配，用于让 mod 覆盖内置配方：
   * 同一张网格能匹配多条配方时，只有排在前面那条会被采用。
   */
  priority?: number;
}

/** 装备材质 → 合成材料标识（与 EQUIPMENT 的 material 字段一一对应） */
const EQUIP_MATERIAL: Record<EquipMaterial, string> = {
  wood: '#planks',
  stone: 'cobblestone',
  iron: 'item:iron_ingot',
  gold: 'item:gold_ingot',
  diamond: 'item:diamond',
  leather: 'item:leather',
  copper: 'item:copper_ingot',
  bronze: 'item:bronze_ingot',
  star_iron: 'item:star_ingot',
};

interface EquipTier {
  material: EquipMaterial;
  prefix: string;
  label: string;
}

const TOOL_TIERS: EquipTier[] = [
  { material: 'wood', prefix: 'wooden', label: '木' },
  { material: 'stone', prefix: 'stone', label: '石' },
  { material: 'iron', prefix: 'iron', label: '铁' },
  { material: 'gold', prefix: 'golden', label: '金' },
  { material: 'diamond', prefix: 'diamond', label: '钻石' },
  // 铜仅作为新材料种类接入，复用既有 4 工具模板；数值取石与铁之间
  { material: 'copper', prefix: 'copper', label: '铜' },
  // 青铜时代：铜锡合金档位，数值落在铁与钻石之间
  { material: 'bronze', prefix: 'bronze', label: '青铜' },
  // 星铁：陨星金属档位（1.6.12 行星式内容更新），当前最高档
  { material: 'star_iron', prefix: 'star', label: '星铁' },
];

const ARMOR_TIERS: EquipTier[] = [
  { material: 'leather', prefix: 'leather', label: '皮' },
  { material: 'iron', prefix: 'iron', label: '铁' },
  { material: 'gold', prefix: 'golden', label: '金' },
  { material: 'diamond', prefix: 'diamond', label: '钻石' },
  // 青铜甲：护甲点 17，介于铁（15）与钻石（20）之间
  { material: 'bronze', prefix: 'bronze', label: '青铜' },
];

/** 由材质档位生成 41 条装备配方（id / 产物与 EQUIPMENT 保持一致） */
function equipmentRecipes(): Recipe[] {
  const out: Recipe[] = [];
  for (const tier of TOOL_TIERS) {
    const m = EQUIP_MATERIAL[tier.material];
    const add = (kind: string, label: string, pattern: string[]) =>
      out.push({
        id: `${tier.prefix}_${kind}`,
        label: `${tier.label}${label}`,
        pattern,
        key: { M: m, S: 'item:stick' },
        result: { material: `item:${tier.prefix}_${kind}`, count: 1 },
      });
    add('sword', '剑', ['M', 'M', 'S']);
    add('pickaxe', '镐', ['MMM', ' S ', ' S ']);
    add('axe', '斧', ['MM ', 'MS ', ' S ']);
    add('shovel', '锹', ['M', 'S', 'S']);
  }
  for (const tier of ARMOR_TIERS) {
    const m = EQUIP_MATERIAL[tier.material];
    const add = (kind: string, label: string, pattern: string[]) =>
      out.push({
        id: `${tier.prefix}_${kind}`,
        label: `${tier.label}${label}`,
        pattern,
        key: { M: m },
        result: { material: `item:${tier.prefix}_${kind}`, count: 1 },
      });
    add('helmet', '头盔', ['MMM', 'M M']);
    add('chestplate', '胸甲', ['M M', 'MMM', 'MMM']);
    add('leggings', '护腿', ['MMM', 'M M', 'M M']);
    add('boots', '靴子', ['M M', 'M M']);
  }
  return out;
}

/**
 * 内置配方表。
 *
 * 最小闭环：原木→木板→工作台，外加砂岩 / 石砖 / 木棍三条实用线。
 * 每条配方都刻意做成 2×2 以内的小配方，这样玩家的 2×2 个人合成格
 * 在拿到工作台之前就能先攒出工作台本身（详见 README 的玩法说明）。
 * E04 起追加 41 条装备配方（需要 3×3 工作台，2×2 个人格放不下）。
 */
export const CRAFTING_RECIPES: Recipe[] = [
  {
    id: 'oak_planks',
    label: '橡木木板',
    shapeless: ['oak_log'],
    result: { material: 'oak_planks', count: 4 },
  },
  {
    id: 'birch_planks',
    label: '白桦木板',
    shapeless: ['birch_log'],
    result: { material: 'birch_planks', count: 4 },
  },
  {
    id: 'spruce_planks',
    label: '云杉木板',
    shapeless: ['spruce_log'],
    result: { material: 'spruce_planks', count: 4 },
  },
  // 金合欢 / 樱花树种闭环：原木 → 木板，木板进入 #planks 组
  {
    id: 'acacia_planks',
    label: '金合欢木板',
    shapeless: ['acacia_log'],
    result: { material: 'acacia_planks', count: 4 },
  },
  {
    id: 'cherry_planks',
    label: '樱花木板',
    shapeless: ['cherry_log'],
    result: { material: 'cherry_planks', count: 4 },
  },
  // 荒芜的大陆：枯木闭环——原木 → 木板，木板进入 #planks 组
  {
    id: 'dead_planks',
    label: '枯木板',
    shapeless: ['dead_log'],
    result: { material: 'dead_planks', count: 4 },
  },
  {
    id: 'crafting_table',
    label: '工作台',
    pattern: ['PP', 'PP'],
    key: { P: '#planks' },
    result: { material: 'crafting_table', count: 1 },
  },
  {
    id: 'sandstone',
    label: '砂岩',
    pattern: ['SS', 'SS'],
    key: { S: 'sand' },
    result: { material: 'sandstone', count: 1 },
  },
  // 砂岩家族：切制 / 錾制走 2×2 合成，平滑砂岩走熔炉（见 SMELT_RECIPES）
  {
    id: 'cut_sandstone',
    label: '切制砂岩',
    pattern: ['SS', 'SS'],
    key: { S: 'sandstone' },
    result: { material: 'cut_sandstone', count: 4 },
  },
  {
    id: 'chiseled_sandstone',
    label: '錾制砂岩',
    shapeless: ['cut_sandstone', 'cut_sandstone'],
    result: { material: 'chiseled_sandstone', count: 1 },
  },
  {
    id: 'red_sandstone',
    label: '红砂岩',
    pattern: ['RR', 'RR'],
    key: { R: 'red_sand' },
    result: { material: 'red_sandstone', count: 1 },
  },
  {
    id: 'stone_bricks',
    label: '石砖',
    pattern: ['CC', 'CC'],
    key: { C: 'cobblestone' },
    result: { material: 'stone_bricks', count: 1 },
  },
  // 铜材料链：铜锭 ⇄ 铜块（3×3 工作台配方，可逆）
  {
    id: 'copper_block',
    label: '铜块',
    pattern: ['III', 'III', 'III'],
    key: { I: 'item:copper_ingot' },
    result: { material: 'copper_block', count: 1 },
  },
  {
    id: 'copper_ingot',
    label: '铜锭（铜块拆解）',
    shapeless: ['copper_block'],
    result: { material: 'item:copper_ingot', count: 9 },
  },
  // ---- 铜矿工艺与青铜时代（1.6.8） ----
  // 青铜合金：2 铜 + 1 锡 → 2 青铜锭（2×2 个人格可做，合金比矿石熔炼更省锡）
  {
    id: 'bronze_alloy',
    label: '青铜锭（合金）',
    shapeless: ['item:copper_ingot', 'item:copper_ingot', 'item:tin_ingot'],
    result: { material: 'item:bronze_ingot', count: 2 },
  },
  {
    id: 'bronze_block',
    label: '青铜块',
    pattern: ['III', 'III', 'III'],
    key: { I: 'item:bronze_ingot' },
    result: { material: 'bronze_block', count: 1 },
  },
  {
    id: 'bronze_ingot',
    label: '青铜锭（青铜块拆解）',
    shapeless: ['bronze_block'],
    result: { material: 'item:bronze_ingot', count: 9 },
  },
  // 切制铜 / 切制青铜：4 锭 → 4 板材（2×2 个人格可做）
  {
    id: 'cut_copper',
    label: '切制铜块',
    pattern: ['II', 'II'],
    key: { I: 'item:copper_ingot' },
    result: { material: 'cut_copper', count: 4 },
  },
  {
    id: 'cut_bronze',
    label: '切制青铜块',
    pattern: ['II', 'II'],
    key: { I: 'item:bronze_ingot' },
    result: { material: 'cut_bronze', count: 4 },
  },
  {
    id: 'chiseled_copper',
    label: '錾制铜块',
    shapeless: ['cut_copper', 'cut_copper'],
    result: { material: 'chiseled_copper', count: 1 },
  },
  {
    id: 'chiseled_bronze',
    label: '錾制青铜块',
    shapeless: ['cut_bronze', 'cut_bronze'],
    result: { material: 'chiseled_bronze', count: 1 },
  },
  // 铜格栅：4 切制铜 → 4 格栅；铜灯：4 铜锭 + 1 萤石（3×3 工作台）
  {
    id: 'copper_grate',
    label: '铜格栅',
    shapeless: ['cut_copper', 'cut_copper', 'cut_copper', 'cut_copper'],
    result: { material: 'copper_grate', count: 4 },
  },
  {
    id: 'copper_bulb',
    label: '铜灯',
    pattern: [' C ', 'CGC', ' C '],
    key: { C: 'item:copper_ingot', G: 'glowstone' },
    result: { material: 'copper_bulb', count: 1 },
  },
  // 涂蜡：蜂巢给铜材封上一层蜡，停止氧化（四个氧化阶段各一条）
  {
    id: 'waxed_copper_block',
    label: '涂蜡铜块',
    shapeless: ['copper_block', 'item:honeycomb'],
    result: { material: 'waxed_copper_block', count: 1 },
  },
  {
    id: 'waxed_exposed_copper',
    label: '涂蜡斑驳铜块',
    shapeless: ['exposed_copper', 'item:honeycomb'],
    result: { material: 'waxed_exposed_copper', count: 1 },
  },
  {
    id: 'waxed_weathered_copper',
    label: '涂蜡锈蚀铜块',
    shapeless: ['weathered_copper', 'item:honeycomb'],
    result: { material: 'waxed_weathered_copper', count: 1 },
  },
  {
    id: 'waxed_oxidized_copper',
    label: '涂蜡氧化铜块',
    shapeless: ['oxidized_copper', 'item:honeycomb'],
    result: { material: 'waxed_oxidized_copper', count: 1 },
  },
  {
    // 青铜锄：档位模板没有锄，仅为青铜单独补一条（与青铜工具同一材料）
    id: 'bronze_hoe',
    label: '青铜锄',
    pattern: ['MM', 'S ', 'S '],
    key: { M: 'item:bronze_ingot', S: 'item:stick' },
    result: { material: 'item:bronze_hoe', count: 1 },
  },
  {
    id: 'stick',
    label: '木棍',
    pattern: ['P', 'P'],
    key: { P: '#planks' },
    result: { material: 'item:stick', count: 4 },
  },
  // 内容更新：弓箭闭环——蜘蛛线 + 木棍做弓；燧石 + 木棍 + 羽毛做 4 支箭（2×2 个人格可做）
  {
    id: 'bow',
    label: '弓',
    pattern: [' S ', 'STS', ' T '],
    key: { S: 'item:string', T: 'item:stick' },
    result: { material: 'item:bow', count: 1 },
  },
  {
    id: 'arrow',
    label: '箭',
    shapeless: ['item:flint', 'item:stick', 'item:feather'],
    result: { material: 'item:arrow', count: 4 },
  },
  // 基础体验还原工程 第二轮：箱子（8 木板围一圈）与钓鱼竿（木棍 + 线）
  {
    id: 'chest',
    label: '箱子',
    pattern: ['PPP', 'P P', 'PPP'],
    key: { P: '#planks' },
    result: { material: 'chest', count: 1 },
  },
  {
    id: 'fishing_rod',
    label: '钓鱼竿',
    pattern: ['  S', ' ST', 'T S'],
    key: { S: 'item:string', T: 'item:stick' },
    result: { material: 'item:fishing_rod', count: 1 },
  },
  {
    // 雪球：1 个雪块出 4 个，2×2 个人格即可合成（PR-2 投掷物）
    id: 'snowball',
    label: '雪球',
    shapeless: ['snow'],
    result: { material: 'item:snowball', count: 4 },
  },
  {
    // 堆肥桶：2×2 个人合成格即可制作，保证生存模式能进入堆肥→施肥闭环
    id: 'composter',
    label: '堆肥桶',
    pattern: ['PP', 'PD'],
    key: { P: '#planks', D: 'dirt' },
    result: { material: 'composter', count: 1 },
  },
  // v1.7.0 内容植物闭环：棉花压成建材块；荧光孢子 + 木棍做荧光火把（2×2 个人格可放）
  {
    id: 'cotton_block',
    label: '棉花块',
    pattern: ['CC', 'CC'],
    key: { C: 'item:cotton' },
    result: { material: 'cotton_block', count: 1 },
  },
  {
    id: 'glow_torch',
    label: '荧光火把',
    pattern: ['G', 'S'],
    key: { G: 'item:glow_spore', S: 'item:stick' },
    result: { material: 'glow_torch', count: 2 },
  },
  // 荒芜的大陆：盐粒压成盐块；凋零玫瑰 + 木棍做鬼火火把（2×2 个人格可放）
  {
    id: 'salt_block',
    label: '盐块',
    pattern: ['SS', 'SS'],
    key: { S: 'item:salt' },
    result: { material: 'salt_block', count: 1 },
  },
  {
    id: 'wisp_torch',
    label: '鬼火火把',
    pattern: ['W', 'S'],
    key: { W: 'wither_rose', S: 'item:stick' },
    result: { material: 'wisp_torch', count: 2 },
  },
  // 1.7.0 大陆：毛皮鞣成皮革，牛角磨成骨粉，金雕爪可代替燧石制作箭矢。
  {
    id: 'fur_to_leather',
    label: '毛皮鞣制',
    shapeless: ['item:fur', 'item:fur'],
    result: { material: 'item:leather', count: 1 },
  },
  {
    id: 'horn_to_bone_meal',
    label: '牛角磨粉',
    shapeless: ['item:horn'],
    result: { material: 'item:bone_meal', count: 2 },
  },
  {
    id: 'arrow_talon',
    label: '金雕爪箭',
    shapeless: ['item:eagle_talon', 'item:stick', 'item:feather'],
    result: { material: 'item:arrow', count: 4 },
  },
  ...equipmentRecipes(),
  {
    // 铜锄：既有档位模板没有锄，仅为铜单独补一条（与铜工具同一材料）
    id: 'copper_hoe',
    label: '铜锄',
    pattern: ['MM', 'S ', 'S '],
    key: { M: 'item:copper_ingot', S: 'item:stick' },
    result: { material: 'item:copper_hoe', count: 1 },
  },
  {
    // C01：煤炭 + 木棍 → 4 火把（1×2 竖排，2×2 个人合成格也放得下）
    id: 'torch_fuel',
    label: '火把',
    pattern: ['C', 'S'],
    key: { C: 'item:coal', S: 'item:stick' },
    result: { material: 'torch', count: 4 },
  },
  // v1.7.0：重点株特化闭环——野蒜/玫瑰果的菜式合成（无序，2×2 个人格可做）
  {
    id: 'garlic_rice',
    label: '蒜香米饭',
    shapeless: ['item:garlic', 'item:rice'],
    result: { material: 'item:garlic_rice', count: 1 },
  },
  {
    id: 'rose_tea',
    label: '玫瑰果茶',
    shapeless: ['item:rose_hips', 'item:nectar'],
    result: { material: 'item:rose_tea', count: 2 },
  },
  // 愿春风永续：4 蜂巢 → 1 蜂蜜（无序，2×2 个人格可做）
  {
    id: 'honey',
    label: '蜂蜜',
    shapeless: ['item:honeycomb', 'item:honeycomb', 'item:honeycomb', 'item:honeycomb'],
    result: { material: 'item:honey', count: 1 },
  },
  {
    // PR4 熔炉：8 个圆石围一圈（3×3 工作台）
    id: 'furnace',
    label: '熔炉',
    pattern: ['CCC', 'C C', 'CCC'],
    key: { C: 'cobblestone' },
    result: { material: 'furnace', count: 1 },
  },
  {
    // PR4 营火：3 圆石 + 3 任意原木 + 1 煤（无序，共 7 格材料，需要 3×3 工作台）
    id: 'campfire',
    label: '营火',
    shapeless: ['cobblestone', 'cobblestone', 'cobblestone', '#log', '#log', '#log', 'item:coal'],
    result: { material: 'campfire', count: 1 },
  },
  // 沙漠与绿洲：椰枣蜜饯（椰枣 + 蜂蜜的无序小配方，2×2 个人格可做）
  {
    id: 'date_preserve',
    label: '椰枣蜜饯',
    shapeless: ['item:date_palm', 'item:date_palm', 'item:honey'],
    result: { material: 'item:date_preserve', count: 1 },
  },
  // 沙玻璃：4 沙丘沙熔铸一块半透明建材（与熔炉 1:1 烧炼并行的手工口）
  {
    id: 'sand_glass',
    label: '沙玻璃',
    shapeless: ['dune_sand', 'dune_sand', 'dune_sand', 'dune_sand'],
    result: { material: 'sand_glass', count: 4 },
  },
  // 风蚀岩磨制成砖：荒漠建材闭环（2×2 → 4 石砖）
  {
    id: 'wind_carved_bricks',
    label: '石砖',
    shapeless: ['wind_carved_rock', 'wind_carved_rock', 'wind_carved_rock', 'wind_carved_rock'],
    result: { material: 'stone_bricks', count: 4 },
  },
  // ---- 农夫乐事（1.6.9）：沃土 + 厨房三件套 ----
  {
    // 沃土：泥土 + 肥料（2×2 个人格可做），让菜地生长概率翻倍
    id: 'rich_soil',
    label: '沃土',
    shapeless: ['dirt', 'item:fertilizer'],
    result: { material: 'rich_soil', count: 1 },
  },
  {
    // 砧板：上半木板、下半木棍（2×2 个人格可做）
    id: 'cutting_board',
    label: '砧板',
    pattern: ['PP', 'SS'],
    key: { P: '#planks', S: 'item:stick' },
    result: { material: 'cutting_board', count: 1 },
  },
  {
    // 灶台：上排圆石 + 中间嵌煤（与熔炉的「围一圈」形状不同，避免 3×3 网格撞车）
    id: 'stove',
    label: '灶台',
    pattern: ['CCC', 'CFC'],
    key: { C: 'cobblestone', F: 'item:coal' },
    result: { material: 'stove', count: 1 },
  },
  {
    // 汤锅：铁锭围出锅口（3×3 工作台）
    id: 'cooking_pot',
    label: '汤锅',
    pattern: ['I I', 'III'],
    key: { I: 'item:iron_ingot' },
    result: { material: 'cooking_pot', count: 1 },
  },
  // 原版体验还原工程：床 = 3 羊毛 + 3 木板（3 列宽，需要工作台；单色简化）
  {
    id: 'bed',
    label: '床',
    pattern: ['WWW', 'PPP'],
    key: { W: '#wool', P: '#planks' },
    result: { material: 'bed', count: 1 },
  },
  // ---- 绘画台与画（1.6.9-alpha.2）----
  // 绘画台：3 木板 + 2 木棍（3×3 工作台）
  {
    id: 'painting_table',
    label: '绘画台',
    pattern: ['PPP', 'S S'],
    key: { P: '#planks', S: 'item:stick' },
    result: { material: 'painting_table', count: 1 },
  },
  // 画布：3 白色羊毛 + 2 木棍 → 2 张（3×3 工作台）
  {
    id: 'canvas',
    label: '画布',
    pattern: ['WWW', 'S S'],
    key: { W: 'white_wool', S: 'item:stick' },
    result: { material: 'item:canvas', count: 2 },
  },
  // P6 展示框：原版配方口径（8 木棍围边 + 1 皮革背板）→ 1 个
  {
    id: 'item_frame',
    label: '展示框',
    pattern: ['SSS', 'SLS', 'SSS'],
    key: { S: 'item:stick', L: 'item:leather' },
    result: { material: 'item:item_frame', count: 1 },
  },
  // P6 盔甲架：6 木棍 + 1 石头（台座）→ 1 个（近似原版「6 棍 + 石台阶」，本工程无石台阶）
  {
    id: 'armor_stand',
    label: '盔甲架',
    shapeless: ['item:stick', 'item:stick', 'item:stick', 'item:stick', 'item:stick', 'item:stick', 'stone'],
    result: { material: 'item:armor_stand', count: 1 },
  },
  // P7-2 潮涌核心：原版 8 鹦鹉螺壳 + 海洋之心；本工程近似为 4 海玻璃 + 1 贝壳堆 + 1 钻石
  {
    id: 'conduit',
    label: '潮涌核心',
    shapeless: ['sea_glass', 'sea_glass', 'sea_glass', 'sea_glass', 'seashell', 'item:diamond'],
    result: { material: 'item:conduit', count: 1 },
  },
  // P8-A 信标：原版 5 玻璃 + 3 黑曜石 + 1 下界之星；本工程以「海螺」作海洋之心替代。
  // 产物用裸方块名（解析为 b:389 方块栈）：信标是普通放置方块，不能用 item: 前缀，
  // 否则产出的物品栈没有放置处理器（详见 survival.ts ITEMS 处的说明）。
  {
    id: 'beacon',
    label: '信标',
    shapeless: ['glass', 'glass', 'glass', 'glass', 'glass', 'obsidian', 'obsidian', 'obsidian', 'conch'],
    result: { material: 'beacon', count: 1 },
  },
  // —— 村民职业与工作站（1.6.9-alpha.3）：6 个工作站方块均可自制 ——
  {
    id: 'farmer_station',
    label: '农具台',
    shapeless: ['#planks', '#planks', 'item:stick', 'item:stick', 'item:iron_ingot'],
    result: { material: 'farmer_station', count: 1 },
  },
  {
    id: 'smith_station',
    label: '锻造台',
    pattern: ['III', ' C ', 'CCC'],
    key: { I: 'item:iron_ingot', C: 'cobblestone' },
    result: { material: 'smith_station', count: 1 },
  },
  {
    id: 'fisher_station',
    label: '晒鱼架',
    shapeless: ['item:stick', 'item:stick', 'item:stick', 'item:string', 'item:string'],
    result: { material: 'fisher_station', count: 1 },
  },
  {
    id: 'butcher_station',
    label: '熏肉炉',
    shapeless: ['furnace', 'item:coal', '#log'],
    result: { material: 'butcher_station', count: 1 },
  },
  {
    id: 'librarian_station',
    label: '讲台',
    shapeless: ['#planks', '#planks', '#planks', 'item:leather', 'item:feather'],
    result: { material: 'librarian_station', count: 1 },
  },
  {
    id: 'cartographer_station',
    label: '制图台',
    shapeless: ['#planks', '#planks', 'item:leather', 'item:ink_sac', 'item:feather'],
    result: { material: 'cartographer_station', count: 1 },
  },
  // —— 「生存模式更新」（v1.6.14）纸书闭环：纸 ← 甘蔗，书 ← 纸 + 皮革 ——
  {
    id: 'paper',
    label: '纸',
    shapeless: ['sugar_cane', 'sugar_cane', 'sugar_cane'],
    result: { material: 'item:paper', count: 3 },
  },
  {
    id: 'book',
    label: '书',
    shapeless: ['item:paper', 'item:paper', 'item:paper', 'item:leather'],
    result: { material: 'item:book', count: 1 },
  },
  // —— 附魔台与铁砧（1.6.11-alpha.1 P5-3）——
  // 附魔台：纸书闭环补上后恢复原版概念「书 + 钻石 + 黑曜石」，青金石改为附魔消耗品。
  {
    id: 'enchanting_table',
    label: '附魔台',
    shapeless: ['obsidian', 'obsidian', 'obsidian', 'obsidian', 'item:diamond', 'item:diamond', 'item:book'],
    result: { material: 'enchanting_table', count: 1 },
  },
  // 铁砧：原版是 3 铁块 + 4 铁锭；项目无铁块，简化为 7 铁锭（保留“铁为主”的取向）。
  {
    id: 'anvil',
    label: '铁砧',
    pattern: ['III', 'III', ' I '],
    key: { I: 'item:iron_ingot' },
    result: { material: 'anvil', count: 1 },
  },
  // 盾牌（P5-5）：对齐原版「6 木板 + 1 铁锭」，木板走 #planks 材料组。
  {
    id: 'shield',
    label: '盾牌',
    pattern: ['PPP', 'PIP', ' P '],
    key: { P: '#planks', I: 'item:iron_ingot' },
    result: { material: 'item:shield', count: 1 },
  },
  // ---- 1.6.12 行星式内容更新：星辉建材 / 星铁块 / 观星台（星铁工具配方由 TOOL_TIERS 生成）----
  {
    id: 'meteorite_bricks',
    label: '陨星砖',
    pattern: ['MM', 'MM'],
    key: { M: 'meteorite_rock' },
    result: { material: 'meteorite_bricks', count: 4 },
  },
  {
    id: 'meteorite_pillar',
    label: '陨星柱',
    pattern: ['M', 'M'],
    key: { M: 'meteorite_rock' },
    result: { material: 'meteorite_pillar', count: 2 },
  },
  {
    id: 'chiseled_meteorite',
    label: '錾制陨星岩',
    shapeless: ['meteorite_bricks', 'meteorite_bricks'],
    result: { material: 'chiseled_meteorite', count: 2 },
  },
  {
    id: 'star_iron_block',
    label: '星铁块',
    pattern: ['III', 'III', 'III'],
    key: { I: 'item:star_ingot' },
    result: { material: 'star_iron_block', count: 1 },
  },
  {
    id: 'star_ingot',
    label: '星铁锭（星铁块拆解）',
    shapeless: ['star_iron_block'],
    result: { material: 'item:star_ingot', count: 9 },
  },
  {
    id: 'star_lamp',
    label: '星灯',
    pattern: [' D ', 'DGD', ' D '],
    key: { D: 'item:star_dust', G: 'star_glass' },
    result: { material: 'star_lamp', count: 1 },
  },
  {
    id: 'aurora_lantern',
    label: '极光灯',
    shapeless: ['item:aurora_shard', 'glass', 'torch'],
    result: { material: 'aurora_lantern', count: 1 },
  },
  {
    id: 'aurora_tile',
    label: '极光晶砖',
    pattern: ['AA', 'AA'],
    key: { A: 'item:aurora_shard' },
    result: { material: 'aurora_tile', count: 4 },
  },
  {
    id: 'starstone_bricks',
    label: '星辉石砖',
    shapeless: ['stone', 'stone', 'stone', 'stone', 'item:star_dust'],
    result: { material: 'starstone_bricks', count: 4 },
  },
  {
    id: 'chiseled_starstone',
    label: '錾制星辉石',
    shapeless: ['starstone_bricks', 'starstone_bricks'],
    result: { material: 'chiseled_starstone', count: 2 },
  },
  {
    id: 'polished_moonlit',
    label: '磨制月华石',
    pattern: ['MM', 'MM'],
    key: { M: 'moonlit_stone' },
    result: { material: 'polished_moonlit', count: 4 },
  },
  {
    id: 'moonlit_bricks',
    label: '月华砖',
    pattern: ['MM', 'MM'],
    key: { M: 'polished_moonlit' },
    result: { material: 'moonlit_bricks', count: 4 },
  },
  {
    id: 'star_pearl_block',
    label: '星珠块',
    shapeless: ['item:star_pearl', 'item:star_pearl', 'item:star_pearl', 'item:star_pearl'],
    result: { material: 'star_pearl_block', count: 1 },
  },
  {
    id: 'star_pearl',
    label: '星珠（星珠块拆解）',
    shapeless: ['star_pearl_block'],
    result: { material: 'item:star_pearl', count: 4 },
  },
  {
    id: 'slag_pile',
    label: '熔渣堆',
    shapeless: ['meteor_slag', 'meteor_slag'],
    result: { material: 'slag_pile', count: 1 },
  },
  {
    id: 'astronomy_table',
    label: '观星台',
    pattern: ['MMM', 'MGD', 'MMM'],
    key: { M: 'meteorite_bricks', G: 'star_glass', D: 'item:star_dust' },
    result: { material: 'astronomy_table', count: 1 },
  },
  // ---- 1.6.13 溶洞更新：石灰岩 / 钙华 / 滴石 / 暗河石建材、溶洞灯与珍珠块 ----
  {
    id: 'polished_limestone',
    label: '磨制石灰岩',
    pattern: ['LL', 'LL'],
    key: { L: 'limestone' },
    result: { material: 'polished_limestone', count: 4 },
  },
  {
    id: 'limestone_bricks',
    label: '石灰岩砖',
    pattern: ['PP', 'PP'],
    key: { P: 'polished_limestone' },
    result: { material: 'limestone_bricks', count: 4 },
  },
  {
    id: 'chiseled_limestone',
    label: '錾制石灰岩',
    shapeless: ['limestone_bricks', 'limestone_bricks'],
    result: { material: 'chiseled_limestone', count: 2 },
  },
  {
    id: 'limestone_pillar',
    label: '石灰岩柱',
    pattern: ['P', 'P'],
    key: { P: 'polished_limestone' },
    result: { material: 'limestone_pillar', count: 2 },
  },
  {
    id: 'polished_travertine',
    label: '磨制钙华',
    pattern: ['TT', 'TT'],
    key: { T: 'travertine' },
    result: { material: 'polished_travertine', count: 4 },
  },
  {
    id: 'travertine_bricks',
    label: '钙华砖',
    pattern: ['TT', 'TT'],
    key: { T: 'polished_travertine' },
    result: { material: 'travertine_bricks', count: 4 },
  },
  {
    id: 'calcite',
    label: '方解石',
    shapeless: ['item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard'],
    result: { material: 'calcite', count: 1 },
  },
  {
    id: 'calcite_bricks',
    label: '方解石砖',
    pattern: ['CC', 'CC'],
    key: { C: 'calcite' },
    result: { material: 'calcite_bricks', count: 4 },
  },
  {
    id: 'dripstone_bricks',
    label: '滴石砖',
    pattern: ['DD', 'DD'],
    key: { D: 'dripstone_block' },
    result: { material: 'dripstone_bricks', count: 4 },
  },
  {
    id: 'chiseled_dripstone',
    label: '錾制滴石',
    shapeless: ['dripstone_bricks', 'dripstone_bricks'],
    result: { material: 'chiseled_dripstone', count: 2 },
  },
  {
    id: 'dripstone_pillar',
    label: '滴石柱',
    pattern: ['D', 'D'],
    key: { D: 'dripstone_block' },
    result: { material: 'dripstone_pillar', count: 2 },
  },
  {
    id: 'polished_river_stone',
    label: '磨制暗河石',
    pattern: ['RR', 'RR'],
    key: { R: 'river_stone' },
    result: { material: 'polished_river_stone', count: 4 },
  },
  {
    id: 'river_stone_bricks',
    label: '暗河石砖',
    pattern: ['RR', 'RR'],
    key: { R: 'polished_river_stone' },
    result: { material: 'river_stone_bricks', count: 4 },
  },
  {
    id: 'cave_lantern',
    label: '溶洞灯',
    pattern: [' B ', 'CGC', ' B '],
    key: { B: 'item:bat_wing', C: 'item:calcite_shard', G: 'cave_moss_block' },
    result: { material: 'cave_lantern', count: 1 },
  },
  {
    id: 'glow_lamp',
    label: '荧光灯',
    shapeless: ['item:calcite_shard', 'item:cave_pearl', 'item:beetle_shell'],
    result: { material: 'glow_lamp', count: 1 },
  },
  {
    id: 'cave_moss_block',
    label: '溶洞苔块',
    shapeless: ['cave_moss', 'cave_moss', 'cave_moss', 'cave_moss'],
    result: { material: 'cave_moss_block', count: 1 },
  },
  {
    id: 'mushroom_cap_block',
    label: '菇盖块',
    shapeless: ['cave_mushroom', 'cave_mushroom', 'cave_mushroom', 'cave_mushroom'],
    result: { material: 'mushroom_cap_block', count: 1 },
  },
  {
    id: 'cave_crystal_block',
    label: '溶洞晶块',
    shapeless: [
      'item:calcite_shard',
      'item:calcite_shard',
      'item:calcite_shard',
      'item:calcite_shard',
      'item:cave_pearl',
    ],
    result: { material: 'cave_crystal_block', count: 1 },
  },
  {
    id: 'cave_pearl_block',
    label: '溶洞珍珠块',
    shapeless: ['item:cave_pearl', 'item:cave_pearl', 'item:cave_pearl', 'item:cave_pearl'],
    result: { material: 'cave_pearl_block', count: 1 },
  },
  {
    id: 'cave_pearl',
    label: '溶洞珍珠（珍珠块拆解）',
    shapeless: ['cave_pearl_block'],
    result: { material: 'item:cave_pearl', count: 4 },
  },
  // 铁桶（生存模式更新 v1.6.14）：原版 V 形 3 铁锭（3×3 工作台；与汤锅 'I I'/'III' 不撞车）
  {
    id: 'bucket',
    label: '铁桶',
    pattern: ['I I', ' I '],
    key: { I: 'item:iron_ingot' },
    result: { material: 'item:bucket', count: 1 },
  },
  // ---- 1.6.14 岩浆湖洞与熔岩喷涌：熔岩 / 岩浆材料链 ----
  {
    id: 'lava_bricks',
    label: '熔岩砖（熔岩石 2×2）',
    pattern: ['LL', 'LL'],
    key: { L: 'lava_stone' },
    result: { material: 'lava_bricks', count: 4 },
  },
  {
    id: 'magma_block',
    label: '岩浆块（岩浆碎块 + 圆石）',
    shapeless: ['item:magma_clump', 'cobblestone'],
    result: { material: 'magma_block', count: 1 },
  },
  {
    id: 'magma_bricks',
    label: '岩浆砖（岩浆碎块 4×4 砌成）',
    shapeless: ['item:magma_clump', 'item:magma_clump', 'item:magma_clump', 'item:magma_clump'],
    result: { material: 'magma_bricks', count: 4 },
  },
  {
    id: 'magma_crystal',
    label: '岩浆晶簇（岩浆碎片 + 岩浆碎块 + 岩浆珠）',
    shapeless: ['item:lava_shard', 'item:magma_clump', 'item:lava_pearl'],
    result: { material: 'magma_crystal', count: 1 },
  },
  {
    id: 'lava_fountain',
    label: '熔岩喷涌口（熔岩砖 + 岩浆珠）',
    shapeless: ['lava_bricks', 'lava_bricks', 'lava_bricks', 'lava_bricks', 'item:lava_pearl'],
    result: { material: 'lava_fountain', count: 1 },
  },
]; /** 合成格里的一个材料：方块名或 'item:xxx' */
export type GridMaterial = MaterialId;

/**
 * 配方注册表：内置配方在模块加载时登记，mod 经 CraftAPI.registerRecipe 追加。
 *
 * 视图按 `priority` 降序维护（同优先级按注册顺序），`matchRecipe` 直接遍历它——
 * 覆盖内置配方必须体现在匹配顺序上，否则「返回首个匹配」的语义下覆盖永远不生效。
 */
export const recipeRegistry: ContentRegistry<Recipe> = createRegistry<Recipe>({
  kind: '配方',
  seed: CRAFTING_RECIPES,
  priorityOf: (r) => r.priority ?? 0,
});

/** 一次匹配的结果 */
export interface RecipeMatch {
  recipe: Recipe;
  /** 参与本次合成的格子下标（有序配方按实际摆放位置给出） */
  cells: number[];
  /** 产物材料与数量 */
  result: RecipeResult;
}

/**
 * 判断某个实际材料是否落在配方槽的可接受集合里。
 * 槽为材料组（'#planks'）时，组内任一材料都接受。
 */
function slotAccepts(slot: string, material: string): boolean {
  if (slot.startsWith('#')) {
    const group = CRAFTING_GROUPS[slot.slice(1)];
    return !!group && group.includes(material);
  }
  return slot === material;
}

/**
 * 无序配方匹配：材料种类齐全即可（每种材料各占一格）。
 * 返回参与匹配的格子下标，无匹配返回 null。
 */
function matchShapeless(recipe: Recipe, grid: (GridMaterial | null)[]): number[] | null {
  const slots = recipe.shapeless ?? [];
  const filled: number[] = [];
  for (let i = 0; i < grid.length; i++) if (grid[i] !== null) filled.push(i);
  if (filled.length !== slots.length) return null;

  // 每个材料槽都要认领一个未被占用的格子
  const used = new Set<number>();
  const assign: number[] = [];

  const tryAssign = (slotIndex: number): boolean => {
    if (slotIndex === slots.length) return true;
    const slot = slots[slotIndex];
    for (const cell of filled) {
      if (used.has(cell)) continue;
      const material = grid[cell]!;
      if (!slotAccepts(slot, material)) continue;
      used.add(cell);
      assign.push(cell);
      if (tryAssign(slotIndex + 1)) return true;
      used.delete(cell);
      assign.pop();
    }
    return false;
  };

  return tryAssign(0) ? assign : null;
}

/**
 * 有序配方匹配：在网格中搜索 pattern 的所有摆放位置。
 *
 * pattern 按自身包围盒逐格比对，网格里 pattern 覆盖范围之外的格子必须为空，
 * 因此 2×2 的配方可以放在 3×3 的任意角落。
 */
function matchShaped(recipe: Recipe, grid: (GridMaterial | null)[], size: number): number[] | null {
  const pattern = recipe.pattern!;
  const key = recipe.key ?? {};
  const rows = pattern.length;
  const cols = Math.max(...pattern.map((r) => r.length));

  for (let oy = 0; oy + rows <= size; oy++) {
    for (let ox = 0; ox + cols <= size; ox++) {
      const cells: number[] = [];
      let ok = true;

      for (let r = 0; r < rows && ok; r++) {
        const row = pattern[r];
        for (let c = 0; c < cols && ok; c++) {
          const ch = row[c] ?? ' ';
          const idx = (oy + r) * size + (ox + c);
          const material = grid[idx] ?? null;
          if (ch === ' ') {
            if (material !== null) ok = false;
            continue;
          }
          const slot = key[ch];
          if (!slot || material === null || !slotAccepts(slot, material)) {
            ok = false;
            break;
          }
          cells.push(idx);
        }
      }
      if (!ok) continue;

      // pattern 覆盖范围之外的格子必须全空
      let outsideClean = true;
      for (let i = 0; i < grid.length; i++) {
        const r = Math.floor(i / size);
        const c = i % size;
        const inside = r >= oy && r < oy + rows && c >= ox && c < ox + cols;
        if (inside) continue;
        if (grid[i] !== null) {
          outsideClean = false;
          break;
        }
      }
      if (!outsideClean) continue;

      return cells;
    }
  }
  return null;
}

/**
 * 在网格中寻找匹配的配方。
 *
 * 默认按配方注册表的优先级视图遍历（priority 降序、同优先级按注册顺序），
 * 返回首个匹配。
 *
 * @param grid 长度必须是 size*size，元素为材料标识或 null
 * @param size 网格边长（2 = 个人合成格，3 = 工作台）
 */
export function matchRecipe(
  grid: (GridMaterial | null)[],
  size: number,
  recipes: readonly Recipe[] = recipeRegistry.all(),
): RecipeMatch | null {
  for (const recipe of recipes) {
    const cells = recipe.shapeless
      ? matchShapeless(recipe, grid)
      : recipe.pattern
        ? matchShaped(recipe, grid, size)
        : null;
    if (!cells) continue;
    return { recipe, cells, result: recipe.result };
  }
  return null;
}

/**
 * 某条配方在给定网格尺寸下是否放得下（UI 可据此提示"该配方需要工作台"）。
 */
export function recipeFits(recipe: Recipe, size: number): boolean {
  if (recipe.shapeless) return recipe.shapeless.length <= size * size;
  const rows = recipe.pattern!.length;
  const cols = Math.max(...recipe.pattern!.map((r) => r.length));
  return rows <= size && cols <= size;
}

/**
 * 材料标识 → 背包栈（方块按 id、物品按名字）。
 * 未知材料返回 null（调用方据此跳过）。
 */
export function materialToStack(
  material: MaterialId,
  registry: { byNameGet(name: string): { id: number } | undefined },
): { kind: 'block'; id: number } | { kind: 'item'; id: string } | null {
  if (material.startsWith('item:')) {
    const name = material.slice(5);
    return name ? { kind: 'item', id: name } : null;
  }
  const def = registry.byNameGet(material);
  return def ? { kind: 'block', id: def.id } : null;
}

/**
 * 背包键（'b:12' / 'i:apple'）→ 材料标识。
 * 无效方块 id 返回 null。
 */
export function inventoryKeyToMaterial(
  key: string,
  registry: { get(id: number): { id: number; name: string } },
): MaterialId | null {
  if (key.startsWith('i:')) {
    const name = key.slice(2);
    return name ? `item:${name}` : null;
  }
  if (!key.startsWith('b:')) return null;
  const id = Number(key.slice(2));
  const def = registry.get(id);
  if (def.id !== id || id === 0) return null;
  return def.name;
}
