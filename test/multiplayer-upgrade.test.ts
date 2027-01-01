/**
 * 联机体系升级 v10 回归（Vitest + jsdom）：
 *  - 协议 v10：CHAT / RESUME / RESUME_OK 编解码、成员在线态、文本清洗
 *  - 会话续传：断线保留座位 → 同 clientId 续传 → 按水位补发缺口 → 宽限期到期除名
 *  - 房间聊天：宿主权威身份重写、限流、本地聊天史去重
 *  - 连接治理：链路泵检测断线 / 心跳超时 / 座位过期；访客 resumeRoom 重连
 *  - 面板：聊天发送 / 重连按钮 / 重连中成员展示
 */

// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vitest } from 'vitest';

import { NetRegistry } from '../src/services/net/NetRegistry';
import { type LinkWorld, MultiplayerLink } from '../src/services/replay/linkup';
import {
  CHAT_MAX_LENGTH,
  decodeChat,
  decodeMembersMessage,
  decodeMessage,
  decodeResume,
  decodeResumeOk,
  encodeChatMessage,
  encodeControl,
  encodeMembersMessage,
  encodeMessage,
  encodeResumeMessage,
  encodeResumeOkMessage,
  HELLO_BODY,
  MESSAGE_TYPE,
  PROTOCOL_VERSION,
  sanitizeChatText,
} from '../src/services/replay/protocol';
import { GuestSession, HostSession } from '../src/services/replay/session';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';
import { MultiplayerPanel } from '../src/ui/multiplayerPanel';

const STONE = 1;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function stubWorld() {
  const cells = new Map<string, number>();
  const world: LinkWorld = {
    applyRemoteEdit(k, id) {
      if (cells.get(k) === id) return false;
      cells.set(k, id);
      return true;
    },
  };
  return { world, cells };
}

/** 可主动开关的假传输：记录出站帧，测试可注入入站帧并模拟断线 */
class SwitchTransport implements NetTransport {
  readonly sent: Uint8Array[] = [];
  private handler: MessageHandler | null = null;
  closed = false;
  channel: 'open' | 'connecting' | 'closed' = 'open';

  constructor(readonly selfId: string) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    this.sent.push(data.slice());
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
    this.channel = 'closed';
  }

  state() {
    return {
      signaling: this.channel === 'open' ? 'stable' : 'new',
      connection: this.channel === 'open' ? 'connected' : this.channel === 'closed' ? 'closed' : 'checking',
      channel: this.channel,
    };
  }

  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }

  framesOf(type: number): Uint8Array[] {
    return this.sent.filter((f) => decodeMessage(f)?.type === type);
  }
}

/** 宿主侧单通道传输：把 send 广播到当前访客端点，把访客帧按 peerId 上抛 */
class HostSideTransport implements NetTransport {
  readonly selfId = 'host';
  private handler: MessageHandler | null = null;
  private guest: { peerId: string; ep: SwitchTransport } | null = null;

  attachGuest(peerId: string, ep: SwitchTransport): void {
    this.guest = { peerId, ep };
    ep.onMessage((_from, data) => {
      // 访客 → 宿主：from 为该访客的 peerId
      this.handler?.(peerId, data);
    });
    // 拦截访客 send：把出站帧转投宿主（SwitchTransport 自身记录 sent 便于断言）
    const originalSend = ep.send.bind(ep);
    ep.send = (data: Uint8Array): void => {
      if (ep.closed) return;
      originalSend(data);
      queueMicrotask(() => {
        if (!ep.closed) this.handler?.(peerId, data.slice());
      });
    };
  }

  send(data: Uint8Array): void {
    const g = this.guest;
    if (!g || g.ep.closed) return;
    const payload = data.slice();
    queueMicrotask(() => {
      if (!g.ep.closed) g.ep.receive('host', payload);
    });
  }

  sendTo(peerId: string, data: Uint8Array): void {
    if (this.guest?.peerId === peerId) this.send(data);
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.guest?.ep.close();
  }
}

/** 两个 MultiplayerLink 经注册表直连（类似既有 combat 测试的 Endpoint 对） */
class PairEndpoint implements NetTransport {
  readonly sent: Uint8Array[] = [];
  private handler: MessageHandler | null = null;
  closed = false;

  constructor(
    readonly selfId: string,
    private readonly deliverTo: (from: string, data: Uint8Array) => void,
  ) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    this.sent.push(data.slice());
    this.deliverTo(this.selfId, data);
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }
}

function makeLinks(extra: Record<string, unknown> = {}) {
  let hostEp: PairEndpoint | null = null;
  let guestEp: PairEndpoint | null = null;
  hostEp = new PairEndpoint('host', (from, data) => queueMicrotask(() => guestEp?.receive(from, data)));
  guestEp = new PairEndpoint('guest', (from, data) => queueMicrotask(() => hostEp?.receive(from, data)));
  const registry = new NetRegistry();
  registry.registerTransport('test:pair', (req) => (req.selfId === 'host' ? hostEp! : guestEp!));
  const opts = {
    registry,
    transport: 'test:pair',
    pumpIntervalMs: 0,
    positionIntervalMs: 0,
    playerStateIntervalMs: 0,
    ...extra,
  };
  return { host: new MultiplayerLink(opts), guest: new MultiplayerLink(opts) };
}

describe('协议 v10（CHAT / RESUME / 成员在线态）', () => {
  it('信封版本为 10', () => {
    expect(PROTOCOL_VERSION).toBe(10);
  });

  it('CHAT 编解码：控制字符清洗 / 空白折叠 / 超长截断 / 坏包拒绝', () => {
    expect(sanitizeChatText('  你好\n\t世界  ')).toBe('你好 世界');
    expect(sanitizeChatText('a'.repeat(CHAT_MAX_LENGTH + 50))).toHaveLength(CHAT_MAX_LENGTH);
    expect(sanitizeChatText('   ')).toBe('');
    expect(sanitizeChatText(123)).toBe('');

    const msg = decodeMessage(
      encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'g1', name: '小明', text: ' 嗨\n', mid: 'g1:1' }),
    );
    expect(msg?.type).toBe(MESSAGE_TYPE.CHAT);
    expect(decodeChat(msg!)).toEqual({ id: 'g1', name: '小明', text: '嗨', mid: 'g1:1' });

    const empty = decodeMessage(encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'g1', name: '小明', text: '   ' }));
    expect(decodeChat(empty!)).toBeNull();
    const bad = decodeMessage(encodeMessage(MESSAGE_TYPE.CHAT, new TextEncoder().encode('{oops')));
    expect(decodeChat(bad!)).toBeNull();
    const noId = decodeMessage(encodeChatMessage(MESSAGE_TYPE.CHAT, { name: '小明', text: '嗨' } as never));
    expect(decodeChat(noId!)).toBeNull();
  });

  it('RESUME / RESUME_OK 往返与非法字段拒绝', () => {
    const resume = decodeMessage(
      encodeResumeMessage(MESSAGE_TYPE.RESUME, {
        clientId: 'c-1',
        name: '小明',
        have: 12,
        world: { seed: 7, type: 'infinite' },
      }),
    );
    expect(resume?.type).toBe(MESSAGE_TYPE.RESUME);
    expect(decodeResume(resume!)).toEqual({
      clientId: 'c-1',
      name: '小明',
      have: 12,
      world: { seed: 7, type: 'infinite' },
    });
    expect(
      decodeResume(decodeMessage(encodeControl(MESSAGE_TYPE.RESUME, { clientId: '', name: 'x', have: 0 }))!),
    ).toBeNull();
    expect(
      decodeResume(decodeMessage(encodeControl(MESSAGE_TYPE.RESUME, { clientId: 'c', name: 'x', have: 1.5 }))!),
    ).toBeNull();
    expect(
      decodeResume(decodeMessage(encodeControl(MESSAGE_TYPE.RESUME, { clientId: 'c', name: 'x', have: -1 }))!),
    ).toBeNull();

    const ok = decodeMessage(
      encodeResumeOkMessage(MESSAGE_TYPE.RESUME_OK, {
        hostSeq: 9,
        resumed: true,
        peerId: 'g1',
        world: { seed: 7, type: 'infinite' },
      }),
    );
    expect(ok?.type).toBe(MESSAGE_TYPE.RESUME_OK);
    expect(decodeResumeOk(ok!)).toEqual({
      hostSeq: 9,
      resumed: true,
      peerId: 'g1',
      world: { seed: 7, type: 'infinite' },
    });
    expect(
      decodeResumeOk(
        decodeMessage(encodeControl(MESSAGE_TYPE.RESUME_OK, { hostSeq: 1, resumed: 'yes', peerId: 'g' }))!,
      ),
    ).toBeNull();
    expect(
      decodeResumeOk(
        decodeMessage(encodeControl(MESSAGE_TYPE.RESUME_OK, { hostSeq: 'x', resumed: true, peerId: 'g' }))!,
      ),
    ).toBeNull();
  });

  it('MEMBERS 可带 connected 在线态，旧格式缺省仍可解码', () => {
    const withStatus = [
      { id: 'g1', name: '甲', connected: true },
      { id: 'g2', name: '乙', connected: false, muted: true },
    ];
    const decoded = decodeMembersMessage(decodeMessage(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, withStatus))!);
    expect(decoded).toEqual(withStatus);

    const legacy = [{ id: 'g1', name: '甲' }];
    const decodedLegacy = decodeMembersMessage(decodeMessage(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, legacy))!);
    expect(decodedLegacy).toEqual(legacy);
    expect('connected' in decodedLegacy![0]).toBe(false);
  });
});

describe('会话续传（断线保留座位 + 水位续传）', () => {
  it('断线保留座位，同 clientId 续传只补缺口并恢复在线态；宽限期到期后除名', async () => {
    let clock = 0;
    const hostSide = new HostSideTransport();
    const host = new HostSession({
      transport: hostSide,
      hostName: '房主',
      resumeGraceMs: 1000,
      peerTimeoutMs: 0,
      now: () => clock,
    });

    const world = stubWorld();
    const ep1 = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep1);
    const resumedEvents: boolean[] = [];
    const g1 = new GuestSession({
      transport: ep1,
      world: world.world,
      peerId: 'g1',
      clientId: 'client-1',
      name: '小明',
      onResumed: (b) => resumedEvents.push(b.resumed),
    });
    g1.start();
    await tick();
    expect(host.memberList).toEqual([{ id: 'g1', name: '小明', connected: true }]);

    host.publish('1,40,1', STONE, 'persist');
    host.publish('2,40,2', STONE, 'persist');
    host.publish('3,40,3', STONE, 'persist');
    await tick();
    expect(world.cells.size).toBe(3);
    expect(g1.resumePoint).toBe(3);

    // 断线：传输关闭 → 宿主 suspendPeer 保留座位
    ep1.close();
    expect(host.suspendPeer('g1')).toBe(true);
    expect(host.memberList).toEqual([{ id: 'g1', name: '小明', connected: false }]);
    expect(host.reconnectingPeers).toEqual(['g1']);
    expect(host.suspendPeer('g1')).toBe(false); // 幂等

    // 断线期间宿主继续产生编辑 #4
    host.publish('4,40,4', STONE, 'persist');
    await tick();
    expect(world.cells.size).toBe(3);

    // 重连：同一 peerId / clientId，携带 have=3 发起 RESUME
    const ep2 = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep2);
    const g2 = new GuestSession({
      transport: ep2,
      world: world.world,
      peerId: 'g1',
      clientId: 'client-1',
      name: '小明',
      onResumed: (b) => resumedEvents.push(b.resumed),
    });
    expect(g2.resume(g1.resumePoint)).toBe(3);
    await tick();
    expect(g2.resumedInfo?.resumed).toBe(true);
    expect(g2.resumedInfo?.hostSeq).toBe(4);
    expect(resumedEvents).toEqual([true]);
    expect(world.cells.get('4,40,4')).toBe(STONE);
    expect(g2.resumePoint).toBe(4);
    expect(host.memberList).toEqual([{ id: 'g1', name: '小明', connected: true }]);
    expect(host.reconnectingPeers).toEqual([]);

    // 再次断线，推进时钟过宽限期 → 座位过期除名
    ep2.close();
    host.suspendPeer('g1');
    clock += 1001;
    expect(host.expireSeats()).toEqual(['g1']);
    expect(host.memberList).toEqual([]);
    expect(host.reconnectingPeers).toEqual([]);

    // 过期后仍可用同一 clientId 续传：按新座位接入（resumed=false），水位从 have 续上
    const ep3 = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep3);
    const g3 = new GuestSession({
      transport: ep3,
      world: world.world,
      peerId: 'g1',
      clientId: 'client-1',
      name: '小明',
      onResumed: (b) => resumedEvents.push(b.resumed),
    });
    g3.resume(4);
    await tick();
    expect(g3.resumedInfo?.resumed).toBe(false);
    expect(g3.resumedInfo?.hostSeq).toBe(4);
    expect(resumedEvents).toEqual([true, false]);
    expect(host.memberList).toEqual([{ id: 'g1', name: '小明', connected: true }]);
  });

  it('同一 clientId 换 peerId 续传：座位键迁移，旧身份不残留', async () => {
    const hostSide = new HostSideTransport();
    const host = new HostSession({ transport: hostSide, peerTimeoutMs: 0, resumeGraceMs: 5000 });
    const epOld = new SwitchTransport('old');
    hostSide.attachGuest('old', epOld);
    const gOld = new GuestSession({
      transport: epOld,
      world: stubWorld().world,
      peerId: 'old',
      clientId: 'c-9',
      name: '甲',
    });
    gOld.start();
    await tick();
    expect(host.memberList.map((m) => m.id)).toEqual(['old']);

    host.suspendPeer('old');
    const migrated: [string, string][] = [];
    // 新会话用新 peerId 但同 clientId
    const host2Side = new HostSideTransport();
    const host2 = new HostSession({
      transport: host2Side,
      peerTimeoutMs: 0,
      onPeerMigrated: (a, b) => migrated.push([a, b]),
    });
    const epA = new SwitchTransport('a');
    host2Side.attachGuest('a', epA);
    const ga = new GuestSession({ transport: epA, world: stubWorld().world, peerId: 'a', clientId: 'c-7', name: '乙' });
    ga.start();
    await tick();
    host2.suspendPeer('a');
    const epB = new SwitchTransport('b');
    host2Side.attachGuest('b', epB);
    const gb = new GuestSession({ transport: epB, world: stubWorld().world, peerId: 'b', clientId: 'c-7', name: '乙' });
    gb.resume(0);
    await tick();
    expect(migrated).toEqual([['a', 'b']]);
    expect(host2.memberList).toEqual([{ id: 'b', name: '乙', connected: true }]);
    void host;
  });

  it('RESUME 世界身份不一致被拒（BYE）且不登记座位', async () => {
    const hostSide = new HostSideTransport();
    const host = new HostSession({
      transport: hostSide,
      world: { generator: { seed: 1 }, planet: { descriptor: { type: 'infinite' } } },
    });
    const ep = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep);
    const guest = new GuestSession({
      transport: ep,
      world: { ...stubWorld().world, generator: { seed: 2 }, planet: { descriptor: { type: 'infinite' } } },
      peerId: 'g1',
      clientId: 'c-x',
      name: '陌生',
    });
    guest.resume(0);
    await tick();
    expect(host.memberList).toEqual([]);
    expect(guest.isClosed).toBe(true);
  });
});

describe('房间聊天（宿主权威身份 + 限流 + 本地聊天史）', () => {
  it('会话层：访客消息经宿主改写身份广播、限流生效、宿主消息直发', async () => {
    let clock = 0;
    const bus = (await import('../src/services/replay/transport')).LoopbackBus;
    const { host: hostT, peers } = new bus().star('host', ['g1']);
    const hostSeen: { id: string; name: string; text: string }[] = [];
    const guestSeen: { id: string; name: string; text: string }[] = [];
    const host = new HostSession({
      transport: hostT,
      hostName: '房主',
      chatMinIntervalMs: 100,
      now: () => clock,
      onChat: (m) => hostSeen.push({ id: m.id, name: m.name, text: m.text }),
    });
    const guest = new GuestSession({
      transport: peers[0],
      world: stubWorld().world,
      peerId: 'g1',
      name: '小明',
      onChat: (m) => guestSeen.push({ id: m.id, name: m.name, text: m.text }),
    });
    guest.start();
    await tick();

    // 宿主权威重写：即使访客自报假 id/name，广播里也是成员表身份
    const forged = encodeMessage(
      MESSAGE_TYPE.CHAT,
      new TextEncoder().encode(JSON.stringify({ id: 'host', name: '房主', text: '  你好\n世界  ' })),
    );
    peers[0].send(forged);
    await tick();
    expect(hostSeen).toEqual([{ id: 'g1', name: '小明', text: '你好 世界' }]);
    expect(guestSeen).toEqual([{ id: 'g1', name: '小明', text: '你好 世界' }]);

    // 同一时刻第二条被限流丢弃
    guest.sendChat('刷屏');
    await tick();
    expect(hostSeen).toHaveLength(1);
    expect(host.droppedChatCount).toBe(1);

    clock += 101;
    guest.sendChat('正常发言');
    await tick();
    expect(hostSeen).toHaveLength(2);
    expect(hostSeen[1].text).toBe('正常发言');

    const own = host.publishChatText('  大家好  ');
    await tick();
    expect(own).toMatchObject({ id: 'host', name: '房主', text: '大家好' });
    expect(guestSeen.at(-1)).toEqual({ id: 'host', name: '房主', text: '大家好' });
    expect(host.publishChatText('   ')).toBeNull();
  });

  it('链路层：双端聊天史同步、乐观回显按 mid 去重、宿主与访客互发', async () => {
    let clock = 0;
    const { host, guest } = makeLinks({ hostName: '房主', now: () => clock, chatMinIntervalMs: 100 });
    host.hostRoom(stubWorld().world, { name: '房主' });
    guest.joinRoom(stubWorld().world, '', { name: '小明' });
    await tick();

    const received: string[] = [];
    guest.onChat((m) => received.push(`${m.name}:${m.text}`));

    const optimistic = guest.sendChat('大家好呀');
    expect(optimistic).not.toBeNull();
    await tick();
    // 乐观回显 + 宿主回声按 mid 去重，只留一条
    expect(guest.getChatLog()).toHaveLength(1);
    const memberId = host.status().members[0]?.id ?? '';
    expect(memberId).not.toBe('');
    expect(guest.getChatLog()[0]).toMatchObject({ id: guest.selfId, name: '小明', text: '大家好呀' });
    expect(host.getChatLog()).toHaveLength(1);
    expect(host.getChatLog()[0]).toMatchObject({ id: memberId, name: '小明', text: '大家好呀' });
    expect(received).toEqual(['小明:大家好呀']);

    clock += 101;
    const hostMsg = host.sendChat('欢迎加入');
    expect(hostMsg).toMatchObject({ id: 'host', name: '房主', text: '欢迎加入' });
    await tick();
    expect(host.getChatLog()).toHaveLength(2);
    expect(guest.getChatLog()).toHaveLength(2);
    expect(guest.getChatLog()[1]).toMatchObject({ id: 'host', name: '房主', text: '欢迎加入' });

    // 空白文本不发送、不记史
    expect(guest.sendChat('   ')).toBeNull();
    expect(host.getChatLog()).toHaveLength(2);

    guest.dispose();
    host.dispose();
  });
});

describe('聊天历史回放与成员禁言（v10 续作）', () => {
  it('宿主保留最近聊天史，新成员加入 / 续传时回放；禁言成员发言被丢弃', async () => {
    const { LoopbackBus } = await import('../src/services/replay/transport');
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    let clock = 0;
    const host = new HostSession({
      transport: hostT,
      hostName: '房主',
      chatMinIntervalMs: 0,
      chatHistoryLimit: 10,
      now: () => clock,
      peerTimeoutMs: 0,
    });

    // g1 先加入并聊天
    const g1Seen: string[] = [];
    const g1 = new GuestSession({
      transport: peers[0],
      world: stubWorld().world,
      peerId: 'g1',
      clientId: 'c-1',
      name: '甲',
      onChat: (m) => g1Seen.push(`${m.name}:${m.text}`),
    });
    g1.start();
    await tick();
    clock += 1;
    g1.sendChat('第一条');
    await tick();
    clock += 1;
    host.publishChatText('房主公告');
    await tick();
    expect(g1Seen).toEqual(['甲:第一条', '房主:房主公告']);
    expect(host.chatLog.map((m) => m.text)).toEqual(['第一条', '房主公告']);

    // g2 后加入：WELCOME 后收到聊天史回放
    const g2Seen: { name: string; text: string; mid?: string }[] = [];
    const g2 = new GuestSession({
      transport: peers[1],
      world: stubWorld().world,
      peerId: 'g2',
      clientId: 'c-2',
      name: '乙',
      onChat: (m) => g2Seen.push({ name: m.name, text: m.text, ...(m.mid ? { mid: m.mid } : {}) }),
    });
    g2.start();
    await tick();
    expect(g2Seen.map((m) => `${m.name}:${m.text}`)).toEqual(['甲:第一条', '房主:房主公告']);
    expect(g2Seen.every((m) => typeof m.mid === 'string' && m.mid.length > 0)).toBe(true);

    // 聊天史环上限：超过 10 条只留最近 10 条
    for (let i = 0; i < 12; i++) {
      clock += 1;
      host.publishChatText(`公告 ${i}`);
    }
    expect(host.chatLog).toHaveLength(10);
    expect(host.chatLog[0].text).toBe('公告 2');

    // 禁言 g2：成员快照带 muted，g2 本端 sendChat 被拦；伪造直发帧也被宿主丢弃并计数
    expect(host.setMuted('g2', true)).toBe(true);
    await tick();
    expect(host.memberList.find((m) => m.id === 'g2')?.muted).toBe(true);
    expect(g2.muted).toBe(true);
    expect(g2.sendChat('我被禁言了')).toBeNull();
    const beforeDrop = host.droppedChatCount;
    peers[1].send(encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'g2', name: '乙', text: '绕过客户端', mid: 'x:1' }));
    await tick();
    expect(host.droppedChatCount).toBe(beforeDrop + 1);
    expect(g1Seen.some((line) => line.includes('绕过客户端'))).toBe(false); // 未被禁言消息污染

    // 解除禁言后可正常发言；非成员 / 不存在成员返回 false
    expect(host.setMuted('g2', false)).toBe(true);
    await tick();
    expect(g2.muted).toBe(false);
    clock += 1;
    expect(g2.sendChat('解禁了')).not.toBeNull();
    await tick();
    expect(g1Seen.at(-1)).toBe('乙:解禁了');
    expect(host.setMuted('nobody', true)).toBe(false);

    void host;
    void g1;
  });

  it('续传（RESUME）时聊天史再次回放，接收端按 mid 去重', async () => {
    const hostSide = new HostSideTransport();
    const h = new HostSession({ transport: hostSide, chatMinIntervalMs: 0, chatHistoryLimit: 5 });
    const ep1 = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep1);
    const seen1: { text: string; mid?: string }[] = [];
    const g1 = new GuestSession({
      transport: ep1,
      world: stubWorld().world,
      peerId: 'g1',
      clientId: 'c-9',
      name: '甲',
      onChat: (m) => seen1.push({ text: m.text, ...(m.mid ? { mid: m.mid } : {}) }),
    });
    g1.start();
    await tick();
    expect(h.publishChatText('历史一')?.text).toBe('历史一');
    await tick();
    expect(seen1).toHaveLength(1);

    // 断线保留座位 → 新通道同 clientId 续传
    ep1.close();
    h.suspendPeer('g1');
    const ep2 = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep2);
    const seen2: { text: string; mid?: string }[] = [];
    const g2 = new GuestSession({
      transport: ep2,
      world: stubWorld().world,
      peerId: 'g1',
      clientId: 'c-9',
      name: '甲',
      onChat: (m) => seen2.push({ text: m.text, ...(m.mid ? { mid: m.mid } : {}) }),
    });
    g2.resume(g1.resumePoint);
    await tick();
    expect(seen2.map((m) => m.text)).toEqual(['历史一']);
    // 同一 mid 与首次一致 → 链路层 chatLog 去重后不会出现重复消息
    expect(seen2[0].mid).toBe(seen1[0].mid);
  });

  it('链路层禁言：仅宿主可调用；status.members 带 muted，访客自禁言状态透出', async () => {
    const { host, guest } = makeLinks({ hostName: '房主', chatMinIntervalMs: 0 });
    host.hostRoom(stubWorld().world, { name: '房主' });
    guest.joinRoom(stubWorld().world, '', { name: '小明' });
    await tick();
    const memberId = host.status().members[0]?.id ?? '';
    expect(memberId).not.toBe('');

    // 权限边界：访客不能禁言任何人
    expect(guest.mutePeer(memberId, true)).toBe(false);
    expect(host.isPeerMuted(memberId)).toBe(false);

    expect(host.mutePeer(memberId, true)).toBe(true);
    expect(host.isPeerMuted(memberId)).toBe(true);
    await tick();
    expect(host.status().members[0]?.muted).toBe(true);
    // 访客侧成员表也收到 muted（测试假传输下成员 id 为 transport 来源 'guest'，与自报 peerId 不同）
    expect(guest.status().members.find((m) => m.id === memberId)?.muted).toBe(true);

    expect(host.mutePeer(memberId, false)).toBe(true);
    await tick();
    expect(host.status().members[0]?.muted).toBeUndefined();
    expect(guest.mutePeer('host')).toBe(false);
    guest.dispose();
    host.dispose();
  });

  it('失联判定热路径不逐帧读时钟：泵采样时才把帧活动折算成 lastHeard', async () => {
    const hostSide = new HostSideTransport();
    let clockCalls = 0;
    let now = 0;
    const host = new HostSession({
      transport: hostSide,
      peerTimeoutMs: 500,
      now: () => {
        clockCalls += 1;
        return now;
      },
    });
    const ep = new SwitchTransport('g1');
    hostSide.attachGuest('g1', ep);
    const g1 = new GuestSession({ transport: ep, world: stubWorld().world, peerId: 'g1', clientId: 'c-1', name: '甲' });
    g1.start();
    await tick();
    clockCalls = 0;

    // 连续 50 帧高频进度上报：不应触发任何时钟读取
    for (let i = 0; i < 50; i++) ep.send(encodeControl(MESSAGE_TYPE.PROGRESS, { have: 0 }));
    await tick();
    expect(clockCalls).toBe(0);

    // 泵在 t=100 采样：有帧活动 → lastHeard 记为 100，不超时
    now = 100;
    expect(host.pollTimeouts(now)).toEqual([]);
    // 之后完全静默：t=500 未超时（500-100=400 <= 500），t=601 超时（501 > 500）
    expect(host.pollTimeouts(500)).toEqual([]);
    expect(host.pollTimeouts(601)).toEqual(['g1']);
    void g1;
  });
});

describe('连接治理（链路泵：断线保留 / 心跳超时 / 座位过期 / 访客重连）', () => {
  it('断线保留座位、宽限期到期清空成员与表现表', async () => {
    let clock = 0;
    const peers = new Map<string, SwitchTransport>();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      peerTimeoutMs: 0,
      resumeGraceMs: 1000,
      now: () => clock,
      transportFactory: (_selfId, _polite, peerId) => {
        const id = peerId ?? 'guest';
        let p = peers.get(id);
        if (!p) {
          p = new SwitchTransport(id);
          peers.set(id, p);
        }
        return p;
      },
    });
    link.hostRoom(stubWorld().world);
    // 收一个举手占位建立命名 peer
    link.submitCode(
      // 延迟导入编码器避免顶部依赖膨胀
      (await import('../src/services/replay/rtcTransport')).encodeSignals([{ peer: 'g1' }]),
    );
    const peer = peers.get('g1')!;
    peer.receive('g1', encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('小明', undefined, 'c-1')));
    await tick();
    expect(link.status().members).toEqual([{ id: 'g1', name: '小明', connected: true }]);

    peer.channel = 'closed';
    link.pump();
    expect(link.status().members).toEqual([{ id: 'g1', name: '小明', connected: false }]);
    expect(link.status().reconnecting).toEqual(['g1']);

    clock += 1001;
    link.pump();
    expect(link.status().members).toEqual([]);
    expect(link.status().reconnecting).toEqual([]);
    link.dispose();
  });

  it('心跳超时：长时间无任何帧的成员进入重连宽限', async () => {
    let clock = 0;
    const peers = new Map<string, SwitchTransport>();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      peerTimeoutMs: 500,
      resumeGraceMs: 10_000,
      now: () => clock,
      transportFactory: (_selfId, _polite, peerId) => {
        const id = peerId ?? 'guest';
        let p = peers.get(id);
        if (!p) {
          p = new SwitchTransport(id);
          peers.set(id, p);
        }
        return p;
      },
    });
    link.hostRoom(stubWorld().world);
    link.submitCode((await import('../src/services/replay/rtcTransport')).encodeSignals([{ peer: 'g1' }]));
    const peer = peers.get('g1')!;
    peer.receive('g1', encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('小明')));
    await tick();
    expect(link.status().members[0].connected).toBe(true);

    clock += 501;
    link.pump();
    expect(link.status().members[0]).toMatchObject({ id: 'g1', connected: false });
    expect(link.status().reconnecting).toEqual(['g1']);
    // 通道已断开，不会重复触发
    link.pump();
    expect(link.status().reconnecting).toEqual(['g1']);
    link.dispose();
  });

  it('访客 resumeRoom：保留 clientId 与水位、重建会话并发送 RESUME，收到 RESUME_OK 后续传', async () => {
    const transports: SwitchTransport[] = [];
    const clock = 0;
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
      now: () => clock,
      transportFactory: () => {
        const t = new SwitchTransport('guest');
        transports.push(t);
        return t;
      },
    });
    const world = stubWorld();
    link.joinRoom(world.world, '', { name: '小明' });
    const first = transports[0]!;
    const stableId = link.selfId;
    const clientId = stableId;
    // 宿主发来编辑 #1，访客应用到水位 1
    const { encodeEditsMessage } = await import('../src/services/replay/protocol');
    first.receive(
      'host',
      encodeEditsMessage(MESSAGE_TYPE.EDIT, [{ seq: 1, k: '5,40,5', id: STONE, source: 'persist' }]),
    );
    expect(link.status().progress).toBe(1);

    const delivered = link.resumeRoom(world.world, '');
    expect(delivered).toBe(0);
    expect(link.role).toBe('guest');
    expect(link.selfId).toBe(stableId);
    expect(transports).toHaveLength(2);
    const second = transports[1]!;
    const resumeFrames = second.framesOf(MESSAGE_TYPE.RESUME);
    expect(resumeFrames).toHaveLength(1);
    const resumeBody = decodeResume(decodeMessage(resumeFrames[0])!);
    expect(resumeBody).toMatchObject({ clientId, name: '小明', have: 1 });
    // 重连重新举手：code() 里应带新的占位信令
    const { decodeSignals } = await import('../src/services/replay/rtcTransport');
    const raised = decodeSignals(link.code());
    expect(raised.some((m) => m.peer === stableId && !m.description && !m.candidate)).toBe(true);

    // 宿主回应 RESUME_OK + 缺失编辑 #2
    second.receive(
      'host',
      encodeResumeOkMessage(MESSAGE_TYPE.RESUME_OK, { hostSeq: 2, resumed: true, peerId: stableId }),
    );
    second.receive(
      'host',
      encodeEditsMessage(MESSAGE_TYPE.EDIT, [{ seq: 2, k: '6,40,6', id: STONE, source: 'persist' }]),
    );
    expect(link.status().resumed).toBe(true);
    expect(world.cells.get('6,40,6')).toBe(STONE);
    expect(link.status().progress).toBe(2);

    // 重连后本机编辑仍然经新会话提交
    world.world.editHook?.('7,40,7', STONE, 'persist');
    await Promise.resolve();
    expect(second.framesOf(MESSAGE_TYPE.CLIENT_EDIT)).toHaveLength(1);

    link.dispose();
    expect(link.isActive).toBe(false);
  });
});

describe('联机面板 v10（聊天与重连入口）', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    // jsdom 未实现 canvas 2D：让二维码探测直接降级，不打印未实现错误
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  });

  const makePanel = (link: MultiplayerLink, onReconnect?: () => void) => {
    const panel = new MultiplayerPanel({
      link,
      onHost: () => {},
      onJoin: () => 0,
      onDeliver: () => 0,
      onCopy: async () => {},
      onPaste: async () => null,
      ...(onReconnect ? { onReconnect } : {}),
    });
    document.body.append(panel.root);
    return panel;
  };

  it('开房后聊天输入可用，发送后聊天区出现消息；未开房时输入禁用', () => {
    const link = new MultiplayerLink({ pumpIntervalMs: 0, transportFactory: () => new SwitchTransport('host') });
    const panel = makePanel(link);
    const internals = panel as unknown as { refresh: () => void };
    internals.refresh();
    const input = document.querySelector<HTMLInputElement>('.mp-chat-input')!;
    expect(input.disabled).toBe(true);

    link.hostRoom(stubWorld().world, { name: '房主' });
    internals.refresh();
    expect(input.disabled).toBe(false);
    input.value = '测试聊天';
    document.querySelector<HTMLButtonElement>('.mp-chat-row button')!.click();
    expect(link.getChatLog()).toHaveLength(1);
    expect(document.querySelector('.mp-chat-log')?.textContent).toContain('房主：测试聊天');
    expect(input.value).toBe('');
    link.dispose();
  });

  it('被禁言的访客：聊天输入禁用并提示；成员行显示禁言标记', () => {
    const link = new MultiplayerLink({ pumpIntervalMs: 0, transportFactory: () => new SwitchTransport('guest') });
    const panel = makePanel(link);
    const internals = panel as unknown as { refresh: () => void };
    link.joinRoom(stubWorld().world, '', { name: '小明' });
    const original = link.status.bind(link);
    const spy = vitest.spyOn(link, 'status').mockImplementation(() => ({
      ...original(),
      role: 'guest',
      roleName: '访客',
      selfMuted: true,
      members: [{ id: link.selfId, name: '小明', connected: true, muted: true }],
    }));
    internals.refresh();
    const input = document.querySelector<HTMLInputElement>('.mp-chat-input')!;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe('你已被房主禁言');
    const notes = [...document.querySelectorAll('.cooking-note')].map((e) => e.textContent ?? '').join(' ');
    expect(notes).toContain('已禁言');
    spy.mockRestore();
    link.dispose();
  });

  it('重连按钮仅访客可用，点击触发 onReconnect；重连中成员带标记', () => {
    const onReconnect = vitest.fn();
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
      transportFactory: () => new SwitchTransport('guest'),
    });
    const panel = makePanel(link, onReconnect);
    const internals = panel as unknown as {
      refresh: () => void;
      renderMembers: (s: ReturnType<MultiplayerLink['status']>) => void;
    };
    internals.refresh();
    const reconnectBtn = [...document.querySelectorAll<HTMLButtonElement>('.mp-actions button')].find(
      (b) => b.textContent === '重新连接',
    )!;
    expect(reconnectBtn.disabled).toBe(true);

    link.joinRoom(stubWorld().world, '', { name: '小明' });
    internals.refresh();
    expect(reconnectBtn.disabled).toBe(false);
    reconnectBtn.click();
    expect(onReconnect).toHaveBeenCalledTimes(1);

    // 宿主视角：成员 connected=false 时渲染「重连中」
    const hostLink = new MultiplayerLink({ pumpIntervalMs: 0, transportFactory: () => new SwitchTransport('host') });
    const hostPanel = makePanel(hostLink);
    const hostInternals = hostPanel as unknown as {
      renderMembers: (s: ReturnType<MultiplayerLink['status']>) => void;
    };
    hostInternals.renderMembers({
      ...hostLink.status(),
      role: 'host',
      roleName: '宿主',
      members: [{ id: 'g1', name: '小明', connected: false }],
    });
    expect(document.body.textContent).toContain('重连中');
    link.dispose();
    hostLink.dispose();
  });
});
