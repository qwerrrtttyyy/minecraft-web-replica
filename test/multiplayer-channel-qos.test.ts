/**
 * MP-NG M1：出站双通道与背压回归（纯逻辑，不需要真实 WebRTC）。
 *
 * 锁定三件事：
 *  1. 分类路由：位置 / 实体走 live，编辑 / 补发 / 控制走 reliable；
 *  2. reliable 背压不丢帧，live 达到 bufferedAmount 阈值即丢最新帧并计数；
 *  3. 通道未开通时的本地队列 FIFO、容量溢出丢最旧、requeue 保序。
 */
import { describe, expect, it, vi } from 'vitest';

import { HostTransport } from '../src/services/replay/hostTransport';
import { OutboundBudget, outboundChannelOf } from '../src/services/replay/outboundBudget';
import { ChannelQueue } from '../src/services/replay/outboundChannel';
import {
  LIVE_CHANNEL_LABEL,
  ManualSignaling,
  RELIABLE_CHANNEL_LABEL,
  RtcTransport,
} from '../src/services/replay/rtcTransport';
import type { MessageHandler, NetChannel, NetTransport } from '../src/services/replay/transport';

const frame = (n: number): Uint8Array => new Uint8Array([n]);

describe('outboundChannelOf', () => {
  it('位置 / 实体走 live，其余走 reliable', () => {
    expect(outboundChannelOf('position')).toBe('live');
    expect(outboundChannelOf('entity')).toBe('live');
    expect(outboundChannelOf('critical')).toBe('reliable');
    expect(outboundChannelOf('resync')).toBe('reliable');
  });
});

describe('ChannelQueue', () => {
  it('live 在远端 bufferedAmount 达阈值时丢帧并计数', () => {
    const q = new ChannelQueue({
      capacityBytes: 1024,
      backpressureBytes: 64,
      dropOnBackpressure: true,
    });
    expect(q.push(frame(1), true, 63)).toBe('sent');
    expect(q.push(frame(2), true, 64)).toBe('dropped');
    expect(q.droppedFrames).toBe(1);
    expect(q.droppedBytes).toBe(1);
    expect(q.queuedFrames).toBe(0);
  });

  it('reliable 不受背压影响，照常发送', () => {
    const q = new ChannelQueue({ capacityBytes: 1024, dropOnBackpressure: false });
    expect(q.push(frame(1), true, 1_000_000)).toBe('sent');
    expect(q.droppedFrames).toBe(0);
  });

  it('未开通时入队，release 保持 FIFO', () => {
    const q = new ChannelQueue({ capacityBytes: 1024 });
    q.push(frame(1), false, 0);
    q.push(frame(2), false, 0);
    expect(q.queuedFrames).toBe(2);
    expect(q.queuedBytes).toBe(2);
    const out = q.release();
    expect(out.map((f) => f[0])).toEqual([1, 2]);
    expect(q.queuedFrames).toBe(0);
  });

  it('本地容量溢出丢最旧，保留新帧', () => {
    const q = new ChannelQueue({ capacityBytes: 3 });
    q.push(new Uint8Array([1, 1]), false, 0); // 2B
    q.push(new Uint8Array([2, 2]), false, 0); // 4B > 3 -> 丢最旧
    expect(q.queuedFrames).toBe(1);
    expect(q.release()[0][0]).toBe(2);
    expect(q.droppedFrames).toBe(1);
  });

  it('requeue 按原顺序恢复', () => {
    const q = new ChannelQueue({ capacityBytes: 1024 });
    q.requeue([frame(1), frame(2), frame(3)]);
    expect(q.release().map((f) => f[0])).toEqual([1, 2, 3]);
  });
});

class RecordingTransport implements NetTransport {
  readonly selfId = 'stub';
  readonly sent: { channel: NetChannel; data: Uint8Array }[] = [];
  private handler: MessageHandler | null = null;

  send(data: Uint8Array): void {
    this.sent.push({ channel: 'reliable', data });
  }

  sendOn(channel: NetChannel, data: Uint8Array): void {
    this.sent.push({ channel, data });
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  emit(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }

  close(): void {}
}

describe('HostTransport 分类投递', () => {
  it('位置广播走 live，补发走 reliable（定向）', () => {
    const t = new RecordingTransport();
    const host = new HostTransport({
      createPeerTransport: () => t,
      budget: new OutboundBudget(),
      slowPeers: () => new Set<string>(),
    });
    host.addPeer('guest');
    host.sendOut(frame(7), 'position');
    host.sendOutTo('guest', frame(8), 'resync');
    expect(t.sent).toEqual([
      { channel: 'live', data: frame(7) },
      { channel: 'reliable', data: frame(8) },
    ]);
  });

  it('无 sendOn 的传输退回可靠通道', () => {
    const t = new RecordingTransport();
    // sendOn 定义在原型上；置空自有属性才能模拟「旧传输未实现」
    (t as unknown as { sendOn?: unknown }).sendOn = undefined;
    const host = new HostTransport({
      createPeerTransport: () => t,
      budget: new OutboundBudget(),
      slowPeers: () => new Set<string>(),
    });
    host.addPeer('guest');
    host.sendOut(frame(9), 'entity');
    expect(t.sent).toEqual([{ channel: 'reliable', data: frame(9) }]);
  });
});

describe('RtcTransport 双通道创建契约（跨版本）', () => {
  it('主动方先建 live 后建 edits，且按标签分派发送', () => {
    class FakeDataChannel {
      binaryType = '';
      readyState: string = 'connecting';
      bufferedAmount = 0;
      readonly sent: Uint8Array[] = [];
      onopen: (() => void) | null = null;
      onbufferedamountlow: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((e: { data: unknown }) => void) | null = null;

      constructor(
        readonly label: string,
        readonly opts: { ordered?: boolean; maxRetransmits?: number },
      ) {}

      send(data: Uint8Array): void {
        this.sent.push(data.slice());
      }

      close(): void {
        this.readyState = 'closed';
      }
    }

    class FakePeerConnection {
      static last: FakePeerConnection | null = null;
      signalingState = 'stable';
      connectionState = 'new';
      localDescription: unknown = null;
      ondatachannel: ((e: { channel: FakeDataChannel }) => void) | null = null;
      onnegotiationneeded: (() => void) | null = null;
      onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
      readonly created: FakeDataChannel[] = [];

      constructor() {
        FakePeerConnection.last = this;
      }

      createDataChannel(label: string, opts: { ordered?: boolean; maxRetransmits?: number }): FakeDataChannel {
        const dc = new FakeDataChannel(label, opts);
        this.created.push(dc);
        return dc;
      }

      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(): Promise<void> {}
      async addIceCandidate(): Promise<void> {}
      close(): void {}
    }

    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    try {
      const transport = new RtcTransport({
        selfId: 'host',
        peerId: 'guest',
        signaling: new ManualSignaling(),
        polite: false,
      });
      const pc = FakePeerConnection.last!;
      expect(pc.created.map((dc) => dc.label)).toEqual([LIVE_CHANNEL_LABEL, RELIABLE_CHANNEL_LABEL]);
      expect(pc.created[0].opts).toEqual({ ordered: false, maxRetransmits: 0 });
      expect(pc.created[1].opts).toEqual({ ordered: true });

      const [liveDc, reliableDc] = pc.created;
      for (const dc of pc.created) dc.readyState = 'open';
      liveDc.onopen?.();
      reliableDc.onopen?.();

      transport.send(frame(7));
      expect(reliableDc.sent).toEqual([frame(7)]);
      expect(liveDc.sent).toEqual([]);

      transport.sendOn('live', frame(8));
      expect(liveDc.sent).toEqual([frame(8)]);
      expect(reliableDc.sent).toEqual([frame(7)]);

      transport.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('polite 端不创建通道，只挂 ondatachannel', () => {
    class FakeDataChannel {
      label = '';
      binaryType = '';
      readyState = 'connecting';
      bufferedAmount = 0;
      sent: Uint8Array[] = [];
      onopen: unknown = null;
      onbufferedamountlow: unknown = null;
      onclose: unknown = null;
      onerror: unknown = null;
      onmessage: unknown = null;
      send(): void {}
      close(): void {}
    }
    class FakePeerConnection {
      static last: FakePeerConnection | null = null;
      signalingState = 'stable';
      connectionState = 'new';
      localDescription: unknown = null;
      ondatachannel: ((e: { channel: FakeDataChannel }) => void) | null = null;
      onnegotiationneeded: unknown = null;
      onicecandidate: unknown = null;
      created: unknown[] = [];
      constructor() {
        FakePeerConnection.last = this;
      }
      createDataChannel(label: string): FakeDataChannel {
        const dc = new FakeDataChannel();
        dc.label = label;
        this.created.push(dc);
        return dc;
      }
      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(): Promise<void> {}
      async addIceCandidate(): Promise<void> {}
      close(): void {}
    }

    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    try {
      const transport = new RtcTransport({
        selfId: 'guest',
        peerId: 'host',
        signaling: new ManualSignaling(),
        polite: true,
      });
      const pc = FakePeerConnection.last!;
      expect(pc.created).toHaveLength(0);
      expect(pc.ondatachannel).not.toBeNull();
      transport.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('早到的 ICE 候选先缓存，远端描述就位后补投（手工搬运乱序不丢）', async () => {
    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    class FakePeerConnection {
      static last: FakePeerConnection | null = null;
      signalingState = 'stable';
      connectionState = 'new';
      remoteDescription: unknown = null;
      readonly adds: unknown[] = [];
      ondatachannel: ((e: { channel: unknown }) => void) | null = null;
      onnegotiationneeded: (() => void) | null = null;
      onicecandidate: ((e: { candidate: unknown }) => void) | null = null;

      constructor() {
        FakePeerConnection.last = this;
      }

      createDataChannel(): unknown {
        return null;
      }

      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(desc: unknown): Promise<void> {
        this.remoteDescription = desc;
      }
      async addIceCandidate(c: unknown): Promise<void> {
        this.adds.push(c);
      }
      close(): void {}
    }
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    try {
      const signaling = new ManualSignaling();
      new RtcTransport({ selfId: 'guest', peerId: 'host', signaling, polite: true });
      const pc = FakePeerConnection.last!;

      // 先来候选：remoteDescription 还是 null，不得直接 add（必抛且丢失）
      signaling.deliverRemote({ candidate: { candidate: 'candidate:early' } });
      await tick();
      expect(pc.adds).toHaveLength(0);

      // offer 到达：setRemoteDescription 之后应补投那条早到候选
      signaling.deliverRemote({ description: { type: 'offer', sdp: 'v=0' } });
      await tick();
      expect(pc.remoteDescription).not.toBeNull();
      expect(pc.adds).toEqual([{ candidate: 'candidate:early' }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('重复投递的 answer 直接忽略（不 setRemoteDescription、不刷错误日志）', async () => {
    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const logs: string[] = [];
    class FakePeerConnection {
      static last: FakePeerConnection | null = null;
      // 本端已接受过 answer：再次收到说明操作员重复粘贴
      signalingState = 'stable';
      connectionState = 'new';
      remoteDescription: unknown = { type: 'offer', sdp: 'v=0' };
      srdCalls = 0;
      ondatachannel: unknown = null;
      onnegotiationneeded: unknown = null;
      onicecandidate: unknown = null;

      constructor() {
        FakePeerConnection.last = this;
      }

      createDataChannel(): unknown {
        return null;
      }

      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(): Promise<void> {
        this.srdCalls++;
      }
      async addIceCandidate(): Promise<void> {}
      close(): void {}
    }
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    try {
      const signaling = new ManualSignaling();
      const transport = new RtcTransport({
        selfId: 'host',
        peerId: 'guest',
        signaling,
        polite: true,
        log: (line) => logs.push(line),
      });
      const pc = FakePeerConnection.last!;
      signaling.deliverRemote({ description: { type: 'answer', sdp: 'v=0' } });
      await tick();
      expect(pc.srdCalls).toBe(0);
      expect(logs.some((l) => l.includes('处理远端描述失败'))).toBe(false);
      transport.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('重复投递的同一份 offer 直接忽略（不再回 answer）', async () => {
    const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    class FakePeerConnection {
      static last: FakePeerConnection | null = null;
      signalingState = 'stable';
      connectionState = 'new';
      remoteDescription: unknown = { type: 'offer', sdp: 'v=0' };
      srdCalls = 0;
      localDescription: unknown = null;
      ondatachannel: unknown = null;
      onnegotiationneeded: unknown = null;
      onicecandidate: unknown = null;

      constructor() {
        FakePeerConnection.last = this;
      }

      createDataChannel(): unknown {
        return null;
      }

      async setLocalDescription(): Promise<void> {
        this.localDescription = { type: 'answer', sdp: 'v=0' };
      }
      async setRemoteDescription(): Promise<void> {
        this.srdCalls++;
      }
      async addIceCandidate(): Promise<void> {}
      close(): void {}
    }
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    try {
      const signaling = new ManualSignaling();
      const transport = new RtcTransport({ selfId: 'host', peerId: 'g1', signaling, polite: true });
      const pc = FakePeerConnection.last!;
      signaling.deliverRemote({ description: { type: 'offer', sdp: 'v=0' } });
      await tick();
      expect(pc.srdCalls).toBe(0);
      expect(signaling.drain()).toEqual([]);
      transport.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
