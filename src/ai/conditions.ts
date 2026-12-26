import type { NodeConfig } from './BehaviorTree';
import type { Memory } from './memory';
import type { TickContext } from './Node';
import { cfg, Node, NodeStatus } from './Node';
import { Perception } from './Perception';

/** 玩家在距离内且无固体遮挡 → Success。 */
export class CanSeePlayer extends Node {
  readonly maxDist: number;
  constructor(config: NodeConfig | number = 16) {
    super();
    this.maxDist = typeof config === 'object' && config !== null ? cfg(config, 'maxDist', 16) : config;
  }
  tick(ctx: TickContext): NodeStatus {
    return new Perception(ctx.world).canSee(ctx.entity, { pos: ctx.playerPos }, this.maxDist)
      ? NodeStatus.Success
      : NodeStatus.Failure;
  }
}

/** 到指定目标（player / 黑板位置）距离 < dist → Success。 */
export class DistanceLt extends Node {
  readonly target: string;
  readonly dist: number;
  readonly blackboardKey: string;
  readonly horizontal: boolean;
  constructor(config: NodeConfig | string = 'player', dist?: number, blackboardKey?: string) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.target = cfg(config, 'target', 'player');
      this.dist = cfg(config, 'dist', 16);
      this.blackboardKey = cfg(config, 'blackboardKey', 'target');
      this.horizontal = cfg(config, 'horizontal', false);
    } else {
      this.target = config;
      this.dist = dist ?? 16;
      this.blackboardKey = blackboardKey ?? 'target';
      this.horizontal = false;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    let tx = ctx.playerPos.x,
      ty = ctx.playerPos.y,
      tz = ctx.playerPos.z;
    if (this.target === 'blackboard') {
      const t = ctx.blackboard.get<{ x: number; y: number; z: number }>(this.blackboardKey);
      if (!t) return NodeStatus.Failure;
      tx = t.x;
      ty = t.y;
      tz = t.z;
    }
    const dx = ctx.entity.pos.x - tx;
    const dy = ctx.entity.pos.y - ty;
    const dz = ctx.entity.pos.z - tz;
    const d = this.horizontal ? Math.hypot(dx, dz) : Math.hypot(dx, dy, dz);
    return d < this.dist ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 血量百分比 < pct → Success（血量从黑板 hp/maxHp 读取）。 */
export class HealthPctLt extends Node {
  readonly pct: number;
  constructor(config: NodeConfig | number = 0.5) {
    super();
    this.pct = typeof config === 'object' && config !== null ? cfg(config, 'pct', 0.5) : config;
  }
  tick(ctx: TickContext): NodeStatus {
    const hp = ctx.blackboard.get<number>('hp');
    const maxHp = ctx.blackboard.get<number>('maxHp');
    if (hp === undefined || maxHp === undefined || maxHp <= 0) return NodeStatus.Failure;
    return hp / maxHp < this.pct ? NodeStatus.Success : NodeStatus.Failure;
  }
}

export class IsDay extends Node {
  tick(ctx: TickContext): NodeStatus {
    return ctx.daylight > 0.55 ? NodeStatus.Success : NodeStatus.Failure;
  }
}
export class IsNight extends Node {
  tick(ctx: TickContext): NodeStatus {
    return ctx.daylight < 0.35 ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 脚底方块在液体 id 列表中 → Success。 */
export class IsInWater extends Node {
  readonly liquidBlockIds: number[];
  constructor(config: NodeConfig | number[] = []) {
    super();
    if (Array.isArray(config)) this.liquidBlockIds = config;
    else if (typeof config === 'object' && config !== null) this.liquidBlockIds = cfg(config, 'liquidBlockIds', []);
    else this.liquidBlockIds = [];
  }
  tick(ctx: TickContext): NodeStatus {
    return new Perception(ctx.world).isInWater(ctx.entity, this.liquidBlockIds)
      ? NodeStatus.Success
      : NodeStatus.Failure;
  }
}

export class IsOnGround extends Node {
  tick(ctx: TickContext): NodeStatus {
    return ctx.blackboard.get<boolean>('onGround') === true ? NodeStatus.Success : NodeStatus.Failure;
  }
}
export class HasTarget extends Node {
  tick(ctx: TickContext): NodeStatus {
    return ctx.blackboard.has('target') ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 黑板目标到实体距离 ≤ range → Success。 */
export class TargetInRange extends Node {
  readonly range: number;
  constructor(config: NodeConfig | number = 1) {
    super();
    this.range = typeof config === 'object' && config !== null ? cfg(config, 'range', 1) : config;
  }
  tick(ctx: TickContext): NodeStatus {
    const t = ctx.blackboard.get<{ x: number; y: number; z: number }>('target');
    if (!t) return NodeStatus.Failure;
    return Math.hypot(ctx.entity.pos.x - t.x, ctx.entity.pos.y - t.y, ctx.entity.pos.z - t.z) <= this.range
      ? NodeStatus.Success
      : NodeStatus.Failure;
  }
}

/** 黑板键值严格相等 → Success。 */
export class BlackboardEq extends Node {
  readonly key: string;
  readonly value: unknown;
  constructor(config: NodeConfig | string = '', value?: unknown) {
    super();
    if (typeof config === 'string') {
      this.key = config;
      this.value = value;
    } else {
      this.key = cfg(config, 'key', '');
      this.value = cfg(config, 'value', undefined);
    }
  }
  tick(ctx: TickContext): NodeStatus {
    return ctx.blackboard.get(this.key) === this.value ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 贪婪扩展能到达目标格 → Success。 */
export class CanReach extends Node {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  constructor(config: NodeConfig | number = 0, y?: number, z?: number) {
    super();
    if (typeof config === 'number') {
      this.x = config;
      this.y = y ?? 0;
      this.z = z ?? 0;
    } else {
      this.x = cfg(config, 'x', 0);
      this.y = cfg(config, 'y', 0);
      this.z = cfg(config, 'z', 0);
    }
  }
  tick(ctx: TickContext): NodeStatus {
    return new Perception(ctx.world).canReach(ctx.entity, this.x, this.y, this.z)
      ? NodeStatus.Success
      : NodeStatus.Failure;
  }
}

/** 目标在视野内且无遮挡（目标 = player 或黑板键）→ Success。 */
export class CanSeeTarget extends Node {
  readonly target: string;
  readonly blackboardKey: string;
  readonly maxDist: number;
  constructor(config: NodeConfig | string = 'player', maxDist?: number) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.target = cfg(config, 'target', 'player');
      this.blackboardKey = cfg(config, 'blackboardKey', 'target');
      this.maxDist = cfg(config, 'maxDist', 24);
    } else {
      this.target = config;
      this.blackboardKey = 'target';
      this.maxDist = maxDist ?? 24;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    const pos =
      this.target === 'player'
        ? ctx.playerPos
        : ctx.blackboard.get<{ x: number; y: number; z: number }>(this.blackboardKey);
    if (!pos) return NodeStatus.Failure;
    const perception = ctx.perception ?? new Perception(ctx.world);
    return perception.canSee(ctx.entity, { pos }, this.maxDist) ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 记忆中存在指定条目 → Success。 */
export class HasMemory extends Node {
  readonly kind: 'threat' | 'interest' | 'damage';
  readonly key: string;
  constructor(config: NodeConfig | string = 'threat', key?: string) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.kind = cfg(config, 'kind', 'threat');
      this.key = cfg(config, 'key', 'player');
    } else {
      this.kind = config as 'threat' | 'interest' | 'damage';
      this.key = key ?? 'player';
    }
  }
  tick(ctx: TickContext): NodeStatus {
    const memory = ctx.memory ?? ctx.blackboard.get<Memory>('memory');
    if (!memory) return NodeStatus.Failure;
    return memory.recall(this.kind, this.key) ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 记忆置信度高于阈值 → Success。 */
export class MemoryFresh extends Node {
  readonly kind: 'threat' | 'interest' | 'damage';
  readonly key: string;
  readonly minConfidence: number;
  constructor(config: NodeConfig | number = 0.2) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.kind = cfg(config, 'kind', 'threat');
      this.key = cfg(config, 'key', 'player');
      this.minConfidence = cfg(config, 'minConfidence', 0.2);
    } else {
      this.kind = 'threat';
      this.key = 'player';
      this.minConfidence = config;
    }
  }
  tick(ctx: TickContext): NodeStatus {
    const memory = ctx.memory ?? ctx.blackboard.get<Memory>('memory');
    if (!memory) return NodeStatus.Failure;
    const entry = memory.recall(this.kind, this.key);
    if (!entry) return NodeStatus.Failure;
    return entry.confidence >= this.minConfidence ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 当前目标与给定目标一致 → Success。 */
export class GoalIs extends Node {
  readonly goal: string;
  constructor(config: NodeConfig | string = 'wander') {
    super();
    this.goal = typeof config === 'object' && config !== null ? cfg(config, 'goal', 'wander') : config;
  }
  tick(ctx: TickContext): NodeStatus {
    return ctx.blackboard.get<string>('goal') === this.goal ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 玩家在视野扇形内 → Success。 */
export class InFov extends Node {
  tick(ctx: TickContext): NodeStatus {
    const perception = ctx.perception ?? new Perception(ctx.world);
    return perception.inFov(ctx.entity, { pos: ctx.playerPos }) ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 半径内同类数量 ≥ count → Success。 */
export class NearbyCount extends Node {
  readonly count: number;
  readonly typeId: string;
  constructor(config: NodeConfig | number = 1) {
    super();
    if (typeof config === 'object' && config !== null) {
      this.count = cfg(config, 'count', 1);
      this.typeId = cfg(config, 'typeId', '');
    } else {
      this.count = config;
      this.typeId = '';
    }
  }
  tick(ctx: TickContext): NodeStatus {
    const nearby = ctx.sensors?.nearby ?? [];
    let n = 0;
    for (const e of nearby) if (!this.typeId || e.typeId === this.typeId) n++;
    return n >= this.count ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 附近有危险方块（岩浆 / 火）→ Success。 */
export class HazardNearby extends Node {
  tick(ctx: TickContext): NodeStatus {
    return ctx.sensors?.hazard.hazardNear === true ? NodeStatus.Success : NodeStatus.Failure;
  }
}

/** 头顶有遮蔽（阴凉处）→ Success。 */
export class IsShaded extends Node {
  tick(ctx: TickContext): NodeStatus {
    const { x, y, z } = ctx.entity.pos;
    return ctx.world.isSolidAt(Math.floor(x), Math.floor(y) + 2, Math.floor(z))
      ? NodeStatus.Success
      : NodeStatus.Failure;
  }
}
