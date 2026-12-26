# 基准体系（Benchmark Suite）

> 建立于 2026-12-19（WebGPU 技术更新同批）。唯一入口索引：本文件；
> L0 的用例清单是 `scripts/bench-cases.ts`，归档基线是 `bench/baseline.json`。

## 为什么要一套基准

项目此前已有不少分散的耗时守卫（`test/mesher-hotspot.test.ts` 带自己的 baseline、
`test:ai:perf`、`test:perf-quantiles`、`test:desert-perf`、`test/experiment-perf-scheduler.mjs`、
浏览器内 `?bench=1`），但它们口径不同、没有统一档案，无法回答一个关键问题：
**某次技术更新（尤其 WebGPU 后端切换）到底让哪一层变快 / 变慢了多少？**

本体系把基准分成四层，各自解决不同尺度的问题，互不替代：

| 层              | 工具                                                                                            | 测什么                                                 | 何时用                                         |
| --------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------- |
| L0 微基准       | `npm run bench` / `bench:check` / `bench:baseline`                                              | 10 个纯 CPU 热点的 ns/op，固定输入 + min-of-rounds     | 每次改到观测层 / 调度 / 网格 / 噪声 / 后端决策 |
| L1 逻辑热点护栏 | `test:mesher-hotspot`、`test:ai:perf`、`test:perf-quantiles`、`test:perf-services`、`test:perf` | 单系统成本上限、逐位等价、防饿死语义                   | CI 每轮（verify 链）                           |
| L2 真机基准     | `?bench=1`（35 秒固定场景）、`?perf=off` 对照、`test:visual`                                    | 帧间隔 p50/p95/p99、长任务、区块网格统计               | 真机 / Xvfb，发版前                            |
| L3 WebGPU A/B   | `build:webgpu` + `test:visual:webgpu` 出画面 + `test:visual:webgpu:post`（阶段 2 后处理）       | 阶段 1 出画面、阶段 2 验证 vivid 档；数值 A/B 待阶段 3 | 阶段 3 决定是否切换默认后端                    |

## L0 快速上手

```bash
npm run bench            # 跑全套 10 个 case，结果写 test/artifacts/bench-results.json
npm run bench:check      # 跑全套并与 bench/baseline.json 对比（CI 用，阈值 3×）
npm run bench:baseline   # 重采基线并写 bench/baseline.json（同机、空闲时）
node scripts/bench-suite.mjs --only world/ --rounds 7 --json   # 排查单组
node scripts/bench-suite.mjs --compare bench/baseline.json --tolerance 1.1  # 同机精确 A/B
```

结果 JSON（schema 1）字段：`generatedAt` / `node` / `platform` / `rounds` /
`warmupRounds` / `cases[id] = { label, iters, minNsPerOp, medianNsPerOp, meanNsPerOp, maxNsPerOp }`。
`bench/baseline.json` 是同 schema 的归档基线，提交进仓库；`test/artifacts/` 下的
本次结果不提交。

**计时口径**：用例 `setup()` 由 Vite SSR 加载器喂入 `load()`，构造开销不计入；
每轮循环 `iters` 次 `fn()`，主指标取 `min(msPerRound) / iters × 1e6`（ns/op）。
min-of-rounds 压掉宿主负载抖动；**跨机器数值不可比**，基线对比只用于
「同机 A/B」与「数量级退化」两种判定。

## 用例清单（10 项）

| id                       | 测的对象                                       | 为什么入选                            |
| ------------------------ | ---------------------------------------------- | ------------------------------------- |
| `backend/select`         | `resolveRendererFromUrl`（6 组 URL×能力）      | WebGPU 更新的新增启动路径             |
| `perf/quantiles`         | `selectQuantiles`（120 样本 quickselect）      | 本轮提速对象                          |
| `perf/quantiles-sort`    | 旧 `subarray().sort()` 路径                    | 同机内部对照，防止"优化"被悄悄换回    |
| `perf/report`            | `PerfService.report()` 20 系统 × 120 帧        | 观测层端到端收益                      |
| `scheduler/frame`        | `FrameScheduler.update()` 20 系统 + 软预算     | 每帧必跑的调度热路径                  |
| `benchStats/frames`      | `summarizeFrames`（1000 帧）                   | L2 真机基准的统计层成本，本轮调优对象 |
| `benchStats/frames-sort` | 旧 `filter` + 展开 + `sort` 路径（同 1000 帧） | 同机内部对照，防统计优化被换回        |
| `world/light-packing`    | 顶点光照打包往返（512 顶点）                   | 与 TSL 材质 / compute 迁移对照        |
| `world/noise-fbm`        | `Noise.fbm2`（3 octaves）                      | WASM 内核 / GPU compute 的 CPU 基线   |
| `world/mesher`           | `meshChunk`（固定 fixture 前 4 section）       | 阶段 3 compute 网格化的对照锚点       |

新增用例必须同步 `npm run bench:baseline`；`test:bench-suite` 会断言
「清单 ↔ 基线」集合逐项一致，漏重采直接 CI 失败。

## 阈值与判定

1. **内部对照**（同机同轮次，不受机器差异影响）：
   `perf/quantiles < perf/quantiles-sort × 0.9`（实测 0.37~0.41×，约 2.5~3× 提速）；
   `benchStats/frames < benchStats/frames-sort × 0.9`（实测 **0.04×**，约 23× 提速）。
   两项与 `test:perf-quantiles` / `test/bench-stats.test.ts` 的逐位等价守卫互相印证。
2. **基线对比**：`bench:check` 用 `--tolerance 3`（CI 跨机器，防数量级退化）；
   同机精确 A/B 用 `--tolerance 1.1`。缺失 case 直接失败，新增 case 只提示重采。
   对基线 < 500 ns 的 ns 级 case 额外加 **1 µs 绝对容差**（`max(3×基线, 基线+1µs)`）：
   几百纳秒的阈值挡不住一次 GC / 调度抖动，实测 `backend/select` 曾假失败 4.59×；
   容差只放宽这些极短 case，数量级退化仍被拦下。守卫见 `test/bench-suite.test.ts`。
3. **L1 断言**仍由各自的 Vitest 守卫负责（逐位等价、成本上限），L0 不替代它们。

短 case（如 `backend/select`）单次 min 会偏乐观，允许用 `--rounds 7` 复测；
不要为一次抖动改代码或改基线，先同机复跑两次。

## 阶段 3 · GPU compute A/B（首次落地 + 管线复用性能更新）

`bench/compute-report.json` 是 `test:compute:webgpu` 在 Xvfb + SwiftShader（WebGPUBackend）
下的真机档案：`Fn().compute(256×chunks)` 把天空光列预计算搬上 GPU，1/4/8 区块三档输入
全部与 `cpuSkyColumns` 逐字节等价（`mismatches=0`）。CPU 取 min-of-5；GPU 含读回取
预热后 min-of-3；`dispatchMs` 为免读回纯派发（预热后 min-of-5）。

**性能更新（本轮）**：此前每次 `run()` 都重建三个 `StorageBufferAttribute` 与 `ComputeNode`，
three 按 `computeNode.id` 缓存的 WGSL 管线每次失效、重复编译。现改为构造期一次性建好
内核与 buffer，`run()` / `dispatch()` 只做 `TypedArray.set` + `needsUpdate` 上传与派发。

| 区块 | 体素 / invocations | 旧 GPU ms（重建管线） | 新 GPU ms（复用管线） | 提速 | 纯派发 ms | 读回占比 |
| ---- | ------------------ | --------------------- | --------------------- | ---- | --------- | -------- |
| 1    | 65,536 / 256       | 20.30                 | 3.00                  | 6.8× | 0.00      | 100%     |
| 4    | 262,144 / 1,024    | 33.00                 | 4.90                  | 6.7× | 0.10      | 98%      |
| 8    | 524,288 / 2,048    | 42.90                 | 7.90                  | 5.4× | 0.10      | 99%      |

CPU 参考 0.10 / 0.40 / 0.30 ms。8× 数据 GPU 仅增 2.6×，并行扩展性仍成立；
`dispatchMs` 近零是**命令提交**开销（`computeAsync` 不等 GPU 执行完成），不等于 GPU 计算耗时，
端到端必须以含读回的 `gpuMs` 为准。

**结论（诚实口径）**：管线复用把端到端降到原来的 1/5~1/7，是真实可复现的性能提升；
但含全量读回仍慢于高度优化的 CPU 循环 12~30×，且读回占 98~100% 耗时，
**当前形状仍不替换生成 Worker 里的 `initColumnLight`**。新增 `dispatch()` 免读回入口，
后续「storage 直接参与渲染、不回 CPU」才是把这段算力兑现到帧率的路径；跨机器数值不可比。

## 同场 A/B · 与改造前原版对照（价值判定）

`bench/compute-ab-report.json` 由 `test:compute:ab` 生成：同一页面、同一 WebGPURenderer、
同一组确定性输入、同一时刻，把四条路径摆在一起量，避免跨轮次归档数字受宿主负载误导。

| 区块 | 原版 CPU ms | 优化前形状 ms | 当前形状 ms | 免读回 ms | 复用提速 | 相对原版 | 读回占比 |
| ---- | ----------- | ------------- | ----------- | --------- | -------- | -------- | -------- |
| 1    | 0.50        | 22.60         | 3.90        | 0.00      | 5.79×    | 7.80× 慢 | 100%     |
| 4    | 1.40        | 33.20         | 4.10        | 0.00      | 8.10×    | 2.93× 慢 | 100%     |
| 8    | 2.70        | 38.00         | 5.70        | 0.10      | 6.67×    | 2.11× 慢 | 98%      |

「优化前形状」是脚本内逐行复刻的旧实现（每次 run 重建 attribute 与 ComputeNode）；
「原版 CPU」是 `cpuSkyColumns`，即改造前 `initColumnLight` 第 1 步的真源。
两条读回路径三档全部 `mismatches=0`。

**价值判定（不粉饰）**：

- ✅ **有价值**：管线复用，同场 5.8~8.1× 提速，已保留在 `tslCompute.ts`。
- ❌ **已淘汰**：「遮光表快照比对、未变则跳过 256KB 上传」。三轮同场测得省下
  0~1.4ms 抖动、不稳定，还引入 65536 次逐元素比对（CPU 比对 0.036ms vs 转换 0.009ms），
  净收益不足以证明有价值，已回退；报告 `rejected` 字段留档。
- ⚠️ **不划算**：含全量读回的 GPU 形状相对改造前原版 CPU 仍慢 2.1~7.8×，
  读回占 97~100%，**0/3 档端到端更快**，因此不替换生成 Worker。
- `dispatch()` 免读回提交开销近零，但那只是命令提交、不等于 GPU 执行完成；
  storage 直连渲染才是把算力兑现到帧率的路径。

## WebGPU 阶段 3 的 A/B 流程（后续）

1. 在同机、空闲、同一浏览器版本下，先 `npm run bench` + `npm run bench:baseline` 固化 CPU 侧基线。
2. 默认构建跑 `?bench=1` 保存 JSON；实验构建跑两份：`?renderer=webgpu` 与 `?renderer=webgl`。
3. 对照 L2 的帧 p50/p95/p99、长任务、区块网格统计，以及 L0 的 `world/*` 项（compute 化后应下降）。
4. 阶段 2 已把 vivid 档接成 TSL 节点后处理链，但节点链在 pass 的线性空间调色，
   与 WebGL 的 sRGB 空间 GradePass 不做逐像素等价承诺；逐帧对照报告仍待阶段 2 后续。
   只有视觉等价与性能数据同时达标，才讨论把 WebGPU 提升为默认后端。
5. WebGPU **确定保持实验轨道**：auto 档恒 WebGL，仅显式 `?renderer=webgpu` + 实验总闸开启
   才启用，由 `test:webgpu:experimental` 在真机产物上钉死；默认 `dist` 兼容包仍走 WebGL。
   帧级双后端对照仍待免读回直连渲染工程化后再执行，不提前宣称帧率收益。
   设计规格与验收清单见 `docs/specs/2026-12-19-webgpu-backend-design.md` §7。

## 既有基准的关系

- `test/mesher-hotspot.test.ts` + `test/mesher-hotspot-baseline.json`：24 区块生产 fixture 的
  **结构量 + 逐字节哈希护栏**，比 L0 的 `world/mesher` 更重、更严格，继续保留。
- `src/diagnostics/bench.ts`（`?bench=1`）：35 秒四相位真机基准，输出可复制 JSON，
  是 L2 的主工具；`src/diagnostics/benchStats.ts` 的统计成本由 L0 `benchStats/frames` 跟踪。
- `test/experiment-perf-scheduler.mjs`：调度器受控实验，结论已并入 L1 `test:perf-services`。
