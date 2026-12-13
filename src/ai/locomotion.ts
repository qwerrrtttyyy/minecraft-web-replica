import { AI_PERCEPTION } from '../core/tuning';
import type { TickContext } from './Node';
import type { WorldView } from './Perception';
import { findPath, type PathNode, smoothPath } from './pathfind';

/** 运动层选项。 */
export interface LocomotionOptions {
  /** 移动速度（格 / 秒） */
  speed?: number;
  /** 路径节点到达半径（格） */
  nodeRadius?: number;
  /** 卡住判定阈值（tick） */
  stuckTicks?: number;
  /** 卡住判定的位移阈值（格） */
  stuckEpsilon?: number;
  /** 每秒重规划次数上限 */
  replanPerSecond?: number;
}

/**
 * 运动层：把「目标点」变成「移动意图」。
 *
 * AI 只写黑板意图（moveYaw / moveSpeed / jumpRequested），
 * 物理仍在实体层——与升级前「AI 只出意图」的边界一致。
 */
export class Locomotion {
  private path: PathNode[] = [];
  private index = 0;
  private stuckCount = 0;
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  private replanTokens = 0;
  private lastReplanTime = Number.NEGATIVE_INFINITY;
  /** 刚规划完路径：本帧不计入卡住判定（实体还没来得及移动） */
  private freshPath = false;

  constructor(private readonly options: LocomotionOptions = {}) {}

  /** 当前是否有可跟随的路径。 */
  get hasPath(): boolean {
    return this.index < this.path.length;
  }

  /** 路径剩余节点数（诊断用）。 */
  get remaining(): number {
    return Math.max(0, this.path.length - this.index);
  }

  /** 丢弃当前路径。 */
  clear(): void {
    this.path = [];
    this.index = 0;
    this.stuckCount = 0;
  }

  /**
   * 规划一条通往目标的路径。
   *
   * 受每秒重规划预算限制（replanPerSecond），预算用尽时返回 false，
   * 调用方应退化为直线接近而不是反复重算。
   */
  plan(
    world: WorldView,
    from: { x: number; y: number; z: number },
    goal: { x: number; y: number; z: number },
    now = 0,
  ): boolean {
    if (now - this.lastReplanTime >= 1) {
      this.replanTokens = this.options.replanPerSecond ?? AI_PERCEPTION.replanPerSecond;
      this.lastReplanTime = now;
    }
    if (this.replanTokens <= 0) return false;
    this.replanTokens--;
    const result = findPath(world, from, goal);
    if (!result.found) {
      this.clear();
      return false;
    }
    this.path = smoothPath(result.nodes);
    this.index = 0;
    this.stuckCount = 0;
    this.freshPath = true;
    this.lastX = from.x;
    this.lastZ = from.z;
    return true;
  }

  /**
   * 跟随路径：写入移动意图。
   *
   * 返回 false 表示「当前没有可跟随的路径」（调用方需重规划或退化）。
   * 卡住检测：连续 stuckTicks 次位移不足 → 丢弃路径并返回 false。
   */
  follow(ctx: TickContext): boolean {
    const speed = this.options.speed ?? 1;
    const radius = this.options.nodeRadius ?? AI_PERCEPTION.pathNodeRadius;
    const stuckTicks = this.options.stuckTicks ?? AI_PERCEPTION.stuckTicks;
    const epsilon = this.options.stuckEpsilon ?? AI_PERCEPTION.stuckEpsilon;

    // 卡住检测
    const { x, z } = ctx.entity.pos;
    if (this.freshPath) {
      // 刚规划完：本帧跳过卡住判定，并把基准位置刷新到当前位置
      this.freshPath = false;
      this.lastX = x;
      this.lastZ = z;
    } else if (Number.isFinite(this.lastX)) {
      const moved = Math.hypot(x - this.lastX, z - this.lastZ);
      if (moved < epsilon) {
        this.stuckCount++;
        if (this.stuckCount >= stuckTicks) {
          this.clear();
          return false;
        }
      } else {
        this.stuckCount = 0;
      }
    }
    this.lastX = x;
    this.lastZ = z;

    if (!this.hasPath) {
      ctx.blackboard.set('moving', false);
      ctx.blackboard.set('moveSpeed', 0);
      return false;
    }

    const waypoint = this.path[this.index];
    const dx = waypoint.x + 0.5 - x;
    const dy = waypoint.y + 0.5 - ctx.entity.pos.y;
    const dz = waypoint.z + 0.5 - z;
    const horizontal = Math.hypot(dx, dz);

    if (horizontal <= radius && Math.abs(dy) <= 1.2) {
      this.index++;
      if (!this.hasPath) {
        ctx.blackboard.set('moving', false);
        ctx.blackboard.set('moveSpeed', 0);
        return true;
      }
    }

    const target = this.path[this.index];
    const tdx = target.x + 0.5 - x;
    const tdz = target.z + 0.5 - z;
    ctx.blackboard.set('moveYaw', Math.atan2(-tdx, -tdz));
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', speed);
    // 需要上升一格时请求跳跃（实体层消费）
    const needJump = target.y + 0.5 - ctx.entity.pos.y > 0.6;
    ctx.blackboard.set('jumpRequested', needJump);
    return true;
  }
}
