import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 只收 test/**/*.test.ts；其余 CJS 断言脚本由 scripts/test-suites.mjs 统一编排
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // 用例之间存在可变单例（AI 注册表 / 配方表 / 方块表），关闭隔离会让
    // 「单跑通过、全量偶发失败」变成偶发故障。保持默认 isolate: true。
    isolate: true,
    pool: 'threads',
    // 历史原因：terrain / terrain-system 曾用绝对墙钟断言做计时守卫，多文件并发时会被宿主负载
    // 放大成假失败，故串行执行文件。这些墙钟断言已全部移除（见 docs/TESTING.md「计时断言约定」），
    // 该动机不再成立；但串行本身仍能压住重型用例（terrain-system 约 55s）对 4 核机器的争抢，
    // 暂保留取值不变，是否放开另做一次带对照的评估，不在本修复里改。
    fileParallelism: false,
    // 覆盖率（R4 第一阶段）：CI 阶段 5 经 test:coverage 同集执行并上传 lcov 产物。
    // 只上报不设阈值——阈值门禁待测得稳定基线后再分目录引入（先上报、后设阈）。
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.[jt]s'],
    },
  },
});
