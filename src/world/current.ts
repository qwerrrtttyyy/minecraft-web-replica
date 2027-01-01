/**
 * 洋流纯逻辑（「动态海洋与更真实的岛屿」内容更新 A3）。
 *
 * 照抄 wind.ts / geology.ts 的「环境轴」范式：方向 / 强度由 seed + 世界坐标 + 时间
 * 确定性派生，不依赖 three / DOM / World 活对象，不新增存档字段，绝不回写世界。
 * 1.6.11 P1 移除流光水面片元（泡沫等消费方）后，运行时不再逐帧采样；
 * 模块与 `test:current` 作为纯确定性逻辑保留，后续玩法接入（推力 / 漂浮）时复用。
 *
 * 关键设计：
 *  - 方向用"流函数 ψ 的旋度"(∂ψ/∂z, -∂ψ/∂x) 生成 —— 天然无散度，形成连续环流涡旋，
 *    而不是噪声场的杂乱指向；再混入一层低频主导方向，避免全是小涡没有整体流向。
 *  - 行星世界用 Noise.planetFbm2（周期哈希）保证 X/Z 回绕连续：环游一圈回来洋流一致。
 *  - 强度由独立噪声包络给出，钳在 [0, OCEAN.CURRENT_MAX]，与 WindSample 一样
 *    dx/dz 是单位方向、strength 是速度大小，消费者自行相乘得速度向量。
 */

import { OCEAN } from '../core/oceanTuning';
import { clamp } from '../core/types';
import { Noise } from './noise';
import type { PlanetTopology } from './planet';

/** 一次完整洋流采样：单位方向向量 + 速度大小（0~OCEAN.CURRENT_MAX 格/秒） */
export interface CurrentSample {
  dx: number;
  dz: number;
  strength: number;
}

/** 主导流向噪声的特征波长（格） */
const FLOW_WAVELENGTH = 240;
/** 环流（涡旋）流函数的特征波长（格），比主流更大，形成缓慢大回旋 */
const GYRE_WAVELENGTH = 560;
/** 平流速率（域坐标/秒）：让洋流图案缓慢漂移，泡沫纹理随之滚动 */
const ADVECTION = 0.0018;
/** 环流 / 主导流的合成权重（和为 1） */
const GYRE_WEIGHT = 0.65;
const MAIN_WEIGHT = 1 - GYRE_WEIGHT;
/** Noise 实例缓存上限：seed + period 的组合实际只有个位数，设上限防泄漏 */
const MAX_CACHE = 32;

/**
 * Noise 实例按 (seed, 行星周期) 缓存 —— 构造置换表要跑 256 次 Fisher-Yates，
 * 每帧重建会拖慢 C5 的运行时预算；缓存不改变确定性（同 key 内容完全相同）。
 */
const noiseCache = new Map<string, Noise>();

function fieldNoise(seed: number, planet?: PlanetTopology): Noise {
  const period = planet?.enabled ? planet.sizeBlocks : 0;
  const key = `${seed}|${period}`;
  let noise = noiseCache.get(key);
  if (!noise) {
    noise = period > 0 ? new Noise(seed, period, period) : new Noise(seed);
    if (noiseCache.size >= MAX_CACHE) {
      const oldest = noiseCache.keys().next().value;
      if (oldest !== undefined) noiseCache.delete(oldest);
    }
    noiseCache.set(key, noise);
  }
  return noise;
}

/**
 * 单个 fBm 场采样：世界坐标 / 波长 + 平流偏移 = 域坐标。
 * periodX>0 的 Noise 走周期哈希（行星回绕），否则走普通 fBm（无限世界）。
 * 平流只是给域坐标加一个随时间线性增长的相位，周期哈希对它同样闭合。
 */
function fbm(noise: Noise, x: number, z: number, time: number, wavelength: number): number {
  const dx = x / wavelength + time * ADVECTION;
  const dz = z / wavelength;
  return noise.periodX > 0 ? noise.planetFbm2(dx, dz, 3, 2, 0.5, wavelength) : noise.fbm2(dx, dz, 3, 2, 0.5);
}

/**
 * 洋流采样。
 *
 * x/z 为世界格坐标；time 为累计秒数；planet 为可选行星拓扑（启用后保证回绕连续）。
 * dx/dz 归一化成单位向量，strength ∈ [0, OCEAN.CURRENT_MAX]（格/秒）。
 */
export function currentAt(seed: number, x: number, z: number, time: number, planet?: PlanetTopology): CurrentSample {
  const noise = fieldNoise(seed, planet);

  // 流函数法向差分：步长取环流波长的 1/8，足以捕捉涡旋又不会抹平细节。
  const e = GYRE_WAVELENGTH / 8;
  const dPsiDz = (fbm(noise, x, z + e, time, GYRE_WAVELENGTH) - fbm(noise, x, z - e, time, GYRE_WAVELENGTH)) / (2 * e);
  const dPsiDx = (fbm(noise, x + e, z, time, GYRE_WAVELENGTH) - fbm(noise, x - e, z, time, GYRE_WAVELENGTH)) / (2 * e);

  // ψ 的旋度即无散度速度场：(∂ψ/∂z, -∂ψ/∂x)。
  // 混入低频主导方向：cos/sin 天然无 0/2π 跳变；合成后归一化成单位向量。
  const angle = fbm(noise, x, z, time, FLOW_WAVELENGTH) * Math.PI;
  let dx = dPsiDz * GYRE_WEIGHT + Math.cos(angle) * MAIN_WEIGHT;
  let dz = -dPsiDx * GYRE_WEIGHT + Math.sin(angle) * MAIN_WEIGHT;

  // 退化时回落到主导方向（与 WindSample 的 dx/dz 单位向量约定一致）。
  const len = Math.hypot(dx, dz);
  if (len > 1e-6) {
    dx /= len;
    dz /= len;
  } else {
    dx = Math.cos(angle);
    dz = Math.sin(angle);
  }

  // 强度包络：独立噪声 [-1,1] → [0,1]，再乘上限并钳住，永不超过 CURRENT_MAX。
  const speedField = fbm(noise, x, z, time, FLOW_WAVELENGTH * 0.6);
  const speed = 0.5 + 0.5 * speedField;
  const strength = clamp(OCEAN.CURRENT_MAX * speed, 0, OCEAN.CURRENT_MAX);

  return { dx, dz, strength };
}
