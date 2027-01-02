import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BlockId } from '../src/core/types';
import { type RemoteAvatarModel, RemotePlayerRenderer } from '../src/entity/remotePlayers';
import { MultiplayerLink, type PositionSample } from '../src/services/replay/linkup';
import { decodePositionsMessage, encodePositionsMessage, type NetPosition } from '../src/services/replay/position';
import { decodeMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

/** 只会接收的假传输：用于验证「采样后没有帧发出」 */
class SinkTransport implements NetTransport {
  readonly selfId: string;
  sent = 0;
  last: Uint8Array | null = null;
  constructor(selfId: string) {
    this.selfId = selfId;
  }
  send(data: Uint8Array): void {
    this.sent += 1;
    this.last = data;
  }
  onMessage(_handler: MessageHandler): void {}
  close(): void {}
}

const stubWorld = () => ({
  applyRemoteEdit: (_k: string, _id: BlockId): boolean => true,
});

const pos = (over: Partial<NetPosition> = {}): NetPosition => ({
  id: 'host',
  x: 1.5,
  y: 40,
  z: -2.25,
  yaw: Math.PI / 2,
  pitch: -0.3,
  moving: false,
  ...over,
});

/** 编解码往返（走完整信封，便于断言类型字段） */
const roundTrip = (type: number, positions: readonly NetPosition[]): NetPosition[] | null => {
  const frame = encodePositionsMessage(type, positions);
  if (!frame) return null;
  const msg = decodeMessage(frame);
  if (!msg) return null;
  return decodePositionsMessage(msg);
};

describe('位置帧编解码', () => {
  it('空集不产生帧', () => {
    expect(encodePositionsMessage(MESSAGE_TYPE.POSITION, [])).toBeNull();
  });

  it('单人往返：坐标按 1/16 格量化、y 取整、角度近似还原', () => {
    const out = roundTrip(MESSAGE_TYPE.POSITION, [pos()])!;
    expect(out).toHaveLength(1);
    const p = out[0];
    expect(p.id).toBe('host');
    expect(Math.abs(p.x - 1.5)).toBeLessThanOrEqual(1 / 16);
    expect(Math.abs(p.z - -2.25)).toBeLessThanOrEqual(1 / 16);
    expect(p.y).toBe(40);
    expect(Math.abs(p.yaw - Math.PI / 2)).toBeLessThan(0.02);
    expect(Math.abs(p.pitch - -0.3)).toBeLessThan(0.02);
    expect(p.moving).toBe(false);
  });

  it('负坐标不被当成大正数（i16 补码往返）', () => {
    const p = pos({ x: -512.5, z: -0.0625, y: 1 });
    const out = roundTrip(MESSAGE_TYPE.POSITION, [p])!;
    expect(out[0].x).toBeCloseTo(-512.5, 5);
    expect(out[0].z).toBeCloseTo(-0.0625, 5);
    expect(out[0].x).toBeLessThan(0);
  });

  it('moving 位与多记录顺序', () => {
    const out = roundTrip(MESSAGE_TYPE.POSITION, [
      pos({ id: 'guest', moving: true }),
      pos({ id: 'g-abc', moving: false }),
    ])!;
    expect(out.map((p) => p.id)).toEqual(['guest', 'g-abc']);
    expect(out.map((p) => p.moving)).toEqual([true, false]);
  });

  it('越界坐标饱和而非翻转', () => {
    const out = roundTrip(MESSAGE_TYPE.POSITION, [pos({ x: 999999, z: -999999 })])!;
    expect(out[0].x).toBeLessThanOrEqual(32767 / 16 + 1e-9);
    expect(out[0].z).toBeGreaterThanOrEqual(-32768 / 16 - 1e-9);
  });

  it('截断的 body 整帧拒绝', () => {
    const frame = encodePositionsMessage(MESSAGE_TYPE.POSITION, [pos()])!;
    const msg = decodeMessage(frame)!;
    const cut = msg.body.slice(0, msg.body.length - 1);
    expect(decodePositionsMessage({ type: msg.type, body: cut })).toBeNull();
  });

  it('count 大于实际记录时拒绝', () => {
    const frame = encodePositionsMessage(MESSAGE_TYPE.POSITION, [pos()])!;
    const msg = decodeMessage(frame)!;
    const body = msg.body.slice();
    body[0] = 3;
    expect(decodePositionsMessage({ type: msg.type, body })).toBeNull();
  });

  it('帧体尾部有多余字节时拒绝（防错位渲染）', () => {
    const frame = encodePositionsMessage(MESSAGE_TYPE.POSITION, [pos()])!;
    const msg = decodeMessage(frame)!;
    const body = new Uint8Array(msg.body.length + 1);
    body.set(msg.body);
    expect(decodePositionsMessage({ type: msg.type, body })).toBeNull();
  });

  it('信封类型保留：POSITION / CLIENT_POSITION 各自可辨', () => {
    for (const type of [MESSAGE_TYPE.POSITION, MESSAGE_TYPE.CLIENT_POSITION]) {
      const frame = encodePositionsMessage(type, [pos()])!;
      expect(decodeMessage(frame)!.type).toBe(type);
    }
  });
});

/** 回环总线的投递走 microtask：等一宏任务确保一跳到达 */
const flushBus = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('位置同步链路（会话层）', () => {
  it('宿主广播的位置能被全部访客收到（星型拓扑）', async () => {
    const bus = new LoopbackBus({ lossRate: 0 });
    const { host, peers } = bus.star('host', ['a', 'b']);
    const received: NetPosition[][] = [[], []];
    peers.forEach((peer, i) => {
      new GuestSession({
        transport: peer,
        world: stubWorld(),
        onRemotePosition: (_id, p) => received[i].push(p),
      });
    });

    const session = new HostSession({ transport: host });
    session.publishPosition({ x: 1, y: 40, z: 2, yaw: 0, pitch: 0, moving: true });
    await flushBus();

    expect(received[0]).toHaveLength(1);
    expect(received[1]).toHaveLength(1);
    expect(received[0][0].id).toBe('host');
    expect(received[0][0].moving).toBe(true);
    session.close();
  });

  it('访客上报 → 宿主记录并转发给其他访客（位置 id 保持来源）', async () => {
    const bus = new LoopbackBus({ lossRate: 0 });
    const { host, peers } = bus.star('host', ['a', 'b']);
    const seenByHost: Array<{ id: string; pos: NetPosition }> = [];
    const seenByB: NetPosition[] = [];

    const hostSession = new HostSession({
      transport: host,
      onPeerPosition: (id, p) => seenByHost.push({ id, pos: p }),
    });
    const guestA = new GuestSession({ transport: peers[0], world: stubWorld(), peerId: 'g-a' });
    new GuestSession({
      transport: peers[1],
      world: stubWorld(),
      onRemotePosition: (_id, p) => seenByB.push(p),
    });

    guestA.publishPosition({ x: 5, y: 41, z: 6, yaw: 1, pitch: 0.2, moving: false });
    await flushBus();

    expect(seenByHost).toHaveLength(1);
    expect(seenByHost[0].id).toBe('g-a');
    expect(seenByHost[0].pos.x).toBeCloseTo(5, 5);
    // 宿主把同一 body 重封为 POSITION 广播：另一访客也能看到 A
    expect(seenByB.length).toBeGreaterThanOrEqual(1);
    expect(seenByB.some((p) => p.id === 'g-a')).toBe(true);
    hostSession.close();
    guestA.close();
  });
});

describe('位置采样与变化过滤（MultiplayerLink）', () => {
  const sample = (over: Partial<PositionSample> = {}): PositionSample => ({
    x: 1,
    y: 40,
    z: 2,
    yaw: 0.5,
    pitch: 0.1,
    moving: false,
    ...over,
  });

  it('开房后按 provider 采样；位移小于门限不重复发', () => {
    const sink = new SinkTransport('host');
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      transportFactory: () => sink,
    });
    let current = sample();
    link.setLocalPositionProvider(() => current);
    link.hostRoom(stubWorld());

    link.samplePosition();
    expect(sink.sent).toBe(1);

    // 微小移动（远小于 1/32 格）→ 不发送
    current = sample({ x: 1.001 });
    link.samplePosition();
    expect(sink.sent).toBe(1);

    // 明显移动 → 发送
    current = sample({ x: 2.5 });
    link.samplePosition();
    expect(sink.sent).toBe(2);

    // moving 状态翻转也要发（决定腿部摆动）
    current = sample({ x: 2.5, moving: true });
    link.samplePosition();
    expect(sink.sent).toBe(3);
    link.dispose();
  });

  it('访客侧采样走 CLIENT_POSITION，到达宿主后入 remotePositions', () => {
    const sink = new SinkTransport('guest');
    const link = new MultiplayerLink({
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
      transportFactory: () => sink,
    });
    link.setLocalPositionProvider(() => sample({ x: 7, y: 42, z: 8 }));
    link.joinRoom(stubWorld(), '');

    expect(sink.sent).toBe(1); // joinRoom 的 HELLO
    link.samplePosition();
    // v10 修复：工厂注入的访客传输也计入 isActive，采样确实发出 CLIENT_POSITION
    expect(sink.sent).toBe(2);
    expect(decodeMessage(sink.last!)?.type).toBe(MESSAGE_TYPE.CLIENT_POSITION);
    expect(link.getRemotePositions().size).toBe(0); // 自己不算他端
    link.dispose();
  });
});

describe('远端玩家渲染（RemotePlayerRenderer）', () => {
  /** 替身模型：只记录收到位姿，不碰 DOM（PlayerModel 依赖 canvas 纹理） */
  class FakeModel implements RemoteAvatarModel {
    readonly group = new THREE.Group();
    readonly calls: Array<{ x: number; yaw: number; moving: boolean }> = [];
    update(pos: THREE.Vector3, yaw: number, _walk: number, moving: boolean): void {
      this.calls.push({ x: pos.x, yaw, moving });
    }
  }

  const setup = () => {
    const scene = new THREE.Scene();
    const latest = new Map<string, NetPosition>();
    const models: FakeModel[] = [];
    const renderer = new RemotePlayerRenderer(
      scene,
      () => latest,
      () => {
        const m = new FakeModel();
        models.push(m);
        return m;
      },
    );
    return { scene, latest, models, renderer };
  };

  it('新位置出现即建模型并随帧趋近；源表移除即摘除', () => {
    const { scene, latest, models, renderer } = setup();
    latest.set('g-1', pos({ id: 'g-1', x: 10, y: 40, z: 10, moving: true }));

    renderer.update(0.016);
    expect(scene.children).toHaveLength(1);
    expect(models).toHaveLength(1);
    expect(models[0].calls[0].x).toBe(10); // 首次出现直接用目标点，不做趋近

    // 目标突变后逐帧趋近（只走一步，不会瞬移）
    latest.set('g-1', pos({ id: 'g-1', x: 20, y: 40, z: 10, moving: true }));
    renderer.update(0.016);
    expect(models[0].calls[1].x).toBeGreaterThan(10);
    expect(models[0].calls[1].x).toBeLessThan(20);
    for (let i = 0; i < 60; i++) renderer.update(0.016);
    expect(models[0].calls.at(-1)!.x).toBeGreaterThan(19.9);
    expect(models[0].calls.at(-1)!.moving).toBe(true);

    latest.delete('g-1');
    renderer.update(0.016);
    expect(scene.children).toHaveLength(0);
    renderer.dispose();
  });

  it('多个远端玩家各自独立建模，互不覆盖', () => {
    const { scene, latest, models, renderer } = setup();
    latest.set('a', pos({ id: 'a', x: 0, y: 40, z: 0 }));
    latest.set('b', pos({ id: 'b', x: 50, y: 40, z: 50 }));
    renderer.update(0.016);
    expect(scene.children).toHaveLength(2);
    expect(models).toHaveLength(2);
    renderer.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('离场与卸载都调用模型自身的 dispose（GPU 资源释放契约）', () => {
    const { latest, models, renderer } = setup();
    latest.set('g-1', pos({ id: 'g-1', x: 0, y: 40, z: 0 }));
    renderer.update(0.016);
    let disposed = 0;
    models[0].dispose = () => {
      disposed += 1;
    };
    latest.delete('g-1');
    renderer.update(0.016); // 源表消失 → 摘除并释放
    expect(disposed).toBe(1);

    latest.set('g-2', pos({ id: 'g-2', x: 1, y: 40, z: 1 }));
    renderer.update(0.016);
    models[1].dispose = () => {
      disposed += 1;
    };
    renderer.dispose();
    expect(disposed).toBe(2);
  });

  it('yaw 沿圆周取最短路径（0 与 2π 之间不绕远）', () => {
    const { latest, models, renderer } = setup();
    latest.set('a', pos({ id: 'a', yaw: 0.1 }));
    for (let i = 0; i < 30; i++) renderer.update(0.016);
    const before = models[0].calls.at(-1)!.yaw;
    latest.set('a', pos({ id: 'a', yaw: Math.PI * 2 - 0.1 }));
    renderer.update(0.016);
    const after = models[0].calls.at(-1)!.yaw;
    // 目标等价于 -0.1：应朝负方向走一步，而不是正向绕一整圈
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(-0.5);
    renderer.dispose();
  });
});
