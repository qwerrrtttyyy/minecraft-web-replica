/**
 * 潮汐纯逻辑（「动态海洋与更真实的岛屿」内容更新 A1 + A6 风暴潮）。
 *
 * 镜像 wind.ts / geology.ts 的「环境轴」范式：由 seed + 游戏日 + 日内进度确定性派生，
 * 刻意不依赖 three / DOM / World，既不新增存档字段，也不依赖系统时间 / Math.random；
 * 载入存档后同一组输入必得逐位一致的数值，shader / F3 / 玩法判定共用这一份真源。
 *
 * 物理模型（刻意简化，不模拟流体）：
 *  - 半日潮：一个游戏日两次涨落，主周期 OCEAN.TIDE_PERIOD_DAYS = 0.5 天；
 *  - 朔望大/小潮：OCEAN.TIDE_SPRING_DAYS = 8 天包络调制振幅，8 天一次大潮；
 *  - 冬季风暴多、潮差略大：按 seasonAt(day) 判定，冬季振幅乘一个小系数；
 *  - 风暴潮：weather(0~1) 把整条潮位曲线抬高，雷暴时水位更高（A6 天气联动）。
 *
 * 视觉位移必须夹在 [-0.12, +0.5]（决策②）：
 * 正值最多涨到方块顶面附近，负值受 mesher 顶面下沉量（0.12）限制不能再往下降，
 * 否则露出方块侧面 / 出现蓝边共面闪烁（N4 历史坑）。真正的"不穿模"由 S3 调 mesher 配合。
 */

import { OCEAN } from '../core/oceanTuning';
import { clamp } from '../core/types';
import { seasonAt } from './ecology';

/** 一次完整潮汐采样：归一化潮位 + 可直接喂给 shader 的视觉位移 + 阶段 */
export interface TideSample {
  /** -1~+1 归一化潮位 */
  level: number;
  /** 视觉位移（格），夹在 [-0.12, +0.5]，供 shader 直接用 */
  visualOffset: number;
  /** 'rising' | 'falling' | 'high' | 'low' */
  phase: 'rising' | 'falling' | 'high' | 'low';
}

const TAU = Math.PI * 2;

/** 视觉位移硬边界：mesher 已把水面顶面下沉 0.12 格，再往下降就露侧面 */
const VISUAL_MIN = -0.12;
/** 正向最多涨到方块顶面附近，恰好等于 OCEAN.TIDE_AMPLITUDE（0.5） */
const VISUAL_MAX = 0.5;
/** 大潮包络的下限：小潮也不是死水，保留约 12% 振幅 */
const SPRING_MIN = 0.12;
/** 风暴潮最大抬升（归一化潮位） */
const STORM_SURGE = 0.18;
/** 冬季潮差倍率 */
const WINTER_GAIN = 1.12;
/** 阶段判定用的时间探针：半日潮周期的 1/64（约 4.7 秒 realtime） */
const PHASE_EPS = OCEAN.TIDE_PERIOD_DAYS / 64;

/** 稳定整数哈希（0~1）：同 seed + salt 恒定，无 Math.random */
function hash01(seed: number, salt: number): number {
  let h = (seed ^ Math.imul(salt | 0, 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 连续时间上的归一化潮位（t = day + dayTime，单位：游戏日）。
 *
 * 单独抽出是因为 phase 判定要对 t 做前后差分，两次探针必须走完全相同的公式；
 * seasonGain 由调用方算一次后传入，避免探针跨天时季节系数跳变造成误判。
 */
function levelAt(seed: number, t: number, storm: number, seasonGain: number): number {
  // 相位零点由 seed 决定：不同世界潮汐错开，但同一世界回档逐位一致。
  const semiPhase = hash01(seed, 0x71d3) * TAU;
  const springPhase = hash01(seed, 0x2b9f) * TAU;

  // 半日潮主分量：周期 0.5 天 → 一天两次涨落。
  const semi = Math.sin((t / OCEAN.TIDE_PERIOD_DAYS) * TAU + semiPhase);

  // 朔望调制：8 天一个包络，大潮振幅接近 1，小潮压到 SPRING_MIN。
  const spring = 0.5 + 0.5 * Math.cos((t / OCEAN.TIDE_SPRING_DAYS) * TAU + springPhase);
  const springAmp = SPRING_MIN + (1 - SPRING_MIN) * spring;

  // 风暴潮是"抬高整条曲线"，不是放大振幅：这样晴天小潮也不会被风暴凭空拉出大潮差。
  const surge = storm * STORM_SURGE;

  return clamp(semi * springAmp * seasonGain + surge, -1, 1);
}

/**
 * 当前潮位采样。
 *
 * dayTime: 0~1 的一天进度；day: 整数天数；weather: 0~1 风暴强度（缺省 0）。
 *
 * phase 由 level 的时间导数判定：取 t 前后各一个 PHASE_EPS 做三点比较，
 * 局部极大 → high、极小 → low，其余按斜率 rising / falling。
 * 比单看 cos 更稳——大小潮包络与风暴潮也会改变极值出现的位置。
 */
export function tideAt(seed: number, day: number, dayTime: number, weather = 0): TideSample {
  const t = day + dayTime;
  const storm = clamp(weather, 0, 1);
  const seasonGain = seasonAt(day) === 'winter' ? WINTER_GAIN : 1;

  const level = levelAt(seed, t, storm, seasonGain);
  const visualOffset = clamp(level * OCEAN.TIDE_AMPLITUDE, VISUAL_MIN, VISUAL_MAX);

  const prev = levelAt(seed, t - PHASE_EPS, storm, seasonGain);
  const next = levelAt(seed, t + PHASE_EPS, storm, seasonGain);
  let phase: TideSample['phase'];
  if (level > prev && level >= next) phase = 'high';
  else if (level < prev && level <= next) phase = 'low';
  else phase = next > prev ? 'rising' : 'falling';

  return { level, visualOffset, phase };
}
