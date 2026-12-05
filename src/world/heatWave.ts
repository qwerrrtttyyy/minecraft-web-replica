/**
 * 热浪纯逻辑（1.7.0-alpha.1 热带风光）。
 *
 * 镜像 coldWave.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 热浪 / 消退 / 平静四阶段。运行时状态完全由已入档的
 * seed + dayCount 复现，不需要新增存档字段。
 */

import { HEAT_WAVE } from '../core/tuning';
import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

export type HeatWavePhase = 'calm' | 'warning' | 'active' | 'fading';

export interface HeatWaveSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 热浪轮次（floor(day / periodDays)） */
  cycle: number;
  phase: HeatWavePhase;
  /** 0~1，热浪强度（calm 为 0） */
  intensity: number;
  /** 本轮结束的游戏日；calm 时为下一轮起点 */
  untilDay: number;
}

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random（照 coldWaveRoll） */
export function heatWaveRoll(seed: number, cycle: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const CALM = (day: number, cycle: number, untilDay: number): HeatWaveSnapshot => ({
  day,
  cycle,
  phase: 'calm',
  intensity: 0,
  untilDay,
});

/**
 * 确定性热浪快照：周期内的 startOffsetDays 之前与 fadingDays 之后均为平静，
 * 预警 / 消退阶段强度线性升降，热浪阶段保持本轮基础强度。
 */
export function heatWaveAt(seed: number, dayCount: number): HeatWaveSnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / HEAT_WAVE.periodDays);
  const cycleStart = cycle * HEAT_WAVE.periodDays;
  const phaseDay = day - cycleStart;

  const start = HEAT_WAVE.startOffsetDays;
  const warnEnd = start + HEAT_WAVE.warningDays;
  const activeEnd = warnEnd + HEAT_WAVE.activeDays;
  const fadeEnd = activeEnd + HEAT_WAVE.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return CALM(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + HEAT_WAVE.periodDays);
  }

  const base = HEAT_WAVE.minIntensity + (1 - HEAT_WAVE.minIntensity) * heatWaveRoll(seed, cycle);
  let phase: HeatWavePhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / HEAT_WAVE.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / HEAT_WAVE.fadingDays);
  }
  return { day, cycle, phase, intensity: clamp(intensity, 0, 1), untilDay: cycleStart + fadeEnd };
}

export interface HeatWaveSystemOptions {
  seed: number;
  /** 当前游戏日（由 sky 提供） */
  getTime: () => { dayCount: number };
  events: EventService;
}

export class HeatWaveSystem implements System {
  readonly name = 'heatWave';

  /** 当前唯一热浪快照：中暑 / HUD / 诊断共用这一份真源 */
  current: HeatWaveSnapshot = CALM(0, 0, HEAT_WAVE.startOffsetDays);
  /** 设置总闸：关闭后平滑回平静 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: HeatWavePhase | null = null;

  private readonly seed: number;
  private readonly getTime: HeatWaveSystemOptions['getTime'];
  private readonly events: EventService;
  private lastPhase: HeatWavePhase = 'calm';

  constructor(opts: HeatWaveSystemOptions) {
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.events = opts.events;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const dayCount = this.getTime().dayCount;
    const target = this.enabled
      ? heatWaveAt(this.seed, dayCount)
      : CALM(dayCount, Math.floor(Math.max(0, dayCount) / HEAT_WAVE.periodDays), dayCount);

    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const phase: HeatWavePhase = this.forced ?? target.phase;
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? HEAT_WAVE.minIntensity : target.intensity;

    // 阶段原子切换，强度指数逼近（帧率无关）
    const f = Math.min(1, Math.max(0, dt * HEAT_WAVE.blend));
    this.current = {
      ...target,
      phase,
      intensity: clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1),
    };

    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      const detail = { day: this.current.day, intensity: this.current.intensity };
      if (phase === 'warning') this.events.emit('heat:wave:warning', detail);
      else if (phase === 'active') this.events.emit('heat:wave:start', detail);
      else if (phase === 'calm') this.events.emit('heat:wave:end', detail);
    }
  }
}
