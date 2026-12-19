/**
 * 动物攻击后持续掉血回归：
 * 1. 攻击者离开攻击距离后不再造成伤害；
 * 2. 实体 despawn 后，即便外部仍持有引用，也不再触发伤害，且战斗 / 追击状态与 AI 引用被清空；
 * 3. 已死亡实体不再发起攻击；
 * 4. 死亡原因是纯字符串，死亡事件不持有攻击者对象引用。
 */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events';
import { EntityManager } from '../src/entity/entity';
import { SurvivalState } from '../src/player/survival';

const stubWorld = () => ({
  isSolidAt: () => false,
  getBlock: () => 0,
  surfaceHeight: () => 40,
  getSkyLight: () => 0,
  getBlockLight: () => 0,
  registry: { get: () => ({ name: 'air', liquid: false, solid: false }) },
});

const stubEvents = () => {
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  return {
    log,
    emit: (type: string, payload: unknown) => {
      log.push({ type, payload: payload as Record<string, unknown> });
    },
    on: () => () => {},
  };
};

const mkCtx = (playerPos: { x: number; y: number; z: number }, calls: { hurt: Record<string, unknown>[] }) => ({
  playerPos,
  playerDead: false,
  hurtPlayer: (amount: number, cause: string, kind?: string) => {
    calls.hurt.push({ amount, cause, kind });
    return true;
  },
  explode: () => {},
});

describe('实体离场后不再残留伤害', () => {
  it('野牛：离开攻击距离后不掉血；despawn 后残留引用也不再触发伤害', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const events = stubEvents();
    const world = stubWorld();
    const mgr = new EntityManager(world, new THREE.Scene(), events, 1);
    const bison = mgr.spawn('bison', 0.5, 40, 0.5);
    assert.ok(bison, '野牛实体必须生成');
    // 模拟被玩家击中后进入愤怒追击
    bison.angerTimer = 8;

    const calls = { hurt: [] as Record<string, unknown>[] };
    const near = { x: 1.0, y: 40, z: 0.5 };
    const ctxNear = mkCtx(near, calls);
    // 贴脸推进 2 秒：攻击冷却 1.05s，至少命中一次
    for (let i = 0; i < 120; i++) {
      ctxNear.playerPos.y = bison.pos.y;
      bison.update(1 / 60, world, ctxNear);
    }
    expect(calls.hurt.length).toBeGreaterThan(0);
    expect(calls.hurt.every((h) => h.cause === '野牛的冲撞')).toBe(true);

    // 玩家撤到攻击距离之外，继续推进不应再有新伤害
    const far = { x: 30, y: 40, z: 30 };
    const ctxFar = mkCtx(far, calls);
    const beforeFar = calls.hurt.length;
    for (let i = 0; i < 120; i++) bison.update(1 / 60, world, ctxFar);
    expect(calls.hurt.length).toBe(beforeFar);

    // despawn：外部仍保留 bison 引用，状态与 AI 引用必须被清空
    mgr.despawn(bison);
    expect(bison.aiComponent).toBeUndefined();
    expect(bison.angerTimer).toBe(0);
    expect(bison.attackCooldown).toBe(0);
    expect(bison.fleeTimer).toBe(0);
    expect(bison.vel.lengthSq()).toBe(0);

    const afterDespawn = calls.hurt.length;
    for (let i = 0; i < 120; i++) bison.update(1 / 60, world, ctxFar);
    expect(calls.hurt.length).toBe(afterDespawn);
  });

  it('已死亡实体不再发起攻击', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const events = stubEvents();
    const world = stubWorld();
    const mgr = new EntityManager(world, new THREE.Scene(), events, 1);
    const bison = mgr.spawn('bison', 0.5, 40, 0.5);
    assert.ok(bison);
    bison.angerTimer = 8;
    bison.hp = 0; // 已死亡

    const calls = { hurt: [] as Record<string, unknown>[] };
    const ctx = mkCtx({ x: 1.0, y: 40, z: 0.5 }, calls);
    for (let i = 0; i < 60; i++) bison.update(1 / 60, world, ctx);
    expect(calls.hurt.length).toBe(0);
  });
});

describe('死亡归因', () => {
  it('伤害原因是纯字符串，死亡事件不持有攻击者对象引用', () => {
    const ev = new EventBus();
    const registry = { get: () => ({ id: 0, name: 'air' }), byNameGet: () => undefined };
    const s = new SurvivalState(ev, registry);
    s.health = 5;

    let deathCause: unknown;
    ev.on('survival:death', (p: { cause: unknown }) => {
      deathCause = p.cause;
    });
    s.damage(5, '野牛的冲撞', true, 'attack');

    expect(deathCause).toBe('野牛的冲撞');
    expect(typeof s.deathCause).toBe('string');
    expect(s.deathCause).toBe('野牛的冲撞');
  });
});
