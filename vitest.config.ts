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
    coverage: {
      provider: 'v8',
      include: ['src/player/**', 'src/world/**', 'src/services/**', 'src/save/**', 'src/entity/**'],
      reporter: ['text', 'html'],
      reportsDirectory: 'test/artifacts/coverage',
    },
  },
});
