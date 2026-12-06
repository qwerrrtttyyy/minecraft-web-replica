/**
 * 行星式世界：有限边长、X/Z 双轴周期回绕。
 *
 * 这里只定义坐标拓扑、规模与探索记录，不依赖 three / DOM。
 * 坐标分两种表示：
 *  - 规范坐标：[0, sizeBlocks)，用于区块存储、存档差分、结构哈希与联机；
 *  - 连续坐标：玩家 / 实体在接缝附近的局部位置，可以暂时小于 0 或大于边长，
 *    用于物理、相机、粒子和网格位置，避免走过边界时发生镜头跳变。
 */
import { CHUNK_SIZE, clamp } from '../core/types';

export type WorldKind = 'infinite' | 'planet';

export interface WorldDescriptor {
  type: WorldKind;
  /** 仅 planet 存在；单位为格，始终是 CHUNK_SIZE 与结构网格周期的整数倍 */
  size?: number;
}

export interface PlanetSizePreset {
  readonly id: 'small' | 'standard' | 'large';
  readonly label: string;
  readonly blocks: number;
  readonly description: string;
}

/**
 * 三档边长都能被 6 / 16 / 32 / 48 / 64 / 80 / 96 / 112 / 128 整除。
 * 因此树木、花丛、村庄、房屋、沉船与遗迹的候选网格在环绕接缝处同样闭合。
 */
export const PLANET_SIZE_PRESETS: readonly PlanetSizePreset[] = [
  { id: 'small', label: '小型', blocks: 13_440, description: '840 × 840 区块，适合完整环游' },
  { id: 'standard', label: '标准', blocks: 26_880, description: '1,680 × 1,680 区块，默认行星' },
  { id: 'large', label: '巨大', blocks: 53_760, description: '3,360 × 3,360 区块，长途探索' },
] as const;

export const DEFAULT_PLANET_SIZE = 26_880;
export const MIN_PLANET_SIZE = 13_440;
export const MAX_PLANET_SIZE = 53_760;

/** 16 × 16 探索扇区：一行 / 一列全部到访即完成一次纬线 / 经线环游。 */
export const JOURNEY_SECTORS = 16;

export function isPlanetSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && PLANET_SIZE_PRESETS.some((p) => p.blocks === value);
}

/** 解析存档 / 创建界面的世界配置；缺省为旧版无限世界。 */
export function normalizeWorldDescriptor(value: unknown): WorldDescriptor {
  if (!value || typeof value !== 'object') return { type: 'infinite' };
  const v = value as { type?: unknown; size?: unknown };
  if (v.type !== 'planet') return { type: 'infinite' };
  return { type: 'planet', size: isPlanetSize(v.size) ? v.size : DEFAULT_PLANET_SIZE };
}

export class PlanetTopology {
  readonly kind: WorldKind;
  readonly sizeBlocks: number;
  readonly sizeChunks: number;
  readonly enabled: boolean;

  constructor(descriptor: WorldDescriptor = { type: 'infinite' }) {
    const normalized = normalizeWorldDescriptor(descriptor);
    this.kind = normalized.type;
    this.enabled = normalized.type === 'planet';
    this.sizeBlocks = this.enabled ? (normalized.size ?? DEFAULT_PLANET_SIZE) : 0;
    this.sizeChunks = this.enabled ? this.sizeBlocks / CHUNK_SIZE : 0;
  }

  get descriptor(): WorldDescriptor {
    return this.enabled ? { type: 'planet', size: this.sizeBlocks } : { type: 'infinite' };
  }

  /** 整数方块坐标 → 规范坐标；经典无限世界恒等返回。 */
  wrapBlock(x: number): number {
    if (!this.enabled) return x;
    return ((Math.floor(x) % this.sizeBlocks) + this.sizeBlocks) % this.sizeBlocks;
  }

  /** 连续坐标回绕，保留小数（玩家 / 重生点存档用）。 */
  wrapCoord(x: number): number {
    if (!this.enabled) return x;
    return ((x % this.sizeBlocks) + this.sizeBlocks) % this.sizeBlocks;
  }

  /** 区块坐标 → 规范坐标；经典无限世界恒等返回。 */
  wrapChunk(cx: number): number {
    if (!this.enabled) return cx;
    return ((Math.floor(cx) % this.sizeChunks) + this.sizeChunks) % this.sizeChunks;
  }

  /** 结构候选格周期数。cell 必须整除行星边长（预置尺寸已保证）。 */
  gridPeriod(cell: number): number {
    return this.enabled ? this.sizeBlocks / cell : 0;
  }

  wrapGrid(gx: number, cell: number): number {
    if (!this.enabled) return gx;
    const period = this.gridPeriod(cell);
    return ((Math.floor(gx) % period) + period) % period;
  }

  /** 连续坐标到另一坐标的最短有向差（方块 / 区块通用，按模周期）。 */
  shortestDelta(from: number, to: number, period: number): number {
    if (!this.enabled) return to - from;
    let d = (to - from) % period;
    if (d > period / 2) d -= period;
    else if (d < -period / 2) d += period;
    return d;
  }

  blockDelta(from: number, to: number): number {
    return this.shortestDelta(this.wrapBlock(from), this.wrapBlock(to), this.sizeBlocks);
  }

  chunkDelta(from: number, to: number): number {
    return this.shortestDelta(this.wrapChunk(from), this.wrapChunk(to), this.sizeChunks);
  }

  /** 距出生点（规范坐标 0,0）的环形水平距离。 */
  spawnDistance(x: number, z: number): number {
    return Math.hypot(this.blockDelta(x, 0), this.blockDelta(z, 0));
  }

  /** 给定规范区块，选择离连续中心最近的周期副本（用于网格渲染）。 */
  nearestChunkCopy(canonical: number, center: number): number {
    if (!this.enabled) return canonical;
    return center + this.chunkDelta(center, canonical);
  }

  /**
   * 纬度气候：z=0 与 z=L 是同一处极地，z=L/2 是赤道；
   * z=L/4 与 3L/4 为温带。气候带沿 z 周期闭合，没有“世界边缘”。
   */
  latitude(z: number): number {
    if (!this.enabled) return 0;
    const zz = this.wrapBlock(z) / this.sizeBlocks;
    return Math.abs(zz * 2 - 1);
  }

  /** 行星温度场：噪声仍决定区域差异，纬度提供稳定的赤道（L/2）/ 极地（0）梯度。 */
  temperature(base: number, _x: number, z: number): number {
    if (!this.enabled) return base;
    const lat = this.latitude(z);
    const polar = clamp((lat - 0.58) / 0.38, 0, 1);
    const equatorial = 1 - clamp(lat / 0.35, 0, 1);
    return clamp(base - polar * 0.58 + equatorial * 0.035, 0, 1);
  }
}

export interface PlanetJourneySave {
  v: 1;
  sectors: number[];
  lines: string[];
}

/**
 * 环游记录：按 16×16 扇区探索。同一纬线一行 / 经线一列全部到访时授予一次环游。
 * 只存最多 256 个扇区与 32 条线，存档体积有固定上界。
 */
export class PlanetJourney {
  private readonly sectors = new Set<number>();
  private readonly lines = new Set<string>();

  constructor(
    private readonly topology: PlanetTopology,
    saved?: PlanetJourneySave | null,
  ) {
    if (saved && saved.v === 1) this.restore(saved);
  }

  private index(x: number, z: number): { index: number; row: number; col: number } | null {
    if (!this.topology.enabled) return null;
    const cell = this.topology.sizeBlocks / JOURNEY_SECTORS;
    const col = Math.min(JOURNEY_SECTORS - 1, Math.floor(this.topology.wrapBlock(x) / cell));
    const row = Math.min(JOURNEY_SECTORS - 1, Math.floor(this.topology.wrapBlock(z) / cell));
    return { index: row * JOURNEY_SECTORS + col, row, col };
  }

  /** 每帧 / 每 0.25s 调用；返回新扇区与首次完成的环游线。 */
  update(x: number, z: number): { entered: number | null; completed: string[] } {
    const at = this.index(x, z);
    if (!at) return { entered: null, completed: [] };
    let entered: number | null = null;
    if (!this.sectors.has(at.index)) {
      this.sectors.add(at.index);
      entered = at.index;
    }
    const completed: string[] = [];
    let rowFull = true;
    let colFull = true;
    for (let i = 0; i < JOURNEY_SECTORS; i++) {
      if (!this.sectors.has(at.row * JOURNEY_SECTORS + i)) rowFull = false;
      if (!this.sectors.has(i * JOURNEY_SECTORS + at.col)) colFull = false;
    }
    if (rowFull) {
      const line = `lat:${at.row}`;
      if (!this.lines.has(line)) {
        this.lines.add(line);
        completed.push(line);
      }
    }
    if (colFull) {
      const line = `lon:${at.col}`;
      if (!this.lines.has(line)) {
        this.lines.add(line);
        completed.push(line);
      }
    }
    return { entered, completed };
  }

  get visitedSectors(): number {
    return this.sectors.size;
  }

  get completedLines(): number {
    return this.lines.size;
  }

  reset(): void {
    this.sectors.clear();
    this.lines.clear();
  }

  serialize(): PlanetJourneySave | undefined {
    if (!this.topology.enabled) return undefined;
    return { v: 1, sectors: [...this.sectors].sort((a, b) => a - b), lines: [...this.lines].sort() };
  }

  restore(data: PlanetJourneySave): void {
    this.sectors.clear();
    this.lines.clear();
    if (!Array.isArray(data.sectors) || !Array.isArray(data.lines)) return;
    for (const n of data.sectors) {
      if (Number.isInteger(n) && n >= 0 && n < JOURNEY_SECTORS * JOURNEY_SECTORS) this.sectors.add(n);
    }
    for (const line of data.lines) {
      if (typeof line === 'string' && /^(lat|lon):\d{1,2}$/.test(line)) this.lines.add(line);
    }
  }
}
