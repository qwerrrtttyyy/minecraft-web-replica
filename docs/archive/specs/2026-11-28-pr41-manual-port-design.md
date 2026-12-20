# PR #41 手工移植设计

> **归档件 · 历史设计规格**
> 状态：已实现或已被后续规格取代，仅作沿革参考。
> 现行规格见 [docs/specs/](../../specs/)、[docs/README.md](../../README.md) 与 [CHANGELOG.md](../../../CHANGELOG.md)。
> 本件引用的脚本名与数值反映编写当时，可能已随 #54 快照迁移等内容更新变化。

日期：2026-11-28
作者：AI（与所有者 qwerrrtttyyy 确认）

## 意图与原因

PR #41（`perf/section-meshing`，单提交 `2d40a74`）是一批"全面的代码质量/性能优化"：
门禁修复（删冲突锁文件与 ESLint、统一 Biome、`file://` manifest CORS、Vitest 提速）、
主线程每帧热点消除（QualityGovernor 环形缓冲、诊断缓存、去实体数组拷贝、自愈降频）、
16³ section 网格化（单格重网格 -61%、快照 -78%、快照池化）。

该 PR 从旧基线 `1471ebd` 分叉，当前 main（`129201f`）已合入 #38/#39/#40，
直接 merge 会产生 12 个冲突文件。所有者要求**手工移植**：把 PR 的改动逐文件落到当前 main，
保留双方功能，最终 `verify` 全绿。

## 目标 / 非目标 / 反目标

- 目标：PR #41 的全部优化收益落在当前 main 上；`npm run verify` 与 CI 全绿；main 既有功能零回退。
- 非目标：不重做 PR 已做的优化；不改版本号（除非门禁要求）；不在本次扩大优化范围。
- 反目标：用"删除一侧改动"的方式粗暴解冲突；跳过验证就宣称完成。

## 约束（项目硬规则）

1. 一次只合一个 PR、绿了再下一个：基线 main 必须先全绿。
2. 方块 id / 图集 tile 只追加；地形阶段顺序是契约。
3. 数据/渲染解耦：Worker 侧不 import three / World / TextureAtlas。
4. Worker 配置失效、快照三缓冲契约、输入状态机、插件生命周期、存档竞态规则保持。
5. 画面类改动需受控实验：PR 41 自身已带实验与判据（`test:section`、`test:mesher`、`meshStats` 新口径），移植时原样保留，不另起渲染实验。
6. 大二进制不入库。
7. 隔离工作区：在独立 worktree 操作，不污染 main 工作区。

## 方案（Approaches）

- **A. merge + 手工解冲突（推荐）**：在 worktree 从当前 main 开分支，`git merge --no-commit origin/perf/section-meshing`，
  逐文件解 12 个冲突；PR 是单提交，等价于把整批改动叠加到 main。优点：保留完整文件历史与非冲突区的自动合并；
  缺点：冲突需要逐处判断。
- **B. cherry-pick 单提交**：`git cherry-pick 2d40a74`，再解同样冲突。与 A 实质相同，但缺少 merge 的父关系语义，
  不利于保留"PR 合入"的溯源。
- **C. 纯文件级 patch 移植**：按 PR diff 逐 hunk 手工 `edit`。控制力最强但 206 文件/16k 行易漏，
  且会丢失自动合并的红利。

选 A：PR 是单提交，merge 的冲突集合就是需要人工判断的最小集合，其余文件由 git 自动合并。

## 移植执行口径（已定部分）

冲突文件按功能域分组处理，**两边功能都保留**：

| 组        | 文件                                                                             | 处理原则                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 门禁/脚本 | `package.json`、`test/options-check.mjs`、`test/survival-smoke.mjs`              | 合并 verify 脚本：保留 main 的 `node test/3d-experiments-check.cjs`、`test:photo`，加入 PR 的 `npm run check`、`test:section`；删 pnpm-lock/ESLint 以 PR 为准 |
| 文档      | `AGENTS.md`、`README.md`、`docs/TESTING.md`                                      | 保留 main 的去历史化与摄影/新测试口径，叠加 PR 的 section/门禁/实验说明；版本口径以 `version.ts` 为准                                                         |
| 输入/UI   | `src/input/input.ts`、`src/input/touch.ts`、`src/ui/hud.ts`、`src/ui/styles.css` | 保留 main 的移动端/摄影/旋转引导，叠加 PR 的缓存与输入改动                                                                                                    |
| 核心渲染  | `src/main.ts`、`src/world/chunkManager.ts`                                       | 最复杂：保留 main 的 `chunkRetention`/`lightPacking`/`photo`/`vanilla-ui`，叠加 PR 的 section 调度、诊断缓存、热点消除；`meshStats` 换 PR 新口径              |
| 主题      | 摄影模式（main）与 section 网格化（PR）互操作                                    | 冻结/探针逻辑保留；section key 下的 `chunk:meshed` "每列一次"语义以 PR 为准                                                                                   |

非冲突文件分两类：

- PR 单侧改动：抽查 `src/world/{world,light,mesher,meshSource,snapshotSource}.ts`、
  `core/types.ts`、`mesh.worker.ts`、`qualityGovernor.ts`、`index.html`、`biome.json`、`vitest.config.ts`。
- **双方都改但 git 自动合并成功（11 个，必须显式语义 review）**：
  `src/diagnostics/RuntimeDiagnostics.ts`、`src/core/options.ts`、`src/core/engine.ts`、
  `src/api/CraftAPI.ts`、`src/gfx/atlas.ts`、`src/world/generator.ts`、`src/input/keybindings.ts`、
  `test/diagnostics-check.cjs`、`scripts/build-test-snapshot.mjs`、`CHANGELOG.md`、`docs/EXPERIMENTS.md`。
  这些文件不能只信自动合并——#38/#39/#40 的诊断项、选项、快照入口可能被静默破坏。
  逐文件比对三方（base/ours/theirs）改动并针对性跑对应测试。

**Builder check 后的四项决议**：

1. 上述 11 个文件加显式语义 review + 针对性验证（已写入计划）。
2. 当前 main `npm run check` 本来有 4 处违规（`test/weather-check.cjs` ×2、
   `test/wasm-install-decision-check.cjs`、`vite.config.ts`）。顺手修掉，使 `check` 成为真实门禁；
   PR 的 `biome.json` 语义不变。这算"全绿"的必要代价，不扩大功能范围。
3. 快照契约按**语义**保留（三缓冲 + 角点光 + mask key），AGENTS.md 的字面 `18×80×18`
   改写为 18 层 section 快照；PR 的 -78% 收益必须保住。确认 `test:mesher` 全列快照在新
   `meshStats` 口径下仍有效。
4. 不推 worktree 分支到 origin。全绿以本地完整 `npm run verify`（含 xvfb 浏览器实景）为准；
   CI 证据用 PR 41 已有 SUCCESS + 本地全量。推送/合并等所有者明确指令。

## 验证计划

1. 基线：在 main 跑 `npm run verify:node`（含 lint/typecheck/build/全部逻辑测试）确认干净。
2. 移植后：在 worktree 跑 `npm run verify:node` → 全绿。
3. 全量：`npm run verify`（浏览器实景 + 视觉回归；无 GPU 用 xvfb + `MC_HEADLESS=0 MC_GL=desktop`）。
4. 不推分支；CI 证据取 PR 41 已有 SUCCESS + 本地全量 verify。合并后由 CI 自然验收。
5. 判据：所有命令 exit 0、无新增 warning、12 个冲突文件与 11 个双方改动文件功能抽检通过。

## 交付物

- worktree 分支上的完整移植提交（含全部优化与冲突解决）。
- 冲突解决记录（每个文件保留什么、取舍原因），随提交 message 或 docs 记录。
- 全绿证据：本地 `verify:node` / `verify` 输出与 CI 结果。

## 留给执行者（builder）的判断

- 每个冲突的逐处取舍（按上表原则，遇到边界情况记录并回报一次）。
- 是否把移植结果直接落到 main 分支还是保留为待合并分支（默认：worktree 分支，交付后再按用户指令合并）。
