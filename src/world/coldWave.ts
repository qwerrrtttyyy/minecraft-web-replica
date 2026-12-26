/**
 * 极寒寒潮纯逻辑（1.6.1-alpha.1 内容更新）。
 *
 * 现有 cold.ts 只处理温和的天气 / 冬季 / 夜晚惩罚；本模块负责「寒潮来袭」——
 * 由 seed + 游戏日确定性派生的周期性灾害，有预警 / 极寒 / 消退 / 平静四个阶段。
 *
 * 刻意不依赖 three.js / DOM / World / 存档：纯函数可被 CJS 快照直接 require，
 * 运行时状态完全由已入档的 seed + dayCount 复现，因此不需要新增存档字段。
 */

import { COLD_WAVE } from '../core/tuning';
import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

export type ColdWavePhase = 'calm' | 'warning' | 'active' | 'fading';

export interface ColdWaveSnapshot {
  /** 累计游戏日 */
  day: number;
  /** 寒潮轮次（floor(day / periodDays)） */
  cycle: number;
  phase: ColdWavePhase;
  /** 0~1，极寒强度（calm 为 0） */
  intensity: number;
  /** 本轮结束的游戏日；calm 时为下一轮起点 */
  untilDay: number;
}

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random（照 weather.ts 的 lightningRoll） */
export function coldWaveRoll(seed: number, cycle: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const CALM = (day: number, cycle: number, untilDay: number): ColdWaveSnapshot => ({
  day,
  cycle,
  phase: 'calm',
  intensity: 0,
  untilDay,
});

/**
 * 确定性寒潮快照：周期内的 startOffsetDays 之前与 fadingDays 之后均为平静，
 * 预警 / 消退阶段强度线性升降，极寒阶段保持本轮基础强度。
 */
export function coldWaveAt(seed: number, dayCount: number): ColdWaveSnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / COLD_WAVE.periodDays);
  const cycleStart = cycle * COLD_WAVE.periodDays;
  const phaseDay = day - cycleStart;

  const start = COLD_WAVE.startOffsetDays;
  const warnEnd = start + COLD_WAVE.warningDays;
  const activeEnd = warnEnd + COLD_WAVE.activeDays;
  const fadeEnd = activeEnd + COLD_WAVE.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return CALM(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + COLD_WAVE.periodDays);
  }

  const base = COLD_WAVE.minIntensity + (1 - COLD_WAVE.minIntensity) * coldWaveRoll(seed, cycle);
  let phase: ColdWavePhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / COLD_WAVE.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / COLD_WAVE.fadingDays);
  }
  return { day, cycle, phase, intensity: clamp(intensity, 0, 1), untilDay: cycleStart + fadeEnd };
}

export interface ColdWaveSystemOptions {
  seed: number;
  /** 当前游戏日（由 sky 提供） */
  getTime: () => { dayCount: number };
  events: EventService;
}

export class ColdWaveSystem implements System {
  readonly name = 'coldWave';

  /** 当前唯一寒潮快照：温暖 / 冻伤 / 天候 / HUD / 诊断共用这一份真源 */
  current: ColdWaveSnapshot = CALM(0, 0, COLD_WAVE.startOffsetDays);
  /** 设置总闸：关闭后平滑回平静 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: ColdWavePhase | null = null;

  private readonly seed: number;
  private readonly getTime: ColdWaveSystemOptions['getTime'];
  private readonly events: EventService;
  private lastPhase: ColdWavePhase = 'calm';

  constructor(opts: ColdWaveSystemOptions) {
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.events = opts.events;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const dayCount = this.getTime().dayCount;
    const target = this.enabled
      ? coldWaveAt(this.seed, dayCount)
      : CALM(dayCount, Math.floor(Math.max(0, dayCount) / COLD_WAVE.periodDays), dayCount);

    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const phase: ColdWavePhase = this.forced ?? target.phase;
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? COLD_WAVE.minIntensity : target.intensity;

    // 阶段原子切换，强度指数逼近（帧率无关）
    const f = Math.min(1, Math.max(0, dt * COLD_WAVE.blend));
    this.current = {
      ...target,
      phase,
      intensity: clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1),
    };

    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      const detail = { day: this.current.day, intensity: this.current.intensity };
      if (phase === 'warning') this.events.emit('cold:wave:warning', detail);
      else if (phase === 'active') this.events.emit('cold:wave:start', detail);
      else if (phase === 'calm') this.events.emit('cold:wave:end', detail);
    }
  }
}
