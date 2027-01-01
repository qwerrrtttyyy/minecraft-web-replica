import type * as THREE from 'three';
import {
  type BlockId,
  blockKey,
  CHUNK_SIZE,
  chunkKey,
  clamp,
  type EditSource,
  MAX_REMOTE_COORD,
  parseBlockKey,
  SECTION_HEIGHT,
  SECTIONS,
  sectionKey,
  sectionOfY,
  WORLD_HEIGHT,
} from '../core/types';

// 联机（v1.6.0-beta.3）：编辑来源词表，re-export 保持 world 侧 API 不变
export type { EditSource };

import type { EventService } from '../services/events';
import { EXTENSION_POINTS, type ExtensionRegistry, type WorldgenColumnPayload } from '../services/plugins/extensions';
import { AIR, type BlockRegistry } from './blocks';
import type { IWorldGenerator } from './generator';
import { LightEngine } from './light';
import type { ColumnLightPre } from './lightColumn';
import { PlanetTopology, type WorldDescriptor } from './planet';

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;

/** 分桶内的编辑记录：坐标在 recordEdit 时解析一次，避免 ensureChunk 反复 split(',') */
interface BlockEdit {
  x: number;
  y: number;
  z: number;
  id: BlockId;
}

export class Chunk {
  /**
   * 方块 id（16 位）：`Uint16Array` 解除 255 上限，内置 1~255 + mod 256~65535 共用同一张表。
   * 光照仍是 `Uint8Array`（等级 0~15），二者元素宽度不同，索引公式相同。
   */
  readonly data = new Uint16Array(CS * CS * H);
  /** 天空光（0~15），由 LightEngine 维护 */
  readonly sky = new Uint8Array(CS * CS * H);
  /** 方块光（0~15），由 LightEngine 维护 */
  readonly block = new Uint8Array(CS * CS * H);
  generated = false;
  /** 光照是否已初始化 */
  lit = false;
  /** 逻辑时间（秒）：创建 / 最近一次有意义访问，用于 LRU 驻留；不用 Date.now 以保证可复现 */
  createdAt = 0;
  lastTouch = 0;
  /** 每 section 非空气方块计数（延迟计算）；空 section 清理与脏派发靠它 O(1) 判断 */
  private sectionCounts: Uint16Array | null = null;
  constructor(
    readonly cx: number,
    readonly cz: number,
  ) {}

  private ensureSectionCounts(): Uint16Array {
    if (this.sectionCounts) return this.sectionCounts;
    const counts = new Uint16Array(SECTIONS);
    const data = this.data;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== AIR) counts[i >> 12]++;
    }
    this.sectionCounts = counts;
    return counts;
  }

  /** 该竖向 section 是否全为空气（首次调用 O(体积)，之后由 setBlockId 增量维护） */
  isSectionEmpty(sy: number): boolean {
    if (sy < 0 || sy >= SECTIONS) return true;
    return this.ensureSectionCounts()[sy] === 0;
  }
  idx(x: number, y: number, z: number) {
    return (y * CS + z) * CS + x;
  }

  // ---- 存储访问器：方块 / 光照的唯一读写入口 ----
  // 存储表示再换（16 位 id 迁移就是这么换的）时只改这几个方法，调用方不动。
  // 刻意不做边界检查：调用方保证 x/z ∈ 0..15、y ∈ 0..79。光照 BFS 内层是最热路径，
  // 双份检查会白付成本；上层的 World.getBlock / getSkyLight 等仍保留原有边界检查。

  getBlockId(x: number, y: number, z: number): BlockId {
    return this.data[this.idx(x, y, z)];
  }

  setBlockId(x: number, y: number, z: number, id: BlockId): void {
    const i = this.idx(x, y, z);
    const old = this.data[i];
    if (old !== id && this.sectionCounts) {
      const sy = y >> 4;
      if (old === AIR && id !== AIR) this.sectionCounts[sy]++;
      else if (old !== AIR && id === AIR) this.sectionCounts[sy]--;
    }
    this.data[i] = id;
  }

  getSkyLight(x: number, y: number, z: number): number {
    return this.sky[this.idx(x, y, z)];
  }

  // ---- 线性下标访问器（批量扫描热路径）----
  // 坐标 → 下标的换算由调用方按 (y*CS + z)*CS + x 自行步进，省掉每格三次乘法；
  // 语义与按坐标的访问器完全一致，存储表示再次变化时只改这三个方法。

  /** 按线性下标读方块 id */
  blockIdAt(i: number): BlockId {
    return this.data[i];
  }

  /** 按线性下标写天空光 */
  setSkyLightAt(i: number, level: number): void {
    this.sky[i] = level;
  }

  /** 按线性下标写方块光 */
  setBlockLightAt(i: number, level: number): void {
    this.block[i] = level;
  }

  /** 整列方块格数（= CS*CS*H），供线性扫描确定上界 */
  get blockCellCount(): number {
    return this.data.length;
  }

  /**
   * 只读方块列视图：给「光照列扫描」这类纯计算读，**不得写入**。
   * 与 `rawData()` 的区别是没有副作用（不重建 section 计数、不动列版本）。
   */
  blockColumn(): Uint16Array {
    return this.data;
  }

  /**
   * 装载整列天空光 / 方块光（光照初始化用）。
   * `preserve` = 只写入计算出的非 0 值，其余保留原值（对已点亮区块重新初始化时，
   * 等价于旧实现的「逐格 setSkyLightAt，没算到的格子不动」）。
   */
  loadLight(sky: Uint8Array, block: Uint8Array, preserve = false): void {
    if (!preserve) {
      this.sky.set(sky);
      this.block.set(block);
    } else {
      for (let i = 0; i < this.sky.length; i++) {
        if (sky[i] !== 0) this.sky[i] = sky[i];
        if (block[i] !== 0) this.block[i] = block[i];
      }
    }
  }

  setSkyLight(x: number, y: number, z: number, level: number): void {
    this.sky[this.idx(x, y, z)] = level;
  }

  getBlockLight(x: number, y: number, z: number): number {
    return this.block[this.idx(x, y, z)];
  }

  setBlockLight(x: number, y: number, z: number, level: number): void {
    this.block[this.idx(x, y, z)] = level;
  }

  /**
   * 批量装载方块数据（Worker 生成结果 / 存档恢复）：拷贝入，不保留外部引用。
   * 与 `rawData()` 相对，这是唯一「裸缓冲进入 Chunk」的入口。
   */
  loadBlocks(buf: Uint16Array): void {
    this.data.set(buf);
    this.sectionCounts = null;
  }

  /**
   * 暴露**活的**方块缓冲 —— 全项目唯一的裸缓冲逃逸口，仅限两处仍以
   * 裸 typed array 为契约的调用方：世界生成器就地写地形、插件列改写（就地改）。
   * 因为要给的就地写，这里必须返回活缓冲而不是副本（副本会静默丢掉写入）。
   *
   * 若改成需要写回语义的存储表示（位压缩之类）**必改**：把这两个调用方改成写回式 API，
   * 然后删掉本方法。清单见 test/storage-access.test.ts 顶部注释。
   */
  rawData(): Uint16Array {
    // 裸缓冲可能被生成器 / 插件就地改写，仍缓存的 section 计数必须作废
    this.sectionCounts = null;
    return this.data;
  }
}

export interface RayHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  block: BlockId;
  dist: number;
}

/**
 * 体素世界：区块容器 + 方块读写 + 编辑记录（存档差分）+ 体素射线。
 * 渲染与玩法都只依赖这里暴露的接口。
 */
export class World {
  readonly chunks = new Map<string, Chunk>();
  /** 玩家改动差分：key -> blockId，存档只保存这些 */
  readonly edits = new Map<string, BlockId>();
  /**
   * 存档 v3 降级表：坐标 -> 方块注册名。载档时 palette 里的名字解析不到（缺 mod）就记在这里，
   * 该格按 air 处理；保存时按原名写回 palette，重新装上 mod 后即可自动恢复。
   * 玩家一旦写入该坐标（writeBlock / setBlocks），条目即被删除——他覆盖了它。
   */
  readonly unresolved = new Map<string, string>();
  /** 两阶段解析阶段一的暂存：palette + 待解析的 [坐标, palette 索引] */
  private staged: { palette: string[]; entries: [string, number][] } | null = null;
  /** 待重新网格化的 section（key = sectionKey，粒度 16³） */
  readonly dirty = new Set<string>();
  /** 天空光 / 方块光传播引擎（区块生成与方块变化时增量更新） */
  readonly light: LightEngine;
  /** 逻辑时间（秒）：由 ChunkManager.update 每帧推进，是区块驻留策略的唯一时钟 */
  time = 0;
  /** 游玩时间（秒）：仅 playing 帧推进；供限时刷新增生使用，暂停/菜单/挂机不流失 */
  playTime = 0;
  /** 累计生成次数 / 卸载后再次生成的次数（用于"区块生存"效果基准） */
  generatedCount = 0;
  regeneratedCount = 0;
  /**
   * 区块容器版本号：每次增删区块自增。全图扫描系统（雪融）用它判断缓存快照是否过期，
   * 不必每拍重建；配合快照内区块的身份校验可跳过已卸载的陈旧条目。
   */
  chunkRevision = 0;
  private everGenerated = new Set<string>();
  /** everGenerated 的插入顺序：超上限时按 FIFO 淘汰，避免长时间漫游后 Set 无限增长 */
  private everGeneratedOrder: string[] = [];
  private static readonly EVER_GENERATED_CAP = 4096;
  /** 编辑差分按 chunkKey 分桶，值为已解析的数值坐标：ensureChunk 不再逐条 split 字符串 */
  private editsByChunk = new Map<string, Map<string, BlockEdit>>();
  /**
   * 编辑外发钩子（组装根注入；未接入联机时为 undefined，仅一次属性读取开销）。
   * 只有本机主动改动才调用——`applyRemoteEdit()` 与 `loadEdits()` 都不触发，
   * 因此远端回放在本机不会被二次广播（防回环）。
   */
  editHook?: ((k: string, id: BlockId, source: EditSource) => void) | undefined;
  /**
   * 本机单格/批量方块变更回调（v1.6.14 流体邻域唤醒用）：与 `editHook` 同条件触发，
   * `applyRemoteEdit` 与 `loadEdits` 不触发，避免联机回放引发二次模拟。只传递数值坐标，调用方自行轻量入队。
   */
  blockChangedHook?: ((x: number, y: number, z: number, oldId: BlockId, newId: BlockId) => void) | undefined;
  /** 生成期正在 emit worldgen:column 时的活跃载荷；WASM/JS 插件在此窗口内的 mc_world_set 会被路由到这里，不记存档差分、不标脏、不触发光照。 */
  private _genPayload: WorldgenColumnPayload | null = null;
  private bedrockId: BlockId;

  /** 当前是否处于 worldgen:column  emit 窗口（供 carriers 路由生成期写入）。 */
  getGenPayload(): WorldgenColumnPayload | null {
    return this._genPayload;
  }

  readonly planet: PlanetTopology;

  constructor(
    readonly registry: BlockRegistry,
    public generator: IWorldGenerator,
    readonly events: EventService,
    /** v1.6.0：扩展点注册表，可选（不传则无世界生成钩子，旧测试零改动） */
    readonly extensions?: ExtensionRegistry,
    descriptor: WorldDescriptor = { type: 'infinite' },
  ) {
    this.planet = new PlanetTopology(descriptor);
    this.bedrockId = registry.byNameGet('bedrock')?.id ?? 3;
    this.light = new LightEngine(this);
  }

  getChunk(cx: number, cz: number): Chunk | undefined {
    return this.chunks.get(chunkKey(this.planet.wrapChunk(cx), this.planet.wrapChunk(cz)));
  }

  /** 连续 / 接缝外的世界坐标 → 规范区块坐标与区块内坐标。 */
  chunkCoords(x: number, z: number): { cx: number; cz: number; lx: number; lz: number } {
    // 无限世界跳过 wrapBlock 调用（绝大多数存档走这条路径）
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    return { cx, cz, lx: x - cx * CS, lz: z - cz * CS };
  }

  /** 存档差分、生态状态与方块实体共用的规范方块键。 */
  canonicalBlockKey(x: number, y: number, z: number): string {
    return blockKey(this.planet.wrapBlock(x), y, this.planet.wrapBlock(z));
  }

  /**
   * M01：热路径单条目区块缓存。getBlock/isSolidAt 被射线（每帧最多 256 步）、
   * 物理、随机刻、爆炸高频调用——命中时免去 chunkKey 字符串构造 + Map 哈希。
   * 失效点：ensureChunk 新建区块、unloadChunk 卸载区块。
   */
  private cacheCx = Number.NaN;
  private cacheCz = Number.NaN;
  private cacheChunk: Chunk | null = null;

  /** 规范区块坐标查缓存（调用方已完成 wrap + floor，热路径复用，避免重复换算） */
  private chunkAtCanonical(cx: number, cz: number): Chunk | null {
    if (cx !== this.cacheCx || cz !== this.cacheCz) {
      this.cacheCx = cx;
      this.cacheCz = cz;
      this.cacheChunk = this.chunks.get(chunkKey(cx, cz)) ?? null;
    }
    return this.cacheChunk;
  }

  private chunkAt(x: number, z: number): Chunk | null {
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    return this.chunkAtCanonical(Math.floor(x / CS), Math.floor(z / CS));
  }

  /** 网格源只读查询：保留公开语义，旧测试可通过可选方法提供轻量实现。 */
  chunkAtForMesh(x: number, z: number): Chunk | null {
    return this.chunkAt(x, z);
  }

  /** 区块卸载（ChunkManager 视距裁剪）：必须让热路径缓存失效 */
  unloadChunk(key: string): void {
    this.chunks.delete(key);
    this.chunkRevision++;
    this.cacheCx = Number.NaN;
  }

  /** 标记区块被"有意义地访问"（网格调度 / 玩家编辑），刷新 LRU 时钟 */
  touchChunk(cx: number, cz: number): void {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    const chunk = this.chunks.get(chunkKey(cx, cz));
    if (chunk) chunk.lastTouch = this.time;
  }

  /** 记录一条玩家编辑，同时维护分桶索引（幂等：同坐标后写覆盖前写） */
  private recordEdit(k: string, id: BlockId): void {
    const xyz = parseBlockKey(k);
    if (!xyz) return;
    const [rawX, y, rawZ] = xyz;
    const x = this.planet.wrapBlock(rawX);
    const z = this.planet.wrapBlock(rawZ);
    const { cx, cz } = this.chunkCoords(x, z);
    this.recordEditAt(blockKey(x, y, z), x, y, z, cx, cz, id);
  }

  /** 已解析坐标的编辑入库（热路径：免去 blockKey 反解析与二次坐标换算） */
  private recordEditAt(k: string, x: number, y: number, z: number, cx: number, cz: number, id: BlockId): void {
    this.edits.set(k, id);
    const ck = chunkKey(cx, cz);
    let bucket = this.editsByChunk.get(ck);
    if (!bucket) {
      bucket = new Map();
      this.editsByChunk.set(ck, bucket);
    }
    bucket.set(k, { x, y, z, id });
  }

  /** 批量载入存档差分（组装根调用，禁止绕过本方法直接写 edits） */
  loadEdits(entries: Iterable<readonly [string, BlockId]>): void {
    for (const [k, id] of entries) this.recordEdit(k, id);
  }

  /**
   * 存档 v3 两阶段解析 · 阶段一（载档时调用）：只暂存 palette + 索引条目，不解析。
   *
   * 载档发生在插件注册之前（main.ts 的 World 构造处 vs 内置 / 用户插件 enable），
   * 此时 `my_mod:ruby_block` 这类名字在 registry 里还不存在，提前解析会全部丢成空气。
   */
  stageEdits(palette: readonly string[], entries: Iterable<readonly [string, number]>): void {
    this.staged = { palette: [...palette], entries: [...entries].map(([k, i]) => [k, i]) };
  }

  /**
   * 存档 v3 两阶段解析 · 阶段二（插件方块注册完成后调用）：按名字解析成数字 id 写入差分。
   * 解析不到的条目进 `unresolved`（该格保持 air，不写 chunk），保存时按原名回写 palette。
   *
   * 必须在任何区块生成之前调用：差分是通过 `finalizeGenerated` 落到 chunk.data 的，
   * 已生成的区块不会因本条记录而重写。
   *
   * @returns 解析成功 / 降级的条数，供组装根打日志
   */
  commitStagedEdits(): { resolved: number; unresolved: number } {
    const staged = this.staged;
    if (!staged) return { resolved: 0, unresolved: 0 };
    this.staged = null;
    const resolved = new Map<string, BlockId>();
    const missing = new Map<string, string>();
    for (const [k, idx] of staged.entries) {
      const name = staged.palette[idx];
      // 越界索引由 validateSave 拦掉；这里再兜一次，避免把 undefined 写进 unresolved
      if (name === undefined) continue;
      const def = this.registry.byNameGet(name);
      if (def) {
        missing.delete(k);
        resolved.set(k, def.id);
      } else {
        resolved.delete(k);
        missing.set(k, name);
      }
    }
    this.loadEdits(resolved);
    for (const k of resolved.keys()) this.unresolved.delete(k);
    for (const [k, name] of missing) this.unresolved.set(k, name);
    return { resolved: resolved.size, unresolved: missing.size };
  }

  /**
   * 存档 v3 序列化：收集差分里出现的 distinct 方块 id → 注册名 → 分配 palette 索引，
   * 再把 `unresolved` 里的原名一并塞进 palette（缺 mod 的方块因此不会在保存时丢失）。
   */
  serializeEdits(): { palette: string[]; entries: [string, number][] } {
    const palette: string[] = [];
    const slotOf = new Map<string, number>();
    const slotFor = (name: string): number => {
      const hit = slotOf.get(name);
      if (hit !== undefined) return hit;
      const idx = palette.length;
      palette.push(name);
      slotOf.set(name, idx);
      return idx;
    };
    const entries: [string, number][] = [];
    for (const [k, id] of this.edits) entries.push([k, slotFor(this.registry.get(id).name)]);
    for (const [k, name] of this.unresolved) entries.push([k, slotFor(name)]);
    return { palette, entries };
  }

  /** 确保区块数据已生成（惰性），并应用存档差分 */
  ensureChunk(cx: number, cz: number): Chunk {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    return this.ensureChunkCanonical(cx, cz);
  }

  /** 规范区块坐标的 ensureChunk（内部热路径复用，调用方已完成 wrap） */
  private ensureChunkCanonical(cx: number, cz: number): Chunk {
    const key = chunkKey(cx, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = new Chunk(cx, cz);
      chunk.createdAt = this.time;
      chunk.lastTouch = this.time;
      this.chunks.set(key, chunk);
      this.chunkRevision++;
      // M01：热路径缓存可能已把该 key 记成 null（未生成），插入后失效
      this.cacheCx = Number.NaN;
    }
    if (!chunk.generated) {
      this.generatedCount++;
      if (this.everGenerated.has(key)) this.regeneratedCount++;
      else this.noteGenerated(key);
      this.generator.generateChunk(cx, cz, chunk.rawData());
      this.finalizeGenerated(cx, cz, chunk);
    }
    return chunk;
  }

  /**
   * Worker 生成路径：接收已算好的地形 data 与列内光照（`pre`），
   * 其余收尾与 ensureChunk 完全一致。已存在同 key 区块时忽略并返回 false。
   */
  acceptGeneratedChunk(cx: number, cz: number, data: Uint16Array, pre?: ColumnLightPre): boolean {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    const key = chunkKey(cx, cz);
    if (this.chunks.has(key)) return false;
    const chunk = new Chunk(cx, cz);
    chunk.loadBlocks(data);
    chunk.createdAt = this.time;
    chunk.lastTouch = this.time;
    this.chunks.set(key, chunk);
    this.chunkRevision++;
    // M01：热路径缓存可能已把该 key 记成 null（未生成），插入后失效
    this.cacheCx = Number.NaN;
    this.generatedCount++;
    if (this.everGenerated.has(key)) this.regeneratedCount++;
    else this.noteGenerated(key);
    this.finalizeGenerated(cx, cz, chunk, pre);
    return true;
  }

  /** 记录「曾经生成过的区块」：只用于统计重生成次数，容量足够覆盖活跃视野即可 */
  private noteGenerated(key: string): void {
    this.everGenerated.add(key);
    this.everGeneratedOrder.push(key);
    if (this.everGeneratedOrder.length > World.EVER_GENERATED_CAP) {
      const oldest = this.everGeneratedOrder.shift();
      if (oldest !== undefined) this.everGenerated.delete(oldest);
    }
  }

  /** 生成落地后的公共收尾：扩展点改写 → 玩家差分 → 光照初始化 → 本列与邻居回脏 */
  private finalizeGenerated(cx: number, cz: number, chunk: Chunk, pre?: ColumnLightPre): void {
    const key = chunkKey(cx, cz);
    // Worker 预计算的光照只在「列内容与生成结果完全一致」时可用：
    // 扩展点会就地改写方块、玩家差分会在光照前落盘，两者都会让列光失效 —— 有任一条就整段重算。
    const usablePre =
      pre && !this.extensions?.has(EXTENSION_POINTS.WORLDGEN_COLUMN) && !this.editsByChunk.get(key)?.size
        ? pre
        : undefined;
    // v1.6.0：世界生成扩展点。插件（JS / WASM）可在地形落地后改写列内容，
    // 发生在玩家编辑差分与光照初始化之前：编辑仍优先，新方块参与光照计算。
    if (this.extensions?.has(EXTENSION_POINTS.WORLDGEN_COLUMN)) {
      const x0 = cx * CS,
        z0 = cz * CS;
      const payload: WorldgenColumnPayload = {
        cx,
        cz,
        // 插件就地改写列内容，必须给活缓冲（副本会丢掉写入）
        data: chunk.rawData(),
        get: (x, y, z) => {
          if (y < 0 || y >= H) return 0;
          const lx = x - x0,
            lz = z - z0;
          if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) return 0;
          return chunk.getBlockId(lx, y, lz);
        },
        set: (x, y, z, id) => {
          if (y < 1 || y >= H) return;
          const lx = x - x0,
            lz = z - z0;
          if (lx < 0 || lx >= CS || lz < 0 || lz >= CS) return;
          chunk.setBlockId(lx, y, lz, id);
        },
      };
      this._genPayload = payload;
      try {
        this.extensions.emit(EXTENSION_POINTS.WORLDGEN_COLUMN, payload);
      } finally {
        this._genPayload = null;
      }
    }
    // 应用玩家编辑差分（分桶后不再扫描全档，也不再逐条 split 坐标字符串）
    const x0 = cx * CS;
    const z0 = cz * CS;
    const bucket = this.editsByChunk.get(key);
    if (bucket) {
      for (const e of bucket.values()) {
        if (e.x >= x0 && e.x < x0 + CS && e.z >= z0 && e.z < z0 + CS && e.y >= 0 && e.y < H) {
          chunk.setBlockId(e.x - x0, e.y, e.z - z0, e.id);
        }
      }
    }
    chunk.generated = true;
    // 生成 + 存档差分都已落地，再初始化天空光 / 方块光
    this.light.initChunk(chunk, usablePre);
    // 本列全部 section 入队：生成结果落地后下一帧即可网格化，不必等兜底自愈扫描（0.25s）才出现
    this.markDirtyColumn(cx, cz);
    // 邻接已网格化区块需要重绘边界面；对角块也要算，因为 AO / 角点光照会采样对角 halo 格。
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const) {
      const ncx = this.planet.wrapChunk(cx + dx);
      const ncz = this.planet.wrapChunk(cz + dz);
      // 新区块出现会改变邻居整列所有分段边界面：按 section 全列标脏
      if (this.getChunk(ncx, ncz)?.generated) this.markDirtyColumn(ncx, ncz);
    }
    this.events.emit('chunk:generated', { cx, cz });
  }

  getBlock(x: number, y: number, z: number): BlockId {
    if (y < 0) return this.bedrockId;
    if (y >= H) return AIR;
    // 热路径：坐标换算只做一次（旧实现 chunkAt + chunkCoords 各算一次并分配两个对象）
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    const chunk = this.chunkAtCanonical(cx, cz);
    if (!chunk || !chunk.generated) return AIR;
    return chunk.getBlockId(x - cx * CS, y, z - cz * CS);
  }

  /**
   * 查询坐标所在区块是否已生成（未加载时 `getBlock` 会返回 AIR，流体等系统须先查此谓词，
   * 禁止向未生成区块写入或据其排空已加载区块的水）。坐标口径与 `getBlock` 一致。
   */
  isChunkLoadedAt(x: number, z: number): boolean {
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const chunk = this.chunkAtCanonical(Math.floor(x / CS), Math.floor(z / CS));
    return !!chunk && chunk.generated;
  }

  /** 渲染用天空光（未加载 / 未初始化区块按露天处理，避免边界发黑） */
  getSkyLight(x: number, y: number, z: number): number {
    if (y >= H) return 15;
    if (y < 0) return 0;
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    const chunk = this.chunkAtCanonical(cx, cz);
    if (!chunk || !chunk.lit) return 15;
    return chunk.getSkyLight(x - cx * CS, y, z - cz * CS);
  }

  /** 渲染用方块光（未加载区块为 0） */
  getBlockLight(x: number, y: number, z: number): number {
    if (y < 0 || y >= H) return 0;
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    const chunk = this.chunkAtCanonical(cx, cz);
    if (!chunk || !chunk.lit) return 0;
    return chunk.getBlockLight(x - cx * CS, y, z - cz * CS);
  }

  /** 物理碰撞用：未加载区块视为实心，防止掉出世界 */
  isSolidAt(x: number, y: number, z: number): boolean {
    if (y < 0) return true;
    if (y >= H) return false;
    if (this.planet.enabled) {
      x = this.planet.wrapBlock(x);
      z = this.planet.wrapBlock(z);
    }
    const cx = Math.floor(x / CS);
    const cz = Math.floor(z / CS);
    const chunk = this.chunkAtCanonical(cx, cz);
    if (!chunk || !chunk.generated) return true;
    return this.registry.isSolid(chunk.getBlockId(x - cx * CS, y, z - cz * CS));
  }

  /**
   * 标脏一个方块所在 section；跨 section 边界时连带上下各一层。
   * 网格粒度是 16³，所以改一格最多影响 3 个 section，而不是整列 256 格。
   */
  markDirtyAt(cx: number, cz: number, y: number): void {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    const sy = sectionOfY(y);
    this.dirty.add(sectionKey(cx, sy, cz));
    if (y % SECTION_HEIGHT === 0 && sy > 0) this.dirty.add(sectionKey(cx, sy - 1, cz));
    if (y % SECTION_HEIGHT === SECTION_HEIGHT - 1 && sy < SECTIONS - 1) {
      this.dirty.add(sectionKey(cx, sy + 1, cz));
    }
  }

  /** 整列标脏：区块生成 / 光照整体失效等「整列都变」的场景使用 */
  markDirtyColumn(cx: number, cz: number): void {
    cx = this.planet.wrapChunk(cx);
    cz = this.planet.wrapChunk(cz);
    for (let sy = 0; sy < SECTIONS; sy++) this.dirty.add(sectionKey(cx, sy, cz));
  }

  /**
   * 方块变化的完整脏标记：本列 + 边界面涉及的邻居列。
   * 对角块也要算，因为 AO / 角点光照会采样对角 halo 格（M07）。
   */
  private markBlockChange(cx: number, cz: number, lx: number, lz: number, y: number): void {
    this.markDirtyAt(cx, cz, y);
    if (lx === 0) this.markDirtyAt(cx - 1, cz, y);
    if (lx === CS - 1) this.markDirtyAt(cx + 1, cz, y);
    if (lz === 0) this.markDirtyAt(cx, cz - 1, y);
    if (lz === CS - 1) this.markDirtyAt(cx, cz + 1, y);
    if (lx === 0 && lz === 0) this.markDirtyAt(cx - 1, cz - 1, y);
    if (lx === CS - 1 && lz === 0) this.markDirtyAt(cx + 1, cz - 1, y);
    if (lx === 0 && lz === CS - 1) this.markDirtyAt(cx - 1, cz + 1, y);
    if (lx === CS - 1 && lz === CS - 1) this.markDirtyAt(cx + 1, cz + 1, y);
  }

  setBlock(x: number, y: number, z: number, id: BlockId, record = true): boolean {
    return this.writeBlock(x, y, z, id, record, true);
  }

  /**
   * 单格写入的唯一实现。`notify=false` 专供远端回放：写库 / 标脏 / 光照完全一致，
   * 只是不触发 `editHook`，以此切断「本机回放 → 再次广播」的回环。
   */
  private writeBlock(x: number, y: number, z: number, id: BlockId, record: boolean, notify: boolean): boolean {
    if (y < 1 || y >= H) return false;
    const coords = this.chunkCoords(x, z);
    const { cx, cz, lx, lz } = coords;
    x = cx * CS + lx;
    z = cz * CS + lz;
    const k = blockKey(x, y, z);
    // 玩家写入该坐标即视为覆盖：降级条目不能在下次保存时把旧 mod 方块复活
    this.unresolved.delete(k);
    const chunk = this.ensureChunkCanonical(cx, cz);
    chunk.lastTouch = this.time;
    const old = chunk.getBlockId(lx, y, lz);
    if (old === id) return false;
    chunk.setBlockId(lx, y, lz, id);
    if (record) this.recordEditAt(k, x, y, z, cx, cz, id);
    if (notify) {
      this.editHook?.(k, id, record ? 'persist' : 'system');
      this.blockChangedHook?.(x, y, z, old, id);
    }
    // 光照增量更新（会把受影响的区块标脏）
    this.light.updateBlock(x, y, z, old, id);
    this.markBlockChange(cx, cz, lx, lz, y);
    return true;
  }

  /**
   * 回放远端编辑（联机基础）：按 blockKey 形态的坐标写方块，语义与 `setBlock` 完全一致，
   * 但**不触发 `editHook`**——回放的编辑已在发送端播出，避免无限回环。
   *
   * `persist` 决定该编辑是否进入本机存档差分：宿主侧的持久编辑（默认 true）会入库，
   * 系统瞬时写入（如火焰）传 false，与宿主口径一致。
   *
   * @param k `blockKey(x, y, z)` 形态的坐标串（与存档差分同构）
   * @returns 是否真的改变了方块（坐标非法 / 越界 / 同值都返回 false）
   */
  applyRemoteEdit(k: string, id: BlockId, opts?: { persist?: boolean }): boolean {
    const xyz = parseBlockKey(k);
    if (!xyz) return false;
    const [x, y, z] = xyz;
    // 坐标串来自对端，先做范围校验：y 交给 writeBlock 拒，x/z 限制在
    // ±MAX_REMOTE_COORD 内，避免畸形键刷出超远区块或污染存档差分。
    if (Math.abs(x) > MAX_REMOTE_COORD || Math.abs(z) > MAX_REMOTE_COORD) return false;
    return this.writeBlock(x, y, z, id, opts?.persist ?? true, false);
  }

  /**
   * M04：批量写入方块（爆炸等一次性多格改动）。先落所有数据编辑与脏标记，
   * 光照播种延迟到末尾统一排空（deferred flush，配合 M03 的逐帧预算），避免
   * 相邻格的光照回收与重扩散重复触发完整 BFS。返回实际写入的格数。
   */
  setBlocks(entries: readonly [number, number, number, BlockId][]): number {
    let written = 0;
    for (const [rawX, y, rawZ, id] of entries) {
      if (y < 1 || y >= H) continue;
      const { cx, cz, lx, lz } = this.chunkCoords(rawX, rawZ);
      const x = cx * CS + lx;
      const z = cz * CS + lz;
      const chunk = this.ensureChunkCanonical(cx, cz);
      chunk.lastTouch = this.time;
      const old = chunk.getBlockId(lx, y, lz);
      if (old === id) continue;
      chunk.setBlockId(lx, y, lz, id);
      const k = blockKey(x, y, z);
      // 同 writeBlock：批量写入（爆炸等）也覆盖了该坐标，降级条目随之失效
      this.unresolved.delete(k);
      this.recordEditAt(k, x, y, z, cx, cz, id);
      this.editHook?.(k, id, 'persist');
      this.blockChangedHook?.(x, y, z, old, id);
      this.markBlockChange(cx, cz, lx, lz, y);
      // 光照延迟到末尾统一刷新（M04 deferred flush，配合 M03 预算帧）
      this.light.queueBlockUpdate(x, y, z, old, id);
      written++;
    }
    // 只跑一个时间预算：剩余 BFS 由组装根的逐帧 pump 续接，避免爆炸等批量改动
    // 在这里同步排空、重新退化成无界阻塞。
    this.light.step(2);
    this.light.flush();
    return written;
  }

  /**
   * 生成期装饰写入：只改已生成区块的数据，不记录玩家编辑差分、不标脏、
   * 不触发光照增量更新——与 DefaultGenerator.stageDecorate 直接写 data 的语义一致。
   * 网格由 ChunkManager 在本次生成后统一派发，因此新植物会包含在内。
   * 供插件在 chunk:generated 阶段补种，避免污染存档与流式加载队列。
   */
  setBlockGenerated(x: number, y: number, z: number, id: BlockId): boolean {
    if (y < 1 || y >= H) return false;
    const { cx, cz, lx, lz } = this.chunkCoords(x, z);
    const chunk = this.getChunk(cx, cz);
    if (!chunk?.generated) return false;
    if (chunk.getBlockId(lx, y, lz) === id) return false;
    chunk.setBlockId(lx, y, lz, id);
    return true;
  }

  /**
   * M08：插件装饰写入并初始化光照。语义同 setBlockGenerated，但会为
   * lightEmission > 0 的方块播种方块光并触发一次增量更新，避免插件放置
   * 火把/灯笼等发光方块后不亮。
   */
  setBlockGeneratedWithLight(x: number, y: number, z: number, id: BlockId): boolean {
    if (y < 1 || y >= H) return false;
    const { cx, cz, lx, lz } = this.chunkCoords(x, z);
    x = cx * CS + lx;
    z = cz * CS + lz;
    const chunk = this.getChunk(cx, cz);
    if (!chunk?.generated) return false;
    const old = chunk.getBlockId(lx, y, lz);
    if (old === id) return false;
    chunk.setBlockId(lx, y, lz, id);
    this.markDirtyAt(cx, cz, y);
    // M08：仅对发光方块做方块光增量播种；天空光不受装饰方块影响（除非遮挡，
    // 但装饰阶段只在已生成区块写入，且生成时已由 initChunk 完成天空光）。
    if (this.registry.get(id).lightEmission > 0) {
      this.light.updateBlock(x, y, z, old, id);
    }
    return true;
  }

  /**
   * 地表高度（用于出生点与实体生成）。
   * 从生成器给出的「地形高度」开始向下/向上扫描：
   * 既不会把树冠、草丛当成地面，也仍能识别玩家在地形之上搭建的平台。
   */
  surfaceHeight(x: number, z: number): number {
    const terrain = this.generator.surfaceHeight(x, z);
    const { cx, cz, lx, lz } = this.chunkCoords(x, z);
    const chunk = this.getChunk(cx, cz);
    if (!chunk?.generated) return terrain;
    const start = clamp(terrain, 0, H - 1);
    let lowest = -1;
    for (let y = start; y >= 0; y--) {
      if (this.registry.isSolid(chunk.getBlockId(lx, y, lz))) {
        lowest = y;
        break;
      }
    }
    // 只挖到基岩时，向下扫描必然停在 y=0；此时优先找玩家在上方搭建的落脚点。
    // （v1.3.2 修复：旧实现无论结果如何都会在向下循环里 return，向上分支不可达）
    if (lowest <= 0) {
      for (let y = start + 1; y < H; y++) {
        if (this.registry.isSolid(chunk.getBlockId(lx, y, lz))) return y;
      }
    }
    return lowest >= 0 ? lowest : terrain;
  }

  /**
   * 体素射线（Amanatides & Woo DDA）。
   * 忽略空气与液体；草丛/花可被选中。
   */
  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): RayHit | null {
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);
    const stepX = dir.x > 0 ? 1 : -1;
    const stepY = dir.y > 0 ? 1 : -1;
    const stepZ = dir.z > 0 ? 1 : -1;
    const tDeltaX = dir.x !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = dir.y !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Infinity;
    let tMaxX = dir.x !== 0 ? (stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX : Infinity;
    let tMaxY = dir.y !== 0 ? (stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY : Infinity;
    let tMaxZ = dir.z !== 0 ? (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ : Infinity;
    let nx = 0,
      ny = 0,
      nz = 0;
    let t = 0;
    for (let i = 0; i < 256; i++) {
      const id = this.getBlock(x, y, z);
      if (id !== AIR && !this.registry.get(id).liquid) {
        // t===0 的起点格若只是草丛/花等非实体方块，跳过：否则会返回零法线命中，
        // 导致放置/挖掘落到 (0,0,0) 法线上（异常存档或 API 传送进方块里时会触发）
        if (t > 0 || this.registry.get(id).solid) {
          return { x, y, z, nx, ny, nz, block: id, dist: t };
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else if (tMaxY < tMaxZ) {
        y += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
      if (t > maxDist) return null;
    }
    return null;
  }
}
