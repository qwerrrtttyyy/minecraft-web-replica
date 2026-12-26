/**
 * 多访客「独乐不如众乐」回归（Vitest，内存回环 + 假传输，不依赖 WebRTC）。
 * 运行：npx vitest run test/multiplayer-room.test.ts
 *
 * 覆盖 PR-1 的新增面：
 *  - 宿主侧聚合传输 `HostTransport`（每对端一条通道 / 广播 / 定向 / 掉线检出）
 *  - 房间成员名单与 MEMBERS 快照（宿主维护、全房间广播）
 *  - per-peer 水位与补发归属（互不拖累）
 *  - 满房定向拒收、掉线清理
 *  - 协议 v4 的 MEMBERS / ROOM_CLOSED 帧
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_PEER, HostTransport } from '../src/services/replay/hostTransport';
import { MultiplayerLink } from '../src/services/replay/linkup';
import {
  decodeMembersMessage,
  decodeMessage,
  encodeMembersMessage,
  encodeMessage,
  MESSAGE_TYPE,
} from '../src/services/replay/protocol';
import { decodeSignals, encodeSignals, type ManualSignaling } from '../src/services/replay/rtcTransport';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

const STONE = 1;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makeStubWorld() {
  const cells = new Map<string, number>();
  const world = {
    applyRemoteEdit(k: string, id: number) {
      if (cells.get(k) === id) return false;
      cells.set(k, id);
      return true;
    },
  };
  return { world, cells };
}

/** 可注入的假 peer 传输 */
class FakePeer implements NetTransport {
  readonly sent: Uint8Array[] = [];
  private handler: MessageHandler | null = null;
  closed = false;

  constructor(readonly selfId: string) {}

  send(data: Uint8Array): void {
    this.sent.push(data.slice());
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** 测试可调：模拟某条通道仍在其握手中途 */
  channelOverride: 'open' | 'connecting' | 'closed' | null = null;

  state() {
    const channel = (this.channelOverride ?? (this.closed ? 'closed' : 'open')) as 'open' | 'connecting' | 'closed';
    return {
      signaling: 'stable',
      connection: channel === 'closed' ? 'closed' : 'connected',
      channel,
    };
  }

  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }
}

describe('HostTransport（宿主多对端聚合）', () => {
  it('addPeer 幂等，send 是广播，sendTo 只投目标', () => {
    const a = new FakePeer('a');
    const b = new FakePeer('b');
    const ht = new HostTransport({
      createPeerTransport: (peerId) => (peerId === 'a' ? a : b),
    });
    ht.addPeer('a');
    ht.addPeer('b');
    ht.addPeer('a'); // 重复建立不得新增
    expect(ht.size).toBe(2);

    const frame = new Uint8Array([1, 2, 3]);
    ht.send(frame);
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(1);

    ht.sendTo('b', frame);
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(2);

    ht.close();
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(true);
  });

  it('onMessage 把来源标注成具体 peerId', () => {
    const a = new FakePeer('a');
    const b = new FakePeer('b');
    const ht = new HostTransport({ createPeerTransport: (id) => (id === 'a' ? a : b) });
    ht.addPeer('a');
    ht.addPeer('b');
    const seen: string[] = [];
    ht.onMessage((from) => seen.push(from));
    a.receive('a', new Uint8Array([9]));
    b.receive('b', new Uint8Array([9]));
    expect(seen).toEqual(['a', 'b']);
  });

  it('pollDeadPeers 只报已关闭的对端；空房间不误报', () => {
    const a = new FakePeer('a');
    const ht = new HostTransport({ createPeerTransport: () => a });
    expect(ht.pollDeadPeers()).toEqual([]);
    ht.addPeer('a');
    expect(ht.pollDeadPeers()).toEqual([]);
    a.close();
    expect(ht.pollDeadPeers()).toEqual(['a']);
  });

  it('state 聚合：有 open 即 open，全关即 closed', () => {
    const a = new FakePeer('a');
    const ht = new HostTransport({ createPeerTransport: () => a });
    expect(ht.state().channel).toBe('new');
    ht.addPeer('a');
    expect(ht.state().channel).toBe('open');
    a.close();
    expect(ht.state().channel).toBe('closed');
  });

  it('drainSignals 汇总各 peer 新产生的信令（消息自带标签）', () => {
    const channels: ManualSignaling[] = [];
    const a = new FakePeer('a');
    const b = new FakePeer('b');
    const ht = new HostTransport({
      createPeerTransport: (id, sig) => {
        channels.push(sig);
        return id === 'a' ? a : b;
      },
    });
    ht.addPeer('a');
    ht.addPeer('b');
    expect(ht.drainSignals()).toHaveLength(0);

    channels[0].produce({ description: { type: 'offer', sdp: 'v=0' } });
    channels[1].produce({ candidate: { candidate: 'candidate:1 1 UDP 1 x' } });
    const out = ht.drainSignals();
    expect(out).toHaveLength(2);
    expect(out.map((m) => m.description?.type ?? 'candidate').sort()).toEqual(['candidate', 'offer']);
    expect(ht.drainSignals()).toHaveLength(0); // 取完即清空
  });
});

describe('房间成员与多访客会话', () => {
  it('两名访客加入后互相可见，并都收到成员快照', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    const host = new HostSession({ transport: hostT });

    const a = makeStubWorld();
    const b = makeStubWorld();
    const g1 = new GuestSession({ transport: peers[0], world: a.world, name: '甲' });
    const g2 = new GuestSession({ transport: peers[1], world: b.world, name: '乙' });
    g1.start();
    g2.start();
    await tick();

    expect(host.memberList.map((m) => m.id).sort()).toEqual(['g1', 'g2']);
    expect(g1.memberList.map((m) => m.id).sort()).toEqual(['g1', 'g2']);
    expect(g2.memberList.map((m) => m.id).sort()).toEqual(['g1', 'g2']);
  });

  it('满房后新访客被定向拒收，不影响已在房间的访客', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    const host = new HostSession({ transport: hostT, capacity: 1 });

    const g1 = new GuestSession({ transport: peers[0], world: makeStubWorld().world });
    const g2 = new GuestSession({ transport: peers[1], world: makeStubWorld().world });
    g1.start();
    await tick();
    expect(host.memberList).toHaveLength(1);

    g2.start(); // 已满：应收到 ROOM_CLOSED
    await tick();
    expect(g2.isClosed).toBe(true);
    expect(g1.isClosed).toBe(false);
    expect(host.memberList.map((m) => m.id)).toEqual(['g1']);
  });

  it('dropPeer 移出名单并广播最新快照', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    const host = new HostSession({ transport: hostT });
    const g1 = new GuestSession({ transport: peers[0], world: makeStubWorld().world });
    const g2 = new GuestSession({ transport: peers[1], world: makeStubWorld().world });
    g1.start();
    g2.start();
    await tick();

    host.dropPeer('g1');
    await tick();
    expect(host.memberList.map((m) => m.id)).toEqual(['g2']);
    expect(g2.memberList.map((m) => m.id)).toEqual(['g2']);
  });

  it('per-peer 补发：掉队者的缺口不会污染已追平的访客', async () => {
    const bus = new LoopbackBus({ lossRate: 1 }); // 先全丢，模拟链路瘫痪
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    const host = new HostSession({ transport: hostT });
    const a = makeStubWorld();
    const b = makeStubWorld();
    const g1 = new GuestSession({ transport: peers[0], world: a.world });
    const g2 = new GuestSession({ transport: peers[1], world: b.world });
    g1.start();
    g2.start();
    await tick();

    host.publish('1,40,1', STONE, 'persist');
    host.publish('2,41,2', STONE, 'persist');
    await tick();
    expect(a.cells.size).toBe(0);
    expect(b.cells.size).toBe(0);

    bus.lossRate = 0; // 链路恢复
    g1.tick(); // 上报 have=0 → 只补给它
    g2.tick(); // 同样上报 have=0（也没收到）
    await tick();
    expect(a.cells.get('1,40,1')).toBe(STONE);
    expect(a.cells.get('2,41,2')).toBe(STONE);
    expect(b.cells.get('1,40,1')).toBe(STONE);
    expect(b.cells.get('2,41,2')).toBe(STONE);
  });
});

describe('协议 v4 房间帧', () => {
  it('MEMBERS 快照可往返', () => {
    const members = [
      { id: 'g1', name: '甲' },
      { id: 'g2', name: '乙' },
    ];
    const decoded = decodeMembersMessage(decodeMessage(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, members))!);
    expect(decoded).toEqual(members);
  });

  it('坏 body / 非数组一律拒绝', () => {
    expect(
      decodeMembersMessage(decodeMessage(encodeMessage(MESSAGE_TYPE.MEMBERS, new TextEncoder().encode('{oops')))!),
    ).toBeNull();
    expect(
      decodeMembersMessage(decodeMessage(encodeMessage(MESSAGE_TYPE.MEMBERS, new TextEncoder().encode('{"a":1}')))!),
    ).toBeNull();
  });

  it('ROOM_CLOSED 是空 body 控制帧', () => {
    const msg = decodeMessage(encodeMessage(MESSAGE_TYPE.ROOM_CLOSED));
    expect(msg?.type).toBe(MESSAGE_TYPE.ROOM_CLOSED);
    expect(msg?.body).toHaveLength(0);
  });
});

describe('多访客信令分桶（MultiplayerLink）', () => {
  function createHarness() {
    const peers = new Map<string, FakePeer>();
    const sigs = new Map<string, ManualSignaling>();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      transportFactory: (_selfId, _polite, peerId, signaling) => {
        const id = peerId ?? DEFAULT_PEER;
        if (signaling) sigs.set(id, signaling);
        let p = peers.get(id);
        if (!p) {
          p = new FakePeer(id);
          peers.set(id, p);
        }
        return p;
      },
    });
    return { link, peers, sigs };
  }

  it('code(peerId) 只取该 peer 的待发信令，汇总则包含全部', () => {
    const { link, sigs } = createHarness();
    link.hostRoom(makeStubWorld().world);
    link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'v=0' }, peer: 'g1' }]));
    expect(sigs.has('g1')).toBe(true);

    // 真实路径下标签由 RtcTransport 注入；测试直喂 ManualSignaling，需自带
    sigs.get(DEFAULT_PEER)!.produce({ description: { type: 'offer', sdp: 'a' } });
    sigs.get('g1')!.produce({ candidate: { candidate: 'candidate:1 1 UDP 1 x' }, peer: 'g1' });
    link.tick();

    const onlyDefault = decodeSignals(link.code(DEFAULT_PEER));
    expect(onlyDefault).toHaveLength(1);
    const onlyG1 = decodeSignals(link.code('g1'));
    expect(onlyG1).toHaveLength(1);
    expect(decodeSignals(link.code())).toHaveLength(2);
    link.dispose();
  });

  it('清空历史信令逐 peer 判断：A 已连通不影响 B 握手中的候选', () => {
    const { link, peers, sigs } = createHarness();
    link.hostRoom(makeStubWorld().world);
    link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'v=0' }, peer: 'g1' }]));

    // g1 通道 open、默认 peer 仍在 connecting
    peers.get('g1')!.channelOverride = 'open';
    peers.get(DEFAULT_PEER)!.channelOverride = 'connecting';
    sigs.get('g1')!.produce({ description: { type: 'answer', sdp: 'b' }, peer: 'g1' });
    sigs.get(DEFAULT_PEER)!.produce({ description: { type: 'offer', sdp: 'c' } });
    link.pump();

    expect(decodeSignals(link.code('g1'))).toHaveLength(0); // 已连通 → 清空
    expect(decodeSignals(link.code(DEFAULT_PEER))).toHaveLength(1); // 握手中 → 保留
    link.dispose();
  });

  it('命名 peer 的举手占位：建链但不计投递，默认通道随之退役', () => {
    const { link, peers } = createHarness();
    link.hostRoom(makeStubWorld().world);
    expect(link.status().peers).toContain(DEFAULT_PEER); // 开房预建，等旧访客
    // 真实 RTC 下未握手完成的默认通道停在 connecting；夹具默认 open 会命中
    // 「旧访客优先」分支，这里显式置为握手中
    peers.get(DEFAULT_PEER)!.channelOverride = 'connecting';

    const delivered = link.submitCode(encodeSignals([{ peer: 'g1' }]));
    expect(delivered).toBe(0); // 占位没有 SDP / ICE，不算投递
    expect(link.status().peers).toEqual(['g1']); // 空跑的默认通道已被回收
    expect(peers.get('g1')).toBeDefined();
    link.dispose();
  });

  it('默认通道仍开放时，举手不拆它（旧访客优先）', () => {
    const { link, peers } = createHarness();
    link.hostRoom(makeStubWorld().world);
    peers.get(DEFAULT_PEER)!.channelOverride = 'open';
    link.submitCode(encodeSignals([{ peer: 'g1' }]));
    expect(link.status().peers).toContain(DEFAULT_PEER);
    expect(link.status().peers).toContain('g1');
    link.dispose();
  });

  it('先收带标签 SDP、后收占位：命名通道已建也仍执行退役', () => {
    const { link, peers } = createHarness();
    link.hostRoom(makeStubWorld().world);
    peers.get(DEFAULT_PEER)!.channelOverride = 'connecting';
    // 直发标签 SDP 时走的是 addPeer 分支，绕过了 adoptNamedPeer
    link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'a' }, peer: 'g1' }]));
    expect(link.status().peers).toContain('g1');
    link.submitCode(encodeSignals([{ peer: 'g1' }]));
    expect(link.status().peers).toEqual(['g1']); // 僵尸默认通道不得残留
    link.dispose();
  });

  it('旧访客用过默认通道后，举手不再拆它', () => {
    const { link, peers } = createHarness();
    link.hostRoom(makeStubWorld().world);
    peers.get(DEFAULT_PEER)!.channelOverride = 'connecting';
    // 无标签 SDP 只可能来自旧协议访客
    link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'a' } }]));
    link.submitCode(encodeSignals([{ peer: 'g1' }]));
    expect(link.status().peers).toContain(DEFAULT_PEER);
    expect(link.status().peers).toContain('g1');
    link.dispose();
  });

  it('掉线清理后，该 peer 的待发桶不得再进聚合串', () => {
    const { link, peers, sigs } = createHarness();
    link.hostRoom(makeStubWorld().world);
    link.submitCode(encodeSignals([{ peer: 'g1' }]));
    peers.get('g1')!.channelOverride = 'connecting';
    sigs.get('g1')!.produce({ candidate: { candidate: 'candidate:g1' }, peer: 'g1' });
    link.tick();
    expect(decodeSignals(link.code())).toHaveLength(1);

    peers.get('g1')!.channelOverride = 'closed';
    link.pump(); // pollDeadPeers → removePeer + produced.delete
    expect(decodeSignals(link.code())).toHaveLength(0);
    link.dispose();
  });
});

describe('多访客编排（MultiplayerLink 信令路由）', () => {
  it('按 peer 标签建立新通道，并把信令投递进去', () => {
    const peers = new Map<string, FakePeer>();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      transportFactory: (_selfId, _polite, peerId) => {
        const id = peerId ?? DEFAULT_PEER;
        let p = peers.get(id);
        if (!p) {
          p = new FakePeer(id);
          peers.set(id, p);
        }
        return p;
      },
    });
    const { world } = makeStubWorld();
    link.hostRoom(world);
    expect(link.status().peers).toContain(DEFAULT_PEER);

    const text = encodeSignals([{ description: { type: 'offer', sdp: 'v=0' }, peer: 'g1' }]);
    const delivered = link.submitCode(text);
    expect(delivered).toBe(1);
    expect(link.status().peers).toContain('g1');
    expect(link.isActive).toBe(true);

    link.dispose();
  });

  it('访客只接受发给自己的信令（无标签 offer 必须丢弃，否则往返错配）', () => {
    const t = new FakePeer('guest');
    const link = new MultiplayerLink({ pumpIntervalMs: 0, transportFactory: () => t });
    const { world } = makeStubWorld();
    link.joinRoom(world, '');
    const tag = link.selfId;

    // 举手已经入桶：只有信标，没有 SDP / ICE
    const raised = decodeSignals(link.code());
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ peer: tag });
    expect(raised[0].description).toBeUndefined();
    expect(raised[0].candidate).toBeUndefined();

    expect(link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'x' } }]))).toBe(0);
    expect(link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'y' }, peer: 'g-other' }]))).toBe(0);
    // 真实面板一次投递的是聚合串：无标签 offer + 他人标签 + 本端标签混在一起
    expect(
      link.submitCode(
        encodeSignals([
          { description: { type: 'offer', sdp: 'x' } },
          { description: { type: 'offer', sdp: 'y' }, peer: 'g-other' },
          { description: { type: 'offer', sdp: 'z' }, peer: tag },
        ]),
      ),
    ).toBe(1);

    link.dispose(); // 归还「停掉本地世界系统」的策略位
  });

  it('无标签信令归入默认通道（旧格式兼容）', () => {
    const peers = new Map<string, FakePeer>();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      transportFactory: (_selfId, _polite, peerId) => {
        const id = peerId ?? DEFAULT_PEER;
        let p = peers.get(id);
        if (!p) {
          p = new FakePeer(id);
          peers.set(id, p);
        }
        return p;
      },
    });
    link.hostRoom(makeStubWorld().world);
    const delivered = link.submitCode(encodeSignals([{ description: { type: 'offer', sdp: 'v=0' } }]));
    expect(delivered).toBe(1);
    expect(link.status().peers).toEqual([DEFAULT_PEER]);
    link.dispose();
  });
});
