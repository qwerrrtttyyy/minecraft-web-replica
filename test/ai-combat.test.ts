/**
 * 战斗与行为回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：目标选择权重、逃跑动作产出移动意图（旧实现的空动作）、
 *       攻击前摇与暴击、远程射击意图、白天寻阴凉、保持距离、吃草。
 */
import { describe, expect, it } from 'vitest';
import { makeTickContext } from '../src/ai/AIContext';
import { AttackPlayer, FleeFrom, Graze, KeepDistance, SeekShade, ShootArrow } from '../src/ai/actions';
import { NodeStatus, type TickContext } from '../src/ai/Node';
import type { WorldView } from '../src/ai/Perception';
import { pickTarget } from '../src/ai/targeting';

function ctxWith(world: WorldView, playerPos = { x: 3, y: 1, z: 0 }): TickContext {
  const ctx = makeTickContext({ worldSeed: 7, entityId: 1 });
  ctx.world = world;
  ctx.entity.pos = { x: 0, y: 1, z: 0 };
  ctx.playerPos = playerPos;
  ctx.dt = 0.05;
  return ctx;
}

const air: WorldView = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 };

describe('战斗 · 目标选择', () => {
  it('更近的目标优先', () => {
    const target = pickTarget([
      { id: 1, pos: { x: 10, y: 1, z: 0 }, distance: 10, hp: 10, maxHp: 10, visible: true },
      { id: 2, pos: { x: 3, y: 1, z: 0 }, distance: 3, hp: 10, maxHp: 10, visible: true },
    ]);
    expect(target?.id).toBe(2);
  });

  it('可见目标优先于不可见目标', () => {
    const target = pickTarget([
      { id: 1, pos: { x: 5, y: 1, z: 0 }, distance: 5, hp: 10, maxHp: 10, visible: false },
      { id: 2, pos: { x: 12, y: 1, z: 0 }, distance: 12, hp: 10, maxHp: 10, visible: true },
    ]);
    expect(target?.id).toBe(2);
  });

  it('血量更低的目标优先', () => {
    const target = pickTarget([
      { id: 1, pos: { x: 6, y: 1, z: 0 }, distance: 6, hp: 10, maxHp: 10, visible: true },
      { id: 2, pos: { x: 6, y: 1, z: 1 }, distance: 6, hp: 2, maxHp: 10, visible: true },
    ]);
    expect(target?.id).toBe(2);
  });

  it('候选为空 → null', () => {
    expect(pickTarget([])).toBeNull();
  });
});

describe('战斗 · 逃跑动作（旧实现不产出移动意图）', () => {
  it('距离不足 → 写入移动意图（moving / moveSpeed / moveYaw）', () => {
    const ctx = ctxWith(air, { x: 3, y: 1, z: 0 });
    const status = new FleeFrom('player', 1.5, 8).tick(ctx);
    expect(status).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(true);
    expect(ctx.blackboard.get<number>('moveSpeed')).toBeCloseTo(1.5);
    expect(typeof ctx.blackboard.get<number>('moveYaw')).toBe('number');
  });

  it('已脱离 → 停下并返回 Success', () => {
    const ctx = ctxWith(air, { x: 30, y: 1, z: 0 });
    expect(new FleeFrom('player', 1.5, 8).tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(false);
  });
});

describe('战斗 · 攻击前摇与暴击', () => {
  it('无前摇时立即出手（旧行为）', () => {
    const ctx = ctxWith(air, { x: 1, y: 1, z: 0 });
    const attack = new AttackPlayer({ damage: 3, cooldown: 1, attackRange: 2 });
    expect(attack.tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get<boolean>('wantAttack')).toBe(true);
  });

  it('有前摇时先站定蓄力，出手后才判定命中', () => {
    const ctx = ctxWith(air, { x: 1, y: 1, z: 0 });
    const attack = new AttackPlayer({ damage: 3, cooldown: 1, attackRange: 2, windup: 0.3 });
    expect(attack.tick(ctx)).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get<boolean>('wantAttack')).toBe(false);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(false);
    ctx.dt = 0.4;
    expect(attack.tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get<boolean>('wantAttack')).toBe(true);
  });

  it('暴击标记写入黑板', () => {
    const ctx = ctxWith(air, { x: 1, y: 1, z: 0 });
    const attack = new AttackPlayer({ damage: 3, cooldown: 1, attackRange: 2, critChance: 1 });
    attack.tick(ctx);
    expect(ctx.blackboard.get<boolean>('wantCrit')).toBe(true);
  });

  it('超出攻击范围 → Failure 并清掉攻击意图', () => {
    const ctx = ctxWith(air, { x: 20, y: 1, z: 0 });
    expect(new AttackPlayer({ damage: 3, attackRange: 2 }).tick(ctx)).toBe(NodeStatus.Failure);
    expect(ctx.blackboard.get<boolean>('wantAttack')).toBe(false);
  });
});

describe('战斗 · 远程射击', () => {
  // 远程箭矢沿用上游 PR #107 的实现：AI 只负责瞄准与冷却，
  // 箭矢经 `entity:shoot` 事件交给组装根的 ArrowManager 结算。
  function shootCtx(world: WorldView, playerPos = { x: 6, y: 1, z: 0 }) {
    const ctx = ctxWith(world, playerPos);
    const log: { type: string; payload: Record<string, unknown> }[] = [];
    ctx.events = {
      emit: (type: string, payload: unknown) => log.push({ type, payload: payload as Record<string, unknown> }),
    } as never;
    return { ctx, log };
  }

  it('视野内且距离合适 → 发 entity:shoot 事件（方向为单位向量）', () => {
    const { ctx, log } = shootCtx(air);
    const status = new ShootArrow({ damage: 2, cooldown: 1, range: 16, speed: 22 }).tick(ctx);
    expect(status).toBe(NodeStatus.Success);
    const shot = log.find((l) => l.type === 'entity:shoot');
    expect(shot).toBeDefined();
    const p = shot?.payload as { dx: number; dy: number; dz: number; damage: number };
    expect(Math.hypot(p.dx, p.dy, p.dz)).toBeCloseTo(1);
    expect(p.damage).toBe(2);
  });

  it('距离太远 → Failure（超出射程不射）', () => {
    const { ctx, log } = shootCtx(air, { x: 30, y: 1, z: 0 });
    expect(new ShootArrow({ range: 16 }).tick(ctx)).toBe(NodeStatus.Failure);
    expect(log.find((l) => l.type === 'entity:shoot')).toBeUndefined();
  });

  it('被墙挡住 → Failure（需要视线）', () => {
    const world: WorldView = {
      getBlock: () => 0,
      // 视线按眼睛高度判定（脚底 y=1 → 视线 y=2.5），墙要落在视线上才挡得住
      isSolidAt: (x, y, z) => x === 3 && y === 2 && z === 0,
      surfaceHeight: () => 0,
    };
    const { ctx, log } = shootCtx(world);
    expect(new ShootArrow({ range: 16 }).tick(ctx)).toBe(NodeStatus.Failure);
    expect(log.find((l) => l.type === 'entity:shoot')).toBeUndefined();
  });

  it('冷却中 → Running 且不重复发射', () => {
    const { ctx, log } = shootCtx(air);
    const shoot = new ShootArrow({ cooldown: 5, range: 16 });
    expect(shoot.tick(ctx)).toBe(NodeStatus.Success);
    expect(shoot.tick(ctx)).toBe(NodeStatus.Running);
    expect(log.filter((l) => l.type === 'entity:shoot')).toHaveLength(1);
  });
});

describe('战斗 · 白天寻阴凉与保持距离', () => {
  it('头顶有遮蔽 → Success 且站定', () => {
    const world: WorldView = {
      getBlock: () => 0,
      isSolidAt: (x, y, z) => x === 0 && y === 3 && z === 0,
      surfaceHeight: () => 0,
    };
    const ctx = ctxWith(world);
    expect(new SeekShade({ speed: 1.2 }).tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(false);
  });

  it('没有遮蔽 → 向最近的阴凉格移动', () => {
    const world: WorldView = {
      getBlock: () => 0,
      isSolidAt: (x, y, z) => x === 4 && y === 3 && z === 0,
      surfaceHeight: () => 0,
    };
    const ctx = ctxWith(world);
    expect(new SeekShade({ speed: 1.2 }).tick(ctx)).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(true);
  });

  it('太近 → 后退；太远 → 靠近；区间内 → 站定', () => {
    const near = ctxWith(air, { x: 1, y: 1, z: 0 });
    new KeepDistance({ minDist: 4, maxDist: 12, speed: 1.2 }).tick(near);
    expect(near.blackboard.get<boolean>('moving')).toBe(true);

    const far = ctxWith(air, { x: 20, y: 1, z: 0 });
    new KeepDistance({ minDist: 4, maxDist: 12, speed: 1.2 }).tick(far);
    expect(far.blackboard.get<boolean>('moving')).toBe(true);

    const mid = ctxWith(air, { x: 8, y: 1, z: 0 });
    const status = new KeepDistance({ minDist: 4, maxDist: 12 }).tick(mid);
    expect(status).toBe(NodeStatus.Success);
    expect(mid.blackboard.get<boolean>('moving')).toBe(false);
  });
});

describe('觅食 · 吃草', () => {
  it('吃草期间停止移动并标记 grazing', () => {
    const ctx = ctxWith(air);
    const graze = new Graze({ duration: 0.2 });
    expect(graze.tick(ctx)).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get<boolean>('grazing')).toBe(true);
    expect(ctx.blackboard.get<boolean>('moving')).toBe(false);
    ctx.dt = 0.3;
    expect(graze.tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get<boolean>('grazing')).toBe(false);
  });
});
