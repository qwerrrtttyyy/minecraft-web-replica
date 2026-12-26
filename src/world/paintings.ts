/**
 * 画（painting）：纯逻辑层，不依赖 three.js / DOM。
 *
 * 一幅画 = 16×16 的调色板索引像素（`Uint8Array`，1 字节 / 像素）+ 可选的挂墙位置。
 * 渲染（gfx/paintingRenderer）、面板（ui/paintingTable）与玩家交互（player/player）都只读这里的数据。
 *
 * 性能口径：
 * - 像素存调色板索引而不是 RGBA：256 字节 / 幅（RGBA 要 1024 字节），存档再走 RLE；
 * - 结构 / 像素的任何变化都只让 `revision` / `Painting.rev` 自增，渲染层据此做事件驱动的局部重建，
 *   没有任何逐帧遍历或逐帧上传。
 */

/** 画布边长（像素） */
export const PAINTING_SIZE = 16;
/** 一幅画的像素总数 */
export const PAINTING_PIXELS = PAINTING_SIZE * PAINTING_SIZE;
/** 最多同时存在的画数量（id 取 1..MAX_PAINTINGS，与渲染用图集的槽位一一对应） */
export const MAX_PAINTINGS = 255;

/**
 * 调色板：下标 0 = 透明（橡皮 / 未画），1..15 为颜料。
 * 颜色数刻意收在 16 以内：索引可以写成一位十六进制，存档编码更短。
 */
export const PAINTING_PALETTE: readonly number[] = [
  0x000000, // 0 透明（占位，渲染时按 alpha=0 处理）
  0x1b1b1f, // 1 黑
  0x4a4a52, // 2 深灰
  0x8b8b93, // 3 灰
  0xd9d9de, // 4 浅灰
  0xffffff, // 5 白
  0xb13e3e, // 6 红
  0xe0762f, // 7 橙
  0xf2d04b, // 8 黄
  0x58a33f, // 9 绿
  0x2f6b4f, // 10 深绿
  0x3f7fd9, // 11 蓝
  0x2a3f8f, // 12 深蓝
  0x8a4fc7, // 13 紫
  0xd968a8, // 14 粉
  0x8a5a33, // 15 棕
];
/** 调色板条目数（含透明的 0 号位） */
export const PAINTING_COLORS = PAINTING_PALETTE.length;

/** 挂墙朝向：0..3 对应四个水平法线（画正面朝向玩家） */
export type PaintingFace = 0 | 1 | 2 | 3;

/** 四个朝向的单位法线：+x / -x / +z / -z */
export const PAINTING_FACE_NORMALS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

export const isPaintingFace = (v: unknown): v is PaintingFace =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3;

export interface PaintingPlacement {
  /** 画所在的空气格（贴着墙的那一格） */
  x: number;
  y: number;
  z: number;
  /** 画正面朝向（法线方向）；背靠的支撑方块在 `格 - 法线` */
  face: PaintingFace;
}

export interface Painting {
  /** 1..MAX_PAINTINGS，全局唯一且不复用（删除后 id 留给下一幅） */
  readonly id: number;
  /** 调色板索引，行优先（y * 16 + x） */
  readonly pixels: Uint8Array;
  /** 像素每改一次 +1：渲染层据此判断是否需要重传这张 tile */
  rev: number;
  place: PaintingPlacement | null;
}

// ---------- 物品名 ----------

/** 画在背包里的物品名：`painting:<id>`（存档背包键正则允许冒号） */
export const paintingItemName = (id: number): string => `painting:${id}`;

const PAINTING_NAME_RE = /^painting:(\d{1,3})$/;

/** `painting:<id>` → id；不是画或 id 越界返回 null */
export function paintingIdOf(name: string): number | null {
  const m = PAINTING_NAME_RE.exec(name);
  if (!m) return null;
  const id = Number(m[1]);
  return id >= 1 && id <= MAX_PAINTINGS ? id : null;
}

// ---------- 像素绘制算子（纯函数，直接改传入的缓冲） ----------

export const clonePixels = (pixels: Uint8Array): Uint8Array => pixels.slice();

/** 是否全透明（未动笔的画布） */
export const isBlank = (pixels: Uint8Array): boolean => {
  for (let i = 0; i < pixels.length; i++) if (pixels[i] !== 0) return false;
  return true;
};

/** 画一个像素；越界 / 颜色越界 / 无变化返回 false */
export function paintPixel(pixels: Uint8Array, x: number, y: number, color: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || y < 0 || x >= PAINTING_SIZE || y >= PAINTING_SIZE) return false;
  if (!Number.isInteger(color) || color < 0 || color >= PAINTING_COLORS) return false;
  const i = y * PAINTING_SIZE + x;
  if (pixels[i] === color) return false;
  pixels[i] = color;
  return true;
}

/**
 * Bresenham 连线：指针在两帧之间移动时补上中间像素，否则快速拖动会画出断点。
 * 返回是否有像素被改动。
 */
export function paintLine(pixels: Uint8Array, x0: number, y0: number, x1: number, y1: number, color: number): boolean {
  let changed = false;
  let cx = Math.round(x0);
  let cy = Math.round(y0);
  const ex = Math.round(x1);
  const ey = Math.round(y1);
  const dx = Math.abs(ex - cx);
  const dy = -Math.abs(ey - cy);
  const sx = cx < ex ? 1 : -1;
  const sy = cy < ey ? 1 : -1;
  let err = dx + dy;
  // 上限兜底：起点终点都被钳在画布内，步数不会超过 2×16
  for (let guard = 0; guard < PAINTING_PIXELS * 2; guard++) {
    if (paintPixel(pixels, cx, cy, color)) changed = true;
    if (cx === ex && cy === ey) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      cx += sx;
    }
    if (e2 <= dx) {
      err += dx;
      cy += sy;
    }
  }
  return changed;
}

/** 四邻域填充（迭代式，16×16 不会爆栈）；同色 / 越界返回 false */
export function floodFill(pixels: Uint8Array, x: number, y: number, color: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || y < 0 || x >= PAINTING_SIZE || y >= PAINTING_SIZE) return false;
  if (!Number.isInteger(color) || color < 0 || color >= PAINTING_COLORS) return false;
  const start = y * PAINTING_SIZE + x;
  const target = pixels[start];
  if (target === color) return false;
  // 显式栈 + 已访问标记：避免同色区域被反复入栈
  const stack: number[] = [start];
  const seen = new Uint8Array(PAINTING_PIXELS);
  seen[start] = 1;
  let changed = false;
  while (stack.length > 0) {
    const i = stack.pop()!;
    pixels[i] = color;
    changed = true;
    const px = i % PAINTING_SIZE;
    const py = (i / PAINTING_SIZE) | 0;
    if (px > 0) {
      const n = i - 1;
      if (!seen[n] && pixels[n] === target) {
        seen[n] = 1;
        stack.push(n);
      }
    }
    if (px < PAINTING_SIZE - 1) {
      const n = i + 1;
      if (!seen[n] && pixels[n] === target) {
        seen[n] = 1;
        stack.push(n);
      }
    }
    if (py > 0) {
      const n = i - PAINTING_SIZE;
      if (!seen[n] && pixels[n] === target) {
        seen[n] = 1;
        stack.push(n);
      }
    }
    if (py < PAINTING_SIZE - 1) {
      const n = i + PAINTING_SIZE;
      if (!seen[n] && pixels[n] === target) {
        seen[n] = 1;
        stack.push(n);
      }
    }
  }
  return changed;
}

/** 清空画布；本来是空返回 false */
export function clearPixels(pixels: Uint8Array): boolean {
  if (isBlank(pixels)) return false;
  pixels.fill(0);
  return true;
}

// ---------- 存档编码（RLE + 36 进制） ----------

/**
 * 像素 → 短字符串：每段 = 1 位十六进制颜色 + 2 位 36 进制长度（01..74 = 1..256）。
 * 空白画布 = `074`（3 个字符），最坏情况（逐像素换色）= 768 字符。
 */
export function encodePixels(pixels: Uint8Array): string {
  if (pixels.length !== PAINTING_PIXELS) {
    throw new Error(`画布尺寸非法：${pixels.length}（应为 ${PAINTING_PIXELS}）`);
  }
  let out = '';
  let i = 0;
  while (i < pixels.length) {
    const color = pixels[i];
    let run = 1;
    while (i + run < pixels.length && pixels[i + run] === color) run++;
    out += color.toString(16) + run.toString(36).padStart(2, '0');
    i += run;
  }
  return out;
}

/** 编码串 → 像素；格式非法 / 长度不等于 256 返回 null（调用方据此丢弃坏条目而不是崩档） */
export function decodePixels(text: string): Uint8Array | null {
  if (typeof text !== 'string' || text.length === 0 || text.length % 3 !== 0 || text.length > PAINTING_PIXELS * 3) {
    return null;
  }
  const out = new Uint8Array(PAINTING_PIXELS);
  let at = 0;
  for (let i = 0; i < text.length; i += 3) {
    const color = Number.parseInt(text[i], 16);
    const run = Number.parseInt(text.slice(i + 1, i + 3), 36);
    if (!Number.isInteger(color) || color < 0 || color >= PAINTING_COLORS) return null;
    if (!Number.isInteger(run) || run < 1 || at + run > PAINTING_PIXELS) return null;
    out.fill(color, at, at + run);
    at += run;
  }
  return at === PAINTING_PIXELS ? out : null;
}

// ---------- 存档形态 ----------

export interface PaintingSaveData {
  id: number;
  /** encodePixels 的结果 */
  px: string;
  /** 挂墙位置 [x, y, z, face]；未挂墙省略 */
  at?: [number, number, number, PaintingFace];
}

export interface PaintingsSave {
  v: 1;
  list: PaintingSaveData[];
}

/** 存档结构校验：字段可选（旧档没有），存在时结构必须严格合法 */
export function isPaintingsSave(v: unknown): v is PaintingsSave {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.list)) return false;
  for (const e of p.list) {
    if (!e || typeof e !== 'object') return false;
    const item = e as Record<string, unknown>;
    if (!Number.isInteger(item.id) || (item.id as number) < 1 || (item.id as number) > MAX_PAINTINGS) {
      return false;
    }
    if (typeof item.px !== 'string' || item.px.length === 0 || item.px.length > PAINTING_PIXELS * 3) {
      return false;
    }
    if (item.at !== undefined) {
      if (!Array.isArray(item.at) || item.at.length !== 4) return false;
      if (!item.at.slice(0, 3).every((n) => Number.isInteger(n))) return false;
      if (!isPaintingFace(item.at[3])) return false;
    }
  }
  return true;
}

// ---------- 画仓库 ----------

const placementKey = (x: number, y: number, z: number, face: PaintingFace): string => `${x},${y},${z},${face}`;

/** 射线与画所在格的相交结果 */
export interface PaintingRayHit {
  id: number;
  dist: number;
}

export class PaintingStore {
  private readonly map = new Map<number, Painting>();
  /** 任意变化（增删 / 像素 / 摆放）都 +1；渲染层只比较这个数，不遍历 */
  revision = 0;

  get size(): number {
    return this.map.size;
  }

  has(id: number): boolean {
    return this.map.has(id);
  }

  get(id: number): Painting | undefined {
    return this.map.get(id);
  }

  all(): Painting[] {
    return [...this.map.values()];
  }

  placed(): Painting[] {
    const out: Painting[] = [];
    for (const p of this.map.values()) if (p.place) out.push(p);
    return out;
  }

  /** 新建一幅空白画；id 取 1..MAX_PAINTINGS 里最小的空位，满了返回 null */
  create(): Painting | null {
    for (let id = 1; id <= MAX_PAINTINGS; id++) {
      if (this.map.has(id)) continue;
      const painting: Painting = { id, pixels: new Uint8Array(PAINTING_PIXELS), rev: 1, place: null };
      this.map.set(id, painting);
      this.revision++;
      return painting;
    }
    return null;
  }

  /** 整幅替换像素（面板提交走这里）；尺寸或颜色非法返回 false */
  setPixels(id: number, pixels: Uint8Array): boolean {
    const p = this.map.get(id);
    if (!p || pixels.length !== PAINTING_PIXELS) return false;
    for (let i = 0; i < pixels.length; i++) {
      if (pixels[i] >= PAINTING_COLORS) return false;
    }
    p.pixels.set(pixels);
    p.rev++;
    this.revision++;
    return true;
  }

  /** 删除一幅画；仍挂在墙上的不能删（先 unplace），避免墙上留下指向已删 id 的残影 */
  remove(id: number): boolean {
    const p = this.map.get(id);
    if (!p || p.place) return false;
    this.map.delete(id);
    this.revision++;
    return true;
  }

  at(x: number, y: number, z: number, face: PaintingFace): Painting | undefined {
    for (const p of this.map.values()) {
      if (p.place && p.place.x === x && p.place.y === y && p.place.z === z && p.place.face === face) return p;
    }
    return undefined;
  }

  /** 占据某格的所有画（同一格最多 4 个朝向各一幅） */
  inCell(x: number, y: number, z: number): Painting[] {
    const out: Painting[] = [];
    for (const p of this.map.values()) {
      if (p.place && p.place.x === x && p.place.y === y && p.place.z === z) out.push(p);
    }
    return out;
  }

  /** 背靠某方块挂着的所有画（该方块被破坏时掉落） */
  onSupport(x: number, y: number, z: number): Painting[] {
    const out: Painting[] = [];
    for (const p of this.map.values()) {
      const pl = p.place;
      if (!pl) continue;
      const n = PAINTING_FACE_NORMALS[pl.face];
      if (pl.x - n[0] === x && pl.y - n[1] === y && pl.z - n[2] === z) out.push(p);
    }
    return out;
  }

  /**
   * 挂墙。校验：画存在且尚未挂出、该格该朝向没有别的画、坐标是整数。
   * 支撑方块是否实心由调用方（玩家 / 组装根）按世界状态判断，这里只管画自身的一致性。
   */
  place(id: number, x: number, y: number, z: number, face: PaintingFace): boolean {
    const p = this.map.get(id);
    if (!p || p.place) return false;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return false;
    if (!isPaintingFace(face)) return false;
    if (this.at(x, y, z, face)) return false;
    p.place = { x, y, z, face };
    this.revision++;
    return true;
  }

  /** 从墙上取下（画本身保留，回到背包） */
  unplace(id: number): boolean {
    const p = this.map.get(id);
    if (!p || !p.place) return false;
    p.place = null;
    this.revision++;
    return true;
  }

  clear(): void {
    if (this.map.size === 0) return;
    this.map.clear();
    this.revision++;
  }

  serialize(): PaintingsSave {
    const list: PaintingSaveData[] = [];
    for (const p of this.map.values()) {
      const entry: PaintingSaveData = { id: p.id, px: encodePixels(p.pixels) };
      if (p.place) entry.at = [p.place.x, p.place.y, p.place.z, p.place.face];
      list.push(entry);
    }
    return { v: 1, list };
  }

  /**
   * 载入存档。非法条目（像素串解不开、id 重复、摆放位置冲突）逐条丢弃，
   * 其余照常恢复——与「缺 mod 方块降级为 air」同一原则：坏的是条目，不是整份存档。
   * 返回被丢弃的条目数，供调用方提示。
   */
  restore(data: PaintingsSave | undefined | null): number {
    this.map.clear();
    this.revision++;
    if (!data) return 0;
    let dropped = 0;
    const taken = new Set<string>();
    for (const e of data.list) {
      if (this.map.has(e.id)) {
        dropped++;
        continue;
      }
      const pixels = decodePixels(e.px);
      if (!pixels) {
        dropped++;
        continue;
      }
      let place: PaintingPlacement | null = null;
      if (e.at) {
        const key = placementKey(e.at[0], e.at[1], e.at[2], e.at[3]);
        if (taken.has(key)) {
          dropped++;
          continue;
        }
        taken.add(key);
        place = { x: e.at[0], y: e.at[1], z: e.at[2], face: e.at[3] };
      }
      this.map.set(e.id, { id: e.id, pixels, rev: 1, place });
    }
    return dropped;
  }
}

/**
 * 射线与挂墙画的最近交点：把画当成它所在的整格（贴墙的空气格）做 slab 测试。
 * 返回的 dist 可直接与方块射线命中的 dist 比较（画在墙前面，必然更近）。
 */
export function raycastPaintings(
  store: PaintingStore,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): PaintingRayHit | null {
  let best: PaintingRayHit | null = null;
  for (const p of store.placed()) {
    const pl = p.place!;
    let tmin = 0;
    let tmax = maxDist;
    let hit = true;
    // 逐轴 slab：原点 / 方向按轴展开，避免为三个轴各建临时数组
    for (let axis = 0; axis < 3; axis++) {
      const o = axis === 0 ? ox : axis === 1 ? oy : oz;
      const d = axis === 0 ? dx : axis === 1 ? dy : dz;
      const lo = axis === 0 ? pl.x : axis === 1 ? pl.y : pl.z;
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > lo + 1) {
          hit = false;
          break;
        }
        continue;
      }
      let t1 = (lo - o) / d;
      let t2 = (lo + 1 - o) / d;
      if (t1 > t2) {
        const t = t1;
        t1 = t2;
        t2 = t;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) {
        hit = false;
        break;
      }
    }
    if (hit && (!best || tmin < best.dist)) best = { id: p.id, dist: tmin };
  }
  return best;
}
