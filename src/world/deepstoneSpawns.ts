/**
 * 深岩之脉 P6：地下带实体接线（纯逻辑，不依赖 three / DOM / World）。
 *
 * 把 Y 轴分层从「方块 / 光源 / 遗物 / HUD」延伸到「生物」：不同地下带
 * 有各自的确定性刷怪表，让深度真正影响遭遇内容。
 *
 * 契约（与前面各批次一致）：
 * - 带判定复用 `caveColumnAtInto` + `depthBandInColumnInto`，与 `decorateDeepstone`、
 *   `deepstoneSense` **逐位同源**；中性 humidity 只影响 intensity 不影响 layer；
 * - 全部走 `villageHash`，**零新增随机源**（相对原 `pickHostileType` 的 `Math.random`
 *   这条路径反而更确定）；零新增方块 id / tile / 存档字段 / 依赖；
 * - 只从既有 `HOSTILE_SPAWN.pool` 里选类型，**不新增模型 / 行为树 / 实体 id**，
 *   因此 AI 服务、掉落、联机实体协议一律不动；
 * - 全部走 Into 缓冲，逐次零分配；`x/z` 由调用方做规范坐标（`planet.wrapBlock`）。
 *
 * 为什么用回调注入而不是在 entity.ts 里 import 本模块：实体层不该感知内容面的
 * 开关与 seed，组装根把 `(seed, 坐标)` 的纯判定包成 `caveMobAt` 传进去即可，
 * 关闭态不传回调，`trySpawnHostile` 逐字符走原路径。
 */

import { HOSTILE_SPAWN } from '../core/tuning';
import { villageHash } from '../core/village';
import {
  type CaveBandResult,
  type CaveColumn,
  type CaveLayerId,
  CAVE_LAYERS,
  caveColumnAtInto,
  depthBandInColumnInto,
  makeCaveBandResult,
  makeCaveColumn,
} from './caveLayers';

/** 单条刷新项：既有实体类型 id + 权重 */
export interface DeepstoneSpawnEntry {
  typeId: string;
  weight: number;
}

/**
 * 三带刷怪表：湿冷滴水带偏蜘蛛 / 僵尸，菌光带偏蜘蛛 / 苦力怕，
 * 熔核带偏苦力怕 / 骷髅。全部是 `HOSTILE_SPAWN.pool` 内已注册的类型。
 */
export const DEEPSTONE_SPAWNS: Readonly<Record<CaveLayerId, readonly DeepstoneSpawnEntry[]>> = {
  dripstone: [
    { typeId: 'spider', weight: 5 },
    { typeId: 'zombie', weight: 3 },
    { typeId: 'skeleton', weight: 1 },
  ],
  fungal: [
    { typeId: 'spider', weight: 4 },
    { typeId: 'creeper', weight: 4 },
    { typeId: 'zombie', weight: 1 },
  ],
  core: [
    { typeId: 'creeper', weight: 5 },
    { typeId: 'skeleton', weight: 3 },
    { typeId: 'spider', weight: 1 },
  ],
};

/** 供守卫 / 测试核对的全量类型 id（顺序稳定） */
export const DEEPSTONE_SPAWN_TYPES: readonly string[] = [
  ...new Set(Object.values(DEEPSTONE_SPAWNS).flat().map((e) => e.typeId)),
];

export interface DeepstoneSpawnBuffer {
  col: CaveColumn;
  band: CaveBandResult;
  /** 列缓存键：同列连续调用免重算 12 次哈希（与感知层同口径，键在调用方缓冲里） */
  colSeed: number;
  colX: number;
  colZ: number;
}

export function makeDeepstoneSpawnBuffer(): DeepstoneSpawnBuffer {
  return {
    col: makeCaveColumn(),
    band: makeCaveBandResult(),
    // NaN 必然不等于任何有效键，保证首次调用一定计算列边界
    colSeed: Number.NaN,
    colX: Number.NaN,
    colZ: Number.NaN,
  };
}

const SALT_ROLL = 0x5e22a0;

/**
 * 某规范坐标属于地下带时，返回该带确定性选出的**既有**实体类型 id；否则 null。
 * 返回 null 时调用方应回落到原有全局敌对池（`pickHostileType`），保证关闭态
 * 与地表落点零影响。
 */
export function deepstoneMobAtInto(
  buf: DeepstoneSpawnBuffer,
  seed: number,
  x: number,
  y: number,
  z: number,
): string | null {
  if (buf.colSeed !== seed || buf.colX !== x || buf.colZ !== z) {
    caveColumnAtInto(x, z, seed, buf.col);
    buf.colSeed = seed;
    buf.colX = x;
    buf.colZ = z;
  }
  depthBandInColumnInto(Math.floor(y), buf.col, 0.5, buf.band);
  const layer = buf.band.layer;
  if (layer === null) return null;
  const pool = DEEPSTONE_SPAWNS[layer];
  let total = 0;
  for (const e of pool) total += e.weight;
  let r = villageHash(seed, x, Math.floor(y), z, SALT_ROLL) * total;
  for (const e of pool) {
    r -= e.weight;
    if (r < 0) return e.typeId;
  }
  return pool[pool.length - 1].typeId;
}

/** 便捷入口（每次新建缓冲；逐帧热路径请用 Into 版本） */
export function deepstoneMobAt(seed: number, x: number, y: number, z: number): string | null {
  return deepstoneMobAtInto(makeDeepstoneSpawnBuffer(), seed, x, y, z);
}

/**
 * 供组装根生成回调：绑定 seed 与复用缓冲，闭包只创建一次。
 * `isKnown` 由调用方注入（查 `EntityManager.getType`），未注册类型回落 null，
 * 避免把内容面的类型假设硬塞进实体层。
 */
export function makeCaveMobResolver(
  seed: number,
  isKnown: (typeId: string) => boolean,
): (x: number, y: number, z: number) => string | null {
  const buf = makeDeepstoneSpawnBuffer();
  return (x, y, z) => {
    const id = deepstoneMobAtInto(buf, seed, x, y, z);
    return id && isKnown(id) ? id : null;
  };
}

/** 调试 / F3 用：给定带的候选表（只读引用，不分配） */
export function spawnPoolFor(layer: CaveLayerId): readonly DeepstoneSpawnEntry[] {
  return DEEPSTONE_SPAWNS[layer];
}

/**
 * 数据契约自检：类型必须全部在既有敌对池内、权重为正、三带齐全。
 * 供测试与组装期守卫调用，避免新增带时静默漏配。
 */
export function deepstoneSpawnContractOk(): boolean {
  if (Object.keys(DEEPSTONE_SPAWNS).length !== CAVE_LAYERS.length) return false;
  for (const layer of CAVE_LAYERS) {
    const pool = DEEPSTONE_SPAWNS[layer.id];
    if (!pool || pool.length === 0) return false;
    for (const e of pool) {
      if (e.weight <= 0 || !HOSTILE_SPAWN.pool.includes(e.typeId)) return false;
    }
  }
  return true;
}
