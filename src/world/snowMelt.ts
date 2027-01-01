import { SNOW_MELT } from '../core/tuning';
import { CHUNK_SIZE, clamp, type System, type Vec3Like, WORLD_HEIGHT } from '../core/types';
import type { BlockRegistry } from './blocks';
import { isSnowLayerId, prevSnowLevelId } from './snowLayer';
import type { Chunk, World } from './world';

/**
 * 薄雪层融化（P5-12b）。
 *
 * 规则（纯函数 {@link snowMeltChance}，无随机、无墙钟）：
 * 1. 温度门槛：群系温度 > SNOW_MELT.tempThreshold（0.15）才可能融化，对齐原版量级；
 *    寒冷群系的薄雪天然不满足，不会被误杀。
 * 2. 天空光门槛：天空光 < SNOW_MELT.minSkyLight 视为地下 / 浓阴，一律不融化；
 *    避免把洞穴里、树荫下的薄雪一并清掉。
 * 3. 日照：白天且天空光接近满值算「直射」，概率 × sunBoost；其余受光情况 × shadeFactor。
 * 4. 热源：切比雪夫半径 SNOW_MELT.heatRadius 内有火 / 营火 / 灶台 / 灯笼 / 蜡烛时必化，
 *    不受温度与天空光限制（原版的火焰 / 岩浆加热口径）。
 *
 * 节奏与确定性：
 * - update 按 SNOW_MELT.interval 累积节拍，每拍最多扫描 chunksPerTick 个已生成区块：
 *   聚焦区（玩家周围 scanRadiusChunks）用独立游标优先轮换，余下额度交给全局轮换游标，
 *   因此远端（视野外沿 / 已加载但远离玩家）的薄雪同样会随温度 / 日照融化，对齐原版口径；
 * - 区块来自 World 全量快照，按坐标排序后缓存，仅在 chunkRevision 变化且距上次重建超过
 *   SNAPSHOT_REBUILD_INTERVAL 时重排（流式加载高频增删区块时不会逐帧全量重排）；
 * - 每拍评估数 / 融化数受 maxEvalPerTick / maxMeltsPerTick 硬上限约束；
 * - 融化判定用 (seed, x, y, z, tickIndex) 的整数哈希重掷，同种子同推进序列逐格一致；
 *   不引入任何运行时状态（无逐格计时器），因此存档只由「哪些薄雪还在」决定，读档不串档。
 *
 * 写库走 setBlock(..., record=false)：环境变化不进玩家编辑差分，与火焰同口径。
 */

/** 热源方块名（与温暖系统 / 烹饪热源一致的火 / 营火 / 灶台 + 灯 / 蜡烛） */
const HEAT_SOURCE_NAMES: readonly string[] = ['fire', 'campfire', 'stove', 'lantern', 'candle'];

/** 单拍最多补跑的节拍数，防止异常大 dt 单帧爆发 */
const MAX_TICKS_PER_UPDATE = 4;

/** 全量区块快照的最小重建间隔（秒，游戏时间）：流式加载期区块高频增删，逐帧重排不划算 */
const SNAPSHOT_REBUILD_INTERVAL = 0.1;

/** 区块方块缓冲长度：CS² × H */
const CHUNK_CELLS = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT;

export interface SnowMeltEnv {
  /** 群系温度 0~1（generator.columnInfo） */
  temperature: number;
  /** 天空光 0~15 */
  skyLight: number;
  /** 日照 0~1（夜晚为 0） */
  daylight: number;
  /** 附近热源（切比雪夫半径内） */
  heatNear: boolean;
}

/**
 * 融化概率（0~1），纯函数。
 * 返回 0 表示当前条件下绝不融化；返回 1 表示该拍必化（热源）。
 */
export function snowMeltChance(env: SnowMeltEnv): number {
  // 热源压制一切门槛：火焰 / 营火旁的薄雪立即消失（原版火焰 / 岩浆加热口径）
  if (env.heatNear) return 1;
  if (!(env.temperature > SNOW_MELT.tempThreshold)) return 0;
  if (env.skyLight < SNOW_MELT.minSkyLight) return 0;
  const excess = clamp((env.temperature - SNOW_MELT.tempThreshold) / (1 - SNOW_MELT.tempThreshold), 0, 1);
  let p = SNOW_MELT.baseChance + (SNOW_MELT.fullChance - SNOW_MELT.baseChance) * excess;
  if (env.daylight > 0 && env.skyLight >= SNOW_MELT.sunSkyLight) p *= SNOW_MELT.sunBoost;
  else p *= SNOW_MELT.shadeFactor;
  return clamp(p, 0, 1);
}

/**
 * 确定性哈希（0~1）。只用整数乘扰码，不依赖随机源 / 墙钟。
 * tickIndex 用融化节拍计数，同一世界推进序列下完全可复现。
 */
export function snowMeltHash(seed: number, x: number, y: number, z: number, tick: number): number {
  let h =
    (Math.imul(x, 374761393) ^
      Math.imul(y, 668265263) ^
      Math.imul(z, 1274126177) ^
      Math.imul(tick, 2654435761) ^
      Math.imul(seed | 0, 144665)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 每拍统计（供调试面板 / 测试断言预算） */
export interface SnowMeltStats {
  /** 本拍扫描的区块数（聚焦区 + 全局） */
  chunksScanned: number;
  /** 其中属于聚焦区（玩家周围）的区块数 */
  focusScanned: number;
  /** 其中来自全局轮换的区块数 */
  globalScanned: number;
  /** 本拍纳入评估的候选数（两个预算任一耗尽即停） */
  candidates: number;
  /** 实际评估数（≤ maxEvalPerTick） */
  evaluated: number;
  /** 本拍融化数（≤ maxMeltsPerTick） */
  melted: number;
  /** 累计融化拍数 */
  ticks: number;
}

export interface SnowMeltOptions {
  world: World;
  registry: BlockRegistry;
  seed: number;
  /** 群系温度来源（组装根接 generator.columnInfo） */
  temperatureAt: (x: number, z: number) => number;
  /** 日照强度来源（组装根接 sky.daylight；默认全天正午） */
  daylight?: () => number;
  /** 「天气与季节」总闸的延迟读值（设置页切换立即生效，无需回写子系统） */
  isEnabled?: () => boolean;
}

export class SnowMeltSystem implements System {
  readonly name = 'snowMelt';

  private readonly world: World;
  private readonly seed: number;
  private readonly temperatureAt: (x: number, z: number) => number;
  private readonly daylight: () => number;
  private readonly isEnabled?: () => boolean;
  private readonly heatIds = new Set<number>();
  private readonly layerId: number | undefined;

  private acc = 0;
  private tickIndex = 0;
  /** 全局轮换游标（快照下标） */
  private cursor = 0;
  /** 聚焦区轮换游标（聚焦子集内序号） */
  private focusCursor = 0;
  /** 全量已生成区块快照（按 cx,cz 排序）与对应的世界版本号 */
  private snapshotChunks: Chunk[] = [];
  private snapshotRevision = -1;
  private scanClock = 0;

  readonly stats: SnowMeltStats = {
    chunksScanned: 0,
    focusScanned: 0,
    globalScanned: 0,
    candidates: 0,
    evaluated: 0,
    melted: 0,
    ticks: 0,
  };

  constructor(opts: SnowMeltOptions) {
    this.world = opts.world;
    this.seed = opts.seed | 0;
    this.temperatureAt = opts.temperatureAt;
    this.daylight = opts.daylight ?? (() => 1);
    this.isEnabled = opts.isEnabled;
    this.layerId = opts.registry.byNameGet('snow_layer')?.id;
    for (const name of HEAT_SOURCE_NAMES) {
      const id = opts.registry.byNameGet(name)?.id;
      if (id !== undefined) this.heatIds.add(id);
    }
  }

  /**
   * 第二参数为聚焦点（组装根传 player.pos）。缺失聚焦点时只做全局轮换——
   * 远端薄雪不应因调用方没传焦点而停融。engine 直接调度传入的数字视为无效。
   */
  update(dt: number, focus?: Vec3Like | number | null): void {
    if (typeof focus === 'number') focus = null;
    if (this.isEnabled?.() === false || this.layerId === undefined) {
      this.acc = 0;
      return;
    }
    this.scanClock += dt;
    this.acc += dt;
    const f: Vec3Like | null = focus ?? null;
    let guard = 0;
    while (this.acc >= SNOW_MELT.interval && guard++ < MAX_TICKS_PER_UPDATE) {
      this.acc -= SNOW_MELT.interval;
      this.meltTick(f ? f.x : null, f ? f.z : null);
    }
    // 积压超出补跑上限：丢弃剩余时间，避免长时间卡顿后一次性爆发
    if (this.acc >= SNOW_MELT.interval) this.acc = 0;
  }

  /**
   * 一个融化节拍：聚焦区优先 + 全局轮换补齐。
   *
   * 区块来自 {@link snapshot} 的全量已生成快照（按坐标排序）：
   * - 聚焦区（玩家周围 scanRadiusChunks）用 focusCursor 在聚焦子集内轮换，脚下薄雪响应最快；
   * - 余下额度由 cursor 在全局列表上轮换，远端已生成区块也会随温度 / 日照融化；
   * - 两者合计不超过 chunksPerTick；处理顺序固定按快照下标升序，结果与选取路径无关。
   */
  private meltTick(fx: number | null, fz: number | null): void {
    this.tickIndex++;
    this.stats.ticks++;
    this.stats.chunksScanned = 0;
    this.stats.focusScanned = 0;
    this.stats.globalScanned = 0;
    this.stats.candidates = 0;
    this.stats.evaluated = 0;
    this.stats.melted = 0;

    const snap = this.snapshot();
    if (snap.length === 0) return;

    const picked = new Set<number>();
    const focusPicked = new Set<number>();
    const perTotal = Math.min(SNOW_MELT.chunksPerTick, snap.length);

    if (fx !== null && fz !== null) {
      const r = SNOW_MELT.scanRadiusChunks;
      const fcx = Math.floor(fx / CHUNK_SIZE);
      const fcz = Math.floor(fz / CHUNK_SIZE);
      const focusIdx: number[] = [];
      for (let i = 0; i < snap.length; i++) {
        const c = snap[i];
        if (Math.max(Math.abs(c.cx - fcx), Math.abs(c.cz - fcz)) <= r) focusIdx.push(i);
      }
      const budget = Math.min(SNOW_MELT.focusChunksPerTick, perTotal, focusIdx.length);
      for (let k = 0; k < budget; k++) {
        const idx = focusIdx[(this.focusCursor + k) % focusIdx.length];
        picked.add(idx);
        focusPicked.add(idx);
      }
      if (focusIdx.length > 0) this.focusCursor = (this.focusCursor + budget) % focusIdx.length;
    }

    let globalBudget = perTotal - picked.size;
    if (globalBudget > 0) {
      let walked = 0;
      while (globalBudget > 0 && walked < snap.length) {
        const idx = this.cursor % snap.length;
        this.cursor = (this.cursor + 1) % snap.length;
        walked++;
        if (picked.has(idx)) continue;
        picked.add(idx);
        globalBudget--;
      }
    }

    const daylight = this.daylight();
    for (let i = 0; i < snap.length; i++) {
      if (!picked.has(i)) continue;
      const chunk = snap[i];
      // 快照可能滞后于卸载 / 替换：写一个已脱离世界的区块会重新生成其地形
      if (!chunk.generated || !chunk.lit || this.world.getChunk(chunk.cx, chunk.cz) !== chunk) continue;
      this.stats.chunksScanned++;
      if (focusPicked.has(i)) this.stats.focusScanned++;
      else this.stats.globalScanned++;
      const baseX = chunk.cx * CHUNK_SIZE;
      const baseZ = chunk.cz * CHUNK_SIZE;
      // 线性扫描：idx = (y*CS + lz)*CS + lx，Snow 层只占 1/8 高、数量稀疏，整段读 Uint16 足够快。
      // 走 blockIdAt 访问器（storage-access 守卫禁止裸缓冲）。
      // P5-13：层级堆叠后一个格子可能是家族里任意一层，按「最上层先退」逐层降级而非直接清空。
      for (let i = 0; i < CHUNK_CELLS; i++) {
        const cellId = chunk.blockIdAt(i);
        if (!isSnowLayerId(cellId)) continue;
        // 两个预算任一耗尽即收拍：候选计数只统计「本拍真的看过」的薄雪
        if (this.stats.evaluated >= SNOW_MELT.maxEvalPerTick || this.stats.melted >= SNOW_MELT.maxMeltsPerTick) {
          return;
        }
        this.stats.candidates++;
        const lx = i & 15;
        const lz = (i >> 4) & 15;
        const y = i >> 8;
        const wx = baseX + lx;
        const wz = baseZ + lz;
        const chance = snowMeltChance({
          temperature: this.temperatureAt(wx, wz),
          skyLight: this.world.getSkyLight(wx, y, wz),
          daylight,
          heatNear: this.hasHeatNear(wx, y, wz),
        });
        this.stats.evaluated++;
        if (chance <= 0) continue;
        if (snowMeltHash(this.seed, wx, y, wz, this.tickIndex) < chance) {
          // 逐层退降：满 8 层先退到 7 层……1 层时 prev = AIR（彻底融化）。
          if (this.world.setBlock(wx, y, wz, prevSnowLevelId(cellId), false)) this.stats.melted++;
        }
      }
    }
  }

  /**
   * 全量已生成区块快照（按 cx,cz 排序），供全局轮换使用。
   *
   * World.chunkRevision 变化只标记过期，真正重建还要求距上次重建 ≥ SNAPSHOT_REBUILD_INTERVAL：
   * 流式加载 / 卸载会成批增删区块，逐帧全量重排是纯浪费。滞后期间靠 meltTick 里的身份校验
   * （getChunk(...) === chunk）跳过已脱离世界的条目，新块最迟下一间隔纳入扫描。
   */
  private snapshot(): Chunk[] {
    const rev = this.world.chunkRevision;
    if (
      rev !== this.snapshotRevision &&
      (this.snapshotChunks.length === 0 || this.scanClock >= SNAPSHOT_REBUILD_INTERVAL)
    ) {
      const next: Chunk[] = [];
      for (const c of this.world.chunks.values()) {
        if (c.generated && c.lit) next.push(c);
      }
      // 排序保证扫描顺序不依赖 Map 插入序（读档回放与新开局因此走同一序列）
      next.sort((a, b) => (a.cx !== b.cx ? a.cx - b.cx : a.cz - b.cz));
      this.snapshotChunks = next;
      this.snapshotRevision = rev;
      this.scanClock = 0;
    }
    return this.snapshotChunks;
  }

  /** 切比雪夫半径内是否有热源（火 / 营火 / 灶台 / 灯笼 / 蜡烛） */
  private hasHeatNear(x: number, y: number, z: number): boolean {
    const r = SNOW_MELT.heatRadius;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          if (this.heatIds.has(this.world.getBlock(x + dx, y + dy, z + dz))) return true;
        }
      }
    }
    return false;
  }
}
