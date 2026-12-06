/**
 * 地质灾害改写纯逻辑（1.7.0-alpha.2「地脉苏醒」）。
 *
 * 本模块只产出「写什么、写在哪、是否持久」的条目，不碰 World / three.js / 注册表：
 * 组装根负责把 material 映射成方块 id 并调用 world.setBlock。
 * 这样地形改写规则可被 Vitest 直吃，且与方块 id 预算完全解耦（本轮零新增 id）。
 *
 * 双真源约定：
 *  - 灾害状态由 geology.ts 的 seed + dayCount 推导，读档后不重放；
 *  - 已落盘的持久改写本身就是结果，读档后不再二次破坏；
 *  - record=false 的瞬时水面不进 edits，重载即消失，消退时另写回 air。
 */

import { GEO } from '../core/tuning';
import { SEA_LEVEL, clamp, lerp } from '../core/types';
import type { GeoPoint, GeologySnapshot, GeoZone } from './geology';

/** 海洋 / 沿海群系（与 BIOME_PROFILES 的 27 群系名对齐，只读不修改） */
const OCEAN_BIOMES = new Set([
  'ocean',
  'deep_ocean',
  'coral_reef',
  'kelp_forest',
  'frozen_ocean',
  'beach',
  'palm_beach',
  'mangrove',
]);

/** 群系名 → 地带：组装根把 generator.biomeAt 的结果喂进来 */
export function classifyZone(biome: string): GeoZone {
  if (biome === 'volcano') return 'volcano';
  if (OCEAN_BIOMES.has(biome)) return 'ocean';
  return 'land';
}

/** 语义材料：由组装根映射到既有方块 id（不新增任何 id） */
export type GeoMaterial =
  | 'air'
  | 'gravel'
  | 'stone'
  | 'volcanic_rock'
  | 'magma_crust'
  | 'black_sand'
  | 'sand'
  | 'water';

export interface GeoWrite {
  x: number;
  y: number;
  z: number;
  material: GeoMaterial;
  /** true = 记入 edits 差分（不可逆）；false = 瞬时表现，不进存档 */
  record: boolean;
}

/** 稳定格点哈希：无 Math.random，同 seed + 格点恒定 */
function cellHash(seed: number, cx: number, cz: number): number {
  let h = (seed ^ Math.imul(cx, 0x1f123bb5) ^ Math.imul(cz, 0x5f356495)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) | 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * 断层强度场：独立低频平滑值噪声，不进 BIOME_PROFILES、不改 27 个群系谓词。
 * 返回 0~1，> faultThreshold 的列才会开裂。
 */
export function faultStrength(seed: number, x: number, z: number): number {
  const gx = x / GEO.faultScale;
  const gz = z / GEO.faultScale;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const tx = gx - ix;
  const tz = gz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = cellHash(seed, ix, iz);
  const b = cellHash(seed, ix + 1, iz);
  const c = cellHash(seed, ix, iz + 1);
  const d = cellHash(seed, ix + 1, iz + 1);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sz);
}

/** 地表高度查询（由组装根注入 generator.surfaceHeight） */
export type SurfaceAt = (x: number, z: number) => number;

/**
 * 地震改写：沿断层方向开裂、两侧错动、局部塌陷，裂缝露出既有地层。
 * 全部 record=true —— 生存挑战口径下地形破坏不可逆，写进 edits 差分。
 */
export function quakeWrites(
  seed: number,
  epicenter: GeoPoint,
  magnitude: number,
  surfaceAt: SurfaceAt,
): GeoWrite[] {
  const out: GeoWrite[] = [];
  const angle = cellHash(seed, 7, 13) * Math.PI * 2;
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  const span = Math.round(GEO.quakeRadius * (0.6 + magnitude * 0.6));
  const limit = GEO.maxWritesPerEvent;

  for (let i = -span; i <= span && out.length < limit; i++) {
    const x = Math.round(epicenter.x + dx * i);
    const z = Math.round(epicenter.z + dz * i);
    if (faultStrength(seed, x, z) < GEO.faultThreshold) continue;
    const y = Math.round(surfaceAt(x, z));
    if (y < 2 || y >= 78) continue;
    // 主裂缝：从地表往下 1~3 格挖空
    const depth = 1 + (Math.floor(cellHash(seed, x, z) * 3) % 3);
    for (let d = 0; d < depth && out.length < limit; d++) {
      out.push({ x, y: y - d, z, material: 'air', record: true });
    }
    // 断层一侧抬升（圆石 / 碎石），一侧保持：制造可见错动
    if (out.length < limit && cellHash(seed, x + 31, z - 17) > 0.55) {
      out.push({ x: x + 1, y, z, material: 'gravel', record: true });
    }
    // 支撑失效：少数列把表层整格打掉，形成塌陷坑
    if (out.length < limit && cellHash(seed, x - 5, z + 9) > 0.82) {
      out.push({ x, y: y - depth, z, material: 'air', record: true });
    }
  }
  return out;
}

/**
 * 火山喷发改写：复用 230~255 段既有火山方块，按距火山口半径分层铺开。
 * 中心熔岩壳（发光）→ 火山岩 → 黑沙，全部 record=true。
 */
export function eruptionWrites(
  seed: number,
  center: GeoPoint,
  intensity: number,
  surfaceAt: SurfaceAt,
): GeoWrite[] {
  const out: GeoWrite[] = [];
  const radius = Math.round(GEO.eruptionRadius * (0.6 + intensity * 0.6));
  const limit = GEO.maxWritesPerEvent;
  for (let dz = -radius; dz <= radius && out.length < limit; dz++) {
    for (let dx = -radius; dx <= radius && out.length < limit; dx++) {
      const dist = Math.hypot(dx, dz);
      if (dist > radius) continue;
      const x = center.x + dx;
      const z = center.z + dz;
      const roll = cellHash(seed, x, z);
      if (roll < 0.35) continue; // 稀疏铺开，避免整块圆盘被抹平
      const y = Math.round(surfaceAt(x, z));
      if (y < 2 || y >= 78) continue;
      const material: GeoMaterial =
        dist < radius * 0.35 ? 'magma_crust' : dist < radius * 0.7 ? 'volcanic_rock' : 'black_sand';
      out.push({ x, y, z, material, record: true });
    }
  }
  return out;
}

/**
 * 海啸改写：波前水面是瞬时（record=false），上岸冲刷 / 沉积才持久（record=true）。
 * 返回两组条目，组装根在消退阶段用 clearTransientWrites 把瞬时水面写回 air。
 */
export function tsunamiWrites(
  seed: number,
  front: GeoPoint,
  direction: number,
  intensity: number,
  surfaceAt: SurfaceAt,
): { persistent: GeoWrite[]; transient: GeoWrite[] } {
  const persistent: GeoWrite[] = [];
  const transient: GeoWrite[] = [];
  const span = Math.round(GEO.tsunamiSpan * (0.6 + intensity * 0.6));
  const height = Math.round(1 + intensity * GEO.tsunamiHeight);
  const limit = GEO.maxWritesPerEvent;
  const along = direction >= 0 ? 1 : -1;

  for (let i = -span; i <= span && persistent.length + transient.length < limit; i++) {
    const x = front.x + i;
    const z = Math.round(front.z + along * i * 0.35);
    const ground = Math.round(surfaceAt(x, z));
    if (ground < 2 || ground >= 78) continue;
    // 高于波高的陆地不被波前触及：否则会在山顶悬空生成一层水。
    if (ground > SEA_LEVEL + height) continue;
    // 水面基准取「海平面与实际地表」的较高者：浅海从海面往上抬，
    // 已被淹到的低岸从地面往上铺，避免水块埋进地里或浮在半空。
    const surface = Math.max(SEA_LEVEL, ground);
    for (let h = 1; h <= height && persistent.length + transient.length < limit; h++) {
      transient.push({ x, y: surface + h, z, material: 'water', record: false });
    }
    // 上岸冲刷：低地被抹成沙 / 沉积层，持久
    if (cellHash(seed, x, z) > 0.45 && persistent.length < limit / 2) {
      persistent.push({ x, y: ground, z, material: 'sand', record: true });
    }
  }
  return { persistent, transient };
}

/** 消退时把瞬时水面还原为空气（同样 record=false，不污染存档） */
export function clearTransientWrites(writes: readonly GeoWrite[]): GeoWrite[] {
  return writes.map((w) => ({ x: w.x, y: w.y, z: w.z, material: 'air', record: false }));
}

/**
 * 分帧写入队列：每帧最多消费 budget 条，其余顺延。
 * 这是性能上限的硬依据——灾害集中改写不会一次性拉爆脏区块与 Greedy 重网格。
 */
export class GeoWriteQueue {
  private items: GeoWrite[] = [];
  private head = 0;

  get length(): number {
    return this.items.length - this.head;
  }

  enqueue(writes: readonly GeoWrite[]): void {
    for (const w of writes) this.items.push(w);
  }

  step(budget: number, apply: (w: GeoWrite) => void): number {
    const n = Math.min(Math.max(0, Math.floor(budget)), this.length);
    for (let i = 0; i < n; i++) {
      const w = this.items[this.head];
      this.head++;
      if (w) apply(w);
    }
    if (this.head === this.items.length) {
      this.items = [];
      this.head = 0;
    } else if (this.head > 1024) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return n;
  }

  clear(): void {
    this.items = [];
    this.head = 0;
  }

  /** 只读快照，供 F3 与测试观察 */
  peek(): readonly GeoWrite[] {
    return this.items.slice(this.head);
  }
}

/** 火山状态由地质快照派生（不新增运行时状态，读档后自然复现） */
export type VolcanoPhase = 'dormant' | 'stirring' | 'eruption' | 'cooling';
export function volcanoPhaseFor(snapshot: GeologySnapshot): VolcanoPhase {
  if (snapshot.kind !== 'eruption') return 'dormant';
  if (snapshot.phase === 'warning') return 'stirring';
  if (snapshot.phase === 'active') return 'eruption';
  return 'cooling';
}

/** 海啸波前进度 0~1，由阶段与强度确定性派生 */
export function tsunamiProgressFor(snapshot: GeologySnapshot): number {
  if (snapshot.kind !== 'tsunami') return 0;
  if (snapshot.phase === 'warning') return clamp(snapshot.intensity * 0.4, 0, 0.4);
  if (snapshot.phase === 'active') return clamp(0.4 + snapshot.intensity * 0.6, 0, 1);
  if (snapshot.phase === 'fading') return clamp(snapshot.intensity, 0, 1);
  return 0;
}
