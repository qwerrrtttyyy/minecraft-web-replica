# WebGPU 轨道生产化分级设计

> 状态：现行规格（2027-01-01）。定义「从实验轨道到默认后端」的四级门槛与验收纪律；
> 自动检查见 `test:production-readiness`，结果归档 `bench/production-readiness.json`。
> 配套 [BENCHMARKS.md](../BENCHMARKS.md) 与 [重做执行计划](../plans/2027-01-01-webgpu-experimental-rework.md)。

## 为什么需要分级

实验轨道已经跑通 compute 等价性与免读回直连渲染，但「能跑」与「能上生产」之间还隔着
视觉等价、主渲染链接入、设备稳定性、性能达标与灰度回滚。把目标拆成可自动检查的分级，
每一级只做确定的一步，避免用「大概是优化」的直觉推进架构决策。

## 四级门槛

| 级别 | 定位     | 关键门槛                                                                                                                         | 当前  |
| ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------- | ----- |
| L0   | 实验轨道 | 默认构建零 WebGPU 代码、auto 恒 WebGL、显式启用 / 总闸回退、compute 三档逐字节等价、免读回直连与批量闭环、契约 / 文档 / 清单登记 | 9/9   |
| L1   | 稳定可选 | GLSL 注入点 TSL 节点化（视觉等价）、compute 结果接入 ChunkManager 主渲染链、device lost 运行期恢复、产物内容级扫描、零兼容提示   | 13/13 |
| L2   | 性能达标 | 相对原版 CPU 多数档端到端更快、上传优化计时收益跨轮次稳定、主场景帧预算 / 显存 / 批量上限基准                                    | 1/3   |
| L3   | 默认后端 | auto 升格 WebGPU（带能力回退）、生成 Worker 与 GPU compute 协同、跨浏览器 / 平台矩阵、设置项灰度与一键回滚                       | 1/4   |

`L0` 是**红线级**：任何一项退化，`test:production-readiness` 直接 FAIL；`L1~L3` 的
pending 不阻塞，因为目标本就是逐级推进。当前级别 **L1**（L0 与 L1 全达成，13/13），
下一步最高价值项为「相对改造前原版 CPU：多数档端到端更快」（L2）。

**L1 已落地的十三步**：

1. 首个 TSL 节点材质等价切片：雪迹贴花裸 `ShaderMaterial` → `MeshBasicNodeMaterial`，
   自定义 `aAlpha` attribute、`tex.a * aAlpha`、严格 `< 0.003` discard 与 GLSL 逐式对照；
   经 `materialBackend` 注册处由 `snowTracks` 主链消费，默认轨道仍走原 GLSL。
2. compute 注册链有了真实消费者：`tslMaterials` 真实现调用 `getSkyColumnComputeFactory()`，
   提供 `createComputePanel()` 实例化内核并接出只读 storage 节点材质，
   实验产物不再把整条内核链 tree-shaking 摇掉（产物内容级扫描可证）。
3. 视觉回归把兼容提示从 2 条收紧到**恰好 1 条**（仅剩天穹 dome）；
   默认产物内容级扫描确认 `WebGPURenderer` 缺席。
4. 设备丢失检测与自动恢复：覆盖 three 的公开 `onDeviceLost` 钩子并保留默认日志，
   Engine 收到丢失后复用 `contextLost` 暂停渲染，用原工厂重建后端、复原像素比 /
   尺寸 / 颜色空间、替换 canvas 并释放旧渲染器，恢复后自动继续；新设备继续被监视。
   `test:device-lost` 主动 `destroy()` 真机验证，`check:device-lost` 15 项契约
   守住「不改 three 内部字段 / WebGL 路径逐位不变」。
5. 天穹 dome 的裸 `ShaderMaterial` → TSL 节点材质（`tslDome.ts`），逐式复刻
   smootherstep 天顶混合 / 太阳光晕 / 霞光带 / 月光 / 雨后彩虹 / 水下混色 /
   encodeSRGB / 蓝噪声抖动；兼容提示 **1 → 0**，视觉脚本红线从「恰好 1 条」收紧为
   **零容忍**，`test:tsl-materials` 扩到 29 项。
6. 图集平铺 `installTiledAtlas` 的 TSL 等价：此前 `texture(map, uv())` 会让
   Greedy Meshing 的合并大 quad 采样到相邻 tile（贴图错乱）；改为
   `aTileOrigin + fract(uv()) * uniform(Vector2)`，尺寸由 ChunkManager 从
   `atlas.tileUvSize` 传入、与 GLSL 安装同源，`check:chunk-light` 扩到 25 项。

7. 区块核心光照链 TSL 节点化（`tslChunkLight.ts`）：`injectLight` 主公式逐式重写，
   ChunkManager 四个通道在实验轨道整体切到节点材质，GLSL 注入链由 `!nodeTrack`
   包裹保证默认轨道逐位不变；顺带解决 WebGPU 不支持 `Uint8Array` 顶点格式的硬障碍。
   compute 的 `skyStorage()` 只读镜像首次通过 `?gwlight=storage` 诊断覆盖层进入
   ChunkManager 材质构造链（默认关闭，容器下不稳定，不冒充光照真源）。
8. 邻接边框剔除（`installBorderAdjacency` / 族 0）的 TSL 等价：`aAdj` 解码后，
   在 16×16 tile 局部坐标按四边邻接位把 1px 边框 alpha 清零，消除相连玻璃分隔线；
   由 ChunkManager 只分发给透明通道。
9. 草侧 overlay（`installGrassOverlay` / 族 1）的 TSL 等价：`Vector4` uniform 采样
   固定 overlay tile，按边缘 2px smoothstep 淡出叠到底面，且严格在光照之前消费
   diffuseColor；UV 由 `atlas.uv(GRASS_OVERLAY_TILE)` 同源计算。
   两项合起来把 `check:chunk-light` 25 → **32 项**，真机出画面且兼容提示 0。
10. 植物风摆（`injectSway`）的 TSL 顶点位移：`tslChunkMotion.ts` 用 `positionNode`
    逐式复刻世界坐标相位、每株哈希、阵风包络、持续弯曲、高频抖动与无风呼吸，
    `aSway > 0` 门控；不透明 / 半透明两通道分发。
11. 水面浪形（`injectWaterWave`）的 TSL 顶点位移：5 频多向浪在**构图期展开**
    （`fi` 只依赖循环常量，数值与 GLSL 运行期循环逐式一致），加潮汐后
    `clamp(-0.12, 0.5)`，只改 y；水面通道分发。
    两者共用同一份每帧 uniform 集合（number 型靠 `onFrameUpdate` 回读主链，
    `Vector2` 用引用），新增 `check:chunk-motion` **18 项**契约，真机
    `positionNode` 在 WGSL 下编译通过并出画面、兼容提示 0。
12. 片元细节全链（`tslChunkFoliage.ts`）：`FOLIAGE_GLSL` 的 foliageHash /
    Noise / Tint（锚点与 `FOLIAGE_ANCHORS` 同源）、花抖动、`folMask`
    饱和度掩膜、群系染色 / 季相 / 冬雪顶（`dFdx`/`dFdy` 面法线），以及
    `SUN_SHADOW_GLSL` 的 6 步几何步进（构图期展开，`occ` 单调 max 故可省
    break，只压暗 `skyPart` 并褪去太阳染色）。至此 `injectLight` 所有 GLSL
    注入在实验轨道都有 TSL 等价；`check:chunk-foliage` **20 项**守住逐式
    对照、注入顺序、uniform 同源与双轨零影响。
13. compute 天空光列同步桥（`tslSkyBridge.ts`）：把 `?gwlight=storage` 的屏幕 UV
    近似诊断层换成**与 CPU 真源对齐**的生产级接线——storage 索引
    `idx = y*256 + lz*16 + lx` 与 `cpuSkyColumns` / `initColumnLight` 第 1 步逐点
    一致；输入取 `chunk.blockColumn()` 与 `buildLightTables()`；由 ChunkManager
    `update()` 每 0.5s 节流只派发不读回；实验轨道默认开启，`?gwlight=cpu` 全 CPU
    对照，dispatch 失败时门控 uniform 置 0 回退 CPU `aLight`。活跃 compute 实例由
    WebGPU 后端创建时登记，设备丢失重建自动跟随。`check:sky-bridge` **19 项**
    （含 256×层数索引逐点数值对照），真机 `dispatch=4 / fallback=false`。

## 验收纪律

1. **等价先于性能**：任何优化先与 `cpuSkyColumns` / `initColumnLight` 第 1 步逐字节对照，
   再谈耗时；语义漂移直接回退。
2. **同场交错 A/B**：跨轮次归档数字受宿主负载影响，不作优化价值证据；同页同 renderer
   三路轮换顺序（ABBA 式）配对计时，取各自最小值（抖动只会把耗时变大）。
3. **收益可感知下限**：计时收益 ≥0.3ms 且三档规模全部成立才认定；否则只承认结构性
   收益（如上传字节数下降），不宣称计时胜利，并显式记录「抖动内不认定收益」。
4. **已淘汰项留证据**：快照比对（65536 次逐元素比对）、内核逐层写零省 sky 上传，
   都因收益不稳定被回退；后者保留 `uploadMode: 'kernelZero'` 对照档，供真实 GPU 环境再评估。
5. **环境抖动不等于通过**：device lost / 适配器不可用按 SKIP-ENV 处理，不包装成 PASS；
   真机报告每轮重生成，文档只写约数与口径，不写死单次数字。
6. **基准建立 ≠ 性能达标**：`test:frame-budget` 只建立可复现的多轮基准，
   报告显式写 `claimsFpsGain=false` / `claimsBudgetMet=false`；门禁同时检查这两个
   诚实字段，防止日后用假数据冒充达标。
7. **结构性收益与计时收益分开认**：同步桥派发去重省下的上传字节 / dispatch 次数
   是确定性收益，用指纹契约守；`test:upload:stability` 的 3 轮计时收益在容器下
   不成立就写 `ok=false`，两项都不因「框架到位」而冒充 L2 达标。
8. **口径必须对齐生产路径**：判定「更快」只能用 `test:path-ab` 的免读回直连形状，
   并让两路共用同一个渲染读回、交错配对取 min；含读回的旧 A/B 只留作历史证据。
9. **单轮数字不算达成**：曾据三次独立运行的 3/3 档更快判该项达成，后续复测出现
   1/3 档更快即推翻；判定一律基于同页多轮报告（每档每轮都更快 + 每轮等价）。
10. **能力准备 ≠ 升格放行**：灰度档位 / 能力探测 / 一键回滚做完只让 L3 第 4 项达成；
    auto 升格仍由 `WEBGPU_L2_COMPLETE` 闸门与分级门禁双重挡住，禁止单点改常量放行。

## 生产化路线

- **L0→L1（已完成 · 13/13）**：两处节点化切片、设备丢失恢复、区块核心光照链、
  图集平铺、邻接族、顶点位移、片元细节全链与天空光列同步桥全部落地，
  兼容提示清零；compute 结果与 CPU `initColumnLight` 的坐标 / 派发时机对齐，
  默认开启且带能力回退。零兼容提示红线只能收紧，当前级别 L1。
- **诚实边界**：compute 只产出 `initColumnLight` 第 1 步的天空光列，BFS 扩散 /
  方块光 / `aLight` 打包仍由 CPU 负责，storage 只覆盖 `vLight.x`；活跃实例是
  单区块档，同步玩家中心区块的列，所有区块共用该列（真机 refined 档亮度
  152→108 即该覆盖生效的副作用），不宣称主场景视觉等价。多区块每块独立
  storage 与替换生成 Worker 属 L3。
- **L1→L2（进行中 · 1/3）**：稳态多轮帧预算基准已建立（3×90 帧），但容器
  SwiftShader 下 p50≈358ms 远未达预算。生产路径形状同场对照（`test:path-ab`）
  已对齐真实主链，但单轮数字被多轮复测推翻，跨轮报告 `ok=false`，
  「多数档更快」保持 PEND。派发去重（指纹契约 23 项）与两个跨轮次框架
  （`test:upload:stability` / `test:path-ab:stability` 同页 3 轮）均已就位，
  证据诚实写 `ok=false`；需真实 GPU 环境复测才能认定计时收益。
  接入主链后按批量规模上限定显存预算；在真实 GPU
  （非 SwiftShader）上复测上传优化与免读回收益，确认相对原版 CPU 端到端更快。
- **L2→L3**：解决架构冲突——`initColumnLight` 仍在生成 Worker 内跑 CPU 全流程，
  而 WebGPU 只在主线程渲染器可用；需设计跨线程结果回传或 Worker 内 OffscreenCanvas 方案，
  再谈 auto 升格与灰度回滚。

## 边界

本规格不承诺帧率收益、不承诺主场景视觉等价、不替换生成 Worker、不改联机协议与
方块 / 物品 id 契约；默认后端在 L3 达成前恒为 WebGL。

## L3 结构准备：灰度开关、能力探测与一键回滚

L2 两项计时收益在容器 SwiftShader 下无法认定，本轮不硬凑达成，而是把 L3 中
**不依赖真实 GPU 计时、可用逻辑与真机决策验证**的能力先做完，留给真实 GPU
环境复测后直接衔接。

- **灰度档位**：`webgpuRollout: off | canary | full`，`options.ts` 默认 `off`，
  `loadOptions` 与合并路径都用 `pick` 校验；`boot → buildBase → selectRenderer`
  逐级透传。档位只在启动期读取，运行期不切换，避免半途换后端。
- **升格闸门**：`WEBGPU_L2_COMPLETE` 恒 `false`，由分级门禁把守（当前 L2 1/3）。
  `canAutoPromote(stage, capability, l2Complete)` 要求「L2 全达成 + 非 off 档 +
  安全上下文 + 适配器可用」，`resolveWithRollout` 再叠加实验总闸与 auto 档条件。
  **auto 恒 WebGL 红线不动**：升格是独立函数，`resolveRenderer` 原语义逐位不变，
  L3 第 1 项仍 PEND，不允许单点放行。
- **异步能力探测**：`probeWebGPUCapability` 调 `navigator.gpu.requestAdapter()`，
  返回 null / 抛异常 / 非安全上下文一律收敛到 `webgpu:false`，与「任何不确定都
  倒向 WebGL」同纪律。注入 env 便于 Node / Vitest 数值化测试。
- **一键回滚（持久化，不做假恢复）**：`WEBGPU_ROLLBACK_KEY` + `set/isActive/clear`
  三件套；`selectRenderer` 见标记即强制 `forced-webgl` 且**不安装 TSL 材质 / compute
  注册处**，下一次加载走完整默认 GLSL 主链。Engine 的 `rollbackRenderer()` 在设备
  丢失重建失败时自动触发，也可运行期显式调用；`deviceLostRollbacks` 计数可诊断。
  之所以不「同场景换 WebGL 后端」：TSL 节点材质只在 WebGPU 轨道注册，直接换后端
  画面反而会崩——持久化标记 + 刷新才是真回滚。运维用 `?resetRollback=1` 清除。

**证据**：`test/renderer-factory.test.ts` 新增 6 组数值化用例（升格真值表、适配器
探测四种分支、存储闭环与异常、回滚标记优先于显式请求/灰度档位），
`check:rollout` 14 项契约守接线与红线；`test:rollback` 真机确认回滚态强制 WebGL
出画面（画面非纯色），清除标记后的 WebGPU 路径在容器 SwiftShader 下 device
lost，按 SKIP-ENV 归档为 `partial` / `ok=false` 报告（`bench/rollback-report.json`），
不冒充整条链路通过。

**边界**：L3 由 0/4 → **1/4**（仅第 4 项），当前级别仍 **L1**（最高连续达成级）。
默认产物因此增约 1.2 kB 纯决策逻辑（灰度档位 / 回滚标记），不含任何
`WebGPURenderer` / TSL 节点材质代码；auto 仍恒 WebGL，行为逐位不变。

auto 升格、生成 Worker 协同、跨浏览器矩阵仍需 L2 全达成与真实 GPU 环境；
不宣称帧率收益。
