/**
 * 轻量状态效果（buff）容器。
 *
 * 设计口径：
 * - **瞬态**：只存在于内存，不入存档（与雪层踩踏形变同原则）——效果来自场景里的
 *   潮涌核心，重进世界后由系统重新扫描授予，持久化没有意义。
 * - **按秒过期**：用注入的绝对时钟（秒），不做帧计数，暂停 / 掉帧都不影响时长。
 * - **可刷新**：重复授予覆盖为新的到期时间（范围内持续存在 → 每拍续期）。
 *
 * 当前使用者：潮涌核心（`haste` / `waterBreathing`）、信标（`haste` / `speed` /
 * `resistance` / `jumpBoost` / `strength` / `regeneration`）；后续内容复用同一容器，
 * 新 id 往 `BuffId` 里追加即可。
 */

export type BuffId =
  /** 急迫：挖掘耗时减半（潮涌核心 / 信标） */
  | 'haste'
  /** 水下呼吸：延缓溺水（潮涌核心） */
  | 'waterBreathing'
  /** 迅捷：移动速度 +30%（信标） */
  | 'speed'
  /** 抗性：受到伤害 -20%（信标） */
  | 'resistance'
  /** 跳跃提升：起跳更高（信标） */
  | 'jumpBoost'
  /** 力量：近战伤害 +30%（信标） */
  | 'strength'
  /** 生命恢复：缓慢回血（四级信标金字塔） */
  | 'regeneration';

export const BUFF_IDS: readonly BuffId[] = [
  'haste',
  'waterBreathing',
  'speed',
  'resistance',
  'jumpBoost',
  'strength',
  'regeneration',
];

export class Buffs {
  /** buff id → 到期时刻（绝对秒） */
  private readonly until = new Map<BuffId, number>();

  constructor(private readonly clock: () => number) {}

  /** 授予 / 续期：从当前时刻起 `seconds` 秒内有效（seconds ≤ 0 视为立即失效） */
  grant(id: BuffId, seconds: number): void {
    const ttl = Math.max(0, seconds);
    if (ttl === 0) {
      this.until.delete(id);
      return;
    }
    this.until.set(id, this.clock() + ttl);
  }

  revoke(id: BuffId): void {
    this.until.delete(id);
  }

  has(id: BuffId): boolean {
    const t = this.until.get(id);
    return t !== undefined && this.clock() < t;
  }

  /** 剩余秒数（未持有返回 0） */
  remaining(id: BuffId): number {
    const t = this.until.get(id);
    if (t === undefined) return 0;
    return Math.max(0, t - this.clock());
  }

  /** 清空全部（死亡 / 切换维度等） */
  clear(): void {
    this.until.clear();
  }

  /** 清理已过期条目（周期调用，避免 Map 长期驻留） */
  prune(): void {
    const now = this.clock();
    for (const [id, t] of this.until) {
      if (now >= t) this.until.delete(id);
    }
  }
}
