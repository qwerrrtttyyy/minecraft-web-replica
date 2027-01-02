import { describe, expect, it } from 'vitest';
import type { BlockId } from '../src/core/types';
import { AIR, BlockRegistry, FLOW_MAX_LEVEL, FLOW_WATER_BASE_ID, registerBuiltinBlocks } from '../src/world/blocks';
import {
  canPourWaterAt,
  computeFluidTarget,
  type FluidAccess,
  type FluidFlowOptions,
  FluidFlowSystem,
  isSourceWater,
  resolveFluidIds,
  sampleWaterCurrent,
  scoopWaterBlock,
  waterFullness,
} from '../src/world/fluidFlow';
import { toMeshDef } from '../src/world/meshSource';
import { waterSurfaceY } from '../src/world/meshTypes';

function key(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

interface GridWorld {
  reg: BlockRegistry;
  sys: FluidFlowSystem;
  access: FluidAccess;
  cells: Map<string, BlockId>;
  set(x: number, y: number, z: number, id: BlockId): void;
  setChunkLoader(fn: (x: number, z: number) => boolean): void;
  waterId: BlockId;
  writes: number;
}

function makeGrid(sysOpts?: Partial<FluidFlowOptions>): GridWorld {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const stoneId = reg.byNameGet('stone')!.id;
  const waterId = reg.byNameGet('water')!.id;
  const cells = new Map<string, BlockId>();
  let loader: (x: number, z: number) => boolean = () => true;
  let writes = 0;

  // 默认铺 y=10 实心地面
  for (let x = -64; x <= 64; x++) for (let z = -64; z <= 64; z++) cells.set(key(x, 10, z), stoneId);

  const access: FluidAccess = {
    getBlock(x, y, z) {
      if (!loader(x, z)) return AIR;
      return cells.get(key(x, y, z)) ?? AIR;
    },
    setBlock(x, y, z, id) {
      if (!loader(x, z)) throw new Error(`禁止向未加载区块写入：${x},${y},${z}`);
      const k = key(x, y, z);
      const old = cells.get(k) ?? AIR;
      if (old === id) return false;
      if (id === AIR) cells.delete(k);
      else cells.set(k, id);
      writes++;
      sys.onBlockChanged(x, y, z, old, id);
      return true;
    },
    isChunkLoaded(x, z) {
      return loader(x, z);
    },
  };

  const sys = new FluidFlowSystem({ registry: reg, access, ...sysOpts });
  return {
    reg,
    sys,
    access,
    cells,
    waterId,
    get writes() {
      return writes;
    },
    set(x, y, z, id) {
      access.setBlock(x, y, z, id);
    },
    setChunkLoader(fn) {
      loader = fn;
    },
  };
}

describe('分级水流模拟（FluidFlowSystem）', () => {
  it('方块账本与分级液面高度：flow 388..394、fluidLevel 1..7、高度单调递减、水源恒 0.88', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const source = reg.byNameGet('water')!;
    expect(source.fluidLevel ?? 0).toBe(0);
    expect(waterSurfaceY(toMeshDef(source))).toBe(0.88);
    let prev = 0.88;
    for (let l = 1; l <= FLOW_MAX_LEVEL; l++) {
      const def = reg.get(FLOW_WATER_BASE_ID + l - 1);
      expect(def.name).toBe(`water_flow_${l}`);
      expect(def.fluidLevel).toBe(l);
      expect(def.liquid).toBe(true);
      expect(def.solid).toBe(false);
      expect(def.hidden).toBe(true);
      expect(def.drops).toEqual([]);
      const h = waterSurfaceY(toMeshDef(def));
      expect(h).toBeLessThan(prev);
      expect(h).toBeGreaterThan(0);
      expect(waterFullness(def)).toBe(8 - l);
      prev = h;
    }
  });

  it('水源在平地水平扩散至 L1..L7 并在第 8 格停止，队列最终清空收敛', () => {
    const g = makeGrid();
    g.set(0, 11, 0, g.waterId); // setBlock 走 onBlockChanged 自动唤醒邻域

    let guard = 0;
    while (g.sys.queueSize > 0 && guard < 50) {
      g.sys.tick();
      guard++;
    }
    expect(g.sys.queueSize).toBe(0);
    expect(g.sys.stats.ticks).toBeLessThan(50);

    for (let d = 1; d <= 7; d++) {
      expect(g.access.getBlock(d, 11, 0)).toBe(FLOW_WATER_BASE_ID + d - 1);
      expect(g.access.getBlock(0, 11, d)).toBe(FLOW_WATER_BASE_ID + d - 1);
    }
    expect(g.access.getBlock(8, 11, 0)).toBe(AIR);

    // 收敛后无新写入（幂等稳定）
    const wBefore = g.writes;
    for (let i = 0; i < 10; i++) g.sys.tick();
    expect(g.writes).toBe(wBefore);
  });

  it('竖直瀑布：悬崖空气柱下落为 1 级竖柱，并在底面沿地面继续水平扩散', () => {
    const g = makeGrid();
    g.set(2, 16, 0, g.waterId);

    for (let i = 0; i < 60; i++) g.sys.tick();
    expect(g.sys.queueSize).toBe(0);

    expect(g.access.getBlock(2, 15, 0)).toBe(FLOW_WATER_BASE_ID); // L1
    expect(g.access.getBlock(2, 14, 0)).toBe(FLOW_WATER_BASE_ID);
    expect(g.access.getBlock(2, 11, 0)).toBe(FLOW_WATER_BASE_ID);
    // 落地底柱（上方有液体，eff=0）向四周地面水平供出 L1，外圈再衰减为 L2
    expect(g.access.getBlock(3, 11, 0)).toBe(FLOW_WATER_BASE_ID);
    expect(g.access.getBlock(4, 11, 0)).toBe(FLOW_WATER_BASE_ID + 1);
    // 瀑布中途不分叉楼梯状支毛：y=15 高度处 x=3 必须仍是空气
    expect(g.access.getBlock(3, 15, 0)).toBe(AIR);
  });

  it('取走唯一水源后整片流水在有限拍内干涸为空气（确定性无残留）', () => {
    const g = makeGrid();
    g.set(0, 11, 0, g.waterId);
    g.sys.drain(100);
    expect(g.access.getBlock(3, 11, 0)).not.toBe(AIR);

    const ids = resolveFluidIds(g.reg);
    const res = scoopWaterBlock(g.reg, g.access, ids, 0, 11, 0);
    expect(res).toEqual({ ok: true, infiniteRefill: false });

    g.sys.drain(200);
    expect(g.sys.queueSize).toBe(0);
    for (let x = -10; x <= 10; x++) {
      for (let z = -10; z <= 10; z++) {
        expect(g.access.getBlock(x, 11, z)).toBe(AIR);
      }
    }
  });

  it('2×2 无限水源：铁桶取任一角立即保留水源，孤立单源只取不增殖', () => {
    const g = makeGrid();
    const ids = resolveFluidIds(g.reg);
    for (const [x, z] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ])
      g.set(x, 11, z, g.waterId);

    for (const [x, z] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const res = scoopWaterBlock(g.reg, g.access, ids, x, 11, z);
      expect(res).toEqual({ ok: true, infiniteRefill: true });
      expect(g.access.getBlock(x, 11, z)).toBe(g.waterId);
    }

    // 一字双源夹心：左邻 (0,11,0) 与右邻 (2,11,0) 均为水源 → 中间取水回填
    g.set(-1, 11, 0, g.waterId);
    g.set(2, 11, 0, g.waterId);
    expect(scoopWaterBlock(g.reg, g.access, ids, 1, 11, 0)).toEqual({ ok: true, infiniteRefill: true });

    // 孤立水源不可取成无限水
    g.set(10, 11, 10, g.waterId);
    expect(scoopWaterBlock(g.reg, g.access, ids, 10, 11, 10)).toEqual({ ok: true, infiniteRefill: false });
    expect(g.access.getBlock(10, 11, 10)).toBe(AIR);

    // 流水格不可被铁桶直接取
    g.set(10, 11, 10, FLOW_WATER_BASE_ID);
    expect(scoopWaterBlock(g.reg, g.access, ids, 10, 11, 10).ok).toBe(false);
  });

  it('未加载区块保护：不向未加载区块写入，也不因邻区未加载排空边界水', () => {
    const g = makeGrid();
    g.setChunkLoader((x, z) => x >= 0 && x < 32 && Math.abs(z) < 32);
    g.set(28, 11, 0, g.waterId);

    for (let i = 0; i < 20; i++) g.sys.tick(); // 若写入未加载格 access.setBlock 会直接抛错
    expect(g.access.getBlock(29, 11, 0)).not.toBe(AIR);
    expect(g.access.getBlock(31, 11, 0)).not.toBe(AIR);

    // 模拟上游邻区卸载（x<26 不再加载）→ 边界格不应因读不到上游而干涸
    const beforeId = g.access.getBlock(30, 11, 0);
    expect(beforeId).not.toBe(AIR);
    g.setChunkLoader((x, z) => x >= 26 && x < 32 && Math.abs(z) < 32);
    g.sys.wakeNeighborhood(30, 11, 0);
    for (let i = 0; i < 10; i++) g.sys.tick();
    expect(g.access.getBlock(30, 11, 0)).toBe(beforeId);
  });

  it('玩家顺流推力：静水源区推力为 0，有水位差的流水区推力指向低水位', () => {
    const g = makeGrid();
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) g.set(x, 11, z, g.waterId);
    const still = sampleWaterCurrent(g.reg, g.access.getBlock, 0, 11, 0);
    expect(still).toEqual({ x: 0, z: 0 });

    g.set(-1, 11, 0, FLOW_WATER_BASE_ID + 1);
    g.set(0, 11, 0, FLOW_WATER_BASE_ID + 2);
    g.set(1, 11, 0, FLOW_WATER_BASE_ID + 3);
    const flow = sampleWaterCurrent(g.reg, g.access.getBlock, 0, 11, 0);
    expect(flow.x).toBeGreaterThan(0);
    expect(Math.abs(flow.z)).toBeLessThan(1e-9);
  });

  it('队列与预算有界且确定性：相同操作序列两次运行结果逐格一致', () => {
    const run = () => {
      const g = makeGrid({ maxCellsPerTick: 5, maxQueue: 40 });
      g.set(0, 11, 0, g.waterId);
      g.set(5, 13, 5, g.waterId);
      expect(g.sys.queueSize).toBeLessThanOrEqual(40);
      g.sys.drain(500);
      const snapshot = [...g.cells.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      return { snapshot, stats: g.sys.stats };
    };
    const a = run();
    const b = run();
    expect(a.snapshot).toEqual(b.snapshot);
    expect(a.stats.droppedEnqueues).toBeGreaterThan(0);
    expect(a.stats.droppedEnqueues).toBe(b.stats.droppedEnqueues);
  });

  it('canPourWaterAt 只允许空气或火，computeFluidTarget 纯函数不写世界', () => {
    const g = makeGrid();
    const ids = resolveFluidIds(g.reg);
    expect(canPourWaterAt(regOrThrow(g), g.access, ids, 0, 11, 0)).toBe(true);
    expect(canPourWaterAt(g.reg, g.access, ids, 0, 10, 0)).toBe(false); // 实心石地面
    g.set(0, 11, 0, g.waterId);
    expect(canPourWaterAt(g.reg, g.access, ids, 0, 11, 0)).toBe(false); // 已是水源

    const w = g.writes;
    const target = computeFluidTarget(g.reg, g.access, ids, 1, 11, 0);
    expect(target).toBe(FLOW_WATER_BASE_ID);
    expect(g.writes).toBe(w);
    expect(isSourceWater(g.reg.get(target))).toBe(false);
  });
});

function regOrThrow(g: GridWorld): BlockRegistry {
  return g.reg;
}
