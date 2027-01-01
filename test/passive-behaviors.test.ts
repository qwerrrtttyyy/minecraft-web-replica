/**
 * P5-7 被动生物行为树回归。
 *
 * 覆盖 8 份新增配置（牛 / 鸡 / 兔 / 马 / 羊驼 / 狐狸 / 麋鹿 / 野牛）：
 * 1. JSON 可编译，且只使用内置 action / condition 原语（P5-10 起白名单含 FollowKin）；
 * 2. 同种子两次运行的逐帧行为序列完全一致（确定性，无隐藏随机源）；
 * 3. 受击逃开、狐狸怕人远离、食草/啄食按预期触发；
 * 4. 未挂 AI 的实体保留旧硬编码漫步兜底（回落兼容）；
 * 5. 新增源码与配置中无 Math.random。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EntityLike } from '../src/ai/AIComponent';
import { AIService } from '../src/ai/AIService';
import { BehaviorTree } from '../src/ai/BehaviorTree';
import {
  alpacaBehavior,
  bisonBehavior,
  chickenBehavior,
  cowBehavior,
  elkBehavior,
  foxBehavior,
  horseBehavior,
  rabbitBehavior,
} from '../src/ai/behaviors';

/** 本批新增的 8 种被动生物（类型 id → behaviors.ts 导出）。 */
const NEW_BEHAVIORS: Array<[string, { root: unknown }]> = [
  ['cow', cowBehavior],
  ['chicken', chickenBehavior],
  ['rabbit', rabbitBehavior],
  ['horse', horseBehavior],
  ['alpaca', alpacaBehavior],
  ['fox', foxBehavior],
  ['elk', elkBehavior],
  ['bison', bisonBehavior],
];

/** 内置条件原语白名单（与 BehaviorTree.defaultRegistry 保持一致）。 */
const BUILTIN_CONDITIONS = new Set([
  'CanSeePlayer',
  'DistanceLt',
  'HealthPctLt',
  'IsDay',
  'IsNight',
  'IsInWater',
  'IsOnGround',
  'HasTarget',
  'TargetInRange',
  'BlackboardEq',
  'CanReach',
  'CanSeeTarget',
  'HasMemory',
  'MemoryFresh',
  'GoalIs',
  'InFov',
  'NearbyCount',
  'HazardNearby',
  'IsShaded',
]);

/** 内置动作原语白名单（与 BehaviorTree.defaultRegistry 保持一致）。 */
const BUILTIN_ACTIONS = new Set([
  'ChasePlayer',
  'TrackPlayer',
  'ShootArrow',
  'FleeFrom',
  'FollowKin',
  'AttackPlayer',
  'Wander',
  'VillageWander',
  'GoHome',
  'BeeForage',
  'LookAt',
  'Wait',
  'EmitEvent',
  'SetBlackboard',
  'SpawnEntity',
  'BreakBlock',
  'PlaceBlock',
  'PlaySound',
  'MoveTo',
  'SearchLastKnown',
  'SeekShade',
  'Graze',
  'KeepDistance',
  'EatGrass',
  'Idle',
]);

const world = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 };
const events = { emit: () => undefined };

interface JsonNode {
  type?: string;
  nodeType?: string;
  children?: JsonNode[];
}

function collectNodeTypes(node: JsonNode, out: string[]): void {
  if (node.nodeType) out.push(node.nodeType);
  for (const c of node.children ?? []) collectNodeTypes(c, out);
}

function makeService(seed: number): AIService {
  // 行为语义 / 确定性回归需要每帧全部实体都被 tick；真实时钟预算会在慢机 / CI 抖动下
  // 提前截断当前帧（AIService 故意按 performance.now 调度），把时序噪声误判成行为不确定。
  // 预算调度本身由 test/ai-perf.test.ts 单独覆盖，这里显式放开预算。
  const service = new AIService(world, events as never, undefined, seed, {
    budgetMs: Number.POSITIVE_INFINITY,
  });
  for (const [typeId, json] of NEW_BEHAVIORS) {
    service.registerType(typeId, json as never);
  }
  return service;
}

function makeEntity(id: number, typeId: string, x: number, hp: number, maxHp: number): EntityLike {
  return {
    id,
    pos: { x, y: 1, z: 0 },
    type: { id: typeId },
    hp,
    maxHp,
    onGround: true,
  };
}

/** 黑板快照：把每帧行为压成可比较的元组。 */
function snapshot(entities: EntityLike[]) {
  return entities.map((e) => {
    const bb = e.aiComponent?.blackboard;
    return {
      goal: bb?.get('goal') ?? null,
      moving: bb?.get('moving') ?? null,
      speed: typeof bb?.get('moveSpeed') === 'number' ? Math.round(bb.get<number>('moveSpeed') * 1e4) / 1e4 : null,
      yaw: typeof bb?.get('moveYaw') === 'number' ? Math.round(bb.get<number>('moveYaw') * 1e4) / 1e4 : null,
      grazing: bb?.get('grazing') ?? null,
      x: Math.round(e.pos.x * 1e4) / 1e4,
      z: Math.round(e.pos.z * 1e4) / 1e4,
    };
  });
}

/** 按实体层约定推进位置：forward = (-sin yaw, -cos yaw)，速度经黑板。 */
function integrate(e: EntityLike, dt: number): void {
  const bb = e.aiComponent?.blackboard;
  if (!bb || bb.get('moving') !== true) return;
  const speed = bb.get<number>('moveSpeed') ?? 0;
  const yaw = bb.get<number>('moveYaw');
  if (typeof yaw !== 'number' || speed <= 0) return;
  e.pos.x += -Math.sin(yaw) * speed * dt;
  e.pos.z += -Math.cos(yaw) * speed * dt;
}

describe('P5-7 被动生物行为树 · 加载与原语约束', () => {
  for (const [typeId, json] of NEW_BEHAVIORS) {
    it(`${typeId} 行为配置可编译且只用内置原语`, () => {
      expect(() => BehaviorTree.fromJSON(json as never)).not.toThrow();
      const types: string[] = [];
      collectNodeTypes((json as { root: JsonNode }).root, types);
      expect(types.length).toBeGreaterThan(0);
      for (const t of types) {
        expect(BUILTIN_CONDITIONS.has(t) || BUILTIN_ACTIONS.has(t), `非内置原语: ${t}`).toBe(true);
      }
    });
  }

  it('8 种配置全部注册进 AIService 并可挂载', () => {
    const service = makeService(7);
    for (let i = 0; i < NEW_BEHAVIORS.length; i++) {
      const e = makeEntity(i + 1, NEW_BEHAVIORS[i][0], i * 4, 10, 10);
      service.attach(e, NEW_BEHAVIORS[i][0]);
      expect(e.aiComponent).toBeDefined();
    }
    expect(service.count).toBe(NEW_BEHAVIORS.length);
  });

  it('新增配置与改动文件中不含 Math.random', () => {
    const files = [
      ...NEW_BEHAVIORS.map(([typeId]) => new URL(`../src/ai/behaviors/${typeId}.json`, import.meta.url)),
      new URL('../src/ai/behaviors.ts', import.meta.url),
      new URL('../src/bootstrap/entities.ts', import.meta.url),
    ];
    for (const url of files) {
      // 只禁调用；注释里提到 Math.random（如「不引入 Math.random」）不算违规
      expect(readFileSync(url, 'utf8'), `${url.pathname} 调用了 Math.random`).not.toMatch(/Math\.random\s*\(/);
    }
  });
});

describe('P5-7 被动生物行为树 · 确定性', () => {
  /** 同一种子跑两遍完整场景，逐帧对比行为序列。 */
  function runScenario(seed: number) {
    const service = makeService(seed);
    const entities: EntityLike[] = NEW_BEHAVIORS.map(([typeId], i) => makeEntity(101 + i, typeId, i * 6, 10, 10));
    // 半数个体带伤（hp < maxHp），用于触发受击逃开分支
    entities[0].hp = 8; // cow
    entities[1].hp = 3; // chicken
    entities[2].hp = 2; // rabbit
    entities[4].hp = 9; // alpaca
    for (const e of entities) service.attach(e, e.type.id);

    const frames: unknown[] = [];
    for (let f = 0; f < 160; f++) {
      // 玩家轮询靠近各实体，依次触发守卫分支
      const target = entities[Math.floor(f / 20) % entities.length];
      const playerPos = { x: target.pos.x + 2, y: 1, z: target.pos.z + 2 };
      const daylight = f % 40 < 20 ? 1 : 0.05;
      if (f === 80) entities[0].hp = 10; // 治疗牛 → 逃生分支应失效
      if (f === 110) entities[1].hp = 4; // 治疗鸡
      service.update(0.05, { playerPos, daylight, playerDead: false });
      for (const e of entities) integrate(e, 0.05);
      frames.push(snapshot(entities));
    }
    return frames;
  }

  it('同种子两次运行的行为序列逐帧一致', () => {
    const a = runScenario(7);
    const b = runScenario(7);
    expect(a).toEqual(b);
    // 序列里确实发生过走停 / 觅食切换，不是常量序列
    const goals = new Set<string>();
    const speeds = new Set<number>();
    for (const frame of a as Array<Array<Record<string, unknown>>>) {
      for (const s of frame) {
        if (typeof s.goal === 'string') goals.add(s.goal);
        if (typeof s.speed === 'number') speeds.add(s.speed);
      }
    }
    expect(goals.size).toBeGreaterThan(1);
    expect(speeds.size).toBeGreaterThan(1);
  });
});

describe('P5-7 被动生物行为树 · 行为语义', () => {
  it('牛：受伤且玩家靠近时背向逃开，拉开距离后回落为走停/吃草', () => {
    const service = makeService(11);
    const cow = makeEntity(1, 'cow', 0, 8, 10);
    service.attach(cow, 'cow');

    service.update(0.05, { playerPos: { x: 3, y: 1, z: 0 }, daylight: 1, playerDead: false });
    let bb = cow.aiComponent!.blackboard;
    expect(bb.get('moving')).toBe(true);
    expect(bb.get('moveSpeed')).toBe(1.35);
    const yaw = bb.get<number>('moveYaw')!;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    // forward 应指向远离玩家的方向（点积 < 0）
    expect(fx * (3 - cow.pos.x) + fz * (0 - cow.pos.z)).toBeLessThan(0);

    // 玩家远离 60 帧：逃开分支应不再触发，且出现吃草姿态
    let grazed = false;
    let fled = false;
    for (let i = 0; i < 60; i++) {
      service.update(0.05, { playerPos: { x: 50, y: 1, z: 50 }, daylight: 1, playerDead: false });
      integrate(cow, 0.05);
      bb = cow.aiComponent!.blackboard;
      if (bb.get('grazing') === true) grazed = true;
      if (bb.get('moveSpeed') === 1.35) fled = true;
    }
    expect(grazed).toBe(true);
    expect(fled).toBe(false);
  });

  it('狐狸：玩家靠近即远离，玩家远离后恢复游走（不追人）', () => {
    const service = makeService(11);
    const fox = makeEntity(1, 'fox', 0, 7, 7);
    service.attach(fox, 'fox');

    service.update(0.05, { playerPos: { x: 2, y: 1, z: 0 }, daylight: 1, playerDead: false });
    let bb = fox.aiComponent!.blackboard;
    expect(bb.get('moving')).toBe(true);
    expect(bb.get('moveSpeed')).toBe(1.7);
    const yaw = bb.get<number>('moveYaw')!;
    expect(-Math.sin(yaw) * (2 - fox.pos.x) + -Math.cos(yaw) * (0 - fox.pos.z)).toBeLessThan(0);

    let walked = false;
    let fled = false;
    for (let i = 0; i < 120; i++) {
      service.update(0.05, { playerPos: { x: 60, y: 1, z: 60 }, daylight: 1, playerDead: false });
      integrate(fox, 0.05);
      bb = fox.aiComponent!.blackboard;
      if (bb.get('moving') === true && bb.get('moveSpeed') === 1.3) walked = true;
      if (bb.get('moveSpeed') === 1.7) fled = true;
    }
    expect(walked).toBe(true);
    expect(fled).toBe(false);
  });

  it('鸡：包含啄食动作，且跑帧时真的进入啄食姿态', () => {
    const text = readFileSync(new URL('../src/ai/behaviors/chicken.json', import.meta.url), 'utf8');
    expect(text).toContain('EatGrass');

    const service = makeService(11);
    const chicken = makeEntity(1, 'chicken', 0, 4, 4);
    service.attach(chicken, 'chicken');
    let pecked = false;
    for (let i = 0; i < 120; i++) {
      service.update(0.05, { playerPos: { x: 60, y: 1, z: 60 }, daylight: 1, playerDead: false });
      integrate(chicken, 0.05);
      if (chicken.aiComponent!.blackboard.get('grazing') === true) pecked = true;
    }
    expect(pecked).toBe(true);
  });

  it('麋鹿 / 野牛：树内只有走停 + 觅食（受击与愤怒仍由实体层既有计时接管）', () => {
    for (const typeId of ['elk', 'bison']) {
      const text = readFileSync(new URL(`../src/ai/behaviors/${typeId}.json`, import.meta.url), 'utf8');
      expect(text).not.toContain('HealthPctLt');
      expect(text).not.toContain('FleeFrom');
    }
    const service = makeService(11);
    const elk = makeEntity(1, 'elk', 0, 12, 12);
    service.attach(elk, 'elk');
    let grazed = false;
    for (let i = 0; i < 120; i++) {
      service.update(0.05, { playerPos: { x: 60, y: 1, z: 60 }, daylight: 1, playerDead: false });
      integrate(elk, 0.05);
      if (elk.aiComponent!.blackboard.get('grazing') === true) grazed = true;
    }
    expect(grazed).toBe(true);
  });
});

describe('P5-7 被动生物行为树 · 回落兼容', () => {
  it('未注册行为树的实体不挂 AI 组件，旧硬编码漫步路径仍在', () => {
    const service = new AIService(world, events as never, undefined, 7);
    service.registerType('sheep', sheepBehaviorRegister());
    const known = makeEntity(1, 'sheep', 0, 10, 10);
    service.attach(known, 'sheep');
    expect(known.aiComponent).toBeDefined();

    const fallback = makeEntity(2, 'cow', 0, 10, 10); // 本 service 未注册 cow
    service.attach(fallback, 'cow');
    expect(fallback.aiComponent).toBeUndefined();
  });

  it('实体层仍保留「无 AI 组件 → 硬编码走停」兜底分支', () => {
    const src = readFileSync(new URL('../src/entity/entity.ts', import.meta.url), 'utf8');
    expect(src).toContain('!this.aiComponent && !moving');
  });
});

/** 仅为回落用例提供一个已注册树，避免依赖其它模块的导入顺序。 */
function sheepBehaviorRegister(): { root: unknown } {
  return JSON.parse(readFileSync(new URL('../src/ai/behaviors/sheep.json', import.meta.url), 'utf8')) as {
    root: unknown;
  };
}
