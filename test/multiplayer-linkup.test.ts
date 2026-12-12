/**
 * 联机编排回归（Vitest，注入假传输，不依赖 WebRTC）。
 * 运行：npx vitest run test/multiplayer-linkup.test.ts
 *
 * 验证插件实际驱动的那层语义：
 *  - 创建房间后 world.editHook 被挂上，本机编辑被分配 seq 并广播
 *  - 访客收到编辑帧后回放进自己的世界（含水位推进）
 *  - dispose 清空 editHook / 关闭会话与传输（可选模式无残留）
 */
import { describe, expect, it } from 'vitest';
import { decodeEntitySpawn, type MobLike } from '../src/services/replay/entitySync';
import {
  type HostEntitySource,
  type LinkWorld,
  MultiplayerLink,
  trimSignalsWhenConnected,
} from '../src/services/replay/linkup';
import { acquireWorldSimulation, worldSimulationPolicy } from '../src/services/replay/policy';
import { decodeEditsMessage, decodeMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';

/** 记录出站帧、可由测试主动注入入站帧的最小传输 */
class FakeTransport implements NetTransport {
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

  /** 测试侧模拟「收到对端发来的帧」 */
  receive(from: string, data: Uint8Array): void {
    this.handler?.(from, data);
  }
}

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

describe('MultiplayerLink', () => {
  it('创建房间会挂上 editHook，并把本机编辑编码成 EDIT 帧播出', () => {
    const transport = new FakeTransport('host');
    const link = new MultiplayerLink({ transportFactory: () => transport, pumpIntervalMs: 0 });
    const { world } = stubWorld();

    link.hostRoom(world);
    expect(link.role).toBe('host');
    expect(world.editHook).toBeTypeOf('function');

    world.editHook?.('1,40,1', 5, 'persist');
    world.editHook?.('2,41,2', 6, 'system');

    expect(transport.sent).toHaveLength(2);
    const first = decodeMessage(transport.sent[0]);
    expect(first?.type).toBe(MESSAGE_TYPE.EDIT);
    expect(decodeEditsMessage(first as NonNullable<typeof first>)).toEqual([
      { seq: 1, k: '1,40,1', id: 5, source: 'persist' },
    ]);
    const second = decodeMessage(transport.sent[1]);
    expect(decodeEditsMessage(second as NonNullable<typeof second>)).toEqual([
      { seq: 2, k: '2,41,2', id: 6, source: 'system' },
    ]);
  });

  it('重复创建房间是 no-op，不会覆盖已有钩子', () => {
    const transport = new FakeTransport('host');
    const link = new MultiplayerLink({ transportFactory: () => transport, pumpIntervalMs: 0 });
    const { world } = stubWorld();
    link.hostRoom(world);
    const hook = world.editHook;
    link.hostRoom(stubWorld().world);
    expect(world.editHook).toBe(hook);
  });

  it('访客回放宿主帧并推进水位', () => {
    const hostT = new FakeTransport('host');
    const guestT = new FakeTransport('guest');
    const host = new MultiplayerLink({ transportFactory: () => hostT, pumpIntervalMs: 0 });
    const guest = new MultiplayerLink({ transportFactory: () => guestT, pumpIntervalMs: 0 });

    const hw = stubWorld();
    const gw = stubWorld();
    host.hostRoom(hw.world);
    hw.world.editHook?.('3,42,3', 9, 'persist');

    guest.joinRoom(gw.world, '');
    expect(guest.role).toBe('guest');
    // HELLO 先出去，随后喂入宿主那帧
    guestT.receive('host', hostT.sent[0]);

    expect(gw.cells.get('3,42,3')).toBe(9);
    expect(guest.status().progress).toBe(1);

    guest.dispose(); // 归还「停掉本地世界系统」的策略位，避免污染后续用例
    host.dispose();
  });

  it('dispose 清空 editHook 并关闭传输（可选模式无残留）', () => {
    const transport = new FakeTransport('host');
    const link = new MultiplayerLink({ transportFactory: () => transport, pumpIntervalMs: 0 });
    const { world } = stubWorld();
    link.hostRoom(world);

    link.dispose();
    expect(world.editHook).toBeUndefined();
    expect(transport.closed).toBe(true);
    expect(link.isActive).toBe(false);
    expect(link.status().roleName).toBe('未连接');
  });

  it('syncHostEntities：未开房静默、开房后接线并经批量窗口发出生成帧', async () => {
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    const transport = new FakeTransport('host');
    const link = new MultiplayerLink({ transportFactory: () => transport, pumpIntervalMs: 0 });
    const { world } = stubWorld();
    let mobCb: ((e: MobLike) => void) | null = null;
    let despawnCb: ((netId: string) => void) | null = null;
    const source: HostEntitySource = {
      eachMob: () => {},
      eachDrop: () => {},
      setMobSpawned: (cb) => {
        mobCb = cb;
      },
      setMobDespawned: (cb) => {
        despawnCb = cb;
      },
      setDropSpawned: () => {},
      setDropRemoved: () => {},
    };

    // setup 期调用（旧生产顺序）：isActive=false，必须无操作（审查 F2）
    link.syncHostEntities(source);
    expect(mobCb).toBeNull();

    // 开房后再接：这才真正接线（真实装配见 builtin/multiplayer 的 onHost）
    link.hostRoom(world);
    const stop = link.syncHostEntities(source);
    expect(typeof stop).toBe('function');
    expect(mobCb).not.toBeNull();
    // 幂等：重复调用返回同一个反接线函数，不叠加广播器
    expect(link.syncHostEntities(source)).toBe(stop);

    mobCb?.({ netId: 'm:pig:1', typeId: 'pig', pos: { x: 1, y: 64, z: 2 }, yaw: 0, baby: false });
    await sleep(80); // v8：生成帧走 50ms 批量窗口
    const msg = decodeMessage(transport.sent.at(-1)!);
    expect(msg?.type).toBe(MESSAGE_TYPE.ENTITY_SPAWN);
    expect(decodeEntitySpawn(msg!)?.netId).toBe('m:pig:1');

    despawnCb?.('m:pig:1');
    await sleep(80);
    expect(decodeMessage(transport.sent.at(-1)!)?.type).toBe(MESSAGE_TYPE.ENTITY_DESPAWN);

    stop(); // 反接线还原钩子
    expect(mobCb).toBeNull();
    link.dispose();
  });

  it('加入房间会停掉本地世界系统模拟，dispose 精确归还', () => {
    expect(worldSimulationPolicy.simulateWorldSystems).toBe(true);
    const release = acquireWorldSimulation(false);
    expect(worldSimulationPolicy.simulateWorldSystems).toBe(false);
    release();
    expect(worldSimulationPolicy.simulateWorldSystems).toBe(true);
    // 重复释放不产生副作用
    release();
    expect(worldSimulationPolicy.simulateWorldSystems).toBe(true);
  });

  it('访客侧挂上 editHook：本机编辑被提交（不分配 seq）', () => {
    const transport = new FakeTransport('guest');
    const link = new MultiplayerLink({ transportFactory: () => transport, pumpIntervalMs: 0 });
    const { world } = stubWorld();
    link.joinRoom(world, '');

    expect(world.editHook).toBeTypeOf('function');
    world.editHook?.('5,44,5', 7, 'system');
    return Promise.resolve().then(() => {
      const msg = decodeMessage(transport.sent.at(-1));
      expect(msg?.type).toBe(MESSAGE_TYPE.CLIENT_EDIT);
      const edits = decodeEditsMessage(msg as NonNullable<typeof msg>);
      expect(edits?.[0]).toMatchObject({ k: '5,44,5', id: 7, source: 'system', seq: 0 });
      link.dispose();
    });
  });

  it('通道建立后会清空累积信令文本', () => {
    const produced = [{ description: { type: 'offer', sdp: 'v=0' } }];
    expect(trimSignalsWhenConnected('connecting', produced)).toBe(false);
    expect(produced).toHaveLength(1);
    expect(trimSignalsWhenConnected('open', produced)).toBe(true);
    expect(produced).toHaveLength(0);
    expect(trimSignalsWhenConnected('open', produced)).toBe(false);
  });

  it('status 在未连接时给出可读状态而非抛错', () => {
    const link = new MultiplayerLink({ transportFactory: () => new FakeTransport('x') });
    const s = link.status();
    expect(s.role).toBe('none');
    expect(s.channel).toBe('new');
    expect(Array.isArray(s.logs)).toBe(true);
  });
});
