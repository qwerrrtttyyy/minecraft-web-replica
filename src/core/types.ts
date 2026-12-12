/** 全局共享类型与常量 */

export type BlockId = number;

/** 游戏模式：创造（无限方块、瞬间破坏） / 生存（生命、饥饿、掉落、怪物） */
export type GameMode = 'creative' | 'survival';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** 体素世界尺寸常量 */
export const CHUNK_SIZE = 16;
/**
 * 世界的硬工程边界：16 × 16 = 256 格。
 * 这不是“无限高度”：区块 data / sky / block 采用连续定长缓冲，存档、光照 BFS、
 * 网格快照与联机坐标都需要一个可校验的上界。大陆山体通常停在 y≈170 以下，
 * 顶部保留 80+ 格用于建筑、飞行与防止树冠 / 密度地形越过边界。
 */
export const WORLD_HEIGHT = 256;
export const SEA_LEVEL = 30;
/** 网格化 / 剔除的竖向分段高度：16³ section 是渲染粒度的基本单位 */
export const SECTION_HEIGHT = 16;
/** 每个区块列的 section 数（WORLD_HEIGHT 必须是 SECTION_HEIGHT 的整数倍） */
export const SECTIONS = WORLD_HEIGHT / SECTION_HEIGHT;

/** 引擎系统接口：任何实现 update 的对象都可挂入主循环（扩展点） */
export interface System {
  readonly name?: string;
  update(dt: number, elapsed: number): void;
}

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 确定性伪随机（mulberry32），用于纹理与地形 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const chunkKey = (cx: number, cz: number) => `${cx},${cz}`;
/** chunkKey 的逆向解析：热路径用 slice 代替 split+map，不产生临时数组 */
export const parseChunkKey = (key: string): [number, number] => {
  const i = key.indexOf(',');
  return [+key.slice(0, i), +key.slice(i + 1)];
};
/**
 * 编辑来源（联机基础）：
 *  - `persist`：入存档差分（玩家放/挖、植物生长等）
 *  - `system`：不入存档的系统写入（火焰点燃/熄灭等，setBlock(record=false)）
 * 远端回放按同一语义应用，避免客户端把系统写入误记进自己的存档。
 */
export type EditSource = 'persist' | 'system';

/**
 * 远端编辑的坐标上限（联机回放）。对端可以发任意坐标串，超出即丢弃——
 * 否则一个 `1e300` 就能让世界在超远处建区块、并把畸形键写进存档差分。
 */
export const MAX_REMOTE_COORD = 1_000_000;

export const blockKey = (x: number, y: number, z: number) => `${x},${y},${z}`;
/**
 * blockKey 的逆向解析：热路径用 slice。
 * 联机回放会收到对端坐标串，所以这里按「必须是整数」收紧——`'1x,2y,3z'`、小数、
 * 科学计数法一概返回 null，避免把畸形键写进存档差分或刷出超远区块。
 */
export const parseBlockKey = (key: string): [number, number, number] | null => {
  const i = key.indexOf(',');
  if (i < 0) return null;
  const j = key.indexOf(',', i + 1);
  if (j < 0) return null;
  const x = +key.slice(0, i);
  const y = +key.slice(i + 1, j);
  const z = +key.slice(j + 1);
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
  return [x, y, z];
};

/** 渲染网格的最小单位：区块列 + 竖向 section 索引（0..SECTIONS-1） */
export const sectionKey = (cx: number, sy: number, cz: number) => `${cx},${sy},${cz}`;
/** sectionKey 的逆向解析：同样避开 split，热路径只做 slice */
export const parseSectionKey = (key: string): [number, number, number] => {
  const out: [number, number, number] = [0, 0, 0];
  parseSectionKeyInto(key, out);
  return out;
};
/** 可复用的写入版：每帧脏队列构建逐个解析、复用暂存数组，避免等量分配 */
export const parseSectionKeyInto = (key: string, out: [number, number, number]): void => {
  const i = key.indexOf(',');
  const j = key.indexOf(',', i + 1);
  out[0] = +key.slice(0, i);
  out[1] = +key.slice(i + 1, j);
  out[2] = +key.slice(j + 1);
};
/** 世界 y 坐标 → section 下标 */
export const sectionOfY = (y: number) => Math.floor(y / SECTION_HEIGHT);

/** N3：挖掘裂痕阶段数（0 = 无裂纹，1..9 逐层加深，与原版一致） */
export const CRACK_STAGES = 10;
export type CrackStage = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/**
 * 把浮点挖掘进度量化为裂痕阶段。
 * 纯函数（无 DOM / three 依赖），既给渲染层用，也给低帧率逻辑回归用；
 * progress 天然单调，dt 钳制只会改变推进速度，不会让阶段回退。
 */
export const quantizeCrackStage = (progress: number): CrackStage => {
  const raw = progress >= 1 ? CRACK_STAGES - 1 : Math.floor(progress * CRACK_STAGES);
  return Math.max(0, Math.min(CRACK_STAGES - 1, raw)) as CrackStage;
};
