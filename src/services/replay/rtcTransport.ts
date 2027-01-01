/**
 * WebRTC DataChannel 传输 + 手工信令（v1.6.0-beta.3 M2b）。
 *
 * 信令方式：**人工搬运 SDP / ICE**（复制粘贴），不依赖任何服务器。两侧各持有一个
 * `ManualSignaling`：本地产生的 offer/answer/candidate 用 `produce()` 入队后由
 * `drain()` 取走，对端的消息用 `deliverRemote()` 喂进来。真实 UI 会把这两个动作
 * 接到两个文本框上（M3）。
 *
 * 协商采用「完美协商」（perfect negotiation）模式：主动建通道的一方为 impolite，
 * 另一方 `polite`；offer 冲突时 polite 侧回滚，避免双 offer 死锁。
 *
 * 注意：WebRTC 需要安全上下文（localhost 或 https），`file://` 直开不支持。
 */

import { createReassembler, needsChunking, splitFrame } from './chunking';
import { ChannelQueue, DEFAULT_LIVE_BACKPRESSURE_BYTES } from './outboundChannel';
import type { MessageHandler, NetChannel, NetTransport, TransportStats } from './transport';

/** 可靠通道标签：编辑 / 控制 / 补发，有序且不允许因背压丢弃 */
export const RELIABLE_CHANNEL_LABEL = 'edits';
/** 实时通道标签：位置 / 实体增量，无序不可靠，允许背压丢帧 */
export const LIVE_CHANNEL_LABEL = 'live';

export interface SignalMessage {
  readonly description?: RTCSessionDescriptionInit;
  readonly candidate?: RTCIceCandidateInit;
  /**
   * 多访客（v4）的对端标签：宿主据此把消息路由到正确的 PeerConnection。
   * 单访客时省略，编码结果与 v3 逐字节一致（向后兼容）。
   */
  readonly peer?: string;
}

/** 手工信令通道：队列 + 投递口。搬运方式（剪贴板 / localStorage / 二维码）不影响协议。 */
export class ManualSignaling {
  private outbox: SignalMessage[] = [];
  private handler: ((m: SignalMessage) => void) | null = null;

  onMessage(handler: (m: SignalMessage) => void): void {
    this.handler = handler;
  }

  /** 本地产生的信令消息入队 */
  produce(msg: SignalMessage): void {
    this.outbox.push(msg);
  }

  /** 取走待搬运给对端的消息（取完即清空） */
  drain(): SignalMessage[] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  /** 清空待发队列（链路 dispose 时用，避免旧 tag 的信令被复用的链路发给新宿主） */
  clear(): void {
    this.outbox = [];
  }

  /** 操作员把对端消息贴进来 */
  deliverRemote(msg: SignalMessage): void {
    this.handler?.(msg);
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const bytesToBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
};

const base64ToBytes = (text: string): Uint8Array => {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** 编码成可复制的单行文本 */
export function encodeSignals(messages: readonly SignalMessage[]): string {
  return bytesToBase64(encoder.encode(JSON.stringify(messages)));
}

export function decodeSignals(text: string): SignalMessage[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(decoder.decode(base64ToBytes(trimmed)));
    return Array.isArray(parsed) ? (parsed as SignalMessage[]) : [];
  } catch {
    return [];
  }
}

export interface RtcTransportOptions {
  readonly selfId: string;
  /** 对端标识，消息回调里的 `from` 用它 */
  readonly peerId: string;
  readonly signaling: ManualSignaling;
  /** 主动建通道的一方传 false（impolite），另一方传 true */
  readonly polite: boolean;
  /** 本端信令标签：多访客时宿主为每个 peer 建一条传输并带上标签；单访客省略 */
  readonly tag?: string;
  readonly config?: RTCConfiguration;
  readonly log?: (line: string) => void;
  /** live 通道背压阈值（字节），默认 256KiB；测试可注入更小值 */
  readonly liveBackpressureBytes?: number;
  /** 通道未开通时的本地队列容量（字节），默认 1MiB */
  readonly channelCapacityBytes?: number;
}

export interface RtcState {
  readonly signaling: RTCSignalingState;
  readonly connection: RTCPeerConnectionState;
  readonly channel: 'new' | 'connecting' | 'open' | 'closed';
}

export class RtcTransport implements NetTransport {
  readonly selfId: string;
  private readonly peerId: string;
  private readonly polite: boolean;
  private readonly tag: string | undefined;
  private readonly log: ((line: string) => void) | undefined;
  private readonly signalingChannel: ManualSignaling;
  private readonly pc: RTCPeerConnection;
  private dcReliable: RTCDataChannel | null = null;
  private dcLive: RTCDataChannel | null = null;
  private handler: MessageHandler | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  private closed = false;
  /** 早到候选：远端描述尚未就位时先存着，描述就绪后补投（人工搬运常见乱序） */
  private pendingCandidates: RTCIceCandidateInit[] = [];
  /** reliable 队列：未开通时缓存；开通后 FIFO 补发。 */
  private readonly reliableQueue: ChannelQueue;
  /** live 队列：只在通道未开通时缓存；背压时直接丢最新帧。 */
  private readonly liveQueue: ChannelQueue;
  private readonly liveBackpressureBytes: number;
  private readonly reassemble: (data: Uint8Array) => void;

  constructor(opts: RtcTransportOptions) {
    this.selfId = opts.selfId;
    this.peerId = opts.peerId;
    this.polite = opts.polite;
    this.tag = opts.tag;
    this.log = opts.log;
    this.signalingChannel = opts.signaling;
    this.pc = new RTCPeerConnection(opts.config);
    this.liveBackpressureBytes = opts.liveBackpressureBytes ?? DEFAULT_LIVE_BACKPRESSURE_BYTES;
    const capacity = Math.max(0, opts.channelCapacityBytes ?? 1024 * 1024);
    this.reliableQueue = new ChannelQueue({
      capacityBytes: capacity,
      dropOnBackpressure: false,
    });
    this.liveQueue = new ChannelQueue({
      capacityBytes: capacity,
      backpressureBytes: this.liveBackpressureBytes,
      dropOnBackpressure: true,
    });
    this.reassemble = createReassembler((frame) => this.handler?.(this.peerId, frame));

    if (opts.polite) {
      this.pc.ondatachannel = (e) => this.attach(e.channel);
    } else {
      // 主动方创建两条通道：可靠有序 + 实时无序。
      //
      // **创建顺序是跨版本契约的一部分**：旧版 polite 端（main）的 attach 是
      // 无条件 `this.dc = dc`，只保留最后 attach 的那条作为发送通道。因此必须
      // 先建 live、后建 edits，让旧访客最终落在可靠有序通道上；否则它的
      // HELLO / CLIENT_EDIT / PROGRESS 全走不可靠通道，丢包即无法加入或追不上水位。
      // 本端两条通道按 label 分派，顺序对自身无影响。
      this.attach(this.pc.createDataChannel(LIVE_CHANNEL_LABEL, { ordered: false, maxRetransmits: 0 }), 'live');
      this.attach(this.pc.createDataChannel(RELIABLE_CHANNEL_LABEL, { ordered: true }), 'reliable');
    }

    this.pc.onnegotiationneeded = () => void this.onNegotiationNeeded();
    this.pc.onicecandidate = (e) => {
      // 已连通后候选再无意义：不再入队，免得信令文本无限变长
      if (e.candidate && this.pc.connectionState !== 'connected') {
        this.pushSignal({ candidate: e.candidate.toJSON() });
      }
    };
    this.signalingChannel.onMessage((m) => void this.applySignal(m));
  }

  private attach(dc: RTCDataChannel, channel?: NetChannel): void {
    const target: NetChannel = channel ?? (dc.label === LIVE_CHANNEL_LABEL ? 'live' : 'reliable');
    if (target === 'live') this.dcLive = dc;
    else this.dcReliable = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this.emitLog(`${target === 'live' ? '实时' : '可靠'}通道已打开`);
      this.flush(target);
    };
    dc.onbufferedamountlow = () => {
      if (target === 'live') this.flush('live');
    };
    dc.onclose = () => this.emitLog(`${target === 'live' ? '实时' : '可靠'}通道已关闭`);
    dc.onerror = () => this.emitLog(`${target === 'live' ? '实时' : '可靠'}通道出错`);
    dc.onmessage = (e) => {
      const raw = e.data;
      const data = typeof raw === 'string' ? encoder.encode(raw) : new Uint8Array(raw);
      this.reassemble(data);
    };
  }

  private async onNegotiationNeeded(): Promise<void> {
    if (this.closed) return;
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription();
      const desc = this.pc.localDescription;
      if (desc) this.pushSignal({ description: desc.toJSON() });
    } catch (err) {
      this.emitLog(`发起协商失败：${String(err)}`);
    } finally {
      this.makingOffer = false;
    }
  }

  /** 本机产生的信令统一出口：带上本端标签，供多访客宿主按 peer 路由。 */
  private pushSignal(msg: SignalMessage): void {
    this.signalingChannel.produce(this.tag ? { ...msg, peer: this.tag } : msg);
  }

  private async applySignal(msg: SignalMessage): Promise<void> {
    if (this.closed) return;
    const desc = msg.description;
    if (!desc) {
      if (msg.candidate) {
        // 还没有远端描述时 addIceCandidate 必然抛错且候选永久丢失；手工搬运
        // （复制粘贴 / 二维码）天然可能乱序，先缓存、描述就绪后补投。
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(msg.candidate);
          return;
        }
        try {
          await this.pc.addIceCandidate(msg.candidate);
        } catch (err) {
          if (!this.ignoreOffer) this.emitLog(`添加 ICE 候选失败：${String(err)}`);
        }
      }
      return;
    }

    // 重复投递幂等（人工搬运信令必然发生，累积串每轮整包互投）：
    // - answer 只在 have-local-offer 下有意义；再收说明上一轮已接受，直接忽略；
    // - 同一个 offer 已设为远端描述后再收一次（含重协商前的旧串），也直接忽略。
    // 不拦的话 setRemoteDescription 会抛 wrong state 并刷「处理远端描述失败」日志。
    if (desc.type === 'answer' && this.pc.signalingState !== 'have-local-offer') return;
    if (desc.type === 'offer' && this.pc.remoteDescription?.sdp === desc.sdp) return;

    try {
      const collision = desc.type === 'offer' && (this.pc.signalingState !== 'stable' || this.makingOffer);
      this.ignoreOffer = !this.polite && collision;
      if (this.ignoreOffer) return;
      if (collision) await this.pc.setLocalDescription({ type: 'rollback' });

      await this.pc.setRemoteDescription(desc);
      await this.flushCandidates();
      if (desc.type === 'offer') {
        await this.pc.setLocalDescription();
        const answer = this.pc.localDescription;
        if (answer) this.pushSignal({ description: answer.toJSON() });
      }
    } catch (err) {
      this.emitLog(`处理远端描述失败：${String(err)}`);
    }
  }

  /** 远端描述就位后补投乱序到达的候选；失败仅记日志（ICE 会自行补齐） */
  private async flushCandidates(): Promise<void> {
    if (this.pendingCandidates.length === 0) return;
    const pending = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const c of pending) {
      try {
        await this.pc.addIceCandidate(c);
      } catch (err) {
        this.emitLog(`补投 ICE 候选失败：${String(err)}`);
      }
    }
  }

  send(data: Uint8Array): void {
    this.sendOn('reliable', data);
  }

  sendOn(channel: NetChannel, data: Uint8Array): void {
    if (this.closed) return;
    let target = channel;
    // 旧端没有 live 通道（或当前尚未到达）：退回可靠，保证位置仍可达。
    if (target === 'live' && !this.dcLive) target = 'reliable';
    // 需要分片的大帧必须走有序通道，否则块序无保障。
    if (target === 'live' && needsChunking(data)) target = 'reliable';
    const dc = target === 'live' ? this.dcLive : this.dcReliable;
    const queue = target === 'live' ? this.liveQueue : this.reliableQueue;
    const ready = !!dc && dc.readyState === 'open';
    const result = queue.push(data, ready, dc?.bufferedAmount ?? 0);
    if (result === 'sent') {
      this.write(dc as RTCDataChannel, data);
    } else if (result === 'dropped') {
      this.emitLog(`${target === 'live' ? '实时' : '可靠'}通道背压，丢弃一帧`);
    }
    // queued：等 onopen / bufferedamountlow 再冲刷
  }

  sendTo(peerId: string, data: Uint8Array): void {
    // 每条 RTC 传输只连接一个对端；id 不匹配时不能把拒绝帧误发给其他人。
    if (peerId === this.peerId) this.send(data);
  }

  private write(dc: RTCDataChannel, data: Uint8Array): void {
    for (const chunk of needsChunking(data) ? splitFrame(data) : [data]) {
      // DOM lib 的 send 只接受 ArrayBuffer-backed 视图；本模块的帧都源自 ArrayBuffer。
      // 用 Parameters 取 send 的实参类型，避免写死 TS 5.7+ 才支持的 Uint8Array<ArrayBuffer> 泛型。
      dc.send(chunk as unknown as Parameters<RTCDataChannel['send']>[0]);
    }
  }

  /** 冲刷某条通道的本地积压；live 遇背压就把剩余帧留在队列里。 */
  private flush(channel: NetChannel): void {
    const dc = channel === 'live' ? this.dcLive : this.dcReliable;
    if (!dc || dc.readyState !== 'open') return;
    const queue = channel === 'live' ? this.liveQueue : this.reliableQueue;
    const frames = queue.release();
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (channel === 'live' && dc.bufferedAmount >= this.liveBackpressureBytes) {
        // 队列已清空，按原顺序重新入队，保持 FIFO。
        queue.requeue(frames.slice(i));
        return;
      }
      this.write(dc, frame);
    }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  state(): RtcState {
    const states = [this.dcReliable?.readyState, this.dcLive?.readyState];
    let channel: RtcState['channel'] = 'new';
    if (states.some((s) => s === 'open')) channel = 'open';
    else if (states.some((s) => s === 'connecting')) channel = 'connecting';
    else if (states.some((s) => s === 'closed')) channel = 'closed';
    return {
      signaling: this.pc.signalingState,
      connection: this.pc.connectionState,
      channel,
    };
  }

  stats(): TransportStats {
    return {
      queuedFrames: this.reliableQueue.queuedFrames + this.liveQueue.queuedFrames,
      queuedBytes: this.reliableQueue.queuedBytes + this.liveQueue.queuedBytes,
      droppedFrames: this.reliableQueue.droppedFrames + this.liveQueue.droppedFrames,
      droppedBytes: this.reliableQueue.droppedBytes + this.liveQueue.droppedBytes,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.dcReliable?.close();
    this.dcLive?.close();
    this.reliableQueue.clear();
    this.liveQueue.clear();
    this.pc.close();
  }

  private emitLog(line: string): void {
    this.log?.(`[${this.selfId}] ${line}`);
  }
}
