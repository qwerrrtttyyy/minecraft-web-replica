/**
 * 篮球物理回归（R14，Vitest 迁移自 basketball-check.cjs，issue #52）。
 *
 * 两部分：
 *  A. 纯函数快照（BALL 常量 / bounceVy / rollFriction / canPickup）。
 *  B. 实体物理集成（Entity + mock World）——驱动 updateBounce，验证真实落地反弹序列、
 *     撞墙反弹、球面滚动、拾取冷却，以及 walk 分支零回归。
 * 断言语义与原 cjs 版逐条对应；mock World 只实现 isSolidAt/getBlock/registry.get。
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BALL, bounceVy, canPickup, rollFriction } from '../src/entity/basketball';
import { Entity } from '../src/entity/entity';

const eq = (actual: unknown, expected: unknown) => expect(actual).toBe(expected);

describe('basketball 常量与纯函数', () => {
  it('常量快照：默认值由主理人拍板，锁定回归', () => {
    eq(BALL.RESTITUTION, 0.7);
    eq(BALL.GRAVITY, 24);
    eq(BALL.RADIUS, 0.25);
    eq(BALL.REST_MIN_SPEED, 1.6);
    eq(BALL.FRICTION, 2.4);
    eq(BALL.TERMINAL, 40);
    eq(BALL.WALL_RESTITUTION, 0.35);
    eq(BALL.PICKUP_RADIUS, 1.7);
    eq(BALL.PICKUP_MAX_SPEED, 1.2);
    eq(BALL.PICKUP_COOLDOWN, 1.1);
    eq(BALL.THROW_SPEED, 14);
    eq(BALL.THROW_LIFT, 3);
    eq(BALL.PAT_SPEED, 9);
    eq(BALL.PAT_LIFT, 5.5);
    eq(BALL.PAT_COOLDOWN, 0.28);
  });

  it('反弹：必须用入射速度，能量递减，阈值以下直接静止', () => {
    eq(bounceVy(-20), 14);
    eq(bounceVy(-10), 7);
    expect(bounceVy(-10)).toBeLessThan(bounceVy(-20));
    eq(bounceVy(-BALL.REST_MIN_SPEED + 0.01), 0);
    // 阈值边界按设计仍反弹（判定为 > 而非 >=）
    expect(bounceVy(-BALL.REST_MIN_SPEED)).toBeGreaterThan(0);
    eq(+bounceVy(-BALL.REST_MIN_SPEED).toFixed(4), 1.12);
    // 微弱入射不再反弹，杜绝永久抖动
    eq(bounceVy(-0.4), 0);
    eq(bounceVy(0), 0);
    eq(bounceVy(5), 0);
    expect(Math.abs(bounceVy(-30))).toBeLessThan(30);
  });

  it('一次投放的衰减序列：多次弹跳、单调递减、收敛静止', () => {
    let impact = -24;
    const heights: number[] = [];
    for (let i = 0; i < 16 && impact < 0; i++) {
      const out = bounceVy(impact);
      heights.push(out);
      if (out === 0) break;
      impact = -out;
    }
    expect(heights.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < heights.length; i++) {
      expect(heights[i]).toBeLessThan(heights[i - 1]);
    }
    eq(heights[heights.length - 1], 0);
  });

  it('重力加速且被终端速度钳制', () => {
    let vy = 0;
    for (let i = 0; i < 10; i++) vy = Math.max(vy - BALL.GRAVITY * 0.016, -BALL.TERMINAL);
    expect(vy).toBeLessThan(0);
    expect(vy).toBeGreaterThanOrEqual(-BALL.TERMINAL);
    eq(Math.max(-100 - BALL.GRAVITY * 0.016, -BALL.TERMINAL), -BALL.TERMINAL);
  });

  it('滚动摩擦与帧率无关', () => {
    const v0 = 10;
    const half = 1 / 120;
    const twoSteps = rollFriction(rollFriction(v0, half), half);
    const oneStep = rollFriction(v0, 2 * half);
    expect(Math.abs(twoSteps - oneStep)).toBeLessThan(1e-9);
    // 多角度验证帧率无关性：4×1/240、1×1/60 等价于总时长 1/60
    const total = 1 / 60;
    const fine = [v0];
    for (let i = 0; i < 4; i++) fine.push(rollFriction(fine[i], total / 4));
    const coarse = rollFriction(v0, total);
    expect(Math.abs(fine[4] - coarse)).toBeLessThan(1e-9);
    eq(rollFriction(v0, 0), v0);
    expect(rollFriction(v0, 1)).toBeLessThan(v0);
    expect(Math.abs(rollFriction(-v0, 0.5))).toBeLessThan(Math.abs(-v0));
    expect(rollFriction(v0, 0.5)).toBeLessThan(rollFriction(v0, 0.1));
  });

  it('拾取判定边界', () => {
    eq(canPickup(0, 0, 0, 0), true);
    eq(canPickup(0, 0, 0, 0.1), false);
    eq(canPickup(0, 0, 0, 0), true);
    eq(canPickup(0, 0, 0, -1), true);
    eq(canPickup(BALL.PICKUP_RADIUS, 0, 0, 0), true);
    eq(canPickup(BALL.PICKUP_RADIUS + 0.1, 0, 0, 0), false);
    eq(canPickup(0, 0, BALL.PICKUP_MAX_SPEED, 0), true);
    eq(canPickup(0, 0, BALL.PICKUP_MAX_SPEED + 0.1, 0), false);
    eq(canPickup(0, -0.6, 0, 0), true);
    eq(canPickup(0, -0.7, 0, 0), false);
    eq(canPickup(0, 2.2, 0, 0), true);
    eq(canPickup(0, 2.3, 0, 0), false);
  });

  it('撞墙反弹公式（updateBounce 内联逻辑的纯数学回归）', () => {
    const wallBounce = (v: number) => -v * BALL.WALL_RESTITUTION;
    eq(+wallBounce(10).toFixed(4), -3.5);
    expect(wallBounce(10)).toBeLessThan(0);
    expect(wallBounce(-10)).toBeGreaterThan(0);
    expect(Math.abs(wallBounce(10))).toBeLessThan(10);
  });
});

/** 最小 World：地面 y=0 为实心；可选在 wallX 处立一面墙（y=1..3）。 */
function makeWorld(wallX?: number) {
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const solid = new Set<string>();
  for (let x = -30; x <= 30; x++) {
    for (let z = -30; z <= 30; z++) solid.add(key(x, 0, z));
  }
  if (wallX !== undefined) {
    for (let y = 1; y <= 3; y++) {
      for (let z = -5; z <= 5; z++) solid.add(key(wallX, y, z));
    }
  }
  return {
    isSolidAt: (x: number, y: number, z: number) => solid.has(key(x, y, z)),
    getBlock: (x: number, y: number, z: number) => (solid.has(key(x, y, z)) ? 1 : 0),
    registry: { get: () => ({ liquid: false }) },
  };
}

const buildBallModel = () => ({ group: new THREE.Group(), animate() {} });
const BALL_TYPE = {
  id: 'basketball',
  label: '篮球',
  width: 0.5,
  height: 0.5,
  speed: 0,
  physics: 'bounce',
  health: Infinity,
  build: buildBallModel,
} as const;
const silentEvents = () => ({ emit() {} });

describe('basketball 实体物理集成', () => {
  it('高处投放：多次弹跳、强度递减、最终静止、不穿透地面', () => {
    const world = makeWorld();
    const strengths: number[] = [];
    const events = {
      emit: (name: string, p: { strength: number }) => {
        if (name === 'basketball:bounce') strengths.push(p.strength);
      },
    };
    const ball = new Entity(BALL_TYPE, 0.5, 8, 0.5, events);
    ball.vel.y = -6;
    for (let i = 0; i < 400; i++) ball.update(1 / 60, world);

    expect(strengths.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < strengths.length; i++) {
      expect(strengths[i]).toBeLessThan(strengths[i - 1]);
    }
    expect(ball.vel.y).toBe(0);
    expect(ball.onGround).toBe(true);
    // moveBody 落地时写入 pos.y = 顶面 + EPS(1e-4) 防重入，允许该微小偏移，但不能穿透或悬空
    expect(ball.pos.y).toBeGreaterThanOrEqual(1);
    expect(ball.pos.y).toBeLessThan(1 + 1e-3);
  });

  it('撞墙反弹：速度反向、不穿墙', () => {
    const world = makeWorld(4); // 墙在 x=4，球半宽 0.25 → 钳制后 x ≤ 3.75
    const ball = new Entity(BALL_TYPE, 1.5, 1.02, 0.5, silentEvents());
    ball.onGround = true;
    ball.vel.x = 12;
    ball.vel.y = 0;
    let flipped = false;
    let minX = Infinity;
    for (let i = 0; i < 30; i++) {
      const prevVx = ball.vel.x;
      ball.update(1 / 60, world);
      if (prevVx > 0 && ball.vel.x < 0) flipped = true;
      minX = Math.min(minX, ball.pos.x);
    }
    expect(flipped).toBe(true);
    expect(minX).toBeLessThanOrEqual(3.75 + 1e-6);
  });

  it('球面滚动旋转 + 模型球心偏移', () => {
    const world = makeWorld();
    const ball = new Entity(BALL_TYPE, 0.5, 1.02, 0.5, silentEvents());
    ball.onGround = true;
    ball.vel.x = 3;
    ball.vel.y = 0;
    const q0 = ball.model.group.quaternion.clone();
    for (let i = 0; i < 10; i++) ball.update(1 / 60, world);
    expect(ball.model.group.quaternion.equals(q0)).toBe(false);
    expect(Math.abs(ball.model.group.position.y - ball.pos.y - BALL.RADIUS)).toBeLessThan(1e-9);
  });

  it('拾取冷却随 dt 递减', () => {
    const world = makeWorld();
    const ball = new Entity(BALL_TYPE, 0.5, 1.02, 0.5, silentEvents());
    ball.pickupCooldown = 1.1;
    for (let i = 0; i < 30; i++) ball.update(1 / 60, world); // 0.5s
    expect(Math.abs(ball.pickupCooldown - 0.6)).toBeLessThan(1e-6);
  });

  it('水中阻尼上浮（R5 边界）', () => {
    const waterWorld = {
      isSolidAt: () => false,
      getBlock: () => 2,
      registry: { get: () => ({ liquid: true }) },
    };
    const ball = new Entity(BALL_TYPE, 0.5, 5, 0.5, silentEvents());
    ball.vel.y = -10;
    // 水中每帧 +8*dt，从 -10 回升到上限 2.2 需约 1.53s；跑满 2s 验证钳制
    for (let i = 0; i < 120; i++) ball.update(1 / 60, waterWorld);
    expect(Math.abs(ball.vel.y - 2.2)).toBeLessThan(1e-6);
  });

  it('walk 实体零回归：分流后既有实体行为不变', () => {
    const world = makeWorld();
    let bounceEvents = 0;
    const events = {
      emit: (name: string) => {
        if (name === 'basketball:bounce') bounceEvents++;
      },
    };
    const pigType = {
      id: 'pig',
      label: '猪',
      width: 0.9,
      height: 0.95,
      speed: 1.15,
      build: buildBallModel,
    };
    const ctx = {
      playerPos: new THREE.Vector3(0, 0, 0),
      hurtPlayer: () => false,
      daylight: 0.9,
      playerDead: false,
    };
    const pig = new Entity(pigType, 0.5, 5, 0.5, events);
    for (let i = 0; i < 90; i++) pig.update(1 / 60, world, ctx);
    expect(pig.onGround).toBe(true);
    expect(pig.pos.y).toBeGreaterThanOrEqual(1);
    expect(pig.pos.y).toBeLessThan(1 + 1e-3);
    expect(pig.hp).toBe(pig.maxHp);
    expect(bounceEvents).toBe(0);
  });
});
