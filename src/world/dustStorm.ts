/**
 * 沙尘暴纯逻辑（1.6.5 荒芜的大陆）。
 *
 * 镜像 coldWave.ts / heatWave.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 沙尘暴 / 消退 / 平静四阶段。运行时状态完全由已入档的
 * seed + dayCount 复现，不需要新增存档字段。
 */

import { DUST_STORM } from '../core/tuning';
import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

export type DustStormPhase = 'calm' | 'warning' | 'active' | 'fading';

export interface DustStormSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 沙尘暴轮次（floor(day / periodDays)） */
  cycle: number;
  phase: DustStormPhase;
  /** 0~1，沙尘暴强度（calm 为 0） */
  intensity: number;
  /** 本轮结束的游戏日；calm 时为下一轮起点 */
  untilDay: number;
}

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random（照 heatWaveRoll） */
export function dustStormRoll(seed: number, cycle: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x2545f491) | 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const CALM = (day: number, cycle: number, untilDay: number): DustStormSnapshot => ({
  day,
  cycle,
  phase: 'calm',
  intensity: 0,
  untilDay,
});

/**
 * 确定性沙尘暴快照：周期内的 startOffsetDays 之前与 fadingDays 之后均为平静，
 * 预警 / 消退阶段强度线性升降，沙尘暴阶段保持本轮基础强度。
 */
export function dustStormAt(seed: number, dayCount: number): DustStormSnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / DUST_STORM.periodDays);
  const cycleStart = cycle * DUST_STORM.periodDays;
  const phaseDay = day - cycleStart;

  const start = DUST_STORM.startOffsetDays;
  const warnEnd = start + DUST_STORM.warningDays;
  const activeEnd = warnEnd + DUST_STORM.activeDays;
  const fadeEnd = activeEnd + DUST_STORM.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return CALM(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + DUST_STORM.periodDays);
  }

  const base = DUST_STORM.minIntensity + (1 - DUST_STORM.minIntensity) * dustStormRoll(seed, cycle);
  let phase: DustStormPhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / DUST_STORM.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / DUST_STORM.fadingDays);
  }
  return { day, cycle, phase, intensity: clamp(intensity, 0, 1), untilDay: cycleStart + fadeEnd };
}

export interface DustStormSystemOptions {
  seed: number;
  /** 当前游戏日（由 sky 提供） */
  getTime: () => { dayCount: number };
  events: EventService;
}

export class DustStormSystem implements System {
  readonly name = 'dustStorm';

  /** 当前唯一沙尘暴快照：干燥应激 / HUD / 诊断共用这一份真源 */
  current: DustStormSnapshot = CALM(0, 0, DUST_STORM.startOffsetDays);
  /** 设置总闸：关闭后平滑回平静 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: DustStormPhase | null = null;

  private readonly seed: number;
  private readonly getTime: DustStormSystemOptions['getTime'];
  private readonly events: EventService;
  private lastPhase: DustStormPhase = 'calm';

  constructor(opts: DustStormSystemOptions) {
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.events = opts.events;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const dayCount = this.getTime().dayCount;
    const target = this.enabled
      ? dustStormAt(this.seed, dayCount)
      : CALM(dayCount, Math.floor(Math.max(0, dayCount) / DUST_STORM.periodDays), dayCount);

    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const phase: DustStormPhase = this.forced ?? target.phase;
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? DUST_STORM.minIntensity : target.intensity;

    // 阶段原子切换，强度指数逼近（帧率无关）
    const f = Math.min(1, Math.max(0, dt * DUST_STORM.blend));
    this.current = {
      ...target,
      phase,
      intensity: clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1),
    };

    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      const detail = { day: this.current.day, intensity: this.current.intensity };
      if (phase === 'warning') this.events.emit('dust:storm:warning', detail);
      else if (phase === 'active') this.events.emit('dust:storm:start', detail);
      else if (phase === 'calm') this.events.emit('dust:storm:end', detail);
    }
  }
}
