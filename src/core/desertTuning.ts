/**
 * 沙漠与绿洲（1.6.6）数值中心。
 *
 * 独立成文件而不进 core/tuning.ts：tuning.ts 处于分支合并热点，把本任务的
 * 数值块隔离在这里，合并冲突面最小。纯数据，无 three / DOM 依赖。
 */

/** 沙漠域群系：desertHeat / sandStorm / 仙人掌丛化共用的「是不是沙漠」判定 */
export const DESERT_BIOMES: readonly string[] = ['desert', 'desert_dunes', 'mesa', 'volcano'];

/**
 * 沙漠热应激数值（镜像 ARIDITY 的结构，荒芜用「干燥」，沙漠用「暴晒」）。
 * 单位与 aridity.ts 相同：每秒 exhaustion（4 点折算 1 点饥饿）。
 */
export const DESERT_HEAT = {
  /** 白天沙漠群系暴晒基准速率（每秒 exhaustion） */
  baseDrain: 0.9,
  /** 夜间剩余速率（夜里没有暴晒，只剩夜风） */
  nightDrain: 0.08,
  /** 遮蔽（树荫 / 屋檐）衰减系数 */
  shelterMultiplier: 0.15,
  /** 沙暴期叠加惩罚（强度 1 时每秒额外 exhaustion） */
  stormPenalty: 0.6,
  /** 泡水清零由 environmentDesertHeat 保证，无需数值 */
  /** 夜开仙人掌绽放的日照阈值：daylight 低于此值视为夜 */
  nightBloomDaylight: 0.3,
  /** 沙漠仙人掌每次 tick 丛化概率 */
  cactusClumpChance: 0.08,
  /** 丛化落格所需的最低土壤养分 */
  cactusClumpMinSoil: 20,
} as const;

/**
 * 沙暴数值（镜像 DUST_STORM 的四阶段确定性派生，不新增存档字段）。
 * 沙暴由 seed + 游戏日复现，周期 / 阶段天数与沙尘暴错开，避免两类灾害同步。
 */
export const SAND_STORM = {
  /** 周期（游戏日） */
  periodDays: 9,
  /** 周期内第几天开始（前段平静） */
  startOffsetDays: 4,
  /** 预警天数 */
  warningDays: 1,
  /** 沙暴持续天数 */
  activeDays: 2,
  /** 消退天数 */
  fadingDays: 1,
  /** 本轮基础强度下限 */
  minIntensity: 0.35,
  /** 强度指数逼近速率（帧率无关） */
  blend: 1.5,
} as const;
