/**
 * 风场纯逻辑（「愿春风永续」内容更新）。
 *
 * 设计目标：让「风」成为一条和天气同级的确定性环境轴，而不是 shader 里的一句 sin。
 * - 方向：由季节 + 天数决定（春东 / 夏南 / 秋西 / 冬北，隔日顺时针偏一格）；
 * - 强度：季节基准 + 慢波 + 快波，全部由 seed / day / elapsed 决定；
 * - 阵风：独立包络，驱动花穗低头、花粉成带、蜜蜂漂移。
 *
 * 刻意不依赖 three / DOM / World：既能被区块 shader、粒子与生态规则共用，
 * 也能被 test/wind-check.cjs 直接 require 做纯逻辑回归。
 *
 * 关键约束：方向函数与旧 botanyContent.windDirection 的返回值逐位一致——
 * 风信草的「沿下风播种」回归锁死了季节方位，本模块只是把它提升为唯一真源。
 */

import { clamp, type System } from '../core/types';

/** 水平风向向量（单位整向量：东 / 南 / 西 / 北） */
export interface WindVector {
  readonly dx: number;
  readonly dz: number;
}

/** 一次完整风场采样：方向 + 强度 + 阵风包络 */
export interface WindSample extends WindVector {
  /** 0~1，持续风强度 */
  strength: number;
  /** 0~1，阵风包络（0 = 无阵风，1 = 满阵风） */
  gust: number;
}

/** 无风 / 关闭风场时的中性采样：保留最小强度，植物不会完全僵死 */
export const ZERO_WIND: WindSample = Object.freeze({ dx: 1, dz: 0, strength: 0.18, gust: 0 });

/** 写入目标视图：WindSample 字段声明为 readonly，运行期系统写回既有对象时用它 */
interface WindSampleTarget {
  dx: number;
  dz: number;
  strength: number;
  gust: number;
}

/** 风场数值中心：季节基准 / 强度上下限 / 阵风周期 */
export const WIND = {
  minStrength: 0.16,
  maxStrength: 1,
  /** 季节基准强度：春天和风、夏天微风、秋天起风、冬天劲风 */
  seasonBase: { spring: 0.58, summer: 0.44, autumn: 0.72, winter: 0.82 } as Readonly<Record<string, number>>,
  /** 慢波周期（秒）：整片花海缓慢起伏 */
  slowPeriod: 37,
  /** 快波周期（秒）：单株花穗的高频抖动 */
  fastPeriod: 6.3,
  /** 阵风包络周期（秒）：约每 8 秒一阵 */
  gustPeriod: 8.2,
  /** 阵风内的二次谐波权重，避免包络过于规则 */
  gustHarmonic: 0.35,
} as const;

/** 顺时针轮转的四个基准方位，供「偏一格」做确定性索引运算 */
const CLOCKWISE_DIRECTIONS = ['east', 'south', 'west', 'north'] as const;
type CardinalDirection = (typeof CLOCKWISE_DIRECTIONS)[number];

const DIRECTION_VECTOR: Readonly<Record<CardinalDirection, WindVector>> = {
  east: { dx: 1, dz: 0 },
  south: { dx: 0, dz: 1 },
  west: { dx: -1, dz: 0 },
  north: { dx: 0, dz: -1 },
};

/** 季节基准方位：春东 / 夏南 / 秋西 / 冬北；未知季节按春处理 */
const SEASON_BASE_DIRECTION: Readonly<Record<string, CardinalDirection>> = {
  spring: 'east',
  summer: 'south',
  autumn: 'west',
  winter: 'north',
};

/** 稳定整数哈希（0~1）：同 seed/day/salt 恒定，无 Math.random */
function hash01(seed: number, day: number, salt: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(day)), 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * 当日风向（纯函数）：季节定基准方位，`day % 3 !== 0` 时顺时针偏一格。
 *
 * 刻意不接收 rng —— 同一 season + day 必然得到同一向量，玩家可据此推断条带方向；
 * 概率只控制「是否传播」，绝不参与「往哪传播」。
 */
export function windDirectionAt(season: string, day: number): WindVector {
  const base = SEASON_BASE_DIRECTION[season] ?? 'east';
  const index = Math.max(0, CLOCKWISE_DIRECTIONS.indexOf(base));
  const offset = day % 3 === 0 ? 0 : 1;
  const shifted = CLOCKWISE_DIRECTIONS[(index + offset) % CLOCKWISE_DIRECTIONS.length] ?? 'east';
  return DIRECTION_VECTOR[shifted];
}

/** 兼容旧调用点 / 旧测试的别名：语义与 windDirectionAt 完全一致 */
export const windDirection = windDirectionAt;

/**
 * 持续风强度 0~1：季节基准 × 慢波 + 快波扰动，再钳到 [min, max]。
 * 慢波负责「一阵一阵」的体感，快波负责相邻两次采样之间的细碎变化。
 */
export function windStrengthAt(seed: number, day: number, elapsedSec: number, season: string): number {
  const phase = hash01(seed, day, 0x51ed) * Math.PI * 2;
  const slow = 0.5 + 0.5 * Math.sin((elapsedSec / WIND.slowPeriod) * Math.PI * 2 + phase);
  const fast = 0.5 + 0.5 * Math.sin((elapsedSec / WIND.fastPeriod) * Math.PI * 2 + phase * 2.7);
  const base = WIND.seasonBase[season] ?? WIND.seasonBase.spring;
  return clamp(0.12 + base * 0.74 * slow + 0.14 * fast, WIND.minStrength, WIND.maxStrength);
}

/**
 * 阵风包络 0~1：主正弦取平方压低底部，再叠一层二次谐波打散节奏。
 * 与强度分开采样，阵风可以「突然来一阵」而不改变持续风的方向。
 */
export function windGustAt(seed: number, day: number, elapsedSec: number): number {
  const phase = hash01(seed, day, 0x2f1b) * Math.PI * 2;
  const main = Math.sin((elapsedSec / WIND.gustPeriod) * Math.PI * 2 + phase);
  const harmonic = Math.sin((elapsedSec / (WIND.gustPeriod * 0.47)) * Math.PI * 2 + phase * 1.9);
  const envelope = Math.max(0, main) ** 2 * (1 - WIND.gustHarmonic) + Math.max(0, harmonic) ** 2 * WIND.gustHarmonic;
  return clamp(envelope, 0, 1);
}

/** 一次完整采样：方向、持续强度、阵风包络 */
export function sampleWind(seed: number, season: string, day: number, elapsedSec: number): WindSample {
  const dir = windDirectionAt(season, day);
  return {
    dx: dir.dx,
    dz: dir.dz,
    strength: windStrengthAt(seed, day, elapsedSec, season),
    gust: windGustAt(seed, day, elapsedSec),
  };
}

/** 可复用的写入版：WindSystem.update 每帧调用，写回既有对象避免每帧新分配 */
export function sampleWindInto(
  out: WindSampleTarget,
  seed: number,
  season: string,
  day: number,
  elapsedSec: number,
): void {
  const dir = windDirectionAt(season, day);
  out.dx = dir.dx;
  out.dz = dir.dz;
  out.strength = windStrengthAt(seed, day, elapsedSec, season);
  out.gust = windGustAt(seed, day, elapsedSec);
}

/** 风场运行时系统：按主循环推进并暴露 current 给 shader / 粒子 / 生态规则 */
export class WindSystem implements System {
  readonly name = 'wind';
  /** 当前平滑后的风场采样：区块 shader、花粉粒子、植物规则共用这一份真源 */
  current: WindSample = { ...ZERO_WIND };
  /** 设置总闸：关闭时回到中性微风，花海仍保留极轻的呼吸感 */
  enabled = true;
  /** 累计秒数：由 update 累加，暂停时不推进，避免恢复瞬间跳相位 */
  private elapsed = 0;

  constructor(
    private readonly opts: {
      seed: number;
      getTime: () => { dayCount: number };
      season: (day: number) => string;
    },
  ) {
    // 首帧就给出有意义的方向，避免 shader 在第一帧用零向量
    this.current = sampleWind(opts.seed, opts.season(opts.getTime().dayCount), opts.getTime().dayCount, 0);
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    this.elapsed += Math.min(dt, 0.25);
    if (!this.enabled) {
      // 写回既有 current（消费方只读字段，引用稳定性不变）
      const w = this.current as unknown as WindSampleTarget;
      w.dx = ZERO_WIND.dx;
      w.dz = ZERO_WIND.dz;
      w.strength = ZERO_WIND.strength;
      w.gust = ZERO_WIND.gust;
      return;
    }
    const { dayCount } = this.opts.getTime();
    sampleWindInto(this.current, this.opts.seed, this.opts.season(dayCount), dayCount, this.elapsed);
  }
}
