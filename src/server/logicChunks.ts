/**
 * 纯逻辑区块调度器（Node headless / CLI 全量模拟专用）。
 *
 * 为什么另写一份而不复用 ChunkManager：真实 {@link import('../world/chunkManager').ChunkManager}
 * 把「区块数据生成」与「网格化」绑死——它消费 world.dirty 做 section 级网格派发、持有
 * THREE.Scene / TextureAtlas / Worker 池，在没 WebGL、没 Worker 的无头进程里既跑不起来，
 * 也没人消费它的产物。这里只保留数据层调度语义：
 *
 *  1. 推进 world.time（逻辑时钟）与 playTime（仅 timeAdvances 时，暂停语义）；
 *  2. 以玩家为中心，按**确定性螺旋**补齐未生成区块（同步走 world.ensureChunk）；
 *  3. 续接光照 BFS：`light.step(2)` + `light.flush()`，与 bootstrap/frame.ts 的 light 系统同口径；
 *  4. 按三层驻留策略（视距必留 / 缓冲 LRU / 硬外沿必卸）淘汰区块，防止长跑内存无限增长。
 *
 * 确定性红线：不使用 Math.random / Date.now / performance.now；生成顺序只由固定螺旋
 * 偏移数组决定（同一半径只构建一次），与 Map / Set 的哈希迭代序无关；区块坐标统一走
 * planet.wrapChunk 规范口，和 chunkManager 的 wrapChunkX / wrapChunkZ 保持一致。
 */

import { CHUNK_SIZE, chunkKey, SECTIONS, type System, sectionKey } from '../core/types';
import { type ResidencyPolicy, resolveResidencyPolicy, selectEvictions } from '../world/chunkRetention';
import type { World } from '../world/world';

/** 卸载扫描节流（秒）：与 ChunkManager 同值，驻留决策是 O(存活区块)，不需要每帧重算 */
const EVICT_SCAN_INTERVAL_SEC = 0.25;

export interface LogicChunkOptions {
  /** 区块半径（圆形邻域，判定 dx²+dz² ≤ r²+1），默认 6 */
  radius?: number;
  /** 每帧最多同步生成的区块数，默认 2 */
  perFrame?: number;
  /**
   * dirty 积压背压阈值：world.dirty.size 达到即暂停本帧生成。
   * 默认 Infinity（关闭）；backlogLimit 只在 drainDirty=false 时才有意义。
   */
  backlogLimit?: number;
  /**
   * 是否在每帧末尾清空 world.dirty（默认 true）。
   * headless 没有网格消费者：dirty 的唯一用途是触发 section 重网格，不清会无限堆积。
   * 关掉它才能配合 backlogLimit 做背压实验（此时 dirty 会单调增长）。
   */
  drainDirty?: boolean;
  /** 驻留总上限（视距外缓冲区），默认取桌面策略 512 */
  maxResident?: number;
  /** 硬外沿相对视距的额外圈数，默认取桌面策略 8 */
  retentionMargin?: number;
  /** 缓冲区区块最短驻留秒数，默认取桌面策略 10 */
  minResidencySec?: number;
}

export class LogicChunkManager implements System {
  readonly name = 'logicChunks';
  private readonly world: World;
  private readonly policy: ResidencyPolicy;
  /** 每帧派发上限，夹紧到 ≥1：配置写成 0 会让世界永远不生成 */
  readonly perFrame: number;
  readonly radius: number;
  private readonly backlogLimit: number;
  private readonly drainDirty: boolean;
  /** 连续坐标下的中心区块（已 floor 到块坐标 / 16），planet 模式下可能落在规范区间外 */
  private centerX = 0;
  private centerZ = 0;
  /** 螺旋偏移缓存：半径不变时直接复用；排序在构建时一次完成 */
  private spiralCache: readonly (readonly [number, number])[] = [];
  private spiralRadius = -1;
  private evictAcc = 0;

  constructor(world: World, opts: LogicChunkOptions = {}) {
    this.world = world;
    this.radius = Math.max(0, Math.floor(opts.radius ?? 6));
    this.perFrame = Math.max(1, Math.floor(opts.perFrame ?? 2));
    this.backlogLimit = opts.backlogLimit ?? Number.POSITIVE_INFINITY;
    this.drainDirty = opts.drainDirty ?? true;
    this.policy = resolveResidencyPolicy(false, {
      maxResident: opts.maxResident,
      retentionMargin: opts.retentionMargin,
      minResidencySec: opts.minResidencySec,
    });
  }

  /** 是否推进 playTime：false 时只走逻辑时钟，暂停 / 菜单语义 */
  timeAdvances = true;

  /** 世界累计生成次数（含卸载后重建） */
  get generatedCount(): number {
    return this.world.generatedCount;
  }

  /** 待重网格 section 数：headless 无消费者时单调增长，仅供状态输出 */
  get pendingDirty(): number {
    return this.world.dirty.size;
  }

  /** 当前驻留区块数（含未生成完的） */
  get residentChunks(): number {
    return this.world.chunks.size;
  }

  /** 光照 BFS 是否还有未排完的队列 */
  get pendingLight(): boolean {
    return this.world.light.hasPendingWork();
  }

  /** 更新中心（传入玩家所在的**块坐标**，内部 floor 到区块） */
  setCenter(x: number, z: number) {
    this.centerX = Math.floor(x / CHUNK_SIZE);
    this.centerZ = Math.floor(z / CHUNK_SIZE);
  }

  /** 每帧驱动：时间与生成 → 光照续接 → 驻留淘汰 */
  update(dt: number) {
    this.world.time += dt;
    // 限时刷新增生按游玩时间计：timeAdvances=false（暂停 / 菜单）时不能流失
    if (this.timeAdvances) this.world.playTime += dt;
    this.generateStep();
    // 与 frame.ts 的 light 系统一致：initChunk 只跑一个预算，剩余队列在这里逐帧续接
    this.world.light.step(2);
    this.world.light.flush();
    // 网格脏标记没有消费者：清空等价于「网格已落地」，避免长跑内存无限增长
    if (this.drainDirty) this.world.dirty.clear();
    this.evictStep(dt);
  }

  /**
   * 立即补齐半径内全部未生成区块（加载屏 / 测试初始化用）。
   * 同步且确定性地走完整螺旋；光照一次性排空（settle），返回新生成块数。
   */
  preload(): number {
    const offsets = this.spiralOffsets();
    const seen = new Set<string>();
    let created = 0;
    for (const [dx, dz] of offsets) {
      const tx = this.wrapChunkX(this.centerX + dx);
      const tz = this.wrapChunkZ(this.centerZ + dz);
      const key = chunkKey(tx, tz);
      // 小行星世界上不同偏移可能映射到同一规范块，去重保证每块只生成一次
      if (seen.has(key)) continue;
      seen.add(key);
      if (this.world.getChunk(tx, tz)?.generated) continue;
      this.world.ensureChunk(tx, tz);
      created++;
    }
    this.world.light.settle();
    return created;
  }

  /** 本帧生成派发：螺旋由近及远，最多 perFrame 块，受 dirty 背压门控 */
  private generateStep(): void {
    if (this.world.dirty.size >= this.backlogLimit) return;
    const offsets = this.spiralOffsets();
    const seen = new Set<string>();
    let dispatched = 0;
    for (const [dx, dz] of offsets) {
      if (dispatched >= this.perFrame) break;
      const tx = this.wrapChunkX(this.centerX + dx);
      const tz = this.wrapChunkZ(this.centerZ + dz);
      const key = chunkKey(tx, tz);
      if (seen.has(key)) continue;
      seen.add(key);
      // getChunk 内部同样做 wrap，传规范坐标只是省一层取模
      if (this.world.getChunk(tx, tz)?.generated) continue;
      this.world.ensureChunk(tx, tz);
      dispatched++;
      if (this.world.dirty.size >= this.backlogLimit) break;
    }
  }

  /**
   * 生成螺旋顺序（由近及远），判定口径与 chunkManager.spiral 一致：dx²+dz² ≤ r²+1。
   * 排序用 (d², dx, dz) 三键显式定序，不依赖 sort 稳定性，保证跨环境逐帧一致。
   */
  private spiralOffsets(): readonly (readonly [number, number])[] {
    if (this.spiralRadius === this.radius) return this.spiralCache;
    const r = this.radius;
    const list: [number, number][] = [];
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (dx * dx + dz * dz <= r * r + 1) list.push([dx, dz]);
      }
    }
    list.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]) || a[0] - b[0] || a[1] - b[1]);
    this.spiralCache = list;
    this.spiralRadius = r;
    return list;
  }

  /** 三层驻留淘汰：keepRadius 内必留，hardRadius 外必卸，中间按 LRU 收敛到 maxResident */
  private evictStep(dt: number): void {
    this.evictAcc += dt;
    if (this.evictAcc < EVICT_SCAN_INTERVAL_SEC) return;
    this.evictAcc = 0;
    const planet = this.world.planet;
    const keys = selectEvictions(this.world.chunks, {
      centerX: this.centerX,
      centerZ: this.centerZ,
      keepRadius: this.radius + 2,
      hardRadius: this.radius + this.policy.retentionMargin,
      maxResident: this.policy.maxResident,
      minResidencySec: this.policy.minResidencySec,
      now: this.world.time,
      // 行星式世界用环面最短距离，和 chunkManager.chunkDist 同口径
      distance: (cx, cz) => {
        const dx = planet.enabled ? planet.chunkDelta(this.centerX, cx) : cx - this.centerX;
        const dz = planet.enabled ? planet.chunkDelta(this.centerZ, cz) : cz - this.centerZ;
        return Math.max(Math.abs(dx), Math.abs(dz));
      },
    });
    for (const key of keys) {
      const chunk = this.world.chunks.get(key);
      if (!chunk) continue;
      // 先让光照引擎的单条目缓存失效再删数据：否则重建后 BFS 可能写到旧 Chunk 对象
      this.world.light.invalidate(chunk.cx, chunk.cz);
      this.world.unloadChunk(key);
      // 该列残留的脏标记一并清掉，避免下次重建时重放旧 section
      for (let sy = 0; sy < SECTIONS; sy++) this.world.dirty.delete(sectionKey(chunk.cx, sy, chunk.cz));
    }
  }

  private wrapChunkX(cx: number): number {
    return this.world.planet.enabled ? this.world.planet.wrapChunk(cx) : cx;
  }

  private wrapChunkZ(cz: number): number {
    return this.world.planet.enabled ? this.world.planet.wrapChunk(cz) : cz;
  }
}
