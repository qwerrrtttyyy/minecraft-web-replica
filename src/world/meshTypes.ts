import type { BlockId } from '../core/types';
import type { TerrainOptions } from './generator';
import type { ColumnLightPre, LightTables } from './lightColumn';

/**
 * 网格数据契约（主线程 / Worker 共享）。
 *
 * v1.2.0 的 meshChunk 直接依赖 World + TextureAtlas + BlockRegistry 三个活对象，
 * 无法跨线程传递。这里把「网格化真正需要的能力」收敛成 MeshSource 接口，
 * 并用一份纯数据 MeshConfig + MeshSnapshot 表达它，使得同一份 mesher 算法
 * 既能在主线程同步跑（降级路径），也能在 Worker 里跑（默认路径）。
 */

/** 图集 tile 区域：u0, v0, du, dv（du/dv 为宽高，不是终点坐标） */
export type UVRect = [number, number, number, number];

/** 网格化所需的方块属性（BlockDefinition 的渲染子集） */
export interface MeshBlockDef {
  id: BlockId;
  name: string;
  shape: 'cube' | 'cross' | 'slab' | 'candle' | 'layer';
  opaque: boolean;
  cullSame: boolean;
  liquid: boolean;
  transparentPass: boolean;
  lightEmission: number;
  tiles: { top: string; bottom: string; side: string };
  /** 群系染色（草 / 叶 / 藤蔓）：灰度纹理，shader 按世界坐标噪声乘群系色 */
  tint: boolean;
  /** 季相落叶树（仅 tint=true 时有意义）：shader 按季节权重上色 / 冬季挂雪 */
  seasonal?: boolean;
  /** 十字面植物的可视高度（0~1，默认 1）：只影响几何，不改变碰撞 */
  crossHeight: number;
  /** 倒挂十字面植物（钟乳石 / 滴藤）：几何从格顶向下悬垂 */
  hanging?: boolean;
  /**
   * 薄雪层几何高度（0~1，默认 0.125）：P5-13 层级堆叠按 layerLevel * heightStep 放大，
   * 8 层 = 整块高。非 layer 形状为 0（不使用）。
   */
  layerHeight: number;
  /** 流水等级（0 = 水源，1..7 = 流水等级；缺省 0）：决定液面高度与阶梯侧面补面 */
  fluidLevel?: number;
}

/**
 * 液面相对格底的高度（v1.6.14）：水源恒为 1 - 0.12 = 0.88（与既有视觉完全一致），
 * 流水 L∈1..7 按 `0.88 * (8 - L) / 8` 递减（L1=0.77 … L7=0.11，最低仍高于格底 0.11）。
 */
export function waterSurfaceY(def: MeshBlockDef): number {
  const level = def.fluidLevel ?? 0;
  if (!def.liquid || level <= 0) return 1 - 0.12;
  return (0.88 * (8 - level)) / 8;
}

export const AIR_MESH_DEF: MeshBlockDef = {
  id: 0,
  name: 'air',
  shape: 'cube',
  opaque: false,
  cullSame: false,
  liquid: false,
  transparentPass: false,
  lightEmission: 0,
  tiles: { top: '', bottom: '', side: '' },
  tint: false,
  crossHeight: 1,
  hanging: false,
  layerHeight: 0,
  fluidLevel: 0,
};

export const ZERO_UV: UVRect = [0, 0, 0, 0];

/**
 * 低频配置：注册表元数据 + 图集 UV 表。
 * 只在方块/纹理注册变化时重发，不随每个网格任务传输。
 */
export interface MeshConfig {
  /** id -> 定义；空洞为 air */
  defs: (MeshBlockDef | null)[];
  /** tileName -> uv 区域 */
  uv: Record<string, UVRect>;
  bedrockId: BlockId;
  /** 是否启用 Greedy Meshing（对照基准可关闭） */
  greedy: boolean;
  /**
   * 自发光是否并入不透明通道（aTint=2）。
   * false = 保留独立的 emissive 通道，仅作为实验对照（?emerge=0），默认 true。
   */
  mergeEmissive: boolean;
  /** 配置版本，用于诊断与缓存失效 */
  revision: number;
}

/** mesher 唯一的数据访问入口。坐标均为区块局部坐标，lx/lz ∈ [-1, CS] */
export interface MeshSource {
  getId(lx: number, y: number, lz: number): BlockId;
  def(id: BlockId): MeshBlockDef;
  isOpaque(id: BlockId): boolean;
  /** 天空光 0~15（未加载区块按露天返回 15） */
  getSkyLight(lx: number, y: number, lz: number): number;
  /** 方块光 0~15 */
  getBlockLight(lx: number, y: number, lz: number): number;
  /**
   * 该坐标的数据来源是否可信（可选，缺省视为 true）。
   * 液体面在邻居来源未知时保守不生成，避免 halo 缺失被当作空气而产生虚假水面。
   */
  isKnown?(lx: number, y: number, lz: number): boolean;
  /**
   * 群系气候（温度, 湿度，各 0~1）：只被 aTint=1 的植被顶点读取。
   * 可选能力，缺省 / 返回 null 时 mesher 用中性气候（色图中心绿）兜底。
   */
  getClimate?(lx: number, y: number, lz: number): readonly [number, number] | null;
  uv(tile: string): UVRect;
  readonly greedy: boolean;
  /** 自发光是否并入不透明通道（与 MeshConfig.mergeEmissive 同步） */
  readonly mergeEmissive: boolean;
}

/** 单区块方块数据快照：1 格 halo，索引 ((y*W + lz+1)*W + lx+1)，W = CS+2 */
/**
 * 可复用的快照缓冲（主线程池化用）。
 * `data` 是 16 位方块 id，`sky` / `block` 是 0~15 的光照等级，因此元素宽度不同。
 */
export interface SnapshotBuffers {
  data: Uint16Array;
  sky: Uint8Array;
  block: Uint8Array;
  /** 可选：每列群系气候打包字节（2 字节/列，布局同快照 halo），随池化复用 */
  climate?: Uint8Array;
}

export interface MeshSnapshot {
  cx: number;
  cz: number;
  /** 快照覆盖的第一个世界 y（= sy*16 - 1，上下各 1 格 halo） */
  y0: number;
  /** 16 位方块 id（元素宽度 2 字节，与 Chunk.data 一致） */
  data: Uint16Array;
  sky: Uint8Array;
  block: Uint8Array;
  /**
   * 1 = 该 halo 格来自真实已生成区块；0 = 邻居缺失，data 里的 0 只是空气占位。
   * 与 data 同尺寸同索引。null = 全部 halo 格均来自真实区块（等价于全 1），
   * SnapshotMeshSource 按全已知处理；旧调用方缺此字段时同样按全已知兼容。
   */
  known: Uint8Array | null;
  /**
   * 每列群系气候：W×W 列 × 2 字节（温度, 湿度 各 0~255），索引 ((lz+1)*W + lx+1)*2。
   * null = 生成器无 columnInfo 能力 / 旧快照，SnapshotMeshSource 按中性气候兜底。
   */
  climate?: Uint8Array | null;
}

/**
 * 收集期的几何数组：普通 number[]（逐面收集）或预分配 typed array（去 GC 路径）。
 * 两者都能被 packMesh 直接消费；typed array 的多余容量由 GeoArrays.used 标出。
 * adj 是唯一例外：掩码只有 8 位有效信息，直接按字节收集 / 打包。
 */
export type GeoArray = number[] | Float32Array | Uint32Array | Uint8Array;

/**
 * 收集期的动态数组几何（顶点打包后的布局，每顶点 13 个 float + 1 字节邻接掩码）：
 * position(3) + uv(2) + shade(1) + light(2) + tile(2) + flags(1) + climate(1) + sway(1)
 * = 52 字节，另加 1 字节邻接掩码（低 4 位四边同类相邻，高 4 位族选择子）。
 * 旧布局每顶点 15 个 float（60 字节），其中 color 三分量同值、tile 的 du/dv 全图集一致，
 * 纯冗余 —— 详见 docs/EXPERIMENTS.md 实验 E1。
 */
export interface GeoArrays {
  positions: GeoArray;
  /** 局部 UV：普通面 0..1，合并面 0..w / 0..h（shader 内 fract 平铺） */
  uvs: GeoArray;
  /** 每顶点明暗（面定向 × AO，0~1）：RGB 三通道同值，只需 1 个分量 */
  shade: GeoArray;
  /** 每顶点天空光 / 方块光（0~1），shader 据此叠加昼夜与方块光源 */
  lights: GeoArray;
  /** 每顶点图集 tile 起点 u0,v0；tile 尺寸全图集一致，走 shader uniform */
  tile: GeoArray;
  /** 每顶点开关：0 普通、1 群系染色、2 自发光（不受光照与染色影响） */
  tints: GeoArray;
  /**
   * 每顶点群系气候打包值（0..65535 = 8 位温度 << 8 | 8 位湿度）。
   * 只有 aTint=1 的植被顶点会读到；其余写中性值占位（带宽换属性对齐，见 ARC-011）。
   */
  climate: GeoArray;
  /** 每顶点风摆权重（0~1）：普通方块为 0，十字面植物由底部 0 渐变到顶部（= 植物高度） */
  sways: GeoArray;
  /**
   * 每顶点邻接掩码（可选，缺省视为全 0）：低 4 位 = 所在面四边的同类邻居位，
   * 高 4 位 = 族选择子（0 通用边邻接，见 adjacency.ts）。阶段一只有玻璃写非零值。
   */
  adj?: GeoArray;
  indices: number[] | Uint32Array;
  /**
   * 预分配 typed array 时各分量的「已写入元素数」。
   * typed array 的 length 等于容量（可能远大于实际写入数），必须靠 used 才知道
   * 哪些元素是真实几何；未声明的分量按整个数组打包。
   * 普通 number[] 的 length 即已写入数，不需要填写 used（填了也忽略）。
   */
  used?: {
    positions?: number;
    uvs?: number;
    shade?: number;
    lights?: number;
    tile?: number;
    tints?: number;
    climate?: number;
    sways?: number;
    adj?: number;
    indices?: number;
  };
}

/**
 * 收集期专用的窄类型：所有分量仍是普通 number[]，因此可 .push。
 * 结构上可从 MutableGeoArrays 赋值给 GeoArrays；packMesh 接受更宽的 GeoArrays。
 */
export type MutableGeoArrays = {
  [K in Exclude<keyof GeoArrays, 'used'>]: number[];
};

export interface ChunkMeshData {
  opaque: GeoArrays | null;
  /** 仅 mergeEmissive=false 时才有内容（实验对照） */
  emissive: GeoArrays | null;
  transparent: GeoArrays | null;
  water: GeoArrays | null;
}

/** 同上：meshChunk 内部收集时四通道都是 MutableGeoArrays，返回时按 ChunkMeshData 兼容 */
export type MutableChunkMeshData = {
  [K in keyof ChunkMeshData]: MutableGeoArrays | null;
};

/** 可转移的紧凑几何（Worker 回传 / 主线程同步路径统一使用） */
export interface PackedGeo {
  positions: Float32Array;
  uvs: Float32Array;
  shade: Float32Array;
  lights: Float32Array;
  tile: Float32Array;
  tints: Float32Array;
  climate: Float32Array;
  sways: Float32Array;
  /** 每顶点 1 字节邻接掩码；无邻接信息的通道为空数组（不参与 transfer） */
  adj: Uint8Array;
  indices: Uint32Array;
}

export interface PackedMesh {
  opaque: PackedGeo | null;
  /** 仅 mergeEmissive=false 时才有内容（实验对照） */
  emissive: PackedGeo | null;
  transparent: PackedGeo | null;
  water: PackedGeo | null;
}

export interface MeshStats {
  /** 输出的 quad 总数 */
  quads: number;
  /** 输出的顶点总数 */
  vertices: number;
  /** 因合并而省掉的 quad 数（w*h - 1 累加） */
  merged: number;
  /** 网格化耗时（ms） */
  ms: number;
}

export type MeshChannel = keyof PackedMesh;

export const MESH_CHANNELS: MeshChannel[] = ['opaque', 'emissive', 'transparent', 'water'];

/** typed array 类型守卫：避免 any，同时保留 subarray 方法 */
const isTypedArray = (a: GeoArray): a is Float32Array | Uint32Array | Uint8Array => ArrayBuffer.isView(a);

/** 无邻接信息时的共享空缓冲：只读语义，不参与 transfer，绝不写入 */
const EMPTY_ADJ = new Uint8Array(0);

/**
 * 取「已写入前缀」：typed array 按 used 做 subarray（未声明则取整数组），
 * 普通 number[] 的 length 就是已写入数，原样返回。
 */
const geoView = (a: GeoArray, used?: number): ArrayLike<number> =>
  isTypedArray(a) ? (used === undefined ? a : a.subarray(0, used)) : a;

/** 把动态数组打包为 Transferable 视图；transfer 数组仅在 Worker 回传时需要 */
export function packMesh(d: ChunkMeshData): { mesh: PackedMesh; transfer: ArrayBuffer[] } {
  const transfer: ArrayBuffer[] = [];
  const pack = (g: GeoArrays | null): PackedGeo | null => {
    if (!g) return null;
    // 只有 typed array 才看 used.indices；普通 number[] 的 length 即已写入数，
    // 即便调用方误填了 used.indices=0 也不能据此把真实几何当空通道丢掉。
    const empty = isTypedArray(g.indices) ? (g.used?.indices ?? g.indices.length) === 0 : g.indices.length === 0;
    if (empty) return null;
    const p = new Float32Array(geoView(g.positions, g.used?.positions));
    const u = new Float32Array(geoView(g.uvs, g.used?.uvs));
    const s = new Float32Array(geoView(g.shade, g.used?.shade));
    const l = new Float32Array(geoView(g.lights, g.used?.lights));
    const t = new Float32Array(geoView(g.tile, g.used?.tile));
    const tn = new Float32Array(geoView(g.tints, g.used?.tints));
    const cl = new Float32Array(geoView(g.climate, g.used?.climate));
    const sw = new Float32Array(geoView(g.sways, g.used?.sways));
    // 邻接掩码按字节打包：普通 number[] 逐值截断到低 8 位，typed array 先取 used 前缀
    const aSrc = g.adj ? geoView(g.adj, g.used?.adj) : null;
    const a = aSrc && aSrc.length > 0 ? new Uint8Array(aSrc.length) : EMPTY_ADJ;
    if (aSrc) for (let k = 0; k < aSrc.length; k++) a[k] = aSrc[k] & 255;
    const i = new Uint32Array(geoView(g.indices, g.used?.indices));
    transfer.push(p.buffer, u.buffer, s.buffer, l.buffer, t.buffer, tn.buffer, cl.buffer, sw.buffer, i.buffer);
    if (a !== EMPTY_ADJ) transfer.push(a.buffer);
    return {
      positions: p,
      uvs: u,
      shade: s,
      lights: l,
      tile: t,
      tints: tn,
      climate: cl,
      sways: sw,
      adj: a,
      indices: i,
    };
  };
  return {
    mesh: {
      opaque: pack(d.opaque),
      emissive: pack(d.emissive),
      transparent: pack(d.transparent),
      water: pack(d.water),
    },
    transfer,
  };
}

// ---- Worker 消息协议 ----

/**
 * 地形生成的最小配置：Worker 内没有 BlockRegistry / World，
 * 只靠「种子 + 方块名→id + 地形参数」即可复刻 DefaultGenerator。
 * `light` 是光照列扫描需要的按 id 属性表（遮光代价 / 发光强度），与主线程同一份构建函数产出。
 */
export interface GenConfig {
  seed: number;
  ids: Record<string, BlockId>;
  options: TerrainOptions;
  light: LightTables;
}

export interface MeshRequest {
  type: 'mesh';
  cx: number;
  cz: number;
  /** 竖向 section 下标（0..SECTIONS-1） */
  sy: number;
  /** 代次：同一区块被反复改脏时用于丢弃过期结果 */
  generation: number;
  /** M06：派发时的配置版本；Worker 原样回显，失效后的结果不得落地 */
  configRevision: number;
  snapshot: MeshSnapshot;
  /** 派发到的 Worker 序号：主线程据此做 least-busy 调度与回传计数 */
  wid: number;
}

/** 区块生成请求（Worker 只算地形 data，光照初始化仍留主线程） */
export interface GenRequest {
  type: 'gen';
  cx: number;
  cz: number;
  generation: number;
  wid: number;
}

export type WorkerRequest =
  | { type: 'config'; config: MeshConfig; wid: number }
  | { type: 'genConfig'; config: GenConfig; wid: number }
  | MeshRequest
  | GenRequest;

export interface MeshResult {
  type: 'result';
  /** 任务来源通道：网格化与地形生成共用一个 Worker 类，回传据此分流 */
  channel: 'mesh';
  /** 处理此请求的 Worker 序号（原样回显，用于主线程回传计数） */
  wid: number;
  cx: number;
  cz: number;
  sy: number;
  generation: number;
  /** M06：派发时的配置版本（原样回显） */
  configRevision: number;
  mesh: PackedMesh;
  /** 诊断：合并掉的 quad 数 / 总顶点数 */
  stats: MeshStats;
  /**
   * 快照 buffer 原路回传（data/sky/block，known 若有则第 4 个）。
   * 主线程据此复用同一批内存，稳态下网格化派发不再产生新分配。
   */
  snapshotBuffers: ArrayBuffer[];
}

/** 生成结果：地形数据 + 列内光照（天空光列 / 列内种子 / 方块光种子），跨块 BFS 仍留主线程 */
export interface GenResult {
  type: 'genResult';
  channel: 'gen';
  wid: number;
  cx: number;
  cz: number;
  generation: number;
  /** 16 位方块 id 整列数据（16×16×80 个元素 = 160KB） */
  data: Uint16Array;
  /**
   * 光照初始化的列内部分，生成 Worker 已按与主线程同一份纯函数算好。
   * 主线程落地时只需装填 + 做跨块种子与 BFS；缺失（错误回退 / 旧消息）则整段补算。
   */
  light?: ColumnLightPre;
}

export type WorkerResponse =
  | MeshResult
  | GenResult
  | { type: 'config-ack'; wid: number; revision: number }
  | {
      type: 'error';
      channel: 'mesh' | 'gen';
      wid: number;
      cx: number;
      cz: number;
      /** 网格通道的 section 下标；生成通道无此字段 */
      sy?: number;
      generation: number;
      configRevision: number;
      message: string;
      /** 网格通道失败时回传快照 buffer，主线程池化回收 */
      snapshotBuffers?: ArrayBuffer[];
    };

/**
 * M06：判断 Worker 结果是否因配置失效而过期。
 * 缺字段（旧 Worker / 注入消息）一律视为过期，避免旧方块元数据污染新网格。
 */
export function isStaleConfigRevision(msgRevision: number | undefined, currentRevision: number): boolean {
  return msgRevision === undefined || msgRevision !== currentRevision;
}
