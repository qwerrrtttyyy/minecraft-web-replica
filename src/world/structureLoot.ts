/**
 * 结构战利品箱（P5-4）：固定结构内的箱锚点 + 按结构类型分池的确定性战利品。
 *
 * 纯数据 / 纯函数层，不依赖 three.js / DOM / World：
 * - 锚点是「模板局部坐标」，由 DefaultGenerator 在既有放置路径末端写入箱子方块，
 *   不改任何结构布局；
 * - 战利品由 `villageHash(seed, x, y, z, salt)` 驱动（项目硬规则：禁用一切运行时随机源），
 *   同一 seed + 同一箱坐标永远得到同一批内容；
 * - 数值参考 Minecraft Wiki 各地板 / 沉船 / 海底废墟等结构的战利品表做了合理近似，
 *   并按本工程物品表裁剪（详见 CHANGELOG [1.6.11] P5-4）。
 */
import { villageHash } from '../core/village';
import type { StructureKind } from './structures';

/** 会放置战利品箱的结构种类（顺序与 STRUCTURE_KINDS 一致，重叠时后者覆盖前者） */
export const STRUCTURE_LOOT_KINDS = [
  'dungeon',
  'shipwreck',
  'ocean_ruins',
  'tropical_ruin',
  'wasteland_ruin',
  'bronze_ruin',
  'starlight_ruin',
  'karst_cavern',
  'lava_chamber',
] as const;
export type StructureLootKind = (typeof STRUCTURE_LOOT_KINDS)[number];

export interface StructureChestAnchor {
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
}

/**
 * 每座结构固定 1 只箱的模板局部锚点（dy=1 的空气格，脚下有支撑）。
 * 只覆盖「形状固定、不旋转」的六种结构；村庄小屋会旋转、其余结构无箱。
 */
export const STRUCTURE_CHEST_ANCHORS: Readonly<Record<StructureLootKind, StructureChestAnchor>> = {
  // 地牢 9×9：室内东南角空地（墙 / 家具之外）
  dungeon: { dx: 4, dy: 1, dz: 7 },
  // 沉船 7×14：船艉保存较完整段的舱内空位
  shipwreck: { dx: 4, dy: 1, dz: 7 },
  // 海底遗迹 9×9：西侧残垣与中央气泡柱之间的空地
  ocean_ruins: { dx: 2, dy: 1, dz: 4 },
  // 火山岛遗迹 7×7：东南空位
  tropical_ruin: { dx: 5, dy: 1, dz: 3 },
  // 荒芜遗迹 7×7：东侧空地
  wasteland_ruin: { dx: 5, dy: 1, dz: 3 },
  // 青铜遗迹 7×7：东侧空地
  bronze_ruin: { dx: 5, dy: 1, dz: 3 },
  // 星辉遗迹 7×7：东侧空地（观星台两侧的空地）
  starlight_ruin: { dx: 5, dy: 1, dz: 3 },
  // 溶洞厅 9×9：东侧空地
  karst_cavern: { dx: 5, dy: 1, dz: 3 },
  // 岩浆湖洞 7×7：东侧空地（与晶簇 / 岩浆块装饰错开）
  lava_chamber: { dx: 5, dy: 1, dz: 3 },
};

/** 每座结构至多 1 只箱（防刷上限的第一道闸） */
export const STRUCTURE_CHESTS_PER_STRUCTURE = 1;

/** 取某结构种类的箱锚点；未配置的种类返回 undefined */
export function structureChestAnchor(kind: StructureKind): StructureChestAnchor | undefined {
  return STRUCTURE_CHEST_ANCHORS[kind as StructureLootKind];
}

/** 一条战利品池条目：材料名 + 数量区间 + 权重（不做幸运） */
export interface StructureLootEntry {
  material: string;
  min: number;
  max: number;
  weight: number;
}

/**
 * 按结构类型分池。池间材料刻意不重叠，便于测试守卫「不同池有区分度」，
 * 也避免同一种材料在所有结构里均匀出现、失去探索差异。
 */
export const STRUCTURE_LOOT_POOLS: Readonly<Record<StructureLootKind, readonly StructureLootEntry[]>> = {
  // 地牢：小麦种子 / 煤 / 红石 / 铁锭 / 金锭 / 钻石
  dungeon: [
    { material: 'wheat_seeds', min: 3, max: 7, weight: 18 },
    { material: 'coal', min: 1, max: 4, weight: 16 },
    { material: 'redstone', min: 1, max: 4, weight: 12 },
    { material: 'iron_ingot', min: 1, max: 2, weight: 12 },
    { material: 'gold_ingot', min: 1, max: 2, weight: 8 },
    { material: 'diamond', min: 1, max: 2, weight: 6 },
  ],
  // 沉船：线 / 火药 / 羽毛 / 鳕鱼 / 鲑鱼 / 皮革
  shipwreck: [
    { material: 'string', min: 1, max: 4, weight: 18 },
    { material: 'gunpowder', min: 1, max: 3, weight: 14 },
    { material: 'feather', min: 1, max: 4, weight: 14 },
    { material: 'cod', min: 1, max: 3, weight: 14 },
    { material: 'salmon', min: 1, max: 3, weight: 12 },
    { material: 'leather', min: 1, max: 2, weight: 12 },
  ],
  // 海底遗迹：粗金 / 紫水晶 / 青金石 / 绿宝石 / 墨囊
  ocean_ruins: [
    { material: 'raw_gold', min: 1, max: 3, weight: 20 },
    { material: 'amethyst', min: 1, max: 2, weight: 14 },
    { material: 'lapis', min: 1, max: 4, weight: 14 },
    { material: 'emerald', min: 1, max: 2, weight: 10 },
    { material: 'ink_sac', min: 1, max: 3, weight: 12 },
  ],
  // 火山岛遗迹（主题化）：粗铜 / 铜锭 / 木炭 / 仙人掌刺 / 椰枣
  tropical_ruin: [
    { material: 'raw_copper', min: 1, max: 3, weight: 20 },
    { material: 'copper_ingot', min: 1, max: 2, weight: 14 },
    { material: 'charcoal', min: 1, max: 3, weight: 16 },
    { material: 'cactus_spine', min: 1, max: 2, weight: 12 },
    { material: 'date_palm', min: 1, max: 3, weight: 14 },
  ],
  // 荒芜遗迹（主题化）：盐粒 / 燧石 / 生牛肉 / 鹿肉 / 骨粉
  wasteland_ruin: [
    { material: 'salt', min: 1, max: 3, weight: 20 },
    { material: 'flint', min: 1, max: 2, weight: 16 },
    { material: 'beef', min: 1, max: 2, weight: 16 },
    { material: 'venison', min: 1, max: 2, weight: 12 },
    { material: 'bone_meal', min: 1, max: 4, weight: 16 },
  ],
  // 青铜遗迹：粗锡 / 锡锭 / 银锭 / 粗银 / 青铜锭 / 粗铁
  bronze_ruin: [
    { material: 'raw_tin', min: 1, max: 3, weight: 20 },
    { material: 'tin_ingot', min: 1, max: 2, weight: 12 },
    { material: 'silver_ingot', min: 1, max: 2, weight: 10 },
    { material: 'raw_silver', min: 1, max: 2, weight: 12 },
    { material: 'bronze_ingot', min: 1, max: 2, weight: 12 },
    { material: 'raw_iron', min: 1, max: 2, weight: 10 },
  ],
  // 星辉遗迹（行星式）：星尘 / 极光碎片 / 星铁锭 / 星莓 / 星珠
  starlight_ruin: [
    { material: 'star_dust', min: 1, max: 3, weight: 20 },
    { material: 'aurora_shard', min: 1, max: 2, weight: 14 },
    { material: 'star_ingot', min: 1, max: 1, weight: 10 },
    { material: 'starberry', min: 1, max: 3, weight: 14 },
    { material: 'star_pearl', min: 1, max: 1, weight: 8 },
  ],
  // 溶洞厅（溶洞）：方解石碎片 / 溶洞珍珠 / 发光菇 / 蝙蝠翼 / 甲虫壳
  karst_cavern: [
    { material: 'calcite_shard', min: 1, max: 4, weight: 20 },
    { material: 'cave_pearl', min: 1, max: 2, weight: 12 },
    { material: 'glowcap', min: 1, max: 3, weight: 16 },
    { material: 'bat_wing', min: 1, max: 2, weight: 12 },
    { material: 'beetle_shell', min: 1, max: 2, weight: 10 },
  ],
  // 岩浆湖洞（岩浆）：岩浆碎片 / 岩浆碎块 / 岩浆珠
  lava_chamber: [
    { material: 'lava_shard', min: 1, max: 3, weight: 20 },
    { material: 'magma_clump', min: 1, max: 2, weight: 14 },
    { material: 'lava_pearl', min: 1, max: 1, weight: 10 },
  ],
};

/** 池缺失 / 为空 / 条目全非法时的兜底池（仍走确定性抽取，绝不返回空箱让结构白放） */
export const STRUCTURE_LOOT_FALLBACK: readonly StructureLootEntry[] = [{ material: 'coal', min: 1, max: 2, weight: 1 }];

/** 单箱初始战利品的堆数区间（2~4 组，远小于 27 格上限） */
export const STRUCTURE_LOOT_SLOTS_MIN = 2;
export const STRUCTURE_LOOT_SLOTS_MAX = 4;

/** 各池 salt 基址：kind 序号 * 0x10，保证不同池的哈希流互不共用 */
const LOOT_SALT_BASE = 0x5a00;

const clamp01 = (v: number): number => Math.min(Math.max(Number.isFinite(v) ? v : 0, 0), 0.999999);

const isEntryUsable = (e: StructureLootEntry): boolean =>
  !!e.material &&
  Number.isInteger(e.min) &&
  Number.isInteger(e.max) &&
  e.min >= 1 &&
  e.max >= e.min &&
  Number.isFinite(e.weight) &&
  e.weight > 0;

const usableEntries = (pool: readonly StructureLootEntry[]): StructureLootEntry[] => pool.filter(isEntryUsable);

/** 按 roll ∈ [0,1) 做权重累加抽取 */
function pickEntry(pool: readonly StructureLootEntry[], roll: number): StructureLootEntry {
  let r = clamp01(roll);
  let total = 0;
  for (const e of pool) total += e.weight;
  r *= total;
  for (const e of pool) {
    if (r < e.weight) return e;
    r -= e.weight;
  }
  return pool[pool.length - 1];
}

export interface RolledStructureLoot {
  material: string;
  count: number;
}

/**
 * 确定性抽取一箱初始战利品：seed + 箱世界坐标 + 结构种类序号。
 * 同输入恒同输出；池可由调用方注入（测试边界用），缺省用内置分池。
 */
export function rollStructureLoot(
  seed: number,
  x: number,
  y: number,
  z: number,
  kind: StructureLootKind,
  pools: Partial<Record<StructureLootKind, readonly StructureLootEntry[]>> = STRUCTURE_LOOT_POOLS,
): RolledStructureLoot[] {
  const injected = pools[kind];
  const entries = injected ? usableEntries(injected) : [];
  const pool = entries.length > 0 ? entries : usableEntries(STRUCTURE_LOOT_FALLBACK);
  if (pool.length === 0) return [];

  const kindIndex = Math.max(0, STRUCTURE_LOOT_KINDS.indexOf(kind));
  const saltBase = LOOT_SALT_BASE + kindIndex * 0x10;
  const groupSpan = STRUCTURE_LOOT_SLOTS_MAX - STRUCTURE_LOOT_SLOTS_MIN + 1;
  const groups = STRUCTURE_LOOT_SLOTS_MIN + Math.floor(clamp01(villageHash(seed, x, y, z, saltBase)) * groupSpan);

  const out: RolledStructureLoot[] = [];
  for (let i = 0; i < groups; i++) {
    const entry = pickEntry(pool, villageHash(seed, x, y, z, saltBase + 1 + i * 2));
    const span = entry.max - entry.min + 1;
    const count = entry.min + Math.floor(clamp01(villageHash(seed, x, y, z, saltBase + 2 + i * 2)) * span);
    out.push({ material: entry.material, count });
  }
  return out;
}
