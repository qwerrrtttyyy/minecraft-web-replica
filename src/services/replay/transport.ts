/**
 * 联机传输抽象（v1.6.0-beta.3 M2）。
 *
 * 会话层只面向 `NetTransport`，不关心对端是真 WebRTC DataChannel、信令中继，
 * 还是测试用的内存回环。真实实现（`RtcTransport`）在 M2b 接入；这里先定义契约与
 * 可测的回环，保证协议与会话逻辑可以离线逐条验收。
 *
 * 语义约定（与真实网络一致，避免测试通过而实机翻车）：
 *  - `send` 是**异步投递**：消息不会在 send 调用栈里同步到达对端。
 *  - 宿主侧 `send` 是**广播**：一次调用投给所有已连接访客（星型拓扑）。
 *  - 多访客（v4）下宿主可选用 `sendTo` 精确投给某一个 peer（定向补发 / 满房拒收）；
 *    未实现的传输自动退回广播，保证旧路径不变。
 *  - 消息可能丢失 / 乱序 / 重复，由上层（会话层或应用层）兜住。
 *  - `onMessage` 只注册一次，重复注册视为替换。
 */
export type MessageHandler = (from: string, data: Uint8Array) => void;

/**
 * 出站通道。`reliable` 有序可靠（编辑 / 控制 / 补发），`live` 无序不可靠
 * （位置 / 实体增量）。缺省实现只有可靠通道，`sendOn('live', …)` 必须退回
 * `send`，保证新旧端互通。
 */
export type NetChannel = 'reliable' | 'live';

/** 连接状态快照：字段与具体实现无关，UI / 诊断只读它 */
export interface TransportState {
  readonly signaling?: string;
  readonly connection?: string;
  readonly channel?: string;
}

/** 出站背压统计（诊断面板 / 回归断言用） */
export interface TransportStats {
  readonly queuedFrames: number;
  readonly queuedBytes: number;
  readonly droppedFrames: number;
  readonly droppedBytes: number;
}

export interface NetTransport {
  /** 本端标识；对端在回调的 `from` 里看到的就是它 */
  readonly selfId: string;
  /** 交给对端一条已编码好的消息（默认走可靠通道） */
  send(data: Uint8Array): void;
  /**
   * 可选：按通道投递。`live` 允许实现在背压时丢弃最新低价值帧；不支持的实现
   * 应退回可靠通道，而不是静默丢弃关键帧。
   */
  sendOn?(channel: NetChannel, data: Uint8Array): void;
  /** 可选：定向投给指定 peer（多访客宿主用）；不实现则上层退回广播 */
  sendTo?(peerId: string, data: Uint8Array): void;
  onMessage(handler: MessageHandler): void;
  close(): void;
  /** 可选：连接状态快照（真实 RTC 与回环都实现，测试假传输可不实现） */
  state?(): TransportState;
  /** 可选：出站队列 / 丢弃统计 */
  stats?(): TransportStats;
}

interface PeerRef {
  readonly id: string;
  ep: LoopbackEndpoint | null;
}

class LoopbackEndpoint implements NetTransport {
  private handler: MessageHandler | null = null;
  private closed = false;

  constructor(
    readonly selfId: string,
    private readonly bus: LoopbackBus,
    private readonly peers: PeerRef[],
  ) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    for (const peer of this.peers) this.deliver(peer, data);
  }

  sendOn(_channel: NetChannel, data: Uint8Array): void {
    // 回环没有真实背压：两种通道同一条总线，语义不变。
    this.send(data);
  }

  sendTo(peerId: string, data: Uint8Array): void {
    if (this.closed) return;
    const target = this.peers.find((p) => p.id === peerId);
    if (target) this.deliver(target, data);
  }

  private deliver(peer: PeerRef, data: Uint8Array): void {
    const payload = data.slice();
    queueMicrotask(() => {
      // 只看「发送那一刻是否已关闭」（send 入口已判），close 之后已在途的消息照常投递
      if (this.bus.shouldDrop()) return;
      const target = peer.ep;
      if (!target || target.closed) return;
      target.handler?.(this.selfId, payload);
    });
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  state(): TransportState {
    return {
      signaling: 'stable',
      connection: this.closed ? 'closed' : 'connected',
      channel: this.closed ? 'closed' : 'open',
    };
  }

  stats(): TransportStats {
    return { queuedFrames: 0, queuedBytes: 0, droppedFrames: 0, droppedBytes: 0 };
  }
}

/**
 * 内存回环总线：用于 Vitest 与后续的联机状态机回归。
 * `lossRate` 按确定性伪随机丢弃出站帧，用来验证「丢包后会话仍收敛」。
 */
export class LoopbackBus {
  private rng: number;
  /** 可运行时调整，测试用它模拟「前半程丢包、后半程恢复」 */
  lossRate: number;

  constructor(opts: { lossRate?: number; seed?: number } = {}) {
    this.lossRate = Math.min(1, Math.max(0, opts.lossRate ?? 0));
    this.rng = (opts.seed ?? 0x9e3779b9) >>> 0;
  }

  shouldDrop(): boolean {
    if (this.lossRate <= 0) return false;
    this.rng = (Math.imul(this.rng, 1013904223) + 1664525) >>> 0;
    return this.rng / 4294967296 < this.lossRate;
  }

  /**
   * 星型连接：`host` 端的一次 `send` 广播给全部 peer；peer 端只发回 host。
   * 对应真实拓扑——宿主是唯一权威，访客之间不直连。
   */
  star(hostId: string, peerIds: readonly string[]): { host: NetTransport; peers: NetTransport[] } {
    const hostPeers: PeerRef[] = peerIds.map((id) => ({ id, ep: null }));
    const host = new LoopbackEndpoint(hostId, this, hostPeers);
    const peers = peerIds.map((id, i) => {
      const ep = new LoopbackEndpoint(id, this, [{ id: hostId, ep: host }]);
      hostPeers[i].ep = ep;
      return ep;
    });
    return { host, peers };
  }

  /** 一对一连接的便捷写法 */
  pair(selfId: string, peerId: string): [NetTransport, NetTransport] {
    const { host, peers } = this.star(selfId, [peerId]);
    return [host, peers[0]];
  }
}
