/**
 * v5 玩家状态回归：协议帧、宿主 per-peer 状态表、访客上报与转发、变化过滤。
 *
 * 用一对内存端点（星型）跑两个 MultiplayerLink，不依赖 WebRTC。
 */

import { describe, expect, it } from 'vitest';

import { NetRegistry } from '../src/services/net/NetRegistry';
import { type LinkWorld, MultiplayerLink } from '../src/services/replay/linkup';
import {
  decodeMessage,
  decodePlayerState,
  encodePlayerStateMessage,
  MESSAGE_TYPE,
  PROTOCOL_VERSION,
} from '../src/services/replay/protocol';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';

const stubWorld = (): LinkWorld => ({ applyRemoteEdit: () => true });

const flush = async (ms = 30): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

/** 记录发送帧的星型端点：host <-> guest，投递走 microtask（与 LoopbackBus 同语义） */
class RecordingEndpoint implements NetTransport {
  readonly sent: Uint8Array[] = [];
  private handler: MessageHandler | null = null;
  private closed = false;

  constructor(
    readonly selfId: string,
    private readonly peerId: string,
    private readonly onSend: (from: string, data: Uint8Array) => void,
  ) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    this.sent.push(data.slice());
    this.onSend(this.selfId, data);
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

const makePair = (): { registry: NetRegistry; host: RecordingEndpoint; guest: RecordingEndpoint } => {
  let host: RecordingEndpoint | null = null;
  let guest: RecordingEndpoint | null = null;
  const wire = (from: string, data: Uint8Array): void => {
    queueMicrotask(() => {
      if (from === 'host') guest?.receive('host', data);
      else host?.receive('guest', data);
    });
  };
  host = new RecordingEndpoint('host', 'guest', wire);
  guest = new RecordingEndpoint('guest', 'host', wire);
  const registry = new NetRegistry();
  registry.registerTransport('test:pair', (req) => (req.selfId === 'host' ? host! : guest!));
  return { registry, host, guest };
};

const makeLinks = (registry: NetRegistry) => {
  const opts = {
    registry,
    transport: 'test:pair',
    pumpIntervalMs: 0,
    positionIntervalMs: 0,
    playerStateIntervalMs: 10,
  };
  return {
    host: new MultiplayerLink(opts),
    guest: new MultiplayerLink(opts),
  };
};

describe('PLAYER_STATE 协议（v5）', () => {
  it('信封版本与帧格式：PLAYER_STATE 可往返编解码', () => {
    expect(PROTOCOL_VERSION).toBe(9);
    const body = { id: 'g-1', hp: 12, food: 17, armor: 8 };
    const msg = decodeMessage(encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, body));
    expect(msg?.type).toBe(MESSAGE_TYPE.PLAYER_STATE);
    expect(decodePlayerState(msg!)).toEqual(body);
  });

  it('缺字段 / 非数值字段一律拒绝', () => {
    const encode = (value: unknown): Uint8Array =>
      encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, value as Parameters<typeof encodePlayerStateMessage>[1]);
    expect(decodePlayerState(decodeMessage(encode({ id: 'a', hp: 1, food: 2 }))!)).toBeNull();
    expect(decodePlayerState(decodeMessage(encode({ id: 'a', hp: 1, food: 2, armor: Number.NaN }))!)).toBeNull();
    expect(decodePlayerState(decodeMessage(encode({ hp: 1, food: 2, armor: 3 }))!)).toBeNull();
  });
});

/** 状态可变的假传输：用来把宿主侧 peer 通道“弄断”以驱动掉线清理 */
class MutableTransport implements NetTransport {
  private handler: MessageHandler | null = null;
  closed = false;

  constructor(readonly selfId: string) {}

  send(): void {}

  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  state() {
    return {
      signaling: 'stable',
      connection: this.closed ? 'closed' : 'connected',
      channel: this.closed ? 'closed' : 'open',
    };
  }

  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }
}

describe('玩家状态同步（v5）', () => {
  it('宿主广播本机状态，访客入表；访客上报后宿主入表并转发', async () => {
    const { registry, host, guest } = makePair();
    const links = makeLinks(registry);
    links.host.setPlayerStateProvider(() => ({ hp: 20, food: 18, armor: 5 }));
    links.guest.setPlayerStateProvider(() => ({ hp: 9, food: 11, armor: 3 }));

    links.host.hostRoom(stubWorld());
    links.guest.joinRoom(stubWorld(), '');
    await flush();

    // 访客侧：宿主状态已进入远端表
    const guestView = links.guest.getPlayerStates();
    expect(guestView.get('host')).toEqual({ hp: 20, food: 18, armor: 5 });
    // 访客自己的回声不得进入远端表
    expect([...guestView.keys()]).not.toContain(links.guest.status().peers[0]);

    // 宿主侧：访客上报已入表
    const hostView = links.host.getPlayerStates();
    const guestId = [...hostView.keys()][0];
    expect(hostView.get(guestId)).toEqual({ hp: 9, food: 11, armor: 3 });

    // 转发生效：宿主侧确实发出了两条 PLAYER_STATE（自己的 + 访客的）
    const hostStateFrames = host.sent.map((f) => decodePlayerState(decodeMessage(f)!)).filter(Boolean);
    expect(hostStateFrames.length).toBeGreaterThanOrEqual(2);
    expect(hostStateFrames.some((s) => s!.id === 'host')).toBe(true);
    expect(hostStateFrames.some((s) => s!.id === guestId)).toBe(true);

    links.host.dispose();
    links.guest.dispose();
  });

  it('状态不变时重复采样不产生额外帧（变化过滤）', async () => {
    const { registry, host } = makePair();
    const link = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 10,
    });
    link.setPlayerStateProvider(() => ({ hp: 20, food: 20, armor: 0 }));
    link.hostRoom(stubWorld());
    await flush();
    const before = host.sent.filter((f) => decodeMessage(f)?.type === MESSAGE_TYPE.PLAYER_STATE).length;
    await flush();
    const after = host.sent.filter((f) => decodeMessage(f)?.type === MESSAGE_TYPE.PLAYER_STATE).length;
    expect(after).toBe(before);
    link.dispose();
  });

  it('访客掉线（peer 通道关闭）后，宿主状态表同步移除该玩家', () => {
    const peer = new MutableTransport('guest');
    const link = new MultiplayerLink({
      transportFactory: () => peer,
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 0,
    });
    link.hostRoom(stubWorld());
    expect(link.getPlayerStates().size).toBe(0);

    peer.receive(
      'guest',
      encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, { id: 'guest', hp: 20, food: 18, armor: 5 }),
    );
    expect(link.getPlayerStates().get('guest')).toEqual({ hp: 20, food: 18, armor: 5 });

    // 通道关闭 → 下一次泵判定为死链并清理成员
    peer.closed = true;
    link.pump();
    expect(link.getPlayerStates().has('guest')).toBe(false);

    link.dispose();
  });

  it('dispose 清掉定时器与状态表', async () => {
    const { registry } = makePair();
    const link = new MultiplayerLink({
      registry,
      transport: 'test:pair',
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      playerStateIntervalMs: 10,
    });
    link.setPlayerStateProvider(() => ({ hp: 1, food: 2, armor: 3 }));
    link.hostRoom(stubWorld());
    link.dispose();
    expect(link.getPlayerStates().size).toBe(0);
    expect(link.isActive).toBe(false);
  });
});
