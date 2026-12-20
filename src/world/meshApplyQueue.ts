import { CHUNK_SIZE } from '../core/types';
import type { MeshStats, PackedMesh } from './meshTypes';

/**
 * 一份等待落地的 Worker 网格结果。
 *
 * 队列只负责「先落哪一段」，不持有 World / three 引用；落地时的区块仍驻留校验、
 * 配置版本校验与统计累计都由 {@link ChunkManager} 完成。
 */
export interface PendingMeshApply {
  /** section key（cx, sy, cz） */
  readonly key: string;
  readonly cx: number;
  readonly sy: number;
  readonly cz: number;
  readonly mesh: PackedMesh;
  readonly stats: MeshStats;
  /** 派发时的配置版本：入队后到落地前仍可能发生 invalidateConfig() */
  readonly configRevision: number;
  /**
   * 派发代次：与 inFlight 的 generation 同源。
   * 排队期间区块可能被卸载又在同坐标重建（新代次），落地时据此丢弃旧几何。
   */
  readonly generation: number;
}

/**
 * 最近优先的待落地网格队列。
 *
 * - 同一 section 只保留最新一份：旧结果被新结果覆盖，避免队列滞留过期几何；
 * - `takeNearest()` 线性扫描，队列规模由 `ChunkManager` 的积压上限约束，不每帧整表排序；
 * - 同距离用 key 字典序定序，保证跨环境确定性。
 */
export class MeshApplyQueue {
  private readonly items = new Map<string, PendingMeshApply>();

  get size(): number {
    return this.items.size;
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  enqueue(item: PendingMeshApply): void {
    this.items.set(item.key, item);
  }

  /**
   * 删除整列（cx, cz 的所有 section）的排队结果。
   * 区块卸载时调用：否则排队期间卸载→同坐标重建后，旧的晚到网格会在落地时
   * 通过「区块已生成」检查并被错误上屏（sectionKey 形如 `cx,sy,cz`）。
   */
  removeChunk(cx: number, cz: number): number {
    const prefix = `${cx},`;
    const suffix = `,${cz}`;
    let removed = 0;
    for (const key of this.items.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        this.items.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /** 取距离 (x, z) 最近的 section；空队列返回 null。 */
  takeNearest(x: number, z: number): PendingMeshApply | null {
    let best: PendingMeshApply | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const item of this.items.values()) {
      const dx = item.cx * CHUNK_SIZE + CHUNK_SIZE / 2 - x;
      const dz = item.cz * CHUNK_SIZE + CHUNK_SIZE / 2 - z;
      const dist = dx * dx + dz * dz;
      if (dist < bestDist || (dist === bestDist && best !== null && item.key < best.key)) {
        best = item;
        bestDist = dist;
      }
    }
    if (best) this.items.delete(best.key);
    return best;
  }

  clear(): void {
    this.items.clear();
  }
}
