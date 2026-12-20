/**
 * 沙暴纯逻辑（1.6.6 沙漠与绿洲）。
 *
 * 镜像 dustStorm.ts 的周期性灾害：由 seed + 游戏日确定性派生，
 * 预警 / 沙暴 / 消退 / 平静四阶段。骨架见 periodicDisaster.ts，
 * 运行时状态完全由已入档的 seed + dayCount 复现，不需要新增存档字段。
 * 数值在 core/desertTuning.ts。
 */

import { SAND_STORM } from '../core/desertTuning';
import {
  type DisasterPhase,
  type DisasterSnapshot,
  type DisasterSystemOptions,
  disasterAt,
  disasterRoll,
  PeriodicDisasterSystem,
} from './periodicDisaster';

export type SandStormPhase = DisasterPhase;
export type SandStormSnapshot = DisasterSnapshot;
export type SandStormSystemOptions = DisasterSystemOptions;

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random */
export function sandStormRoll(seed: number, cycle: number): number {
  return disasterRoll(seed, cycle, 0x85ebca6b, 0x27d4eb2f, 15, 13);
}

/** 确定性沙暴快照（四阶段语义见 periodicDisaster.disasterAt） */
export function sandStormAt(seed: number, dayCount: number): SandStormSnapshot {
  return disasterAt(SAND_STORM, dayCount, (cycle) => sandStormRoll(seed, cycle));
}

export class SandStormSystem extends PeriodicDisasterSystem {
  constructor(opts: SandStormSystemOptions) {
    super(
      {
        name: 'sandStorm',
        tuning: SAND_STORM,
        roll: sandStormRoll,
        events: { warning: 'sand:storm:warning', start: 'sand:storm:start', end: 'sand:storm:end' },
      },
      opts,
    );
  }
}
