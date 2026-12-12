/**
 * v3 联机性能基线（合成微基准，测量工具，**不挂 verify**）。
 *
 * 口径：只测「协议 / 会话 / 预算」这一层的纯逻辑吞吐，不含渲染、DOM 与 WebRTC。
 * 两个动作各跑固定次数后取总耗时：
 *  A. 访客 → 宿主：注入 PLAYER_STATE 帧（解码 → 权威表 → 转发编码广播）；
 *  B. 宿主 → 全员：实体增量帧（预算记账 + 逐 peer 投递）。
 * N 取 0 / 1 / 3 / 7 四档对照，用来判断后续清扫有没有效。
 *
 * 真实浏览器帧率 / 内存由用户在真机复测，结论记入 docs/EXPERIMENTS.md。
 */

import { describe, it } from 'vitest';
import { pickRemoteTarget } from '../src/plugins/builtin/remoteAttackTarget';
import { type LinkWorld, MultiplayerLink, type TransportFactory } from '../src/services/replay/linkup';
import { encodePlayerStateMessage, MESSAGE_TYPE } from '../src/services/replay/protocol';
import type { NetTransport } from '../src/services/replay/transport';

const stubWorld = (): LinkWorld => ({ applyRemoteEdit: () => true });

interface BenchBus {
  readonly factory: TransportFactory;
  /** 向指定对端注入一帧（模拟收到对端消息） */
  readonly inject: (selfId: string, from: string, data: Uint8Array) => void;
  /** 已建立的对端标识（不含宿主） */
  readonly peers: () => string[];
}

/** 动态星型总线：端点在传输工厂被调用时按需建立（访客标签运行期生成） */
const makeBus = (): BenchBus => {
  const handlers = new Map<string, (from: string, data: Uint8Array) => void>();
  const peerOf = new Map<string, string>();
  const live = new Set<string>(['host']);
  const deliver = (to: string, from: string, data: Uint8Array): void => {
    queueMicrotask(() => handlers.get(to)?.(from, data));
  };
  const factory: TransportFactory = (selfId, _polite, peerId) => {
    peerOf.set(selfId, peerId ?? (selfId === 'host' ? 'guest' : 'host'));
    live.add(selfId);
    return {
      selfId,
      send: (data) => {
        if (selfId === 'host')
          for (const id of live)
            if (id !== 'host') deliver(id, selfId, data);
            else deliver(peerOf.get(selfId)!, selfId, data);
      },
      sendTo: (id, data) => deliver(id, selfId, data),
      onMessage: (h) => handlers.set(selfId, h),
      close: () => {},
      state: () => ({ connection: 'connected', channel: 'open', signaling: 'stable' }),
    } satisfies NetTransport;
  };
  return {
    factory,
    peers: () => [...live].filter((id) => id !== 'host'),
    inject: (selfId, from, data) => handlers.get(selfId)?.(from, data),
  };
};

const FRAMES = 2000;

const run = async (guestCount: number): Promise<{ stateMs: number; entityMs: number; outboundBytes: number }> => {
  const bus = makeBus();
  const opts = {
    transportFactory: bus.factory,
    pumpIntervalMs: 0,
    positionIntervalMs: 0,
    playerStateIntervalMs: 0,
  };
  const host = new MultiplayerLink(opts);
  host.hostRoom(stubWorld());
  // 手动补齐访客侧链路（真实路径里由面板触发 joinRoom；这里只为造出 N 个对端）
  const guests = Array.from({ length: guestCount }, () => {
    const g = new MultiplayerLink(opts);
    g.joinRoom(stubWorld(), '');
    return g;
  });
  await new Promise((r) => setTimeout(r, 0)); // 让在途 HELLO / 信令投递完

  const stateFrame = (i: number): Uint8Array =>
    encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, {
      id: `g-${i % Math.max(1, guestCount)}`,
      hp: 20,
      food: 18,
      armor: 4,
    });

  // A. 访客状态帧上行：解码 → 入表 → 转发广播
  const t0 = performance.now();
  for (let i = 0; i < FRAMES; i++) {
    const peers = bus.peers();
    if (peers.length > 0) bus.inject('host', peers[i % peers.length], stateFrame(i));
  }
  const stateMs = performance.now() - t0;

  // B. 宿主实体增量下行：预算记账 + 逐 peer 复制投递
  const frame = new Uint8Array(64);
  const t1 = performance.now();
  for (let i = 0; i < FRAMES; i++) host.sendEntityFrame(frame);
  const entityMs = performance.now() - t1;
  await new Promise((r) => setTimeout(r, 0));

  const outboundBytes = host.status().outbound?.sentBytes ?? 0;
  for (const g of guests) g.dispose();
  host.dispose();
  return { stateMs, entityMs, outboundBytes };
};

/** 场景 C：访客准星目标解析（按住攻击键时每帧调用一次） */
const runAim = (mobCount: number, rounds: number): number => {
  const players = new Map([['host', { x: 2, y: 1, z: -3 }]]);
  const mobs = new Map<string, { x: number; y: number; z: number }>();
  for (let i = 0; i < mobCount; i++) {
    mobs.set(`m-${i}`, { x: (i % 7) * 1.3 - 4, y: 0.8, z: -2 - Math.floor(i / 7) });
  }
  const input = {
    role: 'guest' as const,
    isActive: true,
    eye: { x: 0, y: 1.6, z: 0 },
    dir: { x: 0, y: 0, z: -1 },
    players,
    // 与真实路径同形：回调遍历（RemoteEntityPool.eachTarget），不构造 Map
    forEachMob: (fn: (id: string, pos: { x: number; y: number; z: number }) => void): void => {
      for (const [id, pos] of mobs) fn(id, pos);
    },
  };
  for (let i = 0; i < 1000; i++) pickRemoteTarget(input); // 预热
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) pickRemoteTarget(input);
  return performance.now() - t0;
};

describe('联机性能基线（合成微基准，不进门禁）', () => {
  it('输出 1 宿主 + N 访客的帧处理开销', async () => {
    const rows: string[] = [];
    for (const n of [0, 1, 3, 7]) {
      await run(n); // 预热，避开首档 JIT
      const { stateMs, entityMs, outboundBytes } = await run(n);
      rows.push(
        `N=${n}：上行 ${stateMs.toFixed(1)}ms / ${FRAMES} 帧，下行 ${entityMs.toFixed(1)}ms / ${FRAMES} 帧` +
          `（出站 ${(outboundBytes / 1024).toFixed(1)} KiB）`,
      );
    }
    const aimRows: string[] = [];
    for (const m of [0, 8, 32]) {
      const ROUNDS_AIM = 20000;
      runAim(m, 1000);
      const ms = runAim(m, ROUNDS_AIM);
      aimRows.push(
        `实体数=${m}：${ms.toFixed(1)}ms / ${ROUNDS_AIM} 次（${((ms / ROUNDS_AIM) * 1000).toFixed(0)}µs/次）`,
      );
    }
    console.log(`[mp-perf] 联机基线\n${rows.join('\n')}\n[mp-perf] 准星目标解析\n${aimRows.join('\n')}`);
  });
});
