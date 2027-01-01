import { type BlockId, CHUNK_SIZE, WORLD_HEIGHT } from '../core/types';
import { type BlockDefinition, type BlockRegistry, FLOW_MAX_LEVEL, FLOW_WATER_BASE_ID, flowWaterId } from './blocks';
import { absorbWaterAround } from './sponge';

/**
 * 生存模式更新（v1.6.14）：确定性有界水流体系与铁桶取水/倒水纯逻辑。
 *
 * 模型（「拉式」目标态 + 邻域唤醒）：
 * - 每个水格自身是稳定的（水源永不自行干涸）；其余格只根据「上方是否有液体 + 下方是否悬空 +
 *   水平四邻的有效供水强度」计算自己的目标方块，由系统把结果写回本格；
 * - 任意一格变化时唤醒「自身 + 6 邻格」重新求值。任何把等级往低改（变湿）的写入都要求存在一个
 *   当前等级严格更小的邻居，因果关系沿非负整数等级严格下降（DAG），因此异步松弛必然在有限步内收敛，
 *   不依赖随机数与执行时序，队列清空即达到唯一不动点；
 * - 水平扩散等级严格递增（1..7，7 级以外不再扩散），竖直向下重置为 1 级；
 * - 未加载区块保护：未加载格既不写入，也不参与供水判断；水平邻区未全部加载时不干涸流动水。
 */

/** 水流模拟节拍（秒）：5 Hz，逐格层级扩散与原版水流推进节奏同级 */
export const FLUID_TICK_SECONDS = 0.2;
/** 单拍最多评估的格子数（写入数 ≤ 评估数） */
export const FLUID_MAX_CELLS_PER_TICK = 160;
/** 待处理队列容量上限（Map 去重后的最大键数） */
export const FLUID_MAX_QUEUE = 16384;
/** 单次 update 最多补跑的节拍数，防异常大 dt 单帧爆发 */
export const FLUID_MAX_TICKS_PER_UPDATE = 4;
/** 单拍轮询扫描的已加载区块数：恢复读档 / 地形生成的水体流动 */
export const FLUID_SEED_CHUNKS_PER_TICK = 6;
/** 流水对玩家的最大水平漂流速度（格/秒），静水源四邻等高时推力为 0 */
export const FLUID_CURRENT_MAX_DRIFT = 1.9;
/**
 * 生物被水流推动的速度增量上限（m/s）：AI 目标速度上叠加顺流漂移。
 * 静水源满度差为 0、实心墙方向不计推力，因此静水与墙角自然不推；飞行生物不参与。
 */
export const FLUID_ENTITY_DRIFT_MAX = 1.2;
/**
 * 掉落物在水中顺流漂移的目标速度上限（m/s）：水平速度向 sampleWaterCurrent 方向 × 该上限收敛。
 * 与水中阻尼配合得到平滑有界的下游漂移；静水满度差为 0 自然停在原地。
 */
export const DROP_DRIFT_TARGET = 0.9;
/** 掉落物顺流目标速度的收敛速率（1/s）：与水中阻尼共同决定漂移建立时间 */
export const DROP_DRIFT_RATE = 12;

/**
 * 实体（生物 / 掉落物）所在格的顺流漂移向量：取 sampleWaterCurrent 方向乘各自上限。
 * 供 Mob.update 与 DropManager 共用同一口径，保证玩家、生物、掉落物看到同一条「水流」。
 */
export function sampleEntityDrift(
  registry: BlockRegistry,
  getBlock: (x: number, y: number, z: number) => BlockId,
  x: number,
  y: number,
  z: number,
  max: number,
): { x: number; z: number } {
  const cur = sampleWaterCurrent(registry, getBlock, x, y, z);
  return { x: cur.x * max, z: cur.z * max };
}

/** 液面「满度」标尺：水源 8、water_flow_L = 8 - L（7..1）、非液体 0。 */
export function waterFullness(def: Pick<BlockDefinition, 'liquid' | 'fluidLevel'>): number {
  if (!def.liquid) return 0;
  const level = def.fluidLevel ?? 0;
  return level > 0 ? 8 - level : 8;
}

/** 是否水源（液体且 fluidLevel 缺省/0，即未衰减的原生水） */
export function isSourceWater(def: Pick<BlockDefinition, 'liquid' | 'fluidLevel'>): boolean {
  return def.liquid && (def.fluidLevel ?? 0) <= 0;
}

/** 水流系统读写的最小世界能力子集（便于内存世界单测与真实 World 适配） */
export interface FluidAccess {
  getBlock(x: number, y: number, z: number): BlockId;
  setBlock(x: number, y: number, z: number, id: BlockId): boolean;
  isChunkLoaded(x: number, z: number): boolean;
}

export interface FluidIds {
  airId: BlockId;
  waterId: BlockId;
  fireId: BlockId;
}

export function resolveFluidIds(registry: BlockRegistry): FluidIds {
  return {
    airId: registry.air.id,
    waterId: registry.byNameGet('water')?.id ?? -1,
    fireId: registry.byNameGet('fire')?.id ?? -1,
  };
}

/** 海绵 / 湿海绵 id（生存模式更新：干海绵放置时吸水，吸到即转湿） */
export interface SpongeIds {
  spongeId: BlockId;
  wetSpongeId: BlockId;
}

export function resolveSpongeIds(registry: BlockRegistry): SpongeIds {
  return {
    spongeId: registry.byNameGet('sponge')?.id ?? -1,
    wetSpongeId: registry.byNameGet('wet_sponge')?.id ?? -1,
  };
}

/** 可被水流冲走的非实心装饰：十字面植物（花 / 高草 / 藤蔓 / 作物等） */
export function isWashableDecor(def: Pick<BlockDefinition, 'solid' | 'shape'>): boolean {
  return !def.solid && def.shape === 'cross';
}

function isFlowId(id: BlockId): boolean {
  return id >= FLOW_WATER_BASE_ID && id < FLOW_WATER_BASE_ID + FLOW_MAX_LEVEL;
}

/** 水平四邻方向（固定顺序，保证迭代顺序完全确定） */
export const CARDINAL_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function canWaterOccupy(def: BlockDefinition, ids: FluidIds): boolean {
  return def.id === ids.airId || (ids.fireId >= 0 && def.id === ids.fireId) || def.liquid;
}

/**
 * 计算某格在当前邻域下的目标方块 id（纯函数，无随机、无副作用）。
 * 返回 id === 当前格 id 表示无需写入。
 */
export function computeFluidTarget(
  registry: BlockRegistry,
  access: Pick<FluidAccess, 'getBlock' | 'isChunkLoaded'>,
  ids: FluidIds,
  x: number,
  y: number,
  z: number,
): BlockId {
  const curId = access.getBlock(x, y, z);
  if (y < 2 || y >= WORLD_HEIGHT - 1) return curId;
  const curDef = registry.get(curId);
  const aboveId = access.getBlock(x, y + 1, z);
  const aboveLiquid = registry.get(aboveId).liquid;
  const belowDef = registry.get(access.getBlock(x, y - 1, z));
  // 地面支撑：下方存在非液体、非空气的支撑面。半空下落水流不算支撑面，
  // 否则瀑布侧面会在半空不断分叉出楼梯状支毛。
  const groundBelow = belowDef.id !== ids.airId && !belowDef.liquid;

  // 水源自身恒定（只能由玩家铁桶取走，不自行干涸）
  if (isSourceWater(curDef)) return curId;

  // 水平最佳供水等级候选：邻格有效等级 + 1，最小即最佳
  let bestCand = FLOW_MAX_LEVEL + 1;
  for (const [dx, dz] of CARDINAL_OFFSETS) {
    const nx = x + dx;
    const nz = z + dz;
    if (!access.isChunkLoaded(nx, nz)) continue;
    const nDef = registry.get(access.getBlock(nx, y, nz));
    if (!nDef.liquid) continue;
    const lvl = nDef.fluidLevel ?? 0;
    if (lvl === 0) {
      if (bestCand > 1) bestCand = 1;
      continue;
    }
    // 非水源邻格：上方有液体（瀑布底柱等）按满强度供水；否则必须坐落在地面支撑面上才向外推水
    const nAboveLiquid = registry.get(access.getBlock(nx, y + 1, nz)).liquid;
    if (!nAboveLiquid) {
      const nBelowDef = registry.get(access.getBlock(nx, y - 1, nz));
      if (nBelowDef.id === ids.airId || nBelowDef.liquid) continue;
    }
    const eff = nAboveLiquid ? 0 : lvl;
    if (eff + 1 < bestCand) bestCand = eff + 1;
  }

  if (curDef.liquid) {
    // 流动水：上方有液体保持 1 级竖柱；下方无地面支撑时表现为下落（等级 1）
    if (aboveLiquid || !groundBelow) return flowWaterId(1);
    // 水平四邻所在区块未全部加载时保守不动，防卸载边界误排空
    let allNbLoaded = true;
    for (const [dx, dz] of CARDINAL_OFFSETS) {
      if (!access.isChunkLoaded(x + dx, z + dz)) {
        allNbLoaded = false;
        break;
      }
    }
    if (!allNbLoaded) return curId;
    if (bestCand <= FLOW_MAX_LEVEL) return flowWaterId(bestCand);
    return ids.airId;
  }

  // 非液体格：只流入空气、火（火格被水直接取代即熄灭）；
  // 十字面装饰（花 / 高草 / 藤蔓等）只在确实有供水时才原地被冲走，避免附近无水时凭空消失。
  if (!canWaterOccupy(curDef, ids)) {
    if (isWashableDecor(curDef) && aboveLiquid) return ids.airId;
    if (isWashableDecor(curDef) && groundBelow && bestCand <= FLOW_MAX_LEVEL) return ids.airId;
    return curId;
  }
  if (aboveLiquid) return flowWaterId(1);
  // 下方无地面支撑时不做半空水平渗透，水只会先从上往下落
  if (!groundBelow) return curId;
  if (bestCand <= FLOW_MAX_LEVEL) return flowWaterId(bestCand);
  return curId;
}

/**
 * 铁桶取水纯逻辑：仅可取水源格（流动水不可取）。
 * 若被取格水平四邻中 ≥2 个为水源、且下方为实心方块或水源，则原地保留水源（无限水源回填），
 * 不写入任何方块；否则把该格置为空气并返回 infiniteRefill=false。
 */
export function scoopWaterBlock(
  registry: BlockRegistry,
  access: FluidAccess,
  ids: FluidIds,
  x: number,
  y: number,
  z: number,
): { ok: boolean; infiniteRefill: boolean } {
  const fail = { ok: false, infiniteRefill: false } as const;
  if (!access.isChunkLoaded(x, z) || y < 2 || y >= WORLD_HEIGHT - 1) return fail;
  const curDef = registry.get(access.getBlock(x, y, z));
  if (!isSourceWater(curDef) || curDef.id !== ids.waterId) return fail;

  let sourceNeighbors = 0;
  for (const [dx, dz] of CARDINAL_OFFSETS) {
    const nx = x + dx;
    const nz = z + dz;
    if (!access.isChunkLoaded(nx, nz)) continue;
    const nDef = registry.get(access.getBlock(nx, y, nz));
    if (nDef.liquid && nDef.id === ids.waterId) sourceNeighbors++;
  }
  const belowDef = registry.get(access.getBlock(x, y - 1, z));
  if (sourceNeighbors >= 2 && (belowDef.solid || belowDef.id === ids.waterId)) {
    return { ok: true, infiniteRefill: true };
  }

  access.setBlock(x, y, z, ids.airId);
  return { ok: true, infiniteRefill: false };
}

/** 水桶倒水落点判定：目标格已加载、位于安全高度且为空气或火。 */
export function canPourWaterAt(
  registry: BlockRegistry,
  access: Pick<FluidAccess, 'getBlock' | 'isChunkLoaded'>,
  ids: FluidIds,
  x: number,
  y: number,
  z: number,
): boolean {
  if (!access.isChunkLoaded(x, z) || y < 2 || y >= WORLD_HEIGHT - 1) return false;
  const def = registry.get(access.getBlock(x, y, z));
  return def.id === ids.airId || (ids.fireId >= 0 && def.id === ids.fireId);
}

/**
 * 采样玩家所在水格的顺流方向（单位化到长度 ≤ 1）：
 * 按当前格满度与各水平邻格满度差加权；静水源被同满度水源包围时差值为 0，不产生推力。
 * 实心墙方向不计推力（不往墙里顶）。
 */
export function sampleWaterCurrent(
  registry: BlockRegistry,
  getBlock: (x: number, y: number, z: number) => BlockId,
  x: number,
  y: number,
  z: number,
): { x: number; z: number } {
  const curDef = registry.get(getBlock(x, y, z));
  if (!curDef.liquid) return { x: 0, z: 0 };
  const curF = waterFullness(curDef);
  let vx = 0;
  let vz = 0;
  for (const [dx, dz] of CARDINAL_OFFSETS) {
    const nDef = registry.get(getBlock(x + dx, y, z + dz));
    if (nDef.solid) continue;
    const nF = nDef.liquid ? waterFullness(nDef) : 0;
    const diff = curF - nF;
    if (diff > 0) {
      vx += dx * diff;
      vz += dz * diff;
    }
  }
  const len = Math.hypot(vx, vz);
  if (len < 1e-6) return { x: 0, z: 0 };
  const scale = Math.min(1, len / 4) / len;
  return { x: vx * scale, z: vz * scale };
}

export interface FluidSeedChunk {
  cx: number;
  cz: number;
  data: Uint16Array;
  generated: boolean;
}

export interface FluidFlowOptions {
  registry: BlockRegistry;
  access: FluidAccess;
  /** 返回当前已生成区块快照（系统内部按坐标排序后轮换扫描，用于读档/新区块水体唤醒） */
  listChunks?: () => readonly FluidSeedChunk[];
  /**
   * 水流冲走非实心装饰时的回调（可选）：本格已被置为空气后调用，
   * 供装配层把装饰的掉落物交给玩家（默认不掉落，避免跨层耦合）。
   */
  onWash?: (x: number, y: number, z: number, def: BlockDefinition) => void;
  tickSeconds?: number;
  maxCellsPerTick?: number;
  maxQueue?: number;
  seedChunksPerTick?: number;
}

export interface FluidFlowStats {
  ticks: number;
  processed: number;
  written: number;
  droppedEnqueues: number;
  queueLength: number;
}

/**
 * 有界确定性水流模拟系统：帧调度器以固定间隔驱动，宿主/单人权威推进。
 * 远端回放（applyRemoteEdit 不触发 blockChangedHook）与未启用状态下不推进。
 */
export class FluidFlowSystem {
  readonly registry: BlockRegistry;
  readonly access: FluidAccess;
  enabled = true;

  private readonly ids: FluidIds;
  private readonly tickSeconds: number;
  private readonly maxCellsPerTick: number;
  private readonly maxQueue: number;
  private readonly seedChunksPerTick: number;
  private readonly listChunks?: () => readonly FluidSeedChunk[];

  /** FIFO 保序 Map：键为 "x,y,z"，值为数值三元组（插入序即处理序） */
  private pending = new Map<string, [number, number, number]>();
  private accum = 0;
  private ticks = 0;
  private processed = 0;
  private written = 0;
  private droppedEnqueues = 0;
  private seedCache: FluidSeedChunk[] = [];
  private seedClock = 0;
  private seedCursor = 0;
  private readonly spongeIds: SpongeIds;
  private readonly onWash?: (x: number, y: number, z: number, def: BlockDefinition) => void;

  constructor(opts: FluidFlowOptions) {
    this.registry = opts.registry;
    this.access = opts.access;
    this.ids = resolveFluidIds(opts.registry);
    this.tickSeconds = opts.tickSeconds ?? FLUID_TICK_SECONDS;
    this.maxCellsPerTick = opts.maxCellsPerTick ?? FLUID_MAX_CELLS_PER_TICK;
    this.maxQueue = opts.maxQueue ?? FLUID_MAX_QUEUE;
    this.seedChunksPerTick = opts.seedChunksPerTick ?? FLUID_SEED_CHUNKS_PER_TICK;
    this.listChunks = opts.listChunks;
    this.spongeIds = resolveSpongeIds(opts.registry);
    this.onWash = opts.onWash;
  }

  /**
   * 干海绵吸水：放置（或经 blockChangedHook 感知到新干海绵）时清掉周围液体，
   * 只要吸到至少一格就把海绵本身转成湿海绵；并唤醒被清格的邻域让水流重新收敛。
   */
  absorbSpongeAt(x: number, y: number, z: number): number {
    const sponge = this.spongeIds.spongeId;
    const wet = this.spongeIds.wetSpongeId;
    if (sponge < 0 || wet < 0) return 0;
    if (this.access.getBlock(x, y, z) !== sponge) return 0;
    const result = absorbWaterAround(this.registry, this.access, x, y, z);
    if (result.cleared <= 0) return 0;
    for (const [cx, cy, cz] of result.cells) this.wakeNeighborhood(cx, cy, cz);
    if (this.access.getBlock(x, y, z) === sponge) this.access.setBlock(x, y, z, wet);
    return result.cleared;
  }

  get queueSize(): number {
    return this.pending.size;
  }

  get stats(): FluidFlowStats {
    return {
      ticks: this.ticks,
      processed: this.processed,
      written: this.written,
      droppedEnqueues: this.droppedEnqueues,
      queueLength: this.pending.size,
    };
  }

  /** 清空内部队列（切访客 / 暂停退出时防止堆积后集中爆发） */
  clearQueue(): void {
    this.pending.clear();
    this.accum = 0;
  }

  /** 入队单格（幂等去重、受 maxQueue 上限约束） */
  enqueue(x: number, y: number, z: number): void {
    if (y < 2 || y >= WORLD_HEIGHT - 1) return;
    const k = `${x},${y},${z}`;
    if (this.pending.has(k)) return;
    if (this.pending.size >= this.maxQueue) {
      this.droppedEnqueues++;
      return;
    }
    this.pending.set(k, [x, y, z]);
  }

  /** 唤醒自身与 6 邻格（方块变化与铁桶取/倒水后调用） */
  wakeNeighborhood(x: number, y: number, z: number): void {
    this.enqueue(x, y, z);
    this.enqueue(x + 1, y, z);
    this.enqueue(x - 1, y, z);
    this.enqueue(x, y + 1, z);
    this.enqueue(x, y - 1, z);
    this.enqueue(x, y, z + 1);
    this.enqueue(x, y, z - 1);
  }

  /** 挂到 World.blockChangedHook 的回调：只关心与流体目标计算有关的输入变化 */
  onBlockChanged(x: number, y: number, z: number, oldId: BlockId, newId: BlockId): void {
    if (!this.enabled || oldId === newId) return;
    const relevant =
      newId === this.ids.airId ||
      oldId === this.ids.airId ||
      (this.ids.fireId >= 0 && (newId === this.ids.fireId || oldId === this.ids.fireId)) ||
      isFlowId(oldId) ||
      isFlowId(newId) ||
      (this.ids.waterId >= 0 && (oldId === this.ids.waterId || newId === this.ids.waterId)) ||
      this.registry.get(oldId).liquid ||
      this.registry.get(newId).liquid;
    // 新放下的干海绵立即吸水（远端回放不触发 hook，避免联机回环）
    if (this.spongeIds.spongeId >= 0 && newId === this.spongeIds.spongeId) {
      this.absorbSpongeAt(x, y, z);
      return;
    }
    if (!relevant) return;
    this.wakeNeighborhood(x, y, z);
  }

  /** 帧驱动：按固定节拍推进（非 playing / 无权威时由调用方不调或置 enabled=false） */
  update(dt: number): void {
    if (!this.enabled || !(dt > 0)) return;
    this.accum += dt;
    let steps = 0;
    while (this.accum >= this.tickSeconds && steps < FLUID_MAX_TICKS_PER_UPDATE) {
      this.accum -= this.tickSeconds;
      this.tick();
      steps++;
    }
    if (steps >= FLUID_MAX_TICKS_PER_UPDATE) this.accum = 0;
  }

  /**
   * 单拍推进：先做有界的水体种子轮询（恢复读档水体与新区块），再处理至多 maxCellsPerTick 个队列格。
   * 返回本拍实际写入方块数。全程无随机、顺序只取决于入队 FIFO 序。
   */
  tick(): number {
    if (!this.enabled) return 0;
    this.ticks++;
    this.seedLoadedChunks();

    let budget = this.maxCellsPerTick;
    let wroteThisTick = 0;
    for (const [k, coords] of this.pending) {
      this.pending.delete(k);
      budget--;
      const [x, y, z] = coords;
      if (this.access.isChunkLoaded(x, z)) {
        const curId = this.access.getBlock(x, y, z);
        const targetId = computeFluidTarget(this.registry, this.access, this.ids, x, y, z);
        if (targetId !== curId && this.access.setBlock(x, y, z, targetId)) {
          // 冲走装饰：水把十字面植物替换成空气时通知装配层结算掉落
          if (
            targetId === this.ids.airId &&
            curId !== this.ids.airId &&
            this.onWash &&
            isWashableDecor(this.registry.get(curId))
          ) {
            this.onWash(x, y, z, this.registry.get(curId));
          }
          this.written++;
          wroteThisTick++;
        }
      }
      if (budget <= 0) break;
    }
    return wroteThisTick;
  }

  /** 测试 / 调试辅助：在确定性节拍预算内把队列推到收敛（或达到 maxTicks 上限），返回推进拍数 */
  drain(maxTicks = 64): number {
    let n = 0;
    while (n < maxTicks && (this.pending.size > 0 || n === 0)) {
      this.tick();
      n++;
      if (this.pending.size === 0) break;
    }
    return n;
  }

  /**
   * 轮询已生成区块找出水源/流水格入队：覆盖读档 edits 回放（不触发 hook）、地形生成水体、
   * 以及之前因区块未加载被跳过的邻格。每拍只扫固定数量区块，队列满时自然丢弃并靠后续轮询重试。
   */
  private seedLoadedChunks(): void {
    if (!this.listChunks) return;
    this.seedClock++;
    if (this.seedCache.length === 0 || this.seedClock >= 10) {
      this.seedClock = 0;
      this.seedCache = this.listChunks()
        .filter((c) => c.generated)
        .sort((a, b) => (a.cx !== b.cx ? a.cx - b.cx : a.cz - b.cz));
      if (this.seedCursor >= this.seedCache.length) this.seedCursor = 0;
    }
    const chunks = this.seedCache;
    if (chunks.length === 0) return;

    const waterId = this.ids.waterId;
    let scanned = 0;
    for (let ci = 0; ci < chunks.length && scanned < this.seedChunksPerTick; ci++) {
      const chunk = chunks[this.seedCursor];
      this.seedCursor = (this.seedCursor + 1) % chunks.length;
      if (!chunk || !chunk.generated || !chunk.data) continue;
      scanned++;
      const cs = CHUNK_SIZE;
      const data = chunk.data;
      const baseX = chunk.cx * cs;
      const baseZ = chunk.cz * cs;
      for (let y = 2; y < WORLD_HEIGHT - 1; y++) {
        const rowStride = y * cs * cs;
        for (let z = 0; z < cs; z++) {
          const zStride = rowStride + z * cs;
          for (let lx = 0; lx < cs; lx++) {
            const id = data[zStride + lx] as BlockId;
            if (id === waterId || isFlowId(id)) {
              this.enqueue(baseX + lx, y, baseZ + z);
            }
          }
        }
      }
    }
  }
}
