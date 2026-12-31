import { AI_DIFFICULTY, AI_PERCEPTION, type Difficulty } from '../core/tuning';
import { mulberry32 } from '../core/types';
import { AIComponent, type EntityLike } from './AIComponent';
import { hashSeed } from './AIContext';
import { BehaviorTree, defaultRegistry, type NodeConfig } from './BehaviorTree';
import { type Goal, scoreGoals, selectGoal } from './goals';
import type { NodeCtor, TickContext } from './Node';
import { Perception, type WorldView } from './Perception';
import { NodeRegistry } from './registry';
import type { SoundCue } from './sensors';

/** AI 服务选项。 */
export interface AIServiceOptions {
  /** 每帧 AI 更新预算（毫秒），超时下帧继续，不阻塞渲染 */
  budgetMs?: number;
  /** 难度档：影响感知半径 / 记忆时长 / 伤害倍率 / 敌对上限 */
  difficulty?: Difficulty;
  /** 邻近实体供给（由 EntityManager 注入），每 refreshTicks 帧拉一次 */
  entityProvider?: () => ReadonlyArray<EntityLike>;
  /** 声源总线：玩家行为产生声源，生物听觉查询 */
  soundBus?: { nearest(pos: { x: number; y: number; z: number }, range: number): SoundCue | null };
  /** 感知刷新间隔（tick） */
  refreshTicks?: number;
}

/** 每帧的全局上下文。 */
export interface AIFrameContext {
  playerPos: { x: number; y: number; z: number };
  daylight: number;
  playerDead: boolean;
}

/**
 * AI 服务：批量更新所有 AIComponent。
 *
 * 相比升级前的四处变化：
 * 1. **随机数持久流**：每实体每 label 一条 mulberry32 流，跨 tick 连续推进
 *    （旧实现每 tick 重建生成器并只取首值 → 每帧拿到同一个随机数）；
 * 2. **优先级调度 + 断点续跑**：敌对生物优先获得帧预算，超预算时记录游标，
 *    下一帧从断点继续（旧实现直接 break，本帧剩余实体完全不 tick）；
 * 3. **感知注入**：邻近实体快照按 refreshTicks 节流刷新并共享给所有实体；
 * 4. **TickContext 按实体缓存复用**（上游 PR #99 的性能优化）：逐帧只更新会变的字段。
 */
export class AIService {
  private readonly trees = new Map<string, BehaviorTree>();
  private readonly components = new Map<EntityLike, AIComponent>();
  private readonly registry = new NodeRegistry(defaultRegistry);
  /** TickContext 按实体缓存复用（见 ctxFor） */
  private readonly ctxCache = new WeakMap<object, TickContext>();
  private enabled = true;
  /** 每帧 AI 更新预算（毫秒），超时下帧继续，不阻塞渲染 */
  private readonly budgetMs: number;
  private readonly refreshTicks: number;
  private difficulty: Difficulty;
  private entityProvider?: () => ReadonlyArray<EntityLike>;
  private soundBus?: AIServiceOptions['soundBus'];
  /** 共享的邻近实体列表：整体替换内容，Perception 持有同一引用 */
  private nearby: EntityLike[] = [];
  private frameCount = 0;
  /** 游戏内累计时间（秒）：供重规划预算等时间相关逻辑使用 */
  private elapsed = 0;
  /** 持久随机流：key = entityId:label */
  private readonly rngStreams = new Map<string, () => number>();
  /** 各实体当前目标：key = entity.id */
  private readonly goals = new Map<number, Goal>();
  /** 分桶：敌对 / 被动 / 环境，各自维护续跑游标 */
  private readonly buckets: EntityLike[][] = [[], [], []];
  /** 每桶的续跑游标：超预算时下一帧从断点继续，避免同桶饿死 */
  private readonly cursors: number[] = [0, 0, 0];

  constructor(
    private readonly world: WorldView,
    private readonly events: { emit(type: string, payload: unknown): void },
    private api: unknown,
    private readonly seed: number,
    options: AIServiceOptions = {},
  ) {
    this.budgetMs = options.budgetMs ?? 2;
    this.refreshTicks = options.refreshTicks ?? AI_PERCEPTION.refreshTicks;
    this.difficulty = options.difficulty ?? 'normal';
    this.entityProvider = options.entityProvider;
    this.soundBus = options.soundBus;
  }

  setApi(api: unknown): void {
    this.api = api;
  }

  /** 设置难度档（设置页改动即时生效）。 */
  setDifficulty(difficulty: Difficulty): void {
    this.difficulty = difficulty;
  }

  /** 当前难度档。 */
  getDifficulty(): Difficulty {
    return this.difficulty;
  }

  /** 注册插件自定义节点类型（唯一注册口仍是 src/ai/registry.ts）。 */
  registerNode(name: string, ctor: NodeCtor): void {
    this.registry.register(name, ctor);
  }

  /** 注册某种生物的行为树 JSON 配置。 */
  registerType(typeId: string, json: { root?: NodeConfig; schemaVersion?: number }): void {
    this.trees.set(typeId, BehaviorTree.fromJSON(json as never, this.registry));
  }

  /** 为已存在的实体挂载 AI（spawn 时调用）。 */
  attach(entity: EntityLike, typeId: string): void {
    const tree = this.trees.get(typeId);
    if (!tree) return;
    const comp = new AIComponent(entity, tree, this.seed);
    comp.perception = new Perception(this.world, this.nearby);
    this.components.set(entity, comp);
    entity.aiComponent = comp;
    this.rebuildBuckets();
  }

  /** 从实体上卸载 AI。 */
  detach(entity: EntityLike): void {
    this.components.delete(entity);
    this.goals.delete(entity.id);
    entity.aiComponent = undefined;
    this.rebuildBuckets();
  }

  /** 当前挂载 AI 的实体数。 */
  get count(): number {
    return this.components.size;
  }

  private frameCtx: AIFrameContext = {
    playerPos: { x: 0, y: 0, z: 0 },
    daylight: 1,
    playerDead: false,
  };

  /** 重建优先级分桶：敌对 → 被动 → 环境。 */
  private rebuildBuckets(): void {
    this.buckets[0].length = 0;
    this.buckets[1].length = 0;
    this.buckets[2].length = 0;
    for (const entity of this.components.keys()) {
      this.buckets[this.bucketOf(entity)].push(entity);
    }
  }

  private bucketOf(entity: EntityLike): number {
    const type = entity.type?.id ?? '';
    if (HOSTILE_TYPES.has(type)) return 0;
    if (AMBIENT_TYPES.has(type)) return 2;
    return 1;
  }

  /** 每帧调用：分帧更新所有启用的 AIComponent。 */
  update(dt: number, frameCtx?: AIFrameContext): void {
    if (frameCtx) this.frameCtx = frameCtx;
    if (!this.enabled) return;
    this.frameCount++;
    this.elapsed += dt;
    // 第 1 帧也要刷新一次：否则开局前 refreshTicks 帧内感知是空的
    if ((this.frameCount - 1) % this.refreshTicks === 0) this.refreshNearby();

    const start = now();
    for (let b = 0; b < this.buckets.length; b++) {
      const list = this.buckets[b];
      if (list.length === 0) continue;
      const cursor = this.cursors[b];
      for (let i = 0; i < list.length; i++) {
        const idx = (cursor + i) % list.length;
        const entity = list[idx];
        const comp = this.components.get(entity);
        if (!comp || !comp.enabled) continue;
        this.tickComponent(comp, dt);
        if (now() - start >= this.budgetMs) {
          // 超预算：本桶下一帧从断点继续，敌对桶永远优先拿到预算
          this.cursors[b] = (idx + 1) % list.length;
          return;
        }
      }
      this.cursors[b] = 0;
    }
  }

  /** 拉取一次邻近实体快照（节流）。 */
  private refreshNearby(): void {
    if (!this.entityProvider) return;
    const source = this.entityProvider();
    this.nearby.length = 0;
    for (const e of source) this.nearby.push(e);
  }

  private tickComponent(comp: AIComponent, dt: number): void {
    const e = comp.entity as unknown as { onGround?: unknown; hp?: unknown; maxHp?: unknown };
    // 值变化才写黑板：避免每帧对同值重复 map.set
    const onGround = e.onGround === true;
    if (comp.blackboard.get<boolean>('onGround') !== onGround) comp.blackboard.set('onGround', onGround);
    if (typeof e.hp === 'number' && comp.blackboard.get<number>('hp') !== e.hp) comp.blackboard.set('hp', e.hp);
    if (typeof e.maxHp === 'number' && comp.blackboard.get<number>('maxHp') !== e.maxHp) {
      comp.blackboard.set('maxHp', e.maxHp);
    }
    comp.memory.tick(dt);

    const ctx = this.ctxFor(comp, dt);
    this.updateGoal(comp, ctx);
    comp.tick(dt, ctx);
  }

  /**
   * 目标层：按效用打分选出当前目标，写入黑板 'goal'。
   *
   * 看得见玩家 → 记一条威胁记忆（位置 + TTL）；看不见时记忆自然衰减，
   * 目标从「战斗」切到「搜索」，最后回到「游荡」。
   */
  private updateGoal(comp: AIComponent, ctx: TickContext): void {
    const diff = AI_DIFFICULTY[this.difficulty];
    comp.blackboard.set('attackDamageScale', diff.damage);
    comp.blackboard.set('attackCooldownScale', diff.attackCooldown);
    const sensors = comp.sensors;
    if (sensors.vision.visible && diff.memoryTtl > 0) {
      comp.memory.remember('threat', 'player', ctx.playerPos, diff.memoryTtl, ctx.time ?? 0);
    }
    const threat = comp.memory.recall('threat', 'player');
    const scored = scoreGoals({
      mobType: comp.entity.type?.id ?? '',
      difficulty: this.difficulty,
      hp: comp.entity.hp ?? 0,
      maxHp: comp.entity.maxHp ?? 1,
      playerDistance: sensors.vision.distance,
      playerVisible: sensors.vision.visible,
      playerDead: this.frameCtx.playerDead,
      heardPlayer: sensors.hearing.heard,
      threatConfidence: threat?.confidence ?? 0,
      lastKnownPos: threat?.pos,
      hazard: sensors.hazard,
      daylight: this.frameCtx.daylight,
      nearbyCount: sensors.nearby.length,
      baby: comp.entity.baby === true,
    });
    const current = this.goals.get(comp.entity.id) ?? null;
    const goal = selectGoal(scored, current);
    this.goals.set(comp.entity.id, goal ?? { kind: 'wander', score: 0, ttl: 1 });
    comp.blackboard.set('goal', goal?.kind ?? 'wander');
  }

  /**
   * TickContext 按实体缓存复用（上游 PR #99）：行为树节点都在 tick 内即时读取 ctx，
   * 无跨帧持有，因此逐帧只更新会变化的字段即可。
   * 行星世界的最短环绕位移通过 deltaXZ 注入。
   */
  private ctxFor(comp: AIComponent, dt: number): TickContext {
    const entity = comp.entity;
    let ctx = this.ctxCache.get(entity);
    if (!ctx) {
      const perception = comp.perception ?? new Perception(this.world, this.nearby);
      comp.perception = perception;
      ctx = {
        entity,
        world: this.world,
        playerPos: this.frameCtx.playerPos,
        daylight: this.frameCtx.daylight,
        playerDead: this.frameCtx.playerDead,
        rng: (label = 'default') => this.rngFor(entity.id, label)(),
        events: this.events,
        api: this.api,
        blackboard: comp.blackboard,
        dt,
        deltaXZ: (fromX: number, fromZ: number, toX: number, toZ: number) => ({
          dx: this.world.planet?.blockDelta(fromX, toX) ?? toX - fromX,
          dz: this.world.planet?.blockDelta(fromZ, toZ) ?? toZ - fromZ,
        }),
        sensors: comp.sensors,
        memory: comp.memory,
        perception,
        locomotion: comp.locomotion,
        time: this.elapsed,
      } as TickContext;
      this.ctxCache.set(entity, ctx);
    } else {
      ctx.playerPos = this.frameCtx.playerPos;
      ctx.daylight = this.frameCtx.daylight;
      ctx.playerDead = this.frameCtx.playerDead;
      ctx.api = this.api;
      ctx.dt = dt;
      ctx.time = this.elapsed;
    }
    // 感知：视觉 / 听觉半径按难度档收放；危险评估按节流频率刷新
    const diff = AI_DIFFICULTY[this.difficulty];
    const perception = ctx.perception;
    if (perception) {
      perception.sense(entity, {
        playerPos: this.frameCtx.playerPos,
        daylight: this.frameCtx.daylight,
        visionRange: diff.vision,
        hearingRange: diff.hearing,
        soundBus: this.soundBus,
        snapshot: comp.sensors,
        withHazard: this.frameCount % this.refreshTicks === 0,
      });
      comp.blackboard.set('sensors', comp.sensors);
      comp.blackboard.set('memory', comp.memory);
      comp.blackboard.set('difficulty', this.difficulty);
    }
    return ctx;
  }

  /**
   * 取得（并缓存）某实体某 label 的随机流。
   *
   * 持久流是本次升级修掉的缺陷之一：旧实现每 tick 重建生成器并只取首值，
   * 导致同一实体每帧拿到同一个随机数（Wander 的方向因此固化）。
   */
  private rngFor(entityId: number, label: string): () => number {
    const key = `${entityId}:${label}`;
    let stream = this.rngStreams.get(key);
    if (!stream) {
      stream = mulberry32(hashSeed(this.seed, entityId, label));
      this.rngStreams.set(key, stream);
    }
    return stream;
  }

  enable(): void {
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
  }

  /** 热重载某种生物的行为树 JSON（不影响运行中实例的运行时状态，新 tick 应用新配置）。 */
  reloadConfig(typeId: string, json: { root?: NodeConfig; schemaVersion?: number }): void {
    this.trees.set(typeId, BehaviorTree.fromJSON(json as never, this.registry));
  }

  dispose(): void {
    this.components.clear();
    this.trees.clear();
    this.rngStreams.clear();
    this.goals.clear();
    this.buckets[0].length = 0;
    this.buckets[1].length = 0;
    this.buckets[2].length = 0;
  }
}

/** 敌对生物类型：优先级最高。 */
const HOSTILE_TYPES = new Set(['zombie', 'skeleton', 'creeper', 'spider', 'scorpion', 'snow_leopard']);
/** 环境生物：优先级最低（鱼 / 蜜蜂 / 蟹等）。 */
const AMBIENT_TYPES = new Set([
  'cod',
  'salmon',
  'tropical_fish',
  'pufferfish',
  'squid',
  'bee',
  'crab',
  'parrot',
  'vulture',
  'golden_eagle',
]);

/** 毫秒时钟（Node 侧可用 performance.now，浏览器同样可用）。 */
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
