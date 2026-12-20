/**
 * 热浪纯逻辑（1.6.4 热带风光）。
 *
 * 镜像 coldWave.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 热浪 / 消退 / 平静四阶段。骨架见 periodicDisaster.ts，
 * 运行时状态完全由已入档的 seed + dayCount 复现，不需要新增存档字段。
 */

import { HEAT_WAVE } from '../core/tuning';
import {
  type DisasterPhase,
  type DisasterSnapshot,
  type DisasterSystemOptions,
  disasterAt,
  disasterRoll,
  PeriodicDisasterSystem,
} from './periodicDisaster';

export type HeatWavePhase = DisasterPhase;
export type HeatWaveSnapshot = DisasterSnapshot;
export type HeatWaveSystemOptions = DisasterSystemOptions;

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random */
export function heatWaveRoll(seed: number, cycle: number): number {
  return disasterRoll(seed, cycle, 0x9e3779b9, 0x85ebca6b, 16, 16);
}

/** 确定性热浪快照（四阶段语义见 periodicDisaster.disasterAt） */
export function heatWaveAt(seed: number, dayCount: number): HeatWaveSnapshot {
  return disasterAt(HEAT_WAVE, dayCount, (cycle) => heatWaveRoll(seed, cycle));
}

export class HeatWaveSystem extends PeriodicDisasterSystem {
  constructor(opts: HeatWaveSystemOptions) {
    super(
      {
        name: 'heatWave',
        tuning: HEAT_WAVE,
        roll: heatWaveRoll,
        events: { warning: 'heat:wave:warning', start: 'heat:wave:start', end: 'heat:wave:end' },
      },
      opts,
    );
  }
}
