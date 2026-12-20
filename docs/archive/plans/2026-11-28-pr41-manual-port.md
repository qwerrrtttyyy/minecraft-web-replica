# PR #41 手工移植 Implementation Plan

> **归档件 · 历史执行计划**
> 状态：已完成或已被后续方案取代，仅作沿革参考。
> 现行口径见 [docs/README.md](../../README.md)、规则集[docs/agent/rules/](../../agent/rules/README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 PR #41 的全部优化（门禁修复、每帧热点消除、16³ section 网格化）手工移植到当前 main，逐文件解 12 个冲突并保留 #38/#39/#40 的既有功能，最终本地 `npm run verify` 全绿。

**Architecture:** 在独立 git worktree 中从当前 main 开分支；先用单独提交修掉 main 预存的 4 处 `npm run check` 违规；再 `git merge --no-commit origin/perf/section-meshing` 引入单提交 `2d40a74` 的改动，按功能域逐文件解冲突（双方功能都保留），并对 11 个"双方都改但自动合并"的文件做语义 review；最后全量验证并交付分支。

**Tech Stack:** TypeScript 5.6 / three.js 0.170 / Vite 6.4 / Biome 2.6 / Vitest 5.1 / git worktree

**Spec:** `docs/archive/specs/2026-11-28-pr41-manual-port-design.md`

## Global Constraints

- 一次只合一个 PR、绿了再下一个：基线 main 必须先全绿。
- 版本双轨单一来源 `src/core/version.ts`；本次不改版本号。
- 方块 id / 图集 tile 只追加；地形阶段顺序 `TERRAIN_STAGES` 是契约。
- 数据/渲染解耦：Worker 侧不 import three / World / TextureAtlas。
- 快照契约按**语义**保留：三缓冲 `data/sky/block` + 角点光 + mask key 含光照位；尺寸从 `18×80×18` 改为 18 层 section，AGENTS.md 同步改写。
- `chunk:meshed` 保持"每列一次"语义；`meshStats` 换 PR 的驻留几何口径。
- 输入状态机：暂停/死亡/返回标题 `input.reset()`，`keyup` 无条件处理。
- 存档竞态：`dirtyVersion + saveSeq` 保持。
- 不推分支到 origin；全绿以本地完整 `verify`（含 xvfb 浏览器实景）为准。
- 大二进制不入库；`test/logic/`、`test/terrain-logic/`、`dist/`、`test/artifacts/` 不手改、不提交。

## Review Focus

- **16 层 + halo 的 section 快照 vs 旧 18×80×18 全列快照**：`SnapshotMeshSource` 必须按 `y0` 正确映射行号；测试 `test:section`（新增）+ `test:mesher`（全列快照逐字节一致）。
- **`chunk:meshed` 插件契约**：分段后不得发 5 次，须保持每列一次；测试 `test:section` + `test:plugin-v2`。
- **`meshStats` 新口径与诊断预算**：驻留几何统计不得误报 Greedy 失效；测试 `test:diagnostics` + `test:perf`。
- **摄影模式冻结/探针与 section 调度共存**：冻结时 `chunks.waterTime`/`sky.localTime` 归零仍成立；测试 `test:photo`。
- **移动端触控/光照打包与 PR 输入改动共存**：#38 的 `lightPacking`/旋转引导不被 PR 覆盖；测试 `test:mobile` + `test:light`。

---

### Task 1: 建立隔离工作区并确认基线

**Files:** 无（仅 worktree）

- [ ] **Step 1: 读取基线验证结果**

确认后台 `verify:node` 日志 `/tmp/opencode/baseline-verify-node.log` 末尾 `EXIT=0`；若为 0，记录"基线绿"。若非 0，先在 main 修到绿再继续（不允许带病移植）。

- [ ] **Step 2: 创建 worktree**

用 `superpowers:using-git-worktrees` 技能创建名为 `pr41-manual-port` 的 worktree，基于当前 main。确认 worktree 工作区干净、`git status` 无未跟踪改动。

- [ ] **Step 3: 记录基线门禁违规**

在 worktree 运行 `npm run check`，把 4 处违规（`test/weather-check.cjs` ×2、`test/wasm-install-decision-check.cjs`、`vite.config.ts`）的完整输出存入 `/tmp/opencode/baseline-check.log`。

### Task 2: 修复 main 预存的 `npm run check` 违规

**Files:**

- Modify: `test/weather-check.cjs`、`test/wasm-install-decision-check.cjs`、`vite.config.ts`

**Interfaces:** 无外部依赖；`npm run check` 是后续任务的门禁。

- [ ] **Step 1: 复现失败**

Run: `npm run check`
Expected: EXIT=1，恰好 4 处违规（与 Task 1 日志一致）。

- [ ] **Step 2: 逐处修复**

按 Biome 报出的规则改名/补下划线前缀（未使用变量）或调整写法；只做让 lint 通过的最小改动，不改测试断言语义。其中 `test/wasm-install-decision-check.cjs` 的解构 `for (const [x, y, z] of ...)` 中 `z` 未用，改为 `_z`。

- [ ] **Step 3: 验证**

Run: `npm run check`
Expected: EXIT=0，0 error / 0 warning。

- [ ] **Step 4: 提交**

```bash
git add test/weather-check.cjs test/wasm-install-decision-check.cjs vite.config.ts
git commit -m "chore(lint): clear pre-existing biome check violations"
```

### Task 3: 引入 PR #41 改动并解门禁/脚本冲突

**Files:**

- Modify: `package.json`、`test/options-check.mjs`、`test/survival-smoke.mjs`
- Delete: `pnpm-lock.yaml`、`eslint.config.mjs`

**Interfaces:** 后续所有任务在"merge 进行中"状态下工作。

- [ ] **Step 1: 发起合并**

在 worktree 运行 `git merge --no-commit --no-ff origin/perf/section-meshing`。确认输出含 12 个冲突文件；不要 `git commit`。

- [ ] **Step 2: 解 `package.json` 冲突**

合并 `verify` / `verify:node`：保留 main 侧的 `node test/3d-experiments-check.cjs` 与 `test:photo`，加入 PR 侧的 `npm run check` 与 `test:section`；保留 `verifyNode` 别名（若 PR 侧有）。devDependencies 以删 ESLint 后的 PR 侧为准。确认 `test:section`、`build:web` 脚本存在。

- [ ] **Step 3: 解测试脚本冲突**

`test/options-check.mjs`、`test/survival-smoke.mjs`：保留 main 的摄影/3D 实验相关断言，叠加 PR 的 section/门禁相关改动；两边都改的行取功能并集。

- [ ] **Step 4: 验证脚本层**

Run: `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"` 与 `npm run check:version`
Expected: JSON 合法、版本校验通过。

- [ ] **Step 5: 暂存**

`git add package.json test/options-check.mjs test/survival-smoke.mjs pnpm-lock.yaml eslint.config.mjs`（删除用 `git add -u`）。

> 注：merge 进行中不能逐任务提交；Task 3–7 的产出在 Task 8 一次性作为合并提交。验证闸门仍逐任务执行。

### Task 4: 解文档冲突并改写快照契约硬规则

**Files:** `AGENTS.md`、`README.md`、`docs/TESTING.md`

- [ ] **Step 1: 解文档冲突**

保留 main 的 README 去历史化与摄影/新测试口径，叠加 PR 的 section 调度、门禁修复、`build:web`、`docs/releases.md` 说明；版本口径以 `src/core/version.ts` 为唯一来源，不引入硬编码版本字面量。

- [ ] **Step 2: 改写快照硬规则**

在 `AGENTS.md` 与 `docs/PROJECT-EXPERIENCE.md`（若同处出现）把字面 `18×80×18` 改为"18 层 section（16 层 + 上下 halo），带 `y0`"；保留三缓冲、角点光、mask key 含光照位的语义描述。确认 `SnapshotMeshSource` 同时兼容旧 80/82 行布局。

- [ ] **Step 3: 验证文档口径**

Run: `grep -n "18×80×18" AGENTS.md docs/PROJECT-EXPERIENCE.md`
Expected: 无旧字面量残留（或仅出现在"历史/旧快照兼容"语境中并有说明）。

- [ ] **Step 4: 暂存** `git add AGENTS.md README.md docs/TESTING.md docs/PROJECT-EXPERIENCE.md`

### Task 5: 解输入/UI 冲突

**Files:** `src/input/input.ts`、`src/input/touch.ts`、`src/ui/hud.ts`、`src/ui/styles.css`

- [ ] **Step 1: 逐文件解冲突**

保留 main 侧的移动端旋转引导、摄影模式 UI、vanilla-ui 样式与 `keyup` 无条件处理、暂停/死亡 `input.reset()`；叠加 PR 侧的诊断缓存、输入热点消除与样式改动。两边都有的函数取功能并集，不丢任一侧行为。

- [ ] **Step 2: 类型检查**

Run: `npm run typecheck`
Expected: EXIT=0（此阶段可能因其他任务未完成而失败；若失败仅记录属于本文件的错误，不得在此阶段修别的文件）。

- [ ] **Step 3: 暂存** `git add src/input/input.ts src/input/touch.ts src/ui/hud.ts src/ui/styles.css`

### Task 6: 解核心渲染冲突（main.ts / chunkManager.ts）

**Files:** `src/main.ts`、`src/world/chunkManager.ts`

**Interfaces:** 依赖 Task 5 的输入/UI 结果；产出供 Task 7 的语义 review 使用。

- [ ] **Step 1: 解 `src/world/chunkManager.ts` 冲突**

imports：同时保留 main 的 `selectEvictions`/`lightPacking`/`packedLightingOption` 与 PR 的 `installTiledAtlas`/`createWorkerPool`/`World`。shader 注入：保留 main 的 packed/unpacked 双路径 `injectLight`，叠加 PR 的 section 相关 uniform 与调度。网格表/在途表/脏集合改为 PR 的 section key；派发配额 18/8/6；`chunk:meshed` 每列一次。

- [ ] **Step 2: 解 `src/main.ts` 冲突**

imports：保留 main 的 `PhotoMode`/`photoFrames`/`BuiltinDeps`/`DiagnosticsRunner` 与 main 的模块拆分顺序，叠加 PR 的重排与新增导入。`initialLoad` 等调用点：保留 main 的 hud 进度回调与摄影启动参数，叠加 PR 的 section 初始化。`meshStats` 换 PR 驻留口径；诊断/植物统计 1s 缓存；篮球/TNT 倒序原地遍历保留。

- [ ] **Step 3: 本文件定向验证**

Run: `npm run typecheck`
Expected: EXIT=0。若报其他未解冲突文件错误，记录但不跨任务修改。

- [ ] **Step 4: 暂存** `git add src/main.ts src/world/chunkManager.ts`

### Task 7: 11 个"双方都改但自动合并"文件的语义 review

**Files:**

- `src/diagnostics/RuntimeDiagnostics.ts`、`src/core/options.ts`、`src/core/engine.ts`、`src/api/CraftAPI.ts`、`src/gfx/atlas.ts`、`src/world/generator.ts`、`src/input/keybindings.ts`、`test/diagnostics-check.cjs`、`scripts/build-test-snapshot.mjs`、`CHANGELOG.md`、`docs/EXPERIMENTS.md`

- [ ] **Step 1: 三方比对**

对每个文件用 `git diff <base>..HEAD -- <file>` 与 `git diff <base>..origin/perf/section-meshing -- <file>` 列出双方改动，确认自动合并结果保留了两边的语义（重点：诊断检查项、选项字段、快照 entries、图集 painter 顺序、生成器阶段顺序）。

- [ ] **Step 2: 修正被静默覆盖的改动**

若发现任一侧改动丢失，在对应文件手工补回；图集 painter 必须追加在既有之后，方块 id 只追加。

- [ ] **Step 3: 定向验证**

Run: `npm run test:snapshot && npm run test:diagnostics && npm run test:options && npm run test:mesher && npm run test:terrain-system`
Expected: 全部 EXIT=0；`test:mesher` 的全列快照逐字节一致。

- [ ] **Step 4: 暂存** `git add -u`

### Task 8: 全量验证、提交与交付

**Files:** 无（验证与提交）

- [ ] **Step 1: 逻辑全绿**

Run: `npm run verify:node`
Expected: EXIT=0，`check:version` / `check` / `typecheck` / `build` / 全部逻辑测试通过。

- [ ] **Step 2: 浏览器实景全绿**

Run: `xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 MC_GL=desktop npm run test:smoke` 以及 `npm run test:visual`
Expected: 全部 EXIT=0。若环境无 Chromium，记录阻塞并报告，不得假称全绿。

- [ ] **Step 3: 完成合并提交**

```bash
git commit -m "merge: port PR #41 perf/section-meshing onto current main

Manually resolved 12 conflicts, preserving #38/#39/#40 features
(retention/lightPacking, README de-historification, photo mode) while
applying PR #41 gate fixes, hotspot removals and 16³ section meshing."
```

- [ ] **Step 4: 交付报告**

向所有者报告：worktree 路径、分支名、提交 hash、冲突解决清单、全绿证据（命令与输出摘要）、未推分支的说明。等待所有者决定是否合回 main。

## Self-Review

- Spec coverage：设计文档的意图、目标/非目标、约束、方案 A、冲突处理表、Builder check 四项决议、验证计划、交付物均映射到 Task 1–8。无缺口。
- Step scan：每步是单一动作且有可检查输出；Task 3–7 因 git merge 状态不逐任务提交已在 Task 3 注明理由，验证闸门仍逐步执行。
- Type consistency：`meshStats`、`chunk:meshed`、`SnapshotMeshSource`、`test:section`、`injectLight` 等命名与 PR #41 及项目现有代码一致。
- Review Focus：五类风险分别由 Task 6（快照/诊断/摄影）、Task 7（snapshot 兼容）、Task 5（移动端）覆盖，测试命令在 Task 7–8 明确。
- Proportion：计划长于设计文档，但主要来自逐文件冲突处理清单与验证命令，非代码转录。
