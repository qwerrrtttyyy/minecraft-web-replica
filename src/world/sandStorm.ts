/**
 * 沙暴纯逻辑（1.6.6 沙漠与绿洲）。
 *
 * 镜像 dustStorm.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 沙暴 / 消退 / 平静四阶段。运行时状态完全由已入档的
 * seed + dayCount 复现，不需要新增存档字段。数值在 core/desertTuning.ts。
 */

import { SAND_STORM } from '../core/desertTuning';
import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

export type SandStormPhase = 'calm' | 'warning' | 'active' | 'fading';

export interface SandStormSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 沙暴轮次（floor(day / periodDays)） */
  cycle: number;
  phase: SandStormPhase;
  /** 0~1，沙暴强度（calm 为 0） */
  intensity: number;
  /** 本轮结束的游戏日；calm 时为下一轮起点 */
  untilDay: number;
}

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random（照 dustStormRoll） */
export function sandStormRoll(seed: number, cycle: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f) | 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const CALM = (day: number, cycle: number, untilDay: number): SandStormSnapshot => ({
  day,
  cycle,
  phase: 'calm',
  intensity: 0,
  untilDay,
});

/**
 * 确定性沙暴快照：周期内的 startOffsetDays 之前与 fadingDays 之后均为平静，
 * 预警 / 消退阶段强度线性升降，沙暴阶段保持本轮基础强度。
 */
export function sandStormAt(seed: number, dayCount: number): SandStormSnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / SAND_STORM.periodDays);
  const cycleStart = cycle * SAND_STORM.periodDays;
  const phaseDay = day - cycleStart;

  const start = SAND_STORM.startOffsetDays;
  const warnEnd = start + SAND_STORM.warningDays;
  const activeEnd = warnEnd + SAND_STORM.activeDays;
  const fadeEnd = activeEnd + SAND_STORM.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return CALM(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + SAND_STORM.periodDays);
  }

  const base = SAND_STORM.minIntensity + (1 - SAND_STORM.minIntensity) * sandStormRoll(seed, cycle);
  let phase: SandStormPhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / SAND_STORM.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / SAND_STORM.fadingDays);
  }
  return { day, cycle, phase, intensity: clamp(intensity, 0, 1), untilDay: cycleStart + fadeEnd };
}

export interface SandStormSystemOptions {
  seed: number;
  /** 当前游戏日（由 sky 提供） */
  getTime: () => { dayCount: number };
  events: EventService;
}

export class SandStormSystem implements System {
  readonly name = 'sandStorm';

  /** 当前唯一沙暴快照：热应激 / HUD / 诊断共用这一份真源 */
  current: SandStormSnapshot = CALM(0, 0, SAND_STORM.startOffsetDays);
  /** 设置总闸：关闭后平滑回平静 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: SandStormPhase | null = null;

  private readonly seed: number;
  private readonly getTime: SandStormSystemOptions['getTime'];
  private readonly events: EventService;
  private lastPhase: SandStormPhase = 'calm';

  constructor(opts: SandStormSystemOptions) {
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.events = opts.events;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const dayCount = this.getTime().dayCount;
    const target = this.enabled
      ? sandStormAt(this.seed, dayCount)
      : CALM(dayCount, Math.floor(Math.max(0, dayCount) / SAND_STORM.periodDays), dayCount);

    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const phase: SandStormPhase = this.forced ?? target.phase;
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? SAND_STORM.minIntensity : target.intensity;

    // 阶段原子切换，强度指数逼近（帧率无关）
    const f = Math.min(1, Math.max(0, dt * SAND_STORM.blend));
    this.current = {
      ...target,
      phase,
      intensity: clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1),
    };

    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      const detail = { day: this.current.day, intensity: this.current.intensity };
      if (phase === 'warning') this.events.emit('sand:storm:warning', detail);
      else if (phase === 'active') this.events.emit('sand:storm:start', detail);
      else if (phase === 'calm') this.events.emit('sand:storm:end', detail);
    }
  }
}
