/**
 * 沙漠热应激纯逻辑（1.6.6 沙漠与绿洲）。
 *
 * 镜像 aridity.ts 的荒芜对偶：站在沙漠群系（DESERT_BIOMES）的开阔地表
 * 白天持续积累「暴晒消耗」，直接写入生存系统的 exhaustion 池（4 点折算
 * 1 点饱和 / 饥饿）；树荫 / 屋檐大幅衰减，沙暴期（SandStormSystem）叠加惩罚。
 * 泡水清零——热了就跳进水里。独立可测，无 three / DOM 依赖。
 */

import { DESERT_HEAT } from '../core/desertTuning';
import type { System } from '../core/types';
import type { SurvivalState } from '../player/survival';

/**
 * 环境沙漠热应激消耗（每秒 exhaustion，0 表示无）：
 * 沙漠群系白天按基准速率积累，夜晚降到夜间速率（夜里没有暴晒）；
 * 遮蔽（树荫 / 屋檐）大幅衰减；沙暴强度 0~1 叠加额外消耗。
 */
export function environmentDesertHeat(
  desert: boolean,
  daylight: number,
  sheltered: boolean,
  inWater: boolean,
  enabled = true,
  storm = 0,
): number {
  // 「天气与季节」总闸关闭后不产生任何热应激消耗
  if (!enabled) return 0;
  if (!desert) return 0;
  if (inWater) return 0;
  // 白天暴晒走基准速率，夜晚只剩夜风消耗；daylight 连续插值保证黄昏平滑过渡
  let p = DESERT_HEAT.nightDrain + (DESERT_HEAT.baseDrain - DESERT_HEAT.nightDrain) * daylight;
  // 沙暴在暴晒之上叠加（风裹着热沙抽干水分），同样受遮蔽衰减
  if (storm > 0) p += storm * DESERT_HEAT.stormPenalty;
  if (sheltered) p *= DESERT_HEAT.shelterMultiplier;
  return p;
}

export interface DesertHeatContext {
  /** 玩家所在列是否属于沙漠群系（desert / desert_dunes / mesa / volcano） */
  desert: boolean;
  /** 0~1，日晒强度（夜晚为 0） */
  daylight: number;
  /** 头顶有遮蔽（树荫 / 屋檐） */
  sheltered: boolean;
  /** 身体泡在水中（游泳 / 淋雨不算） */
  inWater: boolean;
  /** 「天气与季节」设置；false 时热应激完全关闭 */
  enabled?: boolean;
  /** 沙暴强度 0~1（来自 SandStormSystem.current.intensity） */
  storm?: number;
}

export interface DesertHeatSystemOptions {
  survival: SurvivalState;
  observe: () => DesertHeatContext;
}

export class DesertHeatSystem implements System {
  readonly name = 'desertHeat';

  private readonly survival: SurvivalState;
  private readonly observe: () => DesertHeatContext;
  /** 上一帧的热应激消耗（诊断 / HUD 可读，纯逻辑测试断言用） */
  lastRate = 0;

  constructor(opts: DesertHeatSystemOptions) {
    this.survival = opts.survival;
    this.observe = opts.observe;
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    if (!this.survival.isSurvival) return;
    const ctx = this.observe();
    const storm = Math.max(0, Math.min(1, ctx.storm ?? 0));
    const rate = environmentDesertHeat(
      ctx.desert,
      ctx.daylight,
      ctx.sheltered,
      ctx.inWater,
      ctx.enabled !== false,
      storm,
    );
    this.lastRate = rate;
    if (rate > 0) this.survival.exhaust(rate * dt);
  }
}
