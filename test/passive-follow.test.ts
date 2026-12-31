/**
 * P5-10 幼崽跟随（FollowKin）回归。
 *
 * 覆盖：
 * 1. 原语语义：朝最近同类成体移动、只认成体、超半径放弃、无同类回落、超时放弃、追上停定；
 * 2. 确定性：同种子两次 AIService 场景逐帧一致；
 * 3. 行为树接入：5 份育种物种配置可编译，follow 目标分支与 FollowKin 原语存在；
 * 4. 性能：批量幼崽同屏单帧开销（min-of-5 均值，沿用 ai-perf 口径）。
 */
import { describe, expect, it } from 'vitest';
import type { EntityLike } from '../src/ai/AIComponent';
import { makeTickContext } from '../src/ai/AIContext';
import { AIService } from '../src/ai/AIService';
import { FollowKin } from '../src/ai/actions';
import { BehaviorTree, defaultRegistry } from '../src/ai/BehaviorTree';
import { chickenBehavior, cowBehavior, pigBehavior, rabbitBehavior, sheepBehavior } from '../src/ai/behaviors';
import { NodeStatus, type TickContext } from '../src/ai/Node';
import { createSensorSnapshot, type NearbyEntity } from '../src/ai/sensors';
import { AI_PERCEPTION, BREED } from '../src/core/tuning';

/** 具备幼体概念的物种 = BREED_FOODS 白名单且已接行为树者。 */
const FOLLOW_SPECIES: Array<[string, { root: unknown; goals?: Record<string, unknown> }]> = [
  ['cow', cowBehavior],
  ['chicken', chickenBehavior],
  ['rabbit', rabbitBehavior],
  ['pig', pigBehavior],
  ['sheep', sheepBehavior],
];

const world = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 };
const events = { emit: () => undefined };

function kin(id: number, x: number, z: number, baby = false): NearbyEntity {
  return { id, typeId: 'cow', pos: { x, y: 1, z }, distance: Math.hypot(x, z), baby };
}

/** 直接驱动 FollowKin 的最小上下文。 */
function followCtx(opts: { x?: number; z?: number; baby?: boolean; nearby?: NearbyEntity[] }): TickContext {
  const c = makeTickContext({ worldSeed: 3, entityId: 1 });
  c.entity = { id: 1, pos: { x: opts.x ?? 0, y: 1, z: opts.z ?? 0 }, type: { id: 'cow' }, baby: opts.baby ?? true };
  c.dt = 0.05;
  c.sensors = createSensorSnapshot();
  for (const n of opts.nearby ?? []) c.sensors.nearby.push(n);
  return c;
}

/** 按黑板意图推进位置（与实体层口径一致：forward = (-sin yaw, -cos yaw)）。 */
function integrate(ctx: TickContext, dt: number): void {
  const bb = ctx.blackboard;
  if (bb.get('moving') !== true) return;
  const speed = bb.get<number>('moveSpeed') ?? 0;
  const yaw = bb.get<number>('moveYaw');
  if (typeof yaw !== 'number' || speed <= 0) return;
  ctx.entity.pos.x += -Math.sin(yaw) * speed * dt;
  ctx.entity.pos.z += -Math.cos(yaw) * speed * dt;
}

describe('FollowKin · 原语语义', () => {
  it('朝最近的同类成体移动（不是最近的任意同类）', () => {
    const near = kin(2, 1, 1);
    const far = kin(3, 5, 0);
    const node = new FollowKin({});
    const ctx = followCtx({ nearby: [far, near] });
    const status = node.tick(ctx);
    expect(status).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get('moving')).toBe(true);
    const yaw = ctx.blackboard.get<number>('moveYaw')!;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    // 单位化后比较：前向应更贴近近者 (1,1) 而不是远者 (5,0)
    const dotNear = (fx * 1 + fz * 1) / Math.hypot(1, 1);
    const dotFar = (fx * 5 + fz * 0) / 5;
    expect(dotNear).toBeGreaterThan(dotFar);

    const before = Math.hypot(near.pos.x - ctx.entity.pos.x, near.pos.z - ctx.entity.pos.z);
    for (let i = 0; i < 10; i++) {
      node.tick(ctx);
      integrate(ctx, 0.05);
    }
    const after = Math.hypot(near.pos.x - ctx.entity.pos.x, near.pos.z - ctx.entity.pos.z);
    expect(after).toBeLessThan(before);
  });

  it('只跟成体：近处是幼崽时改跟更远的成体', () => {
    const babyKin = kin(2, 1, 0, true);
    const adult = kin(3, 4, 0, false);
    const node = new FollowKin({});
    const ctx = followCtx({ nearby: [babyKin, adult] });
    node.tick(ctx);
    const yaw = ctx.blackboard.get<number>('moveYaw')!;
    // 朝 +x：yaw 应为 atan2(-4, 0) = -PI/2
    expect(Math.abs(yaw + Math.PI / 2)).toBeLessThan(1e-6);
    expect(ctx.blackboard.get('moving')).toBe(true);
  });

  it('同类全在半径外 → Failure 且不写移动意图', () => {
    const node = new FollowKin({ maxDist: 4 });
    const ctx = followCtx({ nearby: [kin(2, 5, 0)] });
    expect(node.tick(ctx)).toBe(NodeStatus.Failure);
    expect(ctx.blackboard.get('moving')).toBe(false);
    expect(ctx.blackboard.get('moveSpeed')).toBe(0);
  });

  it('无同类 / 只有其他物种 → Failure 回落', () => {
    const node = new FollowKin({});
    const none = followCtx({ nearby: [] });
    expect(node.tick(none)).toBe(NodeStatus.Failure);
    const other = followCtx({ nearby: [{ id: 2, typeId: 'sheep', pos: { x: 1, y: 1, z: 0 }, distance: 1 }] });
    expect(node.tick(other)).toBe(NodeStatus.Failure);
  });

  it('超过 duration 放弃跟随，并清空移动意图', () => {
    const node = new FollowKin({ duration: 0.3 });
    const ctx = followCtx({ nearby: [kin(2, 4, 0)] });
    const statuses: NodeStatus[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push(node.tick(ctx));
      integrate(ctx, 0.05);
    }
    // 第 6 帧累计 0.3s，到达超时上限即放弃
    expect(statuses[5]).toBe(NodeStatus.Failure);
    expect(ctx.blackboard.get('moving')).toBe(false);
    expect(ctx.blackboard.get('moveSpeed')).toBe(0);
  });

  it('追上前停定并返回 Success（超时计时随之暂停）', () => {
    const node = new FollowKin({ stopDist: 1.5, duration: 0.6 });
    const ctx = followCtx({ nearby: [kin(2, 0.5, 0)] });
    expect(node.tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get('moving')).toBe(false);
    for (let i = 0; i < 100; i++) node.tick(ctx); // 贴着目标站也不会超时
    expect(node.tick(ctx)).toBe(NodeStatus.Success);
  });

  it('非幼体自我否决：成体调用直接 Failure', () => {
    const node = new FollowKin({});
    const ctx = followCtx({ baby: false, nearby: [kin(2, 1, 0)] });
    expect(node.tick(ctx)).toBe(NodeStatus.Failure);
  });

  it('reset 清空目标与计时', () => {
    const node = new FollowKin({});
    const ctx = followCtx({ nearby: [kin(2, 4, 0)] });
    node.tick(ctx);
    node.reset();
    const again = followCtx({ nearby: [] });
    expect(node.tick(again)).toBe(NodeStatus.Failure);
  });
});

describe('FollowKin · 确定性与树接入', () => {
  /** 场景：幼崽 + 两个成体，同种子跑两遍逐帧对比。 */
  function runScenario(seed: number) {
    const baby: EntityLike = {
      id: 1,
      pos: { x: 0, y: 1, z: 0 },
      type: { id: 'cow' },
      baby: true,
      hp: 4,
      maxHp: 4,
      onGround: true,
    };
    const adults: EntityLike[] = [
      { id: 2, pos: { x: 5, y: 1, z: 0 }, type: { id: 'cow' }, hp: 10, maxHp: 10 },
      { id: 3, pos: { x: -4, y: 1, z: 2 }, type: { id: 'cow' }, hp: 10, maxHp: 10 },
    ];
    const all = [baby, ...adults];
    const service = new AIService(world, events as never, undefined, seed, {
      budgetMs: 1000,
      entityProvider: () =>
        all.map((e) => ({
          id: e.id,
          pos: e.pos,
          type: e.type,
          hp: e.hp,
          maxHp: e.maxHp,
          onGround: e.onGround,
          baby: e.baby === true,
        })),
    });
    service.registerType('cow', cowBehavior);
    for (const e of all) service.attach(e, 'cow');

    const frames: unknown[] = [];
    for (let f = 0; f < 160; f++) {
      service.update(0.05, { playerPos: { x: 50, y: 1, z: 50 }, daylight: 1, playerDead: false });
      for (const e of all) {
        const bb = e.aiComponent?.blackboard;
        if (bb && bb.get('moving') === true) {
          const speed = bb.get<number>('moveSpeed') ?? 0;
          const yaw = bb.get<number>('moveYaw');
          if (typeof yaw === 'number') {
            e.pos.x += -Math.sin(yaw) * speed * 0.05;
            e.pos.z += -Math.cos(yaw) * speed * 0.05;
          }
        }
      }
      frames.push({
        goal: baby.aiComponent?.blackboard.get('goal') ?? null,
        moving: baby.aiComponent?.blackboard.get('moving') ?? null,
        speed: baby.aiComponent?.blackboard.get('moveSpeed') ?? null,
        yaw: baby.aiComponent?.blackboard.get('moveYaw') ?? null,
        x: Math.round(baby.pos.x * 1e4) / 1e4,
        z: Math.round(baby.pos.z * 1e4) / 1e4,
      });
    }
    return frames;
  }

  it('同种子两次运行逐帧一致，且幼崽确实进入 follow 目标', () => {
    const a = runScenario(7);
    const b = runScenario(7);
    expect(a).toEqual(b);
    const goals = new Set<string>((a as Array<{ goal: string }>).map((f) => f.goal));
    expect(goals.has('follow')).toBe(true);
  });

  it('无同类时 follow 分支回落到走停（幼崽不会原地干站）', () => {
    const baby: EntityLike = {
      id: 1,
      pos: { x: 0, y: 1, z: 0 },
      type: { id: 'cow' },
      baby: true,
      hp: 4,
      maxHp: 4,
      onGround: true,
    };
    const service = new AIService(world, events as never, undefined, 7, {
      budgetMs: 1000,
      entityProvider: () => [{ id: baby.id, pos: baby.pos, type: baby.type, baby: true }],
    });
    service.registerType('cow', cowBehavior);
    service.attach(baby, 'cow');
    let moved = false;
    for (let f = 0; f < 80; f++) {
      service.update(0.05, { playerPos: { x: 50, y: 1, z: 50 }, daylight: 1, playerDead: false });
      const bb = baby.aiComponent!.blackboard;
      if (bb.get('goal') === 'follow' && bb.get('moving') === true) moved = true;
      const speed = bb.get<number>('moveSpeed') ?? 0;
      const yaw = bb.get<number>('moveYaw');
      if (bb.get('moving') === true && typeof yaw === 'number') {
        baby.pos.x += -Math.sin(yaw) * speed * 0.05;
        baby.pos.z += -Math.cos(yaw) * speed * 0.05;
      }
    }
    expect(moved).toBe(true);
  });

  it('5 份育种物种行为树可编译，且带 follow 目标分支与原语', () => {
    for (const [typeId, json] of FOLLOW_SPECIES) {
      expect(() => BehaviorTree.fromJSON(json as never), typeId).not.toThrow();
      const follow = (json as { goals?: Record<string, { type?: string; children?: Array<{ nodeType?: string }> }> })
        .goals?.follow;
      expect(follow?.type, typeId).toBe('selector');
      const types = (follow?.children ?? []).map((c) => c.nodeType);
      // 无同类时回落到走停，而不是原地干站
      expect(types, typeId).toEqual(['FollowKin', 'Wander']);
    }
    expect(defaultRegistry.create('action:FollowKin', {})).toBeInstanceOf(FollowKin);
  });
});

describe('FollowKin · 性能（沿用 ai-perf 口径：min-of-5 单帧均值）', () => {
  it('60 个幼崽 + 成体同屏单帧 AI 成本 ≤ 10ms', () => {
    const entities: EntityLike[] = [];
    for (let i = 0; i < 60; i++) {
      const baby = i % 2 === 0;
      entities.push({
        id: i,
        pos: { x: (i * 7) % 20, y: 1, z: Math.floor(i / 20) * 6 },
        type: { id: 'cow' },
        baby,
        hp: 10,
        maxHp: 10,
        onGround: true,
      });
    }
    const service = new AIService(world, events as never, undefined, 9, {
      budgetMs: 1000,
      entityProvider: () =>
        entities.map((e) => ({
          id: e.id,
          pos: e.pos,
          type: e.type,
          baby: e.baby === true,
          hp: e.hp,
          maxHp: e.maxHp,
          onGround: e.onGround,
        })),
    });
    service.registerType('cow', cowBehavior);
    for (const e of entities) service.attach(e, 'cow');

    const frame = { playerPos: { x: 50, y: 1, z: 50 }, daylight: 1, playerDead: false };
    const samples: number[] = [];
    for (let round = 0; round < 5; round++) {
      const start = performance.now();
      for (let i = 0; i < 60; i++) service.update(0.016, frame);
      samples.push((performance.now() - start) / 60);
    }
    const best = Math.min(...samples);
    console.log(
      `[FollowKin] 60 实体同屏单帧 min-of-5 = ${best.toFixed(4)}ms（${((best / 60) * 1000).toFixed(2)}µs/实体/tick）`,
    );
    expect(best).toBeLessThanOrEqual(10);
    // 快照半径与默认认亲半径一致：距离上限受感知层约束
    expect(BREED.follow.radius).toBe(AI_PERCEPTION.nearbyRadius);
  });
});
