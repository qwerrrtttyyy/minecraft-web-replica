# 集成剩余全部分支工作 — 设计

日期：2026-12-12

## 意图与原因

仓库里大量功能分支已通过 PR #96（1.6.7 全量集成）及其后的 #97/#98 进入 `origin/main`，
但仍有一批未进入主线的工作散落在远程分支上，且彼此基于旧 `main`（0356661 之前）。
目标是把这些剩余工作合并为一条可验证的集成分支并开 PR，避免再次出现「写了没接线」（#98）
或旧分支直接覆盖主线新代码的情况。

## 目标

- 把 5 股剩余工作接入最新 `origin/main`（当前 `87b8c01`）：
  1. `feat/83-cleanup` 的后续提交 `c4b06bf`（check-docs BiomeId 真源分叉守卫；主体 #97 已在主线）
  2. `feat/api-governance-perf` 的 5 个提交（API 治理、熔炉/UI 性能、背包一键整理）
  3. `feat/mod-dispatch` 的 2 个提交（数据 mod manifest + 构建期生成器 + 静态校验 + demo mod）
  4. `feat/continent-1.7.0` 的 2 个提交（大陆生物/地貌、`WORLD_HEIGHT` 提升到 256、物品图标）
  5. `feat/planet-world-1.7.0` 的 5 个提交（PR #99，有限行星世界 / 双轴环游 / 纬度气候）
- 保持每笔工作的提交来源可追溯。
- 集成分支 `npm run typecheck` 与 `npm run verify` 全绿后，对 `main` 开 PR（不直接推主线）。

## 非目标

- 不把 `trae/agent-TzJ4hT` / `trae/agent-dBJfRB` 当作独立工作来源（它们是行星/大陆的近似重复稿）。
  注意 `trae/agent-dBJfRB` 的 tip 恰是 `609b351`（大陆提交本身），
  `feat/continent-1.7.0` 是在它之上加了 `ecec248`；因此 cherry-pick 清单仍包含 `609b351`，
  只是不额外从 trae 分支取内容。
- 不集成已合入的工作：`fix/latent-defects`（PR #98）、其余 CLOSED/MERGED 分支、
  当前本地分支 `integrate/open-prs-20261206` 上的 6 个沙漠 1.6.6 提交（已在主线 #96）。
- 不处理本地过时的 `src/plugins/builtin/botanySway.ts` / `test/sway-plants.test.ts`：
  主线已有更新版（植物 id 307~314、插件登记断言），本地版会把 id 回退到 281~288 且破坏测试；
  备份到 `/tmp/opencode/` 后从工作区移除，不提交。
- 不 force-push、不删除远程分支、不直接改 `origin/main`、不使用 `git clean`。

## 反目标（失败条件）

- 主线已有能力被旧分支版本覆盖（尤其 #97 的 `terrainTypes.ts` 拆分、#98 的接线修复）。
- 方块 id 改号或重排、图集 tile 索引漂移、存档格式被静默破坏。
- `WORLD_HEIGHT` 提升后，存档 / 光照 BFS / 网格快照 / 联机坐标出现未修复的上界不一致。
- 新功能「写了没接线」（类 #98）：测试写了但主组装根没有注册/注入。

## 约束（项目硬规则）

- 版本单一来源 `src/core/version.ts`；方块 id 只追加、必须在 1..65535；
  地形规则进 `BIOME_PROFILES`；合成规则进 `CRAFTING_RECIPES`；
  Worker 侧只依赖纯数据；快照三缓冲与 16³ section 布局；
  插件生命周期 / 存档竞态 / Worker 池整体回退等不变量不能退化。
- 所有纯逻辑测试由 Vitest 直吃 `src` TS；`scripts/test-suites.mjs` 是 verify 清单登记处。

## 方案（已选：逐提交 cherry-pick）

| 方案                          | 取舍                                              | 结论     |
| ----------------------------- | ------------------------------------------------- | -------- |
| 逐提交 cherry-pick            | 15 个提交逐个解冲突，来源可追溯、每步可 typecheck | **选用** |
| 按股 squash（`git apply -3`） | 冲突集中成 5 次，但丢失细粒度历史                 | 不用     |
| 逐支 rebase 后 merge          | 来源清晰，但冲突要重放两遍，旧版本/文档反复撞     | 不用     |

理由：这批分支的 merge-base 都很旧，整支 merge 会把旧文件版本带回主线；逐提交 cherry-pick
以主线为底，冲突面最小且可逐处判断。

## 实施细节（已定）

1. 从 `origin/main`（fetch 后的最新提交）新建分支 `integrate/all-remaining-20261212`；
   当前本地分支的 6 个已集成提交与未跟踪文件保持原样，不搬过来。
2. cherry-pick 顺序（早→晚）：
   `c4b06bf` → `d3c9e38` → `1403ec8` → `fa0639e` → `06b8e65` → `99fa712`
   → `e540fe5` → `93fbcae` → `609b351` → `ecec248`
   → `623a47d` → `4f4edaf` → `04ba967` → `1f49df7` → `cb5fbb4`。
3. 冲突解决总原则：**主线为底，只搬新增能力**。
   - `src/core/version.ts` / `package.json` / `README.md` / `CHANGELOG.md` /
     `docs/TESTING.md` / `scripts/test-suites.mjs` / `.github/workflows/verify.yml`：
     保留主线现状，只补各股真正新增的测试套件登记与对应变更说明；
     集成分支最终 `VERSION = '1.7.0'`、`RELEASE = 'v1'`（两股新工作都属 1.7.0 线）。
   - `src/main.ts` 与 `src/services/events/GameEvents.ts`：合并所有注册/注入/事件接线，
     逐项核对每支新增能力都能从组装根到达；参考 #98 的「写了没接线」修复模式。
   - `src/world/generator.ts` / `world.ts` / `terrainTypes.ts` / `planet.ts` / `altitude.ts` /
     `soil.ts`：以主线为底，叠加行星世界类型切换与大陆群系/生物；若世界创建流程冲突，
     采用行星分支的世界类型选择作为入口，大陆内容作为可生成内容层，不丢任何一方。
   - `src/core/types.ts` 的 `WORLD_HEIGHT = 256`：作为大陆工作的一部分保留，
     但必须同步检查存档边界、光照 BFS、快照 y 范围、联机坐标和测试断言；
     不能只改常量不改配套逻辑。
   - `src/gfx/atlas.ts`：只在既有 painter 表末尾追加大陆 7 个图标，既有 tile 索引不动。
   - `src/world/blocks.ts` / 插件固定 id / mod 分配器：id 只追加、不重编号、不冲突。
   - `test/*`：冲突时两方断言都保留；若同一套件的期望被版本改动带偏，以主线口径为准并补新断言。
4. 每完成一个提交（或一组同股提交）跑 `npm run typecheck`；全部完成后跑 `npm run verify`
   （无 GPU 环境按 AGENTS.md 的 xvfb 命令跑浏览器组）；失败时用
   `docs/PROJECT-EXPERIENCE.md` 与 `scripts/test-suites.mjs` 定位，修到全绿。
5. push 新分支并 `gh pr create --base main`，PR 正文列出 5 股来源、关键冲突决策、
   验证结果与版本号，并写明 `Supersedes #99`；不合并 PR，也不立即关闭 #99。
   待新 PR 合并后，在 #99 留言说明已由新 PR 覆盖并关闭 #99。

## 留给实施者的判断

- 逐处冲突的具体解法（按上面的总原则裁定，不必回来问）。
- 若在 cherry-pick 中发现某股工作依赖另一股的前置提交，可微调顺序并在 PR 正文说明。
- `WORLD_HEIGHT` 相关配套代码若发现无法在本次集成内安全收口，先保留大陆提交但标注
  PR 待办，不静默丢弃该文件改动。
