import type { Node, NodeCtor } from './Node';

/**
 * 节点工厂注册表：name → 构造函数。第三方插件可注册自定义节点类型。
 *
 * fallback 允许「插件注册表」与「内置注册表」串联：
 * 插件只注册自己关心的节点，未注册的名称回退到内置表查找。
 */
export class NodeRegistry {
  private readonly nodes = new Map<string, NodeCtor>();

  constructor(private readonly fallback?: NodeRegistry) {}

  register(name: string, ctor: NodeCtor): void {
    this.nodes.set(name, ctor);
  }

  create(name: string, config: Record<string, unknown>): Node {
    const ctor = this.nodes.get(name) ?? this.fallback?.create0(name);
    if (!ctor) throw new Error(`Unknown node type: ${name}`);
    return new ctor(config);
  }

  /** 只查内置表（不触发 fallback 递归），供 fallback 链末端使用。 */
  private create0(name: string): NodeCtor | undefined {
    return this.nodes.get(name);
  }
}
