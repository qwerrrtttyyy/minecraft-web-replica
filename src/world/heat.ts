/**
 * 中暑纯逻辑（1.7.0-alpha.1 热带风光）。
 *
 * 镜像 cold.ts 的热端对偶：高温列正午暴晒积累热应激，树荫 / 水中缓解，
 * 热浪期（HeatWaveSystem）叠加惩罚并加快中暑节拍。独立可测，无 three / DOM 依赖。
 */

import { HEAT, HEAT_WAVE } from '../core/tuning';
import type { System } from '../core/types';
import type { SurvivalState } from '../player/survival';

/**
 * 环境热应激（每秒惩罚，0 表示无）：
 * 高温列（t ≥ tempThreshold）白天暴晒，按温度超出幅度线性缩放；
 * 遮蔽（树荫 / 屋檐）大幅衰减，泡水直接清零；热浪强度 0~1 叠加额外惩罚。
 */
export function environmentHeat(
  temperature: number,
  daylight: number,
  sheltered: boolean,
  inWater: boolean,
  enabled = true,
  wave = 0,
): number {
  // 「天气与季节」关闭后不产生任何热应激
  if (!enabled) return 0;
  if (temperature < HEAT.tempThreshold) return 0;
  if (inWater) return 0;
  // 温度超出幅度 0~1 线性缩放，越热越快中暑
  const excess = (temperature - HEAT.tempThreshold) / (1 - HEAT.tempThreshold);
  let p = HEAT.noonPenalty * excess * daylight;
  // 热浪在暴晒惩罚之上叠加，同样受遮蔽衰减；wave 默认 0 保证旧调用逐值不变
  if (wave > 0) p += wave * HEAT_WAVE.penalty;
  if (sheltered) p *= HEAT.shelterMultiplier;
  return p;
}

/** 是否触发一次中暑：有惩罚 + 距上次伤害达到间隔（热浪期间隔缩短） */
export function heatstrokeDue(elapsedSinceDamage: number, penalty: number, wave = 0): boolean {
  if (penalty <= 0) return false;
  const interval = HEAT.damageInterval / (1 + wave * (HEAT_WAVE.damageRateBoost - 1));
  return elapsedSinceDamage >= interval;
}

export interface HeatContext {
  /** 玩家所在列的温度 0~1（来自 generator.columnInfo） */
  temperature: number;
  /** 0~1，日晒强度（夜晚为 0） */
  daylight: number;
  /** 头顶有遮蔽（树荫 / 屋檐） */
  sheltered: boolean;
  /** 身体泡在水中（游泳 / 淋雨不算） */
  inWater: boolean;
  /** 「天气与季节」设置；false 时热应激完全关闭 */
  enabled?: boolean;
  /** 热浪强度 0~1（来自 HeatWaveSystem.current.intensity） */
  wave?: number;
}

export interface HeatSystemOptions {
  survival: SurvivalState;
  observe: () => HeatContext;
  /** 中暑钩子：组装根接到 survival.damage(amount, cause, false, 'overheat') */
  hurt: (amount: number, cause: string, kind: 'overheat') => void;
}

export class HeatSystem implements System {
  readonly name = 'heat';

  private readonly survival: SurvivalState;
  private readonly observe: () => HeatContext;
  private readonly hurt: HeatSystemOptions['hurt'];
  private timer = 0;

  constructor(opts: HeatSystemOptions) {
    this.survival = opts.survival;
    this.observe = opts.observe;
    this.hurt = opts.hurt;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    if (!this.survival.isSurvival) return;
    const ctx = this.observe();
    const wave = Math.max(0, Math.min(1, ctx.wave ?? 0));
    const heat = environmentHeat(
      ctx.temperature,
      ctx.daylight,
      ctx.sheltered,
      ctx.inWater,
      ctx.enabled !== false,
      wave,
    );
    this.timer += dt;
    if (heatstrokeDue(this.timer, heat, wave)) {
      this.timer = 0;
      this.hurt(HEAT.damage + Math.round(wave * HEAT_WAVE.damageBonus), '中暑', 'overheat');
    }
  }
}
