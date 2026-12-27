/**
 * 氛围快照纯逻辑（感官沉浸层）。
 *
 * 不依赖 three / DOM / World：把「历法 / 天候 / 风 / 潮汐 / 日照 / 局部空间」汇总成一份
 * 只读快照，并把季节权重、雨后湿度、雾参数、彩虹强度写成纯函数。
 * 渲染（区块季相 / 天空雾彩虹）、粒子（落叶）、音频（声景 / BGM）只消费这一份结果，
 * 不各自重复计算天气 / 季节 / 遮蔽，也不反向修改 WeatherSystem / Sky / ecology 的状态。
 *
 * 关键约束：
 * - 同 seed + 累计天数 + 日内时刻必得同值（无 Math.random，不新增存档字段）；
 * - 夏天（非季末过渡期）季相权重严格为 { summer: 1 }，季相着色权重为 0，画面与旧版逐像素一致；
 * - 「天气与季节」关闭（seasonsActive=false）时输出中性：季相回夏、天气回晴、湿气清零。
 */

import { clamp, lerp, SEA_LEVEL, smoothstep } from '../core/types';
import { DAYS_PER_SEASON, type Season } from './ecology';
import type { TideSample } from './tide';
import type { Precipitation, WeatherKind } from './weather';
import type { WindSample } from './wind';

export const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];
/** 一季最后多少游戏日用于平滑过渡到下一季（6 天/季 → 前 4.5 天纯当前季，后 1.5 天渐变） */
export const SEASON_CROSSFADE_DAYS = 1.5;
/** 雨后湿度上升 / 衰减速率（指数逼近，1/秒）：衰减慢，给彩虹与雨雾收尾留时间 */
const WET_RISE_RATE = 1.5;
const WET_FALL_RATE = 0.045;

export interface SeasonMix {
  spring: number;
  summer: number;
  autumn: number;
  winter: number;
}

export interface AtmosphereSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 日内进度 0~1（0=午夜 0.25=日出 0.5=正午 0.75=日落） */
  dayTime: number;
  /** 当前季（离散，供文案 / 诊断） */
  season: Season;
  /** 季内进度 0~1 */
  seasonT: number;
  /** 连续季相权重（四元和为 1）；夏天非过渡期为 { summer: 1 } */
  seasonMix: SeasonMix;

  weatherKind: WeatherKind;
  weatherForm: Precipitation;
  weatherIntensity: number;
  weatherDarkness: number;
  flash: number;
  /** 雨后残留湿度 0~1：雨停后缓慢衰减，驱动彩虹 / 雨雾收尾 / 地面湿润感 */
  wetness: number;

  /** 风场采样（引用 WindSystem.current，只读） */
  wind: WindSample;
  tideLevel: number;
  tidePhase: TideSample['phase'];

  daylight: number;
  /** 太阳仰角 -1~1（sin 高度） */
  sunElevation: number;
  isNight: boolean;

  biome: string;
  temperature: number;
  altitude: number;
  sheltered: boolean;
  inWater: boolean;
  underwater: boolean;
  /** 离岸接近度 0~1：1 = 贴岸 / 邻水，0 = 深内陆或远海 */
  coastProximity: number;
  /** 「天气与季节」总闸：false 时所有季相 / 天气氛围消费者统一降级 */
  seasonsActive: boolean;
}

/** 中性默认快照：不依赖任何外部系统也能安全构造（测试 / 首帧兜底） */
export function createAtmosphereSnapshot(): AtmosphereSnapshot {
  return {
    day: 0,
    dayTime: 0.32,
    season: 'spring',
    seasonT: 0,
    seasonMix: { spring: 1, summer: 0, autumn: 0, winter: 0 },
    weatherKind: 'clear',
    weatherForm: 'none',
    weatherIntensity: 0,
    weatherDarkness: 1,
    flash: 0,
    wetness: 0,
    wind: { dx: 1, dz: 0, strength: 0.18, gust: 0 },
    tideLevel: 0,
    tidePhase: 'rising',
    daylight: 1,
    sunElevation: 0.5,
    isNight: false,
    biome: 'plains',
    temperature: 0.5,
    altitude: 64,
    sheltered: false,
    inWater: false,
    underwater: false,
    coastProximity: 0,
    seasonsActive: true,
  };
}

/** 季内进度 0~1（不含过渡）。dayTime 参与连续推进，避免跨日瞬间跳变 */
export function seasonTAt(day: number, dayTime = 0): number {
  const d = Math.max(0, day) + clamp(dayTime, 0, 0.999999);
  const p = (d % DAYS_PER_SEASON) / DAYS_PER_SEASON;
  return clamp(p, 0, 1);
}

/**
 * 连续季相权重（四元和为 1）：
 * 季内前 (1 - CROSSFADE) 段纯当前季，最后 CROSSFADE 段 smoothstep 过渡到下一季；
 * 跨年冬→春同样连续。夏天在纯夏期间严格 { summer: 1 }，保证夏季画面逐像素不变。
 */
export function seasonMixAt(day: number, dayTime = 0): SeasonMix {
  const d = Math.max(0, day) + clamp(dayTime, 0, 0.999999);
  const year = DAYS_PER_SEASON * 4;
  const progress = d % year;
  const idx = Math.floor(progress / DAYS_PER_SEASON) % 4;
  const t = progress / DAYS_PER_SEASON - Math.floor(progress / DAYS_PER_SEASON);
  const fade = SEASON_CROSSFADE_DAYS / DAYS_PER_SEASON;
  const mix: SeasonMix = { spring: 0, summer: 0, autumn: 0, winter: 0 };
  if (t <= 1 - fade) {
    mix[SEASONS[idx]] = 1;
    return mix;
  }
  const k = smoothstep(0, 1, (t - (1 - fade)) / fade);
  const next = SEASONS[(idx + 1) % 4];
  mix[SEASONS[idx]] = 1 - k;
  mix[next] = k;
  return mix;
}

/** 雨后湿度一步推进：雨强作为目标快升，雨停后慢衰减（帧率无关） */
export function wetnessStep(prev: number, intensity: number, form: Precipitation, dt: number): number {
  const p = clamp(prev, 0, 1);
  if (!(dt > 0)) return p;
  const target = form === 'rain' ? clamp(intensity, 0, 1) : 0;
  const rate = target > p ? WET_RISE_RATE : WET_FALL_RATE;
  const k = 1 - Math.exp(-rate * dt);
  return clamp(p + (target - p) * k, 0, 1);
}

export interface FogState {
  near: number;
  far: number;
  /** 群系雾色（0xRRGGBB），tintAmount 为 0 时忽略 */
  tintColor: number;
  tintAmount: number;
}

const FOG_TINT_COLD = 0xc7d8e8;
const FOG_TINT_SWAMP = 0x94a68c;
const FOG_TINT_DESERT = 0xd9c4a0;
const FOG_TINT_RAIN = 0x9aa4ad;

const COLD_BIOMES: ReadonlySet<string> = new Set([
  'snowy_tundra',
  'snowy_taiga',
  'snowpeak',
  'glacier',
  'frozen_ocean',
  'taiga',
  'alpine',
  'cloud_peaks',
]);
const DESERT_BIOMES: ReadonlySet<string> = new Set([
  'desert',
  'desert_dunes',
  'mesa',
  'wasteland',
  'salt_flat',
  'dead_forest',
]);

/**
 * 大气雾参数：在「渲染距离基线」上叠加天气雾 + 晨雾 + 群系雾色。
 * 基线 near=R*0.42 / far=R*0.92 与改造前完全一致；关闭「天气与季节」时回基线。
 * 不含水下雾：水下仍由 Sky 的既有公式接管，本函数只描述地面 / 海面上的大气雾。
 */
export function fogAt(atmo: AtmosphereSnapshot, renderDistanceBlocks: number): FogState {
  const R = Math.max(16, renderDistanceBlocks);
  const baseNear = R * 0.42;
  const baseFar = R * 0.92;
  if (!atmo.seasonsActive) {
    return { near: baseNear, far: baseFar, tintColor: 0xffffff, tintAmount: 0 };
  }
  const precip = clamp(atmo.weatherIntensity, 0, 1);
  // 晨雾：日出前后（dayTime 0.25 附近）晴朗时起薄雾，水边更浓、冬季略强
  const dt = atmo.dayTime;
  const dawnWindow = smoothstep(0.17, 0.24, dt) * (1 - smoothstep(0.29, 0.4, dt));
  const dawn = dawnWindow * (1 - precip) * (0.55 + 0.45 * clamp(atmo.coastProximity, 0, 1));
  const dawnAmt = clamp(dawn * (1 + 0.35 * atmo.seasonMix.winter), 0, 1);

  const fogAmt = clamp(precip * 0.9 + dawnAmt * 0.75, 0, 1);
  const near = baseNear * lerp(1, 0.55, fogAmt);
  let far = baseFar * lerp(1, 0.5, fogAmt);
  if (fogAmt > 0.001 && far < near * 1.6) far = near * 1.6;

  let tintColor = 0xffffff;
  let tintAmount = 0;
  if (COLD_BIOMES.has(atmo.biome) || atmo.temperature < 0.3) {
    tintColor = FOG_TINT_COLD;
    tintAmount = 0.28 + 0.3 * fogAmt;
  } else if (atmo.biome === 'swamp' || atmo.biome === 'mangrove') {
    tintColor = FOG_TINT_SWAMP;
    tintAmount = 0.25 + 0.25 * fogAmt;
  } else if (DESERT_BIOMES.has(atmo.biome)) {
    tintColor = FOG_TINT_DESERT;
    tintAmount = 0.25 + 0.25 * fogAmt;
  }
  if (precip > 0.05) {
    // 雨雾覆盖群系色，统一偏冷灰
    tintColor = FOG_TINT_RAIN;
    tintAmount = Math.max(tintAmount, 0.2 + 0.25 * precip);
  }
  // 群系 / 雨雾色都是白昼调色：夜间（daylight→0）必须随天光淡出，
  // 否则在暗地平线上混入亮色会拉出一条亮雾带（与天穹不衔接）。
  const tintFade = smoothstep(0.08, 0.45, clamp(atmo.daylight, 0, 1));
  return { near, far, tintColor, tintAmount: clamp(tintAmount, 0, 0.55) * tintFade };
}

/**
 * 雨后彩虹强度 0~1：
 * 雨已基本停 + 地面还湿（wetness 高）+ 太阳低（仰角 0.04~0.78）+ 白天且非水下。
 * wetness 衰减自然让彩虹在几十秒内渐隐；下雨 / 深夜 / 关闭「天气与季节」时为 0。
 */
export function rainbowAt(atmo: AtmosphereSnapshot): number {
  if (!atmo.seasonsActive || atmo.underwater) return 0;
  const sunVis = smoothstep(0.04, 0.14, atmo.sunElevation) * (1 - smoothstep(0.55, 0.78, atmo.sunElevation));
  const dry = 1 - smoothstep(0.05, 0.35, atmo.weatherIntensity);
  const wet = smoothstep(0.35, 0.8, atmo.wetness);
  const light = smoothstep(0.15, 0.45, atmo.daylight);
  return clamp(sunVis * dry * wet * light, 0, 1);
}

/** 太阳仰角（与 Sky.sunDirection 同一条日轨：dayTime 0.25 日出 / 0.5 正午 / 0.75 日落） */
export function sunElevationAt(dayTime: number): number {
  const theta = (clamp(dayTime, 0, 1) - 0.25) * Math.PI * 2;
  return Math.sin(theta) / Math.hypot(1, 0.28);
}

/** 海岸接近度探针（纯函数）：返回 0~1，1 表示贴近水陆交界，0 表示深内陆 / 远海 */
export function coastProximityOf(
  surfaceHeightAt: (x: number, z: number) => number,
  px: number,
  pz: number,
  playerHeight: number,
): number {
  if (playerHeight > SEA_LEVEL + 22) return 0;
  const radii = [10, 20, 34, 50];
  let nearestWater = Number.POSITIVE_INFINITY;
  let nearestLand = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    for (const r of radii) {
      const h = surfaceHeightAt(Math.floor(px + dx * r), Math.floor(pz + dz * r));
      if (h < SEA_LEVEL) {
        if (r < nearestWater) nearestWater = r;
      } else if (r < nearestLand) {
        nearestLand = r;
      }
    }
  }
  const maxR = radii[radii.length - 1];
  const here = surfaceHeightAt(Math.floor(px), Math.floor(pz));
  if (here < SEA_LEVEL) {
    // 站在水上：靠近陆地越近越响；开阔海保留一点低沉海浪底
    if (nearestLand <= maxR) return clamp(1 - nearestLand / maxR, 0, 1);
    return 0.35;
  }
  if (nearestWater <= maxR) return clamp(1 - nearestWater / maxR, 0, 1);
  return 0;
}
