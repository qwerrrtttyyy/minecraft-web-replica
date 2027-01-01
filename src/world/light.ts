import {
  type BlockId,
  CHUNK_SIZE,
  chunkKey,
  parseChunkKey,
  SECTIONS,
  sectionKey,
  sectionOfY,
  WORLD_HEIGHT,
} from '../core/types';
import { AIR } from './blocks';
import { buildLightTables, type ColumnLightPre, initColumnLight, type LightTables } from './lightColumn';
import type { Chunk, World } from './world';

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;
const DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const HORIZ: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * 体素光照：天空光 + 方块光，均为 0~15。
 *
 * - 天空光：先按列初始化（露天列保持 15，水和树叶按列衰减），
 *   再只把「影子边界」放进 BFS 队列做水平扩散；
 * - 方块光：从 lightEmission > 0 的方块出发，每格衰减 1（水衰减 2）；
 * - 只处理已生成/已初始化的区块，跨区块通过边界种子传播；
 * - 方块变化时走「移除 + 重新扩散」，不会全量重算区块。
 */
export class LightEngine {
  private skyQ: number[] = [];
  private blockQ: number[] = [];
  /** 光照发生变化的区块，最后统一并入 world.dirty */
  private touched = new Set<string>();
  /**
   * 本轮光照实际改动的 y 范围：flush 只标脏覆盖这段的 section，
   * 避免「改一格就把整列全部 section 重网格」。BFS 弹出/直写时都会更新。
   */
  private touchedY0 = WORLD_HEIGHT;
  private touchedY1 = -1;
  private cacheCx = NaN;
  private cacheCz = NaN;
  private cacheChunk: Chunk | undefined;
  /**
   * 方块 id → BFS 衰减（1 普通 / 2 液体 / 16 遮光）。
   * 注册表只在启动期写入，缓存一次即可；未知 id（插件后注册）首次访问时再查。
   */
  /** 光照成本缓存（1024 项，覆盖内置方块 + 雪层家族 380~387 等高 id 段，避免热路径逐格查注册表） */
  private costCache = new Uint8Array(1024).fill(255);
  /** 方块 id → lightEmission（0~15）。与 costCache 同理，启动期注册后不再变化 */
  private emitCache = new Uint8Array(1024).fill(255);
  /**
   * touched 的「上一条」缓存：BFS 连续更新的格子绝大多数落在同一个区块，
   * 缓存 key 可以避免每格都构造 chunkKey 字符串；flush 清空 touched 时同步失效。
   */
  private touchCx = NaN;
  private touchCz = NaN;
  private touchKey = '';

  /**
   * M03：逐帧 BFS 时间预算（ms），由构造参数注入（默认 2ms）。
   * runQueue（sky / block）最多运行这段时间后让出，剩余队列留在下一帧继续；
   * 避免大规模光照回收（如爆炸后整块区域变暗）长期独占主线程。
   */
  private skyHead = 0;
  private blockHead = 0;
  /** 列内光照表的缓存（与 Worker 侧 genConfig.light 同源） */
  private lightTables: LightTables | null = null;
  private lightTablesSize = -1;
  /** 主线程补算列内光照时的复用缓冲（Worker 路径不存在这次分配） */
  private readonly columnScratch = { sky: new Uint8Array(CS * CS * H), block: new Uint8Array(CS * CS * H) };

  constructor(
    private world: World,
    private budgetMs = 2,
  ) {}

  /**
   * 列内光照计算用的两张按 id 索引的表。注册表变化（插件注册方块）后自动重建，
   * 与 Worker 侧 genConfig 里的同一张表保持同源。
   */
  private tables(): LightTables {
    const defs = this.world.registry.all();
    if (!this.lightTables || this.lightTablesSize !== defs.length) {
      this.lightTables = buildLightTables(defs);
      this.lightTablesSize = defs.length;
    }
    return this.lightTables;
  }

  /**
   * 区块生成（含编辑差分）后初始化光照。
   *
   * 列内三步（天空光列 / 列内天空光种子 / 方块光种子）由纯函数 `initColumnLight` 负责：
   * 生成 Worker 路径在 Worker 里算好随 genResult 回传（`pre`），主线程同步回退与
   * 自定义生成器路径在这里就地补算 —— 两条路径共用同一份实现，数值逐位一致。
   * 跨块三步（本块四条边的天空光种子、邻块边界种子、BFS 扩散）必须留在这里。
   */
  initChunk(chunk: Chunk, pre?: ColumnLightPre) {
    const x0 = chunk.cx * CS;
    const z0 = chunk.cz * CS;
    // 运行时 initChunk 只作用于全新区块（sky/block 缓冲为 0）。记录这一点，
    // 纯地形区块可以把种子扫描截断到「最低露天格」；测试里有对已点亮区块
    // 重新初始化的情况，此时仍按完整 y 范围扫描，保持旧语义。
    const fresh = !chunk.lit;

    // 1) 天空光列 + 列内天空光种子 + 方块光种子（Worker 已算好就直接装填）
    const col =
      pre ?? initColumnLight(chunk.blockColumn(), chunk.cx, chunk.cz, this.tables(), fresh, this.columnScratch);
    // 非全新区块保留「本次没重算」的旧光照，与逐格 setSkyLightAt 的旧语义一致
    chunk.loadLight(col.sky, col.block, !fresh);
    chunk.lit = true;
    for (let k = 0; k < col.skySeeds.length; k += 4) {
      this.skyQ.push(col.skySeeds[k], col.skySeeds[k + 1], col.skySeeds[k + 2], col.skySeeds[k + 3]);
    }
    for (let k = 0; k < col.blockSeeds.length; k += 4) {
      this.blockQ.push(col.blockSeeds[k], col.blockSeeds[k + 1], col.blockSeeds[k + 2], col.blockSeeds[k + 3]);
    }
    const { minLitY, maxRoof, maxAttenY } = col;

    // 2) 天空光种子·本块四条边：判据是「外侧已点亮的邻块格能否被照亮」，必须读邻块数据。
    //    列内（含影子边界）的种子已经由 initColumnLight 算完，这里只补边。
    //    与旧实现唯一差别：边格若同时是列内种子会被推两次，重复种子只多一次出队、
    //    不改变 BFS 不动点（旧实现自己也依赖这个性质处理角格）。
    const nLeft = this.world.getChunk(chunk.cx - 1, chunk.cz);
    const nRight = this.world.getChunk(chunk.cx + 1, chunk.cz);
    const nBack = this.world.getChunk(chunk.cx, chunk.cz - 1);
    const nFront = this.world.getChunk(chunk.cx, chunk.cz + 1);
    // +1 是必要的：水柱顶格上方那一层仍可能向 level-2 的水面播种。
    const interiorEnd = fresh ? Math.min(H - 1, Math.max(maxAttenY, maxRoof) + 1) : H - 1;
    for (let y = fresh ? minLitY : 0; y <= interiorEnd; y++) {
      for (let i = 0; i < CS; i++) {
        // 西边（lx=0）
        let level = chunk.getSkyLight(0, y, i);
        if (level > 1 && this.borderSkyImprovesAt(nLeft, CS - 1, y, i, level)) this.skyQ.push(x0, y, z0 + i, level);
        // 东边（lx=CS-1）
        level = chunk.getSkyLight(CS - 1, y, i);
        if (level > 1 && this.borderSkyImprovesAt(nRight, 0, y, i, level)) {
          this.skyQ.push(x0 + CS - 1, y, z0 + i, level);
        }
        // 北边（lz=0）
        level = chunk.getSkyLight(i, y, 0);
        if (level > 1 && this.borderSkyImprovesAt(nBack, i, y, CS - 1, level)) this.skyQ.push(x0 + i, y, z0, level);
        // 南边（lz=CS-1）
        level = chunk.getSkyLight(i, y, CS - 1);
        if (level > 1 && this.borderSkyImprovesAt(nFront, i, y, 0, level)) {
          this.skyQ.push(x0 + i, y, z0 + CS - 1, level);
        }
      }
    }
    if (fresh) {
      // 高层（> interiorEnd）本块全是 15，只需检查四条边能否照进邻块的暗区。
      // 角格被两条边各推一次也无妨：重复种子只多一次 BFS 出队，不改变结果。
      for (let y = interiorEnd + 1; y < H; y++) {
        for (let i = 0; i < CS; i++) {
          if (this.borderSkyImprovesAt(nLeft, CS - 1, y, i, 15)) this.skyQ.push(x0, y, z0 + i, 15);
          if (this.borderSkyImprovesAt(nRight, 0, y, i, 15)) this.skyQ.push(x0 + CS - 1, y, z0 + i, 15);
          if (this.borderSkyImprovesAt(nBack, i, y, CS - 1, 15)) this.skyQ.push(x0 + i, y, z0, 15);
          if (this.borderSkyImprovesAt(nFront, i, y, 0, 15)) this.skyQ.push(x0 + i, y, z0 + CS - 1, 15);
        }
      }
    }

    // 4) 邻区块边界种子：让已有光扩散进新区块
    //    只推「确实能提升本块边界格」的源，避免每次初始化都空转 4×80×16 个种子。
    //    用索引循环，少一次数组解构（HORIZ 只有 4 项，热路径上影响不大）
    for (let di = 0; di < HORIZ.length; di++) {
      const dx = HORIZ[di][0];
      const dz = HORIZ[di][1];
      const n = this.world.getChunk(chunk.cx + dx, chunk.cz + dz);
      if (!n || !n.lit) continue;
      for (let i = 0; i < CS; i++) {
        const lx = dx !== 0 ? (dx > 0 ? 0 : CS - 1) : i;
        const lz = dz !== 0 ? (dz > 0 ? 0 : CS - 1) : i;
        // 邻块光源进入本块只可能是这一格
        const tx = dx !== 0 ? (dx > 0 ? CS - 1 : 0) : i;
        const tz = dz !== 0 ? (dz > 0 ? CS - 1 : 0) : i;
        const wx = n.cx * CS + lx;
        const wz = n.cz * CS + lz;
        for (let y = 0; y < H; y++) {
          const sl = n.getSkyLight(lx, y, lz);
          const bl = n.getBlockLight(lx, y, lz);
          // 绝大多数格两者都不高于 1：先合并判空，省去本格方块查询与遮光代价查询
          if (sl <= 1 && bl <= 1) continue;
          const cost = this.opacity(chunk.getBlockId(tx, y, tz));
          if (cost >= 16) continue;
          if (sl > 1 && sl - cost > chunk.getSkyLight(tx, y, tz)) this.skyQ.push(wx, y, wz, sl);
          if (bl > 1 && bl - cost > chunk.getBlockLight(tx, y, tz)) this.blockQ.push(wx, y, wz, bl);
        }
      }
    }

    // 只跑一个时间预算：剩余 BFS 留给组装根的逐帧 pump（world.light.step）。
    // 旧实现在这里 while 排空，等价于同步无界阻塞；带大型洞穴的区块会卡住主线程。
    this.step(this.budgetMs);
    this.flush();
  }

  /** 方块变化后的增量光照更新 */
  /** 单格方块变化后的增量光照更新：播种队列后立即排空，保证交互返回时光照已生效。
   *  初始化与批量改动（initChunk / setBlocks）走分帧，避免无界阻塞。 */
  updateBlock(x: number, y: number, z: number, oldId: BlockId, newId: BlockId) {
    this.queueBlockUpdate(x, y, z, oldId, newId);
    this.settle();
  }

  /**
   * M04：批量方块变更的光照播种（仅入队，不排空）。多格改动（如爆炸）应先
   * 逐格调用 queueBlockUpdate 入队，再统一 drain + flush，避免相邻格的光照
   * 回收与重扩散重复触发完整 BFS。
   */
  queueBlockUpdate(x: number, y: number, z: number, oldId: BlockId, newId: BlockId) {
    const oldDef = this.world.registry.get(oldId);
    const newDef = this.world.registry.get(newId);
    const oldCost = this.opacity(oldId);
    const newCost = this.opacity(newId);

    // 方块光：移除旧光源，或遮挡变强时清掉本格残留光
    if (oldDef.lightEmission > 0 || newCost > oldCost) this.removeLight(false, x, y, z);
    if (newDef.lightEmission > 0) {
      const { cx, cz, lx, lz } = this.cell(x, z);
      const chunk = this.chunkAt(cx, cz);
      if (chunk && chunk.lit) {
        chunk.setBlockLight(lx, y, lz, newDef.lightEmission);
        this.markTouched(chunk.cx, chunk.cz, y);
        this.blockQ.push(x, y, z, newDef.lightEmission);
      }
    }

    // 天空光：判据必须是「竖向衰减」而不是遮光性——空气与树叶/水的 opacity 同为 1，
    // 但列衰减 0 vs 1，若只比 opacity，树叶落进光井时亮度不会下降。
    const oldCol = this.columnCost(oldId);
    const newCol = this.columnCost(newId);
    if (newCol > oldCol) {
      // 变暗：逐格回收「依赖这一格」的旧光。只清本列会漏掉水平扩散出去的格子
      // （封住天窗房间依旧亮堂），只回收起点又会漏掉光井里等亮度的整列梯度。
      this.removeSkyColumn(x, z, y);
      if (newCost < 16) this.refillSkyColumn(x, z, y);
    } else if (newCol < oldCol) {
      this.refillSkyColumn(x, z, y);
    }

    // 非遮挡方块：允许六邻居的光流进来
    if (newCost < 16) this.seedNeighbors(x, y, z);
  }

  // ---------- 内部 ----------

  /** 区块卸载时让单条目缓存失效，避免光照 BFS 继续读写已删除的旧 Chunk */
  invalidate(cx: number, cz: number): void {
    if (cx !== this.cacheCx || cz !== this.cacheCz) return;
    this.cacheCx = NaN;
    this.cacheCz = NaN;
    this.cacheChunk = undefined;
  }

  /** 把区块记入本轮脏集合；连续同区块调用只构造一次 key / 查一次 Set */
  private touchChunk(cx: number, cz: number): void {
    if (cx !== this.touchCx || cz !== this.touchCz) {
      this.touchCx = cx;
      this.touchCz = cz;
      this.touchKey = chunkKey(cx, cz);
      this.touched.add(this.touchKey);
    }
  }

  private markTouched(cx: number, cz: number, y: number): void {
    this.touchChunk(cx, cz);
    if (y < this.touchedY0) this.touchedY0 = y;
    if (y > this.touchedY1) this.touchedY1 = y;
  }

  /** 旧测试存根没有 chunkCoords：保留原来的算术（含 >>4 / &15 语义）。 */
  private cell(x: number, z: number): { cx: number; cz: number; lx: number; lz: number } {
    const coords = this.world.chunkCoords?.(x, z);
    if (coords) return coords;
    return { cx: x >> 4, cz: z >> 4, lx: x & 15, lz: z & 15 };
  }

  private chunkAtCanonical(cx: number, cz: number): Chunk | undefined {
    if (cx === this.cacheCx && cz === this.cacheCz) return this.cacheChunk;
    this.cacheCx = cx;
    this.cacheCz = cz;
    this.cacheChunk = this.world.getChunk(cx, cz);
    return this.cacheChunk;
  }

  private chunkAt(cx: number, cz: number): Chunk | undefined {
    const planet = this.world.planet;
    if (planet?.enabled) {
      cx = planet.wrapChunk(cx);
      cz = planet.wrapChunk(cz);
    }
    return this.chunkAtCanonical(cx, cz);
  }

  /** BFS 传播时的衰减；不透明方块返回 16（不可进入） */
  private opacity(id: BlockId): number {
    if (id === AIR) return 1;
    if (id >= 0 && id < this.costCache.length) {
      const cached = this.costCache[id];
      if (cached !== 255) return cached;
    }
    const def = this.world.registry.get(id);
    // BFS 的 cost 是「每格距离衰减」，任何非实心格（含薄雪层）都按 1 计；
    // 竖直天空光列的「材质吸收」另由 columnCost 处理。
    const cost = def.opaque ? 16 : def.liquid ? 2 : 1;
    if (id >= 0 && id < this.costCache.length) this.costCache[id] = cost;
    return cost;
  }

  /** 天空光直射列的衰减：空气不衰减，光照直通（薄雪层）不吸收，水和树叶衰减 */
  private columnCost(id: BlockId): number {
    if (id === AIR) return 0;
    if (this.world.registry.get(id).lightPass) return 0;
    return this.opacity(id);
  }

  /** 方块 id → lightEmission；与 opacity 同理走 256 项缓存，避免逐格查注册表 */
  private emission(id: BlockId): number {
    if (id === AIR) return 0;
    if (id >= 0 && id < this.emitCache.length) {
      const cached = this.emitCache[id];
      if (cached !== 255) return cached;
    }
    const value = this.world.registry.get(id).lightEmission;
    if (id >= 0 && id < this.emitCache.length) this.emitCache[id] = value;
    return value;
  }

  private isEmitter(id: BlockId, level: number): boolean {
    return this.emission(id) >= level;
  }

  /**
   * 边界种子过滤：外侧格已点亮、可进入且会被 `level` 提升时，才把本格推入队列。
   * 未点亮的区块不参与 BFS（等它初始化时从本块反向播种）。
   * 邻居 chunk 由调用方预先取好，避免每个边界格重复 getChunk。
   */
  private borderSkyImprovesAt(nc: Chunk | undefined, lx: number, y: number, lz: number, level: number): boolean {
    if (!nc || !nc.lit) return false;
    const cost = this.opacity(nc.getBlockId(lx, y, lz));
    if (cost >= 16) return false;
    return level - cost > nc.getSkyLight(lx, y, lz);
  }

  /**
   * BFS 队列推进（sky / block 同构）：逐帧最多跑 maxMs，剩余队列留给下一帧续接。
   * sky 与 block 两套循环此前 90% 相同，唯一差别是取值/写入的空空气坐标均为「本格」。
   */
  private runQueue(sky: boolean, maxMs: number): boolean {
    const q = sky ? this.skyQ : this.blockQ;
    let head = sky ? this.skyHead : this.blockHead;
    const start = performance.now();
    let processed = 0;
    const planet = this.world.planet;
    const planetEnabled = !!planet?.enabled;
    while (head < q.length) {
      const x = q[head++];
      const y = q[head++];
      const z = q[head++];
      const level = q[head++];
      if (y < this.touchedY0) this.touchedY0 = y;
      if (y > this.touchedY1) this.touchedY1 = y;
      if (level <= 1) continue;
      // 热路径内联坐标换算，避免每个 BFS 节点 / 邻居都分配一次 cell 对象
      const wx = planetEnabled && planet ? planet.wrapBlock(x) : x;
      const wz = planetEnabled && planet ? planet.wrapBlock(z) : z;
      const scx = Math.floor(wx / CS);
      const scz = Math.floor(wz / CS);
      const slx = wx - scx * CS;
      const slz = wz - scz * CS;
      const sc = this.chunkAtCanonical(scx, scz);
      if (!sc || !sc.lit) continue;
      const cur = sky ? sc.getSkyLight(slx, y, slz) : sc.getBlockLight(slx, y, slz);
      if (cur < level) continue;
      for (let d = 0; d < DIRS.length; d++) {
        const dir = DIRS[d];
        const nx = x + dir[0];
        const ny = y + dir[1];
        const nz = z + dir[2];
        if (ny < 0 || ny >= H) continue;
        const nwx = planetEnabled && planet ? planet.wrapBlock(nx) : nx;
        const nwz = planetEnabled && planet ? planet.wrapBlock(nz) : nz;
        const ncx = Math.floor(nwx / CS);
        const ncz = Math.floor(nwz / CS);
        const nc = this.chunkAtCanonical(ncx, ncz);
        if (!nc || !nc.lit) continue;
        const nlx = nwx - ncx * CS;
        const nlz = nwz - ncz * CS;
        const cost = this.opacity(nc.getBlockId(nlx, ny, nlz));
        if (cost >= 16) continue;
        const next = level - cost;
        if (next <= 0) continue;
        const prev = sky ? nc.getSkyLight(nlx, ny, nlz) : nc.getBlockLight(nlx, ny, nlz);
        if (next <= prev) continue;
        if (sky) nc.setSkyLight(nlx, ny, nlz, next);
        else nc.setBlockLight(nlx, ny, nlz, next);
        this.markTouched(nc.cx, nc.cz, ny);
        q.push(nx, ny, nz, next);
      }
      // 首个节点后检查一次（预算 0 时仍会及时让出），之后每 32 个节点查一次时钟：
      // performance.now 本身也有成本，逐节点调用在大 BFS 里会占掉可观比例。
      if ((++processed === 1 || (processed & 31) === 0) && performance.now() - start >= maxMs) break;
    }
    if (sky) this.skyHead = head;
    else this.blockHead = head;
    const done = head >= q.length;
    if (done) {
      q.length = 0;
      if (sky) this.skyHead = 0;
      else this.blockHead = 0;
    }
    return done;
  }

  /** 逐帧推进光照 BFS：sky 与 block 各自不超过 maxMs；两队列都空才返回 true。
   *  不能用 `runQueue(true) && runQueue(false)` 短路：sky 未排完时 block 会整帧饿死。 */
  step(maxMs: number): boolean {
    const skyDone = this.runQueue(true, maxMs);
    const blockDone = this.runQueue(false, maxMs);
    return skyDone && blockDone;
  }

  /** 是否还有未处理的光照队列：组装根据此决定是否需要继续逐帧 pump */
  hasPendingWork(): boolean {
    return this.skyHead < this.skyQ.length || this.blockHead < this.blockQ.length;
  }

  /** 同步排空全部光照队列（仅供加载屏 / 测试等可阻塞路径；运行时区块加载走 step） */
  settle(): void {
    while (!this.step(this.budgetMs)) {}
    this.flush();
  }

  /** 标准「移除 + 边界重扩散」 */
  private removeLight(sky: boolean, x: number, y: number, z: number) {
    const start = this.cell(x, z);
    const chunk = this.chunkAt(start.cx, start.cz);
    if (!chunk || !chunk.lit) return;
    const lx = start.lx;
    const lz = start.lz;
    const level = sky ? chunk.getSkyLight(lx, y, lz) : chunk.getBlockLight(lx, y, lz);
    if (level === 0) return;
    if (sky) chunk.setSkyLight(lx, y, lz, 0);
    else chunk.setBlockLight(lx, y, lz, 0);
    this.touchChunk(chunk.cx, chunk.cz);

    const addQ = sky ? this.skyQ : this.blockQ;
    const q = [x, y, z, level];
    let head = 0;
    while (head < q.length) {
      const px = q[head++];
      const py = q[head++];
      const pz = q[head++];
      const pl = q[head++];
      for (let d = 0; d < DIRS.length; d++) {
        const dir = DIRS[d];
        const dx = dir[0];
        const dy = dir[1];
        const dz = dir[2];
        const nx = px + dx;
        const ny = py + dy;
        const nz = pz + dz;
        if (ny < 0 || ny >= H) continue;
        const nc = this.chunkAt(nx >> 4, nz >> 4);
        if (!nc || !nc.lit) continue;
        const nlx = nx & 15;
        const nlz = nz & 15;
        const nl = sky ? nc.getSkyLight(nlx, ny, nlz) : nc.getBlockLight(nlx, ny, nlz);
        if (nl === 0) continue;
        if (nl < pl && !this.isEmitter(nc.getBlockId(nlx, ny, nlz), nl)) {
          if (sky) nc.setSkyLight(nlx, ny, nlz, 0);
          else nc.setBlockLight(nlx, ny, nlz, 0);
          this.markTouched(nc.cx, nc.cz, ny);
          q.push(nx, ny, nz, nl);
        } else {
          // 独立光源或更亮的边界：稍后从这里重新扩散
          addQ.push(nx, ny, nz, nl);
        }
      }
    }
  }

  /**
   * 遮挡变强时沿列回收天空光。
   *
   * v1.3.2 性能修复：旧实现沿列逐格调用 removeLight，每一格都可能重新遍历同一条
   * 水平依赖链（洞穴/悬崖上方放置方块时是平方级开销，实测可卡住数秒到一分钟）。
   * 现在先把整列清零、把所有列格子作为「多源移除队列」一次性 BFS，受影响格只处理一次。
   */
  private removeSkyColumn(x: number, z: number, fromY: number) {
    const chunk = this.chunkAt(x >> 4, z >> 4);
    if (!chunk || !chunk.lit) return;
    const lx = x & 15;
    const lz = z & 15;
    const q: number[] = [];
    for (let y = fromY; y >= 0; y--) {
      const level = chunk.getSkyLight(lx, y, lz);
      if (level === 0) break;
      chunk.setSkyLight(lx, y, lz, 0);
      this.touchChunk(chunk.cx, chunk.cz);
      q.push(x, y, z, level);
    }
    let head = 0;
    while (head < q.length) {
      const px = q[head++];
      const py = q[head++];
      const pz = q[head++];
      const pl = q[head++];
      for (let d = 0; d < DIRS.length; d++) {
        const dir = DIRS[d];
        const dx = dir[0];
        const dy = dir[1];
        const dz = dir[2];
        const nx = px + dx;
        const ny = py + dy;
        const nz = pz + dz;
        if (ny < 0 || ny >= H) continue;
        const nc = this.chunkAt(nx >> 4, nz >> 4);
        if (!nc || !nc.lit) continue;
        const nlx = nx & 15;
        const nlz = nz & 15;
        const nl = nc.getSkyLight(nlx, ny, nlz);
        if (nl === 0) continue;
        if (nl < pl && !this.isEmitter(nc.getBlockId(nlx, ny, nlz), nl)) {
          nc.setSkyLight(nlx, ny, nlz, 0);
          this.markTouched(nc.cx, nc.cz, ny);
          q.push(nx, ny, nz, nl);
        } else {
          // 独立光源或更亮的边界：稍后从这里重新扩散
          this.skyQ.push(nx, ny, nz, nl);
        }
      }
    }
  }

  /** 移除遮挡后：按列重新填入天空光，并作为水平扩散种子 */
  private refillSkyColumn(x: number, z: number, fromY: number) {
    const chunk = this.chunkAt(x >> 4, z >> 4);
    if (!chunk || !chunk.lit) return;
    const lx = x & 15;
    const lz = z & 15;
    let level = fromY + 1 >= H ? 15 : chunk.getSkyLight(lx, fromY + 1, lz);
    if (level === 0) return;
    for (let y = fromY; y >= 0; y--) {
      const cost = this.columnCost(chunk.getBlockId(lx, y, lz));
      if (cost >= 16) break;
      level -= cost;
      if (level <= 0) break;
      if (chunk.getSkyLight(lx, y, lz) < level) {
        chunk.setSkyLight(lx, y, lz, level);
        this.markTouched(chunk.cx, chunk.cz, y);
        this.skyQ.push(x, y, z, level);
      }
    }
  }

  private seedNeighbors(x: number, y: number, z: number) {
    for (let d = 0; d < DIRS.length; d++) {
      const dir = DIRS[d];
      const dx = dir[0];
      const dy = dir[1];
      const dz = dir[2];
      const nx = x + dx;
      const ny = y + dy;
      const nz = z + dz;
      if (ny < 0 || ny >= H) continue;
      const nc = this.chunkAt(nx >> 4, nz >> 4);
      if (!nc || !nc.lit) continue;
      const sl = nc.getSkyLight(nx & 15, ny, nz & 15);
      if (sl > 1) this.skyQ.push(nx, ny, nz, sl);
      const bl = nc.getBlockLight(nx & 15, ny, nz & 15);
      if (bl > 1) this.blockQ.push(nx, ny, nz, bl);
    }
  }

  flush() {
    if (this.touched.size === 0) return;
    // 只标脏本轮实际改动覆盖到的 section。没有 y 记录（例如只做了区块初始化）时
    // 退回整列，保证不会漏刷。直接写 world.dirty，便于光照引擎跑在轻量 stub 上。
    const hasRange = this.touchedY1 >= this.touchedY0;
    const sy0 = hasRange ? sectionOfY(this.touchedY0) : 0;
    const sy1 = hasRange ? sectionOfY(this.touchedY1) : SECTIONS - 1;
    for (const key of this.touched) {
      const [cx, cz] = parseChunkKey(key);
      for (let sy = sy0; sy <= sy1; sy++) this.world.dirty.add(sectionKey(cx, sy, cz));
    }
    this.touched.clear();
    // touched 清空后 touchChunk 的「连续同区块」缓存也必须失效，
    // 否则同一区块在下一轮会被误判为已加入而漏标脏。
    this.touchCx = NaN;
    this.touchCz = NaN;
    this.touchedY0 = WORLD_HEIGHT;
    this.touchedY1 = -1;
  }
}
