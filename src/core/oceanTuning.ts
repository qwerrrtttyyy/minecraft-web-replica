/**
 * 动态海洋数值中心（「动态海洋与更真实的岛屿」内容更新）。
 *
 * 刻意独立成文件，不塞进 core/tuning.ts —— 后者是多分支合并热点，
 * 历史经验是把新常量单独放能让冲突面降到 0（见实施契约铁律 2）。
 * 这里只放纯数值，不依赖 three / DOM / World，任何逻辑层都能直接读取。
 */
export const OCEAN = {
  TIDE_AMPLITUDE: 0.5, // 视觉潮差（格），看得出但不穿模
  TIDE_PERIOD_DAYS: 0.5, // 半日潮：一天两次涨落
  TIDE_SPRING_DAYS: 8, // 朔望月：8 游戏日一次大潮
  WAVE_BANDS: 5, // 波浪叠加层数
  CURRENT_MAX: 0.35, // 洋流最大速度（格/秒）
  FOAM_BAND_WIDTH: 1.2, // 岸线泡沫带宽（格）
} as const;
