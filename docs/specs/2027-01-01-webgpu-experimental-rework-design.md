# 基于现行 main 的 WebGPU 实验轨道重做 · 设计规格

> 状态：现行规格（2027-01-01）。记录「什么必须成立」，不记录版本沿革。
> 配套执行计划见 [plans/2027-01-01-webgpu-experimental-rework.md](../plans/2027-01-01-webgpu-experimental-rework.md)。

## 1. 背景与红线

早期实验分支的阶段 0~3 建立在旧基线上：带 PostFX / QualityGovernor / ssaa 的 Engine、
`injectWaterVivid` 水面、GLSL 注入到 TSL 节点材质的重写与节点后处理。现行 main
（版本 `1.6.11`，未发布口径 `1.6.13`）已移除后处理与动态分辨率体系，注入点换成
`injectWaterWave` / `injectLight`（sunShadowUniforms / seasonMix）/ 草侧 overlay / 边框剔除。
把旧分支补丁直接贴到 main 会覆盖这些演进，因此本轮按 main 现行结构重做。

红线：

- 默认构建（含 `build:web`）行为逐位不变：产物不含 WebGPU 渲染器 / TSL 节点图；
- 不复活 main 已移除的 PostFX / QualityGovernor / ssaa 体系；
- 不改动既有方块 / 物品 id、协议与数值契约表；不新增依赖（three 0.170 自带 WebGPU 构建）；
- 清单驱动体系不变：新增套件登记进 `scripts/test-suites.mjs`，CI 8 阶段结构不改；
- 实验性语义保持：auto 恒 WebGL、仅显式 `?renderer=webgpu` 启用、总闸关闭回退。

## 2. 轨道架构

编译期双轨（`vite.config.ts`）：

- `define: { __WEBGPU_BUILD__: ... }`：默认 false，决策层看不见 `navigator.gpu`；
- 虚拟 id：`tsl-compute` 在默认构建解析到极小替身，`WEBGPU=1` 解析到真 TSL 内核；
- `three/webgpu` 在默认构建别名到 stub（构造即抛错，防止静默走错后端）。

运行期接缝（`src/gfx/rendererFactory.ts` + `src/gfx/renderBackend.ts`）：把 URL、实验开关、
能力快照合成为 `RendererResolution`；选中 WebGPU 才注入 `createRenderer` / `initRenderer`
并注册 compute 工厂。`Engine` 只认 `EngineRenderer` 结构接口，默认路径同步进 rAF；
异步后端先立 `rendererReady` 门闩，`start()` 等它 resolve 后再进循环。
`buildBase(app, loadOptions().experimental)` 是唯一接线点，与 launch 的 settings 同源。

## 3. 阶段 3：compute storage 直连渲染

`SkyColumnCompute` 用 `storage()` / `Loop()` / `compute()` 实现区块天空光列预计算，
CPU 真源为 `computeBackend.cpuSkyColumns()`（与 `initColumnLight` 第 1 步同式），
要求 GPU 读回逐字节等价。

- 内核构造期另建只读镜像节点 `skyReadBuf`（`toReadOnly()`，与可写 `skyBuf` 共用
  `StorageBufferAttribute` → 同一张 GPU buffer，access 独立）。**不能**对可写节点直接调
  `toReadOnly()`，否则 compute 的 `element(idx).assign()` 会生成非法 WGSL。
- `createSkyColumnRenderMaterial()` 按 `uv()` 推导 `(列, 层)` 索引 `element(idx)` 采样，
  输出 `level/15` 灰度节点材质；整条路径无 `getArrayBufferAsync`、无纹理上传。
- 同场 A/B：路径 A `compute.run()` 读回 → `DataTexture` 上传 → 内置材质渲染；
  路径 B `compute.dispatch()` → 节点材质直读 storage → 渲染。两条都渲染到同一
  RenderTarget，用 `readRenderTargetPixelsAsync` 取像素做逐点对照与耗时对照。

## 4. 契约与边界

- `test:tsl-compute`（25 项）与 `test:tsl-compute-render`（19 项）把节点图 / 免读回 /
  单区块边界钉成源码级护栏；`test:compute:render` 真机生成
  `bench/compute-render-report.json`。
- 渲染读回两条路径都有，不冒充「无读回」，也不参与相对判定；实验面板单区块、
  不接 `ChunkManager` 主渲染链、不承诺逐色阶视觉等价、不宣称帧率收益，
  **不替换生成 Worker**。
- 默认后端恒 WebGL；显式 WebGPU 下雪迹贴花、天穹 dome 与**区块核心光照链**
  、图集平铺、邻接族、顶点位移与片元细节全链已在 L1 节点化，兼容提示清零；
  WebGPURenderer 忽略 `onBeforeCompile` 的部分已无 GLSL 注入残留。
  compute 天空光列已由同步桥默认接入主渲染链（L1 13/13），但仍只覆盖
  `vLight.x`、单区块镜像；不宣称两后端逐像素视觉等价，也不替换 `aLight` 真源。
  实验轨道只保证「能出画面 + compute 闭环可验证」，不承诺主场景视觉等价
  （这是与旧分支阶段 1/2 成果的明确差异）。`test:visual:webgpu` 把这条已知边界
  单独计数并从页面错误中断言排除，其余 console error / pageerror 仍直接判 FAIL。
