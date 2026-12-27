/**
 * P4-B 姿态状态机回归：确定性迁移、包络连续性、模型叠加层、实体集成与全实体冒烟。
 *
 * 口径：
 * - 姿态相位一律来自 dt 积分，本文件不调用 Math.random；
 * - 「旧 builder 不实现姿态时回落到原有腿摆」用猪（无姿态叠加）与篮球（仅自旋）钉住；
 * - 受击不再整体缩放：hurt() 后 group.scale 不变，后仰由模型层叠加表达。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { Entity, type EntityContext, EntityManager } from '../src/entity/entity';
import {
  buildBasketball,
  buildPig,
  buildTrader,
  buildVillager,
  buildZombie,
  type MobModel,
} from '../src/entity/models';
import {
  applyPostureLayer,
  attackRaise,
  hurtWeight,
  POSTURE_SECONDS,
  PostureMachine,
  type PostureSignals,
  type PostureState,
  workWeight,
} from '../src/entity/posture';

// 篮球贴图在 node 环境无 DOM：提供最小 canvas stub（真实浏览器不会启用）
if (typeof document === 'undefined') {
  (
    globalThis as unknown as {
      document: { createElement: () => HTMLCanvasElement };
    }
  ).document = {
    createElement: () =>
      ({
        width: 8,
        height: 8,
        getContext: () => ({ fillStyle: '', fillRect: () => {} }) as unknown as CanvasRenderingContext2D,
      }) as unknown as HTMLCanvasElement,
  };
}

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

/** 构造一个贴脸站立的敌对实体与最小可观测上下文（复用 entity-attack 测试的口径） */
const setupHostile = (typeId: string) => {
  const events = stubEvents();
  const manager = new EntityManager(stubWorld() as never, new THREE.Scene(), events as never, 1);
  const type = manager.getType(typeId);
  if (!type) throw new Error(`实体类型未注册: ${typeId}`);
  const e = new Entity(type, 0.5, 40, 0.5, events as never);
  const calls: { hurt: number } = { hurt: 0 };
  const ctx: EntityContext = {
    playerPos: { x: 1.0, y: 40, z: 0.5 } as never,
    playerDead: false,
    hurtPlayer: (amount: number) => {
      calls.hurt += amount;
      return true;
    },
    explode: () => {},
  } as unknown as EntityContext;
  return { e, ctx, calls };
};

const SIG_IDLE: PostureSignals = { moving: false, attack: 0, hurt: 0, working: false };

/** 同一信号序列喂给两台全新状态机，逐步比对状态与本地时间 */
const replay = (script: PostureSignals[], dt: number): [PostureState, number][] => {
  const run = () => {
    const m = new PostureMachine();
    return script.map((sig) => {
      const s = m.update(dt, sig);
      return [s.state, s.t] as [PostureState, number];
    });
  };
  const a = run();
  const b = run();
  expect(b).toEqual(a);
  return a;
};

describe('PostureMachine（确定性状态机）', () => {
  it('源码层禁止随机：posture.ts 不含 Math.random', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/entity/posture.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/Math\.random\s*\(/);
  });

  it('默认待机；移动进入 move；信号消失回到 idle', () => {
    const seq = replay([SIG_IDLE, { ...SIG_IDLE, moving: true }, SIG_IDLE], 1 / 60);
    expect(seq[0][0]).toBe('idle');
    expect(seq[1][0]).toBe('move');
    expect(seq[2][0]).toBe('idle');
  });

  it('优先级：受击 > 攻击 > 在岗 > 移动；高级信号撤除后回落到次级状态', () => {
    const m = new PostureMachine();
    expect(m.update(1 / 60, { moving: true, attack: 0.2, hurt: 0.2, working: true }).state).toBe('hurt');
    expect(m.update(1 / 60, { moving: true, attack: 0.2, hurt: 0, working: true }).state).toBe('attack');
    expect(m.update(1 / 60, { moving: true, attack: 0, hurt: 0, working: true }).state).toBe('work');
    expect(m.update(1 / 60, { moving: true, attack: 0, hurt: 0, working: false }).state).toBe('move');
    expect(m.update(1 / 60, SIG_IDLE).state).toBe('idle');
  });

  it('重复受击刷新 hurt 计时（回 flagship 帧），不会停留在旧状态', () => {
    const seq = replay(
      [{ ...SIG_IDLE, hurt: 0.35 }, { ...SIG_IDLE, hurt: 0.35 }, { ...SIG_IDLE, hurt: 0.2 }, SIG_IDLE],
      1 / 60,
    );
    expect(seq[0][0]).toBe('hurt');
    expect(seq[1][0]).toBe('hurt');
    // 第二次受击让状态机继续停在 hurt，但工作信号仍在时优先恢复 work 之前的迁移路径
    expect(seq[2][0]).toBe('hurt');
    expect(seq[3][0]).toBe('idle');
  });
});

describe('姿态包络（连续、确定性）', () => {
  it('attackRaise 两端为 0，中途先抬后落，采样可复现', () => {
    expect(attackRaise(0)).toBe(0);
    expect(attackRaise(POSTURE_SECONDS.attack)).toBeCloseTo(0, 6);
    const mid = attackRaise(POSTURE_SECONDS.attack * 0.2);
    expect(mid).toBeLessThan(0); // 前摇：抬臂
    expect(attackRaise(POSTURE_SECONDS.attack * 0.55)).toBeGreaterThan(0); // 挥击：劈下
    expect(attackRaise(POSTURE_SECONDS.attack * 0.2)).toBe(mid);
  });

  it('hurtWeight 峰值在入场、归零在离场；workWeight 淡入', () => {
    expect(hurtWeight(0)).toBe(1);
    expect(hurtWeight(POSTURE_SECONDS.hurt)).toBe(0);
    expect(workWeight(0)).toBe(0);
    expect(workWeight(0.5)).toBe(1);
  });

  it('applyPostureLayer：hurt 后仰、attack 抬臂、idle/move 不叠加', () => {
    const model = buildZombie();
    const body = (model as unknown as { group: THREE.Group }).group.children.find((o) => o instanceof THREE.Mesh)!;
    // 僵尸第一只手臂的静置角为 -PI/2.1（builder 设定）
    const restX = -Math.PI / 2.1;
    const armProbe = { rotation: { x: restX } } as unknown as THREE.Object3D;
    const rig = { arms: [armProbe], armRestX: [restX], body, head: body };

    applyPostureLayer({ state: 'idle', t: 0 }, rig);
    expect(armProbe.rotation.x).toBe(restX); // idle 不叠加，保持既有值

    applyPostureLayer({ state: 'attack', t: POSTURE_SECONDS.attack * 0.2 }, rig);
    expect(armProbe.rotation.x).toBeLessThan(restX); // 前摇抬臂

    armProbe.rotation.x = restX;
    applyPostureLayer({ state: 'hurt', t: 0 }, rig);
    expect(body.rotation.x).toBeLessThan(0); // 后仰
  });
});

describe('模型层接入（向后兼容）', () => {
  it('回落口径：不传姿态 = 传 idle 姿态（腿摆完全一致）；hurt 才产生叠加', () => {
    const plain = buildPig();
    plain.animate(0.5, true);
    const idled = buildPig();
    idled.animate(0.5, true, undefined, { state: 'idle', t: 0 });
    const hurt = buildPig();
    hurt.animate(0.5, true, undefined, { state: 'hurt', t: 0 });
    const legSet = (m: MobModel) => m.group.children.filter((o) => o instanceof THREE.Group) as THREE.Group[];
    const a = legSet(plain);
    const b = legSet(idled);
    const c = legSet(hurt);
    // 既有公式：s = sin(0.5)*0.7，对角同向
    const s = Math.sin(0.5) * 0.7;
    expect(a[0].rotation.x).toBeCloseTo(s, 6);
    for (let i = 0; i < 4; i++) expect(b[i].rotation.x).toBeCloseTo(a[i].rotation.x, 6);
    // hurt 入场权重 1，腿序符号 [1,-1,-1,1] × 0.26
    expect(c[0].rotation.x).toBeCloseTo(a[0].rotation.x + 0.26, 6);
    expect(c[3].rotation.x).toBeCloseTo(a[3].rotation.x + 0.26, 6);
  });

  it('篮球只处理自旋，姿态参数对其无副作用', () => {
    const ball = buildBasketball();
    const before = ball.group.rotation.x;
    ball.animate(1, true, { x: 1, y: 0, z: 0 }, { state: 'attack', t: 0.1 });
    expect(ball.group.rotation.x).toBe(before);
  });

  it('村民保留既有 setWorking 在岗动作（手臂不交给姿态层）', () => {
    const villager = buildVillager('farmer');
    villager.setWorking?.(true);
    villager.animate(1.2, false, undefined, { state: 'work', t: 0.5 });
    // 既有分支在 phase*2.2 驱动下手臂必然偏离静置角 -0.95（证明走的是旧在岗动作）
    const arms = villager.group.children.filter((o) => o instanceof THREE.Group);
    expect(Math.abs((arms[0] as THREE.Group).rotation.x + 0.95)).toBeGreaterThan(0.01);
  });

  it('商人获得攻击姿态：attack 采样抬起手臂（相对静置 0）', () => {
    const trader = buildTrader();
    trader.animate(0.1, false, undefined, { state: 'attack', t: POSTURE_SECONDS.attack * 0.2 });
    const arms = trader.group.children.filter((o) => o instanceof THREE.Group);
    expect((arms[0] as THREE.Group).rotation.x).toBeLessThan(-0.2);
  });
});

describe('实体集成（事件驱动、无随机）', () => {
  it('hurt 不再整体缩放，改为模型层后仰；hp / 事件照常', () => {
    const { e } = setupHostile('zombie');
    const maxHp = e.maxHp;
    e.hurt(2, 0, 0);
    expect(e.hp).toBe(maxHp - 2);
    expect(e.model.group.scale.x).toBe(1); // 不再是 1.14
    e.update(
      1 / 60,
      stubWorld() as never,
      {
        playerPos: { x: 99, y: 40, z: 99 },
        playerDead: false,
        hurtPlayer: () => true,
      } as unknown as EntityContext,
    );
    // 受击帧姿态为 hurt：僵尸身体后仰（body 是 group 里第一个 Mesh）
    const body = e.model.group.children.find((o) => o instanceof THREE.Mesh) as THREE.Mesh;
    expect(body.rotation.x).toBeLessThan(-0.05);
  });

  it('近战 strike 置位攻击姿态：下一帧僵尸手臂抬离静置角', () => {
    const { e, ctx, calls } = setupHostile('zombie');
    e.yaw = 0;
    const restX = -Math.PI / 2.1;
    let raised = false;
    for (let i = 0; i < 3; i++) {
      e.update(1 / 60, stubWorld() as never, ctx);
      const arms = e.model.group.children.filter((o) => o instanceof THREE.Group);
      if ((arms[0] as THREE.Group).rotation.x < restX - 0.05) raised = true;
    }
    expect(calls.hurt).toBeGreaterThan(0); // 确以玩家为目标完成一次结算
    expect(raised).toBe(true);
  });

  it('全部已注册实体：pose 四态调用不抛错、变换有限（29+ 种不退化）', () => {
    const manager = new EntityManager(stubWorld() as never, new THREE.Scene(), stubEvents() as never, 1);
    const states: PostureState[] = ['idle', 'move', 'attack', 'hurt', 'work'];
    let checked = 0;
    const types = (manager as unknown as { types: Map<string, { build(): MobModel }> }).types;
    for (const type of types.values()) {
      const model = type.build();
      for (const state of states) {
        model.animate(0.7, state === 'move', undefined, { state, t: 0.1 });
      }
      for (const child of model.group.children) {
        expect(Number.isFinite(child.rotation.x)).toBe(true);
        expect(Number.isFinite(child.position.y)).toBe(true);
      }
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(29);
  });
});
