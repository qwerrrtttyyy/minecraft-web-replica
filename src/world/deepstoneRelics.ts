/**
 * 深岩之脉 P3：地下遗物（纯逻辑，不依赖 three / DOM / World）。
 *
 * 设计约束：
 * - **零新增存档字段**：遗物箱就是既有的 `chest`（id 377），内容走既有 `chests` 快照，
 *   首次打开时由 `seedRelicChest` 惰性填充，未打开的箱子不占存档空间；
 * - **零新增随机源**：全部走 `villageHash`（`src/core/village.ts`），生成期与运行期
 *   对同一 (seed, x, y, z) 必须得到同一判定与同一组战利品；
 * - **零新增 tile / 方块 id / 依赖**；材料名全部是已注册方块名，可经
 *   `degradeUnknown` 的 `registry.byNameGet` 口径校验；
 * - 列的规范坐标（有限行星 `planet.wrapBlock`）由调用方负责，本模块只吃规范坐标。
 *
 * 为什么按列判定：`stageDecorate` 每列只应做一次网格判定，y 循环里再比对高度，
 * 避免 51 层 × 256 列重复算同一个 (x, z) 哈希。
 */

import { villageHash } from '../core/village';
import { CAVE_LAYERS, type CaveLayerId, nominalLayerAtY } from './caveLayers';

/** 遗物网格边长（世界格）。12 格一格，与结构网格口径无关 */
export const RELIC_GRID = 12;
/** 单格出遗物的概率；地下带装饰默认关闭时完全不会走到这里 */
export const RELIC_CHANCE = 0.22;
/** 每次开箱抽取的项数区间（闭区间） */
export const RELIC_ROLLS: readonly [number, number] = [3, 5];

/** 单条战利品：材料名（方块名，已注册）+ 权重 + 数量闭区间 */
export interface RelicEntry {
  material: string;
  weight: number;
  min: number;
  max: number;
}

/**
 * 三带战利品池：从「采集物 → 矿物 → 稀有」逐带加码。
 * 全部是 `BlockRegistry` 中已注册的名字，不引入新的物品体系。
 */
export const DEEPSTONE_RELIC_POOLS: Readonly<Record<CaveLayerId, readonly RelicEntry[]>> = {
  dripstone: [
    { material: 'calcite', weight: 6, min: 2, max: 6 },
    { material: 'seep_stone', weight: 5, min: 2, max: 5 },
    { material: 'cave_moss', weight: 4, min: 1, max: 4 },
    { material: 'dripstone_block', weight: 3, min: 1, max: 3 },
    { material: 'coal_ore', weight: 2, min: 1, max: 3 },
    { material: 'iron_ore', weight: 1, min: 1, max: 2 },
  ],
  fungal: [
    { material: 'cave_glow_lichen', weight: 6, min: 2, max: 5 },
    { material: 'spore_block', weight: 5, min: 1, max: 4 },
    { material: 'echo_geode', weight: 4, min: 1, max: 3 },
    { material: 'crystal_cluster', weight: 3, min: 1, max: 3 },
    { material: 'fungal_cap', weight: 3, min: 1, max: 3 },
    { material: 'gold_ore', weight: 2, min: 1, max: 3 },
    { material: 'redstone_ore', weight: 1, min: 1, max: 2 },
  ],
  core: [
    { material: 'deepslate', weight: 6, min: 3, max: 8 },
    { material: 'rift_blackstone', weight: 5, min: 2, max: 6 },
    { material: 'core_brick', weight: 4, min: 2, max: 5 },
    { material: 'magma_vein', weight: 4, min: 1, max: 4 },
    { material: 'core_glass', weight: 3, min: 1, max: 3 },
    { material: 'diamond_ore', weight: 2, min: 1, max: 2 },
    { material: 'emerald_ore', weight: 1, min: 1, max: 2 },
  ],
};

/** 供 `degradeUnknown` 校验 / CI 静态核对的全量材料名（顺序稳定） */
export const DEEPSTONE_RELIC_MATERIALS: readonly string[] = [
  ...new Set(Object.values(DEEPSTONE_RELIC_POOLS).flat().map((e) => e.material)),
];

export interface RelicColumn {
  /** 遗物箱所在高度（生成期与运行期共用的唯一真源） */
  y: number;
  layer: CaveLayerId;
}

const SALT_CELL = 0x5e11c0;
const SALT_X = 0x5e11c1;
const SALT_Z = 0x5e11c2;
const SALT_LAYER = 0x5e11c3;
const SALT_Y = 0x5e11c4;
const SALT_ROLL = 0x5e11d0;

/**
 * 某规范列是否是遗物列；是则返回箱子的 y 与所属带，否则 null。
 * 命中条件：网格哈希 < RELIC_CHANCE，且 (x,z) 恰为该格内由哈希定出的中心。
 */
export function relicColumnAt(seed: number, x: number, z: number): RelicColumn | null {
  const gx = Math.floor(x / RELIC_GRID);
  const gz = Math.floor(z / RELIC_GRID);
  if (villageHash(seed, gx, gz, SALT_CELL) >= RELIC_CHANCE) return null;
  const ox = Math.floor(villageHash(seed, gx, gz, SALT_X) * RELIC_GRID);
  const oz = Math.floor(villageHash(seed, gx, gz, SALT_Z) * RELIC_GRID);
  if (x !== gx * RELIC_GRID + ox || z !== gz * RELIC_GRID + oz) return null;
  // 审查优化：下标直接查表，不再「取 id 再 find 回对象」（原本每命中列一次线性查找）
  const li = Math.min(CAVE_LAYERS.length - 1, Math.floor(villageHash(seed, gx, gz, SALT_LAYER) * CAVE_LAYERS.length));
  const def = CAVE_LAYERS[li];
  const layer = def.id;
  // 避开带边界 ±2 格，防止箱子落在噪声扰动的接缝上
  const lo = def.minY + 2;
  const hi = Math.max(lo + 1, def.maxY - 2);
  const y = lo + Math.floor(villageHash(seed, gx, gz, SALT_Y) * (hi - lo));
  return { y, layer };
}

/** 某规范坐标是否是遗物箱；返回带 id 供战利品池选择 */
export function relicChestAt(seed: number, x: number, y: number, z: number): CaveLayerId | null {
  const col = relicColumnAt(seed, x, z);
  return col && col.y === y ? col.layer : null;
}

/** 确定性抽取战利品：加权无重复取样 + 数量哈希；返回 [材料名, 数量][] */
export function rollRelicLoot(seed: number, x: number, y: number, z: number): [string, number][] {
  const layer = relicChestAt(seed, x, y, z);
  if (!layer) return [];
  const pool = DEEPSTONE_RELIC_POOLS[layer];
  const [minRolls, maxRolls] = RELIC_ROLLS;
  const count = Math.min(
    pool.length,
    minRolls + Math.floor(villageHash(seed, x, y, z, SALT_ROLL) * (maxRolls - minRolls + 1)),
  );
  const entries = [...pool];
  let total = entries.reduce((s, e) => s + e.weight, 0);
  const out: [string, number][] = [];
  for (let i = 0; i < count && entries.length > 0; i++) {
    const r = villageHash(seed, x, y, z, SALT_ROLL + 1 + i * 7) * total;
    let acc = 0;
    let pick = entries.length - 1;
    for (let j = 0; j < entries.length; j++) {
      acc += entries[j].weight;
      if (r < acc) {
        pick = j;
        break;
      }
    }
    const e = entries[pick];
    total -= e.weight;
    entries.splice(pick, 1);
    const n = e.min + Math.floor(villageHash(seed, x, y, z, SALT_ROLL + 2 + i * 7) * (e.max - e.min + 1));
    out.push([e.material, n]);
  }
  return out;
}

/** 惰性填充所需的最小存储接口（与 `ChestStore` 结构兼容，不 import 运行时对象） */
export interface RelicChestSink {
  peek(x: number, y: number, z: number): unknown[] | null;
  put(x: number, y: number, z: number, material: string, count: number): number;
}

/**
 * 首次打开遗物箱时填充：只在命中坐标、且箱内尚无内容时写入。
 * 返回写入的项数；玩家已清空过的箱子不会被重新灌满（peek 会返回空数组而非 null）。
 */
export function seedRelicChest(
  sink: RelicChestSink,
  seed: number,
  x: number,
  y: number,
  z: number,
): number {
  const layer = relicChestAt(seed, x, y, z);
  if (!layer) return 0;
  const existing = sink.peek(x, y, z);
  if (existing && existing.length > 0) return 0;
  let written = 0;
  for (const [material, count] of rollRelicLoot(seed, x, y, z)) {
    if (sink.put(x, y, z, material, count) > 0) written++;
  }
  return written;
}

/** 名义带辅助（供结构阶段快速裁剪，零噪声） */
export function relicLayerAtY(y: number): CaveLayerId | null {
  return nominalLayerAtY(y);
}
