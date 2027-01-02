import { describe, expect, it } from 'vitest';
import { blockKey, CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { EventService } from '../src/services/events';
import { AIR, BlockRegistry, flowWaterId, registerBuiltinBlocks } from '../src/world/blocks';
import { FluidFlowSystem } from '../src/world/fluidFlow';
import { DefaultGenerator } from '../src/world/generator';
import { meshChunk } from '../src/world/mesher';
import { buildMeshConfig } from '../src/world/meshSource';
import { SnapshotMeshSource } from '../src/world/snapshotSource';
import { World } from '../src/world/world';

function makeRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

function fakeAtlas() {
  const order = new Map<string, number>();
  return {
    uv(name: string): [number, number, number, number] {
      if (!order.has(name)) order.set(name, order.size);
      const i = order.get(name)!;
      const u0 = (i % 16) / 16;
      const v0 = Math.floor(i / 16) / 16;
      return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
    },
    hasTile() {
      return true;
    },
  };
}

describe('分级水面 mesher', () => {
  it('水源顶面恒 0.88，流水 L1..L7 顶面为 0.88*(8-L)/8，相邻液面落差生成阶梯侧面', () => {
    const reg = makeRegistry();
    const waterId = reg.byNameGet('water')!.id;
    const W = CHUNK_SIZE + 2;
    const H = WORLD_HEIGHT;
    const build = (blocks: [number, number, number][]) => {
      const data = new Uint16Array(W * W * H);
      const sky = new Uint8Array(W * W * H).fill(15);
      const block = new Uint8Array(W * W * H);
      const at = (x: number, y: number, z: number) => (y * W + (z + 1)) * W + (x + 1);
      const stone = reg.byNameGet('stone')!.id;
      for (let z = -1; z <= CHUNK_SIZE; z++) {
        for (let x = -1; x <= CHUNK_SIZE; x++) data[at(x, 9, z)] = stone;
      }
      for (const [x, y, z, id] of blocks as [number, number, number, number][]) data[at(x, y, z)] = id;
      return { cx: 0, cz: 0, y0: 0, data, sky, block, known: null };
    };

    // 孤立的四档液面（彼此相距远、上方全空气）
    const blocks: [number, number, number, number][] = [
      [2, 10, 2, waterId],
      [6, 10, 2, flowWaterId(1)],
      [10, 10, 2, flowWaterId(4)],
      [6, 10, 8, flowWaterId(7)],
    ];
    for (const greedy of [false, true]) {
      const out = meshChunk(
        new SnapshotMeshSource(buildMeshConfig(reg, fakeAtlas() as never, greedy, 1), build(blocks)),
      );
      const g = out.water!;
      const P = g.positions as number[];
      const I = g.indices as number[];
      const quadTops: { x: number; z: number; y: number }[] = [];
      for (let q = 0; q < I.length / 6; q++) {
        const b = q * 4;
        const ys = [P[(b + 0) * 3 + 1], P[(b + 1) * 3 + 1], P[(b + 2) * 3 + 1], P[(b + 3) * 3 + 1]];
        const xs = [P[(b + 0) * 3], P[(b + 1) * 3], P[(b + 2) * 3], P[(b + 3) * 3]];
        const zs = [P[(b + 0) * 3 + 2], P[(b + 1) * 3 + 2], P[(b + 2) * 3 + 2], P[(b + 3) * 3 + 2]];
        if (ys.every((v) => Math.abs(v - ys[0]) < 1e-6)) {
          quadTops.push({ x: Math.min(...xs), z: Math.min(...zs), y: ys[0] });
        }
      }
      // 每个格子的顶面应恰好落在对应 y
      const findTop = (cx: number, cz: number) =>
        quadTops.find((t) => Math.abs(t.x + t.z - (cx + cz)) < 1.01 && t.x <= cx + 1e-6 && t.x + 1 >= cx + 1 - 1e-6)?.y;
      expect(findTop(2, 2)).toBeCloseTo(10 + 0.88, 5);
      expect(findTop(6, 2)).toBeCloseTo(10.77, 5);
      expect(findTop(10, 2)).toBeCloseTo(10 + 0.44, 5);
      expect(findTop(6, 8)).toBeCloseTo(10 + 0.11, 5);
    }

    // 水源 (2,10,2) 紧邻 L1 流水 (3,10,2)：两格之间存在 x=3 平面、y∈[10.77, 10.88] 的阶梯竖面，且只出现一次
    const pairOut = meshChunk(
      new SnapshotMeshSource(
        buildMeshConfig(reg, fakeAtlas() as never, false, 1),
        build([
          [2, 10, 2, waterId],
          [3, 10, 2, flowWaterId(1)],
        ]),
      ),
    );
    const P = pairOut.water!.positions as number[];
    const I = pairOut.water!.indices as number[];
    let stepFaces = 0;
    for (let q = 0; q < I.length / 6; q++) {
      const b = q * 4;
      const xs = [P[b * 3], P[(b + 1) * 3], P[(b + 2) * 3], P[(b + 3) * 3]];
      const ys = [P[b * 3 + 1], P[(b + 1) * 3 + 1], P[(b + 2) * 3 + 1], P[(b + 3) * 3 + 1]];
      if (xs.every((x) => Math.abs(x - 3) < 1e-6) && Math.min(...ys) >= 10.77 - 1e-5) {
        expect(Math.min(...ys)).toBeCloseTo(10.77, 5);
        expect(Math.max(...ys)).toBeCloseTo(10.88, 5);
        stepFaces++;
      }
    }
    expect(stepFaces).toBe(1);

    // 两个等高水源相邻：交界处没有任何液液竖面（水面仍为干净的 2 格平面）
    const sameOut = meshChunk(
      new SnapshotMeshSource(
        buildMeshConfig(reg, fakeAtlas() as never, false, 1),
        build([
          [2, 10, 2, waterId],
          [3, 10, 2, waterId],
        ]),
      ),
    );
    const SP = sameOut.water!.positions as number[];
    const SI = sameOut.water!.indices as number[];
    let crossFaces = 0;
    for (let q = 0; q < SI.length / 6; q++) {
      const b = q * 4;
      const xs = [SP[b * 3], SP[(b + 1) * 3], SP[(b + 2) * 3], SP[(b + 3) * 3]];
      if (xs.every((x) => Math.abs(x - 3) < 1e-6)) crossFaces++;
    }
    expect(crossFaces).toBe(0);
  });
});

describe('FluidFlowSystem × 真实 World 集成', () => {
  function setupWorld() {
    const reg = makeRegistry();
    const world = new World(reg, new DefaultGenerator(4242, reg), new EventService());
    const stone = reg.byNameGet('stone')!.id;
    const waterId = reg.byNameGet('water')!.id;
    // 确保一片 3×3 区块列已生成，平台放在足够高处避开地形（y=80）
    for (let cz = -1; cz <= 1; cz++) {
      for (let cx = -1; cx <= 1; cx++) world.ensureChunk(cx, cz);
    }
    const y0 = 80;
    for (let x = -8; x <= 23; x++) {
      for (let z = -8; z <= 23; z++) world.setBlock(x, y0, z, stone, false);
    }
    const fluids = new FluidFlowSystem({
      registry: reg,
      access: {
        getBlock: (x, y, z) => world.getBlock(x, y, z),
        setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
        isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
      },
      // 单测不依赖区块扫描恢复（listChunks 省略时 seedLoadedChunks 为空跑）
      seedChunksPerTick: 0,
    });
    world.blockChangedHook = (x, y, z, oldId, newId) => fluids.onBlockChanged(x, y, z, oldId, newId);
    return { reg, world, stone, waterId, fluids, y0 };
  }

  it('world.setBlock 写入水源通过 blockChangedHook 自动唤醒扩散并收敛，isChunkLoadedAt 判定正确', {
    timeout: 60000,
  }, () => {
    const { world, waterId, fluids, y0 } = setupWorld();
    expect(world.isChunkLoadedAt(2, 2)).toBe(true);
    expect(world.isChunkLoadedAt(999999, 999999)).toBe(false);

    const sx = 4,
      sz = 4,
      sy = y0 + 1;
    expect(fluids.queueSize).toBe(0);
    world.setBlock(sx, sy, sz, waterId);
    // 不手动 enqueue，完全依赖 world.setBlock → blockChangedHook
    expect(fluids.queueSize).toBeGreaterThan(0);
    fluids.drain(200);
    expect(fluids.queueSize).toBe(0);

    for (let l = 1; l <= 7; l++) expect(world.getBlock(sx + l, sy, sz)).toBe(flowWaterId(l));
    expect(world.getBlock(sx + 8, sy, sz)).toBe(AIR);
    expect(world.getBlock(sx, sy, sz)).toBe(waterId);

    // 水源被舀走（普通孤立源）→ 剩余流水失去供水后干涸
    world.setBlock(sx, sy, sz, AIR);
    fluids.drain(200);
    for (let x = sx - 7; x <= sx + 7; x++) {
      for (let z = sz - 7; z <= sz + 7; z++) {
        expect(world.getBlock(x, sy, z), `残留 (${x},${sy},${z})`).toBe(AIR);
      }
    }
  });

  it('applyRemoteEdit 回放远端水源不触发本机 blockChangedHook（权威端模拟，回放无回环）', { timeout: 60000 }, () => {
    const { world, waterId, fluids, y0 } = setupWorld();
    const key = blockKey(6, y0 + 1, 6);
    const okWrite = world.applyRemoteEdit(key, waterId);
    expect(okWrite).toBe(true);
    expect(world.getBlock(6, y0 + 1, 6)).toBe(waterId);
    // 远端回放不触发 blockChangedHook，本机不自行扩散这份远端写入
    expect(fluids.queueSize).toBe(0);
  });
});
