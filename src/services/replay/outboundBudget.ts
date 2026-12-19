/**
 * 宿主出站预算（v1.7.1-alpha.1「独乐不如众乐」PR-4）。
 *
 * 多访客下宿主一次广播 = N 份拷贝，位置 / 实体这类高频低价值帧会随人数线性放大：
 * 8 人房间光位置就能吃掉几十 KB/s。本模块给**非关键出站**加一道 per-peer 滚动窗口配额：
 *  - `critical`（编辑 / 成员 / 房间控制）永远放行，不参与配额——权威数据不允许丢；
 *  - `resync`（历史补发）、`position`、`entity` 共用一个字节窗口，超限即丢弃并计数；
 *  - 窗口按墙钟滚动（默认 1s），单帧超大也不会把后续窗口一起饿死。
 *
 * 它只做统计与判定，不做节流 / 降频决策——那些属于传输与会话层（慢 peer 由
 * `HostTransport` 的 `slowPeers` 判定后直接只收关键帧）。测试注入 `now` 即可离线驱动。
 */

import type { NetChannel } from './transport';

/** 出站分类：critical 不受配额约束，其余三类按优先级共用窗口（数值本身无顺序含义） */
export type OutboundClass = 'critical' | 'resync' | 'position' | 'entity';

/**
 * 分类 → 物理通道。位置 / 实体是「最新状态流」，走无序 live；编辑、补发与控制
 * 必须可靠有序。注意这里是建议而非强制：不支持 sendOn 的传输会退回 send()。
 */
export function outboundChannelOf(cls: OutboundClass): NetChannel {
  return cls === 'position' || cls === 'entity' ? 'live' : 'reliable';
}

export interface OutboundBudgetOptions {
  /** 窗口长度（毫秒），默认 1000 */
  readonly windowMs?: number;
  /**
   * 每 peer 每窗口的非关键字节上限，默认 64 KiB；<=0 关闭预算（全部放行、只计数）。
   * 取值远大于正常流量（8 人 × 位置 300B/s + 实体 250B/s ≈ 4KB/s），只在异常积压时生效。
   */
  readonly maxBytesPerWindow?: number;
  /** 时间源（测试注入） */
  readonly now?: () => number;
}

export interface OutboundStats {
  /** 非关键帧实际放行累计字节 */
  readonly sentBytes: number;
  /** 因超预算被丢弃的累计字节 */
  readonly droppedBytes: number;
  /** 各类丢弃帧数 */
  readonly drops: Readonly<Record<'resync' | 'position' | 'entity', number>>;
  /** 当前仍在跟踪窗口的 peer 数（内存量级自检用） */
  readonly trackedPeers: number;
}

interface WindowState {
  start: number;
  bytes: number;
}

const DEFAULT_WINDOW_MS = 1000;
const DEFAULT_MAX_BYTES = 64 * 1024;

export class OutboundBudget {
  private readonly windowMs: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly windows = new Map<string, WindowState>();
  private sentBytes = 0;
  private droppedBytes = 0;
  private readonly drops: { resync: number; position: number; entity: number } = {
    resync: 0,
    position: 0,
    entity: 0,
  };

  constructor(opts: OutboundBudgetOptions = {}) {
    this.windowMs = opts.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxBytes = opts.maxBytesPerWindow ?? DEFAULT_MAX_BYTES;
    this.now = opts.now ?? Date.now;
  }

  /**
   * 尝试为某 peer 记账一笔出站。返回 false 表示超出预算（调用方应跳过发送）；
   * 同时把这次丢弃计入统计，避免「丢了但没人知道」。
   */
  charge(peerId: string, bytes: number, cls: OutboundClass): boolean {
    if (cls === 'critical') return true;
    const size = Math.max(0, bytes);
    if (this.maxBytes <= 0) {
      // 预算关闭：只统计不放行限制
      this.sentBytes += size;
      return true;
    }
    const t = this.now();
    let w = this.windows.get(peerId);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, bytes: 0 };
      this.windows.set(peerId, w);
    }
    if (w.bytes + size > this.maxBytes) {
      this.droppedBytes += size;
      this.drops[cls] += 1;
      return false;
    }
    w.bytes += size;
    this.sentBytes += size;
    return true;
  }

  /** peer 断开 / 移除时清掉它的窗口状态，防止 Map 随历史 peer 无限增长 */
  forget(peerId: string): void {
    this.windows.delete(peerId);
  }

  stats(): OutboundStats {
    return {
      sentBytes: this.sentBytes,
      droppedBytes: this.droppedBytes,
      drops: { ...this.drops },
      trackedPeers: this.windows.size,
    };
  }
}
