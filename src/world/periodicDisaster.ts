/**
 * 周期性灾害共享原语（寒潮 / 热浪 / 沙尘暴 / 沙暴四路同构）。
 *
 * 这四个灾害此前各自一份约 130 行的同构实现：稳定哈希 + 四阶段快照 + System 事件边沿，
 * 只有哈希常数、数值表与事件名不同。此处把骨架抽成唯一一份，行为与原实现逐值一致
 * （含平静期 untilDay 语义、帧率无关的指数逼近与阶段原子切换）。
 *
 * 仍不依赖 three.js / DOM / World / 存档：纯函数 + 仅类型引用的 EventService。
 */

import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

export type DisasterPhase = 'calm' | 'warning' | 'active' | 'fading';

export interface DisasterSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 灾害轮次（floor(day / periodDays)） */
  cycle: number;
  phase: DisasterPhase;
  /** 0~1，灾害强度（calm 为 0） */
  intensity: number;
  /** 本轮结束的游戏日；calm 时为下一轮起点 */
  untilDay: number;
}

/** 周期性灾害数值骨架（各模块的 COLD_WAVE / HEAT_WAVE / DUST_STORM / SAND_STORM 均满足） */
export interface DisasterTuning {
  readonly periodDays: number;
  readonly startOffsetDays: number;
  readonly warningDays: number;
  readonly activeDays: number;
  readonly fadingDays: number;
  readonly minIntensity: number;
  readonly blend: number;
}

/** 本组灾害共用的事件名并集（载荷均为 { day, intensity }，见 services/events/GameEvents） */
export type PeriodicDisasterEvent =
  | 'cold:wave:warning'
  | 'cold:wave:start'
  | 'cold:wave:end'
  | 'heat:wave:warning'
  | 'heat:wave:start'
  | 'heat:wave:end'
  | 'dust:storm:warning'
  | 'dust:storm:start'
  | 'dust:storm:end'
  | 'sand:storm:warning'
  | 'sand:storm:start'
  | 'sand:storm:end';

/**
 * 稳定整数哈希：同 seed + cycle 恒定，无 Math.random。
 * k1 / k2 为乘数常数，s1 / s2 为两次位移位数——各灾害取不同常数以拉开相位。
 */
export function disasterRoll(seed: number, cycle: number, k1: number, k2: number, s1: number, s2: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), k1)) | 0;
  h = Math.imul(h ^ (h >>> s1), k2) | 0;
  return ((h ^ (h >>> s2)) >>> 0) / 4294967296;
}

/** 平静快照：day 不夹取（与原实现一致），untilDay 为下一轮起点或本轮结束日 */
const calm = (day: number, cycle: number, untilDay: number): DisasterSnapshot => ({
  day,
  cycle,
  phase: 'calm',
  intensity: 0,
  untilDay,
});

/**
 * 确定性灾害快照：周期内的 startOffsetDays 之前与 fadingDays 之后均为平静，
 * 预警 / 消退阶段强度线性升降，活动阶段保持本轮基础强度。
 * rollOfCycle 给出该轮 [0,1) 的基础强度系数（由各灾害的 seed 哈希决定）。
 */
export function disasterAt(
  tuning: DisasterTuning,
  dayCount: number,
  rollOfCycle: (cycle: number) => number,
): DisasterSnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / tuning.periodDays);
  const cycleStart = cycle * tuning.periodDays;
  const phaseDay = day - cycleStart;

  const start = tuning.startOffsetDays;
  const warnEnd = start + tuning.warningDays;
  const activeEnd = warnEnd + tuning.activeDays;
  const fadeEnd = activeEnd + tuning.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return calm(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + tuning.periodDays);
  }

  const base = tuning.minIntensity + (1 - tuning.minIntensity) * rollOfCycle(cycle);
  let phase: DisasterPhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / tuning.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / tuning.fadingDays);
  }
  return { day, cycle, phase, intensity: clamp(intensity, 0, 1), untilDay: cycleStart + fadeEnd };
}

export interface DisasterSystemOptions {
  seed: number;
  /** 当前游戏日（由 sky 提供） */
  getTime: () => { dayCount: number };
  events: EventService;
}

export interface DisasterConfig {
  /** 系统名（主循环 / 诊断里可见） */
  name: string;
  tuning: DisasterTuning;
  /** (seed, cycle) → [0,1)，各灾害的稳定哈希 */
  roll: (seed: number, cycle: number) => number;
  /** 三个阶段边沿的事件名 */
  events: { warning: PeriodicDisasterEvent; start: PeriodicDisasterEvent; end: PeriodicDisasterEvent };
}

/**
 * 周期性灾害系统骨架：单一快照 + 帧率无关的强度指数逼近 + 阶段原子切换事件。
 * 各模块用各自的数值 / 事件名继承它。
 */
export class PeriodicDisasterSystem implements System {
  readonly name: string;

  /** 当前唯一快照：下游玩法 / HUD / 诊断共用这一份真源 */
  current: DisasterSnapshot;
  /** 设置总闸：关闭后平滑回平静 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: DisasterPhase | null = null;

  private readonly cfg: DisasterConfig;
  private readonly seed: number;
  private readonly getTime: DisasterSystemOptions['getTime'];
  private readonly events: EventService;
  private lastPhase: DisasterPhase = 'calm';

  constructor(cfg: DisasterConfig, opts: DisasterSystemOptions) {
    this.cfg = cfg;
    this.name = cfg.name;
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.events = opts.events;
    this.current = calm(0, 0, cfg.tuning.startOffsetDays);
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const { tuning, roll, events: names } = this.cfg;
    const dayCount = this.getTime().dayCount;
    const target = this.enabled
      ? disasterAt(tuning, dayCount, (cycle) => roll(this.seed, cycle))
      : calm(dayCount, Math.floor(Math.max(0, dayCount) / tuning.periodDays), dayCount);

    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const phase: DisasterPhase = this.forced ?? target.phase;
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? tuning.minIntensity : target.intensity;

    // 阶段原子切换，强度指数逼近（帧率无关）
    const f = Math.min(1, Math.max(0, dt * tuning.blend));
    this.current = {
      ...target,
      phase,
      intensity: clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1),
    };

    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      const detail = { day: this.current.day, intensity: this.current.intensity };
      if (phase === 'warning') this.events.emit(names.warning, detail);
      else if (phase === 'active') this.events.emit(names.start, detail);
      else if (phase === 'calm') this.events.emit(names.end, detail);
    }
  }
}
