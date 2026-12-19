/**
 * M2 兴趣域（AOI）回归：实体位移与位置帧按收件人裁剪。
 *
 * 覆盖三层语义：
 *  - `isWithinAoi` / `AudiencePoint`：边界与「位置未知不裁剪」；
 *  - `HostEntityBroadcaster.tickTo`：同一批位移按收件人分组编码；
 *  - `HostSession.positionRecipients`：宿主自身位置与访客位置转发的定向投递。
 */
import { describe, expect, it } from 'vitest';
import {
  type AudiencePoint,
  DEFAULT_AOI_RADIUS,
  decodeEntityMove,
  HostEntityBroadcaster,
  isWithinAoi,
  type MobLike,
} from '../src/services/replay/entitySync';
import { type HostEntitySource, MultiplayerLink } from '../src/services/replay/linkup';
import { encodePositionsMessage } from '../src/services/replay/position';
import { decodeMessage, encodeControl, encodeMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import { encodeSignals } from '../src/services/replay/rtcTransport';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

/* ---------------------------------------------------------------------------- */

describe('AOI 几何工具', () => {
  it('默认半径 64；恰好压边算在域内，超出不算', () => {
    expect(DEFAULT_AOI_RADIUS).toBe(64);
    expect(isWithinAoi(0, 0, 64, 0)).toBe(true); // 距离恰为半径
    expect(isWithinAoi(0, 0, 0, -64)).toBe(true);
    expect(isWithinAoi(0, 0, 64.0001, 0)).toBe(false);
    expect(isWithinAoi(0, 0, 46, 46)).toBe(false); // 对角线 ≈ 65 > 64
  });

  it('自定义半径生效；非有限半径视为不裁剪（保守保留）', () => {
    expect(isWithinAoi(0, 0, 5, 0, 4)).toBe(false);
    expect(isWithinAoi(0, 0, 5, 0, 6)).toBe(true);
    expect(isWithinAoi(0, 0, 9999, 9999, Number.NaN)).toBe(true);
  });
});

/* ---------------------------------------------------------------------------- */

describe('实体广播器按收件人裁剪（HostEntityBroadcaster.tickTo）', () => {
  const mob = (netId: string, x: number, z: number): MobLike => ({
    netId,
    typeId: 'pig',
    pos: { x, y: 64, z },
    yaw: 0,
  });

  /** 只扫位移、不需要 send 回调的最小源 */
  const sourceOf = (mobs: MobLike[]) => ({
    eachMob: (cb: (id: string, typeId: string, pos: MobLike['pos'], yaw: number) => void) => {
      for (const m of mobs) cb(m.netId, m.typeId, m.pos, m.yaw);
    },
    eachDrop: (_cb: (id: string, name: string, pos: MobLike['pos']) => void) => {},
  });

  const idsOf = (data: Uint8Array): string[] => (decodeEntityMove(decodeMessage(data)!) ?? []).map((r) => r.netId);

  it('同一批位移按收件人分组：各收各的邻近实体', () => {
    const broadcaster = new HostEntityBroadcaster(undefined, sourceOf([mob('near', 10, 10), mob('far', 500, 500)]));
    const out = new Map<string, Uint8Array[]>();
    const audiences: AudiencePoint[] = [
      { id: 'a', x: 0, z: 0 },
      { id: 'b', x: 500, z: 500 },
    ];
    broadcaster.tickTo(audiences, (id, data) => {
      const list = out.get(id) ?? [];
      list.push(data);
      out.set(id, list);
    });

    expect(out.get('a')).toHaveLength(1);
    expect(out.get('b')).toHaveLength(1);
    expect(idsOf(out.get('a')![0])).toEqual(['near']);
    expect(idsOf(out.get('b')![0])).toEqual(['far']);
  });

  it('位置未知（null）的收件人整收不裁剪；单个收件人同样按 AOI 过滤', () => {
    const broadcaster = new HostEntityBroadcaster(undefined, sourceOf([mob('near', 10, 10), mob('far', 500, 500)]));

    const unknownGot: string[] = [];
    broadcaster.tickTo([{ id: 'u', x: null, z: null }], (_id, data) => {
      unknownGot.push(...idsOf(data));
    });
    expect(unknownGot.sort()).toEqual(['far', 'near']);

    // 单收件人不再走「整帧直发」，否则单人房间 AOI 完全失效
    const solo = new HostEntityBroadcaster(undefined, sourceOf([mob('only', 7, 7), mob('off', 900, 900)]));
    let soloIds: string[] = [];
    solo.tickTo([{ id: 's', x: 0, z: 0 }], (_id, data) => {
      soloIds = idsOf(data);
    });
    expect(soloIds).toEqual(['only']);
  });

  it('单个域外收件人一帧都不发', () => {
    const broadcaster = new HostEntityBroadcaster(undefined, sourceOf([mob('off', 900, 900)]));
    let sent = 0;
    broadcaster.tickTo([{ id: 'o', x: 0, z: 0 }], () => {
      sent += 1;
    });
    expect(sent).toBe(0);
  });

  it('无变化不发帧；无收件人不产生任何帧', () => {
    const broadcaster = new HostEntityBroadcaster(undefined, sourceOf([mob('m', 1, 1)]));
    const frames: Array<{ id: string; data: Uint8Array }> = [];
    const sendTo = (id: string, data: Uint8Array): void => frames.push({ id, data });

    broadcaster.tickTo([], sendTo);
    expect(frames).toHaveLength(0);

    broadcaster.tickTo([{ id: 'a', x: 0, z: 0 }], sendTo);
    expect(frames).toHaveLength(1);
    broadcaster.tickTo([{ id: 'a', x: 0, z: 0 }], sendTo); // 静止不动
    expect(frames).toHaveLength(1);
  });
});

/* ---------------------------------------------------------------------------- */

describe('宿主会话的位置收件人解析（HostSession.positionRecipients）', () => {
  const stubWorld = () => ({ applyRemoteEdit: (): boolean => true });

  interface SetupOpts {
    readonly recipients?: (p: { x: number; z: number }) => readonly string[];
  }

  const setup = (opts: SetupOpts = {}) => {
    const bus = new LoopbackBus({ lossRate: 0 });
    const { host, peers } = bus.star('host', ['near', 'far']);
    const seen: Record<string, string[]> = { near: [], far: [] };
    const guests = (['near', 'far'] as const).map((id, i) => {
      const g = new GuestSession({
        transport: peers[i],
        world: stubWorld(),
        peerId: id,
        onRemotePosition: (_pid, p) => seen[id].push(`${p.id}:${p.x}`),
      });
      g.start();
      return g;
    });
    const session = new HostSession({
      transport: host,
      selfId: 'host',
      ...(opts.recipients ? { positionRecipients: opts.recipients } : {}),
    });
    return { bus, host, guests, session, seen };
  };

  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('宿主自身位置只发给了 AOI 内的成员；出界后不再发', async () => {
    const h = setup({ recipients: ({ x }) => (Math.abs(x) <= 10 ? ['near'] : []) });
    await flush(); // HELLO 到达，成员登记

    h.session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();
    expect(h.seen.near).toEqual(['host:1']);
    expect(h.seen.far).toHaveLength(0);

    h.session.publishPosition({ x: 500, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();
    expect(h.seen.near).toEqual(['host:1']); // 没有新增
    expect(h.seen.far).toHaveLength(0);
    h.session.close();
  });

  it('访客上报位置：只有命中 AOI 的成员收到转发帧', async () => {
    const h = setup({ recipients: ({ x }) => (Math.abs(x) <= 10 ? ['near'] : []) });
    await flush();

    h.guests[0].publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();

    // 转发目标含上报者本人（保持旧回声语义）；far 不该收到
    expect(h.seen.near).toContain('near:1');
    expect(h.seen.far).toHaveLength(0);
    h.session.close();
  });

  it('收件人覆盖全体成员时退回一次广播（不逐 peer 重复）', async () => {
    const h = setup({ recipients: () => ['near', 'far'] });
    let broadcastCount = 0;
    const baseSend = h.host.send.bind(h.host);
    h.host.send = (data: Uint8Array): void => {
      broadcastCount += 1;
      baseSend(data);
    };
    await flush();
    broadcastCount = 0; // 清掉 HELLO 触发的 WELCOME / MEMBERS 广播

    h.session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();
    expect(broadcastCount).toBe(1);
    expect(h.seen.near).toEqual(['host:1']);
    expect(h.seen.far).toEqual(['host:1']);
    h.session.close();
  });

  it('未注入 positionRecipients 时保持全房间广播（旧行为）', async () => {
    const h = setup();
    await flush();

    h.session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();
    expect(h.seen.near).toEqual(['host:1']);
    expect(h.seen.far).toEqual(['host:1']);
    h.session.close();
  });

  it('收件人返回未在线成员时被忽略（不误投给同名传输）', async () => {
    const h = setup({ recipients: () => ['ghost-member'] });
    await flush();

    h.session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    await flush();
    expect(h.seen.near).toHaveLength(0);
    expect(h.seen.far).toHaveLength(0);
    h.session.close();
  });

  it('传输既无分类出口又无定向能力时，部分覆盖的位置帧直接丢弃（不整播绕过 AOI）', () => {
    class BareTransport implements NetTransport {
      readonly sent: Uint8Array[] = [];
      private handler: MessageHandler | null = null;

      send(data: Uint8Array): void {
        this.sent.push(data);
      }

      onMessage(handler: MessageHandler): void {
        this.handler = handler;
      }

      emit(from: string, data: Uint8Array): void {
        this.handler?.(from, data);
      }

      close(): void {}
    }

    const t = new BareTransport();
    const session = new HostSession({
      transport: t,
      selfId: 'host',
      positionRecipients: () => ['a'],
    });
    // 两名成员在线，但只有 a 落在 AOI 内
    t.emit('a', encodeControl(MESSAGE_TYPE.HELLO, { name: 'a' }));
    t.emit('b', encodeControl(MESSAGE_TYPE.HELLO, { name: 'b' }));
    const baseline = t.sent.length;

    session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: false });
    expect(t.sent.length).toBe(baseline);
    session.close();
  });
});

/* ---------------------------------------------------------------------------- */

describe('编排层 AOI 端到端（MultiplayerLink + HostTransport）', () => {
  /** 可注入入站的假 peer 传输：按 peerId 归档，便于断言「谁收到了什么」 */
  class PeerSink implements NetTransport {
    readonly sent: Uint8Array[] = [];
    private handler: MessageHandler | null = null;

    constructor(readonly selfId: string) {}

    send(data: Uint8Array): void {
      this.sent.push(data.slice());
    }

    onMessage(handler: MessageHandler): void {
      this.handler = handler;
    }

    receive(_from: string, data: Uint8Array): void {
      this.handler?.(this.selfId, data);
    }

    close(): void {}
  }

  const stubWorld = () => ({
    applyRemoteEdit: (): boolean => true,
    editHook: undefined as ((k: string, id: number, source: 'persist' | 'system') => void) | undefined,
  });

  const bodyOf = (type: number, positions: readonly { id: string; x: number; z: number }[]): Uint8Array => {
    const frame = encodePositionsMessage(
      type,
      positions.map((p) => ({ ...p, y: 64, yaw: 0, pitch: 0, moving: false })),
    )!;
    return encodeMessage(type, frame.slice(8));
  };

  const moveIds = (sink: PeerSink): string[] =>
    sink.sent
      .map((d) => decodeMessage(d))
      .filter((m) => m?.type === MESSAGE_TYPE.ENTITY_MOVE)
      .flatMap((m) => (decodeEntityMove(m!) ?? []).map((r) => r.netId));

  it('实体位移只投给 AOI 内的成员；位置未知者整收、非成员不收', async () => {
    const sinks = new Map<string, PeerSink>();
    const factory = (_selfId: string, _polite: boolean, peerId?: string): NetTransport => {
      const id = peerId ?? 'guest';
      const s = new PeerSink(id);
      sinks.set(id, s);
      return s;
    };
    const link = new MultiplayerLink({
      transportFactory: factory,
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      pingIntervalMs: 0,
    });
    const world = stubWorld() as Parameters<MultiplayerLink['hostRoom']>[0];
    link.hostRoom(world);

    // 手工信令触发命名 peer 建链（与生产路径同一入口）
    link.submitCode(
      encodeSignals([
        { peer: 'g-near', description: { type: 'offer', sdp: 'v=0' } },
        { peer: 'g-far', description: { type: 'offer', sdp: 'v=0' } },
      ]),
    );
    sinks.get('g-near')!.receive('g-near', encodeControl(MESSAGE_TYPE.HELLO, { name: 'near' }));
    sinks.get('g-far')!.receive('g-far', encodeControl(MESSAGE_TYPE.HELLO, { name: 'far' }));

    // 双方各报一次位置：near 在原点、far 在 500 格外
    sinks.get('g-near')!.receive('g-near', bodyOf(MESSAGE_TYPE.CLIENT_POSITION, [{ id: 'g-near', x: 0, z: 0 }]));
    sinks.get('g-far')!.receive('g-far', bodyOf(MESSAGE_TYPE.CLIENT_POSITION, [{ id: 'g-far', x: 500, z: 500 }]));

    const mobs: MobLike[] = [
      { netId: 'near-mob', typeId: 'pig', pos: { x: 10, y: 64, z: 10 }, yaw: 0 },
      { netId: 'far-mob', typeId: 'cow', pos: { x: 500, y: 64, z: 500 }, yaw: 0 },
    ];
    const source: HostEntitySource = {
      eachMob: (cb) => {
        for (const m of mobs) cb(m.netId, m.typeId, m.pos, m.yaw);
      },
      eachDrop: () => {},
      setMobSpawned: () => {},
      setMobDespawned: () => {},
      setDropSpawned: () => {},
      setDropRemoved: () => {},
    };
    const stop = link.syncHostEntities(source);

    await new Promise((r) => setTimeout(r, 320)); // 位移扫描周期 200ms
    stop();

    const nearIds = moveIds(sinks.get('g-near')!);
    const farIds = moveIds(sinks.get('g-far')!);
    const guestIds = moveIds(sinks.get('guest')!); // 默认 peer 不是房间成员
    expect(nearIds).toContain('near-mob');
    expect(nearIds).not.toContain('far-mob');
    expect(farIds).toContain('far-mob');
    expect(farIds).not.toContain('near-mob');
    expect(guestIds).toHaveLength(0);

    link.dispose();
  });
});
