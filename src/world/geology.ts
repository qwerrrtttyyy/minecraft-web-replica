/**
 * 地质活动轴（1.7.0-alpha.2「地脉苏醒」）。
 *
 * 镜像 coldWave.ts / heatWave.ts：由 seed + 游戏日确定性派生预警 / 活跃 / 消退 / 平静，
 * 运行时状态完全由已入档的 seed + dayCount 复现，**不新增存档字段**。
 *
 * 与寒潮 / 热浪的差别：本轴是「三灾害共用的应力真源」，震中所在的地带
 * （陆地 / 火山 / 海洋）与本轮基础强度共同派生灾害类型，地震是其余两者的前震。
 * 刻意不依赖 three.js / DOM / World：纯函数可被 Vitest 直吃。
 *
 * 两条硬约束（实验回归覆盖）：
 *  - 震中在每个周期开始时锁定一次，不随玩家移动漂移，否则整轮 kind 与伤害半径都会抖；
 *  - 载入存档后只恢复阶段表现，不重发边沿事件、不重放地形破坏。
 */

import { GEO } from '../core/tuning';
import { clamp, type System } from '../core/types';
import type { EventService } from '../services/events';

/** 震中地带：由生成器群系名经 classifyZone 映射，保持纯值输入 */
export type GeoZone = 'land' | 'volcano' | 'ocean';
export type GeoPhase = 'calm' | 'warning' | 'active' | 'fading';
export type GeoKind = 'none' | 'quake' | 'eruption' | 'tsunami';

export interface GeoPoint {
  x: number;
  z: number;
}

export interface GeologySnapshot {
  day: number;
  cycle: number;
  phase: GeoPhase;
  /** 0~1 平滑应力，F3 / HUD 与诊断共用这一份真源 */
  stress: number;
  /** 0~1 本轮灾害强度（calm 与 warning 起点为 0） */
  intensity: number;
  /** 震级，与 intensity 同源，供事件载荷使用 */
  magnitude: number;
  untilDay: number;
  /** 本轮灾害类型：整轮内稳定，由基础强度与地带判定，不随渐变强度抖动 */
  kind: GeoKind;
  epicenter: GeoPoint;
}

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random */
export function geoRoll(seed: number, cycle: number): number {
  let h = (seed ^ Math.imul(Math.max(0, Math.floor(cycle)), 0x27d4eb2d)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) | 0;
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** 震中：以玩家（focus）为中心的确定性偏移，保证灾害落在可感知的局部范围 */
export function geoEpicenter(seed: number, cycle: number, focusX: number, focusZ: number): GeoPoint {
  const angle = geoRoll(seed ^ 0x5f3a, cycle) * Math.PI * 2;
  const radius = GEO.epicenterRadius * Math.sqrt(geoRoll(seed ^ 0x1b7d, cycle));
  return {
    x: Math.round(focusX + Math.cos(angle) * radius),
    z: Math.round(focusZ + Math.sin(angle) * radius),
  };
}

/** 本轮基础强度：同 seed + cycle 恒定，供阈值判定（渐变 intensity 不参与） */
export function geoBaseIntensity(seed: number, cycle: number): number {
  return GEO.minIntensity + (1 - GEO.minIntensity) * geoRoll(seed, cycle);
}

/**
 * 本轮灾害类型：低强度只释放为地震，达到阈值后在火山带唤醒火山 / 在海域推海啸。
 * 阈值判定让「联动」不是必然事件，避免每轮都三灾齐发。
 */
export function geoKindFor(zone: GeoZone, baseIntensity: number, phase: GeoPhase): GeoKind {
  if (phase === 'calm') return 'none';
  if (zone === 'volcano' && baseIntensity >= GEO.eruptionThreshold) return 'eruption';
  if (zone === 'ocean' && baseIntensity >= GEO.tsunamiThreshold) return 'tsunami';
  return 'quake';
}

const CALM = (day: number, cycle: number, untilDay: number, epicenter: GeoPoint): GeologySnapshot => ({
  day,
  cycle,
  phase: 'calm',
  stress: 0,
  intensity: 0,
  magnitude: 0,
  untilDay,
  kind: 'none',
  epicenter,
});

/** 内部实现：震中由调用方给定，保证系统层可把整轮震中锁定在同一个坐标 */
function snapshotFromEpicenter(seed: number, dayCount: number, epicenter: GeoPoint, zone: GeoZone): GeologySnapshot {
  const day = Math.max(0, dayCount);
  const cycle = Math.floor(day / GEO.periodDays);
  const cycleStart = cycle * GEO.periodDays;
  const phaseDay = day - cycleStart;

  const start = GEO.startOffsetDays;
  const warnEnd = start + GEO.warningDays;
  const activeEnd = warnEnd + GEO.activeDays;
  const fadeEnd = activeEnd + GEO.fadingDays;

  if (phaseDay < start || phaseDay >= fadeEnd) {
    return CALM(day, cycle, phaseDay < start ? cycleStart + start : cycleStart + GEO.periodDays, epicenter);
  }

  const base = geoBaseIntensity(seed, cycle);
  let phase: GeoPhase;
  let intensity: number;
  if (phaseDay < warnEnd) {
    phase = 'warning';
    intensity = base * ((phaseDay - start) / GEO.warningDays);
  } else if (phaseDay < activeEnd) {
    phase = 'active';
    intensity = base;
  } else {
    phase = 'fading';
    intensity = base * (1 - (phaseDay - activeEnd) / GEO.fadingDays);
  }
  intensity = clamp(intensity, 0, 1);
  return {
    day,
    cycle,
    phase,
    stress: intensity,
    intensity,
    magnitude: intensity,
    untilDay: cycleStart + fadeEnd,
    kind: geoKindFor(zone, base, phase),
    epicenter,
  };
}

/**
 * 便捷纯函数：震中由 (seed, cycle, 玩家所在位置) 派生。
 * 适合测试与一次性推导；运行时请优先用 geoAtEpicenter 锁定震中。
 */
export function geoAt(seed: number, dayCount: number, focusX = 0, focusZ = 0, zone: GeoZone = 'land'): GeologySnapshot {
  const cycle = Math.floor(Math.max(0, dayCount) / GEO.periodDays);
  return snapshotFromEpicenter(seed, dayCount, geoEpicenter(seed, cycle, focusX, focusZ), zone);
}

/** 系统用：震中已锁定，同 seed / 天数 / 震中 / 地带必然逐位一致 */
export function geoAtEpicenter(
  seed: number,
  dayCount: number,
  epicenter: GeoPoint,
  zone: GeoZone = 'land',
): GeologySnapshot {
  return snapshotFromEpicenter(seed, dayCount, epicenter, zone);
}

export interface GeologySystemOptions {
  seed: number;
  getTime: () => { dayCount: number };
  getFocus: () => { x: number; z: number };
  /** 由组装根注入：震中群系 → 地带，系统本身不 import 生成器 */
  classify?: (x: number, z: number) => GeoZone;
  /** 载入存档时置 true：首帧只对齐阶段，不重发事件、不重放地形破坏 */
  restoreFromSave?: boolean;
  events: EventService;
}

/**
 * 地质活动系统：阶段原子切换 + 强度指数逼近（帧率无关）。
 * 事件只在阶段边沿与轮次切换时发出，避免每帧事件风暴；插件 / HUD / 音效只读 current。
 */
export class GeologySystem implements System {
  readonly name = 'geology';

  current: GeologySnapshot = CALM(0, 0, GEO.startOffsetDays, { x: 0, z: 0 });
  /** 实验性玩法总闸：关闭后平滑回平静，已落盘地形不回滚 */
  enabled = true;
  /** 自动化测试强制阶段；null 表示按历法推导 */
  forced: GeoPhase | null = null;

  private readonly seed: number;
  private readonly getTime: GeologySystemOptions['getTime'];
  private readonly getFocus: GeologySystemOptions['getFocus'];
  private readonly classify: (x: number, z: number) => GeoZone;
  private readonly events: EventService;
  private readonly restoreFromSave: boolean;
  private initialized = false;
  private lastPhase: GeoPhase = 'calm';
  private lastKind: GeoKind = 'none';
  private lastCycle = -1;
  private lockedCycle = -1;
  private lockedEpicenter: GeoPoint = { x: 0, z: 0 };

  constructor(opts: GeologySystemOptions) {
    this.seed = opts.seed;
    this.getTime = opts.getTime;
    this.getFocus = opts.getFocus;
    this.classify = opts.classify ?? (() => 'land');
    this.restoreFromSave = opts.restoreFromSave ?? false;
    this.events = opts.events;
  }

  /** 本轮锁定的震中（只读，供 F3 / 测试验证不漂移） */
  get epicenter(): GeoPoint {
    return this.lockedEpicenter;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const { dayCount } = this.getTime();
    const cycle = Math.floor(Math.max(0, dayCount) / GEO.periodDays);

    // 震中只在周期切换时按当时的玩家位置计算一次，之后整轮锁定。
    // 否则玩家每走一格，震中、地带、kind、伤害半径都会跟着抖。
    if (cycle !== this.lockedCycle) {
      this.lockedCycle = cycle;
      const focus = this.getFocus();
      this.lockedEpicenter = geoEpicenter(this.seed, cycle, focus.x, focus.z);
    }
    const epicenter = this.lockedEpicenter;
    const zone = this.classify(epicenter.x, epicenter.z);
    const target = this.enabled
      ? geoAtEpicenter(this.seed, dayCount, epicenter, zone)
      : CALM(dayCount, cycle, dayCount, epicenter);

    // 载入存档：首帧把阶段 / 轮次 / kind 对齐到推导值，然后直接返回。
    // 已落盘的 edits 差分本身就是结果，不能再发一次 start 事件重排破坏队列。
    if (!this.initialized) {
      this.initialized = true;
      if (this.restoreFromSave) {
        this.lastPhase = target.phase;
        this.lastCycle = target.cycle;
        // lastKind 保持 none：读档会话里没发生过本轮灾害，不该补发 eruption:end / tsunami:end
        this.lastKind = 'none';
        this.current = {
          ...target,
          stress: target.intensity,
          intensity: target.intensity,
          magnitude: target.intensity,
        };
        return;
      }
    }

    const phase: GeoPhase = this.forced ?? target.phase;
    // 强制钩子：保留推导出的强度，平静期强制时给强度下限，便于测试事件与表现
    const targetIntensity =
      this.forced && target.intensity === 0 && this.forced !== 'calm' ? GEO.minIntensity : target.intensity;
    const f = clamp(dt * GEO.blend, 0, 1);
    const intensity = clamp(this.current.intensity + (targetIntensity - this.current.intensity) * f, 0, 1);
    const kind =
      phase === 'calm'
        ? 'none'
        : target.kind !== 'none'
          ? target.kind
          : geoKindFor(zone, geoBaseIntensity(this.seed, cycle), phase);

    this.current = {
      ...target,
      phase,
      stress: intensity,
      intensity,
      magnitude: intensity,
      kind,
      epicenter,
    };

    if (this.current.cycle !== this.lastCycle) {
      this.lastCycle = this.current.cycle;
      this.events.emit('geo:stress', { day: this.current.day, cycle: this.current.cycle, stress: intensity });
    }
    if (phase !== this.lastPhase) {
      this.emitEdge(phase);
      this.lastPhase = phase;
    }
    if (phase !== 'calm') this.lastKind = this.current.kind;
  }

  private emitEdge(phase: GeoPhase): void {
    const { day, intensity, magnitude, epicenter, kind } = this.current;
    const detail = { day, intensity, magnitude, epicenter, kind };
    if (phase === 'warning') {
      this.events.emit('geo:quake:warning', detail);
      // eruption:start 表示「火山苏醒 / 预热」，真正的地表改写在 active 阶段入队
      if (kind === 'tsunami') {
        this.events.emit('geo:tsunami:warning', { day, intensity, front: epicenter, direction: 1 });
      } else if (kind === 'eruption') {
        this.events.emit('geo:eruption:start', { day, intensity, center: epicenter });
      }
    } else if (phase === 'active') {
      this.events.emit('geo:quake:start', detail);
      if (kind === 'tsunami') {
        this.events.emit('geo:tsunami:landfall', { day, intensity, front: epicenter, direction: 1 });
      }
    } else if (phase === 'calm') {
      this.events.emit('geo:quake:end', { day, intensity, epicenter, kind: this.lastKind });
      if (this.lastKind === 'tsunami') {
        this.events.emit('geo:tsunami:end', { day, intensity, front: epicenter });
      } else if (this.lastKind === 'eruption') {
        this.events.emit('geo:eruption:end', { day, intensity, center: epicenter });
      }
      this.lastKind = 'none';
    }
  }
}
