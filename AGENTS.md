# AGENTS.md · Minecraft TS

TypeScript + three.js 的体素 Minecraft 复刻。**运行时唯一依赖是 three.js**，其余全部手写：
体素世界、区块流式加载、带 AO 的网格生成、程序化像素纹理、昼夜天空、物理碰撞、实体 AI、
触控适配、存档与扩展 API。构建产物是**单文件 `dist/index.html`**，可 `file://` 直接打开。

> 本文件是**入口索引**，只给命令、地图与最容易踩的硬规则。
> 架构细则见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，
> 硬规则索引见 [docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md)（正文拆成 6 个主题子页），
> 测试矩阵见 [docs/TESTING.md](docs/TESTING.md)，
> 运作手册与常见排查见 [docs/agent/RUNBOOK.md](docs/agent/RUNBOOK.md)，
> 统一文档索引见 [docs/README.md](docs/README.md)。
> **冲突时以 `docs/` 为准**，不要在这里另立一套口径。

---

## 1. 常用命令

```bash
npm ci
npm run typecheck        # tsgo --noEmit（strict），必须 0 error
npm run build            # typecheck + 单文件 dist/index.html
npm run verify           # 唯一验收入口（清单驱动）：7 个分组 · verify:list 查看顺序
npm run verify:check     # 清单 / package.json / 测试文件一致性自检
```

| 命令                   | 覆盖内容                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check:version`        | 双轨版本号格式、`package.json` / `version.ts` / README 三处一致、源码禁硬编码版本字面量                                                                                                                                                                                                                                                                                                                            |
| `test:logic`           | 生存状态机 9 组 + 地形基础 23 组 + 篮球弹跳 / 拾取 76 项                                                                                                                                                                                                                                                                                                                                                           |
| `test:vitest`          | Vitest 全量（直接消费 `src` TS）：fire / warmth / campfire / survival-saturation / ai / logic / terrain / crafting / jei                                                                                                                                                                                                                                                                                           |
| `test:ai:overhaul`     | 实体 AI 五层回归（感知 / 记忆 / 寻路 / 目标 / 战斗 / 行为树 v2 / 服务 / 难度）8 组 122 项                                                                                                                                                                                                                                                                                                                          |
| `test:ai:perf`         | AI 帧预算守卫：60 实体同屏单帧 ≤ 10ms（min-of-5）                                                                                                                                                                                                                                                                                                                                                                  |
| `test:light`           | 天空光 / 方块光 23 项                                                                                                                                                                                                                                                                                                                                                                                              |
| `test:mesher`          | 网格快照保真、Greedy 面覆盖与光照逐格等价、quad 下降比例、slab / candle 盒几何、N4 未知来源液面                                                                                                                                                                                                                                                                                                                    |
| `test:section`         | 16³ section 调度：脏粒度与边界、整列 vs 分段等价、顶点 y 范围、快照池复用                                                                                                                                                                                                                                                                                                                                          |
| `test:perf`            | 火焰系统每拍成本守卫（`fireSpread` 开 / 关对照，min-of-5 取最小值，阈值 50ms；实测约 4~5ms，只防数量级退化，开 / 关比值仅打印）                                                                                                                                                                                                                                                                                    |
| `test:services`        | 服务容器 / 事件 / 插件 / 存档 59 项                                                                                                                                                                                                                                                                                                                                                                                |
| `test:diagnostics`     | 运行时诊断 49 组（健康快照 + 异常注入，含摄影相机归属 / 性能服务）                                                                                                                                                                                                                                                                                                                                                 |
| `test:perf-services`   | 高性能服务体系 32 项：逐系统耗时采样 + 分阶段 / 优先级 / 软帧预算调度（纯逻辑）                                                                                                                                                                                                                                                                                                                                    |
| `test:worker-pool`     | Worker 池构造失败整体回退的注入式回归                                                                                                                                                                                                                                                                                                                                                                              |
| `test:edits`           | 编辑差分数值分桶：负坐标 / 跨区块边界 / 覆盖 / 存档导出                                                                                                                                                                                                                                                                                                                                                            |
| `test:terrain-system`  | 方块扩充（矿产 178~180 + 簇花 189 + 极寒冰 198~200 + 深邃之海 201~229 + 热带风光 230~255 + 荒芜的大陆 256~280 + 沙漠与绿洲 281~290 + 草原生态 291~294 + 山地之王 / 遥远的地平线 295~306 + 铜矿工艺与青铜时代 315~332 + 农夫乐事 333~348 + 原版体验还原 349~357 + 绘画台 358 + 村民职业与工作站 359~364 + 动态海洋 365~376 + 基础体验还原 377，总数 341）、`TERRAIN_STAGES` 顺序、`BIOME_PROFILES` 39 群系、新矿脉与紫水晶晶洞、143 组 |
| `test:photo`           | 摄影模式纯逻辑 50 项：FOV / 时刻 / 天气 / 相机边界 / 元数据 / 伪 pause 来源 / 移动端入口                                                                                                                                                                                                                                                                                                                           |
| `test:experiments3d`   | 3D 实验 23 项：密度地形 / 8 位光照打包 / 材质包首帧与 ZIP 过滤上限                                                                                                                                                                                                                                                                                                                                                 |
| `test:jei:vitest`      | JEI 只读索引 10 项（倒排表 / 材料组展开 / 搜索），独立入口未挂 `verify`                                                                                                                                                                                                                                                                                                                                            |
| `test:botany`          | 植物随机刻：生长 / 蔓延 / 枯萎 / 树苗长树 / 攀爬 / 发光植物 34 组                                                                                                                                                                                                                                                                                                                                                  |
| `test:wind`            | 风场 / 授粉 / 花卉标记：方向季节方位、强度与阵风范围、WindSystem、Botany 注入、规则上下文 28 项                                                                                                                                                                                                                                                                                                                    |
| `test:bee`             | 蜜蜂：模型 / 飞行物理 / 访花授粉 / 行为树 / 种群上限与夜晚清退 23 项                                                                                                                                                                                                                                                                                                                                               |
| `test:ids`             | 方块 id 预算守卫：内置 341 / 最大 377、插件 36 / 最大 314、mod 起点 378 / 容量 65158 项                                                                                                                                                                                                                                                                                                                            |
| `test:ocean`           | 深邃之海：id 段 201~229、4 海洋群系实证、鱼群 / 食物链 / 海底结构 / 气泡柱供氧 30 项                                                                                                                                                                                                                                                                                                                               |
| `test:tide`            | 潮汐纯逻辑：确定性 / 半日潮周期 / 视觉潮差包络 [-0.12, 0.5] 格 / phase 四态 / 不读系统时间                                                                                                                                                                                                                                                                                                                         |
| `test:current`         | 洋流纯逻辑：确定性 / 强度上限 0.35 格每秒 / 方向与 dx·dz 有限 / 行星 x·z 回绕逐值一致                                                                                                                                                                                                                                                                                                                              |
| `test:islands`         | 岛屿纯逻辑：确定性 / 跨区块岛心一致 / 剖面从岛心单调下降到外海 / 出生点无岛 / 行星回绕 / 版本注册与旧档逐位不变                                                                                                                                                                                                                                                                                                    |
| `test:bronze-age`      | 铜矿工艺与青铜时代：18 方块段 315~332 / 青铜装备档位 / 合金与涂蜡合成 / 铜氧化规则 / 孔雀石矿脉 / 青铜遗迹结构，共 23 项                                                                                                                                                                                                                                                                                           |
| `test:farmers-delight` | 农夫乐事：16 方块段 333~348 / 22 物品 / 4 配方 / 砧板切配 / 汤锅严格匹配与运行时 / 存档校验与降级 / 作物链（含沃土翻倍统计）/ 图集 43 张 tile 像素核验，共 23 组                                                                                                                                                                                                                                                   |
| `test:painting`        | 绘画台与画：方块 358 / 像素算子 / RLE 存档 / 画仓库 / 射线拾取 / 配方 / 存档校验，共 13 项                                                                                                                                                                                                                                                                                                                         |
| `test:profession`      | 村民职业与工作站：职业表 / 工作站方块段 359~364 / 职业报价池隔离 / 布局与生成落地 / 职业外观材质共享 / 徽标 tile / 工作站合成配方，共 16 项                                                                                                                                                                                                                                                                        |
| `test:experience`      | 经验与等级系统：经验曲线 / 等级进度 / 矿石与击杀经验 / 生存状态机 xp 与事件 / 存档校验                                                                                                                                                                                                                                                                                                                             |
| `test:chest`           | 箱子储物：方块 377 账本 / 27 格堆叠合并 / 存档往返与过滤 / 材料降级 / 配方 / 存档校验                                                                                                                                                                                                                                                                                                                              |
| `test:fishing`         | 钓鱼：物品与配方 / 战利品表 / 等待时长 / 状态机（抛竿·咬钩·收竿·逃脱）/ 经验常量                                                                                                                                                                                                                                                                                                                                   |
| `test:geology`         | 地脉苏醒：应力轴 / 三灾害联动 / 改写 record 口径 / 分帧队列 / 状态派生 / 版本不快进守卫                                                                                                                                                                                                                                                                                                                            |
| `test:tropic`          | 热带风光：id 段 230~255、3 热带群系实证、棕榈 / 红树树形、中暑与热浪纯逻辑、蟹 / 鹦鹉行为树 45 项                                                                                                                                                                                                                                                                                                                  |
| `test:wasteland`       | 荒芜的大陆：id 段 256~280、3 荒芜群系实证、枯木树形、干燥应激 / 沙尘暴纯逻辑、秃鹫 / 蝎子行为树 60 项                                                                                                                                                                                                                                                                                                              |
| `test:desert`          | 沙漠与绿洲：id 段 281~290、2 沙漠群系实证（沙丘 / 绿洲）、芦苇·仙人掌蔓延、沙漠热应激 / 沙暴纯逻辑 60+ 项                                                                                                                                                                                                                                                                                                          |
| `test:desert-perf`     | 沙漠与绿洲每拍成本守卫：蔓延 + 热应激 + 沙暴开 / 关对照，min-of-5 取最小值，阈值 50ms                                                                                                                                                                                                                                                                                                                              |
| `test:prairie`         | 草原生态：方块段 291~294、地标结构、动物群刷新、生成概率                                                                                                                                                                                                                                                                                                                                                           |
| `test:continent`       | 1.7.0 大陆：256 格高度、稀有大陆板块与 3 高地群系、高原消耗 / 寒冷、四种生物与资源闭环                                                                                                                                                                                                                                                                                                                             |
| `test:planet`          | 1.7.0 行星式世界：双轴环绕 / 周期生成与接缝光照 / 环游 / 存档 / DOM 创建                                                                                                                                                                                                                                                                                                                                           |
| `test:snowpeak`        | 山地之王：id 段 295~302、雪峰群系实证、霜岩 / 冰晶建材与雪峰植物                                                                                                                                                                                                                                                                                                                                                   |
| `test:distant-horizon` | 遥远的地平线：id 段 303~306、远山脊 / 礁屿群系实证、脊岩与礁珊瑚                                                                                                                                                                                                                                                                                                                                                   |
| `test:plant-energy`    | 植物内在能量：代谢 / 蓄能 / 开花 / 采集 / 根系共享 54 组                                                                                                                                                                                                                                                                                                                                                           |
| `test:crafting`        | 合成系统：配方表结构 / 有序与无序匹配 / 3×3 内偏移摆放 / 材料组 / 2×2 与 3×3 尺寸差异 / 背包取放闭环 99 项                                                                                                                                                                                                                                                                                                         |
| `test:smelting`        | 远端熔炉烧炼纯逻辑 37 项（配方 / 燃料 / `putFuelFrom` / tick / 序列化）                                                                                                                                                                                                                                                                                                                                            |
| `test:smoke`           | Chromium 实景（桌面 + 移动端）125 项，产物写 `test/artifacts/`                                                                                                                                                                                                                                                                                                                                                     |
| `test:mobile`          | 移动端组合：mesher + 旋转引导 + 手感 + 裂纹覆盖层                                                                                                                                                                                                                                                                                                                                                                  |
| `test:visual`          | 像素级视觉回归：昼夜 / 火光 / 方块墙 / 天穹                                                                                                                                                                                                                                                                                                                                                                        |

花之森林内容更新后：`test:terrain-system` 扩为 128 组（19 群系 + 花丘），新增簇花 `bloom_cluster` 末位 id 189（181~188 为插件植物），内置方块总数 169；1.6.1-alpha.2 极寒寒潮追加冰川（第 20 群系）与极寒冰（id 198~200），内置方块总数 172、最大 id 200。
1.6.1-alpha.2 极寒寒潮更新后：`test:terrain-system` 扩为 130 组（20 群系，新增冰川），末位追加极寒冰 `frost_ice` / `packed_ice` / `blue_ice`（id **198~200**），内置方块总数 **172**、最大 id **200**。
1.6.2-alpha.1「深邃之海」更新后：`test:terrain-system` 扩为 **139 组**（**24 群系**，新增深海海沟 / 珊瑚礁 / 海带森林 / 冰冻海洋），末位追加深海段 `trench_stone` … `sea_urchin`（id **201~229** 已占满），内置方块总数 **201**、最大 id **229**；新增 `test:ocean`（30 项）挂入 verify 与 verify:node。

地形生成更新后：`test:terrain-system` 追加 `test/world-creation.test.ts`——超平坦固定地层 / plains 群系 / 无矿脉树木结构、3D 密度场的确定性 / 可站立顶面 / 头部净空 / 岩檐与洞穴 / 海面下密封海床、`worldType` / `terrainMode` 存档往返与非法值拒绝。世界类型与地形方式由 `src/world/worldTypes.ts` 统一定义（含阶段覆盖表），生成器经 `TerrainOptions.worldType` / `terrainMode` 消费；存档字段可选，旧档按默认世界 + 经典高度场补齐。

「愿春风永续」内容更新后：新增 8 种花卉（插件 id 190~197）、蜜蜂实体与风场系统；
`test:wind` / `test:bee` / `test:ocean` / `test:ids` 挂入 verify；插件植物共 22 种。

1.6.4「热带风光」更新后：`test:terrain-system` 扩为 **140 组**（**27 群系**，新增棕榈岛滩 / 红树林 / 火山岛），末位追加热带段 `palm_log` … `mangrove_sapling`（id **230~255**），内置方块总数 **227**、最大 id **255**；因 230~255 被内置占满，mod 分配器起点后移到 **256**（容量 **65280**）；新增 `test:tropic`（45 项）挂入 verify 与 verify:node；插件植物 28 种（新增 92~97 热带花卉洞位）。

1.6.5「荒芜的大陆」更新后：`test:terrain-system` 扩为 **143 组**（**30 群系**，新增荒原 / 枯木林 / 盐碱滩），末位追加荒芜段 `cracked_dirt` … `ember_rock`（id **256~280**，内置方块首次进入 16 位区段），内置方块总数 **252**、最大 id **280**；因 256~280 被内置占满，mod 分配器起点后移到 **281**（容量 **65255**）；新增 `test:wasteland`（60 项）挂入 verify 与 verify:node；新增干燥应激（`aridity.ts`）与沙尘暴（`dustStorm.ts`）两套纯逻辑系统；插件植物仍 28 种。

1.6.6「沙漠与绿洲」更新后：群系扩为 **32**（新增 2 群系：沙丘 / 绿洲）、末位追加沙漠与绿洲段 **10 方块**（id **281~290**），内置方块总数 **262**、最大 id **290**；mod 分配器起点后移到 **291**（容量 **65245**）；新增芦苇·仙人掌蔓延 + 沙漠热应激 + 沙暴纯逻辑；`test:desert` / `test:desert-perf` 挂入 verify 与 verify:node。

草原生态（1.6.7 集成）落地后：群系维持 **32**（不新增群系，植被挂到平原 / 稀树草原）、末位追加草原段 **4 方块**（id **291~294**），内置方块总数 **266**、最大 id **294**；mod 分配器起点后移到 **295**（容量 **65241**）；新增 `test:prairie` 挂入 verify 与 verify:node。

「地脉苏醒」（#90，原分支 `1.7.0-alpha.2`，集成时按「迭代版号不快进」收敛为 `1.6.7`）更新后：新增 `test:geology` 挂入 verify 与 verify:node（gameplay 组 / CI 阶段 6）；**零新增方块 id / 零新增群系 / 零新增存档字段**，`RELEASE` 保持 `v1`。设计契约见 `docs/GEO-UPDATE.md`，调度见 `docs/GEO-UPDATE-PLAN.md`。

最终集成（1.6.7 + 后续内容）后：群系 **38**（新增雪峰 / 远山脊 / 礁屿与 1.7.0 大陆 3 高地群系），内置方块 **329**、最大 id **365**；内置插件「飘摇的植物」占 **307~314**，铜矿工艺与青铜时代占 **315~332**，农夫乐事占 **333~348**，原版体验还原占 **349~357**，绘画台占 **358**，村民职业与工作站占 **359~364**，基础体验还原占 **365**，mod 分配器起点后移到 **366**（容量 **65170**）；`test:prairie` / `test:snowpeak` / `test:distant-horizon` / `test:sway-plants` / `test:save-migration` / `test:continent` / `test:painting` / `test:profession` 均已挂入 verify 与 verify:node。

「村民职业与工作站」（1.6.9-alpha.3）更新后：内置方块 **329**、最大 id **365**（末位追加 6 个工作站方块 **359~364** + 箱子 **365**），mod 分配器起点后移到 **366**（容量 **65170**）；新增 `test:profession`（16 项）挂入 verify / verify:node / `scripts/test-suites.mjs`（gameplay 组）/ CI 阶段 6；图集基线 526（内置 490 + 插件 36）。职业由村庄布局派生，**不入存档**，联机两端一致；未指定职业的村民回退 1.6.3 默认外观与通用报价池。

「基础体验还原工程 第二轮」（1.6.10-alpha.2）更新后：末位追加箱子 **365**（内置方块 **329**、最大 id **365**），mod 分配器起点后移到 **366**（容量 **65170**）；图集内置 490、基线 526；存档新增可选字段 `survival.xp` 与 `chests`；新增 `test:experience` / `test:chest` / `test:fishing` 挂入 verify / verify:node / `scripts/test-suites.mjs`（gameplay 组）/ CI 阶段 6。

「动态海洋与更真实的岛屿」更新后：群系 38 → **39**（新增环礁 `atoll`，只在 `BiomeId` 末尾追加），内置方块 312 → **324**（新增 12 个，id **349~360** 末位追加），最大 id **360**；新内置方块从 **361** 起，mod 自动分配器 `MOD_BLOCK_ID_START` 顺延到 **361**（容量 **65175**，361~65535）。新增 `test:tide` / `test:current` / `test:islands` 三套纯逻辑测试，挂入 `verify`、`verify:node`、`scripts/test-suites.mjs` gameplay 组与 CI 阶段 6；旧档（无 `generatorVersion` 字段 / 旧 id）解析为旧版本，`classic-v3-islands` 才启用岛屿，旧档地形逐位不变。

**执行顺序**：纯逻辑测试全部由 Vitest 直吃 `src` TS，无快照前置；`npm run test:vitest` 覆盖全部 `test/*.test.ts`，`verify:node` 为本地 Node 侧门禁。

Linux 无 GPU 环境只跑浏览器组：

```bash
xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop \
  node scripts/run-verify.mjs --group browser
```

CI（`.github/workflows/verify.yml`）分 7 个阶段调用同一个执行器，等价于本地
`npm run verify`，要求全部用例 **100% PASS**；`pages.yml` 把 `dist/` 部署到 GitHub Pages。

---

## 2. 目录地图

```
src/
├── main.ts            组装根（composition root）：建服务 → 注入依赖 → 启插件 → 启动循环
├── core/              引擎内核：主循环、类型常量、唯一版本源；events.ts 仅兼容再导出
├── services/          服务层：ServiceContainer（类型化 DI）/ events/ / plugins/
├── api/               CraftAPI 门面（薄适配层，兼容旧 22 项 + plugins / events 命名空间）
├── world/             体素世界：world / chunkManager / generator / terrainTypes（生成器声明与群系表）/ mesher / light / botany / workerPool
├── gfx/               渲染：atlas（程序化像素纹理）/ sky / particles / highlight
├── player/            玩家：player / physics / survival / crafting（合成规则，纯逻辑）
├── entity/            实体：entity / models / tnt
├── ai/                实体 AI 五层（1.6.10-alpha.1）：Perception v2 感知 / Memory 记忆 /
│                     Goals 目标 / BehaviorTree v2 执行 / Pathfind + Locomotion 运动
│                     （纯数据模块，不 import three / World / DOM）
├── input/             键鼠 input 与触控 touch
├── ui/                HUD、合成界面与样式
├── save/              存档：LocalStorageProvider、validateSave
├── audio/             音效
├── diagnostics/       运行时诊断组（只读快照检查、F3 报告、10s 自动采样）
└── plugins/
    ├── builtin/       默认启用的内置插件（autosave / hudFeedback）
    └── example/       插件开发示例（默认不启用）
```

**v1.5.4 火光 / 饥饿模块速览**

| 模块                     | 作用                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `src/world/fire.ts`      | 火焰系统：热源跟踪、6 邻蔓延、寿命 / 水灭 / 支撑熄灭、玩家与实体灼伤、火星烟雾粒子；`enabled` 由设置项 `fireSpread` 驱动 |
| `src/world/warmth.ts`    | 轻量温暖：靠近热源升温、远离降温，温暖达标降低回血饥饿门槛                                                               |
| `src/ui/campfire.ts`     | 营火「直接烤」面板（无燃料 / 无进度，与熔炉共用 `smeltOutputOf`）                                                        |
| `src/player/smelting.ts` | 远端熔炉烧炼纯逻辑：三槽 + 燃料 / 进度 + 存档序列化                                                                      |
| `src/ui/furnace.ts`      | 熔炉三槽界面（输入 / 燃料 / 输出 + 火焰与箭头进度）                                                                      |
| `src/core/tuning.ts`     | `FOOD_VALUES` / `FLAMMABLE` / `FIRE` / `WARMTH` 数值中心                                                                 |
| 设置项 `fireSpread`      | 火焰蔓延开关（`src/core/options.ts`，默认开；关闭时只燃尽不引燃）                                                        |

**依赖方向单向**：`main → services → 业务模块`。`api/` 只做适配；
插件只依赖 `PluginContext`，**不 import 引擎内部实现**。

关键常量（`src/core/types.ts`）：`CHUNK_SIZE=16`、`WORLD_HEIGHT=256`（1.7.0 大陆，16 个 16³ section）、`SEA_LEVEL=30`。

---

## 3. 硬规则（摘要）

细则与完整理由见 [docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md) 下的 6 个主题子页。

1. **版本双轨单一来源**：`src/core/version.ts` 是唯一来源 —— `VERSION`（`X.Y.Z`）与
   `RELEASE`（`vN`）分开维护。日常迭代只动 `VERSION`；`RELEASE` 仅在发布正式版时推进。
   Git 标签统一带 `v`：正式版 `vN`，历史迭代 `vX.Y.Z`。
2. **方块 id 只追加**：内置方块 id `1..255` 不能调整或重排，否则旧存档 `edits` 差分指向错方块。
   新方块只能末位追加，且必须在 `1..65535`（`Chunk.data` 是 `Uint16Array`，超出会被静默截断）。当前内置最大 id 为
   **377**（189 为簇花、92~97 为热带插件花卉、181~188 为插件植物、190~197 为春风插件花卉、
   198~200 为极寒冰、201~229 为深邃之海段、230~255 为热带风光段、256~280 为荒芜的大陆段、281~290 为沙漠与绿洲段、
   291~294 为草原生态段、295~306 为山地之王 / 遥远的地平线段、307~314 为内置插件「飘摇的植物」段、315~332 为铜矿工艺与青铜时代段、
   333~348 为农夫乐事段、349~357 为原版体验还原工程段、358 为绘画台段、359~364 为村民职业与工作站段、365~376 为动态海洋段、377 为箱子段），
   新内置方块从 **378** 起；mod 自动分配器 `MOD_BLOCK_ID_START = 378`、容量 **65158**（378~65535）；
   新增后同步 `test/terrain-system.test.ts` 的 id 断言与 `docs/TESTING.md`。
   真正的容量天花板是图集：64×64 = 4096 tile，按每方块 3 面算约 1365 种方块。
3. **合成规则进配置表**：配方表在 `src/player/crafting.ts` 的 `CRAFTING_RECIPES`，
   不要散进 UI 或 main.ts。材料标识用方块名 / `item:xxx`；背包键与材料标识的转换
   只放在组装根的 `craftingHost`。合成匹配必须严格：多一个不相干材料就不该匹配。
4. **地形规则进配置表**：地表 / 填充 / 花草 / 浅滩黏土 / 仙人掌 / 甘蔗一律写进
   `BIOME_PROFILES`（39 个群系，含花之森林、冰川、4 个深邃之海海洋群系、3 个热带群系、3 个荒芜群系、2 个沙漠群系、草原生态、雪峰与远山脊 / 礁屿，以及 1.7.0 大陆的 3 个高地群系与环礁 atoll），不要在阶段里散落 `if (biome === ...)`。
5. **生成阶段顺序是契约**：`TERRAIN_STAGES = ['columns', 'ores', 'trees', 'decorate', 'structures']`，
   插入新阶段要同步更新阶段顺序断言。
6. **数据 / 渲染解耦**：Worker 侧只允许依赖 `MeshSource` / `MeshSnapshot` 纯数据，
   **禁止 import three / World / TextureAtlas**；主线程与 Worker 共用同一份 `mesher.ts`。
7. **Worker 配置失效**：注册方块 / 纹理后必须 `ChunkManager.invalidateConfig()` 重建并
   `postConfig()` 到每个 Worker，同时重排已有网格。判据是 `chunks.configReady`。
8. **快照契约**：带光照的网格快照必须同时拷贝 `data / sky / block` 三张缓冲；按 16³ section
   序列化为 **18 层（16 层 + 上下各 1 层 halo）**，快照带 `y0` 用于把绝对 y 映射到行号；
   `SnapshotMeshSource` 仍兼容旧 80/82 行全列布局。Greedy mask key 含
   `id | ao<<8 | sky<<10 | block<<14`，光照不同不合并。
   （v1.5.1 起 `sky / block` 写的是**角点光照等级**而非邻居格光照，位布局不变；
   四角光照不一致的面必须退回逐面输出，否则合并面只能带一份光、渐变会被抹平。）
9. **输入状态机**：暂停 / 死亡 / 返回标题时调用 `input.reset()`；`keyup` 必须无条件处理，
   否则禁用期间的松键会永久留在 `keys` 里。
10. **插件生命周期**：`PluginService` 用 `pending` Promise 复用并发 enable，用 epoch 识别
    "setup 期间被 disable"；`EventChannel.waitFor` 也要走通道作用域，dispose 时一并清理。
11. **存档竞态**：保存是异步的；用 `dirtyVersion + saveSeq` 保证旧保存回调不会清掉新编辑。
12. **Worker 池构造**：`createWorkerPool()` 任一实例构造失败必须整体 terminate 并回退主线程，
    禁止留下"部分实例 + worker 模式"的残池。
13. **新增高风险不变量**优先加到 `src/diagnostics/RuntimeDiagnostics.ts`，
    并在 `test/diagnostics.test.ts` 补一条注入式回归，确保检查项不会静默失效。
14. **画面类改动做成受控实验**：改完「看不出好不好」的渲染改动（通道归属 / 顶点布局 / 抗锯齿），
    先定假设 / 对照 / 翻转方式 / 判据，再用 `npm run test:experiment` 同页翻转测量。
    A/B 必须同页（跨页区块集合不可比），对比前证场景一致，并单独测噪声底。
    设置与数据见 [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)；测量工具不挂 `verify`。
15. **大二进制不入库**：>1MB 的媒体 / 产物不提交 git；演示动画用 WebP
    （`docs/assets/showcase.webp`），否则放 Release / Artifacts。详见
    [docs/experience/experiment-diagnostics.md](docs/experience/experiment-diagnostics.md)。
16. **产品高于测试（最高原则）**：测试是手段，产品的真实正确性与体验才是目的。
    当测试断言与产品应有行为冲突时先判对错——产品对、测试错就修正测试（含快照 / 夹具），
    产品错就修产品；禁止为让测试变绿而篡改产品逻辑、放宽断言、加 `@ts-ignore` / `.skip` /
    静默吞错或砍掉真实功能。`verify` 必须全绿，但「绿」必须来自正确的产品行为与正确的测试，
    不得靠放水换取。

---

## 4. 改代码的工作流

1. 先读 `docs/PROJECT-EXPERIENCE.md` 了解硬规则与已知坑
2. 改之前跑 `npm run typecheck`，确认基线干净
3. 改完后：相关 `test:*` → `npm run verify` 全绿
4. 提交信息写清"修了什么 / 为什么"，不要只写 `update`
5. 新增纯逻辑测试入口时，直接写 `test/<name>.test.ts`（Vitest 会自动收集），并在 `scripts/test-suites.mjs` 登记

**不要提交**：`dist/`、`test/artifacts/`。CJS 快照目录与脚本已随 #54 删除。

---

## 5. 扩展点速查

| 想做什么          | 入口                                                                         |
| ----------------- | ---------------------------------------------------------------------------- |
| 加方块 / 纹理     | `src/world/blocks.ts` 的 `registerBuiltinBlocks` + `src/gfx/atlas.ts` 画纹理 |
| 加地形 / 群系装饰 | `src/world/generator.ts` 的 `BIOME_PROFILES`                                 |
| 加植物与生态规则  | `src/world/plantTraits.ts`（能量特性）+ `src/world/botany.ts`（随机刻规则）  |
| 加实体            | `src/entity/`                                                                |
| 加玩法            | `src/player/survival.ts`                                                     |
| 写插件            | `src/plugins/example/welcome.ts` 是完整契约示例                              |
| 加运行时检查      | `src/diagnostics/RuntimeDiagnostics.ts`                                      |

插件契约要点：`manifest.id`（建议 `作者:名称`）、`dependencies`、`permissions`
（`world:write` / `player:write` / `save:write` / `api:emit` / `blocks:register`）；
未声明的写能力在插件上下文里会抛错。`setup(ctx)` 可返回 teardown 函数或用 `ctx.onDispose(fn)`，
二者都会执行。

---

## 6. 文档索引

当前口径只认下表列出的活文档；其余历史 spec / plan、验收报告与旧专题文档都在归档区
（统一索引见 [docs/README.md](docs/README.md)）。

| 文件                                                         | 管什么                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| [README.md](README.md)                                       | 对外说明、当前能力与快速开始（不含版本沿革）                                       |
| [CHANGELOG.md](CHANGELOG.md)                                 | **版本沿革唯一记录**：各版本变更、修复与验证情况                                   |
| [docs/README.md](docs/README.md)                             | 统一文档索引：活文档、硬规则子页与归档区导航                                       |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                 | 分层设计、三大服务契约、插件生命周期、网格化管线、地形管线、缺陷修复原理           |
| [docs/MOD-SYSTEM.md](docs/MOD-SYSTEM.md)                     | mod 系统设计：七项已定决策、启动时序契约、失败降级、id / 图集天花板与后续阶段      |
| [docs/PROJECT-EXPERIENCE.md](docs/PROJECT-EXPERIENCE.md)     | **改代码前必读**：硬规则索引（6 个子页）+ 常见排查指针                             |
| [docs/experience/*.md](docs/experience/)                     | 硬规则全文：版本发布 / 方块图集 / Worker 快照 / 生态掉落 / 插件存档 / 实验诊断     |
| [docs/TESTING.md](docs/TESTING.md)                           | 测试体系、Vitest 入口、各测试组职责与断言数                                        |
| [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md)                   | 3D 优化的受控实验：设置 / 原始数据 / 结论与复现                                    |
| [docs/releases.md](docs/releases.md)                         | 兼容旧链接的 stub，版本内容统一指向 CHANGELOG.md                                   |
| [docs/agent/RUNBOOK.md](docs/agent/RUNBOOK.md)               | 运作手册：开发流程、基线命令、运行时诊断、常见问题                                 |
| [docs/agent/tasks/*.yaml](docs/agent/tasks/)                 | 任务卡（`touch.allow` / `outputs` 契约），用 `python3 docs/agent/validate.py` 校验 |
| [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md) | Issue / 规格的存放位置与 `gh` CLI 操作手册                                         |
| [docs/agents/triage-labels.md](docs/agents/triage-labels.md) | 五种标准 triage 角色                                                               |
| [docs/agents/domain.md](docs/agents/domain.md)               | 领域文档约定（GLOSSARY / ADR 懒创建）                                              |
| [docs/archive/superpowers/](docs/archive/superpowers/)       | 归档：历史 plan / spec（功能多已落地，仅作沿革参考）                               |

非官方学习项目，与 Mojang / Microsoft 无关。所有纹理均为代码逐像素绘制，不含任何原版资源。

---

## Agent skills

### Issue tracker

Issues/specs live as GitHub issues via the `gh` CLI (repo `qwerrrtttyyy/minecraft-web-replica`). See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: one `GLOSSARY.md` + `docs/adr/` at the repo root (created lazily). See `docs/agents/domain.md`.
