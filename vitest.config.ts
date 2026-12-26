import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // 决策纯函数测试按实验轨道语义覆盖（能力齐备 → auto 选 WebGPU）
  define: { __WEBGPU_BUILD__: 'true' },
  // 与 vite.config.ts 的默认构建同构：Node 侧把 three/webgpu 指向 stub。
  // three 0.170 的 webgpu 构建在模块顶层读 `self`，Node 下会直接抛
  // ReferenceError；纯逻辑测试只需工厂决策，不需要真实渲染器。
  resolve: {
    alias: [
      { find: 'three/webgpu', replacement: path.resolve(root, 'src/gfx/webgpu/stub.ts') },
      // 与默认 vite 构建同构：TSL 节点材质只在实验构建内联
      { find: 'tsl-materials', replacement: path.resolve(root, 'src/gfx/webgpu/tslMaterialsStub.ts') },
      // 阶段 2 与默认 vite 构建同构：节点后处理只在实验构建内联
      { find: 'tsl-post-fx', replacement: path.resolve(root, 'src/gfx/webgpu/tslPostFxStub.ts') },
      // 阶段 3 与默认 vite 构建同构：compute 内核只在实验构建内联
      { find: 'tsl-compute', replacement: path.resolve(root, 'src/gfx/webgpu/tslComputeStub.ts') },
    ],
  },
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
