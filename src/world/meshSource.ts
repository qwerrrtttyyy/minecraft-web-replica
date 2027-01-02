import { SNOW_LAYER } from '../core/tuning';
import { CHUNK_SIZE, SECTION_HEIGHT, WORLD_HEIGHT } from '../core/types';
import type { TextureAtlas } from '../gfx/atlas';
import { GRASS_OVERLAY_TILE } from './adjacency';
import type { BlockRegistry, BlockShape } from './blocks';
import {
  AIR_MESH_DEF,
  type MeshBlockDef,
  type MeshConfig,
  type MeshSnapshot,
  type MeshSource,
  type SnapshotBuffers,
  type UVRect,
  ZERO_UV,
} from './meshTypes';
import type { Chunk, World } from './world';

/**
 * 主线程侧：把活对象（World / TextureAtlas / BlockRegistry）投影为可序列化的
 * MeshConfig + MeshSnapshot。Worker 侧只需 SnapshotMeshSource（见 snapshotSource.ts）。
 */

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;
const W = CS + 2;

export const toMeshDef = (d: {
  id: number;
  name: string;
  shape: BlockShape;
  opaque: boolean;
  cullSame?: boolean;
  liquid: boolean;
  transparentPass: boolean;
  lightEmission: number;
  tiles: { top: string; bottom: string; side: string };
  tint?: boolean;
  seasonal?: boolean;
  crossHeight?: number;
  hanging?: boolean;
  layerLevel?: number;
  fluidLevel?: number;
}): MeshBlockDef => ({
  id: d.id,
  name: d.name,
  shape: d.shape,
  opaque: d.opaque,
  cullSame: d.cullSame ?? false,
  liquid: d.liquid,
  transparentPass: d.transparentPass,
  lightEmission: d.lightEmission,
  tiles: { top: d.tiles.top, bottom: d.tiles.bottom, side: d.tiles.side },
  tint: d.tint ?? false,
  seasonal: d.seasonal ?? false,
  crossHeight: d.crossHeight ?? 1,
  hanging: d.hanging ?? false,
  // P5-13：层级变体几何高度 = layerLevel * heightStep；缺省按基础 1 层处理。
  layerHeight: d.layerLevel ? d.layerLevel * SNOW_LAYER.heightStep : SNOW_LAYER.heightStep,
  fluidLevel: d.fluidLevel ?? 0,
});

/** 构建低频配置。revision 由调用方维护，方块/纹理注册变化时必须重建。 */
export function buildMeshConfig(
  registry: BlockRegistry,
  atlas: TextureAtlas,
  greedy: boolean,
  revision: number,
  mergeEmissive = true,
): MeshConfig {
  const defs: (MeshBlockDef | null)[] = [null];
  for (const d of registry.all()) {
    const m = toMeshDef(d);
    while (defs.length <= m.id) defs.push(null);
    defs[m.id] = m;
  }
  const uv: Record<string, UVRect> = { '': ZERO_UV };
  const addTile = (name: string) => {
    if (!name || uv[name]) return;
    const [u0, v0, u1, v1] = atlas.uv(name);
    uv[name] = [u0, v0, u1 - u0, v1 - v0];
  };
  for (const d of defs) {
    if (!d) continue;
    addTile(d.tiles.top);
    addTile(d.tiles.bottom);
    addTile(d.tiles.side);
  }
  // P4-F：草侧 overlay 是固定 tile（UV 走 shader uniform），配置里有才写族 1；
  // 旧配置 / 缺图时 mesher 不写该族，画面退回现行 grass_side。
  if (atlas.hasTile?.(GRASS_OVERLAY_TILE)) addTile(GRASS_OVERLAY_TILE);
  return {
    defs,
    uv,
    bedrockId: registry.byNameGet('bedrock')?.id ?? 3,
    greedy,
    mergeEmissive,
    revision,
  };
}

/**
 * 提取一个区块及其 1 格 halo 的方块数据。
 * 网格化最远只会访问 lx/lz ∈ [-1, CS]（面剔除 + 逐顶点 AO），
 * y ∈ [-1, H] 由 MeshSource 直接返回基岩/空气，无需额外数据。
 *
 * 热路径优化：中心 16×16 按 y 行整段拷贝，halo 直接读 8 个邻居的 data，
 * 不再逐格走 world.getBlock 的字符串 key 查找。
 */
/** 3×3 邻居暂存数组：buildMeshSnapshot 在主线程同步串行调用（唯一调用方 chunkManager），复用免每派发一次分配 */
const NB_BUF: (Chunk | null)[] = new Array(9).fill(null);

export function buildMeshSnapshot(world: World, cx: number, cz: number, sy = 0, reuse?: SnapshotBuffers): MeshSnapshot {
  // 只序列化当前 section 的 16 层 + 上下各 1 格 halo = 18 层，
  // 分配量从整列 76KB 降到 23KB，网格化也只遍历自己那一段。
  const y0 = sy * SECTION_HEIGHT - 1;
  const SH = SECTION_HEIGHT + 2;
  const size = W * SH * W;
  // 池化复用：调用方交回上一轮 Worker 用过的同一批内存，稳态零分配
  // data 是 16 位方块 id（每格 2 字节），sky / block 仍是 0~15 的字节
  const data = reuse?.data ?? new Uint16Array(size);
  const sky = reuse?.sky ?? new Uint8Array(size);
  const block = reuse?.block ?? new Uint8Array(size);
  if (reuse) {
    data.fill(0);
    sky.fill(15);
    block.fill(0);
  } else {
    // 未生成邻居按露天处理（与 World.getSkyLight 一致），避免世界边缘发黑
    sky.fill(15);
  }
  const chunk = world.getChunk(cx, cz);

  // 3×3 邻居一次取齐；缺失 / 未生成的区块在快照里保持 0（等价于 getBlock 返回空气）
  const nb = NB_BUF;
  nb.fill(null);
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = world.getChunk(cx + dx, cz + dz);
      nb[(dz + 1) * 3 + (dx + 1)] = c && c.generated ? c : null;
    }
  }

  // 9 格全在且已生成时 known 恒为全 1：传 null 让 Worker 走「全已知」路径，
  // 省掉一次 5.8KB 分配与每行 fill（派发是移动场景的 GC 与尾延迟来源之一）。
  const allKnown = !!chunk && chunk.generated && nb.every((c) => c !== null);
  const known: Uint8Array | null = allKnown ? null : new Uint8Array(W * SH * W);

  // data 走 16 位、光照走 8 位：两者索引公式相同但元素宽度不同，dst / src 用联合类型
  const copy = (dst: Uint8Array | Uint16Array, arr: (c: Chunk) => Uint8Array | Uint16Array, trackKnown = false) => {
    // 只在写 data 时同步记录来源可信度；缺失邻居保持 0，不被当作已知空气
    const mark = (i: number) => {
      if (known && trackKnown) known[i] = 1;
    };
    // 中心区：每行 16 字节连续
    if (chunk) {
      const src = arr(chunk);
      const centerKnown = chunk.generated;
      for (let iy = 0; iy < SH; iy++) {
        const wy = y0 + iy;
        if (wy < 0 || wy >= H) continue;
        const srcRow = wy * CS * CS;
        for (let lz = 0; lz < CS; lz++) {
          const s = srcRow + lz * CS;
          const d = (iy * W + lz + 1) * W + 1;
          dst.set(src.subarray(s, s + CS), d);
          if (known && trackKnown && centerKnown) known.fill(1, d, d + CS);
        }
      }
    }

    const north = nb[0] && arr(nb[0]);
    const northMid = nb[1] && arr(nb[1]);
    const northE = nb[2] && arr(nb[2]);
    const midW = nb[3] && arr(nb[3]);
    const midE = nb[5] && arr(nb[5]);
    const south = nb[6] && arr(nb[6]);
    const southMid = nb[7] && arr(nb[7]);
    const southE = nb[8] && arr(nb[8]);

    for (let iy = 0; iy < SH; iy++) {
      const wy = y0 + iy;
      if (wy < 0 || wy >= H) continue; // 世界外整层保持默认（data 0 / sky 15）
      const yRow = wy * CS * CS;
      const dRow = iy * W * W;
      // 北 / 南整行（左邻 1 格 + 中邻 16 格 + 右邻 1 格）
      const nBase = dRow;
      const sBase = dRow + (CS + 1) * W;
      // 邻居行：北侧 local z = CS-1，南侧 local z = 0
      const nRow = yRow + (CS - 1) * CS;
      const sRow = yRow;
      if (north) {
        dst[nBase] = north[nRow + CS - 1];
        mark(nBase);
      }
      if (northMid) {
        dst.set(northMid.subarray(nRow, nRow + CS), nBase + 1);
        if (known && trackKnown) known.fill(1, nBase + 1, nBase + 1 + CS);
      }
      if (northE) {
        dst[nBase + CS + 1] = northE[nRow];
        mark(nBase + CS + 1);
      }
      if (south) {
        dst[sBase] = south[sRow + CS - 1];
        mark(sBase);
      }
      if (southMid) {
        dst.set(southMid.subarray(sRow, sRow + CS), sBase + 1);
        if (known && trackKnown) known.fill(1, sBase + 1, sBase + 1 + CS);
      }
      if (southE) {
        dst[sBase + CS + 1] = southE[sRow];
        mark(sBase + CS + 1);
      }

      // 西 / 东两列
      for (let lz = 0; lz < CS; lz++) {
        const d = dRow + (lz + 1) * W;
        const s = yRow + lz * CS;
        if (midW) {
          dst[d] = midW[s + CS - 1];
          mark(d);
        }
        if (midE) {
          dst[d + CS + 1] = midE[s];
          mark(d + CS + 1);
        }
      }
    }
  };

  copy(data, (c) => c.data, true);
  copy(sky, (c) => c.sky);
  copy(block, (c) => c.block);

  // 每列群系气候（温度 / 湿度 各 8 位）：mesher 把它打进植被顶点的 aClimate。
  // 生成器没有 columnInfo 能力（自定义生成器）时保持 null，由 mesher 回退中性气候。
  const columnInfo = world.generator.columnInfo ? world.generator.columnInfo.bind(world.generator) : null;
  let climate: Uint8Array | null = null;
  if (columnInfo) {
    climate = reuse?.climate ?? new Uint8Array(W * W * 2);
    for (let lz = -1; lz <= CS; lz++) {
      for (let lx = -1; lx <= CS; lx++) {
        const info = columnInfo(cx * CS + lx, cz * CS + lz);
        const t = Math.min(1, Math.max(0, info.temperature));
        const h = Math.min(1, Math.max(0, info.humidity));
        const i = ((lz + 1) * W + (lx + 1)) * 2;
        climate[i] = Math.round(t * 255);
        climate[i + 1] = Math.round(h * 255);
      }
    }
  }
  return { cx, cz, y0, data, sky, block, known, climate };
}

/** 主线程同步路径（Worker 不可用时的降级，也用于基准对照） */
export class WorldMeshSource implements MeshSource {
  constructor(
    private world: World,
    private x0: number,
    private z0: number,
    private config: MeshConfig,
  ) {}

  getId(lx: number, y: number, lz: number): number {
    return this.world.getBlock(this.x0 + lx, y, this.z0 + lz);
  }

  def(id: number): MeshBlockDef {
    return this.config.defs[id] ?? AIR_MESH_DEF;
  }

  isOpaque(id: number): boolean {
    return this.def(id).opaque;
  }

  getSkyLight(lx: number, y: number, lz: number): number {
    return this.world.getSkyLight(this.x0 + lx, y, this.z0 + lz);
  }

  getBlockLight(lx: number, y: number, lz: number): number {
    return this.world.getBlockLight(this.x0 + lx, y, this.z0 + lz);
  }

  /**
   * 群系气候直接问生成器的 columnInfo（与快照路径同一真源）；
   * 自定义生成器无此能力时返回 null，mesher 回退中性气候。
   */
  getClimate(lx: number, _y: number, lz: number): readonly [number, number] | null {
    const info = this.world.generator.columnInfo?.(this.x0 + lx, this.z0 + lz);
    return info ? [info.temperature, info.humidity] : null;
  }

  /**
   * N4：活世界侧同样要区分「未生成区块的空气占位」与真实空气。
   * 快照路径按 known 位图判断；这里用区块是否 generated 判断，
   * 保证 worker 失败回退主线程时液体面几何与 worker 路径一致。
   */
  isKnown(lx: number, y: number, lz: number): boolean {
    if (y < 0 || y >= H) return true;
    const cx = Math.floor((this.x0 + lx) / CS);
    const cz = Math.floor((this.z0 + lz) / CS);
    return this.world.getChunk(cx, cz)?.generated === true;
  }

  uv(tile: string): UVRect {
    return this.config.uv[tile] ?? ZERO_UV;
  }

  get greedy(): boolean {
    return this.config.greedy;
  }

  get mergeEmissive(): boolean {
    return this.config.mergeEmissive;
  }
}
