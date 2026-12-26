/**
 * 行星式世界：有限边长、X/Z 双轴周期回绕。
 * 不依赖 three / DOM，可被生成器、存档、联机与插件共同使用。
 *
 * 规范坐标 [0, sizeBlocks) 用于区块存储、存档差分、结构哈希和联机；
 * 玩家 / 实体在接缝附近保留连续坐标，用于物理、相机、粒子和网格位置。
 */
import { CHUNK_SIZE, clamp } from '../core/types';

export type WorldKind = 'infinite' | 'planet';

export type WorldDescriptor =
  | { type: 'infinite'; size?: undefined }
  | {
      type: 'planet';
      /** 单位为格，必须是 CHUNK_SIZE 与内容网格周期的整数倍 */
      size?: number;
    };

export interface PlanetSizePreset {
  readonly id: 'small' | 'standard' | 'large';
  readonly label: string;
  readonly blocks: number;
  readonly description: string;
}

/** 三档边长均可被 6/16/32/48/64/80/96/112/128 整除。 */
export const PLANET_SIZE_PRESETS: readonly PlanetSizePreset[] = [
  { id: 'small', label: '小型', blocks: 13_440, description: '840 × 840 区块，适合完整环游' },
  { id: 'standard', label: '标准', blocks: 26_880, description: '1,680 × 1,680 区块，默认行星' },
  { id: 'large', label: '巨大', blocks: 53_760, description: '3,360 × 3,360 区块，长途探索' },
] as const;

export const DEFAULT_PLANET_SIZE = 26_880;
export const MIN_PLANET_SIZE = 13_440;
export const MAX_PLANET_SIZE = 53_760;
export const JOURNEY_SECTORS = 16;

export function isPlanetSize(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    PLANET_SIZE_PRESETS.some((preset) => preset.blocks === value)
  );
}

/** 解析存档 / 创建界面的世界配置；缺省为旧版无限世界。 */
export function normalizeWorldDescriptor(value: unknown): WorldDescriptor {
  if (!value || typeof value !== 'object') return { type: 'infinite' };
  const world = value as { type?: unknown; size?: unknown };
  if (world.type !== 'planet') return { type: 'infinite' };
  return { type: 'planet', size: isPlanetSize(world.size) ? world.size : DEFAULT_PLANET_SIZE };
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

  wrapBlock(x: number): number {
    if (!this.enabled) return x;
    return ((Math.floor(x) % this.sizeBlocks) + this.sizeBlocks) % this.sizeBlocks;
  }

  /** 连续坐标回绕，保留小数（玩家 / 重生点存档用）。 */
  wrapCoord(x: number): number {
    if (!this.enabled) return x;
    return ((x % this.sizeBlocks) + this.sizeBlocks) % this.sizeBlocks;
  }

  wrapChunk(cx: number): number {
    if (!this.enabled) return cx;
    return ((Math.floor(cx) % this.sizeChunks) + this.sizeChunks) % this.sizeChunks;
  }

  gridPeriod(cell: number): number {
    return this.enabled ? this.sizeBlocks / cell : 0;
  }

  wrapGrid(gx: number, cell: number): number {
    if (!this.enabled) return gx;
    const period = this.gridPeriod(cell);
    return ((Math.floor(gx) % period) + period) % period;
  }

  shortestDelta(from: number, to: number, period: number): number {
    if (!this.enabled) return to - from;
    let delta = (to - from) % period;
    if (delta > period / 2) delta -= period;
    else if (delta < -period / 2) delta += period;
    return delta;
  }

  blockDelta(from: number, to: number): number {
    return this.shortestDelta(this.wrapBlock(from), this.wrapBlock(to), this.sizeBlocks);
  }

  chunkDelta(from: number, to: number): number {
    return this.shortestDelta(this.wrapChunk(from), this.wrapChunk(to), this.sizeChunks);
  }

  spawnDistance(x: number, z: number): number {
    return Math.hypot(this.blockDelta(x, 0), this.blockDelta(z, 0));
  }

  nearestChunkCopy(canonical: number, center: number): number {
    if (!this.enabled) return canonical;
    return center + this.chunkDelta(center, canonical);
  }

  /** 插件 / 联机使用的规范连续坐标；无限世界保持原值。 */
  canonical(x: number, z: number): { x: number; z: number } {
    return { x: this.wrapCoord(x), z: this.wrapCoord(z) };
  }

  /** 两点沿双轴环面的最短欧氏距离；无限世界即普通欧氏距离。 */
  distance(x1: number, z1: number, x2: number, z2: number): number {
    if (!this.enabled) return Math.hypot(x2 - x1, z2 - z1);
    return Math.hypot(this.blockDelta(x1, x2), this.blockDelta(z1, z2));
  }

  /** z=0/L 为极地，z=L/2 为赤道；气候带也随拓扑闭合。 */
  latitude(z: number): number {
    if (!this.enabled) return 0;
    const zz = this.wrapBlock(z) / this.sizeBlocks;
    return Math.abs(zz * 2 - 1);
  }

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

/** 16×16 探索扇区；一行 / 一列全部到访即完成一次纬线 / 经线环游。 */
export class PlanetJourney {
  private readonly sectors = new Set<number>();
  private readonly lines = new Set<string>();

  constructor(
    private readonly topology: PlanetTopology,
    saved?: PlanetJourneySave | null,
  ) {
    if (saved?.v === 1) this.restore(saved);
  }

  private index(x: number, z: number): { index: number; row: number; col: number } | null {
    if (!this.topology.enabled) return null;
    const cell = this.topology.sizeBlocks / JOURNEY_SECTORS;
    const col = Math.min(JOURNEY_SECTORS - 1, Math.floor(this.topology.wrapBlock(x) / cell));
    const row = Math.min(JOURNEY_SECTORS - 1, Math.floor(this.topology.wrapBlock(z) / cell));
    return { index: row * JOURNEY_SECTORS + col, row, col };
  }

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

  serialize(): PlanetJourneySave | undefined {
    if (!this.topology.enabled) return undefined;
    return { v: 1, sectors: [...this.sectors].sort((a, b) => a - b), lines: [...this.lines].sort() };
  }

  restore(data: PlanetJourneySave): void {
    this.sectors.clear();
    this.lines.clear();
    if (!Array.isArray(data.sectors) || !Array.isArray(data.lines)) return;
    for (const index of data.sectors) {
      if (Number.isInteger(index) && index >= 0 && index < JOURNEY_SECTORS * JOURNEY_SECTORS) {
        this.sectors.add(index);
      }
    }
    for (const line of data.lines) {
      if (typeof line === 'string' && /^(lat|lon):\d{1,2}$/.test(line)) this.lines.add(line);
    }
  }
}
