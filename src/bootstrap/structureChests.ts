/**
 * P5-4：结构箱的初始战利品播种（装配层）。
 *
 * 生成器只在地形里写下「箱子方块 + 固定锚点」，内容由本模块在两个时机写入 ChestStore：
 * - `chunk:generated`：新区块落地后扫描其中的箱子（常规路径）；
 * - 玩家右键开箱：兜底补种（例如区块在监听器就绪前已生成）。
 *
 * 防刷三道闸：
 * 1. 该格没有玩家编辑差分（被挖掉重放 / 自己摆的箱子不补货）；
 * 2. 生成器确认这是结构箱锚点（普通玩家箱子不补货）；
 * 3. ChestStore 的 seeded 痕迹（拿空后存档读档不会重刷同一批战利品）。
 */
import { CHUNK_SIZE } from '../core/types';
import type { ChestStore } from '../player/chest';
import { rollStructureLoot, type StructureLootKind } from '../world/structureLoot';

/** 播种所需的只读世界视图（World 结构兼容；单测可注入假源） */
export interface StructureChestSeedSource {
  readonly seed: number;
  blockIdAt(x: number, y: number, z: number): number;
  hasEdit(x: number, y: number, z: number): boolean;
  kindAt(x: number, y: number, z: number): StructureLootKind | null;
}

/** 已生成区块的扫描视图（Chunk 的 generated + data 结构兼容） */
export interface StructureChestChunkView {
  readonly generated: boolean;
  readonly data: Uint16Array;
}

/**
 * 给单个坐标的结构箱写入确定性初始战利品。
 * 返回是否真的播了种（守卫任一不过即 false）。
 */
export function seedStructureChestAt(
  source: StructureChestSeedSource,
  chests: ChestStore,
  x: number,
  y: number,
  z: number,
  chestId: number | undefined,
): boolean {
  if (chestId === undefined || source.blockIdAt(x, y, z) !== chestId) return false;
  // 玩家动过这一格：破坏后重放 / 自己摆的箱子，绝不补货
  if (source.hasEdit(x, y, z)) return false;
  if (chests.isSeeded(x, y, z)) return false;
  const kind = source.kindAt(x, y, z);
  if (!kind) return false;
  chests.markSeeded(x, y, z);
  for (const slot of rollStructureLoot(source.seed, x, y, z, kind)) {
    chests.put(x, y, z, slot.material, slot.count);
  }
  return true;
}

/**
 * 扫描一个刚生成的区块，给其中所有结构箱播种。
 * 扫描的是最终地形数据（含编辑差分与村庄覆盖结果），因此只会命中真正落地的箱子。
 */
export function seedStructureChestsInChunk(
  source: StructureChestSeedSource,
  chests: ChestStore,
  cx: number,
  cz: number,
  chunk: StructureChestChunkView,
  chestId: number | undefined,
): number {
  if (!chunk.generated || chestId === undefined) return 0;
  const CS = CHUNK_SIZE;
  let seeded = 0;
  for (let i = 0; i < chunk.data.length; i++) {
    if (chunk.data[i] !== chestId) continue;
    const y = Math.floor(i / (CS * CS));
    const rest = i - y * CS * CS;
    const lz = Math.floor(rest / CS);
    const lx = rest - lz * CS;
    if (seedStructureChestAt(source, chests, cx * CS + lx, y, cz * CS + lz, chestId)) seeded++;
  }
  return seeded;
}
