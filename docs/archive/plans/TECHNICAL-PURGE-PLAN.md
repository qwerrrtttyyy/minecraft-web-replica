# 技术整肃计划（Technical Purge Plan）

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> 状态：待执行（P0 钉死契约后起）。
> 适用分支：`integrate/all-remaining-20261212`（与 `origin` 同步，工作区干净）。
> 当前版本：`1.6.7-alpha.1` / `RELEASE = v1`（`src/core/version.ts` 唯一真源）。

## 0. 目的

本次「整肃」不是新功能，是一次**技术债清理与一致性收口**。目标：

- 清理已死代码、未使用导入/参数/私有成员、重复调度项，让 `tsc --noEmit` 与 Biome lint 回归“无警告即通过”的干净基线。
- 收口版本号、方块 id、群系数、测试入口在代码 / package.json / README / AGENTS.md / docs/ 之间的**口径漂移**，杜绝 check-docs 静默失效。
- 清理孤儿测试脚本、未登记的 `test:*` 入口、重复测试套件，让 `verify` 清单与 package.json 链一一对应。
- 确认构建产物与大二进制不入库（`dist/`、`test/artifacts/`、`node_modules/` 均已在 `.gitignore`，仅作再确认）。
- 为 1.7.0 窗口预留干净的合并基线：整肃期**不新增方块 id、不新增群系、不改存档字段、不改 RELEASE**。

整肃期改动原则：**先读、后改、再验，单一职责，每个改动带对应测试或门禁断言，不改行为只收口。**

---

## 1. 范围与原则

| 领域                | 纳入整肃                                                                           | 肯定不动                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 源码 `src/`         | 死代码、未使用导入/参数、重复调度、重复工具函数                                    | 方块 id 段、群系表 `BIOME_PROFILES`、生成阶段顺序 `TERRAIN_STAGES`、合成配方表 `CRAFTING_RECIPES` |
| 测试 `test/`        | 孤儿脚本（`.cjs/.mjs` 且未被 SUITES/MANUAL/TOOLS 登记）、重复入口、未登记 `test:*` | 所有挂入 `verify` / `verify:node` 的套件、Vitest 全量                                             |
| 文档 `docs/` + 根   | 群系/版本/id 计数口径统一、过时或重复文档归档                                      | AGENTS.md 硬规则、CHANGELOG 唯一沿革、check-docs 机械检查项                                       |
| 依赖 `package.json` | 未使用依赖、overrides 清理                                                         | `three` 唯一运行时依赖、Biome / Vitest / vite 等工具链                                            |
| 产物                | `dist/`、`test/artifacts/`、`node_modules/` 确认不入库                             | 无（产物永远不入库）                                                                              |

**红线（不可跨）**：

- 方块 id **只追加，不重排、不回收**（旧存档 `edits` 差分按 id 指向方块）。
- `RELEASE` 仅在正式版推进，整肃期保持 `v1`；`VERSION` 只在 `src/core/version.ts` 单一动。
- 合成 / 地形规则只进配置表，不散进 UI 或 main.ts。
- Worker 侧禁止 `import three / World / TextureAtlas`。
- 大二进制（>1MB 媒体/产物）不入库。

---

## 2. 分期任务表

### P0｜契约钉死 + 基线确认（首个 commit）

| 文件                                                              | 改动                                    | 验收                                 |
| ----------------------------------------------------------------- | --------------------------------------- | ------------------------------------ |
| `docs/TECHNICAL-PURGE-PLAN.md`                                    | 本计划定稿                              | 与 `docs/README.md` 活文档表同步登记 |
| `CHANGELOG.md`                                                    | `[Unreleased]` 增加「技术整肃」骨架条目 | 正文在 P3 补全                       |
| `src/core/version.ts` / `package.json` / `README.md`              | 三处版本源一致确认（不动版本号）        | `npm run check:version` 通过         |
| `scripts/test-suites.mjs` + `package.json` `verify`/`verify:node` | 清单与聚合链一致性自检                  | `npm run verify:check` 通过          |

---

### P1｜代码层面整肃（死代码与重复）

| 文件 / 区域     | 改动                                                                                                              | 验收                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `src/` 全量     | 清掉未使用的导入 / 参数 / 私有成员（`noUnusedLocals` / `noUnusedParameters` 收紧后的残留）                        | `npm run typecheck` 0 error；Biome `no-unused` 类规则通过 |
| `src/entity/`   | 确认 `Entity.strike()` 调用点：已调用则保留，未调用且无替代路径则移除死代码                                       | `test:entity-attack` / `test:combat` 全绿                 |
| `main.ts` 调度  | `gameplay` 调度项中 `aiService.update` / `entities.update` / 篮球拾取 / `maintainPopulation` 只保留一份（带门控） | `test/scheduler-wiring.test.ts` 结构断言通过              |
| `src/` 重复工具 | 同一功能的并行实现（如重复的 AABB 脱困、坐标规范化）归并为单一导出                                                | 无新增测试失败；调用方 import 路径不变或统一重定向        |
| `scripts/`      | 未被 `run-verify.mjs --check` 覆盖的孤尔脚本归入 `SUITES` / `MANUAL` / `TOOLS`，或移出                            | `npm run verify:check` 通过                               |

---

### P2｜文档层面整肃（口径统一）

| 文件                                                                   | 改动                                                                                                 | 验收                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `README.md` / `AGENTS.md` / `docs/ARCHITECTURE.md` / `docs/TESTING.md` | 群系计数全部等于 `BiomeId` 真源（38 个）；内置方块 278 种、最大 id 306；插件段 307~314、mod 起点 315 | `npm run check:docs` 全项 PASS                                 |
| `docs/README.md`                                                       | 活文档表登记 `TECHNICAL-PURGE-PLAN.md`；确认无指向已删测试脚本的死链                                 | `npm run check:docs` 通过（活跃文档引用的 test/ 脚本全部存在） |
| `docs/experience/*`                                                    | 与 `PROJECT-EXPERIENCE.md` 子页交叉核对，无重复或矛盾的硬规则表述                                    | 人工复核，check-docs 不报错                                    |
| 过时/重复文档                                                          | 经评审确认不再被引用的历史 plan/spec 归入 `docs/archive/`（已有 `archive/superpowers/` 先例）        | `git grep` 确认无活跃文档引用                                  |

---

### P3｜依赖与产物层面

| 区域                                                            | 改动                                                                   | 验收                                                          |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| `package.json` `dependencies` / `devDependencies` / `overrides` | 扫描未使用依赖；`overrides` 仅保留真正需要锁版本的包                   | `npm ci` 可复现；`npm run build` 产出单文件 `dist/index.html` |
| `.gitignore`                                                    | 确认 `dist/`、`test/artifacts/`、`node_modules/`、CJS 快照目录均已忽略 | `git status --ignored` 确认产物不入库                         |
| 构建产物                                                        | `dist/index.html` 可 `file://` 直接打开，唯一构建产物                  | `npm run build` 成功；无额外产物文件                          |

---

### P4｜验收与发布（本计划尾声）

| 动作                                                                                | 验收                           |
| ----------------------------------------------------------------------------------- | ------------------------------ |
| `npm run verify:node`（本地无 GPU 门禁）                                            | 全绿                           |
| `npm run verify:check`                                                              | 清单/包/测试文件一致性自检通过 |
| `CHANGELOG.md` `[Unreleased]` 补全「技术整肃」正文（what / why / 验收矩阵）         | 与 `version.ts` 一致           |
| 提交信息：`chore(purge): 技术整肃：清理死代码、收口版本与测试口径`，不只写 `update` | 符合 AGENTS.md 提交规范        |

---

## 3. 与硬规则的对齐（检查表）

| 硬规则（AGENTS.md §3）   | 整肃期对应动作                                                                |
| ------------------------ | ----------------------------------------------------------------------------- |
| 1. 版本双轨单一来源      | P0 三处版本源确认一致；不碰 `RELEASE`                                         |
| 2. 方块 id 只追加        | P1 不重排/不回收 id；新内置方块若有则从 315 起并同步断言                      |
| 3. 合成规则进配置表      | P1 未散进 UI/main.ts 的合成逻辑归回 `CRAFTING_RECIPES`                        |
| 4. 地形规则进配置表      | P1 未散进阶段的 `if (biome === ...)` 归回 `BIOME_PROFILES`                    |
| 5. 生成阶段顺序是契约    | P1 `TERRAIN_STAGES` 顺序断言不动，新阶段需同步更新                            |
| 6. 数据/渲染解耦         | P1 Worker 侧禁止 `import three / World / TextureAtlas`                        |
| 7. Worker 配置失效       | P1 注册后 `invalidateConfig()` + `postConfig()`，判据 `chunks.configReady`    |
| 8. 快照契约              | P1 快照拷贝 `data / sky / block` 三缓冲，18 层 + `y0`                         |
| 9. 输入状态机            | P1 暂停/死亡/标题调用 `input.reset()`，`keyup` 无条件处理                     |
| 10. 插件生命周期         | P1 `pending` Promise + epoch，dispose 清理 `waitFor` 通道                     |
| 11. 存档竞态             | P1 `dirtyVersion + saveSeq`，旧保存回调不清新编辑                             |
| 12. Worker 池构造        | P1 构造失败整体 terminate 回退主线程，无残池                                  |
| 13. 新增高风险不变量     | P2 新增不变量优先进 `RuntimeDiagnostics.ts` 并补注入回归                      |
| 14. 画面类改动做受控实验 | P1 涉及渲染通道/顶点布局/抗锯齿的改动先定假设/对照/判据，用 `test:experiment` |
| 15. 大二进制不入库       | P3 确认产物不入库，演示动画用 WebP                                            |

---

## 4. 验收标准（Definition of Done）

1. `npm run typecheck` → 0 error。
2. `npm run check:docs` → 全项 PASS，无文档口径漂移。
3. `npm run verify:check` → 清单 / package.json / 测试文件一致性自检通过。
4. `npm run lint` + `npm run check`（Biome） → 通过，无未使用导入/变量。
5. `npm run verify:node`（本地 Node 侧门禁） → 全绿；浏览器组条件允许时 `npm run verify` 全绿。
6. `git status` 仅包含整肃相关文件，`dist/`、`test/artifacts/` 不入库。

---

## 5. 风险与回滚

| 风险                             | 缓解 / 回滚                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| 误删仍被调用的死代码             | 改动前 `git grep` 确认无调用点；配套测试覆盖调用路径；失败即 `git revert` 单 commit |
| 文档删除后被引用                 | `git grep` 确认无活跃文档/代码引用，再移入 `docs/archive/`                          |
| 测试清单改动导致 verify 链缺套件 | `npm run verify:check` + `npm run check:ci`（CI 链覆盖守卫）在合并前捕获            |
| 版本号误改                       | `check:version` 门禁拦截；三处源必须同步，任何一处不一致即 FAIL                     |

---

## 附录：当前口径快照（供整肃期对照）

- 版本：`VERSION = 1.6.7-alpha.1`，`RELEASE = v1`，`PLUGIN_API_VERSION = 2.1.0`
- 方块：内置 278 种，最大 id 306；内置插件「飘摇的植物」占 307~314；mod 起点 315，容量 65221
- 群系：38 个（`BIOME_PROFILES` 真源在 `src/world/terrainTypes.ts`，`generator.ts` 做 `export *`）
- 生成阶段：`['columns', 'ores', 'trees', 'decorate', 'structures']`
- 测试：`test/` 下 76 个 `.test.ts`，`scripts/test-suites.mjs` 登记 67 个套件（7 个分组），`MANUAL` 登记 14 个不进全量链的入口
- 依赖：运行时唯一 `three`；工具链 Biome / Vitest / vite / TypeScript / tsgo
