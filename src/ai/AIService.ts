import { mulberry32 } from '../core/types';
import { AIComponent, type EntityLike } from './AIComponent';
import { hashSeed } from './AIContext';
import { BehaviorTree, type NodeConfig } from './BehaviorTree';
import type { TickContext } from './Node';

/** AI 服务：批量更新所有 AIComponent，支持分帧预算、启停与热重载。 */
export class AIService {
  private readonly trees = new Map<string, BehaviorTree>();
  private readonly components = new Map<EntityLike, AIComponent>();
  private enabled = true;
  /** 每帧 AI 更新预算（毫秒），超时下帧继续，不阻塞渲染。 */
  private readonly budgetMs = 2;
  /** TickContext 按实体缓存复用（见 ctxFor） */
  private readonly ctxCache = new WeakMap<object, TickContext>();

  constructor(
    private readonly world: {
      getBlock(x: number, y: number, z: number): number;
      isSolidAt(x: number, y: number, z: number): boolean;
      surfaceHeight(x: number, z: number): number;
      planet?: {
        blockDelta(from: number, to: number): number;
      };
    },
    private readonly events: { emit(type: string, payload: unknown): void },
    private api: unknown,
    private readonly seed: number,
  ) {}

  setApi(api: unknown): void {
    this.api = api;
  }

  /** 注册某种生物的行为树 JSON 配置。 */
  registerType(typeId: string, json: { root?: NodeConfig }): void {
    this.trees.set(typeId, BehaviorTree.fromJSON(json));
  }

  /** 为已存在的实体挂载 AI（spawn 时调用）。 */
  attach(entity: EntityLike, typeId: string): void {
    const tree = this.trees.get(typeId);
    if (!tree) return;
    const comp = new AIComponent(entity, tree, this.seed);
    this.components.set(entity, comp);
    entity.aiComponent = comp;
  }

  /** 从实体上卸载 AI。 */
  detach(entity: EntityLike): void {
    this.components.delete(entity);
    entity.aiComponent = undefined;
  }

  private frameCtx: { playerPos: { x: number; y: number; z: number }; daylight: number; playerDead: boolean } = {
    playerPos: { x: 0, y: 0, z: 0 },
    daylight: 1,
    playerDead: false,
  };

  /** 每帧调用：分帧更新所有启用的 AIComponent。 */
  update(
    dt: number,
    frameCtx?: { playerPos: { x: number; y: number; z: number }; daylight: number; playerDead: boolean },
  ): void {
    if (frameCtx) this.frameCtx = frameCtx;
    if (!this.enabled) return;
    const start = Date.now();
    for (const comp of this.components.values()) {
      if (!comp.enabled) continue;
      const e = comp.entity as unknown as { onGround?: unknown; hp?: unknown; maxHp?: unknown };
      // 值变化才写黑板：原实现每帧对同值重复 map.set
      const onGround = e.onGround === true;
      if (comp.blackboard.get<boolean>('onGround') !== onGround) comp.blackboard.set('onGround', onGround);
      if (typeof e.hp === 'number' && comp.blackboard.get<number>('hp') !== e.hp) comp.blackboard.set('hp', e.hp);
      if (typeof e.maxHp === 'number' && comp.blackboard.get<number>('maxHp') !== e.maxHp) {
        comp.blackboard.set('maxHp', e.maxHp);
      }
      comp.tick(dt, this.ctxFor(comp, dt));
      if (Date.now() - start >= this.budgetMs) break;
    }
  }

  /**
   * TickContext 按实体缓存复用（原实现每组件每帧新建对象 + rng 闭包）。
   * 行为树节点都在 tick 内即时读取 ctx，无跨帧持有（已核对 actions / conditions /
   * decorators / composites / Perception），因此逐帧只更新会变化的字段即可。
   * 行星世界的最短环绕位移通过 deltaXZ 注入；闭包首帧创建后同样逐帧复用。
   */
  private ctxFor(comp: AIComponent, dt: number): TickContext {
    const entity = comp.entity;
    let ctx = this.ctxCache.get(entity);
    if (!ctx) {
      const rng = (label = 'default'): number => mulberry32(hashSeed(this.seed, entity.id, label))();
      ctx = {
        entity,
        world: this.world,
        playerPos: this.frameCtx.playerPos,
        deltaXZ: (fromX: number, fromZ: number, toX: number, toZ: number) => ({
          dx: this.world.planet?.blockDelta(fromX, toX) ?? toX - fromX,
          dz: this.world.planet?.blockDelta(fromZ, toZ) ?? toZ - fromZ,
        }),
        daylight: this.frameCtx.daylight,
        playerDead: this.frameCtx.playerDead,
        rng,
        events: this.events,
        api: this.api,
        blackboard: comp.blackboard,
        dt,
      } as TickContext;
      this.ctxCache.set(entity, ctx);
    } else {
      ctx.playerPos = this.frameCtx.playerPos;
      ctx.daylight = this.frameCtx.daylight;
      ctx.playerDead = this.frameCtx.playerDead;
      ctx.api = this.api;
      ctx.dt = dt;
    }
    return ctx;
  }

  enable(): void {
    this.enabled = true;
  }
  disable(): void {
    this.enabled = false;
  }

  /** 热重载某种生物的行为树 JSON（不影响运行中实例的运行时状态，新 tick 应用新配置）。 */
  reloadConfig(typeId: string, json: { root?: NodeConfig }): void {
    this.trees.set(typeId, BehaviorTree.fromJSON(json));
  }

  dispose(): void {
    this.components.clear();
    this.trees.clear();
  }
}
