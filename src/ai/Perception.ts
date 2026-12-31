import { AI_PERCEPTION } from '../core/tuning';
import { WORLD_HEIGHT } from '../core/types';
import type { NearbyEntity, SensorSnapshot, SoundCue, Vec3 } from './sensors';

/**
 * 只读世界视图：AI 层看到的世界的最小接口。
 *
 * `isLiquid` / `isHazard` 是可选扩展——上层（main.ts）有方块注册表时注入，
 * 没注入时危险评估退化为「不检测」，不影响其余行为。
 */
export interface WorldView {
  getBlock(x: number, y: number, z: number): number;
  isSolidAt(x: number, y: number, z: number): boolean;
  surfaceHeight(x: number, z: number): number;
  /**
   * 行星式世界（上游 PR #99）：水平方向的最短位移不是欧氏距离，
   * 由世界侧给出 blockDelta(from, to)。缺省时按普通欧氏平面处理。
   */
  planet?: {
    blockDelta(from: number, to: number): number;
  };
  /** 可选：液体判定 */
  isLiquid?(x: number, y: number, z: number): boolean;
  /** 可选：危险方块判定（岩浆 / 火） */
  isHazard?(x: number, y: number, z: number): boolean;
}

/** 感知参数覆盖项。 */
export interface PerceptionOptions {
  /** 水平视野角（度），>= 360 表示全向 */
  fovDeg?: number;
  /** 垂直视野角（度） */
  verticalFovDeg?: number;
  /** 听觉半径（格） */
  hearingRange?: number;
  /** 视觉半径（格） */
  sightRange?: number;
}

/** 眼睛高度：视线判定时两端抬高的格数（与上游 canSee 默认值一致）。 */
const EYE_HEIGHT = 1.5;

/** 可被感知的世界外实体（最小形状）。 */
export interface SensedEntity {
  id: number;
  pos: Vec3;
  type?: { id: string };
  /** 是否幼体：幼崽跟随只认成体同类 */
  baby?: boolean;
}

/**
 * 只读感知视图（1.6.10-alpha.1 感知层 v2）。
 *
 * 相比 v1 的三处变化：
 * 1. 视线判定改为 **FOV 扇形 + DDA 体素步进**，不再用 0.5 步长线性采样（薄墙漏检）；
 * 2. 新增听觉（声源）与危险评估；
 * 3. 邻近实体由上层注入（v1 的实体列表恒为空，群体感知无从谈起）。
 *
 * 纯逻辑：不 import three / DOM。
 */
export class Perception {
  constructor(
    private readonly world: WorldView,
    private readonly entities: ReadonlyArray<SensedEntity> = [],
    private readonly options: PerceptionOptions = {},
  ) {}

  /** 水平方向位移：行星世界走世界侧最短位移，普通平面走欧氏差。 */
  private delta(a: { pos: Vec3 }, b: { pos: Vec3 }) {
    return {
      dx: this.world.planet?.blockDelta(a.pos.x, b.pos.x) ?? b.pos.x - a.pos.x,
      dy: b.pos.y - a.pos.y,
      dz: this.world.planet?.blockDelta(a.pos.z, b.pos.z) ?? b.pos.z - a.pos.z,
    };
  }

  /** 两点距离。 */
  distance(a: { pos: Vec3 }, b: { pos: Vec3 }): number {
    const { dx, dy, dz } = this.delta(a, b);
    return Math.hypot(dx, dy, dz);
  }

  /** 半径内的其他实体（保持 v1 语义：排除自身）。 */
  getNearby(
    entity: { id: number; pos: Vec3 },
    radius: number,
    typeFilter?: (e: SensedEntity) => boolean,
  ): ReadonlyArray<SensedEntity> {
    return this.entities.filter(
      (e) => e.id !== entity.id && this.distance(entity, e) <= radius && (!typeFilter || typeFilter(e)),
    );
  }

  /** 半径内的其他实体（带类型与距离，供目标层 / 群体行为使用）。 */
  getNearbyDetailed(entity: { id: number; pos: Vec3 }, radius: number): NearbyEntity[] {
    const out: NearbyEntity[] = [];
    for (const e of this.entities) {
      if (e.id === entity.id) continue;
      const d = this.distance(entity, e);
      if (d > radius) continue;
      out.push({ id: e.id, typeId: e.type?.id ?? '', pos: { ...e.pos }, distance: d, baby: e.baby });
    }
    return out;
  }

  /**
   * 视线判定：视野扇形 + DDA 体素步进遮挡。
   *
   * 实体没有朝向信息时不做 FOV 限制（保持旧行为：360° 可见）。
   * 视线两端各抬高 eyeHeight：从脚底连线看会被「高差一格 / 站在台阶上」挡住视线，
   * 抬高到眼睛高度后才与上游「视线按眼睛高度判定」的口径一致。
   */
  canSee(entity: { pos: Vec3; yaw?: number }, target: { pos: Vec3 }, maxDist: number, eyeHeight = 1.5): boolean {
    const d = this.distance(entity, target);
    if (d > maxDist) return false;
    if (!this.inFov(entity, target)) return false;
    return !this.blocked(entity.pos, target.pos, eyeHeight);
  }

  /** 目标是否落在视野扇形内。 */
  inFov(entity: { pos: Vec3; yaw?: number }, target: { pos: Vec3 }): boolean {
    const yaw = entity.yaw;
    const fov = this.options.fovDeg ?? AI_PERCEPTION.fovDeg;
    if (typeof yaw !== 'number' || fov >= 360) return true;
    const dx = target.pos.x - entity.pos.x;
    const dz = target.pos.z - entity.pos.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal < 1e-6) return true;
    // 实体朝向：forward = (-sin yaw, -cos yaw)
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const cos = (dx / horizontal) * fx + (dz / horizontal) * fz;
    const half = ((fov * Math.PI) / 360) % Math.PI;
    if (cos < Math.cos(half)) return false;
    // 垂直视野：偏角超过垂直 FOV 的一半即视为不在视野内
    // （实体没有俯仰信息，这里用水平距离与高度差算仰角）
    const verticalFov = this.options.verticalFovDeg ?? AI_PERCEPTION.verticalFovDeg;
    if (verticalFov >= 180) return true;
    const dy = Math.abs(target.pos.y - entity.pos.y);
    const angle = Math.atan2(dy, horizontal);
    return angle <= ((verticalFov * Math.PI) / 360) % Math.PI;
  }

  /**
   * DDA 体素步进遮挡判定。
   *
   * 只检查射线经过的**方块中心所在格**，避免 v1 的 0.5 步长采样穿过薄墙。
   */
  blocked(from: Vec3, to: Vec3, eyeHeight = 0): boolean {
    // 行星世界：路径是曲面弧线，DDA 的直线假设不成立，退回弧线采样
    if (this.world.planet) return this.blockedSampled(from, to, eyeHeight);
    const fromY = from.y + eyeHeight;
    const toY = to.y + eyeHeight;
    let x = Math.floor(from.x);
    let y = Math.floor(fromY);
    let z = Math.floor(from.z);
    const x1 = Math.floor(to.x);
    const y1 = Math.floor(toY);
    const z1 = Math.floor(to.z);
    if (x === x1 && y === y1 && z === z1) return false;

    // 共享参数 t ∈ [0,1]：各轴的「下一格边界」都换算到同一个 t 上，
    // 否则各轴步长不可比（斜向射线会走错格子）。
    const dx = to.x - from.x;
    const dy = toY - fromY;
    const dz = to.z - from.z;
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX === 0 ? Infinity : Math.abs(1 / dx);
    const tDeltaY = stepY === 0 ? Infinity : Math.abs(1 / dy);
    const tDeltaZ = stepZ === 0 ? Infinity : Math.abs(1 / dz);
    let tMaxX = stepX === 0 ? Infinity : (stepX > 0 ? x + 1 - from.x : from.x - x) * tDeltaX;
    let tMaxY = stepY === 0 ? Infinity : (stepY > 0 ? y + 1 - fromY : fromY - y) * tDeltaY;
    let tMaxZ = stepZ === 0 ? Infinity : (stepZ > 0 ? z + 1 - from.z : from.z - z) * tDeltaZ;

    // 上限：格距的曼哈顿长度，防止病态输入造成死循环
    const limit = Math.abs(dx) + Math.abs(dy) + Math.abs(dz) + 2;
    for (let i = 0; i < limit; i++) {
      // 并列最小值时各轴同时推进一格，否则正对角线会被拆成阶梯（走偏格子）
      const tMin = Math.min(tMaxX, tMaxY, tMaxZ);
      if (tMaxX === tMin) {
        x += stepX;
        tMaxX += tDeltaX;
      }
      if (tMaxY === tMin) {
        y += stepY;
        tMaxY += tDeltaY;
      }
      if (tMaxZ === tMin) {
        z += stepZ;
        tMaxZ += tDeltaZ;
      }
      if (x === x1 && y === y1 && z === z1) return false;
      if (y < 0 || y >= WORLD_HEIGHT) return false;
      if (this.world.isSolidAt(x, y, z)) return true;
    }
    return false;
  }

  /** 弧线采样遮挡判定（行星世界专用）：沿最短位移方向等距采样。 */
  private blockedSampled(from: Vec3, to: Vec3, eyeHeight = 0): boolean {
    const dx = this.world.planet?.blockDelta(from.x, to.x) ?? to.x - from.x;
    const dz = this.world.planet?.blockDelta(from.z, to.z) ?? to.z - from.z;
    const dy = to.y - from.y;
    const steps = Math.ceil(Math.hypot(dx, dy, dz) / 0.5);
    if (steps <= 0) return false;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = from.x + dx * t;
      const y = from.y + eyeHeight + dy * t;
      const z = from.z + dz * t;
      if (this.world.isSolidAt(Math.floor(x), Math.floor(y), Math.floor(z))) return true;
    }
    return false;
  }

  /** 听觉判定：声源在听觉半径（或自身响度）内即可听见。 */
  hear(
    cue: SoundCue,
    entity: { pos: Vec3 },
    range = this.options.hearingRange ?? AI_PERCEPTION.hearingRadius,
  ): boolean {
    const d = Math.hypot(cue.x - entity.pos.x, cue.y - entity.pos.y, cue.z - entity.pos.z);
    return d <= Math.max(range, cue.loudness);
  }

  /** 脚底方块在液体 id 列表中 → true。 */
  isInWater(entity: { pos: Vec3 }, liquidBlockIds: number[] = []): boolean {
    const { x, y, z } = entity.pos;
    if (liquidBlockIds.length > 0) {
      return liquidBlockIds.includes(this.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z)));
    }
    if (this.world.isLiquid) return this.world.isLiquid(Math.floor(x), Math.floor(y), Math.floor(z));
    return false;
  }

  /**
   * 实体正上方无固体方块即视为在天空下。
   *
   * 扫描封顶 16 格：更深的遮蔽（洞穴顶）对「是否露天」判定没有额外意义，
   * 但每 tick 扫满 80 格会吃掉 AI 的帧预算。
   */
  isUnderSky(entity: { pos: Vec3 }): boolean {
    const { x, y, z } = entity.pos;
    const top = Math.min(WORLD_HEIGHT, Math.floor(y) + 1 + 16);
    for (let yy = Math.floor(y) + 1; yy < top; yy++) {
      if (this.world.isSolidAt(Math.floor(x), yy, Math.floor(z))) return false;
    }
    return true;
  }

  /** 危险评估：液体 / 露天 / 黑暗 / 附近危险方块 / 坠落风险。 */
  hazardAt(entity: { pos: Vec3 }, darkness = 0): SensorSnapshot['hazard'] {
    const { x, y, z } = entity.pos;
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const inWater = this.world.isLiquid ? this.world.isLiquid(fx, fy, fz) : false;
    const underSky = this.isUnderSky(entity);
    let hazardNear = false;
    if (this.world.isHazard) {
      for (let dx = -1; dx <= 1 && !hazardNear; dx++) {
        for (let dz = -1; dz <= 1 && !hazardNear; dz++) {
          for (let dy = -1; dy <= 1 && !hazardNear; dy++) {
            if (this.world.isHazard(fx + dx, fy + dy, fz + dz)) hazardNear = true;
          }
        }
      }
    }
    // 坠落风险：脚下方块悬空且下方没有支撑
    let fallRisk = 0;
    if (!this.world.isSolidAt(fx, fy - 1, fz)) {
      for (let d = 2; d <= 4; d++) {
        if (this.world.isSolidAt(fx, fy - d, fz)) {
          fallRisk = (4 - d) / 3;
          break;
        }
        fallRisk = 1;
      }
    }
    return { inWater, underSky, darkness, hazardNear, fallRisk };
  }

  /**
   * 一次完整感知：视觉 + 听觉 + 邻近实体 + 危险评估。
   *
   * 结果写入传入的 snapshot（就地复用，零分配）。
   */
  sense(
    entity: { id: number; pos: Vec3; yaw?: number },
    opts: {
      playerPos: Vec3;
      daylight: number;
      visionRange: number;
      hearingRange: number;
      soundBus?: { nearest(pos: Vec3, range: number): SoundCue | null };
      snapshot: SensorSnapshot;
      /** 是否本次重算危险评估（默认 true；按节流频率传 false 可复用上次数值） */
      withHazard?: boolean;
    },
  ): SensorSnapshot {
    const snap = opts.snapshot;
    const distance = this.distance(entity, { pos: opts.playerPos });
    const inFov = this.inFov(entity, { pos: opts.playerPos });
    const blocked =
      distance <= opts.visionRange && inFov ? this.blocked(entity.pos, opts.playerPos, EYE_HEIGHT) : false;
    snap.vision.distance = distance;
    snap.vision.inFov = inFov;
    snap.vision.blocked = blocked;
    snap.vision.visible = distance <= opts.visionRange && inFov && !blocked;

    const cue = opts.soundBus?.nearest(entity.pos, opts.hearingRange) ?? null;
    snap.hearing.heard = cue !== null;
    snap.hearing.loudness = cue?.loudness ?? 0;
    snap.hearing.distance = cue
      ? Math.hypot(cue.x - entity.pos.x, cue.y - entity.pos.y, cue.z - entity.pos.z)
      : Infinity;

    const nearby = this.getNearbyDetailed(entity, AI_PERCEPTION.nearbyRadius);
    snap.nearby.length = 0;
    for (const n of nearby) snap.nearby.push(n);

    if (opts.withHazard !== false) {
      snap.hazard = this.hazardAt(entity, Math.max(0, Math.min(1, 1 - opts.daylight)));
    }
    return snap;
  }

  /** 8×8×8 贪婪扩展（BFS，步数上限），判定能否到达目标格。 */
  canReach(entity: { pos: Vec3 }, targetX: number, targetY: number, targetZ: number, maxSteps = 64): boolean {
    const start = { x: Math.floor(entity.pos.x), y: Math.floor(entity.pos.y), z: Math.floor(entity.pos.z) };
    const goal = { x: Math.floor(targetX), y: Math.floor(targetY), z: Math.floor(targetZ) };
    const visited = new Set<string>();
    const queue: Array<{ x: number; y: number; z: number; steps: number }> = [{ ...start, steps: 0 }];
    visited.add(`${start.x},${start.y},${start.z}`);
    const dirs = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur.x === goal.x && cur.y === goal.y && cur.z === goal.z) return true;
      if (cur.steps >= maxSteps) continue;
      for (const [dx, dy, dz] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const nz = cur.z + dz;
        const key = `${nx},${ny},${nz}`;
        if (visited.has(key)) continue;
        if (ny < 0 || ny >= WORLD_HEIGHT) continue;
        if (this.world.isSolidAt(nx, ny, nz)) continue;
        visited.add(key);
        queue.push({ x: nx, y: ny, z: nz, steps: cur.steps + 1 });
      }
    }
    return false;
  }
}
