/**
 * 信标（beacon）：纯逻辑层，不依赖 three.js / DOM。
 *
 * 口径（对齐原版并明确简化，详见 CHANGELOG P8-A）：
 * - 塔身：金字塔 1~4 层（3×3 / 5×5 / 7×7 / 9×9），材料为工程内既有的精炼矿物块
 *   （`copper_block` / `bronze_block` / `sulfur_block` / `salt_block`）——原版用铁 / 金 /
 *   钻石 / 绿宝石 / 下界合金块，本工程没有这些方块，按「只追加、不改旧 id」用既有矿物块替代。
 * - 激活：金字塔至少一层且信标头顶整列无**不透明**方块（玻璃等可透光不算遮挡；
 *   与原版一致，任何实心方块挡住天空都会让信标熄灭）。
 * - 作用半径：等级 1~4 = 20 / 30 / 40 / 50 格球体（与潮涌核心同口径的球面，不是圆柱）。
 * - 增益（P8-B）：第一效果在 `haste` / `speed` / `resistance` / `jumpBoost` / `strength`
 *   中选择（默认 haste）；四级金字塔解锁第二效果 `regeneration`（默认开启，可关）。
 *   均为一级强度（原版信标也就一级），选择按坐标持久化，重进世界沿用。
 *
 * `BeaconStore` 负责「发现场景里的信标」：事件驱动（放置 / 破坏即时生效）+ 对已加载区块做
 * 轮询补偿（读档后无人触发事件，靠轮询把信标找回来）。轮询每次只扫少量区块，摊薄成本。
 */

import { CHUNK_SIZE as CS, WORLD_HEIGHT } from '../core/types';
import type { EventService } from '../services/events';
import type { BlockRegistry } from './blocks';
import type { World } from './world';

/** 金字塔最大层数（3×3 起步，9×9 满级） */
export const BEACON_MAX_LEVEL = 4;
/** 一级金字塔的作用半径（格） */
export const BEACON_RANGE_BASE = 20;
/** 每多一层增加的半径（格） */
export const BEACON_RANGE_STEP = 10;

/** 作用半径：20 / 30 / 40 / 50（level 越界时收敛到端点） */
export function beaconRange(level: number): number {
  const l = Math.max(1, Math.min(BEACON_MAX_LEVEL, Math.floor(level)));
  return BEACON_RANGE_BASE + (l - 1) * BEACON_RANGE_STEP;
}

/** 金字塔可用矿物块（本工程既有方块，替代原版矿物块） */
export const PYRAMID_BLOCKS: readonly string[] = ['copper_block', 'bronze_block', 'sulfur_block', 'salt_block'];

/** 第一效果候选（信标面板可选；与 BuffId 对应字符串一致） */
export const BEACON_PRIMARY_EFFECTS = ['haste', 'speed', 'resistance', 'jumpBoost', 'strength'] as const;
export type BeaconPrimary = (typeof BEACON_PRIMARY_EFFECTS)[number];

/** 第二效果候选：仅生命恢复（不做原版的「强化第一效果」分支） */
export const BEACON_SECONDARY_EFFECTS = ['regeneration'] as const;
export type BeaconSecondary = (typeof BEACON_SECONDARY_EFFECTS)[number];

export interface BeaconSelection {
  primary: BeaconPrimary;
  /** 四级金字塔可选生命恢复；null = 不启用第二效果 */
  secondary: BeaconSecondary | null;
}

/** 新信标的默认选择：急迫 + 满级时生命恢复 */
export function defaultBeaconSelection(level: number): BeaconSelection {
  return { primary: 'haste', secondary: level >= BEACON_MAX_LEVEL ? 'regeneration' : null };
}

export function isBeaconPrimary(v: unknown): v is BeaconPrimary {
  return typeof v === 'string' && (BEACON_PRIMARY_EFFECTS as readonly string[]).includes(v);
}

export function isBeaconSecondary(v: unknown): v is BeaconSecondary | null {
  return v === null || (typeof v === 'string' && (BEACON_SECONDARY_EFFECTS as readonly string[]).includes(v));
}

/** 信标选择快照（P8-B）：键为 "x,y,z"，值为选择 */
export interface BeaconsSave {
  v: 1;
  cells: [string, BeaconSelection][];
}

/** 结构校验：整个字段必须形状正确且每个 cell 合法（严格口径，供 schema 测试） */
export function isBeaconsSave(v: unknown): v is BeaconsSave {
  if (!isPlainRecord(v) || v.v !== 1 || !Array.isArray(v.cells)) return false;
  return v.cells.every((c) => {
    if (!Array.isArray(c) || c.length !== 2 || typeof c[0] !== 'string') return false;
    const sel = c[1];
    return isPlainRecord(sel) && isBeaconPrimary(sel.primary) && isBeaconSecondary(sel.secondary);
  });
}

/**
 * 容错清洗（读档 / 导入用）：
 * - 完全不是 `{v:1, cells:[]}` 形状（含未来版本号）→ 返回 null，调用方应丢弃整个字段；
 * - 形状正确但混入坏 cell → 逐条丢弃坏条目，保留合法条目，整份存档仍可载入。
 * 与 BeaconStore.restore 的逐条跳过同口径，但把容错前移到 schema 校验之前，
 * 避免一个坏 cell 触发 validateSave 整档判坏。
 */
export function sanitizeBeaconsSave(v: unknown): BeaconsSave | null {
  if (!isPlainRecord(v) || v.v !== 1 || !Array.isArray(v.cells)) return null;
  const cells: [string, BeaconSelection][] = [];
  for (const c of v.cells) {
    if (!Array.isArray(c) || c.length !== 2 || typeof c[0] !== 'string') continue;
    const sel = c[1];
    if (!isPlainRecord(sel) || !isBeaconPrimary(sel.primary) || !isBeaconSecondary(sel.secondary)) continue;
    cells.push([c[0], { primary: sel.primary, secondary: sel.secondary }]);
  }
  return { v: 1, cells };
}

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const PYRAMID_SET = new Set<string>(PYRAMID_BLOCKS);

export function isPyramidBlock(registry: BlockRegistry, blockId: number): boolean {
  return PYRAMID_SET.has(registry.get(blockId).name);
}

/** 场景中的一枚信标（位置即身份） */
export interface BeaconInfo {
  x: number;
  y: number;
  z: number;
  /** 已完成的金字塔层数 0~4（0 = 未激活） */
  level: number;
  /** level > 0 且头顶无实体遮挡 */
  active: boolean;
  /** 头顶第一个不透明方块的下方一格（光束顶端）；无遮挡时为 WORLD_HEIGHT-1 */
  topY: number;
}

export const beaconKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/**
 * 金字塔层数：从信标正下方第一层起逐层校验同心方形，遇到不完整层即停。
 * 未加载 / 未生成区域按空气处理（getBlock 返回 AIR），自然判定为未激活。
 */
export function pyramidLevel(world: World, registry: BlockRegistry, x: number, y: number, z: number): number {
  let level = 0;
  for (let l = 1; l <= BEACON_MAX_LEVEL; l++) {
    const ly = y - l;
    if (ly < 1) break;
    let ok = true;
    for (let dx = -l; dx <= l && ok; dx++) {
      for (let dz = -l; dz <= l; dz++) {
        if (!isPyramidBlock(registry, world.getBlock(x + dx, ly, z + dz))) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) break;
    level = l;
  }
  return level;
}

/** 头顶净空：返回最高可直达天空的 y（被不透明方块压住时返回该方块下方一格） */
export function skyTopAt(world: World, registry: BlockRegistry, x: number, y: number, z: number): number {
  for (let yy = y + 1; yy < WORLD_HEIGHT; yy++) {
    if (registry.get(world.getBlock(x, yy, z)).opaque) return yy - 1;
  }
  return WORLD_HEIGHT - 1;
}

/** 单枚信标的完整状态（纯函数，供测试与缓存） */
export function beaconInfoAt(world: World, registry: BlockRegistry, x: number, y: number, z: number): BeaconInfo {
  const level = pyramidLevel(world, registry, x, y, z);
  const topY = skyTopAt(world, registry, x, y, z);
  // 整列无遮挡时 topY 抵达建筑高度顶；任何实心块都会压低 topY 并熄灭信标
  return { x, y, z, level, active: level > 0 && topY >= WORLD_HEIGHT - 1, topY };
}

export class BeaconStore {
  private readonly entries = new Map<string, BeaconInfo>();
  /** P8-B：坐标键 → 玩家选择（缺省 = 按当前等级推导默认值） */
  private readonly selections = new Map<string, BeaconSelection>();
  private acc = 0;
  private cursor = 0;
  private readonly beaconId: number;
  /** 结构 / 状态变化计数；渲染层据此重建（静止时零开销） */
  revision = 0;

  constructor(
    private readonly world: World,
    private readonly registry: BlockRegistry,
    events?: EventService,
  ) {
    this.beaconId = registry.byNameGet('beacon')?.id ?? -1;
    // 事件驱动：玩家摆放 / 破坏（含爆炸、坠落物连带）即时生效
    events?.on('block:place', ({ x, y, z, block }) => {
      if (block === this.beaconId) this.put(x, y, z);
    });
    events?.on('block:break', ({ x, y, z, block }) => {
      if (block !== this.beaconId) return;
      const key = beaconKey(x, y, z);
      const hadEntry = this.entries.delete(key);
      const hadSel = this.selections.delete(key);
      if (hadEntry || hadSel) this.revision++;
    });
    // 区块卸载：丢弃该区块列内的信标「条目」，避免远方已卸载区块的光柱 / 增益残留。
    // selections 是玩家的显式选择（随存档持久化），刻意不随区块卸载清除。
    events?.on('chunk:unloaded', ({ cx, cz }) => {
      if (this.forgetChunk(cx, cz)) this.revision++;
    });
  }

  /** 删除某区块列内的信标条目；返回是否真的删过（不触碰 selections） */
  private forgetChunk(cx: number, cz: number): boolean {
    const x0 = cx * CS;
    const z0 = cz * CS;
    let removed = false;
    for (const [key, e] of this.entries) {
      if (e.x >= x0 && e.x < x0 + CS && e.z >= z0 && e.z < z0 + CS) {
        this.entries.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  /** 已发现的信标数（含未激活；调试 / 冒烟口径） */
  get size(): number {
    return this.entries.size;
  }

  /** 按坐标取条目（面板等需要精确位置的调用；未发现返回 null） */
  at(x: number, y: number, z: number): BeaconInfo | null {
    return this.entries.get(beaconKey(x, y, z)) ?? null;
  }

  all(): BeaconInfo[] {
    return [...this.entries.values()].sort((a, b) => beaconKey(a.x, a.y, a.z).localeCompare(beaconKey(b.x, b.y, b.z)));
  }

  /**
   * 周期更新：节流后每次轮询扫描少量已加载区块（读档恢复 + 绕过事件的改动兜底）。
   * centerX / centerZ 目前只用于未来扩充值域，本轮全量轮询已加载区块。
   */
  update(dt: number, _centerX = 0, _centerZ = 0): void {
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.acc = 0;
    const chunks = [...this.world.chunks.values()];
    if (chunks.length === 0) return;
    // 每拍扫 3 个区块：已加载约百级区块时，一轮 ~8s，远小于任何玩法反馈窗口
    for (let i = 0; i < 3; i++) {
      const chunk = chunks[this.cursor % chunks.length];
      this.cursor++;
      this.scanChunk(chunk);
    }
  }

  private scanChunk(chunk: { cx: number; cz: number; data: Uint16Array }): void {
    const x0 = chunk.cx * CS;
    const z0 = chunk.cz * CS;
    const data = chunk.data;
    const area = CS * CS;
    // 先扫描区块数据：仍存在的信标交给 put() 做字段级比较，level/active/topY 没变就不 bump。
    // 不能「先全删再全加」——那样每轮轮询都会无条件 bump 两次 revision，光柱会周期性全量重建。
    const found = new Set<string>();
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== this.beaconId) continue;
      const x = x0 + (i % CS);
      const z = z0 + (Math.floor(i / CS) % CS);
      const y = Math.floor(i / area);
      found.add(beaconKey(x, y, z));
      this.put(x, y, z);
    }
    // 再清理「坐标落在本区块、但区块数据里已不存在」的旧条目（绕过 block:break 的改动兜底）。
    let removed = false;
    for (const [key, e] of this.entries) {
      if (found.has(key)) continue;
      if (e.x >= x0 && e.x < x0 + CS && e.z >= z0 && e.z < z0 + CS) {
        this.entries.delete(key);
        removed = true;
      }
    }
    if (removed) this.revision++;
  }

  private put(x: number, y: number, z: number): void {
    const info = beaconInfoAt(this.world, this.registry, x, y, z);
    const key = beaconKey(x, y, z);
    const prev = this.entries.get(key);
    if (prev && prev.level === info.level && prev.active === info.active && prev.topY === info.topY) return;
    this.entries.set(key, info);
    this.revision++;
  }

  // ---------- P8-B 效果选择 ----------

  /**
   * 该信标当前「实际生效」的选择；无记录时按当前金字塔等级推导默认值。
   * 已发现但未满四级时，第二效果收敛为 null。尚未发现（读档先于区块扫描）时
   * 原样返回存档偏好，保证存档往返不丢选择。
   */
  selectionAt(x: number, y: number, z: number): BeaconSelection {
    const key = beaconKey(x, y, z);
    const stored = this.selections.get(key);
    const entry = this.entries.get(key);
    if (stored) {
      if (entry && entry.level < BEACON_MAX_LEVEL) {
        return { primary: stored.primary, secondary: this.effectiveSecondary(entry.level, stored.secondary) };
      }
      return { ...stored };
    }
    return defaultBeaconSelection(entry?.level ?? 0);
  }

  /** 按金字塔等级收敛第二效果：仅四级且偏好为 regeneration 时生效 */
  private effectiveSecondary(level: number, preferred: BeaconSecondary | null): BeaconSecondary | null {
    return level >= BEACON_MAX_LEVEL && preferred === 'regeneration' ? 'regeneration' : null;
  }

  /**
   * 面板写入；返回值是按当前等级收敛后的「生效选择」。
   * 四级时第二效果以本次入参为准（可显式关闭）；未满级时面板不渲染第二效果按钮，
   * 入参 secondary 只是当前生效值（必为 null），此时保留玩家此前在四级写下的偏好，
   * 避免点一下第一效果就把再生选择永久抹掉。
   */
  setSelection(x: number, y: number, z: number, sel: BeaconSelection): BeaconSelection {
    const key = beaconKey(x, y, z);
    const level = this.entries.get(key)?.level ?? 0;
    const primary = isBeaconPrimary(sel.primary) ? sel.primary : 'haste';
    const prev = this.selections.get(key);
    let secondary: BeaconSecondary | null;
    if (level >= BEACON_MAX_LEVEL) {
      secondary = sel.secondary === 'regeneration' ? 'regeneration' : null;
    } else {
      secondary = prev?.secondary ?? (sel.secondary === 'regeneration' ? 'regeneration' : null);
    }
    const stored: BeaconSelection = { primary, secondary };
    if (!prev || prev.primary !== stored.primary || prev.secondary !== stored.secondary) {
      this.selections.set(key, stored);
      this.revision++;
    }
    return { primary, secondary: this.effectiveSecondary(level, secondary) };
  }

  /** 存档快照：逐条保存显式选择；未记录的信标读档后按当前等级推导默认值 */
  serialize(): BeaconsSave {
    const cells: [string, BeaconSelection][] = [];
    for (const [key, sel] of this.selections) cells.push([key, { ...sel }]);
    return { v: 1, cells };
  }

  /** 读档恢复：仅接受合法条目，未知坐标先记下，信标被发现后照常生效 */
  restore(save: BeaconsSave): void {
    for (const [key, sel] of save.cells) {
      if (!isBeaconPrimary(sel.primary) || !isBeaconSecondary(sel.secondary)) continue;
      this.selections.set(key, { primary: sel.primary, secondary: sel.secondary });
    }
    this.revision++;
  }

  /**
   * 距离玩家最近的作用中信标（球面判定，半径随金字塔等级）。
   * 同等距离取字典序最小的键，保证确定性。
   */
  nearest(px: number, py: number, pz: number): BeaconInfo | null {
    let best: BeaconInfo | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const e of this.entries.values()) {
      if (!e.active) continue;
      const r = beaconRange(e.level);
      const dx = e.x + 0.5 - px;
      const dy = e.y + 1 - py;
      const dz = e.z + 0.5 - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r * r) continue;
      const key = beaconKey(e.x, e.y, e.z);
      if (d2 < bestD || (d2 === bestD && best !== null && key < beaconKey(best.x, best.y, best.z))) {
        best = e;
        bestD = d2;
      }
    }
    return best;
  }
}
