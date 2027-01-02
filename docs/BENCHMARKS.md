# 基准口径与 WebGPU 实验轨道数据

> 本页只记口径与可复现结论；跨机器数值不可比，容器软件适配器只作形状判定，不作帧率承诺。

## 分层

| 层             | 入口                                                                                                                                | 口径                                                      | 用途                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------- |
| L1 纯逻辑      | `bench:check` / `test:perf-quantiles`                                                                                               | Node 侧微基准，与 `bench/baseline.json` 比较              | 防回归（阈值 3×）           |
| L2 浏览器实景  | `test:visual` / `test:mobile`                                                                                                       | Xvfb + 软件光栅器出画面与像素断言                         | 视觉回归                    |
| L3 WebGPU 实验 | `build:webgpu` + `test:compute:webgpu` / `test:compute:ab` / `test:compute:render` / `test:compute:render:batch` / `test:upload:ab` | GPU compute 等价 + 免读回直连渲染 / 批量 / 上传量同场 A/B | 阶段 3 后续是否切换默认后端 |

## 阶段 3 · compute storage 直连渲染（重做版）

上一轮结论把瓶颈钉在「读回占绝大部分端到端耗时」：`dispatch()` 只是命令提交，
不等于算力兑现。本轮在现行 main 上重建首个 **GPU 写 → GPU 读** 闭环：

- `SkyColumnCompute.skyStorage()` 暴露 compute 写出的只读镜像节点
  （`computeBackend.ts` 以 `unknown` 声明可选契约，默认构建不认识节点图）；
  `createSkyColumnRenderMaterial()` 按 `uv()` 推导 `(列, 层)` 索引采样，
  输出 `level/15` 灰度节点材质。
- 路径 A（对照）：`compute.run()` 读回 → `DataTexture` 上传 → 内置材质渲染；
  路径 B（直连）：`compute.dispatch()` → 节点材质直读 storage → 渲染。
  两条都渲染到同一 RenderTarget，用 `readRenderTargetPixelsAsync` 取像素，
  断言与 `cpuSkyColumns` 的非零点分布全对应、两路径像素一致。
- `test:compute:render`（Xvfb 真机）生成 `bench/compute-render-report.json`，
  `test:tsl-compute-render` 19 项契约自检守住节点图 / 免读回 / 单区块边界。
  另有 `test:visual:webgpu` / `test:visual:webgpu:atmos`（`?atmos=legacy` 天穹对照）
  守「实验构建真的出画面」；现行 main 的 GLSL / ShaderMaterial 在 WebGPU 后端会打印
  `NodeMaterial ... is not compatible` 兼容提示，这是已知边界，单独计数、不冒充视觉等价。

**真机结果（Xvfb + SwiftShader / WebGPUBackend，单区块 256×256）**：
CPU 真源 `mismatches=0`、两路径像素 `mismatches=0`、非零点 `27120/27120` 全对应
（`flipY=true`，`grayMax=255`）。同场端到端：含读回约 8~10 ms（其中 compute
读回约 3~4 ms）vs 直连约 4~5 ms，节省约 3~5 ms（约 1.6~2.1×，跨轮次抖动）；
精确数值以 `bench/compute-render-report.json` 为准（脚本每轮重生成，不写死）。
节省量与 A 路径的读回耗时同量级，印证「瓶颈在读回」而非 GPU 计算。

**批量档（扩大批量）**：`test:compute:render:batch`（`MC_CHUNKS=4`）让一次 dispatch
覆盖 4 个区块，storage 按 `[chunk][layer][col]` 平铺，渲染面板用 `uv.y` 推导全局层号
直读同一张 buffer，RT 为 256×1024。真机：CPU 真源与两路径像素 `mismatches=0`、
非零点 `107992/107992` 全对应；含读回约 13 ms vs 直连约 9 ms，**省约 4 ms（约 1.5×）**，
归档 `bench/compute-render-batch-report.json`。

## 上传量优化与测量纪律（生产化性能第 1 步）

每轮 dispatch 原本上传 `data` + `opacity` + `sky` 清零共 768 KiB（单区块），
其中遮光表在同一世界配置下恒定。生产路径改为按**引用相等**跳过 `opacity` 上传
（零比对成本，避开上次「65536 次逐元素快照比对」被回退的问题），
**768 → 512 KiB/轮**，批量同比例省 256 KiB；语义与内核完全不变。

`test:upload:ab` 做同页三路交错对照：`full`（优化前基准）/ `cached`（生产）/
`kernelZero`（曾尝试的「内核逐层写零省 sky 上传」对照档）。三路读回与 CPU 真源
逐字节等价（`0/0/0`）。**测量纪律**：三路轮换起始顺序（ABBA 式），取各自最小值；
容器 SwiftShader 的 `getArrayBufferAsync` 抖动显著，串行测量曾出现「优化后反而更慢」假象。

**判定（不粉饰）**：三轮交错 A/B 的端到端收益在 `-0.6~+0.9 ms` 抖动，
仅 1/3 档达到 ≥0.3 ms 下限 → **计时收益抖动内不认定**，结构性上传量下降仍成立。
`kernelZero` 档因此回退为实验对照，不进入生产路径；真实 GPU 环境需复测。

**口径与边界（不粉饰）**：渲染读回两条路径都有，不冒充「无读回」，也不参与相对判定；
实验面板不接 `ChunkManager` 主渲染链、不承诺逐色阶视觉等价、不宣称帧率收益，
**不替换生成 Worker**。同场 A/B 只回答「直连是否省掉 A 路径的 compute 读回 + 纹理上传」。
生产化差距与 L0~L3 分级见 [生产化分级设计](specs/2027-01-01-webgpu-productionization-design.md)
与 `bench/production-readiness.json`。

## L1 首个视觉等价切片（雪迹贴花节点化）

`test:visual:webgpu` 原先记录 2 条 `NodeMaterial: Material "ShaderMaterial" is not compatible.`
提示（天穹 dome 与雪迹贴花两处裸 `ShaderMaterial`）。本轮把雪迹贴花重写为
`MeshBasicNodeMaterial` + TSL 节点图：自定义 `attribute('aAlpha', 'float')` 绑定同名
geometry attribute，`texture(map, uv())` 采样，`Discard(alpha.lessThan(0.003))` 保持
**严格小于**阈值（节点材质内建 `alphaTestNode` 是 `<=`，边界不等价故不借用），
输出 `vec4(tex.rgb, alpha)`，透明 / 深度 / polygonOffset 配置与 GLSL 版一致。
`test:tsl-materials` 21 项契约自检守住节点图、GLSL 逐式对照、注册装 / 卸闭环与双轨接线。

真机结果：兼容提示 **2 → 1**（只剩天穹 dome），出画面且像素断言达标；
随后天穹 dome 也节点化，兼容提示 **1 → 0**，视觉脚本改为零容忍（见下节）。
默认构建仍走原 GLSL `ShaderMaterial`，逐位不变。

同时 `tslMaterials` 真实现消费 `getSkyColumnComputeFactory()` 并提供 `createComputePanel()`，
compute 注册链第一次拥有**主链消费者**：实验产物 `dist-webgpu/index.html` 内容级扫描
已能检出 `[tsl-compute]` / `skyStorage`，整条内核链不再被 tree-shaking 摇掉
（产物 2555.91 → 2572.56 kB，+16.65 kB）。边界：storage 只读镜像仍只到主场景诊断层，
**尚未挂进 ChunkManager 区块光照材质**，不宣称视觉等价或帧率收益。

## 设备丢失检测与自动恢复（L1 稳定性）

three 0.170 在 `device.lost` 上只调 `renderer.onDeviceLost(info)`（打日志 + 置
`_isDeviceLost`），之后 `render()` 直接 return：画面永久冻结、rAF 空转。
本轮在**不修改 three 内部字段**的前提下覆盖这个公开钩子，保留默认错误日志，
再叠一层回调通知 Engine：

`暂停 → 用原工厂重建渲染器（await init）→ 复原 pixelRatio / size / colorSpace
→ 换 canvas 并 dispose 旧渲染器 → 计数 + 丢弃停顿 dt → 自动继续`。
新设备在 init 之前就重新挂上监视，恢复失败交给既有 `onRendererError`，
`recovering` 标志防重入；WebGL 路径完全不接触这条链。

**真机闭环**（`test:device-lost`，Xvfb + SwiftShader）：显式 WebGPU 出画面后
由实验轨道探针主动 `GPUDevice.destroy()`，观测到
`deviceLostRecoveries 0→1`、`deviceLostLog=true`、截图 `49960B→81487B`、
canvas 数前后一致（旧 canvas 被移除）、无页面脚本错误，归档
`bench/device-lost-report.json`。`check:device-lost` 15 项源码级契约全部通过。

**口径与边界（不粉饰）**：容器 SwiftShader 偶发把 WebGPURenderer 回退到 WebGL
后端（无 GPUDevice），脚本按 SKIP-ENV 重试；重建时适配器也可能拒绝第二次
`requestDevice`，让新渲染器降级到 WebGL（报告里 `after.hasDevice=false`）。
因此「恢复后仍有 GPUDevice」只记录、不作硬断言，恢复闭环由
recoveries / canvas / 非纯色截图 / 零错误共同守住；天穹 dome 的
`NodeMaterial` 兼容提示按每个 renderer 生命周期各 1 条单独计数（本次共 2 条）。

## 天穹 dome 节点化与零兼容提示红线（L1 视觉等价推进）

`src/gfx/sky.ts` 的 dome 是最后一个裸 `ShaderMaterial`。`tslDome.ts` 用 TSL 节点图
逐式复刻 `varying(normalize(position))`、smootherstep 天顶混合、`pow(d,90)` 太阳光晕、
`exp(-abs(dir.y)*7)` 地平线霞光带、月光、雨后彩虹 40.5°~42.5° 弧、水下混色、
`encodeSRGB` 与蓝噪声抖动；`sky.ts` 两条轨道共用**同一份 uniform 对象**，
每帧 `.copy()` / 赋值路径不变，默认轨道仍走原 GLSL。

**颜色空间口径（关键）**：裸 `ShaderMaterial` 不走 `<colorspace_fragment>`，
GLSL 手动 `encodeSRGB(col)` 写入显示域；而 WebGPURenderer 的
`Nodes.getOutputNode` 会在输出 pass 再 `renderOutput(...)` 编码一次。
因此节点材质的 `colorNode` 必须输出**线性值**：先复刻 encodeSRGB + 显示域抖动，
再用 `srgbToLinear` 逆回线性交给输出 pass，屏幕值与 GLSL 同式，避免双重编码。

真机（`test:visual:webgpu` / `:atmos`）：兼容提示 **1 → 0**，出画面且像素断言达标。
`test:webgpu-visual-check.mjs` 删掉「已知边界」计数，任何
`NodeMaterial: Material "ShaderMaterial" is not compatible` 直接计入页面错误判 FAIL；
`test:device-lost` 同样零容忍。`test:tsl-materials` 扩到 **29 项**，
含 uniform 共用、顶点方向同式、关键公式对照与颜色空间口径护栏。

**边界（不粉饰）**：这是公式级等价与颜色空间口径对齐，**不宣称逐像素相同**
（GPU 量化 / 插值 / 抖动锚点存在微差）；区块材质的 6 处 GLSL 注入点仍未节点化，
compute storage 仍只到诊断层，不宣称主场景视觉等价或帧率收益。

## 区块核心光照链节点化与 WebGPU 顶点格式障碍（L1 主渲染链推进）

`chunkManager.injectLight` 的 GLSL `onBeforeCompile` 注入在 WebGPURenderer 下被忽略，
此前实验轨道的区块**只有贴图、没有烘焙光照**。`tslChunkLight.ts` 把主公式逐式重写为
TSL 节点图：`aLight` packed8 解包 → `vLight(sky, block)` → `skyPart / lit / blockLit`
→ `skyTint / blockTint / sunTint` → `diffuse = map.rgb * vShade * (0.07+0.93*lit) * lightTint`。
`daylight` 用 `onFrameUpdate` 每帧回读 `lightUniform.value`（number 是原始值，
不做这一步会和昼夜脱钩），`sunTint` 用 `THREE.Color` 引用。

ChunkManager 四个通道在实验轨道整体切到节点材质，整段 GLSL 注入链由 `if (!nodeTrack)`
包裹；默认轨道注册处为 null，逐位不变。`?gwlight=storage` 可让 compute 的只读
`skyStorage()` 镜像作为**诊断覆盖层**进入材质构造链 —— 这是注册链第一次进
ChunkManager，但列数据与 `aLight` 不是同一份，默认关闭、容器 SwiftShader 下偶发
device lost，**不冒充生产光照真源**。

**踩到并修掉的硬障碍**：`WebGPUAttributeUtils` 的 `itemSize=1` 顶点格式表只认
Int32 / Uint32 / Float32，不认 `packVertexLights()` 的 `Uint8Array`（`aLight`）和
`aAdj` 的 `Uint8Array`，导致 `createRenderPipeline` 直接失败、画面全黑。
节点轨道把这两项提升为 `Float32Array`（数值逐位不变，解包公式仍成立），默认 WebGL
轨道保持紧凑 8 位。

**真机**（`test:visual:webgpu`，refined 档）：色彩数 **6961 → 11552**、亮度
179.79 → 174.92、截图 678873B → 703109B，兼容提示 0。层次提升来自区块烘焙光照
首次在 WebGPU 轨道生效。`check:chunk-light` 25 项契约守住公式同式、uniform 帧同步、
storage 链接性、四通道配置与双轨零影响；归档 `bench/chunk-light-report.json`。

**边界**：节点轨道 `aLight` 解包固定 packed8，运行期 float2 切换只在 GLSL 轨道支持；
群系染色 / 季相 / 雪顶 / 阴影 / 风摆 / 图集 / 浪形 / overlay / 边框仍未节点化；
不宣称主场景逐像素视觉等价或帧率收益。

## 图集平铺节点化（installTiledAtlas 的 TSL 等价切片）

节点材质此前用 `texture(map, uv())` 直接采样，但 Greedy Meshing 合并后的大 quad
UV 写成 0..w，会采到图集相邻 tile —— 贴图其实是错的。GLSL 侧
`installTiledAtlas` 的 `TILED_MAP_FRAGMENT` 用
`vTileOrigin + fract(vMapUv) * uTileSize` 把采样限制在单个 tile 内并横向重复。

`tslChunkLight.ts` 逐式复刻为
`attribute('aTileOrigin', 'vec2').add(fract(uv()).mul(uniform(new Vector2(...))))`：
区块无 uv transform（`vMapUv ≡ uv()`），`uTileSize` 用 `Vector2` uniform 与 GLSL
`shader.uniforms.uTileSize` 同口径；尺寸由 ChunkManager 传 `this.atlas.tileUvSize`，
与 GLSL 安装同源，图集扩容自动跟随。`texture()` 节点自带 `colorSpaceToWorking`，
与 GLSL 的 sRGB 贴图解码口径一致，不需要手工 EOTF。

**真机**（`test:visual:webgpu`，refined 档）：出画面、像素断言达标、兼容提示 0；
色彩数 **11552 → 2496**、亮度 174.92 → 156.18、截图 703109B → 424786B。
统计下降来自**跨 tile 杂色消失**（采样回到正确 tile 内平铺），不是画质倒退，
也不冒充"视觉等价提升"。`check:chunk-light` 扩到 **25 项**（同式 / Vector2 口径 /
同源传参 / sRGB 解码 / 签名常量），归档 `bench/chunk-light-report.json` 的
`visual.tiledAtlasAfter` 与 `tiledAtlas` 字段。

**边界**：仍未节点化的是群系染色 / 季相 / 雪顶 / 光线追踪阴影 / `injectSway` /
`injectWaterWave` / 草侧 overlay / 边框剔除；不宣称主场景逐像素视觉等价或帧率收益。

## 邻接族节点化：边框剔除与草侧 overlay（L1 注入点等价推进）

`aAdj` 是每顶点 1 字节邻接掩码，高 4 位族选择子、低 4 位四边邻接位。
GLSL 侧 `installBorderAdjacency`（透明通道 / 族 0）在 `fract(vMapUv) * 16`
局部坐标把 1px 边框 alpha 清零，消除相连玻璃的分隔线；
`installGrassOverlay`（不透明通道 / 族 1）用 `uGrassOverlayUv` 采样固定
overlay tile，按边缘 2px smoothstep 淡出叠到底面草侧条带上。

`tslChunkLight.ts` 把两者逐式重写为节点图：`aAdj` 只在需要的通道读，
`fam = floor(floor(aAdj+0.5)/16)` 选族；族 0 用四个 bit + 四条边 `step` 算
`hide` 并乘 `(1-hide)` 到 alpha；族 1 用 `uGrassOverlayUv.xy + fract(uv())*zw`
采样、双边 smoothstep 权重混合进 `baseRgb`。**顺序与 GLSL 注入点一致**：
都发生在 `color_fragment` 之后、光照之前，overlay 的灰度像素仍由后续光照统一处理。
ChunkManager 按通道分发 `borderAdjacency` / `grassOverlayUv`，后者与
`atlas.uv(GRASS_OVERLAY_TILE)` 同源，图集换档自动跟随；默认轨道仍走原 GLSL 链。

**真机**（`test:visual:webgpu`，refined 档）：新节点图（`select` / `Vector4`
uniform / `aAdj`）在 WGSL 下编译通过，出画面、像素断言达标、兼容提示 0，
色彩数 3441、亮度 152.47、截图 458596B。统计变化来自邻接族开始生效，
**不宣称逐像素等价或画质提升**（容器 SwiftShader 抖动由重试消化）。
`check:chunk-light` 25 → **32 项**：族解码 / 局部坐标 / 四边位 / overlay UV /
光照前顺序 / 按通道分发 / 签名常量，归档 `bench/chunk-light-report.json`
的 `adjacency` 与 `visual.adjacencyAfter` 字段。

**边界**：仍未节点化的是群系染色 / 季相 / 雪顶 / 光线追踪阴影 /
`injectSway` / `injectWaterWave`；compute storage 仍只是诊断覆盖层。

## 顶点位移节点化：风摆与浪形（L1 注入点等价推进）

`injectSway` / `injectWaterWave` 都在 GLSL 的 `#include <begin_vertex>` 之后改写
`transformed`（局部坐标），世界坐标由 `(modelMatrix * vec4(position,1.0)).xyz` 驱动，
保证相邻区块接缝连续。`tslChunkMotion.ts` 用 `MeshBasicNodeMaterial.positionNode`
写 `positionLocal`，时机与坐标系一致；delta 基于 `positionGeometry` 计算再相加，
避免 `positionLocal` 自引用。

- **风摆**：逐式复刻 `phase = wPos.x*0.63 + wPos.z*0.71`、每株哈希
  `fract(sin(dot(floor(wPos.xz), vec2(127.1,311.7))) * 43758.5453)`、
  阵风包络 / 持续弯曲 / 高频抖动 / 无风呼吸，以及 `aSway > 0` 门控。
- **浪形**：5 频多向浪的 `fi` 只依赖循环常量，因此在**构图期展开**成 5 段常量
  节点，数值与 GLSL 运行期 `for` 逐式一致且省掉 WGSL 循环；叠加潮汐后
  `clamp(h*0.085*amp + uTide*open, -0.12, 0.5)`，只改 y。
- **帧同步**：`waterTime` / `windStrength` / `windGust` / `tide` / `waveAmp` 都是
  `{ value: number }`，TSL uniform 捕获原始值会脱钩，统一用
  `onFrameUpdate(() => ref.value)` 每帧回读主链；`windDir` 是 `Vector2` 引用，
  主链 `.set()` 自然生效。ChunkManager 按通道分发 `motion: 'sway'` ×2 /
  `'wave'` ×1，默认轨道仍走原 GLSL 注入链。

**真机**（`test:visual:webgpu`，refined 档）：`positionNode` 在 WGSL 下编译通过，
出画面、像素断言达标、兼容提示 0，色彩数 3669、亮度 152.50、截图 451344B。
统计变化来自风摆 / 浪形开始生效，**不宣称逐像素等价或画质提升**。
`check:chunk-motion` **18 项**守住坐标系 / 时机 / 两档公式逐式 / 帧同步 /
按通道分发 / 默认轨道零影响，归档 `bench/chunk-light-report.json` 的
`motion` 与 `visual.motionAfter` 字段。

**边界**：仍未节点化的是 `FOLIAGE_GLSL` 群系染色 / 季相 / 雪顶与
`SUN_SHADOW_GLSL` 光线追踪阴影；compute storage 仍只是诊断覆盖层。

## 片元细节全链节点化（L1 最后一组 GLSL 注入）

`injectLight` 里剩下的 `FOLIAGE_GLSL` / `SUN_SHADOW_GLSL` 全部搬到
`tslChunkFoliage.ts`，至此实验轨道的区块材质不再依赖任何 `onBeforeCompile` 注入：

- `foliageHash` / `foliageNoise` / `foliageTint` 逐式重写：3×3 锚点直接来自
  `FOLIAGE_ANCHORS`（与 TS 采样 / `foliageTintGlsl()` 同源），温度 × 湿度双线性。
  标量广播显式写成 `vec3(d)`，避开 WGSL 不允许 `vec3 += f32` 的坑。
- `injectLight` 片元链：花朵逐株色相抖动、`folMask` 饱和度掩膜（必须在光照前取）、
  `unlit` 自发光门控、群系染色、季相（春 / 秋 / 冬 + `seasonBlend`）、冬雪顶
  （`normalize(cross(dFdx(vFolPos), dFdy(vFolPos)))`、朝上露天面、雪噪声）。
  顺序与 GLSL 串联注入的实际顺序一致：**邻接族 → 花抖动 → folMask → 光照 →
  染色 → 雪顶**（后调用的 `replace('#include <color_fragment>')` 排在前面）。
- `SUN_SHADOW_GLSL`：6 步几何步进在**构图期展开**，`if (occ > 0.99) break` 展开
  为全 6 步，但 `occ` 单调 `max`、后续步不改变最终值，数值一致；高度图采样
  `.r * 255`、边界 6% 淡出、只压暗 `skyPart` 并褪去太阳染色（方块光不受影响）。
  `sunShadowAt` 内有 `toVar()`，用 `Fn` 包裹保证构图期栈有效。
- `vFolPos` 用 `modelWorldMatrix.mul(vec4(positionGeometry,1)).xyz`（未位移原始
  坐标），与 GLSL `begin_vertex` 注入一致；阴影 / 季相 uniform 与主链同源，
  number 型仍靠 `onFrameUpdate` 回读。

**真机**（`test:visual:webgpu`，refined 档）：片元细节全链在 WGSL 下编译通过，
出画面、像素断言达标、兼容提示 0，色彩数 3904、亮度 152.48、截图 455604B。
统计变化来自群系染色 / 季相 / 阴影开始生效，**不宣称两后端逐像素视觉等价**
（容器 SwiftShader 下无法做该对照）。`check:chunk-foliage` **20 项**守住
GLSL 逐式常量、注入顺序、6 步展开等价性、uniform 同源与默认轨道零影响，
归档 `bench/chunk-light-report.json` 的 `foliage` 与 `visual.foliageAfter`。

**边界**：L1 只剩「compute 结果升格为生产光照真源」一项；storage 仍是
`?gwlight=storage` 诊断覆盖层，不冒充 `aLight` 真源。

## compute 天空光列接入主渲染链（L1 收官 · 13/13）

此前 `?gwlight=storage` 只是诊断覆盖层：用屏幕 UV 近似列 / 层索引、不派发本帧
真实数据、也不与 CPU 真源对齐。本轮换成生产级接线：

- **坐标**：storage 平铺 `[layer][col]`，`idx = y*SKY_COLUMN_COUNT + lz*16 + lx`，
  与 `cpuSkyColumns` / `initColumnLight` 第 1 步的 `i = (y*CS + lz)*CS + lx`
  逐点一致。节点材质用几何局部坐标 `positionGeometry` 反推同一索引（三轴
  clamp 到合法体素范围），不再用屏幕 UV。
- **输入**：`chunk.blockColumn()` + `buildLightTables(world.registry.all()).opacity`
  ——与 `initColumnLight` 同一份数据、同一个建表函数，不复制公式；输入缓冲复用，
  遮光表按 registry 规模缓存。
- **时机**：`ChunkManager.update()` 每 0.5s 节流派发玩家中心区块，只 `dispatch`
  不读回；GPU 写出的 storage 由节点材质在片元阶段以 `mix(vLight.x, gpuSky, gate)`
  采样。活跃 compute 实例由 WebGPU 后端创建时用工厂实例化并登记，设备丢失后
  Engine 重建后端会重新登记，桥每次同步重读注册处，不持有过期 renderer。
- **默认开启 + 能力回退**：实验轨道默认启用，`?gwlight=cpu` 走全 CPU 对照；
  门控 uniform 每帧回读状态，dispatch 成功置 1、失败置 0 时自动退回 CPU
  `aLight` 的天空光分量，画面不崩。`dispose()` 关闭桥，不留后台派发。
  诊断探针 `__mcSkyBridge` 暴露派发 / 失败 / 回退次数。

**真机**（`test:visual:webgpu`，refined 档）：`backend=webgpu`、出画面、像素断言
达标、兼容提示 0，`sky=dispatch=4 fallback=false`；`bench/sky-bridge-report.json`
记 `ok=true`。亮度 152→108 是单区块 storage 镜像覆盖所有区块天空光分量的
**预期副作用**，不是画质倒退也不冒充视觉等价。`check:sky-bridge` **19 项**里有
256×层数索引的**逐点数值对照**（不是字符串命中），另守住输入同源、活跃实例
登记 / 设备丢失更新、派发时机、免读回、门控回退、默认轨道零影响与诚实边界。

**边界**：compute 只产出 `initColumnLight` 第 1 步天空光列；BFS 扩散 / 方块光 /
`aLight` 打包仍 CPU，storage 只覆盖 `vLight.x`，不替换 `aLight` 真源。活跃实例是
单区块档；多区块每块独立 storage 与替换生成 Worker 属 L3。不宣称帧率收益。

## 主场景帧预算与稳态多轮基准（L2 首个达成项）

`test:frame-budget` 量的是**接了天空光列同步桥之后的主场景本身**：同一个
`dist-webgpu` 产物、固定 seed 直达 playing、网格收敛后预热 2s，再用页面内 rAF
采样器连续采 3 轮 × 90 帧的帧间隔（min / p50 / p95 / max / mean），并归档引擎
fps、draw call、三角面、驻留网格数、GPU 桥派发状态与 storage 显存口径。

**真机**（容器 SwiftShader，refined 档，`bench/frame-budget-report.json`）：
3×90 帧 p50=358.3ms、p95=540.5ms、fps≈2.8、轮间漂移 37.59ms；
`drawCalls=566`、`triangles=374180`、`meshCount=89`、`engineFps=3`，
`bridge.dispatch=25 / failures=0 / fallback=false`。预算口径写进报告：
16.67ms（60fps）、0.5s 派发间隔、storage 786432B（三张 u32 buffer）、
compute 已逐字节验证的批量上限 8 档。

**口径与边界**：rAF 间隔是主循环可见的帧节奏，**不是 GPU 耗时分解**；软件适配器
下 p50 约 358ms 远未达 16.67ms 预算，因此报告显式写 `claimsFpsGain=false` /
`claimsBudgetMet=false`，只建立可复现基准，不宣称帧率达标或相对原版更快。
设备丢失 / 适配器不可用按 SKIP-ENV 处理，不写 `ok=true` 报告。门禁同时检查
脚本、清单登记、报告 3 轮 / 聚合字段与两个诚实字段，L2 由 0/3 → **1/3**，
当前级别仍 L1（最高连续达成级）。

## 派发去重与上传收益跨轮次稳定性框架（L2 基础设施）

**派发去重（结构性上传量优化）**：天空光列同步桥原先每 0.5s 无条件派发，
即使中心区块列数据一格没变也要重传 512KiB 并跑一次 compute。现在 0.5s 只是
上限而非义务：用 FNV-1a 指纹扫整列 65536 个 uint16（约 0.1ms），混合中心
区块坐标与遮光表版本；只有当**指纹相同 + 同一活跃 compute 实例 + 门控为 1 +
非回退态**四个条件同时成立时才跳过。任一变化（改一格方块、玩家跨区块、
注册表规模变化、设备丢失重建后端换了 storage buffer）立即重派；派发失败或
`disable()` 会清指纹强制下一轮重传。诊断与 `__mcSkyBridge` 探针新增
`skipped` 计数，`check:sky-bridge` 扩到 **23 项**，其中有指纹的**数值化对照**
（同列同参稳定，单格 / 坐标 / 表版本变化必然改指纹），不是字符串命中。

这里只认**结构性收益**：少传的字节、少派的 dispatch 是确定的，不依赖计时
环境；不宣称省了多少 ms（容器 SwiftShader 抖动会淹没 0.1ms 级差值）。

**真机实证**（新产物 refined 档，`bench/sky-bridge-report.json`）：
`dispatches=2 / skipped=3 / failures=0 / fallback=false`，对比去重前同场景
`dispatches=4`——5 次同步机会跳过 3 次、少传约 1.5MiB，画面正常、兼容提示 0。

**跨轮次稳定性框架**：`test:upload:stability` 让 `test:upload:ab` 在同一页面、
同一 renderer 连续跑 3 轮同场 A/B（每轮独立重建管线、预热、交错配对计时），
归档每轮等价性、达标档数、三档 `savedMin`，以及 `perScale` 跨轮达标次数，
输出 `bench/upload-stability-report.json`。默认 1 轮时报告形状与旧版完全一致。

**真机**（容器 SwiftShader，3 轮）：每轮三档**逐字节等价**（`mismatches=0`），
但 `savedMin` 在 -0.1~0.7ms 间漂移，**0/3 档跨轮稳定达标**，报告诚实写
`ok=false` 与「需真实 GPU 环境复测」。L2「上传量优化计时收益跨轮次稳定」门禁
因此从「缺测量框架」变成「框架与证据齐备、容器下不成立」，仍保持 PEND，
不包装成通过。三个真机脚本统一用与静态检查一致的 JSON 输出口径，避免报告
重生成后短数组格式把门禁变红。

## 生产路径形状的同场端到端对照（L2 口径对齐 + 跨轮判定）

此前 L2「相对改造前原版 CPU：多数档端到端更快」一直用 `test:compute:ab` 的
`currentMs` 判定，那是**含读回**形状；L1 收官后 ChunkManager 已改走免读回直连，
口径与真实生产路径脱节。新增 `test:path-ab` 让两条路径都走到「结果能用于画面」
再停表，公平交错配对 6 轮取各自最小值：

- **A 原版 CPU**：`cpuSkyColumns` 扫描 → 填 RGBA → `DataTexture` 上传 →
  `renderAsync` → 读 RT 像素。
- **B 生产 GPU**：`compute.dispatch` → 节点材质只读 storage → `renderAsync` →
  读 RT 像素。全程没有 `getArrayBufferAsync`。

两路**共用同一个 RT / readPixels / renderAsync**，渲染读回不参与相对判定也不冒充
「无读回」；差异正是「CPU 扫描 + 纹理上传」vs「compute 派发 + storage 直连」。
正确性由两路像素逐字节一致 + B 的非零点分布与 `cpuSkyColumns` 真源逐一对应保证。

**口径纠偏过程（诚实记录）**：最初三次独立运行得到 3/3 档更快（8 档省
2.1~3.8ms），一度据此判定该项达成；但后续真机全组复测出现 **1/3 档更快**
（4 档 7.0→9.0ms、8 档 10.6→11.0ms，CPU 与 GPU 同向抖动），说明**单轮数字
不可靠**。于是给脚本加 `MC_PATH_REPEATS=3` 同页连续 3 轮（`test:path-ab:stability`），
产出 `bench/path-ab-stability-report.json` 记录每档每轮是否更快、每轮等价性与
更快档数。容器结果 `ok=false`：3 轮里仅 **1/3 档全轮更快**，判定「不成立，
容器渲染读回 / 宿主抖动主导，需真实 GPU 环境复测」。就绪度门禁因此从「单轮
`fasterCount>=2`」收紧到「单轮结构完整且等价 + 跨轮报告所有档全轮更快 +
每轮多数档更快」，该项回到 PEND（L2 仍 1/3），**没有把单轮达成包装成通过**。

`check:path-ab` 12 项口径契约守住公平性（两路共用渲染读回）、交错配对、
等价性、跨轮框架与诚实字段，防止日后把口径换回含读回旧形状、用提交耗时
冒充端到端，或再拿单轮数字当达成。旧 `bench/compute-ab-report.json` 仍保留为
「含读回形状不划算 / 遮光表跳过上传已淘汰」的历史证据，不作生产路径判定依据。

**边界**：容器 SwiftShader 下渲染读回主导耗时，这是端到端形状对照而非主场景
帧率测量；不宣称帧率收益，也不宣称主场景逐像素视觉等价。

## 灰度 / 一键回滚（非计时证据）

本节不是性能基准，记录 L3 结构准备的可验证结论：`test:rollback` 真机在同一实验
产物上确认「回滚标记激活 → 显式 `?renderer=webgpu` 仍强制 WebGL、不装 TSL 注册处、
画面正常出来」（画面非纯色）；「`?resetRollback=1` 清除 → 决策回到 WebGPU」
在容器 SwiftShader 下 device lost，按 SKIP-ENV 归档为 `partial` / `ok=false`，
不冒充通过。报告见 `bench/rollback-report.json`。数值化真值表在
`test/renderer-factory.test.ts`，接线与红线由 `check:rollout` 13 项契约守。

与计时项无关：不宣称帧率收益、不宣称 auto 升格（L3 第 1 项仍 PEND）；容器
SwiftShader 的 device lost 按 SKIP-ENV 处理，不写 `ok=true` 报告。
