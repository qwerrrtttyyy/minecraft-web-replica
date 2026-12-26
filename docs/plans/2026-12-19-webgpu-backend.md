# WebGPU 渲染后端 · 实施计划

> 关联设计：`docs/specs/2026-12-19-webgpu-backend-design.md`
> 原则：每次提交都可独立通过 `npm run verify`；默认构建的行为与体积不得回退。

## 阶段 0 · 骨架与门禁（本次更新）

- [x] 审计 WebGL 绑定点，形成设计规格与风险清单。
- [x] `src/gfx/renderBackend.ts`：URL 请求解析、能力快照、后端决策、回退原因、F3 文案。
- [x] `test/webgpu-backend.test.ts`：决策矩阵（auto / 强制 / 实验总闸 / 非安全上下文 / 无适配器）。
- [x] 引擎渲染器接口化：`Engine` 依赖 `EngineRenderer` 结构接口，支持可选的异步 `initRenderer`。
- [x] 实验构建轨道：默认构建把 `three/webgpu` 别名到 stub，`WEBGPU=1` 用真实现；阶段 0 门控使两份产物同为约 1.74 MB（零增量），临时解除门控的实验构建编译通过并内联渲染器（约 2.2 MB）。
- [x] 四层基准体系：`docs/BENCHMARKS.md` 索引、`scripts/bench-suite.mjs` + `bench-cases.ts`、
      9 个用例、`bench/baseline.json` 归档基线、内部对照与结构守卫。
- [x] 测试清单 / CI 阶段 / `verify` 链 / README / CHANGELOG 同步登记。
- [x] 能力门控：未完成 TSL 材质前，`webgpu` 决策不会让 WebGL-only 材质进入 WebGPU 后端。
- [x] 收尾：`experimental` 由 `loadOptions()` 预读并透传 `buildBase()`；异步 `init()` 失败
      不再留未捕获异常，同步 / 异步失败共用降级文案。

## 阶段 1 · 材质 TSL 化（已落地：WebGPU 出画面）

> 实现落在 `src/gfx/materialBackend.ts`（注册处）、`src/gfx/webgpu/tslMaterials.ts`（真实现）、
> `tslMaterialsStub.ts`（默认构建替身）；three 未升级，仍用 0.170 自带的 WebGPU/TSL。

- [x] `src/gfx/webgpu/tslMaterials.ts`：用 `MeshBasicNodeMaterial` 复刻 4 个区块通道。
  - [x] 图集平铺：`aTileOrigin + fract(uv) * tileSize`（`installTiledAtlas` 等价）。
  - [x] 烘焙光照：`aShade` + 昼夜天空光 + packed8/float2 解包（`injectLight` 等价）。
  - [x] 植物风摆：`injectSway` 等价的 `positionNode`。
  - [x] 水面：顶点微波 + `injectWaterVivid` 等价的 `colorNode` / `positionNode`。
- [x] 天穹 ShaderMaterial → `MeshBasicNodeMaterial` + TSL（渐变、太阳光晕、地平线霞光、抖动）。
- [x] `ChunkManager` / `Sky` 按工厂分派材质；几何与顶点属性共用（packed8 光照在 TSL 路径转 Float32Array，数值不变）。
- [x] 真机实拍：`test:visual:webgpu`（Xvfb 有头 + 固定种子 autostart + PNG 像素断言 + device lost 重试/环境跳过）。
- [x] 契约自检：`test:tsl-materials` 19 项；`test:renderer-factory` 更新到阶段 1 语义 15 项。
- [ ] three 版本升级评估、device lost 恢复钩子、逐帧视觉等价报告 → 并入阶段 2。

## 阶段 2 · 后处理与读回（第一步已落地）

- [x] `EffectComposer` → `PostProcessing` + `pass(scene, camera)`（WebGPU 后端，虚拟 id `tsl-post-fx`）。
- [x] `GradeShader` → TSL；`CinematicShader` → TSL 子集（ACES / 分色 / 暗角 / 颗粒）；
      帧参数真源 `computePostFxFrame`，WebGL / 节点两轨共用。
- [ ] `UnrealBloomPass` → `bloom()`：three 0.170 无屏幕空间 bloom 节点，待升级后补；
      12 步体积光同理（`CinematicShader` 的径向色差 / 光束尚未 TSL 化）。
- [x] 色彩收口：`PostProcessing` 自动 `renderOutput` 做 tone mapping / sRGB；
      `test:visual:webgpu:post` 的 vivid 实拍通过。
- [ ] 逐帧截图比对：节点链在 pass 的线性空间调色，WebGL 的 GradePass 在 sRGB 空间，
      目前不承诺逐像素等价。
- [ ] 摄影模式 / 截图：同步 `toDataURL` → 异步 readback，补 `test:photo` 等价用例。
- [ ] `vivid` / `vanilla` 双档与 `?renderer=webgl` 的视觉等价报告。

## 阶段 3 · compute 与默认档位决策（首次落地已验证）

- [x] 光照列 compute 可行性验证：`tslCompute.ts`（storage + `Fn().compute`），1/4/8 区块
      逐字节等价（`mismatches=0`），CPU 真源由 `cpuSkyColumns` ↔ `initColumnLight` oracle 守卫。
- [x] 本机 A/B 档案 `bench/compute-report.json`：GPU 8× 数据仅 2.1× 时间，但含读回慢 110~203×，
      **判定不替换 Worker**。
- [x] 管线复用性能更新：构造期一次建内核 / WGSL 管线，端到端 5.4~6.8× 提速；
      新增 `dispatch()` 免读回入口，真机 A/B 归档 `bench/compute-report.json`。
- [x] WebGPU 确定为实验能力（auto 恒 WebGL、仅显式请求启用），`test:webgpu:experimental` 守卫。
- [x] 同场 A/B 与原版对照（`test:compute:ab`）：保留有价值的管线复用，淘汰收益不稳定的遮光表跳过上传。
- [ ] 免读回工程化：storage 直接参与渲染 / 更大批量，再评估把 mesher / 噪声搬上 compute。
- [ ] 按 `docs/BENCHMARKS.md` 的 WebGPU A/B 流程跑 L0（`bench:check` + `world/*` 项）
      与 L2（`?bench=1` 双后端），记录帧耗时、显存、启动耗时。
- [ ] 依据数据决定是否把 WebGPU 提升为默认后端；在此之前默认恒为 WebGL。

## 回滚路径

任何阶段出现视觉或性能回退：`?renderer=webgl` 立即回到既有路径；实验构建轨道独立，
默认产物从一开始就不含 WebGPU 代码，删除 `WEBGPU=1` 构建脚本即可完全撤销本次更新。
