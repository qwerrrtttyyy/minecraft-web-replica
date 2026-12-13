/**
 * 实体记忆层（1.6.10-alpha.1「心智觉醒」）。
 *
 * 记忆与黑板分离：黑板是「当前状态」，记忆是「带过期时间的情报」。
 * 威胁记忆让生物具备「看不见还记得」的行为——去找最后已知位置，
 * 记忆过期后放弃，回到日常目标。
 *
 * 纯数据模块：不 import three / World / DOM。
 */

/** 记忆类别。 */
export type MemoryKind = 'threat' | 'interest' | 'damage';

/** 单条记忆。 */
export interface MemoryEntry {
  kind: MemoryKind;
  key: string;
  pos: { x: number; y: number; z: number };
  /** 置信度 1 → 0 线性衰减 */
  confidence: number;
  /** 剩余存活秒数 */
  ttl: number;
  /** 写入时的时间戳（秒） */
  stamp: number;
}

/**
 * 带 TTL 与置信度衰减的记忆集合（实体级）。
 *
 * 记忆**不写入存档**：沿用「黑板读档重置」的既有约定，
 * 读档后记忆自然重建（玩家当前位置本身就是最新情报）。
 */
export class Memory {
  private readonly entries = new Map<string, MemoryEntry>();

  /** 记忆条目数（含即将过期的）。 */
  get size(): number {
    return this.entries.size;
  }

  /** 写入 / 覆盖一条记忆。ttl ≤ 0 表示立即过期（和平难度记忆时长为 0）。 */
  remember(
    kind: MemoryKind,
    key: string,
    pos: { x: number; y: number; z: number },
    ttl: number,
    stamp = 0,
  ): MemoryEntry {
    const entry: MemoryEntry = {
      kind,
      key,
      pos: { x: pos.x, y: pos.y, z: pos.z },
      confidence: ttl > 0 ? 1 : 0,
      ttl,
      stamp,
    };
    this.entries.set(Memory.keyOf(kind, key), entry);
    return entry;
  }

  /** 读取一条记忆；不存在或已过期返回 undefined。 */
  recall(kind: MemoryKind, key: string): MemoryEntry | undefined {
    const entry = this.entries.get(Memory.keyOf(kind, key));
    if (!entry) return undefined;
    if (entry.ttl <= 0) return undefined;
    return entry;
  }

  /** 读取某类别的全部有效记忆（按置信度降序）。 */
  recallKind(kind: MemoryKind): MemoryEntry[] {
    const out: MemoryEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.kind !== kind) continue;
      if (entry.ttl <= 0) continue;
      out.push(entry);
    }
    out.sort((a, b) => b.confidence - a.confidence);
    return out;
  }

  /** 删除一条记忆；返回是否真的删掉了。 */
  forget(kind: MemoryKind, key: string): boolean {
    return this.entries.delete(Memory.keyOf(kind, key));
  }

  /**
   * 推进记忆：置信度线性衰减，ttl 归零即移除。
   * dt 为本 tick 的时间步长（秒）。
   */
  tick(dt: number, stamp = 0): void {
    for (const [mapKey, entry] of this.entries) {
      entry.ttl -= dt;
      if (entry.ttl <= 0) {
        this.entries.delete(mapKey);
        continue;
      }
      entry.confidence = Math.max(0, entry.confidence - dt / Math.max(entry.ttl + dt, 1e-6));
      entry.stamp = stamp;
    }
  }

  /** 清空全部记忆。 */
  clear(): void {
    this.entries.clear();
  }

  /** 只读快照（便于插件 / 诊断读取）。 */
  snapshot(): MemoryEntry[] {
    return [...this.entries.values()].map((e) => ({ ...e, pos: { ...e.pos } }));
  }

  private static keyOf(kind: MemoryKind, key: string): string {
    return `${kind}:${key}`;
  }
}
