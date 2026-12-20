/**
 * 极寒寒潮纯逻辑（1.6.1-alpha.1 内容更新）。
 *
 * 现有 cold.ts 只处理温和的天气 / 冬季 / 夜晚惩罚；本模块负责「寒潮来袭」——
 * 由 seed + 游戏日确定性派生的周期性灾害，有预警 / 极寒 / 消退 / 平静四个阶段。
 *
 * 骨架见 periodicDisaster.ts（与热浪 / 沙尘暴 / 沙暴共用）；
 * 刻意不依赖 three.js / DOM / World / 存档：运行时状态完全由已入档的 seed + dayCount 复现。
 */

import { COLD_WAVE } from '../core/tuning';
import {
  type DisasterPhase,
  type DisasterSnapshot,
  type DisasterSystemOptions,
  disasterAt,
  disasterRoll,
  PeriodicDisasterSystem,
} from './periodicDisaster';

export type ColdWavePhase = DisasterPhase;
export type ColdWaveSnapshot = DisasterSnapshot;
export type ColdWaveSystemOptions = DisasterSystemOptions;

/** 稳定整数哈希：同 seed + cycle 恒定，无 Math.random */
export function coldWaveRoll(seed: number, cycle: number): number {
  return disasterRoll(seed, cycle, 0x85ebca6b, 0xc2b2ae35, 16, 16);
}

/** 确定性寒潮快照（四阶段语义见 periodicDisaster.disasterAt） */
export function coldWaveAt(seed: number, dayCount: number): ColdWaveSnapshot {
  return disasterAt(COLD_WAVE, dayCount, (cycle) => coldWaveRoll(seed, cycle));
}

export class ColdWaveSystem extends PeriodicDisasterSystem {
  constructor(opts: ColdWaveSystemOptions) {
    super(
      {
        name: 'coldWave',
        tuning: COLD_WAVE,
        roll: coldWaveRoll,
        events: { warning: 'cold:wave:warning', start: 'cold:wave:start', end: 'cold:wave:end' },
      },
      opts,
    );
  }
}
