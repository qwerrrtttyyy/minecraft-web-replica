import { CHUNK_SIZE, WORLD_HEIGHT } from '../core/types';

/**
 * 光照初始化中**与邻居无关**的部分（纯函数，主线程与生成 Worker 共用一份实现）。
 *
 * 拆的是 `LightEngine.initChunk` 的前三步：
 *   1. 天空光列（自上而下按列衰减，只看本列方块）；
 *   2. 列内天空光种子（影子边界；不含「能否照进邻块」的边界判定）；
 *   3. 方块光种子（lightEmission > 0 的格子，值直接写进方块光缓冲）。
 *
 * 留在主线程的是：区块四条边的天空光种子、邻块的边界种子、以及 BFS 扩散本身
 * ——那三步都要读邻居区块，Worker 里拿不到。
 *
 * 之所以能整块搬走：这三步只依赖本列 `data` 与两张按 id 索引的表（遮光代价 / 发光强度）。
 */

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;

/** 光照计算需要的方块属性表，按方块 id 索引（长度 65536，未注册 id 按空气处理） */
export interface LightTables {
  /** 竖直列材质吸收：空气 / 光照直通 0、不透明 16、液体 2、其余 1（BFS 距离衰减另见 LightEngine.opacity） */
  opacity: Uint8Array;
  /** 发光强度 0~15 */
  emit: Uint8Array;
}

/** 列内光照结果：三张表 + 三个扫描上界，供主线程接着做边界种子 */
export interface ColumnLightPre {
  /** 天空光（整列，未点亮的格子保持 0） */
  sky: Uint8Array;
  /** 方块光（只写入光源格，其余交给 BFS） */
  block: Uint8Array;
  /** 列内天空光种子：x,y,z,level 四元组（世界坐标） */
  skySeeds: Int32Array;
  /** 方块光种子：x,y,z,level 四元组（世界坐标） */
  blockSeeds: Int32Array;
  /** 最低点亮层（列内种子扫描下界） */
  minLitY: number;
  /** 最高遮挡层（-1 = 无遮挡） */
  maxRoof: number;
  /** 最高「竖向衰减」层（-1 = 无衰减） */
  maxAttenY: number;
}

/** 按注册表构建两张表；只在配置变化时重建一次 */
export function buildLightTables(
  defs: Iterable<{ id: number; opaque: boolean; liquid: boolean; lightEmission: number; lightPass?: boolean }>,
): LightTables {
  // 未注册 id 走 registry.get 的默认值（空气）：遮光 1、不发光
  const opacity = new Uint8Array(65536).fill(1);
  const emit = new Uint8Array(65536);
  for (const d of defs) {
    if (d.id < 0 || d.id > 65535) continue;
    opacity[d.id] = d.lightPass ? 0 : d.opaque ? 16 : d.liquid ? 2 : 1;
    emit[d.id] = d.lightEmission;
  }
  opacity[0] = 1;
  emit[0] = 0;
  return { opacity, emit };
}

/**
 * 计算一列的天空光 + 方块光种子。数值语义与 `LightEngine.initChunk` 完全一致：
 * 同样的列扫描步进（i = (y*CS + lz)*CS + lx，y 递减用减法步进）、同样的衰减与种子判据。
 *
 * `fresh` = 全新区块（运行时唯一路径）。对已点亮区块重新初始化时传 false：
 * 种子扫描按完整 y 范围（与旧实现一致），且调用方要用 `loadLight(..., preserve=true)`
 * 保留本次没重算的旧光照。
 */
export function initColumnLight(
  data: Uint16Array,
  cx: number,
  cz: number,
  tables: LightTables,
  fresh = true,
  reuse?: { sky: Uint8Array; block: Uint8Array },
): ColumnLightPre {
  const size = CS * CS * H;
  // 复用缓冲只在尺寸正确时采用：尺寸不符（调用方共用一份 scratch 但高度变了）就新建
  const reuseOk = !!reuse && reuse.sky.length === size && reuse.block.length === size;
  const sky = reuseOk && reuse ? reuse.sky : new Uint8Array(size);
  const block = reuseOk && reuse ? reuse.block : new Uint8Array(size);
  sky.fill(0);
  block.fill(0);
  const opacity = tables.opacity;
  const emit = tables.emit;

  // 1) 天空光列：按 y 外层自上而下扫描，数据访问连续（按列内层跨步 256 会反复换缓存行）
  let minLitY = H;
  let maxRoof = -1;
  let maxAttenY = -1;
  const layer = CS * CS;
  const colCount = CS * CS;
  const level = new Uint8Array(colCount).fill(15);
  const active = new Uint8Array(colCount).fill(1);
  const attenuated = new Uint8Array(colCount);
  const lowest = new Int16Array(colCount).fill(H);
  let activeCount = colCount;
  for (let y = H - 1; y >= 0 && activeCount > 0; y--) {
    const base = y * layer;
    for (let k = 0; k < colCount; k++) {
      if (!active[k]) continue;
      const i = base + k;
      const id = data[i];
      const cost = id === 0 ? 0 : opacity[id];
      if (cost >= 16) {
        if (y > maxRoof) maxRoof = y;
        active[k] = 0;
        activeCount--;
        continue;
      }
      const next = level[k] - cost;
      if (next <= 0) {
        active[k] = 0;
        activeCount--;
        continue;
      }
      level[k] = next;
      if (!attenuated[k] && next < 15) {
        attenuated[k] = 1;
        if (y > maxAttenY) maxAttenY = y;
      }
      sky[i] = next;
      lowest[k] = y;
    }
  }
  for (let k = 0; k < colCount; k++) {
    if (lowest[k] < minLitY) minLitY = lowest[k];
  }

  // 2) 列内天空光种子：只把影子边界放进队列。
  //    区块四条边的种子要用邻居的已点亮数据判断，留给主线程（这里只算列内可判定的部分）。
  const skySeeds: number[] = [];
  const x0 = cx * CS;
  const z0 = cz * CS;
  const interiorEnd = fresh ? Math.min(H - 1, Math.max(maxAttenY, maxRoof) + 1) : H - 1;
  for (let y = fresh ? minLitY : 0; y <= interiorEnd; y++) {
    for (let lz = 0; lz < CS; lz++) {
      const row = (y * CS + lz) * CS;
      for (let lx = 0; lx < CS; lx++) {
        const i = row + lx;
        const level = sky[i];
        if (level <= 1) continue;
        const left = lx > 0 ? sky[i - 1] : 16;
        const right = lx < CS - 1 ? sky[i + 1] : 16;
        const back = lz > 0 ? sky[i - CS] : 16;
        const front = lz < CS - 1 ? sky[i + CS] : 16;
        const below = y > 0 ? sky[i - layer] : 16;
        let seed = left < level - 1 || right < level - 1 || back < level - 1 || front < level - 1 || below < level - 1;
        if (seed) {
          // 更暗但不透光的邻居推入队列也会被 BFS 的 opacity>=16 丢弃，这里提前跳过
          seed =
            (below < level - 1 && y > 0 && opacity[data[i - layer]] < 16) ||
            (left < level - 1 && lx > 0 && opacity[data[i - 1]] < 16) ||
            (right < level - 1 && lx < CS - 1 && opacity[data[i + 1]] < 16) ||
            (back < level - 1 && lz > 0 && opacity[data[i - CS]] < 16) ||
            (front < level - 1 && lz < CS - 1 && opacity[data[i + CS]] < 16);
        }
        if (seed) skySeeds.push(x0 + lx, y, z0 + lz, level);
      }
    }
  }

  // 3) 方块光种子：平铺遍历整列，绝大多数格子是空气，先比 0 即可跳过
  const blockSeeds: number[] = [];
  for (let i = 0; i < size; i++) {
    const id = data[i];
    if (id === 0) continue;
    const emission = emit[id];
    if (emission > 0) {
      block[i] = emission;
      blockSeeds.push(x0 + (i & 15), i >> 8, z0 + ((i >> 4) & 15), emission);
    }
  }

  return {
    sky,
    block,
    skySeeds: Int32Array.from(skySeeds),
    blockSeeds: Int32Array.from(blockSeeds),
    minLitY,
    maxRoof,
    maxAttenY,
  };
}
