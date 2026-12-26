import { describe, expect, it } from 'vitest';
import { HostTransport } from '../src/services/replay/hostTransport';
import { OutboundBudget } from '../src/services/replay/outboundBudget';
import { encodePositionsMessage } from '../src/services/replay/position';
import { encodeControl, encodeMessage, MESSAGE_TYPE, PROGRESS_BODY } from '../src/services/replay/protocol';
import { HostSession, SLOW_LAG_EDITS } from '../src/services/replay/session';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';

/** 只记录收到字节的假传输 */
class SinkTransport implements NetTransport {
  readonly selfId: string;
  readonly sent: Uint8Array[] = [];
  constructor(selfId: string) {
    this.selfId = selfId;
  }
  send(data: Uint8Array): void {
    this.sent.push(data);
  }
  onMessage(_handler: MessageHandler): void {}
  close(): void {}
}

describe('出站预算（OutboundBudget）', () => {
  it('critical 永远放行且不占配额', () => {
    const t = 0;
    const b = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 10, now: () => t });
    expect(b.charge('a', 9999, 'critical')).toBe(true);
    expect(b.charge('a', 9, 'position')).toBe(true);
    expect(b.charge('a', 1, 'position')).toBe(true); // 正好用满
    expect(b.charge('a', 1, 'position')).toBe(false); // 超限丢弃
    expect(b.stats().drops.position).toBe(1);
    expect(b.stats().droppedBytes).toBe(1);
  });

  it('窗口滚动后恢复放行；各 peer 独立计量', () => {
    let t = 0;
    const b = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 10, now: () => t });
    expect(b.charge('a', 10, 'entity')).toBe(true);
    expect(b.charge('b', 10, 'entity')).toBe(true); // 不同 peer 互不占用
    expect(b.charge('a', 1, 'entity')).toBe(false);

    t = 1000; // 新窗口
    expect(b.charge('a', 10, 'entity')).toBe(true);
    expect(b.stats().trackedPeers).toBe(2);
  });

  it('maxBytesPerWindow<=0 时关闭限制（只计数）', () => {
    const t = 0;
    const b = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 0, now: () => t });
    for (let i = 0; i < 100; i++) expect(b.charge('a', 100, 'position')).toBe(true);
    expect(b.stats().drops.position).toBe(0);
    expect(b.stats().sentBytes).toBe(10_000);
  });

  it('forget 清理 peer 窗口（防 Map 随历史 peer 增长）', () => {
    const t = 0;
    const b = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 10, now: () => t });
    b.charge('a', 1, 'entity');
    b.charge('b', 1, 'entity');
    expect(b.stats().trackedPeers).toBe(2);
    b.forget('a');
    expect(b.stats().trackedPeers).toBe(1);
    expect(b.charge('a', 10, 'entity')).toBe(true); // 清理后重新计窗
  });
});

describe('宿主聚合传输分类发送（HostTransport.sendOut）', () => {
  const setup = (opts: { budget?: OutboundBudget; slow?: ReadonlySet<string> } = {}) => {
    const sinks = new Map<string, SinkTransport>();
    const ht = new HostTransport({
      createPeerTransport: (peerId) => {
        const s = new SinkTransport(peerId);
        sinks.set(peerId, s);
        return s;
      },
      budget: opts.budget,
      slowPeers: opts.slow ? () => opts.slow! : undefined,
    });
    ht.addPeer('guest');
    ht.addPeer('a');
    return { ht, sinks };
  };

  it('未配置预算与慢 peer 时退化为全量广播（旧行为）', () => {
    const { ht, sinks } = setup();
    const frame = new Uint8Array([1, 2, 3]);
    ht.sendOut(frame, 'position');
    expect(sinks.get('guest')!.sent).toHaveLength(1);
    expect(sinks.get('a')!.sent).toHaveLength(1);
  });

  it('超预算的位置帧被丢弃，critical 仍然送达', () => {
    const budget = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 4, now: () => 0 });
    const { ht, sinks } = setup({ budget });
    const big = new Uint8Array([1, 2, 3, 4, 5]); // 5B > 4B 上限
    ht.sendOut(big, 'position');
    expect(sinks.get('guest')!.sent).toHaveLength(0);
    expect(sinks.get('a')!.sent).toHaveLength(0);

    ht.send(big); // critical 路径不受预算约束
    expect(sinks.get('guest')!.sent).toHaveLength(1);
    expect(sinks.get('a')!.sent).toHaveLength(1);
    expect(ht.outboundStats()?.drops.position).toBe(2); // 两个 peer 各记一次
  });

  it('慢 peer 只收关键帧（位置 / 实体都跳过）', () => {
    const { ht, sinks } = setup({ slow: new Set(['a']) });
    ht.sendOut(new Uint8Array([1]), 'position');
    ht.sendOut(new Uint8Array([2]), 'entity');
    expect(sinks.get('a')!.sent).toHaveLength(0);
    expect(sinks.get('guest')!.sent).toHaveLength(2);

    ht.send(new Uint8Array([3]));
    expect(sinks.get('a')!.sent).toHaveLength(1); // 关键帧仍定向到它
  });

  it('慢 peer 的定向补发不被降级拦截（resync 豁免，防追不上水位死锁）', () => {
    // 新加入者 reported=0，编辑数超阈值即判慢；若连 resync 也拦掉就永远追不上
    const budget = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 1024, now: () => 0 });
    const { ht, sinks } = setup({ budget, slow: new Set(['a']) });
    ht.sendOutTo('a', new Uint8Array([9]), 'resync');
    expect(sinks.get('a')!.sent).toHaveLength(1); // 权威补发必须到达
    ht.sendOutTo('a', new Uint8Array([8]), 'entity'); // 非关键仍被降级
    expect(sinks.get('a')!.sent).toHaveLength(1);
    ht.sendOutTo('a', new Uint8Array([7, 7, 7, 7, 7, 7, 7, 7, 7, 7]), 'position'); // 同上
    expect(sinks.get('a')!.sent).toHaveLength(1);
  });

  it('定向补发只给指定 peer 记账；removePeer 后预算跟踪同步收缩', () => {
    const budget = new OutboundBudget({ windowMs: 1000, maxBytesPerWindow: 10, now: () => 0 });
    const { ht, sinks } = setup({ budget });
    ht.sendOutTo('guest', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 'resync');
    expect(sinks.get('guest')!.sent).toHaveLength(1);
    ht.sendOutTo('guest', new Uint8Array([1]), 'resync'); // 已用满 → 丢弃
    expect(sinks.get('guest')!.sent).toHaveLength(1);

    ht.sendOutTo('a', new Uint8Array([1]), 'resync');
    expect(ht.outboundStats()?.trackedPeers).toBe(2);
    ht.removePeer('a');
    expect(ht.outboundStats()?.trackedPeers).toBe(1);
  });
});

/** 会话层分类捕获：记录 (cls, peerId) 而不实际投递 */
class CapturingTransport implements NetTransport {
  readonly selfId = 'host';
  readonly sent: Uint8Array[] = [];
  handler: MessageHandler | null = null;
  send(data: Uint8Array): void {
    this.sent.push(data);
  }
  sendTo(peerId: string, data: Uint8Array): void {
    this.sentTo.push({ peerId, data });
  }
  readonly sentTo: Array<{ peerId: string; data: Uint8Array }> = [];
  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }
  close(): void {}
}

describe('宿主会话分类出口（HostSession.sendOut）', () => {
  it('位置发布与访客位置转发标记为 position', () => {
    const cap: Array<{ cls: string; peerId?: string }> = [];
    const session = new HostSession({
      transport: new CapturingTransport(),
      sendOut: (_d, cls, peerId) => cap.push({ cls, peerId }),
    });
    session.publishPosition({ x: 1, y: 64, z: 2, yaw: 0, pitch: 0, moving: false });
    expect(cap[0].cls).toBe('position');

    // 模拟访客上报 CLIENT_POSITION：宿主重封转发也应是 position
    const guestPos = { id: 'g-1', x: 1, y: 64, z: 2, yaw: 0, pitch: 0, moving: false };
    const clientFrame = encodePositionsMessage(MESSAGE_TYPE.CLIENT_POSITION, [guestPos])!;
    const transport = new CapturingTransport();
    const session2 = new HostSession({
      transport,
      sendOut: (_d, cls, peerId) => cap.push({ cls, peerId }),
    });
    transport.handler?.('g-1', encodeMessage(MESSAGE_TYPE.CLIENT_POSITION, clientFrame.slice(8)));
    expect(cap.at(-1)!.cls).toBe('position');
    session.close();
    session2.close();
  });

  it('历史补发标记为 resync 且携带目标 peerId', () => {
    const cap: Array<{ cls: string; peerId?: string }> = [];
    const transport = new CapturingTransport();
    const session = new HostSession({
      transport,
      sendOut: (_d, cls, peerId) => cap.push({ cls, peerId }),
    });
    // 访客进入 → 水位 0；宿主推进超过一条编辑 → PROGRESS 触发补发
    transport.handler?.('x', encodeControl(MESSAGE_TYPE.HELLO, { name: 'x' }));
    session.publish('1,64,1', 1, 'persist');
    session.publish('2,64,2', 1, 'persist');
    transport.handler?.('x', encodeControl(MESSAGE_TYPE.PROGRESS, PROGRESS_BODY(0)));

    const resync = cap.filter((c) => c.cls === 'resync');
    expect(resync.length).toBe(1);
    expect(resync[0].peerId).toBe('x');
    session.close();
  });

  it('slowPeers：水位落后超过阈值的 peer 命中，追平后离开', () => {
    const transport = new CapturingTransport();
    const session = new HostSession({ transport });
    transport.handler?.('slow', encodeControl(MESSAGE_TYPE.HELLO, { name: 'slow' }));
    transport.handler?.('ok', encodeControl(MESSAGE_TYPE.HELLO, { name: 'ok' }));

    for (let i = 0; i < SLOW_LAG_EDITS + 10; i++) session.publish(`${i},64,1`, 1, 'persist');
    expect(session.head).toBe(SLOW_LAG_EDITS + 10);
    expect([...session.slowPeers()]).toEqual(['slow', 'ok']); // 两者都还是 0（按 HELLO 顺序）

    transport.handler?.('ok', encodeControl(MESSAGE_TYPE.PROGRESS, PROGRESS_BODY(session.head)));
    expect([...session.slowPeers()]).toEqual(['slow']);
    session.close();
  });
});

describe('内存核对（PR-4 Step 2）', () => {
  it('编辑史单份：访客数量不影响 bufferedEdits', () => {
    const transport = new CapturingTransport();
    const session = new HostSession({ transport, capacity: 8 });
    for (const id of ['a', 'b', 'c', 'd']) {
      transport.handler?.(id, encodeControl(MESSAGE_TYPE.HELLO, { name: id }));
    }
    for (let i = 0; i < 500; i++) session.publish(`${i % 20},64,${i % 19}`, 1, 'persist');
    const withFour = session.bufferedEdits;

    const solo = new HostSession({ transport: new CapturingTransport(), capacity: 8 });
    transport.handler?.('z', encodeControl(MESSAGE_TYPE.HELLO, { name: 'z' }));
    for (let i = 0; i < 500; i++) solo.publish(`${i % 20},64,${i % 19}`, 1, 'persist');
    // 同一份编辑史（每格最后一次写入）：人数不改变条目量级
    expect(Math.abs(solo.bufferedEdits - withFour)).toBeLessThanOrEqual(4);
    session.close();
    solo.close();
  });
});
