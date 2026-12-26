/**
 * 怪物刷新机制 + AI 升级回归。
 *
 * 覆盖三条契约：
 *   1. 暗处才刷怪：有效光照低于阈值才落怪，洞穴白天可刷、露天只在夜里刷、火把旁不刷；
 *   2. AI：目标记忆（看见才追、丢失视线后追最后位置、过期回落漫游）、骷髅远程射击、
 *      根 selector 每帧重新评估（否则掉进漫游分支就再也回不到追击）；
 *   3. 怪物箭矢：命中玩家、跳过射手自身、玩家自己的箭不伤自己。
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTickContext } from '../src/ai/AIContext';
import { ChasePlayer, ShootArrow, TrackPlayer } from '../src/ai/actions';
import { BehaviorTree } from '../src/ai/BehaviorTree';
import {
  creeperBehavior,
  scorpionBehavior,
  skeletonBehavior,
  spiderBehavior,
  zombieBehavior,
} from '../src/ai/behaviors';
import { NodeStatus } from '../src/ai/Node';
import { HOSTILE_SPAWN, MOB_AI, POPULATION } from '../src/core/tuning';
import { EntityManager, hostileSpawnLight, isDarkEnoughToSpawn } from '../src/entity/entity';
import { ArrowManager } from '../src/entity/projectile';

const stubEvents = () => ({ emit: () => {}, on: () => () => {} });

// ---------- 刷新机制 ----------

/** 有效光照：白天露天最亮，夜里露天最暗，洞穴恒暗，火把旁取方块光 */
describe('敌对刷新光照', () => {
  it('白天露天不刷 / 夜里露天可刷 / 洞穴全天可刷 / 火把旁不刷', () => {
    expect(isDarkEnoughToSpawn(15, 0, 1)).toBe(false);
    expect(isDarkEnoughToSpawn(15, 0, 0)).toBe(true);
    expect(isDarkEnoughToSpawn(0, 0, 1)).toBe(true);
    expect(isDarkEnoughToSpawn(15, HOSTILE_SPAWN.maxLight, 0)).toBe(false);
    expect(isDarkEnoughToSpawn(15, HOSTILE_SPAWN.maxLight - 1, 0)).toBe(true);
  });

  it('昼夜系数被钳制到 0~1', () => {
    expect(hostileSpawnLight(10, 0, -3)).toBe(0);
    expect(hostileSpawnLight(10, 0, 2)).toBe(10);
    expect(hostileSpawnLight(10, 4, 0.5)).toBe(5);
  });
});

/**
 * 刷怪测试世界：y<=40 为实心（cave 时在 y=23/24 挖一个洞），
 * 露天 sky=15；skyEverywhere 让地下也亮（用于「白天哪都不刷」）。
 */
function spawnWorld(opts: { cave?: boolean; blockLight?: number; skyEverywhere?: boolean } = {}) {
  const solid = (y: number) => y <= 40 && !(opts.cave && (y === 23 || y === 24));
  return {
    surfaceHeight: () => 40,
    getBlock: (_x: number, y: number, _z: number) => (solid(y) ? 1 : 0),
    isSolidAt: (_x: number, y: number, _z: number) => solid(y),
    getSkyLight: (_x: number, y: number, _z: number) => (opts.skyEverywhere || y > 40 ? 15 : 0),
    getBlockLight: () => opts.blockLight ?? 0,
    getChunk: () => ({ generated: true }),
    registry: {
      get: (id: number) =>
        id === 0 ? { name: 'air', solid: false, liquid: false } : { name: 'stone', solid: true, liquid: false },
    },
  };
}

type HostileSpawnApi = { trySpawnHostile(pos: THREE.Vector3, daylight: number): boolean };
const trySpawnHostile = (mobs: EntityManager, pos: THREE.Vector3, daylight: number) =>
  (mobs as unknown as HostileSpawnApi).trySpawnHostile(pos, daylight);

function makeMobs(world: ReturnType<typeof spawnWorld>) {
  return new EntityManager(world as never, new THREE.Scene(), stubEvents() as never, 1);
}

describe('trySpawnHostile', () => {
  afterEach(() => vi.restoreAllMocks());

  it('白天全图明亮时一只都不刷', () => {
    const mobs = makeMobs(spawnWorld({ skyEverywhere: true }));
    expect(trySpawnHostile(mobs, new THREE.Vector3(0.5, 41, 0.5), 1)).toBe(false);
    expect(mobs.entities).toHaveLength(0);
  });

  it('夜里在露天刷新，落在距离环内的地表', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    const mobs = makeMobs(spawnWorld());
    expect(trySpawnHostile(mobs, new THREE.Vector3(0.5, 41, 0.5), 0)).toBe(true);
    expect(mobs.entities).toHaveLength(1);
    const e = mobs.entities[0];
    expect(HOSTILE_SPAWN.pool).toContain(e.type.id);
    expect(e.hostile).toBe(true);
    expect(e.pos.y).toBeCloseTo(41.02, 2);
    const d = Math.hypot(e.pos.x - 0.5, e.pos.z - 0.5);
    expect(d).toBeGreaterThanOrEqual(HOSTILE_SPAWN.distMin);
    expect(d).toBeLessThanOrEqual(HOSTILE_SPAWN.distMax + 1);
  });

  it('白天洞穴里照样刷，且落在地下', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    const mobs = makeMobs(spawnWorld({ cave: true }));
    expect(trySpawnHostile(mobs, new THREE.Vector3(0.5, 31, 0.5), 1)).toBe(true);
    expect(mobs.entities).toHaveLength(1);
    expect(mobs.entities[0].pos.y).toBeLessThan(40);
  });

  it('火把照亮处夜里也不刷', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    const mobs = makeMobs(spawnWorld({ blockLight: 12 }));
    expect(trySpawnHostile(mobs, new THREE.Vector3(0.5, 41, 0.5), 0)).toBe(false);
  });

  it('敌对数量到上限后不再刷', () => {
    const mobs = makeMobs(spawnWorld());
    for (let i = 0; i < POPULATION.hostileCap; i++) mobs.spawn('zombie', 0.5 + i, 41, 0.5);
    expect(trySpawnHostile(mobs, new THREE.Vector3(0.5, 41, 0.5), 0)).toBe(false);
    expect(mobs.entities).toHaveLength(POPULATION.hostileCap);
  });
});

describe('raycast 跳过指定实体', () => {
  it('ignoreId 命中时跳过该实体', () => {
    const mobs = makeMobs(spawnWorld());
    const shooter = mobs.spawn('skeleton', 0.5, 41, 0.5);
    const other = mobs.spawn('pig', 3.5, 41, 0.5);
    const origin = new THREE.Vector3(0.5, 41.5, 0.5);
    const dir = new THREE.Vector3(1, 0, 0);
    expect(mobs.raycast(origin, dir, 10)?.entity).toBe(shooter);
    expect(mobs.raycast(origin, dir, 10, shooter?.id)?.entity).toBe(other);
  });
});

// ---------- AI ----------

const airWorld = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 40 };
/** 视线被完全挡死的世界（isSolidAt 恒 true） */
const wallWorld = { getBlock: () => 1, isSolidAt: () => true, surfaceHeight: () => 40 };

function aiCtx(world: typeof airWorld = airWorld) {
  const ctx = makeTickContext({ worldSeed: 7, entityId: 3 });
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  ctx.entity.pos = { x: 0, y: 40, z: 0 };
  ctx.entity.type = { id: 'skeleton' };
  ctx.playerPos = { x: 8, y: 40, z: 0 };
  ctx.world = world;
  ctx.dt = 0.1;
  ctx.events = {
    emit: (type: string, payload: unknown) => {
      log.push({ type, payload: payload as Record<string, unknown> });
    },
  } as never;
  return { ctx, log };
}

describe('TrackPlayer（目标记忆）', () => {
  it('看见玩家写入目标；丢失视线后保留，超过记忆时间删除', () => {
    const track = new TrackPlayer({ maxDist: 20, memory: 2 });
    const { ctx } = aiCtx();
    ctx.dt = 1;
    expect(track.tick(ctx)).toBe(NodeStatus.Success);
    expect(ctx.blackboard.get('target')).toEqual({ x: 8, y: 40, z: 0 });

    ctx.world = wallWorld;
    track.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);
    ctx.dt = 1.5;
    track.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(false);
  });

  it('玩家死亡立即清空目标', () => {
    const track = new TrackPlayer({ maxDist: 20, memory: MOB_AI.memory });
    const { ctx } = aiCtx();
    track.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);
    ctx.playerDead = true;
    track.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(false);
  });

  it('视线按眼睛高度判定：玩家低一格（站在台阶下）也看得见', () => {
    // 只有 y<=32 是实心：实体站在 33，玩家站在 32，脚底连线会穿过台阶，眼睛连线不会
    const stepWorld = {
      getBlock: () => 0,
      isSolidAt: (_x: number, y: number, _z: number) => y <= 32,
      surfaceHeight: () => 32,
    };
    const track = new TrackPlayer({ maxDist: 20, memory: 2 });
    const { ctx } = aiCtx(stepWorld);
    ctx.entity.pos = { x: 0, y: 33, z: 0 };
    ctx.playerPos = { x: 6, y: 32, z: 0 };
    track.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);
  });
});

describe('ChasePlayer（追记忆位置）', () => {
  it('target=blackboard 时朝黑板目标走，没有目标则失败', () => {
    const chase = new ChasePlayer({ speed: 1, stopDist: 0, target: 'blackboard' });
    const { ctx } = aiCtx();
    expect(chase.tick(ctx)).toBe(NodeStatus.Failure);

    ctx.blackboard.set('target', { x: 0, y: 40, z: 5 });
    expect(chase.tick(ctx)).toBe(NodeStatus.Running);
    expect(ctx.blackboard.get('moving')).toBe(true);
    // 前进方向是 (-sin yaw, -cos yaw)：朝 +z 走对应 yaw = π
    expect(Math.cos(ctx.blackboard.get<number>('moveYaw') ?? 0)).toBeCloseTo(-1);
  });
});

describe('ShootArrow（骷髅远程）', () => {
  it('射程内有视线时发 entity:shoot，方向为单位向量并带抛物线抬高', () => {
    const shoot = new ShootArrow({ range: 16, cooldown: 2, speed: 20, damage: 3 });
    const { ctx, log } = aiCtx();
    expect(shoot.tick(ctx)).toBe(NodeStatus.Success);
    const ev = log.find((e) => e.type === 'entity:shoot');
    expect(ev?.payload).toMatchObject({ type: 'skeleton', damage: 3, speed: 20 });
    const { dx, dy, dz } = (ev?.payload ?? {}) as { dx: number; dy: number; dz: number };
    expect(Math.hypot(dx, dy, dz)).toBeCloseTo(1);
    expect(dx).toBeGreaterThan(0);
    expect(dy).toBeGreaterThan(0);
  });

  it('冷却中不再重复射击；没有视线或超出射程返回 Failure', () => {
    const shoot = new ShootArrow({ range: 16, cooldown: 2, speed: 20, damage: 3 });
    const { ctx, log } = aiCtx();
    shoot.tick(ctx);
    expect(shoot.tick(ctx)).toBe(NodeStatus.Running);
    expect(log.filter((e) => e.type === 'entity:shoot')).toHaveLength(1);

    ctx.dt = 3;
    ctx.world = wallWorld;
    expect(shoot.tick(ctx)).toBe(NodeStatus.Failure);

    ctx.world = airWorld;
    ctx.playerPos = { x: 40, y: 40, z: 0 };
    expect(shoot.tick(ctx)).toBe(NodeStatus.Failure);
  });
});

describe('敌对行为树', () => {
  it('五种敌对树可编译，且根 selector 每帧重新评估', () => {
    for (const behavior of [zombieBehavior, skeletonBehavior, creeperBehavior, spiderBehavior, scorpionBehavior]) {
      expect(() => BehaviorTree.fromJSON(behavior)).not.toThrow();
      expect(behavior.root.recheck, behavior.root.name).toBe(true);
    }
  });

  it('骷髅树：看得见就放箭，玩家躲到墙后追最后位置，记忆过期后停止射击', () => {
    const tree = BehaviorTree.fromJSON(skeletonBehavior);
    const { ctx, log } = aiCtx();
    // 玩家在保持距离之外：骷髅一边逼近一边放箭
    ctx.playerPos = { x: 12, y: 40, z: 0 };
    tree.tick(ctx);
    expect(log.some((e) => e.type === 'entity:shoot')).toBe(true);
    expect(ctx.blackboard.get('moving')).toBe(true);

    // 玩家躲到墙后：记忆期内仍朝最后看见的位置移动
    ctx.world = wallWorld;
    ctx.dt = 0.5;
    tree.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);
    expect(ctx.blackboard.get('moving')).toBe(true);

    // 记忆过期：目标清除，不再射击
    ctx.dt = MOB_AI.memory + 1;
    tree.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(false);
    expect(log.filter((e) => e.type === 'entity:shoot')).toHaveLength(1);
  });

  it('僵尸树：掉进漫游后玩家再次现身仍会重新追击（recheck）', () => {
    const tree = BehaviorTree.fromJSON(zombieBehavior);
    const { ctx } = aiCtx();
    ctx.playerPos = { x: 12, y: 40, z: 0 };
    ctx.dt = 0.5;
    tree.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);

    ctx.world = wallWorld;
    ctx.dt = MOB_AI.memory + 1;
    tree.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(false);

    ctx.world = airWorld;
    ctx.dt = 0.5;
    tree.tick(ctx);
    expect(ctx.blackboard.has('target')).toBe(true);
    expect(ctx.blackboard.get<number>('moveSpeed')).toBeCloseTo(1.5225);
  });
});

// ---------- 怪物箭矢 ----------

function makeArrows() {
  const log: { type: string; payload: Record<string, unknown> }[] = [];
  const raycastArgs: unknown[][] = [];
  const arrows = new ArrowManager(
    new THREE.Scene(),
    { makeItemGeometry: () => new THREE.BufferGeometry(), texture: null } as never,
    { raycast: () => null } as never,
    {
      raycast: (...args: unknown[]) => {
        raycastArgs.push(args);
        return null;
      },
    } as never,
    {
      emit: (type: string, payload: unknown) => {
        log.push({ type, payload: payload as Record<string, unknown> });
      },
    } as never,
    { burst: () => {} } as never,
  );
  const hits: number[] = [];
  arrows.playerTarget = {
    pos: new THREE.Vector3(3, 40, 0),
    width: 0.6,
    height: 1.8,
    onHit: (damage) => hits.push(damage),
  };
  return { arrows, log, hits, raycastArgs };
}

describe('怪物箭矢', () => {
  it('命中玩家并结算伤害', () => {
    const { arrows, log, hits } = makeArrows();
    arrows.shoot(new THREE.Vector3(0, 41, 0), new THREE.Vector3(1, 0, 0), 3, { speed: 20, owner: 'mob' });
    arrows.update(0.2, true);
    expect(hits).toEqual([3]);
    expect(log.some((e) => e.type === 'arrow:hit' && e.payload.kind === 'player')).toBe(true);
  });

  it('玩家自己的箭不伤自己', () => {
    const { arrows, hits } = makeArrows();
    arrows.shoot(new THREE.Vector3(0, 41, 0), new THREE.Vector3(1, 0, 0), 3, { speed: 20 });
    arrows.update(0.2, true);
    expect(hits).toEqual([]);
  });

  it('怪物箭矢的实体判定跳过射手自身', () => {
    const { arrows, raycastArgs } = makeArrows();
    arrows.shoot(new THREE.Vector3(0, 41, 0), new THREE.Vector3(1, 0, 0), 3, {
      speed: 20,
      owner: 'mob',
      ignoreEntityId: 42,
    });
    arrows.update(0.05, true);
    expect(raycastArgs.length).toBeGreaterThan(0);
    expect(raycastArgs[0][3]).toBe(42);
  });
});
