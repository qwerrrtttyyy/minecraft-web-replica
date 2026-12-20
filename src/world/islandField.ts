/**
 * 岛屿生成场（B1）：低频噪声圈「群岛带」+ 网格哈希确定性撒岛。
 *
 * 写法照抄 `continentalField`：模块级 Map 缓存 + evictOldest + 只依赖 seed / 坐标 / 行星拓扑，
 * 不依赖生成顺序、Math.random 或系统时间，主线程与 Worker 可逐位复刻。
 *
 * - 群岛带由低频 fBm 挑出，并用另一路低频场做「陆地代理」避开大陆板块；
 * - 网格单元 + 整数哈希确定每个岛的 cx / cz / radius / kind，不是纯噪声阈值（否则岛会糊成一片）；
 * - 岛心相位取低频场，相邻网格的岛心沿平滑曲线排布，形成岛弧；
 * - 出生点周围 SPAWN_GUARD 格内不生成岛，保护固定 seed 采样与出生体验；
 * - 行星世界所有岛心与采样坐标都过 planet 的 wrapGrid / wrapCoord / blockDelta，环游一圈结果一致。
 */
import { smoothstep } from '../core/types';
import { Noise } from './noise';
import type { PlanetTopology } from './planet';

export type IslandKind = 'volcanic' | 'atoll' | 'sandbar';

export interface IslandSample {
  kind: IslandKind;
  /** 岛心世界格坐标（行星世界为规范坐标） */
  cx: number;
  cz: number;
  /** 半径（格） */
  radius: number;
  /** 该点相对岛心的归一化距离，>1.6 表示岛外 */
  r: number;
  /** 是否处于环礁的潟湖内（只有 kind==='atoll' 才有意义） */
  lagoon: boolean;
}

interface IslandDesc {
  cx: number;
  cz: number;
  radius: number;
  kind: IslandKind;
}

/** 撒岛网格边长（格）。384 整除全部行星预设边长，wrapGrid 回绕无余数。 */
const CELL = 384;
/** 出生点保护半径（格）：保护固定 seed 采样区与出生体验；生成器侧也据此做 unwarped 复核 */
export const ISLAND_SPAWN_GUARD = 96;
const SPAWN_GUARD = ISLAND_SPAWN_GUARD;
const CACHE_LIMIT = 4096;

/** 噪声实例按 (seed, 行星边长) 复用；无限世界 periodX=0 时 planetFbm2 退化为普通 fbm2。 */
const noiseCache = new Map<string, Noise>();
function noiseFor(seed: number, size: number): Noise {
  const key = `${seed}|${size}`;
  let n = noiseCache.get(key);
  if (!n) {
    n = new Noise((seed ^ 0x5a17c0de) | 0, size, size);
    noiseCache.set(key, n);
  }
  return n;
}

/** 整数坐标哈希 → [0,1)，纯 seed + 坐标派生，与生成顺序无关。 */
function hash01(a: number, b: number, salt: number, seed: number): number {
  let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(salt, 83492791) ^ seed) | 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h ^= h >>> 13;
  h ^= h >>> 7;
  return (h >>> 0) / 4294967296;
}

function field(n: Noise, x: number, z: number, octaves: number, period: number): number {
  return n.planetFbm2(x, z, octaves, 2, 0.5, period);
}

/** 与 continentalCache 同款淘汰：超限时丢最旧的四分之一，避免周期性重算尖峰。 */
function evictOldest(cache: Map<string, IslandDesc | null>): void {
  if (cache.size < CACHE_LIMIT) return;
  let drop = cache.size >> 2;
  if (drop < 1) drop = 1;
  for (const k of cache.keys()) {
    cache.delete(k);
    if (--drop <= 0) break;
  }
}

/** 单元缓存：key 含 seed 与规范格坐标（行星再带边长），确保不同 seed / 不同拓扑互不串味。 */
const cellCache = new Map<string, IslandDesc | null>();

/** 取某网格的岛（null = 该网格不成岛）；行星世界先 wrapGrid 到规范格再派生，保证回绕一致。 */
function islandInCell(seed: number, gx: number, gz: number, planet?: PlanetTopology): IslandDesc | null {
  const size = planet?.enabled ? planet.sizeBlocks : 0;
  const cgx = planet?.enabled ? planet.wrapGrid(gx, CELL) : gx;
  const cgz = planet?.enabled ? planet.wrapGrid(gz, CELL) : gz;
  const key = `${seed}|${cgx}|${cgz}|${size}`;
  const cached = cellCache.get(key);
  if (cached !== undefined) return cached;

  let desc: IslandDesc | null = null;
  const n = noiseFor(seed, size);
  const bx = cgx * CELL + CELL / 2;
  const bz = cgz * CELL + CELL / 2;
  // 群岛带：低频挑出深海带，再乘上「陆地代理」的反相权重避开大陆板块。
  const beltRaw = field(n, bx / 1100 + 3.7, bz / 1100 - 8.2, 3, 1100);
  const landProxy = field(n, bx / 900 - 15.3, bz / 900 + 21.6, 3, 900);
  const belt = smoothstep(0.02, 0.3, beltRaw) * (1 - smoothstep(0.25, 0.5, landProxy));
  if (belt > 0 && hash01(cgx, cgz, 0x1a2b, seed) < belt * 0.92) {
    // 岛弧：相邻网格取相近的低频相位，岛心沿一条平滑曲线排布而非随机撒点。
    const arc = field(n, bx / 1700 - 6.1, bz / 1700 + 4.3, 2, 1700);
    const jx = (hash01(cgx, cgz, 0x2c3d, seed) - 0.5) * CELL * 0.5;
    const jz = (hash01(cgx, cgz, 0x3d4e, seed) - 0.5) * CELL * 0.5;
    let cx = bx + jx + Math.cos(arc * Math.PI) * CELL * 0.2;
    let cz = bz + jz + Math.sin(arc * Math.PI) * CELL * 0.2;
    if (planet?.enabled) {
      cx = planet.wrapCoord(cx);
      cz = planet.wrapCoord(cz);
    }
    const rnd = hash01(cgx, cgz, 0x4e5f, seed);
    const radius = 52 + rnd * 62;
    const kr = hash01(cgx, cgz, 0x5f60, seed);
    const kind: IslandKind = kr < 0.42 ? 'atoll' : kr < 0.74 ? 'volcanic' : 'sandbar';
    desc = { cx, cz, radius, kind };
  }

  evictOldest(cellCache);
  cellCache.set(key, desc);
  return desc;
}

/** 两点在给定拓扑下的最短轴向距离（无限世界即普通差值）。 */
function axisDelta(planet: PlanetTopology | undefined, from: number, to: number): number {
  return planet?.enabled ? planet.blockDelta(from, to) : to - from;
}

/**
 * 返回该世界点所属岛的样本；岛外返回 r>1.6 的样本（供调用方跳过），该区域无岛场返回 null。
 * 采样坐标在行星世界先过 wrapCoord，出生点保护用 spawnDistance（自带双轴回绕）。
 */
export function islandFieldAt(seed: number, wx: number, wz: number, planet?: PlanetTopology): IslandSample | null {
  const px = planet?.enabled ? planet.wrapCoord(wx) : wx;
  const pz = planet?.enabled ? planet.wrapCoord(wz) : wz;
  const dist = planet?.enabled ? planet.spawnDistance(px, pz) : Math.hypot(px, pz);
  if (dist < SPAWN_GUARD) return null;

  const gx = Math.floor(px / CELL);
  const gz = Math.floor(pz / CELL);
  let best: IslandDesc | null = null;
  let bestR = Infinity;
  // 1.6×最大半径 182 < CELL，邻域 3×3 足以覆盖所有能影响该点的岛（像跨区块树做邻域扫描）。
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const desc = islandInCell(seed, gx + dx, gz + dz, planet);
      if (!desc) continue;
      const ddx = axisDelta(planet, px, desc.cx);
      const ddz = axisDelta(planet, pz, desc.cz);
      const r = Math.hypot(ddx, ddz) / desc.radius;
      if (r < bestR) {
        bestR = r;
        best = desc;
      }
    }
  }
  if (!best) return null;
  const lagoon = best.kind === 'atoll' && bestR < 0.58;
  return { kind: best.kind, cx: best.cx, cz: best.cz, radius: best.radius, r: bestR, lagoon };
}
