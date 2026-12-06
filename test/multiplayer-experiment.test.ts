/**
 * PR-4 联机多访客受控实验（合成基准，确定性，不含墙钟阈值）。
 *
 * 场景：1 宿主 + N 访客，固定流量序列（位置 15 帧/轮、编辑 5 条/轮、实体生成 5 帧/轮），
 * 对照「单人基线」「三人无预算」「三人正常预算」「三人极小预算」四种形态，断言三件事：
 *   1. 无预算时非关键出站字节随人数线性放大（复现问题）；
 *   2. 预算只作用于非关键帧——任何档下 EDIT 都零丢弃且会话收敛；
 *   3. 极小预算把表现层丢掉后，权威链路不受影响（位置只是收不到，世界仍追平）。
 *
 * 真实浏览器帧率 / 内存对照不在本文件：测量工具不挂 verify 的惯例见 docs/EXPERIMENTS.md。
 * 本文件是「带宽与丢弃策略」的可复现证据；帧率由用户在真机复测。
 */
import { describe, expect, it } from 'vitest';
import type { BlockId } from '../src/core/types';
import { ENTITY_KIND, encodeEntitySpawn } from '../src/services/replay/entitySync';
import { OutboundBudget, type OutboundClass } from '../src/services/replay/outboundBudget';
import { encodePositionsMessage } from '../src/services/replay/position';
import { MESSAGE_TYPE } from '../src/services/replay/protocol';
import { GuestSession, HostSession } from '../src/services/replay/session';
import { LoopbackBus, type MessageHandler, type NetTransport } from '../src/services/replay/transport';

const stubWorld = () => ({ applyRemoteEdit: (_k: string, _id: BlockId): boolean => true });

/** 清空回环总线里的在途 microtask 投递 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const NO_SLOW: ReadonlySet<string> = new Set();

/**
 * 带预算的宿主聚合传输：语义对齐真实装配（linkup 注入 HostTransport）。
 * 回环总线的星型是「host 端点持有全部访客引用」，所以广播 / 定向都走 host 端点：
 *  - `send` 广播且不记账预算（critical：编辑 / 成员 / 房间控制）；
 *  - `sendOut` 广播但逐 peer 过预算窗口；`sendOutTo` 定向补发同样记账；
 *  - `bytes` 统计**实际送达**的分类字节，`drops` 来自预算统计。
 */
class BudgetedHostTransport implements NetTransport {
  readonly selfId = 'host';
  readonly bytes: Record<OutboundClass, number> = { critical: 0, resync: 0, position: 0, entity: 0 };

  constructor(
    private readonly wire: NetTransport,
    private readonly peerIds: readonly string[],
    private readonly budget: OutboundBudget,
    private readonly slowPeers: () => ReadonlySet<string>,
  ) {}

  send(data: Uint8Array): void {
    this.wire.send(data); // host 端点广播给所有访客
    this.bytes.critical += data.length * this.peerIds.length;
  }

  sendOut(data: Uint8Array, cls: OutboundClass): void {
    const slow = this.slowPeers();
    for (const id of this.peerIds) {
      if (slow.has(id)) continue;
      if (!this.budget.charge(id, data.length, cls)) continue;
      this.wire.sendTo!(id, data);
      this.bytes[cls] += data.length;
    }
  }

  sendOutTo(peerId: string, data: Uint8Array, cls: OutboundClass): void {
    // 与生产 HostTransport.sendOutTo 对齐：resync 豁免慢 peer 降级（防新加入者死锁）
    if (cls !== 'resync' && this.slowPeers().has(peerId)) return;
    if (!this.peerIds.includes(peerId)) return;
    if (!this.budget.charge(peerId, data.length, cls)) return;
    this.wire.sendTo!(peerId, data);
    this.bytes[cls] += data.length;
  }

  onMessage(handler: MessageHandler): void {
    this.wire.onMessage(handler);
  }

  close(): void {}
}

interface ArmResult {
  readonly bytes: Record<OutboundClass, number>;
  readonly drops: Readonly<Record<'resync' | 'position' | 'entity', number>>;
  /** 各访客最终水位（已回放到的最大 seq） */
  readonly watermarks: number[];
  readonly head: number;
  /** 访客实际收到的位置帧条数（表现层交付量） */
  readonly receivedPositions: number;
}

const POSITIONS_PER_ROUND = 15;
const EDITS_PER_ROUND = 5;
const SPAWNS_PER_ROUND = 5;
const ROUNDS = 4;

/** 跑一轮固定流量的合成会话；`maxBytesPerWindow<=0` 表示关闭预算 */
const runArm = async (peerCount: number, maxBytesPerWindow: number): Promise<ArmResult> => {
  const ids = Array.from({ length: peerCount }, (_, i) => `g${i}`);
  const bus = new LoopbackBus({ lossRate: 0 });
  const { host, peers } = bus.star('host', ids);
  const budget = new OutboundBudget({ windowMs: 1_000_000, maxBytesPerWindow });
  const transport = new BudgetedHostTransport(host, ids, budget, () => NO_SLOW);
  const session = new HostSession({
    transport,
    capacity: 8,
    sendOut: (data, cls, peerId) =>
      peerId !== undefined ? transport.sendOutTo(peerId, data, cls) : transport.sendOut(data, cls),
  });

  let receivedPositions = 0;
  const guests = peers.map(
    (t, i) =>
      new GuestSession({
        transport: t,
        world: stubWorld(),
        peerId: ids[i],
        onRemotePosition: () => {
          receivedPositions += 1;
        },
      }),
  );
  for (const g of guests) g.start();
  await flush();

  for (let r = 0; r < ROUNDS; r++) {
    for (let i = 0; i < POSITIONS_PER_ROUND; i++) {
      session.publishPosition({ x: i / 16, y: 64, z: -2, yaw: 0, pitch: 0, moving: false });
    }
    for (let i = 0; i < EDITS_PER_ROUND; i++) {
      session.publish(`${r * EDITS_PER_ROUND + i},64,${1 + (i % 3)}`, 1, 'persist');
    }
    for (let i = 0; i < SPAWNS_PER_ROUND; i++) {
      const frame = encodeEntitySpawn(
        ENTITY_KIND.MOB,
        `m:pig:${r * SPAWNS_PER_ROUND + i}`,
        'pig',
        { x: i, y: 64, z: 2 },
        0,
      );
      if (frame) transport.sendOut(frame, 'entity');
    }
    await flush(); // EDIT / 实体帧到访客并回放
    for (const g of guests) g.tick(); // PROGRESS 心跳（宿主据此补发缺口）
    await flush(); // 补发逻辑跑完
  }

  return {
    bytes: { ...transport.bytes },
    drops: budget.stats().drops,
    watermarks: guests.map((g) => g.watermark),
    head: session.head,
    receivedPositions,
  };
};

describe('联机多访客出站带宽实验（合成基准）', () => {
  it('无预算时非关键出站随人数线性放大', async () => {
    const solo = await runArm(1, 0);
    const trio = await runArm(3, 0);
    // 广播 = N 份拷贝：位置与实体帧约 3 倍
    expect(trio.bytes.position).toBeGreaterThan(solo.bytes.position * 2.5);
    expect(trio.bytes.entity).toBeGreaterThan(solo.bytes.entity * 2.5);
    // 编辑同样按人头复制（critical 不走预算，但带宽仍然放大）
    expect(trio.bytes.critical).toBeGreaterThan(solo.bytes.critical);
  });

  it('正常预算（64KiB/窗口）下不丢帧且全员收敛', async () => {
    const r = await runArm(3, 64 * 1024);
    expect(r.drops.position + r.drops.entity + r.drops.resync).toBe(0);
    expect(r.head).toBe(ROUNDS * EDITS_PER_ROUND);
    for (const w of r.watermarks) expect(w).toBe(r.head);
  });

  it('极小预算：丢的全是非关键帧，EDIT 零丢弃且会话仍收敛', async () => {
    const r = await runArm(3, 200);
    expect(r.drops.position + r.drops.entity).toBeGreaterThan(0);
    // 表现层真的被削掉：位置帧交付量远小于发布量 × 人数
    const published = ROUNDS * POSITIONS_PER_ROUND * 3;
    expect(r.receivedPositions).toBeLessThan(published);
    // 权威数据零影响：编辑全部送达，水位追平宿主
    expect(r.bytes.critical).toBeGreaterThan(0);
    expect(r.head).toBe(ROUNDS * EDITS_PER_ROUND);
    for (const w of r.watermarks) expect(w).toBe(r.head);
  });

  it('位置帧编码后单条十几到二十几字节（高频帧的小体量前提）', () => {
    const frame = encodePositionsMessage(MESSAGE_TYPE.POSITION, [
      { id: 'host', x: 1.5, y: 64, z: -2.25, yaw: 1, pitch: 0, moving: false },
    ])!;
    expect(frame.length).toBeGreaterThan(8);
    expect(frame.length).toBeLessThan(24);
  });
});
