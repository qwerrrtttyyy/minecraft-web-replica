/**
 * 盔甲架（armor stand）：纯逻辑层，不依赖 three.js / DOM。
 *
 * 与展示框同构的装饰实体仓库：位置即身份（基座所在空气格 `(x,y,z)`），
 * 字段只有朝向 `yaw`（0..7，每级 45°）与右手持有的物品键（`b:<id>` / `i:<name>`）。
 * 差异在于它站在**地面**而不是墙上：放置要求命中实心块的顶面、其上方两格为空气；
 * 支撑方块被破坏时整体掉出（面板层监听 `block:break`，与画 / 展示框同一事件链）。
 *
 * 性能口径：任何变化只让 `revision` 自增，渲染层据此重建；静止时零开销。
 */

import type { BlockId } from '../core/types';

/** 站在该格的盔甲架（基座高度，碰撞 / 射线按 1.6 格柱近似） */
export interface ArmorStandPlacement {
  x: number;
  y: number;
  z: number;
}

export interface ArmorStand {
  /** `${x},${y},${z}`，与基座位置一一对应 */
  readonly key: string;
  at: ArmorStandPlacement;
  /** 0..7，每级 45° */
  yaw: number;
  /** 右手持有的物品键（`b:12` / `i:apple`）；空手为 null */
  item: string | null;
}

// ---------- 键编解码 ----------

export const armorStandKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;

const KEY_RE = /^(-?\d+),(-?\d+),(-?\d+)$/;

export function parseArmorStandKey(key: string): ArmorStandPlacement | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
}

const STACK_RE = /^([bi]):(.+)$/;

export function parseArmorStandItem(key: string): { kind: 'block' | 'item'; id: BlockId | string } | null {
  const m = STACK_RE.exec(key);
  if (!m) return null;
  if (m[1] === 'b') {
    const id = Number(m[2]);
    if (!Number.isInteger(id) || id < 0) return null;
    return { kind: 'block', id: id as BlockId };
  }
  return { kind: 'item', id: m[2] };
}

// ---------- 存档形态 ----------

export interface ArmorStandSaveData {
  /** 基座位置 [x, y, z] */
  at: [number, number, number];
  /** 0..7；缺省按 0 */
  yaw?: number;
  /** 持有物品键；空手省略 */
  k?: string;
}

export interface ArmorStandsSave {
  v: 1;
  list: ArmorStandSaveData[];
}

/** 存档结构校验：字段可选（旧档没有），存在时结构必须严格合法 */
export function isArmorStandsSave(v: unknown): v is ArmorStandsSave {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.list)) return false;
  const taken = new Set<string>();
  for (const e of p.list) {
    if (!e || typeof e !== 'object') return false;
    const item = e as Record<string, unknown>;
    if (!Array.isArray(item.at) || item.at.length !== 3) return false;
    if (!item.at.every((n) => Number.isInteger(n))) return false;
    const key = armorStandKey(item.at[0] as number, item.at[1] as number, item.at[2] as number);
    if (taken.has(key)) return false;
    taken.add(key);
    if (item.k !== undefined && (typeof item.k !== 'string' || parseArmorStandItem(item.k) === null)) return false;
    if (
      item.yaw !== undefined &&
      (!Number.isInteger(item.yaw) || (item.yaw as number) < 0 || (item.yaw as number) > 7)
    ) {
      return false;
    }
  }
  return true;
}

// ---------- 射线 ----------

export interface ArmorStandRayHit {
  key: string;
  dist: number;
}

/** 射线按 1.6 格高的柱子做 slab 测试（与实物模型的视觉高度一致） */
export const ARMOR_STAND_HEIGHT = 1.6;

/**
 * 射线与盔甲架的最近交点。把每个架子当成基座格上方 `ARMOR_STAND_HEIGHT` 的 AABB，
 * 返回的 dist 可直接与方块 / 画 / 展示框射线的距离比较。
 */
export function raycastArmorStands(
  store: ArmorStandStore,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
): ArmorStandRayHit | null {
  let best: ArmorStandRayHit | null = null;
  for (const s of store.all()) {
    let tmin = 0;
    let tmax = maxDist;
    let hit = true;
    const hi = s.at.y + ARMOR_STAND_HEIGHT;
    for (let axis = 0; axis < 3; axis++) {
      const o = axis === 0 ? ox : axis === 1 ? oy : oz;
      const d = axis === 0 ? dx : axis === 1 ? dy : dz;
      const lo = axis === 0 ? s.at.x : axis === 1 ? s.at.y : s.at.z;
      const hiA = axis === 0 ? s.at.x + 1 : axis === 1 ? hi : s.at.z + 1;
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hiA) {
          hit = false;
          break;
        }
        continue;
      }
      let t1 = (lo - o) / d;
      let t2 = (hiA - o) / d;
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
    if (hit && (!best || tmin < best.dist)) best = { key: s.key, dist: tmin };
  }
  return best;
}

// ---------- 仓库 ----------

export class ArmorStandStore {
  private readonly map = new Map<string, ArmorStand>();
  /** 任意变化（增删 / 换物 / 转向）都 +1；渲染层只比较这个数 */
  revision = 0;

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): ArmorStand | undefined {
    return this.map.get(key);
  }

  all(): ArmorStand[] {
    return [...this.map.values()];
  }

  at(x: number, y: number, z: number): ArmorStand | undefined {
    return this.map.get(armorStandKey(x, y, z));
  }

  /** 某格是否被任一盔甲架的基座或身体占用（放方块 / 挂饰时避让） */
  occupies(x: number, y: number, z: number): boolean {
    const base = this.map.get(armorStandKey(x, y, z));
    if (base) return true;
    return this.map.has(armorStandKey(x, y - 1, z));
  }

  /** 某格上方站着的所有盔甲架（该方块被破坏时掉落）：基座在 (x, y+1, z) */
  onSupport(x: number, y: number, z: number): ArmorStand[] {
    const out = this.map.get(armorStandKey(x, y + 1, z));
    return out ? [out] : [];
  }

  /**
   * 放置空架。校验：该格没有架子、坐标是整数。
   * 支撑 / 空气 / 玩家体素冲突由调用方（玩家）按世界状态判断。
   */
  place(x: number, y: number, z: number): ArmorStand | null {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
    const key = armorStandKey(x, y, z);
    if (this.map.has(key)) return null;
    const stand: ArmorStand = { key, at: { x, y, z }, yaw: 0, item: null };
    this.map.set(key, stand);
    this.revision++;
    return stand;
  }

  /** 移除（支撑破坏 / 玩家取下）；不存在返回 false */
  remove(key: string): boolean {
    if (!this.map.delete(key)) return false;
    this.revision++;
    return true;
  }

  /** 放入 / 替换手持物品；返回被替换出来的旧键（无则 null）。空键视为清空。 */
  setItem(key: string, item: string | null): string | null {
    const s = this.map.get(key);
    if (!s) return null;
    const prev = s.item;
    const next = item === null || item === '' ? null : item;
    if (prev === next) return null;
    s.item = next;
    this.revision++;
    return prev;
  }

  /** 转向一级（45°）；0..7 循环 */
  rotate(key: string): boolean {
    const s = this.map.get(key);
    if (!s) return false;
    s.yaw = (s.yaw + 1) % 8;
    this.revision++;
    return true;
  }

  clear(): void {
    if (this.map.size === 0) return;
    this.map.clear();
    this.revision++;
  }

  serialize(): ArmorStandsSave {
    const list: ArmorStandSaveData[] = [];
    for (const s of this.map.values()) {
      const entry: ArmorStandSaveData = { at: [s.at.x, s.at.y, s.at.z], yaw: s.yaw };
      if (s.item !== null) entry.k = s.item;
      list.push(entry);
    }
    return { v: 1, list };
  }

  /**
   * 载入存档。非法条目（键重复、物品键解不开、yaw 越界）逐条丢弃，其余照常恢复——
   * 与画 / 展示框仓库同一原则：坏的是条目，不是整份存档。返回被丢弃的条目数。
   */
  restore(data: ArmorStandsSave | undefined | null): number {
    this.map.clear();
    this.revision++;
    if (!data) return 0;
    let dropped = 0;
    for (const e of data.list) {
      const key = armorStandKey(e.at[0], e.at[1], e.at[2]);
      if (this.map.has(key)) {
        dropped++;
        continue;
      }
      let item: string | null = null;
      if (e.k !== undefined) {
        if (parseArmorStandItem(e.k) === null) {
          dropped++;
          continue;
        }
        item = e.k;
      }
      const yaw = e.yaw ?? 0;
      if (!Number.isInteger(yaw) || yaw < 0 || yaw > 7) {
        dropped++;
        continue;
      }
      this.map.set(key, { key, at: { x: e.at[0], y: e.at[1], z: e.at[2] }, yaw, item });
    }
    return dropped;
  }
}
