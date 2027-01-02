# 测试体系（持续更新）

`scripts/test-suites.mjs` 是**分组运行与自检清单的唯一权威**：本地 `npm run verify`（profile `all`）、
`verify:node`（profile `node`）与 CI 的 8 个阶段都通过 `scripts/run-verify.mjs` 读取这份清单。
不要在 `package.json`、workflow 或文档里再复制第二份命令链——`npm run verify:check` 会校验清单引用的
script / 文件存在、所有 `test:*` 入口都有归属、没有孤儿测试脚本。

workflow 的 8 个阶段与 `GROUPS` 分组一一对应（顺序即分组顺序，每段只调用
`node scripts/run-verify.mjs --group <id>`，engine 段带 `--coverage`）。`npm run check:ci`
（= `test:ci-suites`，挂在清单 `gate` 组，因此 `verify` / `verify:node` 都会执行）同时检查：

- **阶段完整性**：缺阶段、错位、重复、绕过统一执行器、非法参数、`--coverage` 误用；
- **Actions 结构**：官方 JS Action 不低于 node24 运行时主版本、引用的本地复合 action 存在、
  `verify` / `pages` / `showcase` 三个 workflow 统一经 `./.github/actions/setup-node-deps` 安装 Node 22 与依赖；
- **主干并发与 Pages 门禁（GIT-002 / GIT-006）**：`verify.yml` 对 main push 按 sha 分组且不取消在途运行；
  `pages.yml` 无 `workflow_dispatch` 绕过、只接 `push` 到 `main` 且 `verify` 成功的 `workflow_run`、
  checkout 固定 `head_sha`，并带 `origin/main` 最新 sha 防乱序回滚守卫与 `deploy` 输出门控。

守卫先跑 14 项合成样本自检再查真实文件（先自检保证守卫本身不会静默失效）。
因此本地跑 `verify:node` 也能发现 CI 少跑套件、Pages 绕过门禁或 main 并发取消配置被破坏——
2026-12-05 的合并事故曾丢掉 workflow 阶段 6 的 15 个套件而本地毫无症状。

## 常用命令

```bash
npm run verify          # 全量：gate → build → kernel → engine → content → gameplay → browser
npm run verify:node     # 不含浏览器实景（本地 / 无 GPU 环境）
npm run verify:browser  # gate + build + browser
npm run verify:logic    # 跳过静态门禁，只跑纯逻辑链
npm run verify:list     # 打印当前清单（唯一权威顺序，--json 可机读）
npm run verify:check    # 清单一致性自检

node scripts/run-verify.mjs --group engine      # 只跑一组（CI 阶段用）
node scripts/run-verify.mjs --only services     # 只跑一个用例
node scripts/run-verify.mjs --dry-run           # 只打印命令
node scripts/run-verify.mjs --keep-going       # 失败后继续跑完并汇总
```

| #     | 命令                              | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 运行器 |
| ----- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1     | `npm run check:version`           | `package.json` / `src/core/version.ts` / README 版本号一致                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —      |
| 2     | `npm run test:permtable`          | 权限表与 `CraftAPI` 写入口一致性机械校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —      |
| 2a    | `npm run check:mods`              | 数据 mod 静态校验：`mods/*/mod.json` schema、跨 mod 重名、生成物与源同步、图集容量预检                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —      |
| 2b    | `npm run test:mods`               | 数据 mod 分发层：manifest 校验 / 构建期生成器 / 静态校验 / demo mod                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ✓      |
| 2c    | `npm run test:continent`          | 大陆：256 格高度 / 稀有板块与 3 高地群系 / 高原消耗与寒冷 / 四种生物                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 2d    | `npm run test:planet`             | 行星式世界：双轴环绕 / 周期生成与接缝光照 / 环游 / 存档 / DOM 创建                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 3     | `npm run wasm:check`              | 内联 WASM 二进制完整性（构建产物校验）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —      |
| 4     | `npm run lint`                    | Biome 静态门禁（语法硬错误 / no-explicit-any / 未使用变量）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | —      |
| 5     | `npm run typecheck`               | `tsgo --noEmit`（strict）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —      |
| 6     | `npm run build`                   | 单文件 `dist/index.html`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —      |
| 8     | `npm run test:perf`               | 火焰系统 tick 成本基准（`fireSpread` 开 / 关对照）：min-of-5 取最小值，阈值 50ms（实测约 4~5ms，只防数量级退化），可用 `MC_PERF_SAMPLES` / `MC_PERF_LIMIT_MS` 覆盖                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 9     | `npm run test:drop`               | 可见掉落物：确定性散开 / 拾取半径与延迟 / 同类合并 / 超时与掉出世界 / 入水终端下沉与出水重力 / 暂停不推进 age                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 10    | `npm run test:ai:vitest`          | 实体 AI Vitest：NodeStatus / Blackboard / TickContext 确定性 RNG、复合节点与装饰器、BehaviorTree JSON 编译、AIService 生命周期                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —      |
| 41a   | `npm run test:ai:overhaul`        | 实体 AI 五层回归：感知 v2（FOV / DDA 遮挡 / 听觉 / 邻近实体 / 危险评估）、记忆（TTL / 置信度衰减）、寻路（A* / 跨格 / 卡住重规划）、目标（效用 / 迟滞）、战斗（目标权重 / 前摇 / 远程 / 躲阴凉）、行为树 v2（双 schema / goalSelector / 插件节点）、AIService（持久随机流 / 优先级调度 / 感知注入 / 目标接线）、难度（四档系数 / 设置项）共 8 组 122 项                                                                                                                                                                                                                          | —      |
| 41b   | `npm run test:ai:perf`            | AI 帧预算守卫：60 个敌对实体同屏，单帧 AI 成本 ≤ 10ms（min-of-5 均值）；邻近实体快照按节流频率刷新                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | —      |
| 11    | `npm run test:wasm`               | WASM 层：ABI 与导出契约 / 逐位等价 / 运行时生命周期 / 权限裁剪                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ✓      |
| 12    | `npm run test:plugin-v2`          | 插件体系 v2：semver / manifest / 依赖 / 热重载 / 上下文 / 权限裁剪                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 13    | `npm run test:plugin-carrier`     | 插件载体：js / wasm:module / wasm:host + ABI 校验 / 事件桥接                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ✓      |
| 13a   | `npm run test:plugin-rust-v2`     | Rust 插件 V2（实验性）：WASM 产物结构 / 确定性矿脉场 / 端到端启用 / 服务清单转发 / 非实验拒绝 / 白名单一致 6 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 14    | `npm run test:review-fixes`       | 代码审查修复回归（M/L 项，纯逻辑）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 15    | `npm run test:logic`              | 纯逻辑主干：生存状态机 9 组 + 地形基础 23 组 + 篮球弹跳 / 拾取 76 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 16    | `npm run test:logic:vitest`       | 生存状态机 + 地形基础 Vitest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —      |
| 17    | `npm run test:vitest`             | Vitest 全量：fire / warmth / campfire / survival-saturation / ai / logic / terrain / crafting / mesh-apply-queue / entity-model-share / bench-stats（140 文件 / 1104 项；quality-governor 已于 1.6.11 P2 移除）                                                                                                                                                                                                                                                                                                                                                                  | —      |
| 17a   | `npm run test:coverage`           | test:vitest 的覆盖率变体（vitest run --coverage）：CI 阶段 5 同集执行并上传 coverage/lcov.info，本地全量仍走 test:vitest；现阶段只上报不设阈，阈值门禁待基线稳定后分目录引入（先上报、后设阈）                                                                                                                                                                                                                                                                                                                                                                                   | —      |
| 18    | `npm run test:light`              | 天空光 / 方块光 23 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ✓      |
| 19    | `npm run test:mesher`             | 网格快照保真、Greedy 等价与收益、slab / candle 盒几何、N4 未知来源液面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✓      |
| 20    | `npm run test:services`           | 服务容器 / 事件 / 插件 / 存档校验 59 项（含可选生态 / 熔炉字段与坏档隔离）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 21    | `npm run test:diagnostics`        | 运行时诊断 49 组（健康快照 + 异常注入，含植物能量 / 摄影相机归属 / 性能服务 / 极寒寒潮快照）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ✓      |
| 21a   | `npm run test:perf-services`      | 高性能服务体系 32 项：`PerfService` 零分配采样 + `FrameScheduler` 阶段 / 优先级 / 软帧预算 / 防饿死（纯逻辑）                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 21b   | `npm run test:weather`            | 四季天候 / 寒冷：确定性派生 / 变暗因子 / 闪电 / 指数逼近 / 惩罚与冻伤节拍 / ColdSystem 开关                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ✓      |
| 21c   | `npm run test:cold-wave`          | 极寒寒潮：seed 确定性 / 四阶段强度曲线 / 事件边沿 / 总闸 / 强制钩子 / wave 惩罚与冻伤单调性                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ✓      |
| 22    | `npm run test:worker-pool`        | Worker 池 ACK / busy 计数 / 运行时配置同步                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 23    | `npm run test:unstuck`            | AABB 脱困纯逻辑回归                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ✓      |
| 24    | `npm run test:edits`              | 世界编辑差分回归                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✓      |
| 25    | `npm run test:terrain-system`     | 方块扩充（矿产 178~180 + 簇花 189 + 极寒冰 198~200 + 深邃之海 201~229 + 铜矿工艺与青铜时代 315~332 + 农夫乐事 333~348 + 原版体验还原 349~357 + 绘画台 358 + 村民职业与工作站 359~364 + 动态海洋 365~376 + 基础体验还原 377 + 附魔台与铁砧 378~379 + 薄雪层 380~387 + 潮涌核心 / 信标 388~389 + 行星式 390~425 + 溶洞 426~457 + 岩浆 458~465 + 流水 466~472 + 灌木丛与草丛 473~479，总数 436）+ 阶段管线 + 45 群系配置表（含花之森林 / 冰川 / 4 个海洋细分群系 / 行星式 4 星象群系 / 溶洞 2 喀斯特群系）+ 堆肥桶 / 肥料 / 煤矿石掉落 + 新矿脉与紫水晶晶洞 + 繁殖与植物特性 143 组 | ✓      |
| 26    | `npm run test:feel`               | 手感：跳跃输入缓冲（按下沿 / 120ms 窗口 / 消费 / 按住）+ 挖掘裂痕阶段                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ✓      |
| 26a   | `npm run test:ux-flow`            | UX 流程与动效：转场契约（显隐时机 / 世代号防竞态 / 交叉切换）+ 屏幕流转（标题 ↔ 创建世界 ↔ 返回的来源判定）+ 流程信息（创建页实时摘要 / 加载里程碑 / 标题屏档案卡）+ 覆盖层面板（逻辑开合状态与 DOM 显隐解耦 / 退场让开指针 / 重复关闭不打断退场 / 设置页级联收起子面板 / 合成面板状态解耦）+ 动效档位契约（全屏层放大入场不露边 / 覆盖层零位移零缩放）+ 入场动画兜底 18 项                                                                                                                                                                                                      | —      |
| 27    | `npm run test:botany`             | 植物随机刻：生长 / 蔓延 / 枯萎 / 树苗长树 34 组                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 28    | `npm run test:plant-energy`       | 植物内在能量：代谢 / 蓄能 / 开花 / 采集 / 根系共享 / 季节天气 / 土壤养分 54 组                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ✓      |
| 24a   | `npm run test:save-v3`            | 存档 v3：palette 命名空间往返 / 两阶段解析（stage → commit）/ 缺 mod 降级与恢复 / 覆盖清理 / 旧档 legacy 与坏档 corrupt 分流                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ✓      |
| 24b   | `npm run test:save-migration`     | 存档迁移守卫：v3 顶层字段 golden schema 快照、v1 / v2 / 未知版本 / 非对象一律拒绝、dayTime 越界整档拒绝、palette 越界索引不污染载档结果                                                                                                                                                                                                                                                                                                                                                                                                                                          | ✓      |
| 24b   | `npm run test:storage-access`     | 存储访问器守卫：TS 编译器 API 按类型判定 `Chunk` 的 `data` / `sky` / `block` 访问（别名 / 非空断言 / 中括号 / 方法形式全覆盖）+ 逃逸口清单固定                                                                                                                                                                                                                                                                                                                                                                                                                                   | ✓      |
| 24c   | `npm run test:registry-namespace` | 方块命名空间解析：mod 名（含 `:`）禁止显式 id / 从 201 起按注册顺序确定性分配 / 格式校验（空段、多冒号、非法字符）/ 55 槽位耗尽 / 重名 / 内置裸名路径不变                                                                                                                                                                                                                                                                                                                                                                                                                        | ✓      |
| 24d   | `npm run test:content-registries` | 内容注册表：配方 / 熔炼 / 燃料 / 食物 / 可燃表 `register` 重复报错与显式 override、配方 priority 生效、JEI 索引重建、五个注册口的权限裁剪、熔炉载档时序（差分过滤 → restore → 注册 → 降级，mod 材料不被清空）与真未知材料降级、食物缺键不抛错、注册顺序确定性                                                                                                                                                                                                                                                                                                                    | ✓      |
| 24e   | `npm run test:atlas-equivalence`  | 图集扩容等价性：默认档 GRID 64 / 上限 64、内缩像素与采样窗口在 16 / 32 / 64 档恒定（0.64px / 14.72px）、GRID 32 与 64 全 tile 源像素逐字节一致、`uv()` 局部内缩逐点相等、tiled shader cache key 带 UV 签名、小 GRID 实例容量越界抛错                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 24f   | `npm run test:mesher-16bit`       | 16 位方块 id 经 mesher greedy mask 位打包不截断：id=300 与 id=44 的 tile 不同（旧 8 位截断会混同）、greedy 与逐面输出同 tile、id=65535 不溢出 int32                                                                                                                                                                                                                                                                                                                                                                                                                              | ✓      |
| 24g   | `npm run test:id-range`           | 高 id 全链路回归：id=300 走通 edit log 回放 → 联机帧编解码 → 存档 palette 两阶段解析 → `getBlock` 读回；`MAX_BLOCK_ID + 1` 仍被四处校验拒绝；含高 id 植物的整档 `validateSave` 通过、`restoreEcology` 后能量完整                                                                                                                                                                                                                                                                                                                                                                 | ✓      |
| 24h   | `npm run test:texture-spec`       | 纹理注册口 / 参数化纹理 DSL：`validateTileSpec` 一次报出全部错误、`paintFromSpec` 确定性（种子由 spec 内容派生）、7 种 pattern 实测落像素、非法 spec 不占格位、命名空间名与同名覆盖、图集容量守卫（已用 + 剩余 = 4096，剩余 ≥ 下限）29 项                                                                                                                                                                                                                                                                                                                                        | ✓      |
| 29    | `npm run test:botany-rules`       | 生态扩展点：规则注册表 / 权限 / 植物 / 规则 / 生成选种 / 竞争与季节物候 / 凋落物闭环                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 29a   | `npm run test:litter`             | 凋落物循环：沉积合并与上限 / 按拍分解 / 定向推进 / `enrichSoil` 回田 / 不可变性                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 29b   | `npm run test:wind`               | 风场 / 授粉 / 花卉标记：方向季节方位、强度与阵风范围、WindSystem、Botany 注入、规则上下文 28 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 29c   | `npm run test:bee`                | 蜜蜂：模型 / 飞行物理 / 访花授粉 / 行为树 / 种群上限与夜晚清退 23 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 29d   | `npm run test:ids`                | 方块 id 预算守卫：内置 436 / 最大 479、插件 28 / 最大 197、mod 槽位 65056（480~65535）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ✓      |
| 29e   | `npm run test:ocean`              | 深邃之海：id 段 201~229 完整性与光源 / 水生属性、4 海洋群系 / 浮冰 / 珊瑚 / 海带实证、鱼群数值与食物链、海底结构与气泡柱供氧 30 项                                                                                                                                                                                                                                                                                                                                                                                                                                               | —      |
| 29e-1 | `npm run test:tide`               | 潮汐：确定性 / 半日潮周期 / 视觉位移包络 [-0.12,0.5] / phase 四态 / 不读系统时间                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —      |
| 29e-2 | `npm run test:current`            | 洋流：确定性 / strength ∈ [0,0.35] / dx·dz 有限 / 行星 x·z 回绕逐值一致                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —      |
| 29e-3 | `npm run test:islands`            | 岛屿：确定性 / 跨区块岛心一致 / 剖面从岛心单调下降到外海 / 出生点无岛 / 行星回绕 / 版本注册与旧档逐位不变                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —      |
| 29f   | `npm run test:tropic`             | 热带风光：方块段 230~255 完整性、3 群系配置与固定 seed 实证、棕榈 / 红树树形、`environmentHeat` / `heatstrokeDue` / `HeatWaveSystem` 纯逻辑、蟹 / 鹦鹉行为树、结构模板账本、插件花卉 spawn 域 45 项                                                                                                                                                                                                                                                                                                                                                                              | ✓      |
| 29g   | `npm run test:wasteland`          | 荒芜的大陆：方块段 256~280 完整性、3 群系配置与固定 seed 实证、枯木树形、`environmentAridity` / `AriditySystem` / `DustStormSystem` 纯逻辑与端到端、秃鹫 / 蝎子行为树、荒芜遗迹模板、合成 / 烧炼闭环 60 项                                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 29h   | `npm run test:desert`             | 沙漠与绿洲：方块段 281~290 完整性、2 群系配置与固定 seed 实证、芦苇·仙人掌 spreadable 蔓延、`environmentDesertHeat` / `DesertHeatSystem` / `SandStormSystem` 纯逻辑、结构模板 60+ 项                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 29i   | `npm run test:desert-perf`        | 沙漠与绿洲每拍成本守卫：蔓延 + 热应激 + 沙暴开 / 关对照，min-of-5 取最小值，阈值 50ms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ✓      |
| 29k   | `npm run test:bronze-age`         | 铜矿工艺与青铜时代：18 个新方块账本（id 315~332）/ 青铜装备档位 / 合金与建材合成 / 涂蜡与铜氧化规则 / 孔雀石矿脉生成 / 青铜遗迹结构，共 23 项                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 29l   | `npm run test:planet-update`      | 行星式内容更新：方块段 390~425 完整性与光源 / 掉落 / 透明语义、4 星象群系配置与固定 seed 实证、行星接缝一致、星铁工艺闭环、星蛾 / 陨星浮灵行为树、星辉遗迹模板与战利品、流星雨 / 极光确定性 49 项                                                                                                                                                                                                                                                                                                                                                                                | ✓      |
| 29l-2 | `npm run test:karst-update`       | 溶洞更新：方块段 426~457 完整性与光源 / 掉落 / 透明语义、2 喀斯特群系配置与固定 seed 实证、行星接缝一致、生成实证（岩层 / 方解石矿脉 / 溶洞与洞顶植物）、溶洞生态 / 建材 / 熔炼工艺闭环、洞穴蝙蝠 / 溶洞甲虫行为树、溶洞厅模板与战利品、溶洞水文确定性 57 项                                                                                                                                                                                                                                                                                                                     | ✓      |
| 29l-3 | `npm run test:lava-update`        | 岩浆湖洞与熔岩喷涌：方块段 458~465 完整性 / 3 新物品 / 13 日喷涌调度与逐口相位 / LavaSystem 接触灼伤、脚下岩浆块、总闸关闭、引燃 / 喷涌去重与瞬时清理 / 岩浆湖洞模板与战利品，共 6 个用例                                                                                                                                                                                                                                                                                                                                                                                        | ✓      |
| 29j   | `npm run test:geology`            | 地脉苏醒：应力轴确定性 / 四阶段曲线 / 周期边界、联动阈值与地带映射、事件边沿与总闸 / 强制钩子、断层场、三类灾害改写 `record` 口径、分帧队列预算、火山 / 波前状态派生、版本不快进守卫                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 29m   | `npm run test:farmers-delight`    | 农夫乐事：16 个新方块账本（id 333~348）/ 22 物品与食物数值 / 4 条合成配方 / 砧板切配与边界 / 汤锅严格匹配与运行时（受热 / 暂停 / 取回）/ 存档校验与降级 / 作物链（含沃土翻倍统计）/ 图集 43 张 tile 像素核验，共 23 组                                                                                                                                                                                                                                                                                                                                                           | ✓      |
| 29n   | `npm run test:painting`           | 绘画台与画：方块 id 358 / 像素算子 / RLE 存档 / 画仓库 / 射线拾取 / 配方 / 存档校验，共 13 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 29o   | `npm run test:profession`         | 村民职业与工作站：职业表 / 工作站方块账本（id 359~364，mod 起点 480）/ 职业报价池隔离与确定性 / 「村内序号 → 职业」派生 / 布局与生成落地 / 职业外观共享材质上界 / 图集 tile 像素 / 交易面板分组 / 工作站合成配方，共 16 项                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 29p   | `npm run test:experience`         | 经验与等级系统：经验曲线 / 等级进度 / 矿石与击杀经验 / 生存状态机 xp 与事件 / 存档校验，共 11 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✓      |
| 29q   | `npm run test:chest`              | 箱子储物：方块 377 账本 / 27 格堆叠合并 / 存档往返与过滤 / 材料降级 / 配方 / 存档校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ✓      |
| 29r   | `npm run test:fishing`            | 钓鱼：物品与配方 / 战利品表 / 等待时长 / 状态机（抛竿·咬钩·收竿·逃脱）/ 经验常量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ✓      |
| 29s   | `npm run test:enchanting`         | 附魔台与铁砧：确定性三选一（同输入一致 / 异种子·玩家·坐标·尝试序号有差异）/ 等级与青金石消耗 / 可附魔类别 / 修理与合并（耐久、附魔取最大、惩罚递增、39 封顶）/ spendLevels / EnchantState 存档往返，共 19 项                                                                                                                                                                                                                                                                                                                                                                     | ✓      |
| 29k   | `npm run test:sway-plants`        | 飘摇的植物：8 种风摇植物 id 段 307~314、crossHeight / spawn 域、7 条风场联动规则确定性行为（静风 / 阵风播种 / 背风落种 / 遮荫窗口 / 风雨叠加）、生成权重与临水约束 8 组                                                                                                                                                                                                                                                                                                                                                                                                          | ✓      |
| 30    | `npm run test:crafting:vitest`    | 合成系统 Vitest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | —      |
| 31    | `npm run test:equipment`          | 装备（武器 / 工具 / 护甲）回归 + A2-6 穿戴闭环（右键穿戴互换 / 伤害类型过滤 / 死亡清甲 / 袋存档与旧档迁移 / 停用零残留）                                                                                                                                                                                                                                                                                                                                                                                                                                                         | ✓      |
| 31a   | `npm run test:tools`              | A2-7 core:tools：规则表覆盖全部内置方块 / 采集等级门槛（开关与关闭口径）/ 剑加伤 / 手持耐久与坏损移除 / 袋存档 / 停用零残留                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ✓      |
| 32    | `npm run test:smelting`           | 远端熔炉烧炼 37 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 33    | `npm run test:smoke`              | Chromium 实景（桌面 + 移动端）145 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —      |
| 34    | `npm run test:options`            | 设置页与选项持久化 / 行为回归 67 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —      |
| 35    | `npm run test:mobile`             | 移动端组合：网格 / 旋转引导 / 手感 / 裂纹覆盖层                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 36    | `npm run test:visual`             | 像素级视觉回归（昼夜 / 火光 / 方块墙 / 移动端 UI / 挖掘绿条移除 21 项）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —      |
| 15a   | `npm run test:retention`          | 区块驻留三层策略与配置竞态                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 16a   | `npm run test:content`            | 生物 / 弓箭 / 砂岩家族内容回归                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ✓      |
| 37    | `npm run test:crossbreed`         | 植物杂交品系 17 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ✓      |
| 38    | `npm run test:hooks`              | A2-5 玩家扩展点回归                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ✓      |
| 42    | `npm run test:combat`             | PR-1 战斗核心：蓄力曲线 / 武器冷却与击退表 / 暴击条件 / 横扫几何与格挡基础动作 / 结算缩放 17 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ✓      |
| 43    | `npm run test:ranged`             | PR-2 弓蓄力曲线 / 初速·伤害映射边界 / 雪球物品与合成登记 8 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 39    | `npm run test:structure`          | 静态结构：模板纯度 / 确定性 / 跨区块连续 / 群系与出生点守卫 / Worker 一致性 21 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | ✓      |
| 39a   | `npm run test:structure-loot`     | 结构战利品箱：锚点支撑 / 池不重叠与边界 / 同种子确定性 / 空池兜底 / 播种守卫与读档防刷 / 固定 seed 生成枚举复跑一致 10 项                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ✓      |
| 40    | `npm run test:photo`              | 摄影模式纯逻辑：FOV / 时刻 / 天气 / 相机边界 / 元数据 / 真实 Esc 与伪 pause 边沿区分 50 项                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ✓      |
| 41    | `npm run test:experiments3d`      | 3D 实验：密度地形确定性 / 8 位光照打包往返 / 材质包路径·首帧·ZIP 过滤后条目上限 23 项（`verify` / CI 同一入口，Vitest 直吃 TS 源码）                                                                                                                                                                                                                                                                                                                                                                                                                                             | ✓      |
| 44    | `npm run test:atmosphere`         | 大气模型：天空关键帧（白天新基线 / 黎明黄昏分色）/ 太阳染色 / 星空门控 / 雾区间 / 太阳高度光比 / 昼夜光比与月光 30 项（`?atmos=legacy` 对照）                                                                                                                                                                                                                                                                                                                                                                                                                                    | ✓      |
| 45    | `npm run test:sun-shadows`        | 高度场光线追踪太阳阴影 20 项：列顶面扫描（空 section 跳过 / 水不投影 / 顶层夹取）/ 高度场居中与裁剪 / 跨区块接缝 / 阴影几何（墙后成影 · 墙顶无遮挡 · 站位无自阴影 · 半影比例）/ 昼夜与太阳高度门控 / 填图成本守卫（`?rt=off` 关闭）                                                                                                                                                                                                                                                                                                                                              | ✓      |
| —     | `npm run test:jei:vitest`         | JEI 只读索引（倒排表 / 材料组展开 / 搜索）10 项；独立入口，暂未挂 `verify`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —      |

## 七个分组

| 组         | 内容                                                                               | 环境                      |
| ---------- | ---------------------------------------------------------------------------------- | ------------------------- |
| `gate`     | 版本一致性 / 清单自检 / 权限表 / WASM 完整性 / Biome lint + check / tsgo 类型检查  | Node                      |
| `build`    | 单文件 `dist/index.html` 构建、从当前 TS 源码重建 CJS 快照                         | Node                      |
| `kernel`   | 火焰性能守卫 / 掉落物 / AI / WASM 后端 / 插件体系 / Rust 插件 V2 / TypedArray 网格 | Node（Vitest + 少量 CJS） |
| `engine`   | 生存与地形 / Vitest 全量 / 光照 / 网格 / 服务 / 诊断 / 天候 / 区块驻留             | Node（Vitest + 少量 CJS） |
| `content`  | 3D 实验 / 静态结构 / 摄影模式                                                      | Node（Vitest + 少量 CJS） |
| `gameplay` | 手感 / 植物 / 能量 / 杂交 / 合成 / 装备 / 扩展点 / 熔炉                            | Node（Vitest + 少量 CJS） |
| `browser`  | 冒烟（桌面 + 移动端）/ 设置页 / 移动组合 / 像素视觉                                | Chromium + Xvfb           |

| 项目         | 当前值                                                                                                                                                                                                                                                                                                                                                                                             | 断言出处                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 内置方块总数 | 436（id 1~479；完整 id 分段以 AGENTS.md 数据地图为唯一账本）                                                                                                                                                                                                                                                                                                                                       | `test:terrain-system` / `test:ids`                             |
| 方块 id 上限 | 16 位：`Chunk.data` 是 `Uint16Array`，全表 0~65535。内置最大 id 479（末段 458~465 为岩浆湖洞与熔岩喷涌、466~472 为流水家族、473~479 为灌木丛与草丛），插件植物占 92~97 / 159~164 / 181~188 / 190~197；**480~65535 是 mod 自动分配槽位**（`MOD_BLOCK_ID_START=480`、`MOD_BLOCK_ID_CAPACITY=65056`，按注册顺序确定性分配，用尽抛错）。真天花板是图集（64×64=4096 tile，按每方块 3 面约 1365 种方块） | `test:ids` / `test:registry-namespace` / `test:storage-access` |
| 合成配方     | 113（含 1.6.14 岩浆建材 / 晶簇 / 喷涌口 5 条）                                                                                                                                                                                                                                                                                                                                                     | `test:crafting`                                                |
| 装备配方     | 41（新增 copper 档 5 件，攻击 5 / 挖掘 5 / 耐久 190，介于石与铁之间）                                                                                                                                                                                                                                                                                                                              | `test:crafting`                                                |
| 熔炼配方     | 33（含 `lava_stone → blackstone`）                                                                                                                                                                                                                                                                                                                                                                 | `test:smelting`                                                |

### 内容批次的计数沿革

各内容批次落地时的群系 / 方块 / 测试组计数变化，统一记录在
[CHANGELOG.md](../CHANGELOG.md) 的对应版本条目里；本文件只保留**当前值**（见上方「当前值」表）。

新增内容批次时：改代码 → 同步本文件的当前值表与 `test:terrain-system` 断言 → 版本沿革写进
CHANGELOG。不要在本文档里堆历史流水账——那会让「当前口径」和「历史口径」混在一起，
读者无法判断哪一行是现状。

## 测试机制（Vitest 直吃 src TS）

#54 已删除 `scripts/build-test-snapshot.mjs` 与 `test/logic/`、`test/terrain-logic/`。
全部纯逻辑测试位于 `test/*.test.ts`，由 Vitest 直接消费 `src` TS（含原先依赖快照的
light / mesher / section / services / diagnostics / terrain-system / botany 等 34 组，以及
1.6.5 新增的 mesh-apply-queue / quality-governor / entity-model-share / bench-stats 四个主题；
其中 quality-governor 已于 1.6.11 P2 随画质档位系统一并移除）。
`npm run test:vitest` 全量收集；`npm run test:snapshot-retired` 机械守卫快照机制不再回归。
`vitest.config.ts` 关闭文件级并行，避免计时守卫在多文件并发下被宿主负载放大成假失败。
覆盖率（R4 第一阶段）：`npm run test:coverage` 同集执行并采集 src 覆盖率（provider v8、
reporter text-summary + lcov，落 `coverage/lcov.info`）；CI 阶段 5 用它替代 test:vitest 并上传
coverage-report 产物。第二阶段将按目录（src/core / src/world 优先）引入行覆盖阈值门禁，
初值从实测基线起步逐步上调，避免历史债务一次性拉红。
1.6.3 村民与村庄批次新增 `test/village.test.ts` / `test/villager.test.ts` /
`test/trade.test.ts` / `test/trader.test.ts`，统一由 `test:vitest` 收集；
`test:perf` 同批脱离旧快照模块，改为 `test/perf.test.ts`（Vitest 直吃 src TS）。

## 存档 v2 生态回归哨兵

- **logic-check**：生存状态机（掉落 / 消耗 / 进食 / 伤害无敌帧 / 序列化）。
- **terrain-check**：确定性、生成顺序无关、高度范围、水面与洞穴顶连续、
  矿脉分层、跨区块树冠双向连续、参数开关、性能基准。
- **drop-check**：可见掉落物纯逻辑——同 seed + source + index 散开可复现、拾取半径与
  `pickupDelay` 边界、同类合并 / 异类不合并（`item:` 前缀口径）、超时与 `y<0` 消失、
  入水终端下沉 `-waterSink` 与水平 `exp(-8*dt)` 衰减、出水恢复重力，以及
  `DropManager.update(dt, pos, false)` 不推进 age（暂停期间掉落物不过期）。
- **terrain-system**：方块是否末位追加（id 45~147，92~97 保留给插件；火光地基
  174~177）、`TERRAIN_STAGES` 顺序契约、`BIOME_PROFILES` 是否覆盖 45 个群系
  （含花丘 / 冰川与 4 个深邃之海海洋群系）并驱动地表 / 装饰 / 树种 / 水下植物，
  以及黏土（浅海床，深邃之海起海洋群系共享）、灰化土（针叶林地表）、仙人掌（沙漠 / 恶地）、甘蔗（临水浅岸）、
  新花卉（草甸 / 森林 / 针叶林）、白桦 / 云杉 / 金合欢 / 樱花（对应群系）、
  恶地彩色陶瓦层（`strata`）、沼泥、海草 / 海带 / 睡莲（海洋）与南瓜（草甸 / 森林）
  的生成位置约束；另断言煤矿石掉落 `item:coal`（1~2）、35 种植物 id 57~91、
  28 种花 id 120~147，且方块总数为 201（141 基线 + 内容植物扩充 11 + 铜 / 树种方块 5 + 砂岩家族 4 + 火光地基 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29）。
  极寒寒潮追加 3 种极寒冰（198~200）；「深邃之海」追加海沟 / 珊瑚礁 / 海带森林 / 冰冻海洋 4 群系与 29 种海洋方块（201~229），
  并断言级联契约（旧 11 条群系谓词逐字保留）与海洋细化顺序（冻结 → 海沟 → 珊瑚 → 海带）。
  「愿春风永续」新增 8 种插件花卉（190~197），由 `test:botany-rules` 的 id / 产物 / 群系权重断言覆盖。
  另断言银 / 锡 / 紫水晶矿脉自然生成（受 oreRichness 控制）与紫水晶晶洞成簇。
- **botany**：平坦测试世界里的随机刻规则：甘蔗 / 仙人掌 / 竹子 / 海带长高上限、
  小麦三阶段、浆果成熟、三种树苗长成对应树种、草方块同化泥土、花草与睡莲 / 藤蔓 /
  南瓜藤 / 发光地衣的蔓延、失去支撑后的整列枯萎、`plant:grow` 事件与未加载区块隔离。
- **botany-rules**：22 种扩展植物 id 159~164 / 181~184 / 185~188 / 190~197 末位追加（内置方块曾扩充至 158 后顺延；
  165~180 已被内置方块占用，补移植四轴植物从 181 起、花卉差异化批次从 185 起、
  「愿春风永续」新花卉从 190 起，旧档不错位）、
  `PlantRuleRegistry` 动态解析 / 多规则命中 / 按 owner 注销、`botany:register` 权限裁剪、
  16 条规则的确定性行为（异花传粉 / 夜间蔓延 / 高山霜线 / 雨天补能 / 攀墙藤垂直攀援 /
  缢丝花寄生 / 风信草风向传播 / 日晷花昼夜分相 / 报春花黎明 / 鸢尾雨天 / 三色堇异花传粉 /
  风铃草借风传粉 / 蜜蜂花园 / 翠菊秋季 / 植物竞争 / 季节物候）、另有凋落物循环闭环，
  规则按 (priority,id) 排序、
  扩展上下文 day/season/weather/soil/enrichSoil、Botany 兜底分派与注销后失效、
  自然生成选种的确定性与群系 / 临水约束；v1.6.0-beta.4 追加竞争（同类密集按土壤肥力扣能）
  与季节物候（冬季休眠、秋季低能落叶）两条规则、4 种功能花卉的 id / 产物 / 群系权重断言，
  以及「沉积 → 分解 → `enrichSoil` 回田」闭环。
- **litter-check**：`src/world/litter.ts` 纯函数——同格同来源合并与上限、按拍分解到期
  归还养分、只推进指定格的 `tickLitterAt`、回田回调 `cycleLitterAt`，全程不修改入参；
  入口 `npm run test:litter`，直接消费 `src/world/litter.ts`。
- **plant-energy**：植物特性表（solar / hydro / fungal 分类与花蜜掉落）、白天蓄能、
  夜间呼吸下限、完全黑暗 / 离水 / 火光旁的枯死、`plant:bloom` 开花事件、采集与浆果回退、
  能量不足时禁止树苗生长、向日葵根系共享、`stats()` 统计；v1.6 追加季节历法 /
  天气确定性 / 中性 env 等价、土壤养分懒初始化 / 消耗 / 施肥 / 截断、
  生态状态存档 round-trip / 坏档隔离 / 柱状锚点清理。
- **crafting-check**：配方表结构（id 唯一 / 有序与无序互斥 / 产物与数量，共 58 条）、有序配方的
  3×3 内偏移摆放、材料组 `#planks`、无序配方不放多余材料、L 形摆放不匹配、
  2×2 个人格与 3×3 工作台的尺寸差异，以及背包取料 → 合成 → 产出 → 扣料的完整闭环，以及煤炭 + 木棍 → 4 火把（`torch_fuel`）配方可合成。
- **smelting-check**：远端熔炉烧炼纯逻辑 37 项（配方 / 燃料表 / `putFuelFrom` 统一校验 /
  扣背包 / 加燃料 / tick 状态机 / `serialize` 往返），已挂入 `verify`。
- **photo-check**：摄影模式纯逻辑与源码契约——FOV 钳制、时刻 / 天气循环、相机水平半径、
  文件名 / 水印文本、玩家相机写入守卫，以及 pause 边沿按来源区分（只吞 `pointerlock`，
  真实 Esc 一律退出）、移动端进入按钮与存档快照；直接消费 src TS。
- **jei**：Vitest 直接消费 `src/player/jei.ts`，校验产物 / 材料倒排表、材料组只展开为
  具体成员（不把 `#planks` 这类组令牌当物品渲染）、搜索与中文标签；独立入口 `test:jei:vitest`。
- **3d-experiments**：密度地形确定性 / 每列顶面与玩家头部净空、8 位光照打包往返、
  材质包路径别名与首帧裁剪（条带 / 网格）、ZIP 条目上限只数过滤后的纹理；
  直接消费 src TS，`verify` 内联执行。
- **light-check**：天空光列、方块光衰减、跨区块传播、放置 / 破坏后的增量回收。
- **mesher-check**：`MeshSnapshot` 保真、Greedy 面覆盖与光照逐格等价、quad 下降比例。
- **vitest**：直接消费 `src` TS 源码的 Vitest 全量（`fire` / `warmth` / `campfire` /
  `survival-saturation` / `ai` / `logic` / `terrain` / `crafting`），不依赖 CJS 快照，
  已挂入 `verify`。
- **multiplayer（v1.7.1「独乐不如众乐」PR-1~5，Vitest 全量内联）**：联机协议帧编解码 /
  v10 升级（`test/multiplayer-upgrade.test.ts`：CHAT / RESUME / RESUME_OK 编解码、成员在线态与禁言标记、
  断线保留座位与水位续传、座位迁移与宽限期到期、聊天权威身份与限流、聊天史回放、成员禁言与权限边界、
  失联判定热路径不逐帧读时钟、链路泵断线 / 心跳超时 / 访客 `resumeRoom` 重连、面板聊天 / 禁言 / 重连） /
  多访客房间（满房拒收、成员快照、水位补发）/ 位置与实体帧 / 出站预算
  （critical 豁免、窗口滚动、per-peer 计量、慢 peer 只收关键帧）/ 内存核对
  （编辑史单份、预算跟踪随 removePeer 收缩）/ 房间短码指纹与局域网面板
  （`test/multiplayer-roomcode.test.ts`，jsdom：按钮流程、投递路径、QR 降级）。
  审查修复回归：慢 peer 定向补发豁免降级（防新加入者水位死锁）、syncHostEntities
  生产顺序（未开房静默 / 开房接线 / 幂等 / 反接线还原）、非 ASCII netId despawn
  往返、镜像池朝向持续趋近与离场 dispose 契约（实体池 + 远端玩家渲染器）。
  带宽对照为确定性合成基准（`test/multiplayer-experiment.test.ts`：1 宿主 + N 访客
  回环星型，四档 arm），数据见 [EXPERIMENTS.md](EXPERIMENTS.md) §14；真实帧率 /
  内存与扫码识别仍需真机复测。
- **test:server:session:v10**（`npm run test:server:session:v10`，已挂入 `engine` 组）：CLI 服务端会话 v10
  专项回归。裸 WebSocket 客户端直连 CLI 服务端，覆盖 `HELLO` 报名（昵称 + 稳定 `clientId` 生效、
  成员表带 `connected`）、`CHAT` 权威改写身份（客户端自报 `id`/`name` 作废）、聊天限流丢弃计数、
  禁言丢弃与 `muted` 标记、`RESUME` 宽限期内沿用旧座位 id 并按水位补发缺口、座位过期后按新成员接入
  （`resumed=false`）、`PROGRESS` 水位落后补发缺口、世界身份不符的连接被定向拒绝。
  座位宽限期与聊天限流走服务端**虚拟时钟**（按 `flush` 累计的 dt），因此断线重连与限流行为
  可离线复现，不引入墙钟断言。
- **test:mesher-hotspot**（`npm run test:mesher-hotspot`，已挂入 `verify`）：生产路径输出护栏。
  脚本用 seed 2026 的 24 区块（`SnapshotMeshSource` + Greedy 默认配置）打包四通道几何，
  硬断言是**逐通道顶点总数**（`opaque 134812 / emissive 0 / transparent 552 / water 7832`）——
  顶点总数跨机器稳定，任何 quad 顺序或面覆盖变化都会 FAIL，同时打印 8 轮预热后的 ms/区块供性能对照。
  P4-E 的邻接位不改变 quad / 顶点总数，只让 fixture wire 格式多一条 `adj` 字节通道（hash 基线会变）。
  SHA-256 只打印、不参与判定：hash 依赖 `Float32Array` 未初始化位，跨机器 / 预热状态会漂移，
  同一分支在两台机器上实测 hash 不同而顶点总数逐项相同。
  `--record` 只在故意修改 fixture 时重记基线，不可用于让优化「过门禁」。
- **test:wasm-choice**（`npm run test:wasm-choice`，**不挂 `verify`**）：后端自适应决策纯函数回归。
  覆盖 `chooseNoiseBackend` 的更快 / 更慢 / 相等 / 阈值边界与非法输入回退 JS，
  `resolveWasmMode` 的 `0 > force > experimental > 自适应` 优先级，以及 `NOISE_BENCH_SAMPLE`
  逐值等于生成器真实调用组合。脚本用 Node 直接执行
  `test/wasm-backend-choice.test.ts`。
- **test:mesh-typed-arrays**（`npm run test:mesh-typed-arrays`，**不挂 `verify`**）：`packMesh`
  对预分配 typed array 只打包 `GeoArrays.used` 标出的前缀，尾部容量不入几何，且与 `number[]`
  版本逐字节一致；防止几何输出护栏被 typed-array 化破坏。
- **test:mesher-adjacency**（`npm run test:mesher-adjacency`，已挂入 `test:vitest`）：P4-E 邻接位纯逻辑回归。
  独立构造单格 / 双格 / L 形 / 真实 World seed 2026 快照，逐面断言 `U0/U1/V0/V1` 位、
  同 quad 四顶点同位、非玻璃与水的掩码全零、packMesh 字节往返与 transfer 保留、同种子两次输出哈希一致。
- **test:glass-adjacency**（`npm run test:glass-adjacency`，浏览器冒烟，未挂 `verify`）：生产构建里
  放石头平台 + 相邻玻璃 + 孤立玻璃，等 dirty=0 后遍历场景几何，断言 `aAdj` 存在、非零顶点、
  值 ⊆ [0,31]（族 0 玻璃 / 族 1 草侧共用同一条通道），且无 pageerror / console.error
  （着色器编译链路）。
- **test:mesher-grass-overlay**（`npm run test:vitest` 内含 `test/mesher-grass-overlay.test.ts`）：
  P4-F 纯逻辑回归。锁 `computeFaceEdgeMaskRect` 位序与 any 语义（含 1×1 == 逐面）、
  非贪心只给草侧面写族 1（顶/底恒 0、同 quad 四顶点一致）、双联草块分布
  `{族:2, 族|U0:2, 族|U1:2}`（±x 内侧面被 opaque 邻居剔除）、贪心竖向合并 rect 路径、
  横排禁止合并宽 quad、packMesh 字节往返 / transfer / structuredClone、真实种子快照哈希一致、
  缺 overlay tile 整族归零兜底、`adj.length == positions.length/3` 带宽口径。
- **test:grass-overlay**（`npm run test:grass-overlay`，浏览器冒烟，未挂 `verify`）：生产构建里
  放「孤立草 / 双联草 / 草+泥土相邻」三组样本，等 dirty=0 后遍历场景几何，断言 overlay tile
  已进图集、不透明几何带 `aAdj`、族 1 出现且相邻样本带非零低 4 位、值 ⊆ [0,31]，
  且无 pageerror / console.error（overlay shader 编译链路）。
- **services-check**：服务容器、事件服务、插件生命周期、权限裁剪（emit 门禁 / 通道归属 /
  manifest 防篡改）、级联停用、存档校验。
- **diagnostics-check**：健康快照 + 注入异常后对应 `issue.id` 必须出现（含
  `plugins.dependency`：启用中的插件缺少已启用依赖，以及 `weather.*` 天候因子 / 双通道一致性）。
- **weather-check**：天候纯逻辑 26 组——确定性派生 / 降水形态 / 变暗因子 / 闪电哈希 /
  指数逼近帧率无关性、环境惩罚（冬季夜间叠加、遮蔽缩放、「天气与季节」关闭后彻底停寒冷）、
  冻伤节拍与 `ColdSystem` 开关集成。
- **survival-smoke**：真实浏览器里的完整玩法链路；固定 seed=2026，条件轮询等世界收敛。
- **visual-check**：固定 seed=2026 / 时段，断言白天非纯色、夜间明显变暗且仍有细节、
  火把提亮与方块光数值、方块展示墙颜色丰富；画面为唯一全分辨率直出
  （P2 起无画质档位 / 动态分辨率，P3 起无后处理 / 细腻着色 / 水面 legacy 对照路径）。
- **experiment-3d**（`npm run test:experiment`，**不挂 `verify`**）：3D 优化的受控 A/B 测量。
  固定种子 / 相机 / 区块集合，换最小系统组并冻结水面与天空相位，同页翻转变量后比对
  帧率 / draw call / 逐通道 mesh 与顶点字节 / 归一化像素签名；自带 12 项有效性闸门
  （含「噪声底必须为零」），失败非零退出。设置与数据见 [EXPERIMENTS.md](EXPERIMENTS.md)。
- **hooks-check**（`npm run test:hooks`，A2-5）：护甲 / 工具闭环的核心通用接口。
  `DamageKind` 透传到 `combat:damage-incoming` 与 `survival:damage`（溺水 / 饥饿内部标注）；
  `player:use-item / mining / attack / used-tool` 无插件时逐项等于旧值（挖掘 `max(0.06, hardness×1.1)`、
  徒手伤害 3、不截断右键），注册可改写、卸载复原、异常处理器隔离；`SaveData.plugins?`
  旧档 / 新档校验与 `PluginSaveBag` 的 `save:collect / save:restore` 往返；`PanelHost`
  注册 / 打开 / 关闭回源 / 注销与创造模式拒开。
- **armor closure**（A2-6，`npm run test:equipment` 内）：真实 armor 插件接入。
  右键穿戴（player:use-item 管道：扣背包 / 同槽互换 / 旧甲带耐久退回背包 / 非盔甲不接管）；
  减伤只作用攻击 / 爆炸（fall / freeze 原值落账）；受击每槽扣 `max(1, floor(原伤害/4))` 且坏甲离槽后
  同 id 新甲不继承旧耐久；keepInventory=false 死亡清甲；SaveData.plugins 袋往返对称、新世界清空不串档、
  旧 ctx.storage 一次性迁移；停用（unregisterOwner）后伤害路径零残留。
- **tools**（A2-7，`npm run test:tools`）：真实 core:tools 插件接入。规则表按音效材质推断工具归属并覆盖
  全部内置方块（矿石 / 黑曜石带采集等级：煤/铜/锡 1、铁/青金石/银 2、金/红石/钻石/绿宝石/紫水晶 3、黑曜石 4）；
  门槛默认开（徒手 / 低档 ×3.3 且无掉落，达标镐加速掉落），`requireCorrectTool` 关闭后只保留加速；
  剑按档位加伤（徒手基础 3 不变）；挖掘 / 攻击完成扣手持耐久，坏损自动从背包移除；手持耐久随世界袋存档、
  keepInventory=false 死亡清空；停用后挖掘 / 攻击路径零残留。快捷栏耐久条经 PanelHost 装饰器绘制（仅浏览器）。
- **experiment-post**（`node test/experiment-post.mjs`，**不挂 `verify`**）：直出画面稳定性受控实验
  （v1.6.4「流光」后处理链已移除，脚本不再切档）。同状态两轮采样（off#1 / off#2）× 白昼 /
  夜晚火光，采集整帧签名（MAD）、亮度、颜色数、2 秒帧率与当前像素比；画面唯一全分辨率直出，
  各轮天然同分辨率，仅保留噪声底门禁。只产出数据与结论，
  不做硬失败；历史后处理数据存档见 [EXPERIMENTS.md](EXPERIMENTS.md) §11 / §12。
- **experiment-gameplay**（`npm run test:experiment-gameplay`，**不挂 `verify`**）：玩法/生存机制实验（node 实景）：
  生存状态机经济与死亡阈值 / 生态随机刻节奏 / 实体攻击+射线 / 确定性掉落 / 脱困解算。
  脚本 `test/experiment-gameplay.cjs`，设置与实测数据见 [EXPERIMENTS.md](EXPERIMENTS.md)。
- **options-check**：桌面 + 移动端两标签页；覆盖设置入口与关闭回源、音效 / 音量 / 渲染距离 /
  FOV / 灵敏度 / 反转 Y、粒子 / 视角摇晃 / 自动跳跃 /
  Greedy / 网格化线程（主线程 ↔ Worker 池）/ 自动保存间隔 / 调试信息常显，以及设置导出
  （合法 JSON）与导入（未知字段过滤 + 即时生效），最后校验 localStorage 跨刷新保留与一键重置。

## 固定种子与确定性

| 种子            | 用途                                    |
| --------------- | --------------------------------------- |
| 2026            | 实景 / 视觉回归（出生点稳定、群系多样） |
| 777             | `terrain-system` 大范围扫描             |
| 4242            | `terrain-check` 群系多样性 / 矿石分层   |
| 20261115        | `botany` / `plant-energy` 平坦测试世界  |
| 120 以内多 seed | 跨区块树冠双向连续性                    |

确定性硬规则只约束**掉落判定**（`dropHash(seed, source, index)`，禁止新增 `Math.random()`）；
既有实体 AI 游荡 / 生成坐标的 `Math.random()` 属技术债，不作为回归断言目标。
新增自然方块时，在 `terrain-system.test.ts` 断言「固定种子 + 固定半径内一定出现」，
不要放宽成「偶尔出现」。数值集中在 `src/core/tuning.ts`。

## 浏览器环境

无 GPU 的 Linux / CI：

```bash
CHROME_PATH=/usr/bin/chromium MC_HEADLESS=0 MC_GL=desktop \
  xvfb-run -a -s "-screen 0 1280x760x24" node scripts/run-verify.mjs --group browser
```

- `MC_HEADLESS=0` 走 Xvfb；`MC_GL=desktop` 用 Mesa 桌面 GL；纯 headless 需要
  `--enable-unsafe-swiftshader`（脚本已内置）。
- 截图、`results.json`、`verify-results.json` 写入 `test/artifacts/`（已 gitignore）。
- 触控 / 横屏断言依赖 Chromium 的触控合成与 `screen.orientation.lock`；换裁剪版浏览器
  构建时先比对同版本输出再判断是否回归。

预期计数以脚本实际输出为准（`合计 N 项，失败 M 项`）。

## 计时断言约定

- **门禁内不得出现绝对墙钟断言**（`verify:node` / `verify:browser` / `test:vitest` 都一样）：
  一次 GC、一次调度抢占或 CI 邻居抢核就能让几百毫秒级的预算假失败，修 flaky 不要靠放宽数值。
- 能换成**结构量**的一律换掉：阶段调用次数、方块计数区间、坐标 / 群系约束等零抖动指标，
  对「算法退化成平方」「整层漏填」「阶段重复跑」同样敏感。耗时可以打印，但注释写明「仅作参考，不作为失败条件」。
- 确实必须守成本时用统一模板：**预热 + N 次均值（或 min-of-N）+ 阈值取实测 10 倍以上 + 注释说明「只防数量级退化」**，
  并允许环境变量覆盖阈值。正例见 `test/perf.test.ts:153-184`（火焰 min-of-5，实测约 4~5ms/拍、阈值 50ms，
  `MC_PERF_SAMPLES` / `MC_PERF_LIMIT_MS` 可覆盖）与 `test/mesher-hotspot.test.ts:70-153`
  （毫秒只打印，硬断言是逐通道顶点总数这一结构量）。
- 长循环用例挂死由用例级 `testTimeout` 兜底（如 `test/terrain-system.test.ts` 的 300s），
  那只是防挂死，不是性能守卫。

## 新增测试的硬规则

1. 纯逻辑优先：能放进 Node 的规则不要放进浏览器组。
2. 新方块 / 新群系 / 新生成阶段必须同时更新 `test:terrain-system`；
   新增生长 / 蔓延 / 枯萎规则必须同时更新 `test:botany`；
   新增代谢类型 / 能量规则 / 采集产物必须同时更新 `test:plant-energy`。
3. 新增插件生态规则 / 扩展植物必须同时更新 `test:botany-rules`；
   新增凋落物 / 沉积回田规则同时更新 `test:litter`，
   新增纯逻辑入口直接写 `test/*.test.ts` 并在 `scripts/test-suites.mjs` 登记。
4. 修复真实缺陷时补一条能复现该缺陷的回归，而不是只改实现。
5. 断言输出带可诊断信息（坐标、种子、实际值），失败时无需加日志重跑。
6. 不提交 `test/logic`、`test/terrain-logic`、`test/artifacts`、`dist`。
7. 掉落 / 繁殖判定必须可复现：新增随机性一律走 `dropHash` / `createRng`，不要新增
   `Math.random()`；确定性硬规则只管掉落判定，既有 AI 游荡 / 生成坐标的 `Math.random()`
   不在本轮范围。新增掉落规则同时更新 `test:drop`。
8. 图集新增纹理（含新物品 tile）必须追加在全部既有 painter 之后，既有 tile 索引不变；
   方块 id 只追加；当前内置方块总数 262（141 基线 + 内容植物扩充 11 + 铜 / 树种 5 + 砂岩家族 4 + 火光地基 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29 + 热带风光 26 + 荒芜的大陆 25 + 沙漠与绿洲 10），最大 id 290（189 为簇花、190~197 为春风插件花卉、198~200 为极寒冰、201~229 为深邃之海段、230~255 为热带风光段、256~280 为荒芜的大陆段、281~290 为沙漠与绿洲段）。新增方块 / 纹理后同步更新 `test:terrain-system` 的 id / tile 断言与本文。
