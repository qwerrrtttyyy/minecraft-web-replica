/**
 * 寻路与运动层回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：A* 直通 / 绕墙 / 跨 1 格高差 / 落差限制 / 不可达 / 展开上限 / 路径平滑 /
 *       卡住检测重规划。
 */
import { describe, expect, it } from 'vitest';
import { makeTickContext } from '../src/ai/AIContext';
import { Locomotion } from '../src/ai/locomotion';
import type { WorldView } from '../src/ai/Perception';
import { findPath, smoothPath } from '../src/ai/pathfind';

function worldWith(solid: string[] = []): WorldView {
  const set = new Set(solid);
  return {
    getBlock: () => 0,
    isSolidAt: (x: number, y: number, z: number) => set.has(`${x},${y},${z}`),
    surfaceHeight: () => 0,
  };
}

describe('A* 寻路', () => {
  it('空旷地形直通目标', () => {
    const result = findPath(worldWith(), { x: 0, y: 1, z: 0 }, { x: 5, y: 1, z: 0 });
    expect(result.found).toBe(true);
    expect(result.nodes.length).toBeGreaterThan(0);
    const last = result.nodes[result.nodes.length - 1];
    expect(last.x).toBe(5);
    expect(last.z).toBe(0);
  });

  it('起点即终点 → 空路径且 found', () => {
    const result = findPath(worldWith(), { x: 1, y: 1, z: 1 }, { x: 1, y: 1, z: 1 });
    expect(result.found).toBe(true);
    expect(result.nodes.length).toBe(0);
  });

  it('墙有缺口时绕行通过', () => {
    // x=2 处一堵墙，但 z=3 处留了缺口
    const solid = ['2,1,0', '2,1,1', '2,1,2'];
    const result = findPath(worldWith(solid), { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 });
    expect(result.found).toBe(true);
    // 绕行：必然经过 x=2 的某个缺口格（z 不在墙体内）
    expect(result.nodes.some((n) => n.x === 2 && (n.z < 0 || n.z > 2))).toBe(true);
  });

  it('完全封闭的目标不可达', () => {
    const solid = ['4,1,0', '3,1,0', '5,1,0', '4,0,0', '4,2,0'];
    const result = findPath(worldWith(solid), { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 });
    expect(result.found).toBe(false);
  });

  it('目标格是实体 → 直接判不可达', () => {
    const result = findPath(worldWith(['3,1,0']), { x: 0, y: 1, z: 0 }, { x: 3, y: 1, z: 0 });
    expect(result.found).toBe(false);
  });

  it('1 格高差可跨越', () => {
    // x=2 处有 1 格台阶：y=1 实体，y=2 可站
    const solid = ['2,1,0'];
    const result = findPath(worldWith(solid), { x: 0, y: 1, z: 0 }, { x: 4, y: 2, z: 0 });
    expect(result.found).toBe(true);
    expect(result.nodes.some((n) => n.y === 2)).toBe(true);
  });

  it('2 格高差不可跨越', () => {
    const solid = ['2,1,0', '2,2,0'];
    const result = findPath(worldWith(solid), { x: 0, y: 1, z: 0 }, { x: 4, y: 3, z: 0 });
    expect(result.found).toBe(false);
  });

  it('落差超过上限不可通行', () => {
    // 从 y=6 掉到 y=1：落差 5 > maxFall 3
    const result = findPath(worldWith(), { x: 0, y: 6, z: 0 }, { x: 3, y: 1, z: 0 }, { maxFall: 3 });
    expect(result.found).toBe(false);
  });

  it('展开上限触发 → 判不可达（不抛异常）', () => {
    const result = findPath(worldWith(), { x: 0, y: 1, z: 0 }, { x: 40, y: 1, z: 0 }, { maxExpansions: 8 });
    expect(result.found).toBe(false);
    expect(result.expanded).toBeGreaterThan(8);
  });

  it('斜向不切角：两侧正交格被挡则不可斜穿', () => {
    const solid = ['1,1,0'];
    const result = findPath(worldWith(solid), { x: 0, y: 1, z: 0 }, { x: 2, y: 1, z: 1 });
    expect(result.found).toBe(true);
    // 必须先走到 (0,1,1) 再拐向 (1,1,1)，不能从 (0,1,0) 斜穿到 (1,1,1)
    const idxZ = result.nodes.findIndex((n) => n.x === 0 && n.z === 1);
    const idxDiag = result.nodes.findIndex((n) => n.x === 1 && n.z === 1);
    expect(idxZ).toBeGreaterThanOrEqual(0);
    expect(idxDiag).toBeGreaterThan(idxZ);
  });
});

describe('路径平滑', () => {
  it('去掉共线中间点', () => {
    const nodes = [
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 1, z: 0 },
      { x: 2, y: 1, z: 0 },
      { x: 3, y: 1, z: 1 },
    ];
    const smoothed = smoothPath(nodes);
    expect(smoothed.length).toBe(3);
    expect(smoothed[1]).toEqual({ x: 2, y: 1, z: 0 });
  });

  it('长度 ≤ 2 时原样返回', () => {
    const nodes = [
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 1, z: 0 },
    ];
    expect(smoothPath(nodes).length).toBe(2);
  });
});

describe('运动层（路径跟随与卡住检测）', () => {
  function ctxAt(x: number, z: number) {
    const ctx = makeTickContext({ worldSeed: 1, entityId: 1 });
    ctx.entity.pos = { x, y: 1, z };
    ctx.world = worldWith();
    return ctx;
  }

  it('plan 成功后 follow 写入移动意图', () => {
    const loco = new Locomotion({ speed: 1.2 });
    const world = worldWith();
    expect(loco.plan(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }, 0)).toBe(true);
    const ctx = ctxAt(0, 0);
    expect(loco.follow(ctx)).toBe(true);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(true);
    expect(ctx.blackboard.get<number>('moveSpeed')).toBeCloseTo(1.2);
    expect(typeof ctx.blackboard.get<number>('moveYaw')).toBe('number');
  });

  it('无路径时 follow 返回 false 并停住', () => {
    const loco = new Locomotion();
    const ctx = ctxAt(0, 0);
    expect(loco.follow(ctx)).toBe(false);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(false);
  });

  it('卡住检测：连续多次位移不足 → 丢弃路径', () => {
    const loco = new Locomotion({ stuckTicks: 3 });
    const world = worldWith();
    loco.plan(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }, 0);
    const ctx = ctxAt(0, 0);
    loco.follow(ctx);
    expect(loco.follow(ctx)).toBe(true);
    expect(loco.follow(ctx)).toBe(true);
    expect(loco.follow(ctx)).toBe(false);
    expect(loco.hasPath).toBe(false);
  });

  it('重规划预算：每秒内超出次数后拒绝规划', () => {
    const loco = new Locomotion({ replanPerSecond: 1 });
    const world = worldWith();
    expect(loco.plan(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }, 0)).toBe(true);
    expect(loco.plan(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }, 0)).toBe(false);
    expect(loco.plan(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 }, 1.5)).toBe(true);
  });
});
