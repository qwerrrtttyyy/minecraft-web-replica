import {
  AttackPlayer,
  BeeForage,
  BreakBlock,
  ChasePlayer,
  EatGrass,
  EmitEvent,
  FleeFrom,
  FollowKin,
  GoHome,
  Graze,
  Idle,
  KeepDistance,
  LookAt,
  MoveTo,
  PlaceBlock,
  PlaySound,
  SearchLastKnown,
  SeekShade,
  SetBlackboard,
  ShootArrow,
  SpawnEntity,
  TrackPlayer,
  VillageWander,
  Wait,
  Wander,
} from './actions';
import { GoalSelector, Parallel, RandomSelector, Selector, Sequence } from './composites';
import {
  BlackboardEq,
  CanReach,
  CanSeePlayer,
  CanSeeTarget,
  DistanceLt,
  GoalIs,
  HasMemory,
  HasTarget,
  HazardNearby,
  HealthPctLt,
  InFov,
  IsDay,
  IsInWater,
  IsNight,
  IsOnGround,
  IsShaded,
  MemoryFresh,
  NearbyCount,
  TargetInRange,
} from './conditions';
import { Inverter, Repeater, UntilFail, UntilSuccess } from './decorators';
import type { Node, NodeCtor, NodeStatus, TickContext } from './Node';
import { NodeRegistry } from './registry';

/**
 * JSON 行为树配置里的节点描述。
 *
 * v1：组合节点带 children / child，叶子节点带 nodeType + 参数字段。
 * v2（schemaVersion: 2）：根节点可用 type: 'goalSelector'，
 * 用 goals 字段按「目标」分组声明子树，由目标层选中的 goal 决定执行哪一棵。
 */
export interface NodeConfig {
  type?: string;
  name?: string;
  nodeType?: string;
  children?: readonly NodeConfig[];
  child?: NodeConfig;
  /** v2：按目标分组的子树 */
  goals?: Record<string, NodeConfig>;
  /** v2：没有匹配目标时的兜底子树 */
  fallback?: NodeConfig;
  [key: string]: unknown;
}

/** 内置节点工厂：condition:/action: 前缀区分条件与动作同名类型。 */
export const defaultRegistry = new NodeRegistry();
for (const [name, ctor] of [
  ['CanSeePlayer', CanSeePlayer],
  ['DistanceLt', DistanceLt],
  ['HealthPctLt', HealthPctLt],
  ['IsDay', IsDay],
  ['IsNight', IsNight],
  ['IsInWater', IsInWater],
  ['IsOnGround', IsOnGround],
  ['HasTarget', HasTarget],
  ['TargetInRange', TargetInRange],
  ['BlackboardEq', BlackboardEq],
  ['CanReach', CanReach],
  ['CanSeeTarget', CanSeeTarget],
  ['HasMemory', HasMemory],
  ['MemoryFresh', MemoryFresh],
  ['GoalIs', GoalIs],
  ['InFov', InFov],
  ['NearbyCount', NearbyCount],
  ['HazardNearby', HazardNearby],
  ['IsShaded', IsShaded],
] as [string, NodeCtor][]) {
  defaultRegistry.register(`condition:${name}`, ctor);
}
for (const [name, ctor] of [
  ['ChasePlayer', ChasePlayer],
  ['TrackPlayer', TrackPlayer],
  ['ShootArrow', ShootArrow],
  ['FleeFrom', FleeFrom],
  ['FollowKin', FollowKin],
  ['AttackPlayer', AttackPlayer],
  ['Wander', Wander],
  ['VillageWander', VillageWander],
  ['GoHome', GoHome],
  ['BeeForage', BeeForage],
  ['LookAt', LookAt],
  ['Wait', Wait],
  ['EmitEvent', EmitEvent],
  ['SetBlackboard', SetBlackboard],
  ['SpawnEntity', SpawnEntity],
  ['BreakBlock', BreakBlock],
  ['PlaceBlock', PlaceBlock],
  ['PlaySound', PlaySound],
  ['MoveTo', MoveTo],
  ['SearchLastKnown', SearchLastKnown],
  ['SeekShade', SeekShade],
  ['ShootArrow', ShootArrow],
  ['Graze', Graze],
  ['KeepDistance', KeepDistance],
  ['EatGrass', EatGrass],
  ['Idle', Idle],
] as [string, NodeCtor][]) {
  defaultRegistry.register(`action:${name}`, ctor);
}

function build(config: NodeConfig | undefined, registry: NodeRegistry): Node {
  const type = config?.type;
  if (!type || typeof type !== 'string') throw new Error('Node config missing type');
  const children = (config.children ?? []) as NodeConfig[];
  switch (type) {
    case 'selector':
      return new Selector(
        children.map((c) => build(c, registry)),
        config.recheck === true,
      );
    case 'sequence':
      return new Sequence(children.map((c) => build(c, registry)));
    case 'parallel':
      return new Parallel(
        children.map((c) => build(c, registry)),
        typeof config.successCount === 'number' ? config.successCount : undefined,
        typeof config.failureCount === 'number' ? config.failureCount : undefined,
      );
    case 'randomSelector':
      return new RandomSelector(children.map((c) => build(c, registry)));
    case 'inverter':
      return new Inverter(build(config.child, registry));
    case 'repeater':
      return new Repeater(build(config.child, registry));
    case 'until_fail':
      return new UntilFail(build(config.child, registry));
    case 'until_success':
      return new UntilSuccess(build(config.child, registry));
    case 'goalSelector': {
      const branches: Record<string, Node> = {};
      for (const [goal, sub] of Object.entries(config.goals ?? {})) {
        branches[goal] = build(sub, registry);
      }
      const fallback = config.fallback ? build(config.fallback, registry) : undefined;
      return new GoalSelector(branches, fallback);
    }
    case 'condition': {
      if (!config.nodeType) throw new Error('Condition node missing nodeType');
      return registry.create(`condition:${config.nodeType}`, config);
    }
    case 'action': {
      if (!config.nodeType) throw new Error('Action node missing nodeType');
      return registry.create(`action:${config.nodeType}`, config);
    }
    default:
      throw new Error(`Unknown node type: ${type}`);
  }
}

/**
 * 行为树：从 JSON 配置编译，tick 委托根节点，reset 清空运行时状态。
 *
 * v1 / v2 双 schema：未声明 schemaVersion 的 JSON 按 v1 编译（向后兼容，
 * 既有行为配置与潜在 mod 行为树不破）；schemaVersion: 2 额外支持
 * type: 'goalSelector' 的目标分组。
 */
export class BehaviorTree {
  private root: Node;
  constructor(root: Node) {
    this.root = root;
  }

  /**
   * 从 JSON 配置编译行为树。非法 JSON（缺 root / 缺 type / 未知 nodeType）抛错。
   *
   * v2 的 `goals` 分组（与 root 平级）会被编译成 goalSelector：目标层写黑板 'goal'
   * 选分支；黑板没有目标时走 fallback —— fallback 恒为 root（v1 树），
   * 因此未接目标层的调用方（模组、旧测试）仍得到与 v1 完全一致的行为。
   */
  static fromJSON(
    json: { root?: NodeConfig; schemaVersion?: number; goals?: Record<string, NodeConfig> },
    registry?: NodeRegistry,
  ): BehaviorTree {
    if (!json || typeof json !== 'object' || !json.root || typeof json.root !== 'object') {
      throw new Error('BehaviorTree JSON missing root');
    }
    const reg = registry ?? defaultRegistry;
    const root = build(json.root, reg);
    const goals = json.goals;
    if (!goals || typeof goals !== 'object' || Object.keys(goals).length === 0) {
      return new BehaviorTree(root);
    }
    const branches: Record<string, Node> = {};
    for (const [goal, sub] of Object.entries(goals)) {
      branches[goal] = build(sub, reg);
    }
    return new BehaviorTree(new GoalSelector(branches, root));
  }

  tick(ctx: TickContext): NodeStatus {
    return this.root.tick(ctx);
  }

  reset(): void {
    this.root.reset();
  }
}
