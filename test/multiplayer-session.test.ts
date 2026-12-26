/**
 * 联机会话与协议回归（Vitest，纯逻辑 + 内存回环传输）。
 * 运行：npx vitest run test/multiplayer-session.test.ts
 *
 * 覆盖会话面：HELLO / WELCOME / PROGRESS / EDIT / BYE 的往返、
 * 多访客隔离、丢包后增量仍可应用、重复投递幂等、坏帧拒绝。
 */
import { describe, expect, it } from 'vitest';
import {
  decodeEditsMessage,
  decodeMessage,
  encodeControl,
  encodeEditsMessage,
  encodePendingEditsMessage,
  MESSAGE_TYPE,
  persistEdits,
} from '../src/services/replay/protocol';
import type { SessionWorld } from '../src/services/replay/session';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

const STONE = 1;
const DIRT = 2;

/** 只保留最终状态的极简世界；足够验证会话层语义 */
function makeStubWorld() {
  const cells = new Map<string, number>();
  const world: SessionWorld = {
    applyRemoteEdit(k, id) {
      if (cells.get(k) === id) return false;
      cells.set(k, id);
      return true;
    },
  };
  return { world, cells };
}

/** 记录出站消息条数，用来断言「已追平就不再补发」 */
class CountingTransport implements NetTransport {
  sentCount = 0;

  constructor(private readonly inner: NetTransport) {}

  get selfId(): string {
    return this.inner.selfId;
  }

  send(data: Uint8Array): void {
    this.sentCount++;
    this.inner.send(data);
  }

  onMessage(handler: MessageHandler): void {
    this.inner.onMessage(handler);
  }

  close(): void {
    this.inner.close();
  }

  state() {
    return this.inner.state?.();
  }
}

/** 回环是异步投递（queueMicrotask），测例统一用 tick() 冲刷 */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function pair(bus: LoopbackBus): [NetTransport, NetTransport] {
  return bus.pair('host', 'guest');
}

describe('协议信封', () => {
  it('控制消息往返可读', () => {
    const msg = decodeMessage(encodeControl(MESSAGE_TYPE.HELLO, { name: '洛恩' }));
    expect(msg).not.toBeNull();
    expect(msg?.type).toBe(MESSAGE_TYPE.HELLO);
    expect(JSON.parse(new TextDecoder().decode(msg?.body))).toEqual({ name: '洛恩' });
  });

  it('编辑帧与 netCodec 共用格式', () => {
    const edits = persistEdits([['1,40,1', STONE]]);
    const msg = decodeMessage(encodeEditsMessage(MESSAGE_TYPE.EDIT, edits));
    expect(decodeEditsMessage(msg as NonNullable<typeof msg>)).toEqual(edits);
  });

  it('CLIENT_EDIT 帧可解出待提交编辑（seq 恒为 0）', () => {
    const pending = [{ k: '-1,40,-2', id: 9, source: 'system' as const }];
    const msg = decodeMessage(encodePendingEditsMessage(MESSAGE_TYPE.CLIENT_EDIT, pending));
    expect(msg?.type).toBe(MESSAGE_TYPE.CLIENT_EDIT);
    expect(decodeEditsMessage(msg as NonNullable<typeof msg>)).toEqual([
      { seq: 0, k: '-1,40,-2', id: 9, source: 'system' },
    ]);
  });

  it('坏 magic / 版本 / 长度不符一律拒绝', () => {
    const good = encodeControl(MESSAGE_TYPE.BYE, undefined);
    const badMagic = good.slice();
    badMagic[0] = 0;
    expect(decodeMessage(badMagic)).toBeNull();

    const badVersion = good.slice();
    badVersion[2] = 99;
    expect(decodeMessage(badVersion)).toBeNull();

    expect(decodeMessage(good.slice(0, 4))).toBeNull();
    expect(decodeMessage(new Uint8Array([...good, 0]))).toBeNull();
  });
});

describe('宿主 / 访客会话', () => {
  it('接受 256 格以内的高层编辑并拒绝 y=256', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    guest.publish('3,180,4', STONE, 'persist');
    await tick();
    expect(host.head).toBe(1);
    guest.publish('3,256,4', STONE, 'persist');
    await tick();
    expect(host.head).toBe(1);
    guest.close();
    host.close();
  });

  it('加入后由 PROGRESS 心跳补齐历史编辑，世界与宿主一致', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);

    const host = new HostSession({ transport: hostT });
    host.publish('1,40,1', STONE, 'persist'); // 访客还没进来：只进 outbox
    expect(host.head).toBe(1);
    await tick();

    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    expect(guest.watermark).toBe(1); // WELCOME 带来了宿主水位
    expect(cells.size).toBe(0); // 但历史编辑要等心跳才补
    guest.tick();
    await tick();
    expect(cells.get('1,40,1')).toBe(STONE);
  });

  it('宿主的增量编辑实时同步到访客', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    host.publish('2,41,2', STONE, 'persist');
    host.publish('3,41,3', DIRT, 'persist');
    host.publish('2,41,2', DIRT, 'persist'); // 同格再改：后写覆盖
    await tick();

    expect(host.head).toBe(3);
    expect(guest.appliedCount).toBe(3);
    expect(cells.get('2,41,2')).toBe(DIRT);
    expect(cells.get('3,41,3')).toBe(DIRT);
  });

  it('只拒绝世界不一致的访客，不广播 BYE 误伤其他玩家', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['good', 'bad']);
    const host = new HostSession({
      transport: hostT,
      world: { generator: { seed: 42 }, planet: { descriptor: { type: 'planet', size: 13_440 } } },
    });
    const goodWorld = makeStubWorld();
    const badWorld = makeStubWorld();
    const good = new GuestSession({
      transport: peers[0],
      world: {
        ...goodWorld.world,
        generator: { seed: 42 },
        planet: { descriptor: { type: 'planet', size: 13_440 } },
      },
      name: 'good',
    });
    const bad = new GuestSession({
      transport: peers[1],
      world: { ...badWorld.world, generator: { seed: 42 }, planet: { descriptor: { type: 'infinite' } } },
      name: 'bad',
    });
    good.start();
    bad.start();
    await tick();

    expect(bad.mismatch).toBe(true);
    expect(good.isClosed).toBe(false);
    expect(good.mismatch).toBe(false);

    host.publish('1,40,1', STONE, 'persist');
    await tick();
    expect(goodWorld.cells.get('1,40,1')).toBe(STONE);
    expect(badWorld.cells.size).toBe(0);
  });

  it('两个访客彼此隔离，宿主广播一次两边都收到', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1', 'g2']);
    const host = new HostSession({ transport: hostT });

    const a = makeStubWorld();
    const b = makeStubWorld();
    const g1 = new GuestSession({ transport: peers[0], world: a.world, name: 'g1' });
    const g2 = new GuestSession({ transport: peers[1], world: b.world, name: 'g2' });
    g1.start();
    g2.start();
    await tick();

    host.publish('7,46,7', STONE, 'persist');
    await tick();

    expect(a.cells.get('7,46,7')).toBe(STONE);
    expect(b.cells.get('7,46,7')).toBe(STONE);
    // 各自的 EditLog 互不可见
    expect(a.cells.size).toBe(1);
    expect(b.cells.size).toBe(1);
    // 空房间基线是 0；收到编辑后水位跟随宿主的 seq
    expect(g1.watermark).toBe(host.head);
    expect(g2.watermark).toBe(host.head);
  });

  it('SNAPSHOT 丢失不影响后续 EDIT 的应用（M2 无重传，靠 seq 去重兜底）', async () => {
    const bus = new LoopbackBus({ lossRate: 1 });
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });

    host.publish('9,50,9', STONE, 'persist');
    guest.start(); // HELLO 也丢了，宿主根本不知道有访客
    await tick();
    expect(cells.size).toBe(0);

    bus.lossRate = 0; // 网络恢复
    host.publish('10,50,10', DIRT, 'persist');
    await tick();
    // 没有 WELCOME/SNAPSHOT，访客仍会应用收到的 EDIT 帧
    expect(cells.get('10,50,10')).toBe(DIRT);
  });

  it('重复投递同一帧不重复改变世界', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    host.publish('5,45,5', STONE, 'persist');
    await tick();
    const first = guest.appliedCount;
    host.publish('6,45,6', STONE, 'persist');
    await tick();
    expect(guest.appliedCount).toBe(first + 1);
    expect(cells.get('5,45,5')).toBe(STONE);
  });

  it('丢包由 PROGRESS 心跳补发修复', async () => {
    const bus = new LoopbackBus({ lossRate: 1 }); // 先全丢，模拟链路瘫痪
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    host.publish('1,40,1', STONE, 'persist');
    host.publish('2,41,2', DIRT, 'persist');
    await tick();
    expect(cells.size).toBe(0); // 确实丢了

    bus.lossRate = 0; // 链路恢复
    guest.tick(); // 上报 have=0 → 宿主补发缺口
    await tick();

    expect(cells.get('1,40,1')).toBe(STONE);
    expect(cells.get('2,41,2')).toBe(DIRT);
    expect(guest.watermark).toBe(2);
  });

  it('追平之后不再重复补发（不产生风暴）', async () => {
    const bus = new LoopbackBus();
    const { host: rawHost, peers } = bus.star('host', ['guest']);
    const counting = new CountingTransport(rawHost);
    const host = new HostSession({ transport: counting });
    const { world } = makeStubWorld();
    const guest = new GuestSession({ transport: peers[0], world });
    guest.start();
    await tick();
    host.publish('1,40,1', STONE, 'persist');
    await tick();
    expect(guest.watermark).toBe(1);

    const before = counting.sentCount;
    guest.tick();
    await tick();
    guest.tick();
    await tick();
    expect(counting.sentCount).toBe(before);
  });

  it('访客中途加入：HELLO + 首个心跳即可拿到全部历史编辑', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['late']);
    const host = new HostSession({ transport: hostT });
    for (let i = 0; i < 5; i++) host.publish(`${i},40,${i}`, STONE, 'persist');
    await tick(); // 还没有访客，广播自然落空

    const { world, cells } = makeStubWorld();
    const guest = new GuestSession({ transport: peers[0], world });
    guest.start();
    await tick();
    guest.tick();
    await tick();

    expect([...cells.values()].filter((v) => v === STONE)).toHaveLength(5);
    expect(guest.watermark).toBe(5);
  });

  it('双向编辑：访客的改动由宿主编号并回广播，两端一致', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1']);
    const hw = makeStubWorld();
    const gw = makeStubWorld();
    const host = new HostSession({
      transport: hostT,
      applyLocal: (k, id) => hw.world.applyRemoteEdit(k, id),
    });
    const guest = new GuestSession({ transport: peers[0], world: gw.world });
    guest.start();
    await tick();

    // 宿主 → 访客
    host.publish('1,40,1', STONE, 'persist');
    await tick();
    expect(gw.cells.get('1,40,1')).toBe(STONE);

    // 访客 → 宿主（microtask 合批，需要多跑一拍）
    guest.publish('2,41,2', DIRT, 'persist');
    await tick();
    await tick();
    expect(hw.cells.get('2,41,2')).toBe(DIRT);
    expect(host.head).toBe(2);

    // 宿主把它回广播出来，访客侧同值幂等
    await tick();
    expect(gw.cells.get('2,41,2')).toBe(DIRT);
  });

  it('访客收到自己编辑的回声不会二次上抛（无回环）', async () => {
    const bus = new LoopbackBus();
    const { host: rawHost, peers } = bus.star('host', ['g1']);
    const counting = new CountingTransport(rawHost);
    const hw = makeStubWorld();
    const gw = makeStubWorld();
    const host = new HostSession({
      transport: counting,
      applyLocal: (k, id) => hw.world.applyRemoteEdit(k, id),
    });
    const guest = new GuestSession({ transport: peers[0], world: gw.world });
    guest.start();
    await tick();
    guest.publish('3,42,3', STONE, 'persist');
    await tick();
    await tick();
    expect(hw.cells.get('3,42,3')).toBe(STONE);
    expect(host.head).toBe(1);

    const before = counting.sentCount;
    await tick();
    await tick();
    guest.tick();
    await tick();
    expect(counting.sentCount).toBe(before); // 回声没有引发新一轮提交
  });

  it('访客不能注入系统事件或非法坐标（宿主权威）', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g1']);
    const hw = makeStubWorld();
    const host = new HostSession({
      transport: hostT,
      applyLocal: (k, id) => hw.world.applyRemoteEdit(k, id),
    });
    const guest = new GuestSession({ transport: peers[0], world: makeStubWorld().world });
    guest.start();
    await tick();

    // 直接对传输层注入伪造的 CLIENT_EDIT：system 来源 / 越界坐标都必须被拒绝
    const forge = (k: string, id: number, source: string) =>
      peers[0].send(encodePendingEditsMessage(MESSAGE_TYPE.CLIENT_EDIT, [{ seq: 0, k, id, source } as never]));
    forge('3,40,3', STONE, 'system');
    forge('9999999,40,3', STONE, 'persist');
    forge('bad-key', STONE, 'persist');
    await tick();
    await tick();

    expect(hw.cells.size).toBe(0);
    expect(host.head).toBe(0);
  });

  it('编辑史压缩后仍能完整重建世界（大量同格改写）', async () => {
    const bus = new LoopbackBus();
    const { host: hostT, peers } = bus.star('host', ['g']);
    const hw = makeStubWorld();
    const gw = makeStubWorld();
    const host = new HostSession({
      transport: hostT,
      applyLocal: (k, id) => hw.world.applyRemoteEdit(k, id),
    });

    // 远超 HISTORY_WINDOW(2000)：只改了少数几格，但改了几千次
    for (let i = 0; i < 2500; i++) host.publish(`${i % 7},40,${i % 3}`, 1 + (i % 5), 'persist');
    expect(host.bufferedEdits).toBeLessThan(2200); // 有界：近窗 + 逐格，而不是 2500 条

    const guest = new GuestSession({ transport: peers[0], world: gw.world });
    guest.start();
    await tick();
    guest.tick(); // have=0 → 宿主用「压缩态」重建
    await tick();

    for (const [k, v] of hw.cells) expect(gw.cells.get(k)).toBe(v);
    expect(guest.watermark).toBe(2500);
  });

  it('坏帧被丢弃并计数，不打断会话', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);
    const { world } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });

    hostT.send(new Uint8Array([0x4d, 0x50, 0x09, 0x01])); // 版本位不符
    await tick();
    expect(guest.rejected).toBe(1);

    hostT.send(new Uint8Array([0, 1, 2])); // 坏 magic
    await tick();
    expect(guest.rejected).toBe(2);
    expect(guest.isClosed).toBe(false); // 会话存活
  });

  it('BYE 让访客进入关闭态', async () => {
    const bus = new LoopbackBus();
    const [hostT, guestT] = pair(bus);
    const host = new HostSession({ transport: hostT });
    const { world } = makeStubWorld();
    const guest = new GuestSession({ transport: guestT, world });
    guest.start();
    await tick();

    host.close();
    await tick();
    expect(guest.isClosed).toBe(true);
  });
});
