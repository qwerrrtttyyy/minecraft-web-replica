/**
 * 干燥应激纯逻辑（1.6.5 荒芜的大陆）。
 *
 * 镜像 heat.ts 的荒芜对偶：站在荒芜群系（wasteland / dead_forest / salt_flat）的
 * 开阔地表会持续积累「干燥消耗」，直接写入生存系统的 exhaustion 池（4 点折算
 * 1 点饱和 / 饥饿）；树荫 / 屋檐大幅衰减，沙尘暴期（DustStormSystem）叠加惩罚。
 * 泡水清零——渴了就跳进水里。独立可测，无 three / DOM 依赖。
 */

import { ARIDITY } from '../core/tuning';
import type { System } from '../core/types';
import type { SurvivalState } from '../player/survival';

/**
 * 环境干燥消耗（每秒 exhaustion，0 表示无）：
 * 荒芜群系白天按基准速率积累，夜晚降到夜间速率（夜里没有暴晒）；
 * 遮蔽（树荫 / 屋檐）大幅衰减；沙尘暴强度 0~1 叠加额外消耗。
 */
export function environmentAridity(
  arid: boolean,
  daylight: number,
  sheltered: boolean,
  inWater: boolean,
  enabled = true,
  storm = 0,
): number {
  // 「天气与季节」关闭后不产生任何干燥消耗
  if (!enabled) return 0;
  if (!arid) return 0;
  if (inWater) return 0;
  // 白天暴晒走基准速率，夜晚只剩夜风消耗；daylight 连续插值保证黄昏平滑过渡
  let p = ARIDITY.nightDrain + (ARIDITY.baseDrain - ARIDITY.nightDrain) * daylight;
  // 沙尘暴在暴晒之上叠加（风裹着盐尘抽干水分），同样受遮蔽衰减
  if (storm > 0) p += storm * ARIDITY.stormPenalty;
  if (sheltered) p *= ARIDITY.shelterMultiplier;
  return p;
}

export interface AridityContext {
  /** 玩家所在列是否属于荒芜群系（wasteland / dead_forest / salt_flat） */
  arid: boolean;
  /** 0~1，日晒强度（夜晚为 0） */
  daylight: number;
  /** 头顶有遮蔽（树荫 / 屋檐） */
  sheltered: boolean;
  /** 身体泡在水中（游泳 / 淋雨不算） */
  inWater: boolean;
  /** 「天气与季节」设置；false 时干燥应激完全关闭 */
  enabled?: boolean;
  /** 沙尘暴强度 0~1（来自 DustStormSystem.current.intensity） */
  storm?: number;
}

export interface AriditySystemOptions {
  survival: SurvivalState;
  observe: () => AridityContext;
}

export class AriditySystem implements System {
  readonly name = 'aridity';

  private readonly survival: SurvivalState;
  private readonly observe: () => AridityContext;
  /** 上一帧的干燥消耗（诊断 / HUD 可读，纯逻辑测试断言用） */
  lastRate = 0;

  constructor(opts: AriditySystemOptions) {
    this.survival = opts.survival;
    this.observe = opts.observe;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    if (!this.survival.isSurvival) return;
    const ctx = this.observe();
    const storm = Math.max(0, Math.min(1, ctx.storm ?? 0));
    const rate = environmentAridity(ctx.arid, ctx.daylight, ctx.sheltered, ctx.inWater, ctx.enabled !== false, storm);
    this.lastRate = rate;
    if (rate > 0) this.survival.exhaust(rate * dt);
  }
}
