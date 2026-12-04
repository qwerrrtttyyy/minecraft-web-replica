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
    // 计时守卫（terrain-system / terrain 性能基准）在多文件并发下会被宿主负载放大成假失败；
    // #54 迁移后全部纯逻辑测试都进 Vitest，这里串行执行文件以保证门禁稳定。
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
