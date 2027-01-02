/**
 * CLI 服务端会话回归（P1）。
 *
 * 钉住「前端可自由选择」的最小闭环：任意前端（这里用裸 WebSocket 客户端）连上 CLI 服务端后，
 * 能拿到全量状态（FULL_SNAPSHOT）、持续收到节流状态（STATE），并能用 COMMAND 帧驱动玩家输入。
 * 同时覆盖命令帧编解码的健壮性（坏包必须被丢弃而不能让会话崩）。
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createHost, type GameHost } from '../src/server/host';
import { ServerSession } from '../src/server/net/serverSession';
import type { FullSnapshotPayload } from '../src/server/state';
import {
  decodeCommand,
  decodeControl,
  decodeMessage,
  encodeCommandMessage,
  encodeControl,
  MESSAGE_TYPE,
} from '../src/services/replay/protocol';

const DT = 1 / 30;

describe('server protocol', () => {
  it('COMMAND 帧往返：全部 kind 可编码并解回同值', () => {
    const bodies = [
      { kind: 'input.key', code: 'KeyW', down: true },
      { kind: 'input.look', dx: 12.5, dy: -3 },
      { kind: 'input.edge', edge: { type: 'slot', value: 3, absolute: true } },
      { kind: 'input.touch', opts: { jump: true, block: false } },
      { kind: 'ping', nonce: 42 },
    ] as const;
    for (const body of bodies) {
      const msg = decodeMessage(encodeCommandMessage(MESSAGE_TYPE.COMMAND, body));
      expect(msg).not.toBeNull();
      expect(decodeCommand(msg!)).toEqual(body);
    }
  });

  it('坏 COMMAND 一律返回 null（坏包不能让会话崩）', () => {
    const bad = [
      encodeControl(MESSAGE_TYPE.COMMAND, { kind: 'nope' }),
      encodeControl(MESSAGE_TYPE.COMMAND, { kind: 'input.key', code: 1, down: true }),
      encodeControl(MESSAGE_TYPE.COMMAND, { kind: 'input.look', dx: 'x', dy: 1 }),
      encodeControl(MESSAGE_TYPE.COMMAND, { kind: 'input.touch', opts: { jump: 'yes' } }),
      encodeControl(MESSAGE_TYPE.COMMAND, { kind: 'ping', nonce: 1.5 }),
    ];
    for (const frame of bad) {
      const msg = decodeMessage(frame);
      expect(msg).not.toBeNull();
      expect(decodeCommand(msg!)).toBeNull();
    }
  });
});

describe('server session (e2e over WebSocket)', () => {
  let host: GameHost;
  let session: ServerSession;
  const clients: WebSocket[] = [];

  afterAll(async () => {
    for (const c of clients) c.close();
    await session?.dispose();
  });

  /** 连上服务端并等待连接可用；先挂 message 监听再等 open（首帧可能与 open 同包到达） */
  async function connect(
    port: number,
  ): Promise<{ client: WebSocket; frames: () => { type: number; body: Uint8Array }[] }> {
    const received: { type: number; body: Uint8Array }[] = [];
    const client = new WebSocket(`ws://127.0.0.1:${port}/`);
    clients.push(client);
    client.binaryType = 'arraybuffer';
    client.addEventListener('message', (ev) => {
      const bytes = new Uint8Array(ev.data as ArrayBuffer);
      const msg = decodeMessage(bytes);
      if (msg) received.push({ type: msg.type, body: msg.body });
    });
    await new Promise<void>((resolve, reject) => {
      client.addEventListener('open', () => resolve(), { once: true });
      client.addEventListener('error', (e) => reject(e), { once: true });
    });
    return { client, frames: () => received };
  }

  it('join 拿全量快照，STATE 持续下发，COMMAND 驱动玩家', async () => {
    host = createHost({ seed: 2026, gameMode: 'survival', radius: 4 });
    host.preload();
    session = new ServerSession({ host, port: 0 });
    await session.start();
    const port = session.port ?? 0;
    expect(port).toBeGreaterThan(0);

    const { client, frames } = await connect(port);
    // 推进若干拍：FULL_SNAPSHOT 在连接建立时单播，STATE 每 0.5s 广播一次
    for (let i = 0; i < 90; i++) {
      host.step(DT);
      session.flush(DT);
    }
    // 同步推进会占满事件循环：让出一次，等下行帧被客户端派发
    await new Promise((r) => setTimeout(r, 30));

    const full = frames().find((m) => m.type === MESSAGE_TYPE.FULL_SNAPSHOT);
    expect(full).toBeDefined();
    const payload = decodeControl<Partial<FullSnapshotPayload>>({ type: full!.type, body: full!.body });
    expect(payload?.seed).toBe(2026);
    expect(Array.isArray(payload?.palette)).toBe(true);
    expect(Array.isArray(payload?.edits)).toBe(true);
    expect(payload?.kind).toBe('full');

    const states = frames().filter((m) => m.type === MESSAGE_TYPE.STATE);
    expect(states.length).toBeGreaterThan(0);

    // 命令通道：按住前进 30 拍，玩家应位移；随后松开
    const before = { x: host.player.pos.x, z: host.player.pos.z };
    const forward = host.input.getBinding('forward');
    client.send(encodeCommandMessage(MESSAGE_TYPE.COMMAND, { kind: 'input.key', code: forward, down: true }));
    // 等上行帧被服务端处理，再开始推进（否则按键生效前窗口已过）
    await new Promise((r) => setTimeout(r, 25));
    for (let i = 0; i < 30; i++) {
      host.step(DT);
      session.flush(DT);
    }
    await new Promise((r) => setTimeout(r, 30));
    client.send(encodeCommandMessage(MESSAGE_TYPE.COMMAND, { kind: 'input.key', code: forward, down: false }));
    // yaw=0 时前进方向为 -z：按水平位移合成量断言（不绑定具体轴向）
    expect(Math.hypot(host.player.pos.x - before.x, host.player.pos.z - before.z)).toBeGreaterThan(0.3);

    // ping 有应答（服务端把 ping 命令原样回传，保持帧型一致）
    client.send(encodeCommandMessage(MESSAGE_TYPE.COMMAND, { kind: 'ping', nonce: 7 }));
    for (let i = 0; i < 3; i++) {
      host.step(DT);
      session.flush(DT);
    }
    await new Promise((r) => setTimeout(r, 30));
    const pong = frames().find(
      (m) => m.type === MESSAGE_TYPE.COMMAND && decodeCommand({ type: m.type, body: m.body })?.kind === 'ping',
    );
    expect(pong).toBeDefined();

    expect(session.connections).toBe(1);
  }, 20_000);
});
