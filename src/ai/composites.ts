import { Node, NodeStatus, type TickContext } from './Node';

/** 遇到第一个成功的子节点即返回 Success；全部失败返回 Failure。 */
export class Selector extends Node {
  private readonly recheck: boolean;
  constructor(
    public readonly children: Node[],
    recheck = false,
  ) {
    super();
    // recheck=true 供需要每帧重新评估高优先级条件的追击树使用；
    // 默认保持旧行为，避免改变既有生物的状态记忆。
    this.recheck = recheck;
  }
  private runningIndex = 0;
  tick(ctx: TickContext): NodeStatus {
    const start = this.recheck ? 0 : this.runningIndex;
    for (let i = start; i < this.children.length; i++) {
      const s = this.children[i].tick(ctx);
      if (s === NodeStatus.Success) {
        this.runningIndex = 0;
        return NodeStatus.Success;
      }
      if (s === NodeStatus.Running) {
        this.runningIndex = i;
        return NodeStatus.Running;
      }
    }
    this.runningIndex = 0;
    return NodeStatus.Failure;
  }
  reset(): void {
    this.runningIndex = 0;
    for (const c of this.children) c.reset();
  }
}

/** 所有子节点成功才返回 Success；任一失败即 Failure。 */
export class Sequence extends Node {
  constructor(public readonly children: Node[]) {
    super();
  }
  private runningIndex = 0;
  tick(ctx: TickContext): NodeStatus {
    for (let i = this.runningIndex; i < this.children.length; i++) {
      const s = this.children[i].tick(ctx);
      if (s === NodeStatus.Failure) {
        this.runningIndex = 0;
        return NodeStatus.Failure;
      }
      if (s === NodeStatus.Running) {
        this.runningIndex = i;
        return NodeStatus.Running;
      }
    }
    this.runningIndex = 0;
    return NodeStatus.Success;
  }
  reset(): void {
    this.runningIndex = 0;
    for (const c of this.children) c.reset();
  }
}

/** 并发 tick 全部子节点：成功数 ≥ successCount → Success；失败数 ≥ failureCount → Failure；否则 Running。 */
export class Parallel extends Node {
  constructor(
    public readonly children: Node[],
    public readonly successCount?: number,
    public readonly failureCount?: number,
  ) {
    super();
  }
  tick(ctx: TickContext): NodeStatus {
    let success = 0;
    let failure = 0;
    for (const c of this.children) {
      const s = c.tick(ctx);
      if (s === NodeStatus.Success) success++;
      else if (s === NodeStatus.Failure) failure++;
    }
    if (success >= (this.successCount ?? this.children.length)) return NodeStatus.Success;
    if (failure >= (this.failureCount ?? 1)) return NodeStatus.Failure;
    return NodeStatus.Running;
  }
  reset(): void {
    for (const c of this.children) c.reset();
  }
}

/** 按 rng 随机打乱子节点顺序后按 Selector 逻辑执行。 */
export class RandomSelector extends Node {
  constructor(public readonly children: Node[]) {
    super();
  }
  private order: number[] = [];
  tick(ctx: TickContext): NodeStatus {
    // 重新随机排序（首版每帧重排，简单且可测；Running 子节点会在下帧重新参与排序）
    this.order = this.children.map((_, i) => i);
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(ctx.rng('randomSelector') * (i + 1));
      [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
    }
    for (const idx of this.order) {
      const s = this.children[idx].tick(ctx);
      if (s === NodeStatus.Success) return NodeStatus.Success;
      if (s === NodeStatus.Running) return NodeStatus.Running;
    }
    return NodeStatus.Failure;
  }
  reset(): void {
    this.order = [];
    for (const c of this.children) c.reset();
  }
}

/**
 * 目标选择器（v2）：按目标层写入黑板的 'goal' 选择对应子树。
 *
 * 没有匹配分支时走 fallback；都没有则 Failure。
 * 子树各自维护运行时状态，切换目标时不会丢失正在执行的子节点状态。
 */
export class GoalSelector extends Node {
  constructor(
    private readonly branches: Record<string, Node>,
    private readonly fallback?: Node,
  ) {
    super();
  }
  tick(ctx: TickContext): NodeStatus {
    const goal = ctx.blackboard.get<string>('goal');
    const node = (goal ? this.branches[goal] : undefined) ?? this.fallback;
    if (!node) return NodeStatus.Failure;
    return node.tick(ctx);
  }
  reset(): void {
    for (const node of Object.values(this.branches)) node.reset();
    this.fallback?.reset();
  }
}
