/**
 * CLI 服务端会话回归（v10 专项）。
 *
 * 浏览器联机宿主（`services/replay/session.ts`）在 v10 已经具备会话续传 / 房间聊天 /
 * 成员在线态；本组钉住 **headless CLI 服务端**（`server/net/serverSession.ts`）的
 * 对等能力，避免两条联机栈在行为上漂移：
 *  - HELLO 报名：昵称 + 稳定 clientId 生效，成员表带 `connected`；
 *  - CHAT：服务端按成员表权威改写身份（客户端自报 id/name 作废）、限流丢弃计数、
 *    禁言丢弃、聊天史回放；
 *  - RESUME：断线保留座位（宽限期内沿用座位 id）、按水位补发缺口、座位过期后按新成员接入；
 *  - 水位自愈：PROGRESS 上报落后时补发缺口。
 *
 * 时间口径：座位宽限期与聊天限流走服务端虚拟时钟（按 flush 累计的 dt），
 * 因此这些行为可离线复现，不依赖真实经过时间（不引入墙钟断言）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHost, type GameHost } from '../src/server/host';
import { ServerSession } from '../src/server/net/serverSession';
import {
  type ChatBody,
  decodeChat,
  decodeEditsMessage,
  decodeMembersMessage,
  decodeMessage,
  decodeResumeOk,
  encodeChatMessage,
  encodeControl,
  encodeResumeMessage,
  HELLO_BODY,
  MESSAGE_TYPE,
} from '../src/services/replay/protocol';

const DT = 1 / 30;

/** 一条已收到的帧 */
interface Frame {
  readonly type: number;
  readonly body: Uint8Array;
}

/** 测试客户端：裸 WebSocket 连接 + 帧收集 */
class Client {
  readonly received: Frame[] = [];
  readonly socket: WebSocket;

  constructor(port: number) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/`);
    this.socket.binaryType = 'arraybuffer';
    this.socket.addEventListener('message', (ev) => {
      const bytes = new Uint8Array(ev.data as ArrayBuffer);
      const msg = decodeMessage(bytes);
      if (msg) this.received.push({ type: msg.type, body: msg.body });
    });
  }

  async ready(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.addEventListener('open', () => resolve(), { once: true });
      this.socket.addEventListener('error', (e) => reject(e), { once: true });
    });
  }

  send(frame: Uint8Array): void {
    this.socket.send(frame);
  }

  of(type: number): Frame[] {
    return this.received.filter((f) => f.type === type);
  }

  /** 等待服务端把已发的帧派发到客户端（让出事件循环） */
  async settle(ms = 40): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
  }
}

describe('server session v10（房间聊天 / 会话续传 / 成员在线态）', () => {
  let host: GameHost;
  let session: ServerSession;
  const clients: Client[] = [];
  let port = 0;

  beforeAll(async () => {
    host = createHost({ seed: 2026, gameMode: 'creative', radius: 4 });
    host.preload();
    session = new ServerSession({ host, port: 0 });
    await session.start();
    port = session.port ?? 0;
  });

  afterAll(async () => {
    for (const c of clients) c.socket.close();
    await session?.dispose();
  });

  async function connect(): Promise<Client> {
    const c = new Client(port);
    clients.push(c);
    await c.ready();
    return c;
  }

  /** 推进若干拍（推进服务端状态并广播） */
  async function advance(ticks: number): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      host.step(DT);
      session.flush(DT);
    }
    await new Promise((r) => setTimeout(r, 30));
  }

  /**
   * 等条件成立（轮询让出事件循环）。
   * 必须用于「等服务端观察到断线」这类场景：推进拍的循环是同步的，
   * 期间 socket 的 close 事件不会被处理，座位也就还没进入「重连中」。
   */
  async function waitFor(cond: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!cond()) {
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('HELLO 报名：昵称与 clientId 生效，成员表带 connected 在线态', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('小明', undefined, 'client-a')));
    await advance(2);

    const members = session.memberList;
    expect(members.length).toBe(1);
    expect(members[0].name).toBe('小明');
    expect(members[0].connected).toBe(true);

    // 成员表帧带同样的成员快照
    const membersFrames = c.of(MESSAGE_TYPE.MEMBERS);
    expect(membersFrames.length).toBeGreaterThan(0);
    const decoded = decodeMembersMessage({ type: MESSAGE_TYPE.MEMBERS, body: membersFrames.at(-1)!.body });
    expect(decoded?.[0].name).toBe('小明');
    expect(decoded?.[0].connected).toBe(true);

    // 报名后服务端补全量快照（座位尚未握手完，先推一拍）
    expect(c.of(MESSAGE_TYPE.FULL_SNAPSHOT).length).toBeGreaterThan(0);
    // 握手应答带宿主水位
    const welcome = c.of(MESSAGE_TYPE.WELCOME);
    expect(welcome.length).toBe(1);
  }, 20_000);

  it('CHAT：服务端按成员表权威改写身份，客户端自报 id/name 作废', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('小红', undefined, 'client-b')));
    await advance(2);

    // 客户端自称 id='admin'、name='房主'——服务端必须按成员表改写
    c.send(
      encodeChatMessage(MESSAGE_TYPE.CHAT, {
        id: 'admin',
        name: '房主',
        text: '大家好',
        mid: 'm1',
      }),
    );
    await advance(2);

    const chats = c.of(MESSAGE_TYPE.CHAT).map((f) => decodeChat({ type: f.type, body: f.body }));
    const mine = chats.find((m) => m?.text === '大家好');
    expect(mine).toBeDefined();
    expect(mine?.id).not.toBe('admin');
    expect(mine?.name).toBe('小红');

    // 聊天史保留该条
    expect(session.chatLog.some((m: ChatBody) => m.text === '大家好')).toBe(true);
  }, 20_000);

  it('CHAT 限流：连续提交被丢弃并计数', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('话痨', undefined, 'client-c')));
    await advance(2);

    const before = session.droppedChatCount;
    // 同一拍内连发两条：第二条应被限流丢弃
    c.send(encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'x', name: 'x', text: '第一条', mid: 'a' }));
    c.send(encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'x', name: 'x', text: '第二条', mid: 'b' }));
    await advance(2);

    expect(session.droppedChatCount).toBe(before + 1);
    const texts = session.chatLog.map((m: ChatBody) => m.text);
    expect(texts).toContain('第一条');
    expect(texts).not.toContain('第二条');
  }, 20_000);

  it('禁言：被禁言成员的聊天帧被丢弃，成员表带 muted 标记', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('捣乱的', undefined, 'client-d')));
    await advance(2);

    const peerId = session.memberList.find((m) => m.name === '捣乱的')?.id;
    expect(peerId).toBeDefined();
    expect(session.setMuted(peerId!, true)).toBe(true);
    expect(session.isMuted(peerId!)).toBe(true);
    await advance(2);

    // 成员表带禁言标记
    const members = session.memberList.find((m) => m.id === peerId);
    expect(members?.muted).toBe(true);

    const before = session.droppedChatCount;
    c.send(encodeChatMessage(MESSAGE_TYPE.CHAT, { id: 'x', name: 'x', text: '禁言后发言', mid: 'z' }));
    await advance(2);
    expect(session.droppedChatCount).toBe(before + 1);
    expect(session.chatLog.some((m: ChatBody) => m.text === '禁言后发言')).toBe(false);
  }, 20_000);

  it('RESUME：宽限期内沿用旧座位 id，并按水位补发缺口', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('断线的', undefined, 'client-e')));
    await advance(2);
    const seatId = session.memberList.find((m) => m.name === '断线的')?.id;
    expect(seatId).toBeDefined();

    // 制造一次世界编辑（服务端分配 seq 并广播）
    const stone = host.registry.byNameGet('stone')?.id;
    expect(stone).toBeDefined();
    host.world.setBlock(8, 40, 8, stone!);
    await advance(2);

    // 断开连接：座位进入「重连中」而不是立刻除名
    c.socket.close();
    await waitFor(() => session.reconnectingPeers.includes(seatId!), '服务端观察到断线');
    await advance(2);
    expect(session.reconnectingPeers).toContain(seatId);
    const suspended = session.memberList.find((m) => m.id === seatId);
    expect(suspended?.connected).toBe(false);

    // 重连：同一 clientId 发 RESUME，座位 id 沿用
    const c2 = await connect();
    c2.send(encodeResumeMessage(MESSAGE_TYPE.RESUME, { clientId: 'client-e', name: '断线的', have: 0 }));
    await advance(2);

    const resumeOk = c2.of(MESSAGE_TYPE.RESUME_OK).map((f) => decodeResumeOk({ type: f.type, body: f.body }));
    expect(resumeOk.length).toBe(1);
    expect(resumeOk[0]?.resumed).toBe(true);
    expect(resumeOk[0]?.peerId).toBe(seatId);
    // 成员表仍只有一条该身份的记录（座位沿用，不新增第二条）
    expect(session.memberList.filter((m) => m.name === '断线的')).toHaveLength(1);

    // 按水位补发缺口：客户端从 have=0 续传，应收到此前那条编辑
    const edits = c2.of(MESSAGE_TYPE.EDIT).map((f) => decodeEditsMessage({ type: f.type, body: f.body }));
    const all = edits.flatMap((e) => e ?? []);
    expect(all.length).toBeGreaterThan(0);
    expect(all.some((e) => e.k === '8,40,8')).toBe(true);
  }, 30_000);

  it('RESUME：座位宽限期到期后按新成员接入（resumed=false）', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('过期客', undefined, 'client-f')));
    await advance(2);
    const seatId = session.memberList.find((m) => m.name === '过期客')?.id;
    expect(seatId).toBeDefined();

    c.socket.close();
    await waitFor(() => session.reconnectingPeers.includes(seatId!), '服务端观察到断线');
    // 推进超过宽限期（默认 30s，按虚拟时钟推进）
    await advance(31 * 30);
    expect(session.memberList.find((m) => m.id === seatId)).toBeUndefined();

    // 过期后同 clientId 重连：按新座位接入，但水位仍从 have 续上
    const c2 = await connect();
    c2.send(encodeResumeMessage(MESSAGE_TYPE.RESUME, { clientId: 'client-f', name: '过期客', have: 0 }));
    await advance(2);
    const resumeOk = c2.of(MESSAGE_TYPE.RESUME_OK).map((f) => decodeResumeOk({ type: f.type, body: f.body }));
    expect(resumeOk[0]?.resumed).toBe(false);
    expect(resumeOk[0]?.peerId).not.toBe(seatId);
  }, 40_000);

  it('PROGRESS：水位落后时补发缺口，水位追平后不再补发', async () => {
    const c = await connect();
    c.send(encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY('慢半拍', undefined, 'client-g')));
    await advance(2);

    const stone = host.registry.byNameGet('stone')?.id;
    host.world.setBlock(12, 40, 12, stone!);
    await advance(2);

    // 客户端报告自己只应用到 0：服务端应补发那条编辑
    c.send(encodeControl(MESSAGE_TYPE.PROGRESS, { have: 0 }));
    await advance(2);
    const edits = c.of(MESSAGE_TYPE.EDIT).map((f) => decodeEditsMessage({ type: f.type, body: f.body }));
    expect(edits.flatMap((e) => e ?? []).some((e) => e.k === '12,40,12')).toBe(true);

    // 水位追平后不再补发
    const countBefore = c.of(MESSAGE_TYPE.EDIT).length;
    c.send(encodeControl(MESSAGE_TYPE.PROGRESS, { have: 9999 }));
    await advance(2);
    expect(c.of(MESSAGE_TYPE.EDIT).length).toBe(countBefore);
  }, 30_000);

  it('世界身份不符的连接被定向拒绝，不进入成员表', async () => {
    const before = session.memberList.length;
    const c = await connect();
    // 换一个不存在的种子：世界身份对不上
    c.send(
      encodeControl(MESSAGE_TYPE.HELLO, {
        name: '串门客',
        world: { seed: 999999, type: 'infinite' },
        clientId: 'client-x',
      }),
    );
    await advance(2);

    expect(c.of(MESSAGE_TYPE.BYE).length).toBeGreaterThan(0);
    expect(session.memberList.length).toBe(before);
  }, 20_000);
});
