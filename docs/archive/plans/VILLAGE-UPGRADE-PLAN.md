# 「村民与村庄」任务计划

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> 设计契约见 [VILLAGE-UPGRADE.md](../specs/VILLAGE-UPGRADE.md)。本文件只负责**调度**：
> 基线、前奏、分阶段改动与验收、测试接入、发布流程。
>
> 状态：**待执行**（P0 契约评审通过后起）。

---

## 0. 基线与前奏

- **设计基线**：`origin/main = f241296`（v1.6.1-alpha.2），分析检出 `_wt-main/`。
- **仓库现状**：本地 `main` 落后远端 **81** 个提交；当前分支
  `feat/v1.6.0-multiplayer-editlog` 已并入 `origin/main`；工作区另有两个未跟踪的
  `docs/FIRELIGHT-HUNGER*.md`（勿动）。
- **前奏动作（已完成）**：
  1. ✅ 本地 `main` 已快进到 `origin/main`（f241296），已切分支 `feat/v1.6.3-villagers`；
  2. ✅ 依赖就绪：`node_modules` 未被 git 跟踪（358 个包已装），无需断链还原；
  3. ✅ 版本号钉死为 **`1.6.3-alpha.1`**（已同步 version.ts / package.json / README）；
  4. ✅ 单 PR 口径确认：内部按 Phase 分 commit，PR 描述汇总验收矩阵。

## 1. 调度原则

- **一个 PR**：按拍板口径，全部内容走单个 PR；内部按 Phase 分 commit，
  每个 Phase 自查测试后再推进，PR 描述汇总各 Phase 验收矩阵。
- **依赖驱动**：P1 数据层 → P2 结构 → P3 实体 → P4 交易 → P5 商人；
  契约先行（P0 钉死数据表 / 事件 / id 段，避免返工）。
- **测试同 PR**：每个 Phase 的实现与测试同 commit 落地，不单独补测试。
- **版本已在 P0 bump**：后续 Phase 不再动版本号；P6 只补 CHANGELOG 正文与发布 tag。
- **合并前 rebase 最新 `main`**；合并后在 main 跑全量 `verify`。

## 2. 分期任务表

### P0｜契约钉死 + 版本 bump（本 PR 首个 commit）

| 文件                                                 | 改动                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| `docs/VILLAGE-UPGRADE.md`                            | 设计契约（评审定稿）                                          |
| `docs/VILLAGE-UPGRADE-PLAN.md`                       | 本计划                                                        |
| `src/core/version.ts` / `package.json` / `README.md` | `VERSION` → `1.6.3-alpha.1`（三处同步）                       |
| `CHANGELOG.md`                                       | `[1.6.3-alpha.1] 村民与村庄 - 开发中` 条目骨架（P6 补全正文） |

验收：契约无歧义（布局算法参数来源、报价表结构、事件载荷、id 段）；
`npm run check:version` 通过。

### P1｜数据层与渲染资产

| 文件                                       | 改动                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `src/core/tuning.ts`                       | 新增 `VILLAGES`（cell/chance/容量/村界）、`TRADES` / `TRADER_TRADES` 报价表、`TradeOffer` 接口、价格浮动与抽取的纯函数 |
| `src/world/blocks.ts` + `src/gfx/atlas.ts` | （可选）`fence` / `farmland` id 201~202 + 纹理；若不做则中心设施走零新增方案                                           |
| `src/core/options.ts`                      | 设置项 `villageContent`（默认开，整体降级开关）                                                                        |
| 测试                                       | `test/village.test.ts` 骨架：报价抽取确定性、浮动确定性                                                                |

验收：新纯函数在固定 seed 下逐次一致；`test:vitest` / `test:ids` 全绿；
若启用新方块，atlas 首帧与 mesher 形状有对应断言。

### P2｜村庄结构簇

| 文件                            | 改动                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/world/structures.ts`       | 新增 kind `village` 与 `buildStructure('village', …)`；`STRUCTURE_*` 表调整（孤屋降频）；`villageLayout()` 纯函数 |
| `src/world/generator.ts`        | `stageStructures` 接入 `village`；整村判定（群系/坡度/出生点）；地基整平沿用孤屋做法                              |
| `test/terrain-system-check.cjs` | id 断言（若加方块）、模板与参数表断言                                                                             |
| 新测试                          | 布局确定性、跨区块接缝一致、固定 seed 回归                                                                        |

验收：`test:terrain-system` 全绿；固定 seed 下村庄成簇 + 设施完整 + 无半村；
`verify:list` 无需新组（并入既有 terrain 组）。

### P3｜村民实体与行为

| 文件                                              | 改动                                                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/entity/models.ts`                            | `buildVillager()`（程序化盒装，袍色派生）                                                                              |
| `src/entity/entity.ts`                            | 注册 `villager` 类型（`profession?: 'none'`）；`maintainPopulation` 扩绑村生成与容量；计入全局上限但不挤占被动动物配额 |
| `src/ai/behaviors/villager.json` + `behaviors.ts` | 行为树；新节点 `VillageWander` / `GoHome`（登记进 NodeRegistry）；复用 `LookAt` / `FleeFrom`                           |
| `test/villager.test.ts`                           | 模型、生成绑定、容量/清退、行为树 tick（参照 `test:bee`）                                                              |

验收：`test:villager` 全绿；村民仅在村内 / 附近出现，夜间归巢、注视玩家、被击逃跑表现正确。

### P4｜交易系统

| 文件                                | 改动                                                                  |
| ----------------------------------- | --------------------------------------------------------------------- |
| `src/ui/trade.ts`（新）             | `TradePanel`，复刻营火/熔炉范式（`CraftingHost`，不碰 SurvivalState） |
| `src/player/player.ts`              | `tryFeedEntity` 之后新增 `tryTrade()`（命中村民发 `trade:open`）      |
| `src/services/events/GameEvents.ts` | `trade:open` / `trade:close` / `trade:deal`                           |
| `src/main.ts`                       | 面板装配与事件订阅、音效接线（复用 `sound.click` 等）                 |
| 测试                                | 报价过滤 / 成交扣发 / 面板交互（smoke 或 UI 组按需）                  |

验收：`test:village.test.ts` 扩交易纯逻辑；成交正确扣发；关闭面板无副作用；
`npm run verify` 全绿。

### P5｜流浪商人

| 文件                   | 改动                                                      |
| ---------------------- | --------------------------------------------------------- |
| `src/entity/models.ts` | `buildWanderingTrader()`                                  |
| `src/entity/entity.ts` | 注册 `wandering_trader`；限时刷新（确定性计时）/ 停留两态 |
| `src/core/tuning.ts`   | 刷新间隔 / 存在时长参数                                   |
| 测试                   | 刷新节拍确定性、与村民上限互斥                            |

验收：按时出现 / 离开；报价稳定；不堆叠。

### P6｜收尾与发布

| 事项     | 内容                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------ |
| 全量验证 | `npm run verify` 100% PASS；固定 seed 地形回归；移动端首屏 / 帧预算复测                          |
| 文档     | CHANGELOG 条目（含「新村庄仅现于新世界 / 新生成区域」口径）；按需更新 README / `docs/TESTING.md` |
| 版本     | 版本已在 P0 bump；此处只补 CHANGELOG 正文 + 打 tag `v1.6.3-alpha.1`                              |
| 合并     | rebase 最新 `main` → PR（单 PR）→ 合并后 main 复跑 `verify`                                      |

## 3. 回滚与降级

- 设置项 `villageContent=false` 时：停止生成村民 / 商人、禁用交易入口，
  但**已生成的村庄地形不回滚**（地形改动不可逆，属内容更新常态）。
- 若交易经济失衡：先调 `TRADES` 数值，不动结构。

## 4. 与其他在线工作的边界

- 不与 multiplayer 编辑同步冲突（村民状态不入 `edits` / 存档）。
- 若同期有其他内容批次在途，遵循「一次只合一个 PR」，本 PR 合并前 rebase。
