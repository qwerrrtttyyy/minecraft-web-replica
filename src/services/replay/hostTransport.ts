/**
 * 宿主侧多对端传输聚合（v1.7.1-alpha.1「独乐不如众乐」PR-1，纯逻辑 + WebRTC 装配）。
 *
 * 多访客形态：**每对端一条 `RTCPeerConnection` + DataChannel**。本对象把 N 条
 * 传输收拢成一个 `NetTransport`：
 *  - `send()` 等价于既有「宿主广播」语义——同一份数据投递给所有已建立的 peer；
 *  - `onMessage(handler)` 上抛时把来源标注成具体 `peerId`（星型：访客之间不直连）；
 *  - 每个 peer 拥有独立的 `ManualSignaling`，信令文本带 `peer` 标签（见 `SignalMessage`），
 *    因此多套 offer/answer/candidate 不会互相串台。
 *
 * 单访客向后兼容：`DEFAULT_PEER` 是内部默认键，其传输不设信令标签，编码结果与 v3 一致。
 */

import { type OutboundBudget, type OutboundClass, type OutboundStats, outboundChannelOf } from './outboundBudget';
import { ManualSignaling, RtcTransport, type SignalMessage } from './rtcTransport';
import type { MessageHandler, NetTransport, TransportState } from './transport';

/** 单访客 / 无标签时的默认对端键；同时作为该 peer 的 `from` 标识，保持旧行为。 */
export const DEFAULT_PEER = 'guest';

export interface HostTransportOptions {
  /** 可选日志（真实路径下透传给每条 `RtcTransport`） */
  readonly log?: (line: string) => void;
  /**
   * 为指定 peer 建一条传输。默认真实 WebRTC（`iceServers: []`，同网段 host candidate 直连）；
   * 单测注入内存假传输即可离线跑通整条编排。
   */
  readonly createPeerTransport?: (peerId: string, signaling: ManualSignaling) => NetTransport;
  /**
   * 出站预算（PR-4）：非关键帧按 per-peer 窗口配额放行；未配置时退化为全量广播（旧行为）。
   */
  readonly budget?: OutboundBudget;
  /**
   * 慢 peer 判定（PR-4）：由宿主会话按「编辑水位差」提供。命中的 peer 只收关键帧，
   * 位置 / 实体增量全部跳过——丢的只是表现层。但**定向补发不受降级影响**：
   * resync 是权威编辑，拦掉它会让该 peer 永远追不上水位（见 sendOutTo）。
   */
  readonly slowPeers?: () => ReadonlySet<string>;
}

interface PeerEntry {
  readonly transport: NetTransport;
  readonly signaling: ManualSignaling;
}

export class HostTransport implements NetTransport {
  readonly selfId = 'host';

  private readonly peers = new Map<string, PeerEntry>();
  private readonly log: ((line: string) => void) | undefined;
  private readonly factory: HostTransportOptions['createPeerTransport'];
  private readonly budget: OutboundBudget | undefined;
  private readonly slowPeers: (() => ReadonlySet<string>) | undefined;
  private handler: MessageHandler | null = null;

  constructor(opts: HostTransportOptions = {}) {
    this.log = opts.log;
    this.factory = opts.createPeerTransport;
    this.budget = opts.budget;
    this.slowPeers = opts.slowPeers;
  }

  /** 建立（或取回）一个 peer 通道；幂等。返回底层传输便于测试断言。 */
  addPeer(peerId: string): NetTransport {
    const existing = this.peers.get(peerId);
    if (existing) {
      const s = existing.transport.state?.();
      const dead = s?.channel === 'closed' || s?.connection === 'failed' || s?.connection === 'closed';
      if (!dead) return existing.transport;
      // v10：旧通道已断开（断线重连后的新举手）：回收旧通道并重建，避免把新信令喂给死连接
      this.removePeer(peerId);
    }
    const signaling = new ManualSignaling();
    const transport = this.factory
      ? this.factory(peerId, signaling)
      : new RtcTransport({
          selfId: 'host',
          peerId,
          polite: false,
          signaling,
          // 标签只给「命名 peer」：默认 peer 不带标签，保持单访客信令文本逐字节兼容
          tag: peerId === DEFAULT_PEER ? undefined : peerId,
          config: { iceServers: [] },
          log: (line) => this.log?.(line),
        });
    this.peers.set(peerId, { transport, signaling });
    transport.onMessage((_from, data) => this.handler?.(peerId, data));
    return transport;
  }

  hasPeer(peerId: string): boolean {
    return this.peers.has(peerId);
  }

  signalingOf(peerId: string): ManualSignaling | undefined {
    return this.peers.get(peerId)?.signaling;
  }

  /**
   * 单个 peer 的通道状态（unknown 表示该 peer 无状态快照）。
   * 多访客下「清空历史信令」必须逐 peer 判断：A 已连通不代表 B 握手中途不需要它的候选。
   */
  channelOf(peerId: string): string | undefined {
    return this.peers.get(peerId)?.transport.state?.().channel;
  }

  /** 关闭并移除一个 peer（该访客掉线或房主移出） */
  removePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    entry.transport.close();
    this.peers.delete(peerId);
    this.budget?.forget(peerId);
  }

  /** 全部 peer 的内部键（含默认 peer） */
  get peerIds(): string[] {
    return [...this.peers.keys()];
  }

  get size(): number {
    return this.peers.size;
  }

  /** 汇总所有 peer 新产生的信令（消息自带 `peer` 标签） */
  drainSignals(): SignalMessage[] {
    const out: SignalMessage[] = [];
    for (const { signaling } of this.peers.values()) {
      for (const msg of signaling.drain()) out.push(msg);
    }
    return out;
  }

  send(data: Uint8Array): void {
    for (const { transport } of this.peers.values()) transport.send(data);
  }

  /**
   * 分类广播（PR-4）：critical 恒发；其余类别先过慢 peer 降级、再过预算。
   * 未配置预算与慢 peer 判定时与 `send()` 等价（旧路径零变化）。
   */
  sendOut(data: Uint8Array, cls: OutboundClass): void {
    if (!this.budget && !this.slowPeers) {
      this.send(data);
      return;
    }
    const slow = this.slowPeers?.();
    for (const [peerId, { transport }] of this.peers) {
      if (slow?.has(peerId)) continue; // 慢 peer 只收关键帧
      if (this.budget && !this.budget.charge(peerId, data.length, cls)) continue;
      this.deliver(transport, cls, data);
    }
  }

  /** 定向分类投递（历史补发用）：只针对单个 peer 记账 */
  sendOutTo(peerId: string, data: Uint8Array, cls: OutboundClass): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    // 补发豁免慢 peer 降级：新加入者 reported 从 0 起，编辑数超阈值即被判慢，
    // 若连 resync 也拦掉就形成死锁（永远追不上、永远慢）。预算仍然生效，
    // 超大补发不会挤暴窗口，只是不会被「表现层降级」误伤。
    if (cls !== 'resync' && this.slowPeers?.().has(peerId)) return;
    if (this.budget && !this.budget.charge(peerId, data.length, cls)) return;
    this.deliver(entry.transport, cls, data);
  }

  /** 按分类选物理通道；不支持 sendOn 的传输退回可靠 send（旧路径 / 回环）。 */
  private deliver(transport: NetTransport, cls: OutboundClass, data: Uint8Array): void {
    const channel = outboundChannelOf(cls);
    if (channel === 'live' && transport.sendOn) transport.sendOn('live', data);
    else transport.send(data);
  }

  /** 出站预算统计（诊断 / 面板 / 实验读它） */
  outboundStats(): OutboundStats | null {
    return this.budget?.stats() ?? null;
  }

  /** 定向投递给指定 peer（补发 / 满房拒收）；未知 peer 静默丢弃 */
  sendTo(peerId: string, data: Uint8Array): void {
    const entry = this.peers.get(peerId);
    if (entry) entry.transport.send(data);
  }

  /**
   * 找出已断开的 peer（DataChannel 关闭 / 连接失败），供宿主清理名单。
   * 真实 RTC 断开后 `readyState` 变 closed；测试假传输若未实现 state 则跳过。
   */
  pollDeadPeers(): string[] {
    const dead: string[] = [];
    for (const [peerId, { transport }] of this.peers) {
      const s = transport.state?.();
      if (!s) continue;
      if (s.channel === 'closed' || s.connection === 'failed' || s.connection === 'closed') {
        dead.push(peerId);
      }
    }
    return dead;
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  state(): TransportState {
    let anyConnecting = false;
    let anyOpen = false;
    let sawState = false;
    let allClosed = true;
    for (const { transport } of this.peers.values()) {
      const s = transport.state?.();
      if (!s) continue;
      sawState = true;
      if (s.channel !== 'closed') allClosed = false;
      if (s.channel === 'open') anyOpen = true;
      else if (s.channel === 'connecting') anyConnecting = true;
    }
    if (this.peers.size === 0 || !sawState) return { signaling: 'new', connection: 'new', channel: 'new' };
    return {
      signaling: anyOpen ? 'stable' : anyConnecting ? 'have-local-offer' : 'new',
      connection: anyOpen ? 'connected' : anyConnecting ? 'checking' : allClosed ? 'closed' : 'new',
      channel: anyOpen ? 'open' : anyConnecting ? 'connecting' : allClosed ? 'closed' : 'new',
    };
  }

  close(): void {
    for (const { transport } of this.peers.values()) transport.close();
    this.peers.clear();
  }
}
