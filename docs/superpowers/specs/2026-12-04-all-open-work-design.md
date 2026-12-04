# 全部开放工作的收口设计（2026-12-04）

## 意图与为什么

用户要求"全部解决这些"：当前仓库有一条开放 PR（#65 极寒寒潮）、10 个开放 issue（#52–61）、
一次 CI 抖动，以及版本 / 方块 id 的潜在冲突。目标是把主干恢复到"PR 全部合入、issue 全部关闭、
verify 全绿、版本口径一致"的稳定状态。

本文件是**设计**（范围 / 顺序 / 约束 / 取舍 / 已定决策），不是实施步骤清单。实施计划在本设计确认后另写。

## 现状（已核实）

| 项        | 事实                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作区    | `feat/cold-wave` @ `b4e6bae`；唯一未提交改动是 `.atomcode/memory.md`（用户工作，禁止触碰）                                                              |
| 版本      | 工作区 `1.6.1-alpha.1`；`origin/main` `1.6.0-beta.5`（已打 tag `v1.6.0-beta.5`），但其 CHANGELOG 已有 `[1.6.1-alpha.1] 愿春风永续` 章节                 |
| PR #65    | 开放；基于旧 main，落后 `origin/main` 15 个提交（春风更新 + 一批 issue 修复）                                                                           |
| CI        | 同一 commit 两次 verify：push 红 / pull_request 绿；唯一失败是移动端首屏预载 `resident=57`，阈值 `<49`                                                  |
| Issue     | #52/53/55/56/57/59/60/61 的代码已在 main 落地但 issue 未关；#54（淘汰 CJS 快照）、#58（BIOME_PROFILES 类型守卫）未落地                                  |
| 方块 id   | main 的春风 8 花卉占 **190~197**；PR 的极寒冰占 **190~192** → 重叠                                                                                      |
| 群系      | main 19 个；PR 追加 glacier 共 20 个（无重叠）                                                                                                          |
| 冲突面    | `git merge-tree` 报 6 个文本冲突：CHANGELOG.md / README.md / docs/TESTING.md / package.json / src/core/version.ts / src/main.ts                         |
| 快照      | main 的 verify 仍含 `test:snapshot`；46 个 `-check.cjs` 在库                                                                                            |
| CI 链缺口 | `verify.yml` 的 7 阶段缺 `test:litter` / `test:ids` / `test:wind` / `test:bee` / `test:options-closure` / `test:gen-hash`（与 `npm run verify` 不一致） |
| 本地环境  | Node 侧可跑（typecheck 0 error）；arm64 沙箱无可用 Chromium，浏览器实景只能靠 CI                                                                        |

## 目标 / 非目标 / 反目标

- **目标**：PR #65 安全合入 main；10 个 issue 全部关闭；方块 id 无重叠且 main 旧档 `edits` 差分有效；
  `check:version` / `typecheck` / `verify:node` / CI `verify` 全绿；版本口径三处一致；CI 链与本地 verify 对齐。
- **非目标**：不新增玩法 / 方块 / 群系；不升级依赖；不改插件 API 版本；不重写测试断言语义；
  不为未发布的 PR 分支测试存档做迁移。
- **反目标（宁可失败也不做）**：
  - 用"改断言阈值"掩盖移动端预载的真实回归；
  - 把 WIP / 未跑绿的代码直接推上 main（RUNBOOK 铁律）；
  - 多个 PR 排队批量合入；
  - 删除或改写 `.atomcode/memory.md` 的用户未提交内容；
  - 重写 `feat/cold-wave` 已被其他分支引用的历史。

## 已定决策（用户回答）

| 决策点   | 结论                           | 对实施的影响                                                                                                                                                                                |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 版本口径 | **寒潮另起 `1.6.1-alpha.2`**   | 保留 main CHANGELOG 的 `[1.6.1-alpha.1] 愿春风永续`；新增 `[1.6.1-alpha.2] 极寒寒潮` 章节；`version.ts` / `package.json` / README 统一 `1.6.1-alpha.2`；本轮多一次 tag + prerelease Release |
| CI 预载  | **先定位再决定，禁止放宽阈值** | 先查 `initialLoad` / `residentCount` 语义与春风新增内容开销；若真回归则改预载逻辑或等待条件，不碰阈值                                                                                       |
| 旧档兼容 | **只保 main 旧档**             | 190~192 仅存在于未发布的 PR 测试存档，不做迁移 / 兜底；直接改号并同步断言                                                                                                                   |
| #54 范围 | **本轮全做**                   | 46 个 CJS 分批迁 Vitest，最后删除快照机制，10 个 issue 全部关闭                                                                                                                             |
| 分支操作 | **merge commit，不重写历史**   | `origin/main` 用 merge 合进 `feat/cold-wave`，普通 push 更新 PR #65（不 force-push）；`coldwave-src` / `release/cold-wave` 引用保持不变                                                     |

## 关键约束（来自 AGENTS.md / docs）

1. 方块 id 只追加，`Uint8Array` 上限 255；新内置方块必须从当前最大 id +1 起。
2. 版本唯一来源 `src/core/version.ts`；版本 bump 与断言同步必须在同一 commit。
3. 一次只合一个 PR；合完立即在 main 跑全量 verify，绿了才开始下一个。
4. 每个 tag 必须配 GitHub Release；迭代版标记 prerelease，`RELEASE` 保持 `v1`。
5. 图集 tile 只追加，既有索引不变。
6. 数据 / 渲染解耦与 Worker 快照契约不能破坏。
7. 快照脚本与 `test/logic/`、`test/terrain-logic/` 是生成物，不手改、不提交。

## 顺序取舍（Approaches）

### A. 单线收口：先整合 PR #65 → 关 issue → 最后淘汰快照（推荐，已选）

把 PR #65 当作唯一阻塞主线，先把 `origin/main` merge 进 `feat/cold-wave`，在一次 merge commit 里
解决冲突与 id 重编号，跑绿后合入；随后关闭已落地的 8 个 issue、补 #58 守卫并关闭；#54 涉及 46 个
CJS 检查，放到最后分批迁移。

- 收益：唯一开放 PR 最早解锁，id 撞车不再随 main 演进而恶化；#54 在树稳定后再做大改造。
- 代价：冲突集中在一次 merge commit，需同时处理版本、文档、id、接线、CI 链五类问题。

### B. 先清场再整合

在 main 上先做 #58 / #54，再 merge 进 PR 分支。#54 会删掉快照脚本 entries，正好消掉冲突面。
代价：#54 是 46 个检查的大迁移，PR #65 要等很久，期间继续落后 main。已否决。

### C. 拆成多个并行 PR

按工作组分 PR：cold-wave 整合、#58 守卫、#54 分批迁移、CI 链补齐、预载定位。
收益是每个 PR 小且独立；代价是合并次数与分支协调成本高，且 cold-wave 的冲突解决拆不开。已否决。

## 实施阶段（供后续计划拆分）

### 阶段 0 · 基线与现场保护

- 保留 `.atomcode/memory.md` 的未提交改动，不 add / 不 stash / 不覆盖。
- 在 `origin/main` 与 `feat/cold-wave` 两侧各跑一次 `check:version` + `typecheck`，记录基线。
- 用 `git merge-tree --write-tree origin/main HEAD` 固化冲突清单；确认 `test:ids` 与 CI 链缺口。

### 阶段 1 · PR #65 整合（关键路径）

1. 在独立 worktree / 任务分支把 `origin/main` **merge** 进 `feat/cold-wave`（不 rebase、不 force-push）。
   冲突解决与 id 重编号放在同一个 merge commit；普通 push 更新 PR #65。
2. 解决 6 个文本冲突：
   - CHANGELOG：保留 `[1.6.1-alpha.1] 愿春风永续`，在其**上方**新增 `[1.6.1-alpha.2] 极寒寒潮` 章节（基准 beta.5）；
   - README / docs/TESTING.md：以 main 口径为底，叠加寒潮增量；
   - package.json：以 main 的 verify 链为底追加 `test:cold-wave`，保留 main 独有的
     `check:tasks` / `check:docs` / `test:ids` / `test:wind` / `test:bee` / `test:options-closure` / `test:gen-hash`；
   - `src/core/version.ts`：最终 `1.6.1-alpha.2`；
   - `src/main.ts`：春风与寒潮初始化接线合并。
3. **id 重编号**：`frost_ice` 190→198、`packed_ice` 191→199、`blue_ice` 192→200。
   同 commit 同步：`src/world/blocks.ts`、`src/gfx/atlas.ts` painter 顺序（仍只追加）、
   `src/world/generator.ts` glacier 方块引用、`test/terrain-system-check.cjs`、
   **`test/block-id-budget-check.cjs`（内置最大 id 200、预留 201~239、剩余预算 55）**、
   `docs/TESTING.md`（下一个内置从 **201** 起）、`AGENTS.md`、README、PR #65 正文。
   验收：198~200 不与 190~197 重叠；内置方块总数 172、最大 id 200；群系 20。
4. 交叉验证：春风（风场 / 蜜蜂 / 8 花卉）与寒潮（天气 / HUD / 设置 / 事件）在
   `main.ts`、`weatherSystem.ts`、`GameEvents.ts`、`RuntimeDiagnostics.ts` 的接线同时生效。
5. **CI 链对齐**：在 `.github/workflows/verify.yml` 补跑 `test:litter` / `test:ids` / `test:wind` /
   `test:bee` / `test:options-closure` / `test:gen-hash`，使 CI 与 `npm run verify` 一致，
   否则 id 预算守卫在 CI 里不执行。
6. **预载定位**：查 `startupRadius=2` 与 `residentCount=57` 的成因（`initialLoad` 半径、
   halo / 驻留计数、春风新增贴图与粒子开销）。若为抖动则多次重跑确认；若为真回归则改
   `initialLoad` / 驻留策略或测试等待条件，**禁止放宽 `<49` 阈值**。
7. 跑 `check:version` → `typecheck` → `test:snapshot` → `verify:node`；浏览器实景组由 CI 覆盖。
8. 等 CI 全绿，按 RUNBOOK 一次只合一个 PR 合入 main；合完立即在 main 跑全量 verify。

### 阶段 2 · Issue 收口

- 逐个核验并关闭 #52 / #53 / #55 / #56 / #57 / #59 / #60 / #61（引用落地 commit）。
- #58：`BiomeProfile` 已声明必填字段；补"故意删字段 → typecheck 报错"的负向守卫测试，确认后关闭；
  若发现字段仍可漏，则在 `generator.ts` 收紧类型。
- #54 保持开放，进入阶段 3。

### 阶段 3 · #54 淘汰 CJS 快照（最大块，分批）

- 盘点 46 个 `-check.cjs`，标记依赖快照的组与迁移顺序。
- 分批迁移到 Vitest（直吃 src TS），每批后 `verify` 全绿：
  批 1 light / mesher / section；批 2 services / diagnostics / weather；
  批 3 edits / retention / terrain-system / structure / photo / feel / botany / plant-energy /
  crossbreed / botany-rules / litter / crafting / equipment / hooks / smelting 等。
- 全部迁完后：删除 `scripts/build-test-snapshot.mjs`、从 `verify` / `verify:node` / CI 移除
  `test:snapshot`、删除 `test/logic/` 与 `test/terrain-logic/`、`docs/TESTING.md` 与
  `scripts/test-suites.mjs` 同步；关闭 #54（10 个 issue 全关）。

### 阶段 4 · 收尾

- main 上 `npm run verify` 全绿；为 `1.6.1-alpha.2` 建 tag + prerelease Release
  （用户已确认寒潮另起版本号，含一次 Release）。
- 检查工作区只剩用户原有的 `.atomcode/memory.md` 改动。

## 风险与缓释

| 风险                      | 缓释                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| id 重编号漏改导致旧档错位 | `test:terrain-system` / `test:ids` 断言 198~200 与 190~197 并存；图集 painter 顺序检查；CI 补跑 `test:ids` |
| 春风 × 寒潮接线漏合       | merge 后逐文件对照两侧 diff；main.ts 冲突手工合并后再跑浏览器实景                                          |
| CI 移动端预载抖动是真回归 | 先定位 `residentCount` / `initialLoad` 语义，再决定是否改预载策略；同 commit 多次重跑，禁止改阈值          |
| #54 迁移导致覆盖缩水      | 每批前后断言数对齐，禁止偷改语义；以 `verify` 全绿为准                                                     |
| 未提交用户文件被误伤      | 全程用独立 worktree / 任务分支；提交前 `git status` 检查                                                   |
| 重写历史影响其他分支      | 采用 merge commit + 普通 push，不 force-push；`coldwave-src` / `release/cold-wave` 引用不动                |

## 留待计划阶段决定（builder 可自定）

- worktree / 任务分支命名；`merge-tree` 取证命令；#58 补守卫测试还是收紧类型；
  #54 分批粒度与是否引入临时兼容层；CI 重跑次数；文档与 PR 正文措辞。
