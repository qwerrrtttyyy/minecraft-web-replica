# 「深岩之脉」设计契约（2026-12-27）

> 现行设计规格：记录**内容契约与不变量**（什么必须成立），不记录版本沿革。
> 执行计划见 [../plans/2026-12-27-deepstone.md](../plans/2026-12-27-deepstone.md)。

## 1. 为什么是 Y 轴

39 个群系由「温度 × 湿度」在**水平方向**划分；地下只有洞穴噪声与分层矿脉。
Y 轴是唯一未被内容化的维度。本规格定义三条地下带（自上而下）：

| 带 | id | 名义范围 | 湿度适配 | 方块光基准 | 基调 |
| --- | --- | --- | --- | --- | --- |
| 滴水带 | `dripstone` | 24~52 | 0.45~1 | 3 | 湿冷、滴水石 |
| 菌光带 | `fungal` | 8~24 | 0.3~0.85 | 9 | 彩色弱光 |
| 熔核带 | `core` | 1~8 | 0~0.45 | 14 | 暖橙、高硬度 |

带的 `light` 与 `tint` 是**数据契约**：P0 只登记数值，P2 才接光源色表与 shader。
`y >= 52` 为 `surface`，`y < 1` 为 `bedrock`，地下不存在无带空洞。

## 2. 不变量（机器可校验）

1. `CAVE_LAYERS` 自上而下排列，`上一带.minY === 下一带.maxY`（边界连续），`minY` 严格递减。
2. 相邻 `minY` 间距 > `2 × CAVE_BOUNDARY_WOBBLE`，保证扰动后边界永不交叉。
3. `humidity` 是合法 `[0,1]` 区间；`light` ∈ [0,15]；`tint` 三分量 ∈ [0,1]。
4. `caveBoundaryOffset` 返回整数，绝对值 ≤ `CAVE_BOUNDARY_WOBBLE`（默认 2）；
   `caveBandEdges` 严格递减且钳在 `[1, WORLD_HEIGHT-1]`。
5. `caveValueNoise2` ∈ [-1,1]，低频（波长 `CAVE_WAVELENGTH = 12`，格点哈希 + smoothstep 双线性插值）。
6. `bandIntensity` ∈ [0,1]，带内湿度为 1，偏离适配区间按 smoothstep 衰减（宽度 0.35）。
7. `depthBand` 沿 y 自上而下，带序号单调不减（`surface → dripstone → fungal → core → bedrock`）。
8. `caveColumnAt` / `caveColumnAtInto` 产出的三条边界与 `caveBandEdges` 逐位一致；
   `CaveColumn` / `CaveColumnBuffer` 均为可 JSON 往返的纯数据。
9. `depthBandInColumnInto(y, col, hum, out)` 与 `depthBand(y, x, z, seed, hum)` 在
   `col = caveColumnAt(x, z, seed)` 时逐位等价，且返回 `out` 本身（零分配）。
10. `nominalLayerAtY` 只按名义范围查带，零噪声；`caveLightPalette()` 返回 `light` / `tint` 的纯数据表。

## 3. 确定性契约

- 全部由「世界坐标 + seed」决定，**区块生成顺序不影响结果**，Worker 逐位一致。
- 整数哈希与 `generator.hash2i` 同族（**不是** `noiseMath` 的 perm 查表）；
  fade 与 `noiseMath` 的 `t²(3-2t)` 同形，因此插值语义一致但数值不同。
  不引入 `Math.random`、不新增噪声后端、不新增依赖。
- 纯数据可进快照：`CAVE_LAYERS` 与 `CaveBandResult` 均可 `JSON` 往返，无函数、无 DOM、无 three。
- 跨区块接缝：噪声低频使 x/z=15→16 的边界偏移差 ≤ 1 格。

## 4. 架构边界

- **不改** `BiomeId` 联合类型、`BIOME_PROFILES`、`TERRAIN_STAGES`；
  `CAVE_LAYERS` 独立成表，后续阶段以配置表而非谓词级联的方式扩展（对应 MOD-SYSTEM §6 的已知约束）。
- P0 只交付 `src/world/caveLayers.ts` 纯逻辑，当时未接进 `generator.ts` 五阶段管线；
  P1 已在 `stageDecorate` 附属挂接默认关闭的 `?deepstone=1` 装饰（不新增阶段、不改 `TERRAIN_STAGES`），
  并补了 Worker 逐位复刻与「开关关闭时逐位不变」断言。P3 接线时须再补 `gen-hash` /
  视觉回归 / 存档兼容三例；真机性能口径见 [迁移说明](2026-12-27-deepstone-migration.md) 与
  [EXPERIMENTS §19](../EXPERIMENTS.md)。
- 彩色光源走「光源色表 × block 光分量」，不改 `aLight` 顶点布局、不增 draw call；
  若要改顶点布局，必须另开一轮受控实验（EXP-001 等），不得夹带进内容批次。
- P5 已落地（感知层）：`deepstoneSense.ts` 的带判定必须与 `decorateDeepstone` 同源
  （同一 `caveColumnAtInto` + `depthBandInColumnInto`，中性 humidity 只影响 intensity）。
  暗适应是**无状态**的一阶趋近，进度由调用方持有；Into 缓冲逐帧零分配。
  HUD 只在量化 veil 或横幅文案变化时写 DOM；开关关闭时 CSS 初始不可见且 frame 不调用。
- P3 补完（洞穴壁）：`DEEPSTONE_DECORATIONS` 为纯数据候选表；十字面只在原洞穴空气格
  由第二遍扫描放置，上下支撑只读 `y±1` 邻居、且十字面 id 不算支撑。不读水平邻居，
  因此跨区块接缝与生成顺序无关；第二遍复用列缓冲，零噪声、零分配。
  熔核带候选表留空是刻意的（硬岩与自发光，不生成需要支撑的十字面）。
- P3 已落地（遗物子集）：三带战利品池与 `relicColumnAt` / `rollRelicLoot` /
  `seedRelicChest` 全走 `villageHash`；遗物箱复用 `chest`，首次开箱惰性填充，
  **不新增存档字段**。生成期与运行期对同一 `(seed, 规范坐标)` 必须同判定；
  `planet.wrapBlock` 由调用方负责，纯函数只吃规范坐标。
- P2 已落地：色表由 `CAVE_LAYERS[].tint` 生成 GLSL 常量，CPU 侧 `caveBlockTint` 与 shader
  混合块同源；复用 `vFolPos.y` 查带，零新增 attribute / varying。开关关闭时注入空串，
  shader 逐字符不变；白天严格回中性。按 y 而非光源 id 染色是已知简化（`vLight.y` 为标量）。

## 4.1 性能契约（列预计算）

- 边界偏移只依赖 `(x, z, seed)`，与 `y` 无关：列外层一次算三条边界，列内 y 循环零噪声、零分配。
- 热路径推荐组合：一个复用的 `CaveColumnBuffer` + 一个复用的 `CaveBandResult`；
  `caveColumnAtInto` / `depthBandInColumnInto` 返回传入对象本身，调用方持有缓冲，模块不缓存状态。
- 逐格便捷入口 `depthBand` 保留兼容，内部短路到「只算命中带之前的边界」；
  `layerById` 直查、`bandIntensity` 查表，不 `find`。
- 修复（访客侧）：感知 / HUD / 声景更新的调度点必须**独立于**
  `simulateWorldSystems`，只读特性使其对宿主与访客一致；注册必须**晚于**
  `gameplay`（读本帧 `player.update` 后的位置，避免 1 帧延迟）、**早于**
  `atmosphere`（声景读到本帧结果）。接线与顺序由 `test:deepstone-motes` 静态断言守护。
- P10 已落地（F3 可观测）：`deepstoneDebugInto` 复用 `caveBlendInto` 与
  `deepstoneMobAtInto` 生成只读快照，诊断行量化到两位小数、只在 5Hz 节流时分配字符串。
  HUD 的 `debugBase` 与附加行分离，关闭态 `setDebug` 输出逐字符不变，不新增 DOM 元素。
  兑现 `DeepstoneSense.edge` 的「供 F3 / 调试」预留。
- 审查去重后的共享契约：`deepstoneBlend.ts` 是**唯一**的入口淡入 / 跨带过渡实现
  （`caveBlendInto` 输出 `(w, t, idx)`）；声景与音乐都必须调用它，不得各写一份公式，
  否则同一深度的听觉层会漂移。由 `test:deepstone-music` 静态断言守护。
- P9 已落地（音乐层）：`deepstoneMusicInto` 只调制 `MusicMood`，`name` / `scale`
  原样保留、`root`/`low`/`high` 取整、`tempo` 保持在既有 [50,70]；
  复用 `musicBuf` 逐帧零分配，条件与声景完全一致。
- P8 已落地（氛围粒子）：纯逻辑 `deepstoneMotes.ts` 只决定发射节奏与参数，
  颜色取 `DeepstoneSense.tint`（同源），位置抖动走 `villageHash`；
  表现层复用既有 `Particles.ambientMotes`（单 draw call），不新增材质 / 系统。
  累加器状态与颜色元组都在调用方缓冲里，逐帧零分配。
- P7 已落地（声景）：`deepstoneSoundscape.ts` 只调制 `soundscapeAt` 的输出，
  输入为 P5 `DeepstoneSense`，不重算带判定、不碰 WebAudio 节点；`muffled` 用 `max`
  叠加以保水下 / 室内语义。跨带必须走 `s.edge` 的 4 格线性过渡，入口 8 格淡入，
  由 `test:deepstone-soundscape` 的「跨带平滑」阈值守参数悬崖。
- P6 已落地（实体接线）：`deepstoneSpawns.ts` 的带判定与前几批同源，类型只允许取自
  `HOSTILE_SPAWN.pool`，由 `deepstoneSpawnContractOk()` 守契约（新增带时必须同步补表）。
  实体层只吃可选 `caveMobAt` 回调，不感知 seed / 开关；回调只在 `isCave` 落点、
  且 `getType` 校验通过后覆盖类型，否则回落原全局池。关闭态不传回调。
  刻意**不新增模型 / 行为树 / 实体 id**，AI 服务与联机协议零改动。
- 审查优化后的性能契约：`decorateDeepstone` 每列只做一次 `depthBandInColumnInto`，
  第一遍写 `(装饰表, intensity)` 到实例级列快照供第二遍读取；两遍都用 `CS²` 步长递推
  索引，列内零分配。感知缓冲的列缓存键由调用方持有，键变即重算，语义与逐次计算等价。
  层索引表必须由 `CAVE_LAYERS` 生成，不得硬编码（带表允许末尾追加）。
  同场 A/B 与诚实边界见 [../EXPERIMENTS.md](../EXPERIMENTS.md) §23。
- 成本账本与同场 A/B 见 [../EXPERIMENTS.md](../EXPERIMENTS.md) §19，
  彩色光源受控实验见 §20；墙钟 min-of-N 只作观察量，门禁守等价性签名与结构量
  （TST-006 / EXP-007）。

## 5. 兼容性

- 零新增方块 id / 纹理 tile / 存档字段；旧存档 `edits` 差分与 `palette` 命名空间不受影响。
- 不动联机协议、CraftAPI 方法、版本号；`?cavelight=` 开关属 P2，P0 无 URL 参数。

## 6. 明确不做

第 40 个地表群系、多页图集、红石 / 下界维度、远景剪影环、区块边界 1 格光晕接缝
（`docs/EXPERIMENTS.md` §6 记载修复会把重网格化成本成倍放大）。
