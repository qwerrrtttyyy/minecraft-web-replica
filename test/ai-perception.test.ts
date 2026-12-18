/**
 * 感知层 v2 回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：FOV 扇形 / DDA 精确遮挡 / 听觉半径 / 邻近实体注入 / 危险评估 / 零分配复用。
 * 直接消费 src/ai TS 源码，无需浏览器。
 */
import { describe, expect, it } from 'vitest';
import { Perception, type WorldView } from '../src/ai/Perception';
import { createSensorSnapshot, resetSensorSnapshot, SoundBus } from '../src/ai/sensors';

function worldWith(solid: string[] = []): WorldView {
  const set = new Set(solid);
  return {
    getBlock: () => 0,
    isSolidAt: (x: number, y: number, z: number) => set.has(`${x},${y},${z}`),
    surfaceHeight: () => 0,
  };
}

describe('感知层 · 视野扇形（FOV）', () => {
  it('朝向正前方（yaw=0 → -z）的目标可见', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.inFov(entity, { pos: { x: 0, y: 1, z: -5 } })).toBe(true);
  });

  it('背后的目标不在视野内', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.inFov(entity, { pos: { x: 0, y: 1, z: 5 } })).toBe(false);
  });

  it('无朝向信息时不做 FOV 限制（保持旧行为：360° 可见）', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 } };
    expect(p.inFov(entity, { pos: { x: 0, y: 1, z: 5 } })).toBe(true);
  });

  it('fovDeg >= 360 视为全向', () => {
    const p = new Perception(worldWith(), [], { fovDeg: 360 });
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.inFov(entity, { pos: { x: 0, y: 1, z: 5 } })).toBe(true);
  });

  it('canSee：视野外即使无遮挡也不可见', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.canSee(entity, { pos: { x: 0, y: 1, z: 5 } }, 20)).toBe(false);
  });
});

describe('感知层 · DDA 遮挡', () => {
  it('正前方一堵墙 → 看不见（视线按眼睛高度判定，墙落在视线上）', () => {
    // 实体站在 y=1，视线抬高 1.5 格 → 射线在 y=2.5 上穿过，墙必须落在 y=2 才挡得住
    const p = new Perception(worldWith(['0,2,-2']));
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.canSee(entity, { pos: { x: 0, y: 1, z: -5 } }, 20)).toBe(false);
  });

  it('薄墙（单格）同样遮挡（旧 0.5 步长采样会漏检）', () => {
    const p = new Perception(worldWith(['0,1,-3']));
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.blocked(entity.pos, { x: 0, y: 1, z: -5 })).toBe(true);
  });

  it('不在线上的墙不遮挡', () => {
    const p = new Perception(worldWith(['3,1,-3']));
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.canSee(entity, { pos: { x: 0, y: 1, z: -5 } }, 20)).toBe(true);
  });

  it('斜向射线：各轴步长按共享参数归一，能命中斜线上的墙', () => {
    // 视线从 (0,1,0) 斜向 (6,1,-6)：45° 对角线经过的格子是 (0,-1) (1,-2) (2,-3) (3,-4)…
    const p = new Perception(worldWith(['3,1,-4']));
    expect(p.blocked({ x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: -6 })).toBe(true);
  });

  it('斜向射线：不在线上的墙不误报', () => {
    const p = new Perception(worldWith(['3,1,-2']));
    expect(p.blocked({ x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: -6 })).toBe(false);
  });

  it('超出距离 → 不可见', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 }, yaw: 0 };
    expect(p.canSee(entity, { pos: { x: 0, y: 1, z: -30 } }, 10)).toBe(false);
  });
});

describe('感知层 · 听觉', () => {
  it('声源在听觉半径内 → 听见', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 } };
    expect(p.hear({ x: 0, y: 1, z: -8, loudness: 4 }, entity, 14)).toBe(true);
  });

  it('声源超出听觉半径 → 听不见', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 } };
    expect(p.hear({ x: 0, y: 1, z: -30, loudness: 4 }, entity, 14)).toBe(false);
  });

  it('响度大于听觉半径时按响度传播（爆炸这类强声源）', () => {
    const p = new Perception(worldWith());
    const entity = { pos: { x: 0, y: 1, z: 0 } };
    expect(p.hear({ x: 0, y: 1, z: -30, loudness: 40 }, entity, 14)).toBe(true);
  });

  it('SoundBus：最近声源可查、安静声源超出半径查不到、clear 清空', () => {
    const bus = new SoundBus();
    bus.emit({ x: 0, y: 1, z: -6, loudness: 8 });
    bus.emit({ x: 40, y: 1, z: 0, loudness: 2 });
    const near = bus.nearest({ x: 0, y: 1, z: 0 }, 14);
    expect(near?.z).toBe(-6);
    // 半径 1：近处响度 8 的声源仍在传播范围内，远处安静的声源听不见
    expect(bus.nearest({ x: 0, y: 1, z: 0 }, 1)?.z).toBe(-6);
    const quiet = new SoundBus();
    quiet.emit({ x: 100, y: 1, z: 0, loudness: 1 });
    expect(quiet.nearest({ x: 0, y: 1, z: 0 }, 14)).toBeNull();
    bus.clear();
    expect(bus.list().length).toBe(0);
  });
});

describe('感知层 · 邻近实体与危险评估', () => {
  it('注入的邻近实体可被读到（含类型与距离）', () => {
    const entities = [
      { id: 1, pos: { x: 3, y: 1, z: 0 }, type: { id: 'zombie' } },
      { id: 2, pos: { x: 30, y: 1, z: 0 }, type: { id: 'pig' } },
    ];
    const p = new Perception(worldWith(), entities);
    const nearby = p.getNearbyDetailed({ id: 9, pos: { x: 0, y: 1, z: 0 } }, 8);
    expect(nearby.length).toBe(1);
    expect(nearby[0].typeId).toBe('zombie');
    expect(nearby[0].distance).toBeCloseTo(3);
  });

  it('getNearby 排除自身', () => {
    const entities = [{ id: 1, pos: { x: 0, y: 1, z: 0 } }];
    const p = new Perception(worldWith(), entities);
    expect(p.getNearby({ id: 1, pos: { x: 0, y: 1, z: 0 } }, 5).length).toBe(0);
  });

  it('危险评估：液体 / 危险方块 / 露天 / 黑暗', () => {
    const world: WorldView = {
      getBlock: () => 0,
      isSolidAt: (x, y, z) => x === 1 && y === 1 && z === 0,
      surfaceHeight: () => 0,
      isLiquid: (x, y, z) => x === 0 && y === 1 && z === 0,
      isHazard: (x, y, z) => x === 1 && y === 1 && z === 0,
    };
    const p = new Perception(world);
    const hazard = p.hazardAt({ pos: { x: 0, y: 1, z: 0 } }, 0.8);
    expect(hazard.inWater).toBe(true);
    expect(hazard.hazardNear).toBe(true);
    expect(hazard.darkness).toBeCloseTo(0.8);
    expect(hazard.underSky).toBe(true);
  });

  it('危险评估：脚下悬空 → 坠落风险 > 0', () => {
    const p = new Perception(worldWith());
    const hazard = p.hazardAt({ pos: { x: 0, y: 20, z: 0 } }, 0);
    expect(hazard.fallRisk).toBeGreaterThan(0);
  });
});

describe('感知层 · 快照复用（零分配）', () => {
  it('sense 就地写入同一快照对象', () => {
    const p = new Perception(worldWith(), [{ id: 2, pos: { x: 2, y: 1, z: 0 }, type: { id: 'pig' } }]);
    const snap = createSensorSnapshot();
    const out = p.sense(
      { id: 1, pos: { x: 0, y: 1, z: 0 }, yaw: 0 },
      { playerPos: { x: 0, y: 1, z: -4 }, daylight: 1, visionRange: 16, hearingRange: 14, snapshot: snap },
    );
    expect(out).toBe(snap);
    expect(snap.vision.visible).toBe(true);
    expect(snap.nearby.length).toBe(1);
    resetSensorSnapshot(snap);
    expect(snap.vision.visible).toBe(false);
    expect(snap.nearby.length).toBe(0);
  });

  it('超出视觉半径 → 不可见但仍记录距离', () => {
    const p = new Perception(worldWith());
    const snap = createSensorSnapshot();
    p.sense(
      { id: 1, pos: { x: 0, y: 1, z: 0 }, yaw: 0 },
      { playerPos: { x: 0, y: 1, z: -40 }, daylight: 1, visionRange: 16, hearingRange: 14, snapshot: snap },
    );
    expect(snap.vision.visible).toBe(false);
    expect(snap.vision.distance).toBeCloseTo(40);
  });
});
