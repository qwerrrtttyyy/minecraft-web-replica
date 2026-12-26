/**
 * 出站通道队列与背压策略（MP-NG M1）。
 *
 * 一条 DataChannel 有两种截然不同的帧：
 *  - reliable：编辑 / 控制 / 补发——丢了会破坏权威状态，只能排队，不能因链路
 *    拥塞丢弃；
 *  - live：位置 / 实体增量——本质是「最新状态」的连续流，丢几帧只损失表现平滑度，
 *    若仍无脑入队，弱网端会把内存与延迟一起拖垮。
 *
 * 因此这里把「是否允许在远端 bufferedAmount 高时丢弃」「未开通时最多缓存多少」
 * 做成显式策略，由 `RtcTransport` 逐通道持有。纯逻辑、可注入、无定时器，
 * 便于离线验证背压与溢出行为。
 */

export type ChannelPushResult = 'sent' | 'queued' | 'dropped';

export interface ChannelQueueOptions {
  /** 未开通时的本地队列容量（字节）。超出后丢弃最旧帧并计数。 */
  readonly capacityBytes?: number;
  /**
   * 远端 `bufferedAmount` 达到该值即判定背压。live 通道返回 dropped；
   * reliable 通道忽略此阈值，只在未开通时排队。默认 live=256KiB / reliable=0。
   */
  readonly backpressureBytes?: number;
  /** true 时背压丢弃；false 时仍然发送（可靠通道语义） */
  readonly dropOnBackpressure?: boolean;
}

export const DEFAULT_LIVE_BACKPRESSURE_BYTES = 256 * 1024;
export const DEFAULT_CHANNEL_CAPACITY_BYTES = 1024 * 1024;

export class ChannelQueue {
  private items: Uint8Array[] = [];
  private bytes = 0;
  private readonly capacity: number;
  private readonly backpressure: number;
  private readonly dropOnBackpressure: boolean;

  /** 累计投递给链路层的帧数 */
  sentFrames = 0;
  /** 累计被丢弃帧数（背压或本地溢出） */
  droppedFrames = 0;
  /** 累计被丢弃字节 */
  droppedBytes = 0;

  constructor(opts: ChannelQueueOptions) {
    this.capacity = Math.max(0, opts.capacityBytes ?? DEFAULT_CHANNEL_CAPACITY_BYTES);
    this.backpressure = Math.max(0, opts.backpressureBytes ?? 0);
    this.dropOnBackpressure = opts.dropOnBackpressure ?? false;
  }

  get queuedFrames(): number {
    return this.items.length;
  }

  get queuedBytes(): number {
    return this.bytes;
  }

  /**
   * 尝试把一帧交给链路层。调用方根据返回值决定是否真正写入：
   *  - `sent`：链路就绪且未触发背压，调用方立即发送；
   *  - `queued`：通道未开通，已进本地队列；
   *  - `dropped`：live 通道背压或本地队列溢出，帧被丢弃并已计数。
   */
  push(data: Uint8Array, ready: boolean, remoteBufferedBytes: number): ChannelPushResult {
    if (ready && (!this.dropOnBackpressure || remoteBufferedBytes < this.backpressure)) {
      this.sentFrames += 1;
      return 'sent';
    }
    if (ready) {
      // 背压命中：不占本地队列（链路本身已经堆着，继续排只会放大延迟）
      this.droppedFrames += 1;
      this.droppedBytes += data.length;
      return 'dropped';
    }
    this.store(data);
    return 'queued';
  }

  /** 取出全部积压帧（FIFO），清空队列。调用方边取边发，必要时可中途停止。 */
  release(): Uint8Array[] {
    const out = this.items;
    this.items = [];
    this.bytes = 0;
    return out;
  }

  /** 按原顺序把若干帧重新入队（冲刷被背压打断时用）。 */
  requeue(frames: readonly Uint8Array[]): void {
    for (const frame of frames) this.store(frame);
  }

  clear(): void {
    this.release();
  }

  private store(data: Uint8Array): void {
    const copy = data.slice();
    this.items.push(copy);
    this.bytes += copy.length;
    while (this.bytes > this.capacity && this.items.length > 1) {
      const oldest = this.items.shift();
      if (!oldest) break;
      this.bytes -= oldest.length;
      this.droppedFrames += 1;
      this.droppedBytes += oldest.length;
    }
  }
}
