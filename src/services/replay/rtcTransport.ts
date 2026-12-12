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
import type { MessageHandler, NetTransport } from './transport';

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

/** 通道未开通时最多缓存的出站字节；超出后丢弃最旧的并记日志 */
const MAX_BUFFERED_BYTES = 1024 * 1024;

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
  private dc: RTCDataChannel | null = null;
  private handler: MessageHandler | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  private closed = false;
  /** 通道未开通时的出站队列：链路层缓冲，开通后 FIFO 补发 */
  private outbound: Uint8Array[] = [];
  private bufferedBytes = 0;
  private readonly reassemble: (data: Uint8Array) => void;

  constructor(opts: RtcTransportOptions) {
    this.selfId = opts.selfId;
    this.peerId = opts.peerId;
    this.polite = opts.polite;
    this.tag = opts.tag;
    this.log = opts.log;
    this.signalingChannel = opts.signaling;
    this.pc = new RTCPeerConnection(opts.config);
    this.reassemble = createReassembler((frame) => this.handler?.(this.peerId, frame));

    if (opts.polite) {
      this.pc.ondatachannel = (e) => this.attach(e.channel);
    } else {
      this.attach(this.pc.createDataChannel('edits', { ordered: true }));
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

  private attach(dc: RTCDataChannel): void {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this.emitLog('数据通道已打开');
      this.flushOutbound();
    };
    dc.onclose = () => this.emitLog('数据通道已关闭');
    dc.onerror = () => this.emitLog('数据通道出错');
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
        try {
          await this.pc.addIceCandidate(msg.candidate);
        } catch (err) {
          if (!this.ignoreOffer) this.emitLog(`添加 ICE 候选失败：${String(err)}`);
        }
      }
      return;
    }

    try {
      const collision = desc.type === 'offer' && (this.pc.signalingState !== 'stable' || this.makingOffer);
      this.ignoreOffer = !this.polite && collision;
      if (this.ignoreOffer) return;
      if (collision) await this.pc.setLocalDescription({ type: 'rollback' });

      await this.pc.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        await this.pc.setLocalDescription();
        const answer = this.pc.localDescription;
        if (answer) this.pushSignal({ description: answer.toJSON() });
      }
    } catch (err) {
      this.emitLog(`处理远端描述失败：${String(err)}`);
    }
  }

  send(data: Uint8Array): void {
    if (this.closed) return;
    if (!this.dc || this.dc.readyState !== 'open') {
      this.buffer(data);
      return;
    }
    for (const chunk of needsChunking(data) ? splitFrame(data) : [data]) {
      // DOM lib 的 send 只接受 ArrayBuffer-backed 视图；本模块的帧都源自 ArrayBuffer
      this.dc.send(chunk as Uint8Array<ArrayBuffer>);
    }
  }

  sendTo(peerId: string, data: Uint8Array): void {
    // 每条 RTC 传输只连接一个对端；id 不匹配时不能把拒绝帧误发给其他人。
    if (peerId === this.peerId) this.send(data);
  }

  private buffer(data: Uint8Array): void {
    const copy = data.slice();
    this.outbound.push(copy);
    this.bufferedBytes += copy.length;
    while (this.bufferedBytes > MAX_BUFFERED_BYTES && this.outbound.length > 1) {
      const dropped = this.outbound.shift();
      if (dropped) this.bufferedBytes -= dropped.length;
      this.emitLog('出站缓冲溢出，丢弃最旧消息');
    }
  }

  private flushOutbound(): void {
    const queue = this.outbound;
    this.outbound = [];
    this.bufferedBytes = 0;
    for (const msg of queue) this.send(msg);
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  state(): RtcState {
    return {
      signaling: this.pc.signalingState,
      connection: this.pc.connectionState,
      channel: this.dc ? (this.dc.readyState as RtcState['channel']) : 'new',
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.dc?.close();
    this.pc.close();
  }

  private emitLog(line: string): void {
    this.log?.(`[${this.selfId}] ${line}`);
  }
}
