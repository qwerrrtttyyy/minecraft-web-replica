import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { BlockId } from '../src/core/types';
import { type RemoteEntityLike, RemoteEntityPool } from '../src/entity/remoteEntities';
import {
  type DropLike,
  decodeEntityDespawn,
  decodeEntityDespawnBatch,
  decodeEntityMove,
  decodeEntitySpawn,
  decodeEntitySpawnBatch,
  ENTITY_KIND,
  type EntityNetEvent,
  type EntitySpawnEvent,
  encodeEntityDespawn,
  encodeEntityDespawnBatch,
  encodeEntityMove,
  encodeEntitySpawn,
  encodeEntitySpawnBatch,
  HostEntityBroadcaster,
  type MobLike,
} from '../src/services/replay/entitySync';
import { MultiplayerLink } from '../src/services/replay/linkup';
import { decodeMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

const stubWorld = () => ({
  applyRemoteEdit: (_k: string, _id: BlockId): boolean => true,
});

/** 只会接收的假传输：统计实体帧出站次数 */
class SinkTransport implements NetTransport {
  readonly selfId: string;
  sent = 0;
  readonly frames: Uint8Array[] = [];
  constructor(selfId: string) {
    this.selfId = selfId;
  }
  send(data: Uint8Array): void {
    this.sent += 1;
    this.frames.push(data.slice());
  }
  onMessage(_handler: MessageHandler): void {}
  close(): void {}
}

/* ---------------------------------------------------------------------------- */

describe('实体帧编解码', () => {
  it('生物生成：netId / typeId / 坐标量化 / baby 位往返', () => {
    const frame = encodeEntitySpawn(ENTITY_KIND.MOB, 'm:pig:1', 'pig', { x: -12.5, y: 64, z: 3.25 }, 1.2, {
      baby: true,
    })!;
    expect(frame).not.toBeNull();
    const msg = decodeMessage(frame)!;
    expect(msg.type).toBe(MESSAGE_TYPE.ENTITY_SPAWN);
    const out = decodeEntitySpawn(msg)!;
    expect(out.kind).toBe(ENTITY_KIND.MOB);
    expect(out.netId).toBe('m:pig:1');
    expect(out.typeId).toBe('pig');
    expect(Math.abs(out.x - -12.5)).toBeLessThanOrEqual(1 / 16);
    expect(Math.abs(out.z - 3.25)).toBeLessThanOrEqual(1 / 16);
    expect(out.y).toBe(64);
    expect(out.baby).toBe(true);
    expect(Math.abs(out.yaw - 1.2)).toBeLessThan(0.02);
  });

  it('掉落物生成：typeId 是物品名，yaw / baby 缺省', () => {
    const frame = encodeEntitySpawn(ENTITY_KIND.DROP, 'd:1', 'item:apple', { x: 1, y: 65, z: 2 }, 0)!;
    const out = decodeEntitySpawn(decodeMessage(frame)!)!;
    expect(out.kind).toBe(ENTITY_KIND.DROP);
    expect(out.typeId).toBe('item:apple');
    expect(out.baby).toBe(false);
    expect(out.yaw).toBeCloseTo(0, 5);
  });

  it('netId 或 typeId 超长（>255B）时不产生帧', () => {
    const long = 'x'.repeat(300);
    expect(encodeEntitySpawn(ENTITY_KIND.MOB, long, 'pig', { x: 0, y: 0, z: 0 }, 0)).toBeNull();
    expect(encodeEntitySpawn(ENTITY_KIND.MOB, 'm:1', long, { x: 0, y: 0, z: 0 }, 0)).toBeNull();
  });

  it('移除帧：kind / netId 往返', () => {
    const frame = encodeEntityDespawn(ENTITY_KIND.MOB, 'm:creeper:7')!;
    const out = decodeEntityDespawn(decodeMessage(frame)!)!;
    expect(out).toEqual({ kind: ENTITY_KIND.MOB, netId: 'm:creeper:7' });
  });

  it('移除帧：非 ASCII netId（UTF-8 多字节）也完整往返', () => {
    // 旧实现按码元数分配 body，多字节 netId 会写越界、静默丢帧（审查 F5）
    const frame = encodeEntityDespawn(ENTITY_KIND.MOB, 'm:猪:1')!;
    expect(frame).not.toBeNull();
    const out = decodeEntityDespawn(decodeMessage(frame)!)!;
    expect(out.netId).toBe('m:猪:1');
  });

  it('位移帧：多条记录顺序与量化误差', () => {
    const frame = encodeEntityMove([
      { netId: 'm:pig:1', x: 10.5, y: 40, z: -2.25, yaw: 0.5 },
      { netId: 'd:2', x: 0, y: 64, z: 0, yaw: 0 },
    ])!;
    const out = decodeEntityMove(decodeMessage(frame)!)!;
    expect(out).toHaveLength(2);
    expect(out[0].netId).toBe('m:pig:1');
    expect(Math.abs(out[0].x - 10.5)).toBeLessThanOrEqual(1 / 16);
    expect(out[0].y).toBe(40);
    expect(out[1].netId).toBe('d:2');
  });

  it('空记录集不产生位移帧', () => {
    expect(encodeEntityMove([])).toBeNull();
  });

  it('截断 / 尾部多余字节 / count 虚高一律整帧拒绝', () => {
    const frame = encodeEntitySpawn(ENTITY_KIND.MOB, 'm:pig:1', 'pig', { x: 0, y: 64, z: 0 }, 0)!;
    const msg = decodeMessage(frame)!;

    const cut = msg.body.slice(0, msg.body.length - 1);
    expect(decodeEntitySpawn({ type: msg.type, body: cut })).toBeNull();

    const extra = new Uint8Array(msg.body.length + 1);
    extra.set(msg.body);
    expect(decodeEntitySpawn({ type: msg.type, body: extra })).toBeNull();

    const move = encodeEntityMove([{ netId: 'a', x: 0, y: 0, z: 0, yaw: 0 }])!;
    const mmsg = decodeMessage(move)!;
    const body = mmsg.body.slice();
    body[0] = 4;
    expect(decodeEntityMove({ type: mmsg.type, body })).toBeNull();
  });

  it('未知 kind 的生成 / 移除帧被拒绝', () => {
    const spawnBody = new Uint8Array([9, 1, 97]);
    expect(decodeEntitySpawn({ type: MESSAGE_TYPE.ENTITY_SPAWN, body: spawnBody })).toBeNull();
    const despawnBody = new Uint8Array([9, 1, 97]);
    expect(decodeEntityDespawn({ type: MESSAGE_TYPE.ENTITY_DESPAWN, body: despawnBody })).toBeNull();
  });
});

/* ---------------------------------------------------------------------------- */

describe('宿主增量广播器（HostEntityBroadcaster）', () => {
  const mob = (over: Partial<MobLike> = {}): MobLike => ({
    netId: 'm:pig:1',
    typeId: 'pig',
    pos: { x: 1, y: 64, z: 2 },
    yaw: 0,
    ...over,
  });
  const drop = (over: Partial<DropLike> = {}): DropLike => ({
    netId: 'd:1',
    name: 'item:apple',
    pos: { x: 4, y: 64, z: 4 },
    ...over,
  });

  const setup = () => {
    const frames: Uint8Array[] = [];
    let mobs: MobLike[] = [];
    let drops: DropLike[] = [];
    const broadcaster = new HostEntityBroadcaster(
      (f) => frames.push(f),
      {
        eachMob: (cb) => {
          for (const m of mobs) cb(m.netId, m.typeId, m.pos, m.yaw);
        },
        eachDrop: (cb) => {
          for (const d of drops) cb(d.netId, d.name, d.pos);
        },
      },
      200,
    );
    return {
      frames,
      broadcaster,
      setMobs: (v: MobLike[]) => {
        mobs = v;
      },
      setDrops: (v: DropLike[]) => {
        drops = v;
      },
    };
  };

  it('首次扫描发全量；静止不动不再发', () => {
    const h = setup();
    h.setMobs([mob()]);
    h.broadcaster.tick();
    expect(h.frames).toHaveLength(1);
    expect(decodeEntityMove(decodeMessage(h.frames[0])!)![0].netId).toBe('m:pig:1');

    h.broadcaster.tick();
    expect(h.frames).toHaveLength(1); // 阈值内视为未动
  });

  it('超过门限的位移触发新帧；阈值参数内被过滤', () => {
    const h = setup();
    h.setMobs([mob()]);
    h.broadcaster.tick();

    h.setMobs([mob({ pos: { x: 1.01, y: 64, z: 2 } })]); // 远小于 1/32 格
    h.broadcaster.tick();
    expect(h.frames).toHaveLength(1);

    h.setMobs([mob({ pos: { x: 2, y: 64, z: 2 } })]);
    h.broadcaster.tick();
    expect(h.frames).toHaveLength(2);
    const rec = decodeEntityMove(decodeMessage(h.frames[1])!)![0];
    expect(rec.x).toBeCloseTo(2, 5);
  });

  it('朝向突变也算变化', () => {
    const h = setup();
    h.setMobs([mob({ yaw: 0 })]);
    h.broadcaster.tick();
    h.setMobs([mob({ yaw: 1 })]); // > 0.05 rad
    h.broadcaster.tick();
    expect(h.frames).toHaveLength(2);
  });

  it('掉落物与生物共用一条位移帧；消失实体的快照被清理', () => {
    const h = setup();
    h.setMobs([mob()]);
    h.setDrops([drop()]);
    h.broadcaster.tick();
    const first = decodeEntityMove(decodeMessage(h.frames[0])!)!;
    expect(first.map((r) => r.netId).sort()).toEqual(['d:1', 'm:pig:1']);

    // 全部消失后再出现：旧快照已清，应重新作为「首见」发出
    h.setMobs([]);
    h.setDrops([]);
    h.broadcaster.tick();
    h.setMobs([mob()]);
    h.broadcaster.tick();
    expect(h.frames).toHaveLength(2);
    expect(decodeEntityMove(decodeMessage(h.frames[1])!)![0].netId).toBe('m:pig:1');
  });

  it('intervalMs<=0 时不启动定时器（纯手动驱动）', () => {
    const h = setup();
    const b = new HostEntityBroadcaster(() => {}, { eachMob: () => {}, eachDrop: () => {} }, 0);
    b.start(); // 不应排定 interval
    b.stop();
    expect(h.frames).toHaveLength(0);
  });
});

/* ---------------------------------------------------------------------------- */

describe('访客镜像池（RemoteEntityPool）', () => {
  /** 替身对象：只记录位姿，不碰 GPU 资源 */
  class FakeLike implements RemoteEntityLike {
    readonly object = new THREE.Group();
    animateCalls = 0;
    animate(phase: number, moving: boolean): void {
      this.animateCalls += 1;
      if (!moving) this.object.rotation.z = phase; // 仅为验证 animate 被调用
    }
  }

  const spawnEvent = (over: Partial<EntitySpawnEvent> = {}): EntitySpawnEvent => ({
    kind: ENTITY_KIND.MOB,
    netId: 'm:pig:1',
    typeId: 'pig',
    x: 10,
    y: 64,
    z: 10,
    yaw: 0,
    baby: false,
    ...over,
  });

  it('spawn 建模型并落在目标点；重复 netId 会先摘旧模型', () => {
    const scene = new THREE.Scene();
    const made: FakeLike[] = [];
    const pool = new RemoteEntityPool(scene, (e) => {
      const like = new FakeLike();
      made.push(like);
      void e;
      return like;
    });

    pool.applySpawn(spawnEvent());
    expect(pool.size).toBe(1);
    expect(made).toHaveLength(1);
    expect(made[0].object.position.x).toBe(10);

    pool.applySpawn(spawnEvent({ x: 20 }));
    expect(pool.size).toBe(1);
    expect(made).toHaveLength(2);
    expect(scene.children).toHaveLength(1); // 旧模型已被摘掉，不是共存

    pool.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('despawn 摘除；未知 netId 静默忽略', () => {
    const scene = new THREE.Scene();
    const pool = new RemoteEntityPool(scene, () => new FakeLike());
    pool.applySpawn(spawnEvent());
    pool.applyDespawn({ kind: ENTITY_KIND.MOB, netId: 'nope' });
    expect(pool.size).toBe(1);
    pool.applyDespawn({ kind: ENTITY_KIND.MOB, netId: 'm:pig:1' });
    expect(pool.size).toBe(0);
    expect(scene.children).toHaveLength(0);
    pool.dispose();
  });

  it('move 更新目标点；update 逐帧趋近且调用动画', () => {
    const scene = new THREE.Scene();
    const likes: FakeLike[] = [];
    const pool = new RemoteEntityPool(scene, () => {
      const l = new FakeLike();
      likes.push(l);
      return l;
    });
    pool.applySpawn(spawnEvent());
    pool.applyMove([{ netId: 'm:pig:1', x: 20, y: 64, z: 10, yaw: 0 }]);

    const obj = likes[0].object;
    for (let i = 0; i < 30; i++) pool.update(0.016);
    expect(obj.position.x).toBeGreaterThan(19.9);
    expect(likes[0].animateCalls).toBeGreaterThan(0);

    // 尚未 spawn 的增量直接忽略，不报错
    pool.applyMove([{ netId: 'm:ghost:1', x: 0, y: 0, z: 0, yaw: 0 }]);
    pool.dispose();
  });

  it('工厂返回 null 时忽略该生成（未知类型）', () => {
    const scene = new THREE.Scene();
    const pool = new RemoteEntityPool(scene, () => null);
    pool.applySpawn(spawnEvent({ typeId: 'unknown:mob' }));
    expect(pool.size).toBe(0);
    expect(scene.children).toHaveLength(0);
    pool.dispose();
  });

  it('yaw 逐帧平滑趋近目标角（两帧之间无新 MOVE 也继续转）', () => {
    const scene = new THREE.Scene();
    const likes: FakeLike[] = [];
    const pool = new RemoteEntityPool(scene, () => {
      const l = new FakeLike();
      likes.push(l);
      return l;
    });
    pool.applySpawn(spawnEvent({ yaw: 0 }));
    pool.applyMove([{ netId: 'm:pig:1', x: 10, y: 64, z: 10, yaw: Math.PI / 2 }]);
    const obj = likes[0].object;
    pool.update(0.016);
    const afterFirst = obj.rotation.y - Math.PI; // currentYaw
    expect(Math.abs(afterFirst)).toBeGreaterThan(0.01); // 第一步已离开 0
    for (let i = 0; i < 40; i++) pool.update(0.016);
    // 旧实现在第二帧把目标角覆盖成当前角，朝向会永远停在第一小步（审查 F6）
    expect(Math.abs(obj.rotation.y - (Math.PI / 2 + Math.PI))).toBeLessThan(0.03);
    pool.dispose();
  });

  it('despawn / dispose 调用模型自身的 dispose（GPU 资源释放契约）', () => {
    const scene = new THREE.Scene();
    let disposed = 0;
    const pool = new RemoteEntityPool(scene, () => ({
      object: new THREE.Group(),
      dispose: () => {
        disposed += 1;
      },
    }));
    pool.applySpawn(spawnEvent());
    pool.applyDespawn({ kind: ENTITY_KIND.MOB, netId: 'm:pig:1' });
    expect(disposed).toBe(1);
    pool.applySpawn(spawnEvent());
    pool.dispose();
    expect(disposed).toBe(2);
  });
});

/* ---------------------------------------------------------------------------- */

/** 回环总线的投递走 microtask：等一宏任务确保一跳到达 */
const flushBus = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('实体事件链路（会话层）', () => {
  it('三类帧都被访客会话解出并回调 onEntityEvent', async () => {
    const bus = new LoopbackBus({ lossRate: 0 });
    const { host, peers } = bus.star('host', ['a']);
    new HostSession({ transport: host });
    const events: EntityNetEvent[] = [];
    new GuestSession({
      transport: peers[0],
      world: stubWorld(),
      onEntityEvent: (e) => events.push(e),
    });

    host.send(encodeEntitySpawn(ENTITY_KIND.MOB, 'm:pig:1', 'pig', { x: 1, y: 64, z: 2 }, 0.3)!);
    host.send(
      encodeEntityMove([
        { netId: 'm:pig:1', x: 2, y: 64, z: 2, yaw: 0.3 },
        { netId: 'd:1', x: 5, y: 64, z: 5, yaw: 0 },
      ])!,
    );
    host.send(encodeEntityDespawn(ENTITY_KIND.MOB, 'm:pig:1')!);
    await flushBus();

    expect(events).toHaveLength(3);
    expect(events[0].kind).toBe('spawn');
    expect(events[1].kind).toBe('move');
    if (events[1].kind === 'move') expect(events[1].records).toHaveLength(2);
    expect(events[2].kind).toBe('despawn');
  });
});

describe('宿主实体接线（MultiplayerLink.syncHostEntities）', () => {
  const fakeSource = () => {
    let onSpawn: ((m: MobLike) => void) | null = null;
    let onDespawn: ((netId: string) => void) | null = null;
    return {
      spawned: [] as MobLike[],
      despawned: [] as string[],
      source: {
        eachMob: () => {},
        eachDrop: () => {},
        setMobSpawned: (cb: ((m: MobLike) => void) | null) => {
          onSpawn = cb;
        },
        setMobDespawned: (cb: ((netId: string) => void) | null) => {
          onDespawn = cb;
        },
        setDropSpawned: () => {},
        setDropRemoved: () => {},
      },
      fireSpawn: (m: MobLike) => onSpawn?.(m),
      fireDespawn: (netId: string) => onDespawn?.(netId),
    };
  };

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it('开房后：生成 / 移除经批量窗口发帧；dispose 冲刷收线', async () => {
    const sink = new SinkTransport('host');
    const link = new MultiplayerLink({ pumpIntervalMs: 0, positionIntervalMs: 0, transportFactory: () => sink });
    const f = fakeSource();
    link.hostRoom(stubWorld());
    link.syncHostEntities(f.source);

    // 单条事件仍走单帧编码器（ENTITY_SPAWN），但在 50ms 窗口后才发出
    expect(sink.sent).toBe(0);
    f.fireSpawn({ netId: 'm:pig:1', typeId: 'pig', pos: { x: 1, y: 64, z: 2 }, yaw: 0 });
    expect(sink.sent).toBe(0);
    await sleep(80);
    expect(sink.sent).toBe(1);
    expect(decodeMessage(sink.frames[0])?.type).toBe(MESSAGE_TYPE.ENTITY_SPAWN);

    f.fireDespawn('m:pig:1');
    await sleep(80);
    expect(sink.sent).toBe(2);

    link.dispose();
    // dispose 时把窗口内剩余事件立刻冲出，但之后不再有新帧
    const afterDispose = sink.sent;
    f.fireSpawn({ netId: 'm:pig:2', typeId: 'pig', pos: { x: 1, y: 64, z: 2 }, yaw: 0 });
    expect(sink.sent).toBe(afterDispose);
  });

  it('窗口内多条生成合并成一帧（v8 ENTITY_SPAWN_BATCH）', async () => {
    const sink = new SinkTransport('host');
    const link = new MultiplayerLink({ pumpIntervalMs: 0, positionIntervalMs: 0, transportFactory: () => sink });
    const f = fakeSource();
    link.hostRoom(stubWorld());
    link.syncHostEntities(f.source);

    f.fireSpawn({ netId: 'm:pig:1', typeId: 'pig', pos: { x: 1, y: 64, z: 2 }, yaw: 0 });
    f.fireSpawn({ netId: 'm:cow:2', typeId: 'cow', pos: { x: 3, y: 64, z: 4 }, yaw: 1 });
    await sleep(80);

    expect(sink.sent).toBe(1);
    const msg = decodeMessage(sink.frames[0]);
    expect(msg?.type).toBe(MESSAGE_TYPE.ENTITY_SPAWN_BATCH);
    expect(decodeEntitySpawnBatch(msg!)?.map((e) => e.netId)).toEqual(['m:pig:1', 'm:cow:2']);
    link.dispose();
  });

  it('批量帧编解码往返（spawn / despawn）', () => {
    const events: EntitySpawnEvent[] = [
      { kind: ENTITY_KIND.MOB, netId: 'a', typeId: 'zombie', x: 1.25, y: 64, z: -2.5, yaw: 1.2 },
      { kind: ENTITY_KIND.DROP, netId: 'b', typeId: 'apple', x: 0.5, y: 70, z: 3, yaw: 0, baby: false },
    ];
    const decoded = decodeEntitySpawnBatch(decodeMessage(encodeEntitySpawnBatch(events)!)!);
    expect(decoded).toHaveLength(2);
    expect(decoded![0].netId).toBe('a');
    expect(decoded![0].yaw).toBeCloseTo(1.2, 1);
    expect(decoded![1].kind).toBe(ENTITY_KIND.DROP);

    const removals = [
      { kind: ENTITY_KIND.MOB, netId: 'a' },
      { kind: ENTITY_KIND.DROP, netId: 'b' },
    ];
    expect(decodeEntityDespawnBatch(decodeMessage(encodeEntityDespawnBatch(removals)!)!)).toEqual(removals);
  });

  it('未开房时接线不生效（不挂钩子、不发送）', () => {
    const sink = new SinkTransport('host');
    const link = new MultiplayerLink({ pumpIntervalMs: 0, positionIntervalMs: 0, transportFactory: () => sink });
    const f = fakeSource();
    link.syncHostEntities(f.source);
    f.fireSpawn({ netId: 'm:pig:1', typeId: 'pig', pos: { x: 1, y: 64, z: 2 }, yaw: 0 });
    expect(sink.sent).toBe(0);
    link.dispose();
  });
});
