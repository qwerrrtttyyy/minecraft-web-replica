/**
 * 环境声景纯逻辑（感官沉浸层）。
 *
 * 从 AtmosphereSnapshot 算出每帧声层目标参数（增益 / 滤波 / 触发速率），
 * SoundEngine 只负责把这些数值平滑套到 WebAudio 节点上——纯逻辑可被单测直接验证。
 */

import { clamp, smoothstep } from '../core/types';
import type { AtmosphereSnapshot } from '../world/atmosphere';

export interface SoundscapeParams {
  /** 风底噪增益 0~1 */
  windGain: number;
  /** 风带通中心频率 Hz */
  windFreq: number;
  /** 风带通 Q */
  windQ: number;
  /** 海浪增益 0~1 */
  oceanGain: number;
  /** 海浪低通截止 Hz */
  oceanFreq: number;
  /** 鸟鸣期望触发率（次/秒） */
  birdRate: number;
  /** 夏夜虫鸣增益 0~1 */
  insectGain: number;
  /** 雨声强度 0~1（沿用既有雨声层） */
  rainGain: number;
  /** 室内闷音 0~1 */
  muffled: number;
  /** 水下闷音 0~1 */
  underwater: number;
}

export const DEFAULT_SOUNDSCAPE: SoundscapeParams = {
  windGain: 0.18,
  windFreq: 620,
  windQ: 0.7,
  oceanGain: 0,
  oceanFreq: 520,
  birdRate: 0,
  insectGain: 0,
  rainGain: 0,
  muffled: 0,
  underwater: 0,
};

/** 树林群系：风噪略低更「沙沙」、鸟鸣更密 */
const FOREST_BIOMES: ReadonlySet<string> = new Set([
  'forest',
  'birch_forest',
  'dark_forest',
  'flower_forest',
  'taiga',
  'snowy_taiga',
  'continental_forest',
  'cherry',
  'jungle',
  'bamboo_grove',
  'mushroom_grove',
]);

/** 荒芜 / 极寒群系：风更干更尖、几乎没有鸟鸣 */
const ARID_BIOMES: ReadonlySet<string> = new Set([
  'desert',
  'desert_dunes',
  'mesa',
  'wasteland',
  'dead_forest',
  'salt_flat',
  'snowy_tundra',
  'glacier',
  'snowpeak',
  'frozen_ocean',
  'cloud_peaks',
]);

export function soundscapeAt(atmo: AtmosphereSnapshot): SoundscapeParams {
  const wet = atmo.weatherForm !== 'none' ? clamp(atmo.weatherIntensity, 0, 1) : 0;
  const strength = clamp(atmo.wind.strength, 0, 1);
  const gust = clamp(atmo.wind.gust, 0, 1);
  const forest = FOREST_BIOMES.has(atmo.biome);
  const arid = ARID_BIOMES.has(atmo.biome);
  const high = atmo.altitude > 110;
  const shelterMul = atmo.sheltered ? 0.55 : 1;
  const underMul = atmo.underwater ? 0.35 : 1;

  const windGain = clamp(
    (0.16 + 0.42 * strength + 0.42 * gust) * (forest ? 1.1 : 1) * shelterMul * underMul * (arid ? 1.15 : 1),
    0,
    1,
  );
  const windFreq = clamp(
    380 + 520 * strength + 460 * gust + (high ? 320 : 0) + (arid ? 220 : 0) - (forest ? 120 : 0),
    120,
    3600,
  );
  const windQ = 0.55 + 0.45 * strength;

  const coast = clamp(atmo.coastProximity, 0, 1);
  const tide = 0.5 + 0.5 * clamp(atmo.tideLevel, -1, 1);
  const oceanGain = clamp(coast * (0.25 + 0.4 * tide + 0.3 * wet) * (atmo.underwater ? 0.3 : 1) * shelterMul, 0, 1);
  const oceanFreq = 420 + 220 * tide + 180 * wet;

  // 白昼鸟鸣：白天 + 无降水 + 不冷 + 非荒芜 / 水下；冬季大幅减少，室内变轻
  const dayFactor = smoothstep(0.35, 0.55, atmo.daylight);
  const dryWeather = 1 - smoothstep(0.08, 0.3, wet);
  const warm = smoothstep(0.3, 0.45, atmo.temperature);
  const winterKill = 1 - 0.8 * clamp(atmo.seasonMix.winter, 0, 1);
  const birdBase = ARID_BIOMES.has(atmo.biome) ? 0 : forest ? 0.28 : 0.14;
  const birdRate = atmo.underwater
    ? 0
    : clamp(birdBase * dayFactor * dryWeather * warm * winterKill * (atmo.sheltered ? 0.35 : 1), 0, 0.5);

  // 夏夜虫鸣：夏相权重 × 夜间 × 暖和 × 无降水
  const nightFactor = 1 - smoothstep(0.15, 0.45, atmo.daylight);
  const summer = clamp(atmo.seasonMix.summer, 0, 1);
  const insectGain = atmo.underwater
    ? 0
    : clamp(0.34 * summer * nightFactor * dryWeather * warm * (atmo.sheltered ? 0.4 : 1), 0, 0.5);

  const rainGain = atmo.weatherForm === 'rain' ? clamp(atmo.weatherIntensity, 0, 1) : 0;

  return {
    windGain,
    windFreq,
    windQ,
    oceanGain,
    oceanFreq,
    birdRate,
    insectGain,
    rainGain,
    muffled: atmo.sheltered ? 1 : 0,
    underwater: atmo.underwater ? 1 : 0,
  };
}
