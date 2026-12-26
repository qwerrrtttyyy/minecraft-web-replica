# WebGPU 渲染后端 · 设计规格（技术更新）

> 日期：2026-12-19 ｜ 关联仓库：`qwerrrtttyyy/minecraft-web-replica` ｜ 版本基线：`1.6.10-alpha.1`
> 状态：**阶段 0 / 1、阶段 2 第一步、阶段 3 GPU compute 首次落地均已验证**；阶段 2 后续与阶段 3 工程化为后续更新。

---

## 0. 结论先行

这个项目**不能靠「把 `new THREE.WebGLRenderer()` 换成 `new WebGPURenderer()`」完成 WebGPU 更新**。
运行时唯一依赖 three.js 0.170，但渲染层深度绑定了 WebGL 的字符串 shader 管线：区块材质靠
`onBeforeCompile` 注入 GLSL、天穹是 `ShaderMaterial`、后处理是 `EffectComposer` + 两组自写
`ShaderPass`。three 的 WebGPU 路径走 **NodeMaterial / TSL**（编译到 WGSL 或 GLSL），
这三类 API 在 WebGPU 后端下全部不生效。

因此本次技术更新定义为一次**分阶段、双轨、可回退的渲染层迁移**：先把「选哪个后端」与
「引擎依赖什么接口」拆干净，再逐步把着色器逻辑搬成 TSL。阶段 0 不追求 WebGPU 出画面，
而要保证**默认构建逐位不变**，且为后续阶段留出唯一、可测试的接缝。

---

## 1. 现状审计：WebGL 绑定点清单

| 位置                                                               | 绑定点                                                                                                             | WebGPU 下的后果                          | 迁移方向                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | --------------------------------------- |
| `src/core/engine.ts:54,99`                                         | `WebGLRenderer` 类型 + 直接构造                                                                                    | 无工厂、无法注入后端                     | 结构接口 `EngineRenderer` + 工厂        |
| `src/core/engine.ts:133`                                           | `webglcontextlost/restored` 事件                                                                                   | WebGPU 无此事件，丢失后冻结              | device lost 钩子（阶段 1）              |
| `src/world/chunkManager.ts:584–630`                                | `injectLight` / `injectSway` / `injectWaterVivid` / `injectLegacyEmissive` / 水面顶点波，共 5 类 `onBeforeCompile` | 注入被忽略 → 光照、风摆、水波全丢        | TSL `colorNode` / `positionNode`        |
| `src/world/tiledAtlas.ts:44`                                       | `installTiledAtlas` 改写 `map_fragment`                                                                            | 图集平铺失效 → 采样到相邻 tile，贴图错乱 | TSL `uv().fract()` + `texture()`        |
| `src/gfx/sky.ts:110`                                               | 天穹 `ShaderMaterial`                                                                                              | 天空不渲染或报错                         | `MeshBasicNodeMaterial` + TSL           |
| `src/gfx/postFx.ts:2–6,446`                                        | `EffectComposer` / `RenderPass` / `UnrealBloomPass` / `OutputPass` / 2×`ShaderPass` / `WebGLRenderTarget`          | 整条链不可用                             | `PostProcessing` + `pass()` / `bloom()` |
| `src/photo/PhotoMode.ts:142,509`                                   | `domElement` / 同步截图                                                                                            | WebGPU 读回是异步的                      | 异步 readback（阶段 2）                 |
| `src/bootstrap/diagnostics.ts:268`、`src/diagnostics/bench.ts:185` | `renderer.info.render` / `getPixelRatio()`                                                                         | 字段结构差异                             | 适配层收敛                              |
| `src/bootstrap/base.ts:78`                                         | `new PostFX(engine.renderer, …)`                                                                                   | 强类型耦合 WebGL                         | 按后端能力门控                          |

另外 `src/gfx/atlas.ts`、`src/gfx/crackOverlay.ts`、粒子与实体模型大量使用
`MeshBasicMaterial` / `PointsMaterial` / `CanvasTexture`，这些**内置材质在
WebGPURenderer 上有对应节点实现**，不需要重写（r170 起由 renderer 的 node library 映射），
真正要动的是上面 8 类自定义 shader 逻辑。

## 2. 硬约束

1. **单文件产物**：`vite-plugin-singlefile` 内联全部 JS，`file://` 双击可玩；任何动态 import 分包都会破坏这一约束。
2. **零新增运行时依赖**：three 0.170 已固定，不引入 `@webgpu/types` 之外的运行库。
3. **默认行为逐位一致**：不开启实验开关时，帧、像素、存档、性能特征与改造前一致。
4. **可 A/B 回退**：沿用项目惯例（`?perf=off`、`?wasm=0`、`?bench=1`）提供 URL 强制回退。
5. **工程门禁**：TypeScript strict、Biome、`verify` 长链、CI 阶段覆盖守卫、文档一致性门禁不得降级。
6. **安全上下文**：WebGPU 需要 secure context；`file://` 在各浏览器实现不一致，必须按能力探测回退，不能假设可用。

## 3. 目标 / 非目标

**阶段 0（本次）**

- 后端决策逻辑集中、纯函数、可单测（`src/gfx/renderBackend.ts`）。
- 引擎渲染器**接口化**：`Engine` 不再硬编码 `THREE.WebGLRenderer`，支持异步初始化的后端。
- **独立实验构建轨道** `build:webgpu`，让 WebGPU 代码不进入默认单文件产物（体积零增量）。
- 新增测试、登记测试清单与 CI 阶段；README / CHANGELOG / 文档同步。
- 建立四层基准体系（[docs/BENCHMARKS.md](../BENCHMARKS.md)）：L0 统一微基准套件 +
  归档基线、L1 既有逻辑热点护栏、L2 `?bench=1` 真机基准、L3 双后端 A/B 流程，
  使后续阶段的性能结论有同机可比的数字而不是印象。

**非目标（本次不做）**

- 不产生 WebGPU 下的可见画面（TSL 材质重写未完成前强制门控）。
- 不升级 three 版本，不引入 compute shader，不改存档格式与任何玩法逻辑。

## 4. 架构

```
boot()
  ├─ resolveRendererFromUrl(search, settings.experimental, capability)
  │     → { kind, reason, fellBack }        // 唯一决策真源，F3 / 日志 / 测试共用
  └─ RendererFactory
        ├─ webgl  : new THREE.WebGLRenderer(...)          // 默认，逐位不变
        └─ webgpu : WebGPURenderer（实验构建，await init） // 阶段 1 才允许出画面
              ↓
      Engine(EngineRenderer 接口, ready: Promise<void>)
        ├─ start() 等 ready 后再进 rAF
        └─ post?.render(dt) 仅在 WebGL 后端挂载
```

**接口边界**：`EngineRenderer` 只声明引擎真正用到的方法（`domElement`、`setPixelRatio`、
`getPixelRatio`、`setSize`、`getDrawingBufferSize`、`render`、`dispose`、`outputColorSpace`、
`info`）。`THREE.WebGLRenderer` 天然满足该结构；`WebGPURenderer` 由薄适配层补齐。

**URL 语义**

- `?renderer=webgl`：强制 WebGL（对照基准、真机 A/B）。
- `?renderer=webgpu`：显式请求 WebGPU；实验开关关闭 / 非安全上下文 / 无适配器 → 回退 WebGL 并留 reason。
- 缺省 `auto`：仅在实验开关开启且能力齐备时自动选 WebGPU。

**构建轨道**：默认构建把 `three/webgpu` 别名到 `src/gfx/webgpu/stub.ts`，
`WEBGPU=1` 的实验构建不设别名、用 three 0.170 自带的 WebGPU 构建。
阶段 0 的材料门控恒为 false，`RendererFactory` 的 WebGPU 分支被 tree-shaking 整体剔除，
因此阶段 0 **实测两份产物同为约 1.74 MB**（默认构建连 stub 都不内联）；阶段 1 门控解除后
默认产物为 1,741.58 kB（仅 +2.27 kB 工厂分派接线），实验产物 2,295.04 kB。临时解除门控后
实验构建可成功编译并内联渲染器（约 2.2 MB），证明轨道可用，而默认产物始终零增量。

## 5. 阶段路线

| 阶段                      | 内容                                                                                      | 完成判据                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 0 · 骨架（已落地）        | 决策逻辑、接口化、异步 init、实验构建、四层基准体系、门禁与文档                           | 默认构建与像素基准不变；`test:webgpu` 与 `bench:check` 全绿                    |
| 1 · 材质 TSL 化（已落地） | 图集平铺、`aShade` 烘焙光照、风摆、水波、天穹 → `tslMaterials.ts` 节点图                  | `test:visual:webgpu` 实拍中心区亮度 / 颜色数断言通过；逐帧等价报告仍待阶段 2–3 |
| 2 · 后处理与读回          | bloom、调色、电影级 pass、OutputPass 色彩收口、摄影模式异步截图                           | vivid / vanilla 两档视觉等价，`?renderer=webgl` 可复现旧帧                     |
| 3 · compute 与决策        | mesher / 光照 / 噪声 GPU 化（与 WASM 内核做逐位等价自检）、真机性能基准、默认档位是否切换 | 按 `docs/BENCHMARKS.md` §WebGPU A/B 流程产出 L0 + L2 双后端对照报告            |

**阶段 1 已落地**：5 类 GLSL 注入全部 TSL 化后材料门控解除，实验构建的 WebGPU 后端
可出画面（见 `test:visual:webgpu` 实拍）。实拍踩过两处坑并已加护栏：Dawn 不支持
itemSize=1 的 uint8 顶点格式（packed8 光照在 TSL 路径转 Float32Array），以及共享
uniform 对象里重复解包 `aLight` 生成非法 WGSL（改为只解包一次）。

## 6. 风险与缓解

- **three 0.170 的 WebGPU 仍属实验性**：API 在后续版本变动较大（如 `PostProcessing` → `RenderPipeline`）。阶段 1 落地时先评估最小升级版本，单独作为一次技术更新，不与材质重写混做。
- **单文件体积**：WebGPU 渲染器代码只在实验构建内联；默认产物用别名 + tree-shaking 隔离。
- **色彩空间 / tone mapping**：阶段 2 第一步的节点链在 pass 的线性空间调色，WebGL 的 GradePass 在 sRGB 空间，逐帧截图比对仍待后续（不靠肉眼下结论）。
- **CI 无 GPU**：纯逻辑门禁照常；WebGPU 视觉回归用 Xvfb 有头 Chromium，容器 SwiftShader 适配器偶发 device lost，脚本区分环境跳过与代码失败并重试。
- **设备丢失 / 截图**：WebGPU 无 `webglcontextlost`，读回异步；阶段 1–2 单独补钩子和回归用例。

## 7. 验收清单（真机，手工）

1. 默认构建：`file://` 双击启动，F3 显示 `WebGL（自动）`，画面与改造前一致。
2. `?renderer=webgpu`（实验开关关闭）→ 回退并显示「实验性内容未开启」。
3. `?renderer=webgl` 在实验构建下强制回退，与默认构建逐帧对照。
4. 阶段 1 已验证：`test:visual:webgpu` 在支持设备上出画面；逐项视觉等价报告仍待阶段 2–3。
5. `?bench=1` 双后端 35 秒基准，记录帧耗时与驻留内存差异。

---

_本规格只描述技术更新的接缝与边界；具体任务拆分见 `docs/plans/2026-12-19-webgpu-backend.md`。_

## 6.5 阶段 3 · GPU compute A/B（已首次落地）

- 内核：`src/gfx/webgpu/tslCompute.ts`，`storage` + `Fn().compute(256×chunks)` →
  WGSL `@compute`，`computeAsync` / `getArrayBufferAsync`，虚拟 id `tsl-compute`。
- 等价：1 / 4 / 8 区块三档逐字节 `mismatches=0`（真源 `cpuSkyColumns`）。
- 性能（复用管线更新后）：GPU 3.00 / 4.90 / 7.90 ms vs CPU 0.10 / 0.40 / 0.30 ms；
  较旧形状 20.30 / 33.00 / 42.90 ms 提速 5.4~6.8×；纯派发 ~0.1 ms，读回占 98~100%。
- 判定：含全量读回的当前形状**不达收益阈值**，不替换生成 Worker；已新增 `dispatch()`
  免读回入口，需 storage 直连渲染才兑现到帧率。
- 实验性：auto 档恒 WebGL，仅显式 `?renderer=webgpu` + 总闸开启时启用，由 `test:webgpu:experimental` 守卫。
- 同场 A/B（`test:compute:ab`）：与改造前原版 CPU 对照，管线复用 5.8~8.1× 有价值；
  含读回形状仍慢 2.1~7.8×、不替换 Worker；遮光表跳过上传收益不稳定，已淘汰回退。
  结论见 `docs/BENCHMARKS.md` 与 `bench/compute-ab-report.json`。
- 档案：`bench/compute-report.json`；护栏：`test:compute:webgpu` / `test:tsl-compute`。
