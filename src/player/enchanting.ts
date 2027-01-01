/**
 * 附魔与铁砧（P5-3，纯逻辑层，不依赖 three.js / DOM）。
 *
 * 数值锚点（Minecraft Wiki「Enchanting」「Anvil」机制页）：
 *  - 附魔上限：锋利 V / 效率 V / 保护 IV / 耐久 III；
 *  - 三个选项槽各消耗 1 / 2 / 3 个青金石与等量经验等级；
 *  - 铁砧重复使用惩罚随次数递增，单次成本超过 39 级显示「过于昂贵」。
 * 项目内简化点（有意为之，全部可测）：
 *  - 不扫描书架，三档等级门槛固定为 [1, 15, 30]；
 *  - 附魔等级由确定性哈希决定，不做「按进度表枚举可行组合」的原版权重；
 *  - 修理材料只接受同名装备（原版按材质材料），合并奖励固定 12%、单件恢复 25%；
 *  - 不做改名。
 *
 * 确定性红线：一切抽取走 `villageHash`（world seed + 台坐标 + 玩家 key + 尝试次数），
 * 绝不使用运行时随机源；同一世界、同一座台、同一玩家、同一尝试序号永远同一结果。
 */
import { hashText, villageHash } from '../core/village';
import { type EquipKind, type EquipmentDef, equipmentDef } from './equipment';

// ---------------------------------------------------------------- 附魔定义

// 横扫之刃（P5-5 末位追加）：id / 键名沿用原版口径 `sweeping_edge`，
// 读取入口为 EnchantState.enchantMap('i:' + 剑 id)['sweeping_edge']
// 力量（P5-8 末位追加）：远程伤害附魔，读取入口为 enchantMap('i:bow')['power']
export type EnchantmentId = 'sharpness' | 'efficiency' | 'protection' | 'unbreaking' | 'sweeping_edge' | 'power';

export interface EnchantmentDef {
  id: EnchantmentId;
  label: string;
  /** 最高等级（wiki 锚点） */
  maxLevel: number;
  /** 可附魔的装备类别（命名规则：锋利=剑，效率=采集工具，保护=盔甲，耐久=全部装备，力量=弓） */
  targets: readonly EquipKind[];
}

/** 展示顺序即选择池顺序：选择时按下标稳定取模，保证同一输入结果稳定 */
export const ENCHANTMENTS: readonly EnchantmentDef[] = [
  { id: 'sharpness', label: '锋利', maxLevel: 5, targets: ['sword'] },
  { id: 'efficiency', label: '效率', maxLevel: 5, targets: ['pickaxe', 'axe', 'shovel'] },
  { id: 'protection', label: '保护', maxLevel: 4, targets: ['helmet', 'chestplate', 'leggings', 'boots'] },
  {
    id: 'unbreaking',
    label: '耐久',
    maxLevel: 3,
    // 盾牌（P5-5）也是可损坏装备，纳入耐久适用范围
    targets: ['sword', 'pickaxe', 'axe', 'shovel', 'shield', 'helmet', 'chestplate', 'leggings', 'boots'],
  },
  // 横扫之刃（P5-5 末位追加，不改动既有四项的展示与抽取顺序）
  { id: 'sweeping_edge', label: '横扫之刃', maxLevel: 3, targets: ['sword'] },
  // 力量（P5-8 末位追加）：wiki「Power」仅弓（弩需指令 / 创造铁砧）；弓已注册为装备
  { id: 'power', label: '力量', maxLevel: 5, targets: ['bow'] },
];

export function enchantmentDef(id: EnchantmentId): EnchantmentDef | undefined {
  return ENCHANTMENTS.find((d) => d.id === id);
}

// ---------------------------------------------------------------- 附魔书（v1.6.14）

/**
 * 附魔书编码键前缀（`enchanted_book:<ench>:<lvl>`）。
 * 「生存模式更新」纸书闭环：附魔台凝结与铁砧合并共用同一编码，物品定义由 survival.itemDef 动态解析。
 */
export const ENCHANTED_BOOK_PREFIX = 'enchanted_book:';

/** 生成指定附魔 / 等级的附魔书物品名 */
export function enchantedBookName(id: EnchantmentId, level: number): string {
  return `${ENCHANTED_BOOK_PREFIX}${id}:${Math.max(1, Math.floor(level))}`;
}

/** 解析附魔书编码键；非法格式返回 null（普通「附魔书」基名本身不解析） */
export function parseEnchantedBook(name: string): { id: EnchantmentId; level: number; label: string } | null {
  if (!name.startsWith(ENCHANTED_BOOK_PREFIX)) return null;
  const rest = name.slice(ENCHANTED_BOOK_PREFIX.length);
  const sep = rest.lastIndexOf(':');
  if (sep <= 0) return null;
  const id = rest.slice(0, sep) as EnchantmentId;
  const def = enchantmentDef(id);
  const level = Number(rest.slice(sep + 1));
  if (!def || !Number.isFinite(level) || level < 1) return null;
  return { id, level: Math.floor(level), label: `${def.label} ${romanLevel(level)}` };
}

/** 该物品键是否为附魔书编码键 */
export function isEnchantedBookItem(name: string): boolean {
  return parseEnchantedBook(name) !== null;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V'];

export function romanLevel(level: number): string {
  const i = Math.max(1, Math.min(ROMAN.length, Math.floor(level))) - 1;
  return ROMAN[i];
}

export type EnchantMap = Partial<Record<EnchantmentId, number>>;

/** 某件装备可附魔的附魔 id 列表（稳定顺序） */
export function eligibleEnchantments(itemId: string): EnchantmentDef[] {
  const def = equipmentDef(itemId);
  if (!def) return [];
  return ENCHANTMENTS.filter((e) => e.targets.includes(def.kind));
}

// ---------------------------------------------------------------- 效果读取接口

/**
 * 效果读取统一入口（P5-6）：结算路径与其他插件（如 P5-5 横扫之刃）只认
 * 「附魔 id → 等级」这一口径，不直接翻内部记录。
 *
 * 约定：
 *  - 字段名即 `EnchantMap` 的键（`sharpness` / `efficiency` / `protection` / `unbreaking`，
 *    后续新增附魔只需扩展 `EnchantmentId` 联合类型）；
 *  - 状态读接口是 `EnchantState.enchantMap(key)`，key 为背包键 `i:<itemId>`
 *    （经 `enchantMapKeyOf` 生成）；
 *  - 本函数只做「存在且为正整数等级」的归一化，不校验 targets（适用性由调用方按
 *    装备类别 / 方块匹配判断），非法 / 缺失一律返回 0（无附魔 = 原值）。
 */
export type EffectId = EnchantmentId | (string & {});

export function effectLevel(map: EnchantMap | null | undefined, id: EffectId): number {
  if (!map) return 0;
  const value = (map as Record<string, unknown>)[id];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/** 从任意持有 `enchantMap(key)` 的来源（EnchantState / 只读视图）读取某件装备的效果等级 */
export function effectTierOf(source: { enchantMap(key: string): EnchantMap }, itemKey: string, id: EffectId): number {
  return effectLevel(source.enchantMap(itemKey), id);
}

// ---------------------------------------------------------------- 数值公式（wiki 锚点）

/** 锋利额外近战伤害：Java 版 `0.5 × (level + 1)`，I~V = 1 / 1.5 / 2 / 2.5 / 3（wiki「Sharpness」） */
export function sharpnessBonus(level: number): number {
  const l = Math.floor(level);
  return l <= 0 ? 0 : 0.5 * (l + 1);
}

/**
 * 效率附加挖掘效率：wiki「Efficiency」——对口工具增加 `1 + level²` mining_efficiency，
 * I~V = 2 / 5 / 10 / 17 / 26。最终速度 = 工具基础倍率 + 该附加值。
 */
export function efficiencyAddedSpeed(level: number): number {
  const l = Math.floor(level);
  return l <= 0 ? 0 : 1 + l * l;
}

/** 保护减伤比例：EPF 每级 4%、总 EPF 上限 20（80%）（wiki「Protection」；EPF 为各甲片等级之和） */
export function protectionReduction(epf: number): number {
  if (!Number.isFinite(epf) || epf <= 0) return 0;
  return Math.min(0.8, Math.floor(epf) * 0.04);
}

/** 耐久豁免概率：工具 / 武器口径 `level / (level+1)`（wiki「Unbreaking」） */
export function unbreakingSkipChance(level: number): number {
  const l = Math.floor(level);
  return l <= 0 ? 0 : l / (l + 1);
}

/**
 * 力量箭矢伤害倍率：wiki「Power」——每级增加基础伤害的 `25% × (level + 1)`
 * （I~V = +50% / +75% / +100% / +125% / +150%）。wiki 另注「向上取整到半心」，
 * 项目内伤害为浮点、不做半心取整（与 P5-6 其余公式一致），即 `1 + 0.25 × (L+1)`。
 */
export function powerMultiplier(level: number): number {
  const l = Math.floor(level);
  // 与 effectLevel 同口径：缺失 / NaN / 负数一律按无附魔（1 倍）
  return !Number.isFinite(l) || l <= 0 ? 1 : 1 + 0.25 * (l + 1);
}

// ---------------------------------------------------------------- 选项生成

/** 三档选项槽的经验等级门槛（无书架扫描，固定值） */
export const ENCHANT_SLOT_LEVELS = [1, 15, 30] as const;
/** 三档选项槽的青金石消耗（与显示的等级数字一致，wiki 口径） */
export const ENCHANT_SLOT_LAPIS = [1, 2, 3] as const;

/** 每个槽位给出的附魔等级上限占该附魔满级的比例（低槽弱、高槽强） */
const SLOT_LEVEL_CEILING = [0.4, 0.7, 1] as const;

const OPTION_SALT = 0x5eed;

/** 选项选择 / 等级roll取各自独立盐，避免同一哈希既决定种类又决定等级 */
const PICK_SALT = 0x51ab;
const ROLL_SALT = 0x2b3c;

export interface EnchantOptionInput {
  /** 世界种子 */
  seed: number;
  /** 附魔台所在格坐标（台被挖掉重建后选项自然变化） */
  x: number;
  y: number;
  z: number;
  /** 待附魔物品名（背包键为 i:<id>） */
  itemId: string;
  /** 尝试序号：附魔 / 取出物品 / 点「换一批」都会递增，永不回退 */
  attempt: number;
  /** 玩家标识：联机取 NetRegistry.selfId，本地 'local'（避免同座台不同玩家看到相同结果） */
  playerKey: string;
  slot: number;
}

export interface EnchantOption {
  slot: number;
  itemId: string;
  enchant: EnchantmentId;
  level: number;
  /** 需要的经验等级门槛 */
  costLevel: number;
  /** 需要的青金石数量 */
  lapis: number;
  /** 当前玩家能否支付（供 UI 置灰） */
  affordable: boolean;
}

/**
 * 生成某个槽位的附魔选项（确定性）。同一组输入永远同一结果。
 * 不可附魔的物品返回 null。
 */
export function enchantOption(input: EnchantOptionInput): EnchantOption | null {
  const defs = eligibleEnchantments(input.itemId);
  if (defs.length === 0) return null;
  const slot = Math.max(0, Math.min(2, Math.floor(input.slot)));
  const base = optionBaseHash(input.seed, input.x, input.y, input.z, input.itemId, input.attempt, input.playerKey);
  const pick = defs[Math.floor(villageHash(base, PICK_SALT, slot) * defs.length)];
  const ceiling = Math.max(1, Math.ceil(pick.maxLevel * SLOT_LEVEL_CEILING[slot]));
  const level = Math.max(1, Math.min(pick.maxLevel, 1 + Math.floor(villageHash(base, ROLL_SALT, slot) * ceiling)));
  const costLevel = ENCHANT_SLOT_LEVELS[slot];
  const lapis = ENCHANT_SLOT_LAPIS[slot];
  return {
    slot,
    itemId: input.itemId,
    enchant: pick.id,
    level,
    costLevel,
    lapis,
    affordable: true, // 由 UI 结合玩家状态覆写，纯逻辑不持有玩家状态
  };
}

/** 一座台 + 一件物品 + 一个尝试序号 → 三个槽位的选项（不可附魔时为 null 条目） */
export function enchantOptions(base: Omit<EnchantOptionInput, 'slot'>): (EnchantOption | null)[] {
  return [0, 1, 2].map((slot) => enchantOption({ ...base, slot }));
}

function optionBaseHash(
  seed: number,
  x: number,
  y: number,
  z: number,
  itemId: string,
  attempt: number,
  playerKey: string,
): number {
  return (villageHash(seed, x, y, z, hashText(playerKey), hashText(itemId), attempt, OPTION_SALT) * 4294967296) >>> 0;
}

// ---------------------------------------------------------------- 铁砧

/** 单次铁砧成本上限：超过即「过于昂贵」（wiki 口径 39 级） */
export const ANVIL_MAX_COST = 39;
/** 材料修理每件恢复上限的比例 */
export const REPAIR_RESTORE_RATIO = 0.25;
/** 两件同类装备合并时的额外耐久奖励比例 */
export const MERGE_BONUS_RATIO = 0.12;

/**
 * 重复使用惩罚：第 n 次使用前累计 2^n - 1（封顶后保持 31，再封到 39 的成本判断里）。
 * wiki：每次铁砧操作后，该物品的修理成本按 2^n-1 递增。
 */
export function workPenalty(uses: number): number {
  if (!Number.isFinite(uses) || uses <= 0) return 0;
  const n = Math.min(Math.floor(uses), 5);
  return (1 << n) - 1;
}

export interface AnvilInputItem {
  /** 背包键 i:<id> */
  key: string;
  id: string;
  durability: number;
  enchants?: EnchantMap;
}

export interface AnvilPlanInput {
  target: AnvilInputItem;
  sacrifice: AnvilInputItem | null;
  /** 目标物品在铁砧上的累计使用次数 */
  targetUses: number;
}

export type AnvilPlanKind = 'repair' | 'merge' | 'enchant' | 'none';

export interface AnvilPlan {
  kind: AnvilPlanKind;
  outputId: string;
  durability: number;
  enchants: EnchantMap;
  /** 本次要扣的经验等级 */
  xpCost: number;
  /** 本次消耗的材料件数（0 表示无效组合） */
  materialCount: number;
  /** xpCost 超过 39（过于昂贵，不可执行） */
  tooExpensive: boolean;
}

const sumLevels = (map: EnchantMap | undefined): number => {
  let sum = 0;
  if (!map) return 0;
  for (const v of Object.values(map)) if (typeof v === 'number' && v > 0) sum += v;
  return sum;
};

const mergeMaps = (a: EnchantMap | undefined, b: EnchantMap | undefined): EnchantMap => {
  const out: EnchantMap = {};
  for (const [k, v] of Object.entries({ ...(a ?? {}), ...(b ?? {}) }) as [EnchantmentId, number][]) {
    if (v > 0) out[k] = v;
  }
  return out;
};

/**
 * 计算一次铁砧操作的产出与花费（纯函数，UI 与插件共用）。
 *
 * 组合规则（简化）：
 *  - 修理：材料为**同名装备**（原版为同材质材料），恢复 25% 上限，成本 1 + 惩罚；
 *  - 合并：右侧放同名装备，耐久相加后再加 12% 上限奖励，附魔取两者每项最大值，
 *    成本 = 2 + 结果附魔总等级 + 惩罚；
 *  - 附魔（v1.6.14）：右侧放附魔书编码键（`enchanted_book:<ench>:<lvl>`），把该附魔并入目标
 *    （仅当附魔适用于目标装备类别），耐久不变，成本 = 2 + 生效附魔等级 + 惩罚；
 *  - 其他组合（材料不匹配 / 非装备 / 附魔书不适用）→ kind 'none'。
 */
export function anvilPlan(input: AnvilPlanInput): AnvilPlan {
  const { target, sacrifice } = input;
  const def: EquipmentDef | undefined = equipmentDef(target.id);
  if (!def) {
    return {
      kind: 'none',
      outputId: target.id,
      durability: target.durability,
      enchants: {},
      xpCost: 0,
      materialCount: 0,
      tooExpensive: false,
    };
  }
  const max = def.durability;
  const penalty = workPenalty(input.targetUses);

  if (!sacrifice || sacrifice.key === target.key) {
    // 无材料 / 同一格既当目标又当材料：无效组合
    return {
      kind: 'none',
      outputId: target.id,
      durability: target.durability,
      enchants: { ...(target.enchants ?? {}) },
      xpCost: 0,
      materialCount: 0,
      tooExpensive: false,
    };
  }

  // 附魔书：右侧是附魔书编码键时，把对应附魔并入目标装备（仅当该附魔适用于目标类别）
  const book = parseEnchantedBook(sacrifice.id);
  if (book) {
    const enchDef = enchantmentDef(book.id);
    if (!enchDef || !enchDef.targets.includes(def.kind)) {
      return {
        kind: 'none',
        outputId: target.id,
        durability: target.durability,
        enchants: { ...(target.enchants ?? {}) },
        xpCost: 0,
        materialCount: 0,
        tooExpensive: false,
      };
    }
    const enchants: EnchantMap = { ...(target.enchants ?? {}) };
    const prev = enchants[book.id] ?? 0;
    if (book.level > prev) enchants[book.id] = Math.min(book.level, enchDef.maxLevel);
    const xpCost = 2 + sumLevels({ [book.id]: enchants[book.id] }) + penalty;
    return {
      kind: 'enchant',
      outputId: target.id,
      durability: target.durability,
      enchants,
      xpCost,
      materialCount: 1,
      tooExpensive: xpCost > ANVIL_MAX_COST,
    };
  }

  // 修理：右侧是该装备的修理材料，恢复固定比例耐久，保留目标自身附魔
  if (sacrifice.id !== target.id && sacrifice.id === repairMaterialOf(target.id)) {
    const durability = Math.min(max, target.durability + repairAmount(max));
    const xpCost = 1 + penalty;
    return {
      kind: 'repair',
      outputId: target.id,
      durability,
      enchants: { ...(target.enchants ?? {}) },
      xpCost,
      materialCount: 1,
      tooExpensive: xpCost > ANVIL_MAX_COST,
    };
  }

  // 其余不同 id 的组合一律无效（材料不匹配 / 非装备）
  if (sacrifice.id !== target.id) {
    return {
      kind: 'none',
      outputId: target.id,
      durability: target.durability,
      enchants: { ...(target.enchants ?? {}) },
      xpCost: 0,
      materialCount: 0,
      tooExpensive: false,
    };
  }

  // 合并：同名装备叠加耐久并加 12% 奖励，附魔取两者每项最大值
  const durability = Math.min(max, target.durability + sacrifice.durability + Math.ceil(max * MERGE_BONUS_RATIO));
  const enchants = mergeMaps(target.enchants, sacrifice.enchants);
  const xpCost = 2 + sumLevels(enchants) + penalty;
  return {
    kind: 'merge',
    outputId: target.id,
    durability,
    enchants,
    xpCost,
    materialCount: 1,
    tooExpensive: xpCost > ANVIL_MAX_COST,
  };
}

/** 单件修理材料恢复的耐久上限值 */
export function repairAmount(maxDurability: number): number {
  return Math.ceil(maxDurability * REPAIR_RESTORE_RATIO);
}

/** 装备材质 → 原版口径的修理材料（项目内近似表；未列出返回 null） */
const REPAIR_MATERIALS: Readonly<Record<string, string>> = {
  wood: 'stick',
  stone: 'cobblestone',
  iron: 'iron_ingot',
  gold: 'gold_ingot',
  diamond: 'diamond',
  leather: 'leather',
  copper: 'copper_ingot',
  bronze: 'bronze_ingot',
};

/** 某件装备的修理材料物品名；无定义 / 未登记时 null */
export function repairMaterialOf(itemId: string): string | null {
  const def = equipmentDef(itemId);
  return def ? (REPAIR_MATERIALS[def.material] ?? null) : null;
}

/** 该物品是否是任意装备的修理材料（铁砧背包列表过滤用） */
export function isRepairMaterial(itemId: string): boolean {
  return Object.values(REPAIR_MATERIALS).includes(itemId);
}

// ---------------------------------------------------------------- 耐久豁免

const UNBREAKING_SALT = 0x7b1d;

/**
 * 耐久豁免的玩家标识：当前版本没有全局联机玩家 id，统一 'local'（维度仍完整保留在哈希里，
 * 将来接入链路 selfId 时只需替换这一处）。所有损耗路径共用，保证同一件装备跨路径 roll 序列一致。
 */
export const UNBREAKING_PLAYER_KEY = 'local';

/**
 * 耐久豁免的确定性掷点：同一 (seed, 玩家, 物品, 第 N 次使用) 永远同一结果。
 * 计数 `rolls` 随存档持久化，因此跨会话与联机两端一致可复现。
 */
export function unbreakingRoll(seed: number, playerKey: string, itemKey: string, rolls: number): number {
  return villageHash(seed, hashText(playerKey), hashText(itemKey), rolls, UNBREAKING_SALT);
}

/** 耐久附魔的豁免判定：等级 L 每次受损有 L/(L+1) 概率不扣耐久 */
export function unbreakingSkips(level: number, hash: number): boolean {
  return hash < unbreakingSkipChance(level);
}

/**
 * 耐久豁免统一结算入口（P5-9）：读「耐久」等级、消耗一次持久化掷点计数并判定是否跳过本次扣除。
 *
 * 无附魔直接返回 false 且不消耗计数；供 used-tool（工具 / 武器）与护甲受击等全部损耗点复用，
 * 同一件装备跨路径共用同一 roll 序列（与 P5-6 的 used-tool 口径完全一致）。
 */
export function unbreakingSkip(
  state: { enchantMap(key: string): EnchantMap; bumpRolls(key: string): number },
  seed: number,
  itemKey: string,
): boolean {
  const level = effectLevel(state.enchantMap(itemKey), 'unbreaking');
  if (level <= 0) return false;
  const rolls = state.bumpRolls(itemKey);
  return unbreakingSkips(level, unbreakingRoll(seed, UNBREAKING_PLAYER_KEY, itemKey, rolls));
}

/** 手持装备耐久容器的最小接口（EquipmentState 结构子集，纯逻辑层不耦合具体实现） */
export interface DurabilityLossTarget {
  /** 首次获得 / 损坏后重新获得时初始化耐久 */
  initDurability(key: string, id: string): number;
  /** 扣耐久；返回 true 表示本次扣损后损坏 */
  damageHeld(key: string, amount?: number): boolean;
}

/**
 * 统一「按次扣耐久」结算入口（P5-12a）：供核心层损耗点（盾牌格挡、弓射击等）复用，
 * 与工具 used-tool / 护甲受击同口径——先走 `unbreakingSkip`（L/(L+1)，rolls 连续持久化），
 * 命中则本次不扣；无附魔（ench 为 null 或等级 0）时直接扣除，行为与接入前一致。
 *
 * @param itemId 装备 id（背包键统一为 `i:<id>`）
 * @param amount 本次扣除量（盾牌 / 弓均为 1）
 * @returns true 表示装备在本次扣损后损坏（调用方按既有破损路径清理）
 */
export function settleDurabilityLoss(
  target: DurabilityLossTarget,
  ench: { enchantMap(key: string): EnchantMap; bumpRolls(key: string): number } | null,
  seed: number,
  itemId: string,
  amount: number,
): boolean {
  const key = enchantMapKeyOf(itemId);
  target.initDurability(key, itemId);
  if (ench && unbreakingSkip(ench, seed, key)) return false;
  return target.damageHeld(key, amount);
}

// ---------------------------------------------------------------- 状态存取

export interface EnchantRecord {
  enchants: EnchantMap;
  /** 铁砧累计使用次数（惩罚基数） */
  uses: number;
  /** 耐久附魔的确定性掷点计数（随存档持久化，保证跨会话可复现） */
  rolls: number;
}

export interface EnchantSaveRecord {
  enchants: EnchantMap;
  uses: number;
  rolls: number;
}

/** 背包键 i:<id>：附魔状态与耐久状态共用同一键口径 */
export const enchantMapKeyOf = (itemId: string): string => `i:${itemId}`;

/** 物品名 → 附魔 / 铁砧状态；键为背包键 i:<id>（与 EquipmentState 同口径） */
export class EnchantState {
  private readonly records = new Map<string, EnchantRecord>();
  /** 每座附魔台的「换一批」计数（随存档走：重进世界不重置，保持跨会话可复现） */
  private readonly attempts = new Map<string, number>();

  /** 台坐标 → 稳定 key */
  static tableKey(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  attemptOf(tableKey: string): number {
    return this.attempts.get(tableKey) ?? 0;
  }

  /** 「换一批」 / 完成一次附魔：计数 +1（单调递增，永不回退） */
  bumpAttempt(tableKey: string): number {
    const next = this.attemptOf(tableKey) + 1;
    this.attempts.set(tableKey, next);
    return next;
  }

  record(key: string): Readonly<EnchantRecord> | undefined {
    return this.records.get(key);
  }

  enchantMap(key: string): EnchantMap {
    const rec = this.records.get(key);
    return rec ? { ...rec.enchants } : {};
  }

  usesOf(key: string): number {
    return this.records.get(key)?.uses ?? 0;
  }

  /** 附魔台：写入 / 合并一项附魔（同名取较高等级） */
  applyEnchant(key: string, id: EnchantmentId, level: number): void {
    const rec = this.ensure(key);
    const prev = rec.enchants[id] ?? 0;
    if (level > prev) rec.enchants[id] = Math.floor(level);
  }

  /** 铁砧合并：把来源物品的附魔并入目标（每项取最大） */
  mergeFrom(targetKey: string, sourceKey: string): void {
    const src = this.records.get(sourceKey);
    if (!src) return;
    const dst = this.ensure(targetKey);
    for (const [id, lvl] of Object.entries(src.enchants) as [EnchantmentId, number][]) {
      if ((dst.enchants[id] ?? 0) < lvl) dst.enchants[id] = lvl;
    }
  }

  /** 铁砧使用一次：递增惩罚基数 */
  bumpUses(key: string): void {
    this.ensure(key).uses += 1;
  }

  /** 耐久豁免掷点计数 +1，返回新计数 */
  bumpRolls(key: string): number {
    const rec = this.ensure(key);
    rec.rolls += 1;
    return rec.rolls;
  }

  clear() {
    this.records.clear();
  }

  /** 移除已不在背包中的记录（死亡掉落 / 物品损坏后防脏数据累积） */
  prune(presentKeys: Iterable<string>): void {
    const present = new Set(presentKeys);
    for (const key of [...this.records.keys()]) {
      if (!present.has(key)) this.records.delete(key);
    }
  }

  /** 删除某件装备的全部记录（坏损清理：同 id 新装备不得继承旧附魔 / 铁砧计数） */
  removeId(itemId: string): void {
    this.records.delete(enchantMapKeyOf(itemId));
  }

  /** 精确删除一条背包键记录（铁砧消耗材料用；与 removeId 区分避免误删同名目标） */
  removeKey(key: string): void {
    this.records.delete(key);
  }

  serialize(): [string, EnchantSaveRecord][] {
    return [...this.records.entries()].map(([key, rec]) => [
      key,
      { enchants: { ...rec.enchants }, uses: rec.uses, rolls: rec.rolls },
    ]);
  }

  serializeAttempts(): [string, number][] {
    return [...this.attempts.entries()];
  }

  restoreAttempts(data: Iterable<[string, number]> | undefined | null): void {
    if (!data) return;
    for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'number') continue;
      const v = Math.floor(entry[1]);
      if (v > 0) this.attempts.set(entry[0], v);
    }
  }

  restore(data: Iterable<[string, Partial<EnchantSaveRecord>]> | undefined | null): void {
    this.clear();
    if (!data) return;
    for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
      const [key, raw] = entry as [string, Partial<EnchantSaveRecord>];
      if (!raw || typeof raw !== 'object') continue;
      const enchants: EnchantMap = {};
      if (raw.enchants && typeof raw.enchants === 'object') {
        for (const [id, lvl] of Object.entries(raw.enchants) as [EnchantmentId, number][]) {
          const def = enchantmentDef(id);
          const v = typeof lvl === 'number' ? Math.floor(lvl) : 0;
          if (def && v > 0 && v <= def.maxLevel) enchants[id] = v;
        }
      }
      this.records.set(key, {
        enchants,
        uses: typeof raw.uses === 'number' && raw.uses > 0 ? Math.floor(raw.uses) : 0,
        rolls: typeof raw.rolls === 'number' && raw.rolls > 0 ? Math.floor(raw.rolls) : 0,
      });
    }
  }

  private ensure(key: string): EnchantRecord {
    let rec = this.records.get(key);
    if (!rec) {
      rec = { enchants: {}, uses: 0, rolls: 0 };
      this.records.set(key, rec);
    }
    return rec;
  }
}
