# 集成剩余全部分支工作 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 5 股未进入主线的远程工作逐提交接入新集成分支，验证全绿后开 PR 取代 #99。

**Architecture:** 以最新 `origin/main` 为基线建分支，按依赖顺序 cherry-pick 15 个提交；公共文件以主线为底、只搬新增能力；每步 typecheck、每股跑对应测试，最后统一版本并跑全量 verify。

**Tech Stack:** TypeScript + three.js、Vitest、Node 脚本（verify 清单驱动）、git cherry-pick、gh CLI。

**Spec:** `docs/superpowers/specs/2026-12-12-integrate-all-remaining-design.md`（设计文档在旧分支 `integrate/open-prs-20261206` 的提交 `391c555`，不在集成分支上）

## Global Constraints

- 基线：`origin/main` 当前 `87b8c01`（fetch 后取最新）；集成分支名 `integrate/all-remaining-20261212`。
- 最终 `src/core/version.ts` 的 `VERSION = '1.7.0'`、`RELEASE = 'v1'`；`package.json` / README / CHANGELOG 三处一致。
- 方块 id 只追加、必须在 1..65535；不重排、不改号；图集既有 tile 索引不动。
- `WORLD_HEIGHT = 256` 必须连同存档边界 / 光照 BFS / 快照 y 范围 / 联机坐标配套修改，不允许只改常量。
- 版本单一来源、地形规则进 `BIOME_PROFILES`、合成规则进 `CRAFTING_RECIPES`、Worker 纯数据依赖、快照三缓冲与 16³ section 布局、插件生命周期、存档竞态、Worker 池整体回退等硬规则不得退化（详见 `docs/PROJECT-EXPERIENCE.md`）。
- 所有纯逻辑测试由 Vitest 直吃 `src` TS；新测试套件必须登记到 `scripts/test-suites.mjs`。
- 不 force-push、不直接推 `main`、不删远程分支、不用 `git clean`。

## Review Focus

- 旧分支把主线新代码覆盖（#97 `terrainTypes.ts` 拆分、#98 接线修复）：每处冲突以主线为底；用 `npm run verify:check` 与 `npm run test:vitest` 中 `test/scheduler-wiring.test.ts` 钉住（Task 2/7）。
- `WORLD_HEIGHT = 256` 配套不一致导致存档 / section / 光照越界：用 `npm run typecheck`、`npx vitest run test/section.test.ts test/save-v3-palette.test.ts test/light.test.ts` 钉住（Task 5）。
- 方块 / 插件 id 冲突或重编号破坏旧存档：用 `npm run test:ids`、`npm run test:terrain-system` 钉住（Task 5/7）。
- 行星世界与大陆群系在同一 `generator.ts` / `world.ts` 互相覆盖：两股都接入后同时跑 `npx vitest run test/planet.test.ts test/continent.test.ts`，且 `main.ts` 中两股入口都在（Task 6）。
- 版本 / 文档漂移（三处版本不一致、verify 清单漏登记）：`npm run check:version` 与 `npm run verify:check` 钉住（Task 3/7）。

---

### Task 1: 准备工作区与集成分支

**Files:**

- Backup: `/tmp/opencode/integration-backup-20261212/`（两个过时 sway 文件的备份）
- Remove: `src/plugins/builtin/botanySway.ts`、`test/sway-plants.test.ts`（过时副本，主线已有更新版）
- Create: 分支 `integrate/all-remaining-20261212`

**Interfaces:**

- Consumes: 已 fetch 的 `origin/main`（`87b8c01`）；用户已批准设计与「新 PR 取代 #99」。
- Produces: 干净工作区上的新分支，HEAD = `origin/main`。

- [ ] **Step 1: 备份过时 sway 文件并校验**

```bash
mkdir -p /tmp/opencode/integration-backup-20261212
cp src/plugins/builtin/botanySway.ts test/sway-plants.test.ts /tmp/opencode/integration-backup-20261212/
cmp src/plugins/builtin/botanySway.ts /tmp/opencode/integration-backup-20261212/botanySway.ts
cmp test/sway-plants.test.ts /tmp/opencode/integration-backup-20261212/sway-plants.test.ts
```

- [ ] **Step 2: 从工作区移除过时副本（仅这两个文件）**

```bash
rm src/plugins/builtin/botanySway.ts test/sway-plants.test.ts
```

- [ ] **Step 3: 建集成分支并带上规划文档**

```bash
git switch -c integrate/all-remaining-20261212 origin/main
git cherry-pick 391c555
git add docs/superpowers/plans/2026-12-12-integrate-all-remaining.md
git commit -m "docs(plan): 剩余分支集成实施计划"
```

（`391c555` 是设计文档提交；两个文档都放进集成分支，便于 PR 审阅追溯。）

- [ ] **Step 4: 确认状态**

Run: `git status --short --branch && git log -3 --oneline`
Expected: 分支基于 `87b8c01`，最上面两个提交是规划/设计文档；工作区无 sway 文件、无已删除的 tracked 文档（主线不含它们），只剩 `.commandcode/` 等既有未跟踪项。

### Task 2: 接入 #83 后续 docs 守卫（1 提交）

**Files:**

- Cherry-pick: `c4b06bf`
- Modify（冲突时）: `scripts/check-docs.mjs`、`src/world/generator.ts`、`src/world/terrainTypes.ts`

**Interfaces:**

- Consumes: Task 1 的干净集成分支（已含 #97 拆分与 #98 修复）。
- Produces: check-docs 的 BiomeId 真源分叉守卫，主线 terrainTypes 拆分不被回退。

- [ ] **Step 1: cherry-pick**

```bash
git cherry-pick c4b06bf
```

- [ ] **Step 2: 解冲突（若发生）**

以主线为底：保留 `terrainTypes.ts` 的拆分结构与 #98 的接线；只加入 `scripts/check-docs.mjs` 的分叉守卫和 `generator.ts` 的 BiomeId 引用修正。

- [ ] **Step 3: 验证并提交**

Run: `npm run typecheck && npm run verify:check`
Expected: 0 error；清单 / package.json / 测试文件一致性通过。
Commit: `git cherry-pick --continue`（若无需解冲突则 cherry-pick 已自带提交）。

### Task 3: 接入 API 治理与性能（5 提交）

**Files:**

- Cherry-pick（按顺序）: `d3c9e38`、`1403ec8`、`fa0639e`、`06b8e65`、`99fa712`
- Modify（冲突时）: `src/api/CraftAPI.ts`、`src/services/plugins/PluginService.ts`、`src/main.ts`、`src/core/version.ts`、`package.json`、`README.md`、`CHANGELOG.md`、`docs/ARCHITECTURE.md`、`docs/MOD-SYSTEM.md`、`scripts/test-suites.mjs`

**Interfaces:**

- Consumes: Task 2 的集成分支。
- Produces: API 治理/权限表、背包一键整理、性能改动；新增测试套件已在 verify 清单登记。

- [ ] **Step 1: 逐提交 cherry-pick**

```bash
git cherry-pick d3c9e38 1403ec8 fa0639e 06b8e65 99fa712
```

冲突时逐个解决后 `git cherry-pick --continue`；公共版本/文档文件保留主线内容，只补 API 工作新增的测试登记与变更说明。

- [ ] **Step 2: 核对接线**

`src/main.ts` 中 API 治理与背包整理的注册/注入必须存在；对照 #98 的「写了没接线」修复模式逐项检查。

- [ ] **Step 3: 验证**

Run: `npm run typecheck && npm run check:version && npm run verify:check && npm run test:permtable && npx vitest run test/inventory-sort.test.ts test/furnace.test.ts test/services.test.ts`
Expected: 全过；版本三处一致（此时允许仍是 1.6.7，最终版本在 Task 7 统一）。
Commit: cherry-pick 自带提交；额外修正用独立提交 `fix(api): resolve integration conflicts`。

### Task 4: 接入 Mod 分发层 P2（2 提交）

**Files:**

- Cherry-pick（按顺序）: `e540fe5`、`93fbcae`
- Create（来自分支）: `src/core/modManifest.ts`、`src/plugins/dataMod.ts`、`src/plugins/generated.ts`、`mods/demo/mod.json`、`scripts/check-mods.mjs`、`scripts/generate-mods.mjs`、`scripts/mod-schema.mjs`、`test/mods.test.ts`
- Modify（冲突时）: `src/main.ts`、`src/plugins/builtin/index.ts`、`package.json`、`docs/MOD-SYSTEM.md`、`docs/TESTING.md`、`scripts/test-suites.mjs`、`.github/workflows/verify.yml`

**Interfaces:**

- Consumes: Task 3 的集成分支。
- Produces: mod.json manifest 校验、构建期生成器、静态校验脚本、demo mod；verify 清单含 mods 套件。

- [ ] **Step 1: 逐提交 cherry-pick**

```bash
git cherry-pick e540fe5 93fbcae
```

- [ ] **Step 2: 解冲突并确认 id 不冲突**

mod 分配器起点与插件固定 id 不得与主线冲突；方块 id 只追加。冲突时以主线为底，只加 mod 新增逻辑。

- [ ] **Step 3: 验证**

Run: `npm run typecheck && node scripts/check-mods.mjs && npx vitest run test/mods.test.ts && npm run verify:check`
Expected: 全过；mods 套件已登记。
Commit: cherry-pick 自带提交；额外修正用独立提交 `fix(mods): resolve integration conflicts`。

### Task 5: 接入大陆主题（2 提交）

**Files:**

- Cherry-pick（按顺序）: `609b351`、`ecec248`
- Create（来自分支）: `src/world/altitude.ts`、`src/world/cold.ts`、`test/continent.test.ts`
- Modify（冲突时）: `src/core/types.ts`（`WORLD_HEIGHT = 256`）、`src/gfx/atlas.ts`、`src/world/generator.ts`、`src/world/world.ts`、`src/world/chunkManager.ts`、`src/world/light.ts`、`src/world/mesh.worker.ts`、`src/main.ts`、`src/entity/*`、`src/player/*`、`src/ai/behaviors.ts`、`src/diagnostics/RuntimeDiagnostics.ts`、`package.json`、`docs/*`、`scripts/test-suites.mjs`

**Interfaces:**

- Consumes: Task 4 的集成分支。
- Produces: 大陆群系/生物/物品图标；`WORLD_HEIGHT = 256` 且配套完整。

- [ ] **Step 1: 逐提交 cherry-pick**

```bash
git cherry-pick 609b351 ecec248
```

- [ ] **Step 2: 处理 WORLD_HEIGHT 配套**

除 `types.ts` 常量外，逐个核对存档边界、光照 BFS、网格快照 y 范围、联机坐标、测试断言；不允许只改常量。若某配套改动无法在本任务内安全收口，保留大陆提交并在最终 PR 正文列为待办，不静默丢弃。

- [ ] **Step 3: 图集与 id 检查**

`src/gfx/atlas.ts` 只在末尾追加 7 个 painter；`npm run test:ids && npm run test:terrain-system` 必须全过。

- [ ] **Step 4: 验证**

Run: `npm run typecheck && npx vitest run test/continent.test.ts test/section.test.ts test/save-v3-palette.test.ts test/light.test.ts`
Expected: 全过；`WORLD_HEIGHT` 相关断言一致。
Commit: cherry-pick 自带提交；额外修正用独立提交 `fix(continent): resolve integration conflicts`。

### Task 6: 接入行星式世界 PR #99（5 提交）

**Files:**

- Cherry-pick（按顺序）: `623a47d`、`4f4edaf`、`04ba967`、`1f49df7`、`cb5fbb4`
- Create（来自分支）: `src/world/planet.ts`、`test/planet.test.ts`
- Modify（冲突时）: `src/world/world.ts`、`src/world/generator.ts`、`src/world/soil.ts`、`src/world/chunkRetention.ts`、`src/world/light.ts`、`src/world/noise.ts`、`src/world/noiseMath.ts`、`src/main.ts`、`src/api/CraftAPI.ts`、`src/save/save.ts`、`src/services/replay/*`、`src/ui/hud.ts`、`src/ui/styles.css`、`test/multiplayer-session.test.ts`、`docs/TESTING.md`、`package.json`、`scripts/test-suites.mjs`

**Interfaces:**

- Consumes: Task 5 的集成分支（大陆群系已在）。
- Produces: 有限行星世界 / 双轴环游 / 纬度气候；与大陆内容共存于世界创建流程。

- [ ] **Step 1: 逐提交 cherry-pick**

```bash
git cherry-pick 623a47d 4f4edaf 04ba967 1f49df7 cb5fbb4
```

- [ ] **Step 2: 解世界生成冲突**

以主线为底叠加行星世界类型切换与大陆群系/生物；若世界创建入口冲突，采用行星分支的世界类型选择作为入口，大陆内容作为可生成内容层。`main.ts` 中两股入口都必须存在。

- [ ] **Step 3: 两股共存验证**

Run: `npm run typecheck && npx vitest run test/planet.test.ts test/continent.test.ts test/multiplayer-session.test.ts`
Expected: 全过；两股测试同时通过，无一方被覆盖。
Commit: cherry-pick 自带提交；额外修正用独立提交 `fix(planet): resolve integration conflicts`。

### Task 7: 统一版本 / 文档 / 全量验证

**Files:**

- Modify: `src/core/version.ts`、`package.json`、`README.md`、`CHANGELOG.md`、`docs/TESTING.md`、`scripts/test-suites.mjs`（如需补登记）

**Interfaces:**

- Consumes: Task 6 的集成分支（5 股全部接入）。
- Produces: 三处版本一致为 1.7.0；verify 全绿的可交付分支。

- [ ] **Step 1: 定版本与变更记录**

`VERSION = '1.7.0'`、`RELEASE = 'v1'`；`package.json` / README / CHANGELOG 同步；CHANGELOG 汇总 5 股来源与关键冲突决策。

- [ ] **Step 2: 全量验证**

Run: `npm run verify`
Expected: 7 个分组 100% PASS。Linux 无 GPU 环境按 AGENTS.md 用 xvfb 跑浏览器组：
`xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop node scripts/run-verify.mjs --group browser`

- [ ] **Step 3: 失败定位与修复**

按 `docs/PROJECT-EXPERIENCE.md` 与 `scripts/test-suites.mjs` 定位；每修一轮重跑失败分组，最后再跑一次完整 `npm run verify`。

- [ ] **Step 4: 提交**

```bash
git add src/core/version.ts package.json README.md CHANGELOG.md docs/TESTING.md scripts/test-suites.mjs
git commit -m "chore(release): 集成 1.7.0（全量验证通过）"
```

### Task 8: 推送分支并开 PR 取代 #99

**Files:** 无代码改动；`gh` CLI 与 PR 正文。

**Interfaces:**

- Consumes: Task 7 全绿的集成分支。
- Produces: 对 `main` 的新 PR；#99 仍开放，待新 PR 合并后关闭。

- [ ] **Step 1: push 分支**

```bash
git push -u origin integrate/all-remaining-20261212
```

- [ ] **Step 2: 开 PR**

```bash
gh pr create --base main --head integrate/all-remaining-20261212 --title "chore: 集成剩余全部分支（1.7.0）" --body "..."
```

PR 正文必须包含：5 股来源（含 SHA）、关键冲突决策（主线为底、WORLD_HEIGHT、版本 1.7.0）、`npm run verify` 结果、`Supersedes #99`。

- [ ] **Step 3: 保持 #99 开放，记录后续动作**

不立即关闭 #99；在最终汇报中写明「新 PR 合并后，在 #99 留言并关闭」。
