/**
 * 沙尘暴纯逻辑（1.6.5 荒芜的大陆）。
 *
 * 镜像 coldWave.ts / heatWave.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 沙尘暴 / 消退 / 平静四阶段。骨架见 periodicDisaster.ts，
 * 运行时状态完全由已入档的 seed + dayCount 复现，不需要新增存档字段。
 */

import { DUST_STORM } from '../core/tuning';
import {
  type DisasterPhase,
  type DisasterSnapshot,
  type DisasterSystemOptions,
  disasterAt,
  disasterRoll,
  PeriodicDisasterSystem,
} from './periodicDisaster';

export type DustStormPhase = DisasterPhase;
export type DustStormSnapshot = DisasterSnapshot;
export type DustStormSystemOptions = DisasterSystemOptions;

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random */
export function dustStormRoll(seed: number, cycle: number): number {
  return disasterRoll(seed, cycle, 0x9e3779b9, 0x2545f491, 15, 13);
}

/** 确定性沙尘暴快照（四阶段语义见 periodicDisaster.disasterAt） */
export function dustStormAt(seed: number, dayCount: number): DustStormSnapshot {
  return disasterAt(DUST_STORM, dayCount, (cycle) => dustStormRoll(seed, cycle));
}

export class DustStormSystem extends PeriodicDisasterSystem {
  constructor(opts: DustStormSystemOptions) {
    super(
      {
        name: 'dustStorm',
        tuning: DUST_STORM,
        roll: dustStormRoll,
        events: { warning: 'dust:storm:warning', start: 'dust:storm:start', end: 'dust:storm:end' },
      },
      opts,
    );
  }
}
