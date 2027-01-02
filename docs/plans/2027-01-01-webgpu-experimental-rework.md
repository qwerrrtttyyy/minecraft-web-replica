# 基于现行 main 的 WebGPU 实验轨道重做 · 执行计划

> 状态：已完成（2027-01-01）。基线为远端 main `9aa5faf`（`1.6.11`，未发布 `1.6.13`）。
> 设计契约见 [specs/2027-01-01-webgpu-experimental-rework-design.md](../specs/2027-01-01-webgpu-experimental-rework-design.md)。

## 1. 基线核对

- `git ls-remote origin refs/heads/main` → `9aa5faf`，比本地旧 main `a8fe2dd` 新；
  以 codeload 的 main 快照为基底，不基于旧实验分支的快照。
- 核对依赖：three 0.170 / vite 6.4.6 / vitest 5.1.2 / biome 2.6.8 与旧轨道一致，
  常量 `CHUNK_SIZE=16` / `WORLD_HEIGHT=256` 未变；但 Engine、注入点、清单 / CI 体系已演进。

## 2. 落地步骤

1. **编译期双轨**：`vite.config.ts` 增加 `__WEBGPU_BUILD__` define 与
   `three/webgpu`、`tsl-compute` 的 stub / 真实现别名；`vitest.config.ts` 同构别名。
2. **决策层**：移植 `buildFlags.ts` / `renderBackend.ts`，重写 `rendererFactory.ts`
   为 main 适配版（只注册 compute 工厂，不引入旧材质 / 后处理虚拟 id）。
3. **Engine 最小侵入**：新增 `EngineRenderer` 结构接口与可选工厂参数，
   默认路径同步进 rAF 不变；`bootstrap/base.ts` 注入决策，`boot.ts` 预读 experimental；
   `bootstrap/world.ts` 的软件光栅器探测改为对无 WebGL 上下文的后端保守降级。
4. **阶段 3 内核**：移植 `computeBackend.ts` 与 `webgpu/tslCompute.ts` 全套
   （含只读镜像与 `createSkyColumnRenderMaterial`）及 stub / backend 适配层。
5. **验证资产**：`test:webgpu` / `test:renderer-factory` 单测、
   `test:tsl-compute` / `test:tsl-compute-render` 契约自检、真机 A/B 脚本六套；
   视觉回归按 main 现行结构调整：移除已失效的后处理档断言，
   改为 `?atmos=legacy` 天穹对照，并显式标注 GLSL / ShaderMaterial 兼容提示边界。
6. **体系同步**：`scripts/test-suites.mjs` 登记 5 个套件 + 6 个手动入口 + 5 个工具脚本；
   文档索引、CHANGELOG、README / README_EN 同步。CI 8 阶段结构不改。

## 3. 验证结果

- `test:webgpu` 11 项、`test:renderer-factory` 16 项、
  `test:tsl-compute` 28 项、`test:tsl-compute-render` 19 项、
  `test:tsl-materials` 29 项、`check:chunk-light` 32 项、
  `check:chunk-motion` 18 项、`check:chunk-foliage` 20 项、
  `check:sky-bridge` 19 项（L1 节点化切片与主链同步桥）全部通过。
- `test:compute:render` 真机（Xvfb + SwiftShader / WebGPUBackend）：
  CPU 真源与两路径像素 `mismatches=0`、非零点 27120/27120 全对应；
  含读回与直连同场 A/B 详见 [BENCHMARKS.md](../BENCHMARKS.md) 与
  `bench/compute-render-report.json`。
- `test:visual:webgpu` / `test:visual:webgpu:atmos` 出画面且像素断言达标；
  `test:webgpu:experimental` 在容器软件适配器下偶发 device lost，按 SKIP-ENV 处理，
  不把环境抖动包装成通过。
- 生产化性能第 1 步：上传量 768→512 KiB/轮（`opacity` 引用相等跳过），
  `test:upload:ab` 三路交错 A/B 与 `bench/upload-ab-report.json`；计时收益抖动内不认定，
  `kernelZero` 对照档保留但回退出生产路径。
- 批量档 `test:compute:render:batch`（4 区块）：非零点 107992/107992 全对应，
  含读回 13.20 ms vs 直连 8.80 ms（1.50×），归档 `bench/compute-render-batch-report.json`。
- `test:production-readiness` 分级门禁：L0 9/9、L1 13/13、L2 1/3、L3 1/4，当前级别 L1，
  归档 `bench/production-readiness.json`；分级定义见
  [生产化分级设计](../specs/2027-01-01-webgpu-productionization-design.md)。
- `check:device-lost` 15 项契约自检与 `test:device-lost` 真机闭环通过：
  主动 `destroy()` → `deviceLostRecoveries 0→1` → 换 canvas → 再次出画面，
  详见 [BENCHMARKS.md](../BENCHMARKS.md) 与 `bench/device-lost-report.json`。
- `run-verify --check`、`check-ci-suites`、`check-docs`、`typecheck`、
  默认与实验构建均通过。

## 4. 后续（按生产化分级推进）

扩大批量、上传量优化、L1 两处节点材质切片、注册链消费者、设备丢失恢复与
区块材质全链节点化切片均已落地（`test:tsl-materials` 29 项 / `check:chunk-light` 32 项 / `check:chunk-motion` 18 项 / `check:chunk-foliage` 20 项 /
兼容提示 2→1→0 / 区块光照真机生效，详见 [BENCHMARKS.md](../BENCHMARKS.md)）。
**L1 收官**：compute 天空光列同步桥已把坐标 / 派发时机 / 默认开启 + 能力回退
全部落地，真机 `dispatch=4 / fallback=false`，L1 13/13、当前级别 L1。
**L2 进展**：`test:frame-budget` 已建立 3×90 帧稳态基准（L2 1/3），但容器
SwiftShader 下 p50≈358ms 远未达预算，只作口径与漂移记录，不宣称收益。
同步桥派发去重（FNV-1a 指纹 + 四条件门控，`check:sky-bridge` 23 项）与
`test:upload:stability` 同页 3 轮跨轮次框架均已就位；3 轮全档逐字节等价但
0/3 档跨轮稳定达标，报告诚实写 `ok=false`，不冒充 L2 达成。
**L2 再进展**：`test:path-ab` 把「更快」口径对齐生产路径，但单轮 3/3 档
被后续复测（1/3 档）推翻；新增 `test:path-ab:stability` 同页 3 轮，报告
`ok=false`，门禁收紧为跨轮判定，该项保持 PEND（L2 1/3）。
**L3 结构准备**：灰度档位（默认 off）、`WEBGPU_L2_COMPLETE` 升格闸门、异步
适配器能力探测、持久化一键回滚与 `?resetRollback=1` 运维通道全部落地，
`check:rollout` 14 项契约 + 6 组数值化单测 + `test:rollback` 部分真机证据；
L3 0/4 → 1/4，auto 恒 WebGL 红线不动。
**下一步最高价值**（L2）：两个计时收益项都需真实 GPU 环境复测；随后再谈
L3 的 auto 升格与生成 Worker 协同。
再评估 mesher 上 compute 与帧预算（L2）。把 WebGPU 升格为默认后端（L3）还需解决
生成 Worker 与主线程 GPU 的架构冲突，并补齐跨平台矩阵与灰度回滚。完整门槛与路线见
[生产化分级设计](../specs/2027-01-01-webgpu-productionization-design.md)。
