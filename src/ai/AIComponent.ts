import type { BehaviorTree } from './BehaviorTree';
import { Blackboard } from './Blackboard';
import { Locomotion } from './locomotion';
import { Memory } from './memory';
import type { NodeStatus, TickContext } from './Node';
import type { Perception } from './Perception';
import { createSensorSnapshot, type SensorSnapshot } from './sensors';

/** 运行时实体标识（仅 AI 系统使用，不依赖 three / Entity 类）。 */
export interface EntityLike {
  id: number;
  pos: { x: number; y: number; z: number };
  type: { id: string };
  /** 朝向（弧度）：感知层据此做 FOV 限制 */
  yaw?: number;
  hp?: number;
  maxHp?: number;
  onGround?: boolean;
  /** 是否幼体（繁殖系统产生）：感知快照与目标层据此区分成体 / 幼崽 */
  baby?: boolean;
  /** AI 运行时挂载点（由 AIService.attach 写入） */
  aiComponent?: AIComponent;
}

/**
 * 挂在实体上的 AI 运行时：行为树 + 黑板 + 记忆 + 运动层 + 感知快照。
 *
 * 黑板是「当前状态」，记忆是「带过期时间的情报」，两者分工不同、生命周期不同。
 */
export class AIComponent {
  readonly entity: EntityLike;
  readonly tree: BehaviorTree;
  readonly seed: number;
  readonly blackboard = new Blackboard();
  readonly memory = new Memory();
  readonly locomotion = new Locomotion();
  /** 感知快照：每 tick 就地复用，避免零分配 */
  readonly sensors: SensorSnapshot = createSensorSnapshot();
  /** 感知视图：由 AIService 注入（共享邻近实体列表） */
  perception?: Perception;
  enabled = true;

  constructor(entity: EntityLike, tree: BehaviorTree, seed: number) {
    this.entity = entity;
    this.tree = tree;
    this.seed = seed;
  }

  tick(_dt: number, ctx: TickContext): NodeStatus {
    return this.tree.tick(ctx);
  }
}
