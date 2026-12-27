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
 * - update 按 SNOW_MELT.interval 累积节拍，每拍最多扫描 chunksPerTick 个已生成区块，
 *   按区块坐标排序后从轮换游标起步，避免每 tick 扫全图；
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
  /** 本拍扫描的区块数 */
  chunksScanned: number;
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
  private cursor = 0;

  readonly stats: SnowMeltStats = { chunksScanned: 0, candidates: 0, evaluated: 0, melted: 0, ticks: 0 };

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

  /** 第二参数为聚焦点（组装根传 player.pos）；engine 直接调度传入的数字会被忽略 */
  update(dt: number, focus?: Vec3Like | number | null): void {
    if (typeof focus === 'number' || !focus) return;
    if (this.isEnabled?.() === false || this.layerId === undefined) {
      this.acc = 0;
      return;
    }
    this.acc += dt;
    let guard = 0;
    while (this.acc >= SNOW_MELT.interval && guard++ < MAX_TICKS_PER_UPDATE) {
      this.acc -= SNOW_MELT.interval;
      this.meltTick(focus.x, focus.z);
    }
    // 积压超出补跑上限：丢弃剩余时间，避免长时间卡顿后一次性爆发
    if (this.acc >= SNOW_MELT.interval) this.acc = 0;
  }

  /** 一个融化节拍：轮换扫描聚焦点周围的已生成区块 */
  private meltTick(fx: number, fz: number): void {
    this.tickIndex++;
    this.stats.ticks++;
    this.stats.chunksScanned = 0;
    this.stats.candidates = 0;
    this.stats.evaluated = 0;
    this.stats.melted = 0;

    const r = SNOW_MELT.scanRadiusChunks;
    const fcx = Math.floor(fx / CHUNK_SIZE);
    const fcz = Math.floor(fz / CHUNK_SIZE);
    const chunks: Chunk[] = [];
    for (let dcz = -r; dcz <= r; dcz++) {
      for (let dcx = -r; dcx <= r; dcx++) {
        const c = this.world.getChunk(fcx + dcx, fcz + dcz);
        if (c && c.generated && c.lit) chunks.push(c);
      }
    }
    if (chunks.length === 0) return;
    // 排序保证同一世界状态下扫描顺序确定（游标轮换了也不依赖 Map 迭代序）
    chunks.sort((a, b) => (a.cx !== b.cx ? a.cx - b.cx : a.cz - b.cz));

    const per = Math.min(SNOW_MELT.chunksPerTick, chunks.length);
    const start = this.cursor % chunks.length;
    this.cursor = (this.cursor + per) % chunks.length;
    const daylight = this.daylight();

    for (let ci = 0; ci < per; ci++) {
      const chunk = chunks[(start + ci) % chunks.length];
      this.stats.chunksScanned++;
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
