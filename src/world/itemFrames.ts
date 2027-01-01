/**
 * 展示框（item frame）：纯逻辑层，不依赖 three.js / DOM。
 *
 * 一个展示框 = 墙前空气格里的「板 + 可选物品 + 旋转 0..7」，结构上与画（paintings）同构：
 * - 位置即身份：以 `(x,y,z,face)` 为主键，不像画那样另发全局 id——展示框没有「同一幅画挂到别处」
 *   的语义需求（取下即消失、重新放置是新实体），主键随位置走，存档与射线查询都更短；
 * - 物品存**背包键**（`b:<blockId>` / `i:<name>`）而不是复制物品数据：展示框不关心堆叠数量，
 *   取放时统一走 `parseKey` / `stackKey`，与熔炉、箱子同一口径；
 * - 任何变化只让 `revision` 自增，渲染层据此做事件驱动的局部重建（与 PaintingStore 一致）。
 *
 * 展示口径（与画的差异，明确裁剪）：
 * - 只挂竖直墙面（face 0..3），不挂地板 / 天花板；
 * - 框内旋转 0..7（每次右键 +45°），不区分「空框旋转 / 有物旋转」。
 */

import type { BlockId } from '../core/types';
import { PAINTING_FACE_NORMALS, type PaintingFace } from './paintings';

/** 展示框朝向：0..3 对应四个水平法线（正面朝向玩家），与画共用同一组法线 */
export type ItemFrameFace = PaintingFace;

export const ITEM_FRAME_NORMALS = PAINTING_FACE_NORMALS;

export const isItemFrameFace = (v: unknown): v is ItemFrameFace =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3;

/** 框内物品：只记「是什么」，数量恒为 1（对齐原版展示框一格一件） */
export interface FrameItem {
  kind: 'block' | 'item';
  /** block 时为 BlockId，item 时为物品名 */
  id: BlockId | string;
}

export interface ItemFramePlacement {
  x: number;
  y: number;
  z: number;
  face: ItemFrameFace;
}

export interface ItemFrame {
  /** `${x},${y},${z},${face}`，与摆放位置一一对应 */
  readonly key: string;
  at: ItemFramePlacement;
  /** 框内物品键（`b:12` / `i:apple`）；空框为 null */
  item: string | null;
  /** 0..7，每级 45° */
  rot: number;
}

// ---------- 键编解码 ----------

export const frameKey = (x: number, y: number, z: number, face: ItemFrameFace): string => `${x},${y},${z},${face}`;

const KEY_RE = /^(-?\d+),(-?\d+),(-?\d+),([0-3])$/;

export function parseFrameKey(key: string): ItemFramePlacement | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]), face: Number(m[4]) as ItemFrameFace };
}

const STACK_RE = /^([bi]):(.+)$/;

/** 框内物品键解析；不是合法键返回 null（坏条目由 restore 丢弃） */
export function parseFrameItem(key: string): FrameItem | null {
  const m = STACK_RE.exec(key);
  if (!m) return null;
  if (m[1] === 'b') {
    const id = Number(m[2]);
    if (!Number.isInteger(id) || id < 0) return null;
    return { kind: 'block', id: id as BlockId };
  }
  return { kind: 'item', id: m[2] };
}

/** 背包键 → 框内存储键；非 `b:` / `i:` 开头返回 null */
export const frameItemKey = (key: string): string | null => (STACK_RE.test(key) ? key : null);

// ---------- 存档形态 ----------

export interface ItemFrameSaveData {
  /** 摆放位置 [x, y, z, face] */
  at: [number, number, number, ItemFrameFace];
  /** 框内物品键；空框省略 */
  k?: string;
  /** 0..7；缺省按 0 处理（旧档兼容） */
  rot?: number;
}

export interface ItemFramesSave {
  v: 1;
  list: ItemFrameSaveData[];
}

/** 存档结构校验：字段可选（旧档没有），存在时结构必须严格合法 */
export function isItemFramesSave(v: unknown): v is ItemFramesSave {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.list)) return false;
  const taken = new Set<string>();
  for (const e of p.list) {
    if (!e || typeof e !== 'object') return false;
    const item = e as Record<string, unknown>;
    if (!Array.isArray(item.at) || item.at.length !== 4) return false;
    if (!item.at.slice(0, 3).every((n) => Number.isInteger(n))) return false;
    if (!isItemFrameFace(item.at[3])) return false;
    const key = frameKey(item.at[0] as number, item.at[1] as number, item.at[2] as number, item.at[3]);
    if (taken.has(key)) return false;
    taken.add(key);
    if (item.k !== undefined && (typeof item.k !== 'string' || parseFrameItem(item.k) === null)) return false;
    if (
      item.rot !== undefined &&
      (!Number.isInteger(item.rot) || (item.rot as number) < 0 || (item.rot as number) > 7)
    ) {
      return false;
    }
  }
  return true;
}

// ---------- 射线 ----------

export interface ItemFrameRayHit {
  key: string;
  dist: number;
}

/**
 * 射线与展示框的最近交点：把框当成它所在的整格（贴墙的空气格）做 slab 测试，
 * 与 `raycastPaintings` 同口径，可直接与方块射线距离比较。
 */
export function raycastItemFrames(
  store: ItemFrameStore,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): ItemFrameRayHit | null {
  let best: ItemFrameRayHit | null = null;
  for (const f of store.all()) {
    const pl = f.at;
    let tmin = 0;
    let tmax = maxDist;
    let hit = true;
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
    if (hit && (!best || tmin < best.dist)) best = { key: f.key, dist: tmin };
  }
  return best;
}

// ---------- 仓库 ----------

export class ItemFrameStore {
  private readonly map = new Map<string, ItemFrame>();
  /** 任意变化（增删 / 换物 / 旋转）都 +1；渲染层只比较这个数 */
  revision = 0;

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): ItemFrame | undefined {
    return this.map.get(key);
  }

  all(): ItemFrame[] {
    return [...this.map.values()];
  }

  at(x: number, y: number, z: number, face: ItemFrameFace): ItemFrame | undefined {
    return this.map.get(frameKey(x, y, z, face));
  }

  /** 占据某格的所有框（同一格最多 4 个朝向各一个） */
  inCell(x: number, y: number, z: number): ItemFrame[] {
    const out: ItemFrame[] = [];
    for (const f of this.map.values()) {
      if (f.at.x === x && f.at.y === y && f.at.z === z) out.push(f);
    }
    return out;
  }

  /** 背靠某方块挂着的所有框（该方块被破坏时掉落） */
  onSupport(x: number, y: number, z: number): ItemFrame[] {
    const out: ItemFrame[] = [];
    for (const f of this.map.values()) {
      const n = ITEM_FRAME_NORMALS[f.at.face];
      if (f.at.x - n[0] === x && f.at.y - n[1] === y && f.at.z - n[2] === z) out.push(f);
    }
    return out;
  }

  /**
   * 在墙前空气格放置空框。校验：该格该朝向没有别的框、坐标是整数。
   * 目标格是否为空气 / 支撑是否实心由调用方（玩家）按世界状态判断。
   */
  place(x: number, y: number, z: number, face: ItemFrameFace): ItemFrame | null {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
    if (!isItemFrameFace(face)) return null;
    const key = frameKey(x, y, z, face);
    if (this.map.has(key)) return null;
    const frame: ItemFrame = { key, at: { x, y, z, face }, item: null, rot: 0 };
    this.map.set(key, frame);
    this.revision++;
    return frame;
  }

  /** 移除（支撑破坏 / 玩家取下）；不存在返回 false */
  remove(key: string): boolean {
    if (!this.map.delete(key)) return false;
    this.revision++;
    return true;
  }

  /** 放入 / 替换物品；返回被替换出来的旧物品键（无则 null）。空键视为清空。 */
  setItem(key: string, item: string | null): string | null {
    const f = this.map.get(key);
    if (!f) return null;
    const prev = f.item;
    const next = item === null || item === '' ? null : item;
    if (prev === next) return null;
    f.item = next;
    this.revision++;
    return prev;
  }

  /** 旋转一级（45°）；0..7 循环 */
  rotate(key: string): boolean {
    const f = this.map.get(key);
    if (!f) return false;
    f.rot = (f.rot + 1) % 8;
    this.revision++;
    return true;
  }

  clear(): void {
    if (this.map.size === 0) return;
    this.map.clear();
    this.revision++;
  }

  serialize(): ItemFramesSave {
    const list: ItemFrameSaveData[] = [];
    for (const f of this.map.values()) {
      const entry: ItemFrameSaveData = { at: [f.at.x, f.at.y, f.at.z, f.at.face], rot: f.rot };
      if (f.item !== null) entry.k = f.item;
      list.push(entry);
    }
    return { v: 1, list };
  }

  /**
   * 载入存档。非法条目（键重复、物品键解不开、rot 越界）逐条丢弃，其余照常恢复——
   * 与画仓库同一原则：坏的是条目，不是整份存档。返回被丢弃的条目数。
   */
  restore(data: ItemFramesSave | undefined | null): number {
    this.map.clear();
    this.revision++;
    if (!data) return 0;
    let dropped = 0;
    for (const e of data.list) {
      const pl = parseFrameKey(frameKey(e.at[0], e.at[1], e.at[2], e.at[3]));
      if (!pl || this.map.has(frameKey(pl.x, pl.y, pl.z, pl.face))) {
        dropped++;
        continue;
      }
      let item: string | null = null;
      if (e.k !== undefined) {
        if (parseFrameItem(e.k) === null) {
          dropped++;
          continue;
        }
        item = e.k;
      }
      const rot = e.rot ?? 0;
      if (!Number.isInteger(rot) || rot < 0 || rot > 7) {
        dropped++;
        continue;
      }
      this.map.set(frameKey(pl.x, pl.y, pl.z, pl.face), {
        key: frameKey(pl.x, pl.y, pl.z, pl.face),
        at: pl,
        item,
        rot,
      });
    }
    return dropped;
  }
}
