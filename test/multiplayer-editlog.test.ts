/**
 * 联机编辑日志与远端回放回归（Vitest，直接消费 src TS 源码）。
 * 运行：npx vitest run test/multiplayer-editlog.test.ts
 *
 * 覆盖 M1 的纯逻辑面：
 *  - World.applyRemoteEdit 的写入 / 存档口径 / 防回环（不触发 editHook）
 *  - editHook 的来源标注（persist vs system）
 *  - EditLog 的序号定序、跨批次去重、非法条目丢弃、同值幂等
 */
import { describe, expect, it } from 'vitest';
import { EditLog, type NetEdit, type RemoteWorld } from '../src/services/replay/editLog';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { type EditSource, World } from '../src/world/world';

const AIR = 0;
const STONE = 1;
const DIRT = 2;

function makeRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

function makeWorld(registry: BlockRegistry) {
  const generator = {
    generateChunk() {},
    surfaceHeight() {
      return 32;
    },
  };
  const events = { emit() {} };
  return new World(registry, generator, events);
}

/** 记录 editHook 的调用序列，用于验证「本机改动才外发、回放不外发」。 */
function attachHook(world: World) {
  const calls: { k: string; id: number; source: EditSource }[] = [];
  world.editHook = (k, id, source) => {
    calls.push({ k, id, source });
  };
  return calls;
}

/** 纯逻辑存根：只记录被请求的写入，用来单独验证 EditLog 的排序与去重。 */
function makeStubWorld() {
  const writes: { k: string; id: number; persist: boolean }[] = [];
  const state = new Map<string, number>();
  const world: RemoteWorld = {
    applyRemoteEdit(k, id, opts) {
      writes.push({ k, id, persist: opts?.persist ?? true });
      if (state.get(k) === id) return false;
      state.set(k, id);
      return true;
    },
  };
  return { world, writes, state };
}

describe('World 远端回放', () => {
  it('默认按持久编辑写入并进入存档差分', () => {
    const w = makeWorld(makeRegistry());
    expect(w.applyRemoteEdit('5,40,5', STONE)).toBe(true);
    expect(w.getBlock(5, 40, 5)).toBe(STONE);
    expect(w.edits.get('5,40,5')).toBe(STONE);
  });

  it('persist=false 只改世界、不进存档差分', () => {
    const w = makeWorld(makeRegistry());
    expect(w.applyRemoteEdit('5,40,5', STONE, { persist: false })).toBe(true);
    expect(w.getBlock(5, 40, 5)).toBe(STONE);
    expect(w.edits.has('5,40,5')).toBe(false);
  });

  it('回放不触发 editHook（防回环），本机 setBlock 才触发', () => {
    const w = makeWorld(makeRegistry());
    const calls = attachHook(w);

    w.setBlock(1, 40, 1, STONE, true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ k: '1,40,1', id: STONE, source: 'persist' });

    // 模拟收到自己刚播出的那条编辑：不能再次外发
    w.applyRemoteEdit('1,40,1', STONE);
    expect(calls).toHaveLength(1);
  });

  it('record=false 的本机改动标注为 system', () => {
    const w = makeWorld(makeRegistry());
    const calls = attachHook(w);
    w.setBlock(2, 40, 2, STONE, false);
    expect(calls).toEqual([{ k: '2,40,2', id: STONE, source: 'system' }]);
    expect(w.edits.has('2,40,2')).toBe(false);
  });

  it('loadEdits（读档回放）不外发', () => {
    const w = makeWorld(makeRegistry());
    const calls = attachHook(w);
    w.loadEdits([['9,41,9', DIRT]]);
    expect(w.edits.get('9,41,9')).toBe(DIRT);
    expect(calls).toHaveLength(0);
  });

  it('非法坐标串返回 false 且不写世界', () => {
    const w = makeWorld(makeRegistry());
    expect(w.applyRemoteEdit('', STONE)).toBe(false);
    expect(w.applyRemoteEdit('1,2', STONE)).toBe(false);
    expect(w.applyRemoteEdit('a,b,c', STONE)).toBe(false);
    expect(w.applyRemoteEdit('NaN,40,0', STONE)).toBe(false);
  });

  it('负坐标与跨区块坐标与本地写入语义一致', () => {
    const a = makeWorld(makeRegistry());
    const b = makeWorld(makeRegistry());
    const keys = ['-1,10,-1', '-16,11,-16', '15,13,0', '16,14,0'];
    for (const k of keys) {
      const [x, y, z] = k.split(',').map(Number);
      expect(a.setBlock(x, y, z, STONE, true)).toBe(true);
      expect(b.applyRemoteEdit(k, STONE)).toBe(true);
    }
    for (const k of keys) {
      const [x, y, z] = k.split(',').map(Number);
      expect(b.getBlock(x, y, z)).toBe(a.getBlock(x, y, z));
      expect(b.edits.get(k)).toBe(a.edits.get(k));
    }
  });

  it('拒绝非整数与超范围的远端坐标，且不写存档差分', () => {
    const w = makeWorld(makeRegistry());
    expect(w.applyRemoteEdit('1.5,40,1', STONE)).toBe(false); // 小数
    expect(w.applyRemoteEdit('1x,40,1', STONE)).toBe(false); // 非数字段
    expect(w.applyRemoteEdit('1e300,40,1', STONE)).toBe(false); // 科学计数法
    expect(w.applyRemoteEdit('9999999,40,1', STONE)).toBe(false); // 超上限
    expect(w.edits.size).toBe(0);
  });

  it('setBlocks 同样触发编辑外发钩子', () => {
    const w = makeWorld(makeRegistry());
    const calls = attachHook(w);
    expect(
      w.setBlocks([
        [1, 40, 1, STONE],
        [2, 41, 2, DIRT],
      ]),
    ).toBe(2);
    expect(calls.map((c) => [c.k, c.id, c.source])).toEqual([
      ['1,40,1', STONE, 'persist'],
      ['2,41,2', DIRT, 'persist'],
    ]);
  });

  it('同值重复回放是幂等的（第二次返回 false）', () => {
    const w = makeWorld(makeRegistry());
    expect(w.applyRemoteEdit('3,40,3', STONE)).toBe(true);
    expect(w.applyRemoteEdit('3,40,3', STONE)).toBe(false);
  });
});

describe('EditLog', () => {
  it('pushLocal 从 1 开始单调分配序号', () => {
    const log = new EditLog();
    expect(log.head).toBe(0);
    expect(log.pushLocal('0,40,0', STONE, 'persist').seq).toBe(1);
    expect(log.pushLocal('1,40,0', STONE, 'persist').seq).toBe(2);
    expect(log.head).toBe(2);
  });

  it('乱序批次按 seq 升序应用，同格后者覆盖', () => {
    const log = new EditLog();
    const { world, state } = makeStubWorld();
    const batch: NetEdit[] = [
      { seq: 3, k: '0,40,0', id: DIRT, source: 'persist' },
      { seq: 1, k: '0,40,0', id: STONE, source: 'persist' },
      { seq: 2, k: '0,40,0', id: AIR, source: 'persist' },
    ];
    expect(log.applyRemote(world, batch)).toBe(3);
    expect(state.get('0,40,0')).toBe(DIRT);
  });

  it('跨批次丢包：先到的后继暂存，缺口补齐后按序应用且水位保持连续', () => {
    const log = new EditLog();
    const { world, state } = makeStubWorld();
    // seq=2 先到：按既有定序语义仍会应用，但 PROGRESS 必须上报最低缺口（have=0）
    expect(log.applyRemote(world, [{ seq: 2, k: '0,40,0', id: DIRT, source: 'persist' }])).toBe(1);
    expect(log.watermark).toBe(2);
    expect(log.have).toBe(0);
    expect(state.get('0,40,0')).toBe(DIRT);
    // 缺口补齐后，have 追平到最大 seq；迟到的 seq=1 被水位过滤
    expect(log.applyRemote(world, [{ seq: 1, k: '0,40,0', id: STONE, source: 'persist' }])).toBe(0);
    expect(log.have).toBe(2);
    expect(state.get('0,40,0')).toBe(DIRT);
  });

  it('跨批次重复 seq 只应用一次', () => {
    const log = new EditLog();
    const { world, writes } = makeStubWorld();
    const e: NetEdit = { seq: 7, k: '1,40,1', id: STONE, source: 'persist' };
    expect(log.applyRemote(world, [e])).toBe(1);
    expect(log.applyRemote(world, [e])).toBe(0);
    expect(writes).toHaveLength(1);
  });

  it('批次内重复 seq 只应用一次', () => {
    const log = new EditLog();
    const { world, writes } = makeStubWorld();
    const e: NetEdit = { seq: 4, k: '1,40,1', id: STONE, source: 'persist' };
    expect(log.applyRemote(world, [e, e])).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it('source=system 回放时以 persist=false 应用', () => {
    const log = new EditLog();
    const { world, writes } = makeStubWorld();
    log.applyRemote(world, [{ seq: 1, k: '2,40,2', id: STONE, source: 'system' }]);
    expect(writes).toEqual([{ k: '2,40,2', id: STONE, persist: false }]);
  });

  it('丢弃非法条目且不抛异常', () => {
    const log = new EditLog();
    const { world, writes } = makeStubWorld();
    const dirty: readonly unknown[] = [
      null,
      { seq: 0, k: '1,40,1', id: STONE, source: 'persist' },
      { seq: 1.5, k: '1,40,1', id: STONE, source: 'persist' },
      { seq: 2, k: '', id: STONE, source: 'persist' },
      // 16 位迁移后 id=300 合法；用真正越界的 65536 维持「非法条目丢弃」意图
      { seq: 3, k: '1,40,1', id: 65536, source: 'persist' },
      { seq: 4, k: '1,40,1', id: -1, source: 'persist' },
      { seq: 5, k: '1,40,1', id: STONE, source: 'persist' },
    ];
    expect(log.applyRemote(world, dirty as readonly NetEdit[])).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it('迟到的旧 seq 不会覆盖更新的值（水位过滤）', () => {
    const log = new EditLog();
    const { world, state } = makeStubWorld();
    log.applyRemote(world, [{ seq: 5, k: '0,40,0', id: DIRT, source: 'persist' }]);
    // 乱序补到更早的 seq=3：那是过期条目，必须被丢弃
    log.applyRemote(world, [{ seq: 3, k: '0,40,0', id: STONE, source: 'persist' }]);
    expect(state.get('0,40,0')).toBe(DIRT);
  });

  it('真实世界端到端：宿主播出 + 客户端回放后状态一致', () => {
    const reg = makeRegistry();
    const host = makeWorld(reg);
    const client = makeWorld(reg);
    const log = new EditLog();

    // 宿主侧：编辑经 editHook 收集并分配 seq
    const out: NetEdit[] = [];
    host.editHook = (k, id, source) => {
      out.push(log.pushLocal(k, id, source));
    };
    host.setBlock(4, 42, 4, STONE, true);
    host.setBlock(5, 42, 5, DIRT, true);
    host.setBlock(4, 42, 4, AIR, true); // 同一格再改：后写覆盖

    expect(log.applyRemote(client, out)).toBe(3);
    for (const [k, v] of host.edits) {
      const [x, y, z] = k.split(',').map(Number);
      expect(client.getBlock(x, y, z)).toBe(v);
    }
    expect(client.edits.get('4,42,4')).toBe(AIR);
    expect(client.edits.get('5,42,5')).toBe(DIRT);
  });
});
