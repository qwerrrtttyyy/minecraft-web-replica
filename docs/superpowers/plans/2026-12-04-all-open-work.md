# 全部开放工作收口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 PR #65（极寒寒潮）安全合入 main，修正方块 id 撞车与版本口径，关闭全部 10 个开放 issue，并让本地 `verify` 与 CI 链全绿一致。

**Architecture:** 单线收口：先在 `feat/cold-wave` 上以 merge commit 吸收最新 main（不做 rebase、不 force-push），在合并提交内解决冲突并完成 id 重编号与版本 bump；随后关闭已落地 issue、补 #58 守卫；最后分批把 40 个依赖快照的 CJS 检查迁到 Vitest 并删除快照机制。所有合并遵循「一次只合一个 PR + 合完立即全量 verify」。

**Tech Stack:** TypeScript 5.6 + three.js 0.170（唯一运行时依赖）；Vitest 5 / tsgo / Biome 2 / Vite 6 单文件构建；Node CJS 快照（待淘汰）；GitHub Actions + Xvfb + Mesa llvmpipe 浏览器实景。

**Spec:** `docs/superpowers/specs/2026-12-04-all-open-work-design.md`

## Global Constraints

- 最终版本：`VERSION = '1.6.1-alpha.2'`，`RELEASE = 'v1'`；`package.json.version` 与 `README.md` 的「当前非正式版 / 当前正式版」两行必须一致。
- CHANGELOG 保留既有 `[1.6.1-alpha.1] 愿春风永续` 章节，在其上方新增 `[1.6.1-alpha.2] 极寒寒潮` 章节；不得改写历史版本条目。
- main 的插件花卉占用 **190~197**；极寒冰必须是 **198~200**（`frost_ice`=198 / `packed_ice`=199 / `blue_ice`=200）；内置方块总数 **172**、最大 id **200**、群系 **20**；198~239 为内置预留，240~255 紧急预留，剩余预算 **55**。
- 图集 painter 只在末尾追加，既有 tile 索引不变。
- 禁止放宽移动端预载断言阈值 `<49`；禁止用改断言掩盖回归。
- 只保 main 旧档兼容；PR 分支测试存档 190~192 不做迁移。
- 分支用 merge commit + 普通 push，不 rebase、不 force-push；`coldwave-src` / `release/cold-wave` 引用不动。
- `.atomcode/memory.md` 是用户未提交工作，全程不 add / 不 stash / 不覆盖；提交一律显式 `git add <paths>`。
- 浏览器实景组（smoke / options / mobile / visual）本机 arm64 无可用 Chromium，由 CI 覆盖；Node 侧以 `verify:node` 为准。
- 每个 tag 必须配 prerelease Release；本轮为 `v1.6.1-alpha.2`。

## Review Focus

1. **方块 id 重叠**：春风 190~197 与寒潮 198~200 必须同时成立，旧档 `edits` 不能指向错方块 → Task 2 的 `test:ids` / `test:terrain-system` 断言。
2. **版本漂移**：三处版本 + CHANGELOG 两章节 + `check:version` 硬编码扫描，任何一处漏改都会让门禁红 → Task 2 的 `npm run check:version` 与 CHANGELOG 章节检查。
3. **接线漏合**：`src/main.ts` 同时需要春风（wind / bee / flowerParticles）与寒潮（coldWave / weather / warmth）初始化与帧更新 → Task 5 的 `verify:node` 与 CI 浏览器组（F3 / 诊断快照）。
4. **CI 链缺口**：`verify.yml` 缺 6 个 suite 会让 `test:ids` 守卫在 CI 不执行 → Task 3 的 `verify:check` + CI 阶段日志核对。
5. **移动端预载语义误判**：`residentCount` 统计的是 `world.chunks.size`，与 `startupRadius` 不等价；不可直接放宽阈值 → Task 4 的成因证据 + 固化的回归断言。

---

### Task 1: 基线取证与现场保护

**Files:** 无修改（只读）。

**Interfaces:**

- Consumes: 当前工作区 `feat/cold-wave @ b4e6bae`，`origin/main @ 9e97e0b`。
- Produces: 基线日志与冲突清单，供 Task 2 对照；确认 `.atomcode/memory.md` 未受影响。

- [ ] **Step 1: 记录当前状态**

Run: `git status --short --branch && git rev-parse HEAD origin/main`
Expected: 分支 `feat/cold-wave`，HEAD `b4e6bae`，唯一改动 `.atomcode/memory.md`。

- [ ] **Step 2: 跑两侧基线门禁**

Run: `npm run check:version && npm run typecheck`
Expected: 均 EXIT 0（工作区为 `1.6.1-alpha.1` 时的基线）。

- [ ] **Step 3: 固化冲突清单**

Run: `git merge-tree --write-tree origin/main HEAD`
Expected: 输出 6 个 CONFLICT 文件（CHANGELOG.md / README.md / docs/TESTING.md / package.json / src/core/version.ts / src/main.ts）；`blocks.ts` / `atlas.ts` / `generator.ts` 自动合并（说明 id 撞车不会被 git 报出）。

- [ ] **Step 4: 提交前检查清单确认**

确认后续所有 `git add` 使用显式路径，不含 `.atomcode/memory.md`。

---

### Task 2: 合并 main 并在同一 merge commit 解决全部冲突（含 id 重编号与版本 bump）

**Files:**

- Modify: `CHANGELOG.md`, `README.md`, `docs/TESTING.md`, `package.json`, `src/core/version.ts`, `src/main.ts`, `src/world/blocks.ts`, `src/gfx/atlas.ts`, `src/world/generator.ts`, `test/terrain-system-check.cjs`, `AGENTS.md`
- Create（由 merge 带入后修改）: `test/block-id-budget-check.cjs`, `test/basketball.test.ts`, `test/services.test.ts`, `scripts/check-docs.mjs`

**Interfaces:**

- Consumes: Task 1 的冲突清单；main 的 beta.5 / 春风章节与 PR 的寒潮改动。
- Produces: `feat/cold-wave` 上一个新的 merge commit，版本 `1.6.1-alpha.2`、冰方块 198~200、CI 链含 `test:cold-wave`。

- [ ] **Step 1: 发起 merge（保留历史，不 rebase）**

Run: `git merge origin/main --no-ff -m "merge: 对齐 main（春风批次 + beta.5）与极寒寒潮"`
Expected: 6 个文件报 CONFLICT，其余自动合并；`.atomcode/memory.md` 保持未提交。

- [ ] **Step 2: 版本三处统一到 1.6.1-alpha.2**

`src/core/version.ts`: `VERSION = '1.6.1-alpha.2'`，`RELEASE` 仍为 `'v1'`。
`package.json`: `"version": "1.6.1-alpha.2"`。
`README.md` 第 35 行: `当前正式版：v1 ｜ 当前非正式版：1.6.1-alpha.2`。

- [ ] **Step 3: CHANGELOG 新增独立章节**

在 `## [1.6.1-alpha.1] 愿春风永续` 之上插入：

```markdown
## [1.6.1-alpha.2] 极寒寒潮 - 2026-12-04

### 内容更新

- 周期性寒潮（确定性四阶段）与生存压力升级；新增冰川群系与 `frost_ice` / `packed_ice` / `blue_ice`（id 198~200）。
- 方块 id 顺延说明：春风花卉占 190~197，极寒冰从 198 起追加；内置总数 172、最大 id 200、群系 20。
### 兼容性

- 仅保证 main 旧档 `edits` 差分有效；未发布的 PR 测试存档 190~192 不做迁移。
### 验证

- `check:version` / `typecheck` / `verify:node` 与 CI `verify` 全绿。
```

不得改动 `[1.6.1-alpha.1]` 与 `[1.6.0-beta.5]` 既有章节内容。

- [ ] **Step 4: 冰方块改号 198~200**

`src/world/blocks.ts` 将 `cube('frost_ice', ...)` / `packed_ice` / `blue_ice` 的 id 从 190+i 改为 198+i，并把注释改为"190~197 为插件花卉、198~200 为极寒冰末位追加"。
`src/gfx/atlas.ts` 的 `frost_ice` / `packed_ice` / `blue_ice` painter 保持在文件末尾（registerPainter 顺序不变），不写 id 字面量。
`src/world/generator.ts` 的 `glacier` profile 用方块名（`ice` / `packed_ice` / `frost_ice` / `blue_ice`），无需改字面 id。

- [ ] **Step 5: 断言同步**

`test/terrain-system-check.cjs`: 把 `190 + i` 改为 `198 + i`，文案 `190~192` 改为 `198~200`，保持 `172` 总数与 `20` 群系断言不变。
`test/block-id-budget-check.cjs`（main 带入）: `内置最大 id 为 189` → `200`；`198..239 预留` → `201..239`；`255 - 197 === 58` → `255 - 200 === 55`；注释同步为"插件植物占用 190~197，内置 1..200 已用 172 个"。
`docs/TESTING.md`: "方块 id 上限 192 / 190~192 极寒冰" 改为 "200 / 198~200 极寒冰"，"下一个内置从 198 起" 改为 "201 起"，版本相关文案改 `1.6.1-alpha.2`。
`AGENTS.md` 第 122~124 行：当前内置最大 id `192` → `200`，新方块从 `201` 起。

- [ ] **Step 6: package.json 脚本链合并**

以 main 的 `verify` / `verify:node` 链为底，追加 `npm run test:cold-wave`（位置在 `test:weather` 之后）；保留 main 独有的 `check:tasks` / `check:docs` / `test:ids` / `test:wind` / `test:bee` / `test:options-closure` / `test:gen-hash`；确认 `test:cold-wave` 脚本条目存在。`scripts/test-suites.mjs` 保留 main 的 7 组清单并含 `cold-wave` 条目。

- [ ] **Step 7: main.ts 接线合并（冲突手工解决）**

同时保留两侧初始化：春风的 `WindSystem` / `beeBehavior` 注册 / `flowerParticles.setWind` / `chunks.setWind` / `events.on('bee:pollinate')`；寒潮的 `ColdWaveSystem` / `coldWave.enabled = settings.weather && settings.coldWave` / `WeatherSystem({ blizzard: coldWaveIntensity })` / `WarmthSystem` 的 wave 参数 / `coldWave` 帧更新系统 / `window.__mc.coldWave` 与 `coldWaveSetForced`。
`weather.enabled` / `coldWave.enabled` 四处设置同步点必须同时存在（line ~548 / ~1051 / ~1323 附近）。

- [ ] **Step 8: 本地门禁验证**

Run: `npm run check:version && npm run typecheck && npm run test:snapshot && npm run test:cold-wave && npm run test:terrain-system && npm run test:ids`
Expected: 全部 EXIT 0；`check:version` 输出 `1.6.1-alpha.2`；`test:ids` 输出内置最大 200、预算 55。
Run: `git status --short`
Expected: 仅 `.atomcode/memory.md` 为未提交改动（merge 冲突已全部解决并暂存）。

- [ ] **Step 9: 提交 merge commit**

Run: `git add CHANGELOG.md README.md docs/TESTING.md package.json src/core/version.ts src/main.ts src/world/blocks.ts src/gfx/atlas.ts src/world/generator.ts test/terrain-system-check.cjs test/block-id-budget-check.cjs AGENTS.md scripts/test-suites.mjs && git commit --no-edit`
Expected: merge commit 完成；`git status --short` 只剩 `.atomcode/memory.md`。

---

### Task 3: CI 链与本地 verify 对齐

**Files:**

- Modify: `.github/workflows/verify.yml`, `scripts/test-suites.mjs`（如仍有缺漏）

**Interfaces:**

- Consumes: Task 2 的 merge commit（含 main 的全部 suite）。
- Produces: CI 7 阶段覆盖全部 `verify` 入口，尤其 `test:ids` 在 CI 执行。

- [ ] **Step 1: 写 CI 链缺失断言**

新增 `test/ci-suites-check.cjs`（纯文件断言）：读取 `.github/workflows/verify.yml`，断言包含字符串 `npm run test:ids`、`npm run test:litter`、`npm run test:wind`、`npm run test:bee`、`npm run test:options-closure`、`npm run test:gen-hash`、`npm run test:cold-wave`；缺一即 FAIL。

- [ ] **Step 2: 验证当前失败**

Run: `node test/ci-suites-check.cjs`
Expected: FAIL（列出 7 个缺失 suite）。

- [ ] **Step 3: 补 CI 阶段命令**

`.github/workflows/verify.yml`：
阶段 4 追加 `&& npm run test:ids && npm run test:gen-hash`；
阶段 6 追加 `&& npm run test:litter && npm run test:wind && npm run test:bee && npm run test:cold-wave`；
阶段 7 的 `bash -c` 串追加 `&& npm run test:options-closure`（必须与前几条处于同一 `xvfb-run` 会话）。
`scripts/test-suites.mjs` 同步登记（若缺条目）。

- [ ] **Step 4: 验证通过**

Run: `node test/ci-suites-check.cjs && node scripts/run-verify.mjs --check`
Expected: 两者 EXIT 0。

- [ ] **Step 5: 接线并提交**

`package.json` 新增 `test:ci-suites` 并挂入 `verify` / `verify:node` 的 gate 组；`scripts/test-suites.mjs` 登记。
Run: `git add .github/workflows/verify.yml scripts/test-suites.mjs package.json test/ci-suites-check.cjs && git commit -m "fix(ci): verify 7 阶段补齐 ids/litter/wind/bee/options-closure/gen-hash/cold-wave"`
Expected: 提交成功，工作区仍只剩用户文件。

---

### Task 4: 移动端首屏预载成因定位与修复

**Files:**

- Modify（仅当确认为真回归）: `test/options-check.mjs`, `src/main.ts`, `src/world/chunkManager.ts`
- Test: `test/options-preload-check.cjs`（新增，固化成因）

**Interfaces:**

- Consumes: `startupRadius = isMobile ? 2 : 3`（`src/main.ts:130`）；`residentCount = world.chunks.size`（`src/world/chunkManager.ts:684`）；`initialLoad(x,z,radius)` 的 `spiral(radius)` 与 `setCenter` 保留半径。
- Produces: 明确的"抖动 / 真回归"结论与对应修复；阈值 `<49` 不变。

- [ ] **Step 1: 写出成因证据断言**

新增 `test/options-preload-check.cjs`：读 `src/main.ts` 与 `src/world/chunkManager.ts` 源码，断言 `startupRadius` 表达式仍为 `isMobile ? 2 : 3`；断言 `residentCount` 的 getter 为 `this.world.chunks.size`；断言 `initialLoad` 中的 `spiral(radius)` 仍传入 `startupRadius`；断言 `test/options-check.mjs` 的阈值仍为 `< 49`。该脚本证明我们未放宽阈值。

- [ ] **Step 2: 本地跑证据脚本**

Run: `node test/options-preload-check.cjs`
Expected: PASS（记录当前语义）。

- [ ] **Step 3: 分析 resident=57 的来源（只读）**

检查 `setCenter` 的保留半径与 `spiral(radius)` 的列数、`world.chunks` 的写入点，给出 `radius=2` 时 resident 的预期值；与 CI 两次结果（一次 57 FAIL、一次 PASS）对照。写一段结论到 `docs/experience/ci-preload-diagnosis.md`：

- 若 `residentCount` 天然包含 halo / 保留圈，57 属预期，修复测试为 `waitForFunction` 等待驻留稳定后再断言，阈值仍 `<49`；
- 若发现生成/驻留真膨胀（春风新增贴图导致额外加载），则修 `setCenter` / `initialLoad` 的保留策略，并补一条回归断言，阈值仍 `<49`。
  不得选择"直接把 49 改大"。

- [ ] **Step 4: 按结论实施最小修复**

若为测试等待问题：`test/options-check.mjs` 在读取 `residentCount` 前加 `waitForFunction(() => window.__mc.chunks.residentCount <= 49, { timeout: 5000 })`，保留原 `ok(...)` 断言。
若为驻留真回归：修改 `src/world/chunkManager.ts` 的 `setCenter` 保留半径，使移动端首屏驻留回落，并补回归断言。

- [ ] **Step 5: 验证**

Run: `npm run typecheck && node test/options-preload-check.cjs && node scripts/run-verify.mjs --profile browser --group browser`
Expected: 本机浏览器组因无 Chromium 会报环境错误；记录该限制，改由 CI 判定。Node 侧全部 EXIT 0。

- [ ] **Step 6: 提交**

Run: `git add test/options-preload-check.cjs docs/experience/ci-preload-diagnosis.md test/options-check.mjs src/world/chunkManager.ts src/main.ts && git commit -m "fix(mobile): 定位首屏驻留成因，保持预载阈值不变"`
Expected: 提交成功（只 add 实际修改过的文件）。

---

### Task 5: Node 侧全量门禁与交叉验证

**Files:** 无新文件（运行与取证）。

**Interfaces:**

- Consumes: Task 2~4 的全部提交。
- Produces: `verify:node` EXIT 0 的日志，作为推 PR 的前置证据。

- [ ] **Step 1: 跑完整 Node 门禁**

Run: `npm run verify:node`
Expected: EXIT 0，全部 suite PASS（含 `cold-wave` / `ids` / `wind` / `bee` / `ci-suites`）。

- [ ] **Step 2: 交叉接线取证**

Run: `grep -nE "ColdWaveSystem|WindSystem|bee:pollinate|flowerParticles.setWind|coldWaveSetForced" src/main.ts`
Expected: 四类符号同时存在（春风与寒潮都接线）。
Run: `npm run test:diagnostics && npm run test:weather && npm run test:cold-wave`
Expected: 全部 PASS。

- [ ] **Step 3: 记录证据**

把命令与退出码写入 `docs/superpowers/plans/2026-12-04-all-open-work.md` 的执行记录段（本地临时记录，不提交）。

---

### Task 6: 更新 PR #65、CI 全绿并合入 main

**Files:** 无源码修改（GitHub 操作）。

**Interfaces:**

- Consumes: Task 5 的 `verify:node` EXIT 0。
- Produces: PR #65 合并进 main；main 上全量 verify 绿。

- [ ] **Step 1: 普通 push（不 force）**

Run: `git push origin feat/cold-wave`
Expected: 成功；`git rev-list --left-right --count origin/main...feat/cold-wave` 中右侧 > 0（merge commit 保留）。

- [ ] **Step 2: 等 CI 完成**

Run: `gh pr view 65 --json statusCheckRollup,mergeable,mergeStateStatus`
Expected: 全部 check SUCCESS 且 `mergeable=MERGEABLE`。若有 FAIL，回到对应 Task 修复后新提交并重新 push，禁止 force。

- [ ] **Step 3: 合并 PR（merge commit）**

Run: `gh pr merge 65 --merge`
Expected: PR #65 状态 MERGED。

- [ ] **Step 4: main 上立即全量 verify**

Run: `git checkout main && git pull && npm run verify`
Expected: EXIT 0；浏览器组由 CI 的 `verify` 再次确认（本地无 Chromium 时记录限制）。

---

### Task 7: 关闭 8 个已落地 issue

**Files:** 无源码修改（GitHub 操作）。

**Interfaces:**

- Consumes: Task 6 后 main 含 #52/53/55/56/57/59/60/61 的落地提交。
- Produces: 8 个 issue CLOSED。

- [ ] **Step 1: 逐条核验落地提交**

Run: `gh issue view 52 --json title,body && git log --oneline --all --grep='#52'`
对 #53 / #55 / #56 / #57 / #59 / #60 / #61 重复；确认 commit 已包含在 main。

- [ ] **Step 2: 逐个关闭并留引用**

Run: `gh issue close 52 --comment "已在 main 落地：3c7c457（basketball 迁 Vitest）"`，
依次为 53 → 3e22b94、55 → df08847、56 → f1e9a92、57 → 1a3eed4、59 → 47884d0、60 → d732e85、61 → 7183368。
Expected: 8 条均 CLOSED。

- [ ] **Step 3: 核对剩余开放 issue**

Run: `gh issue list --state open --json number,title`
Expected: 只剩 #54 与 #58。

---

### Task 8: #58 —— BIOME_PROFILES 类型守卫负向验证

**Files:**

- Create: `test/types/biome-profile-missing-field.ts`, `test/types/tsconfig.json`, `test/biome-profile-guard-check.cjs`
- Modify: `package.json`, `scripts/test-suites.mjs`

**Interfaces:**

- Consumes: `src/world/generator.ts` 的 `interface BiomeProfile`（必填 surface / filler / plants / clayChance / cactusChance / caneChance）与 `BIOME_PROFILES: Readonly<Record<BiomeId, BiomeProfile>>`。
- Produces: 「故意漏字段 → typecheck 报错」的机械守卫；根 tsconfig 只 include `src`，负向 fixture 不会被主 typecheck 拾取。

- [ ] **Step 1: 写负向 fixture 与检查脚本（先失败）**

`test/types/biome-profile-missing-field.ts`:

```ts
import type { BiomeProfile } from '../../src/world/generator';

// 故意漏 caneChance：期望 tsc 报错 TS2741
export const bad: BiomeProfile = {
  surface: 'stone',
  filler: 'stone',
  plants: [],
  clayChance: 0,
  cactusChance: 0,
};
```

`test/types/tsconfig.json`: 继承根 tsconfig，`include: ["biome-profile-missing-field.ts"]`，`noEmit: true`。
`test/biome-profile-guard-check.cjs`: 用 `child_process.spawnSync` 跑 `node_modules/.bin/tsc -p test/types/tsconfig.json`，断言退出码非 0 且 stderr 含 `caneChance`；若编译通过则 FAIL（守卫失效）。

- [ ] **Step 2: 跑失败证明**

Run: `node test/biome-profile-guard-check.cjs`
Expected: FAIL（若无错误则说明类型守卫已失效，需在 `generator.ts` 收紧类型后重跑）。

- [ ] **Step 3: 收紧类型（仅当 Step 2 失败原因为守卫失效）**

在 `src/world/generator.ts` 给 `BIOME_PROFILES` 加 `satisfies Record<BiomeId, BiomeProfile>` 并确认 6 个必填字段无 `?`，重跑 Step 2 直到 PASS。

- [ ] **Step 4: 接线并全量验证**

`package.json` 新增 `test:biome-guard` 并挂入 `verify` / `verify:node` 的 gate 组；`scripts/test-suites.mjs` 登记。
Run: `npm run test:biome-guard && npm run typecheck && npm run verify:node`
Expected: 全部 EXIT 0。

- [ ] **Step 5: 提交并关 issue**

Run: `git add test/types test/biome-profile-guard-check.cjs package.json scripts/test-suites.mjs src/world/generator.ts && git commit -m "test(types): BIOME_PROFILES 缺字段负向守卫 (#58)"`
Run: `gh issue close 58 --comment "补 typecheck 负向守卫，故意漏字段会报错；已挂入 verify (#58)"`
Expected: #58 CLOSED，开放 issue 只剩 #54。

---

### Task 9: #54 批次 1 —— 逻辑 / 服务 / 诊断类 CJS 迁 Vitest

**Files:**

- Modify（每文件对应新建 `test/<name>.test.ts`，迁移完成后删除 `test/<name>-check.cjs` 与对应 npm 脚本）:
  `ai`, `armor`, `basketball`, `botany`, `botany-rules`, `chunk-retention`, `cold-wave`, `content-update`, `crafting`, `diagnostics`, `drop`, `feel`, `hooks`, `light`, `litter`, `logic`
- Test: 对应 `test/*.test.ts`

**Interfaces:**

- Consumes: Vitest 5 直吃 `src` TS 的能力；现有 `test/ai.test.ts` / `test/crafting.test.ts` / `test/logic.test.ts` 的写法为模板。
- Produces: 16 个组不再 require `test/logic/` / `test/terrain-logic/` 快照。

- [ ] **Step 1: 建立迁移等价性守卫**

新增 `test/migration-parity-check.cjs`：对下表中的每组，断言 `test/<name>.test.ts` 存在且 `test/<name>-check.cjs` 已删除（迁移完成后）；未迁移时 FAIL。
组清单：`ai armor basketball botany botany-rules chunk-retention cold-wave content-update crafting diagnostics drop feel hooks light litter logic`。

- [ ] **Step 2: 逐组迁移（每组一次测试循环）**

对每组重复：

1. 读 `test/<name>-check.cjs`，把每条 `ok(...)` 断言一对一转成 `test/<name>.test.ts` 的 `expect(...)`，**断言语义与数值不得改变**；
2. Run: `npx vitest run test/<name>.test.ts` → Expected: PASS 且断言数 ≥ 原 CJS 的 `ok()` 数；
3. 删除 `test/<name>-check.cjs`，从 `package.json` 移除对应 `test:<name>` 脚本（若 verify 链仍引用则改为 vitest 入口）；
4. Run: `npm run verify:node` → Expected: EXIT 0。

- [ ] **Step 3: 批次门禁**

Run: `node test/migration-parity-check.cjs && npm run verify:node`
Expected: 全部 EXIT 0。

- [ ] **Step 4: 提交**

Run: `git add test package.json scripts/test-suites.mjs && git commit -m "test(vitest): 迁移逻辑/服务/诊断 16 组到 Vitest (#54 batch 1)"`

---

### Task 10: #54 批次 2 —— 网格 / 世界 / 基础设施类迁移

**Files:**

- 组清单：`mesh-config-race mesh-typed-arrays mesher mesher-hotspot perf-services photo section services terrain terrain-system unstuck wasm wasm-backend-choice wasm-install-decision weather worker-pool world-edits`
- 新建对应 `test/*.test.ts`，删除对应 `test/*-check.cjs`。

**Interfaces:**

- Consumes: Task 9 的迁移模板与 `migration-parity-check.cjs` 机制。
- Produces: 17 个组脱离快照；`test:snapshot` 仍保留供批次 3 使用。

- [ ] **Step 1: 扩展等价性守卫清单**

在 `test/migration-parity-check.cjs` 的组清单追加上述 17 组。

- [ ] **Step 2: 逐组迁移**

按 Task 9 Step 2 的同一循环逐组转换；网格快照断言需保持 `data/sky/block` 三缓冲与 18 层 halo 语义不变。

- [ ] **Step 3: 批次门禁**

Run: `node test/migration-parity-check.cjs && npm run verify:node`
Expected: 全部 EXIT 0。

- [ ] **Step 4: 提交**

Run: `git add test package.json scripts/test-suites.mjs && git commit -m "test(vitest): 迁移网格/世界/基础设施 17 组到 Vitest (#54 batch 2)"`

---

### Task 11: #54 批次 3 —— 玩法 / 插件类迁移与快照机制删除

**Files:**

- 组清单：`plant-crossbreed plant-energy plugin-carrier plugin-v2 review-fixes smelting structure`
- Delete: `scripts/build-test-snapshot.mjs`, `test/logic/`, `test/terrain-logic/`（生成目录）
- Modify: `package.json`, `scripts/test-suites.mjs`, `.github/workflows/verify.yml`, `docs/TESTING.md`, `docs/agent/RUNBOOK.md`, `AGENTS.md`

**Interfaces:**

- Consumes: Task 9 / 10 的结果；全部 40 个快照依赖组已迁移。
- Produces: `verify` / CI 不再有 `test:snapshot`；快照脚本与目录删除；#54 可关闭。

- [ ] **Step 1: 扩展等价性守卫清单并迁移最后 7 组**

在 `test/migration-parity-check.cjs` 追加上述 7 组，按 Task 9 Step 2 循环迁移。
Run: `node test/migration-parity-check.cjs && npx vitest run`
Expected: 全部 PASS，且无任何 `test/*-check.cjs` 仍 require `test/logic/` 或 `test/terrain-logic/`。

- [ ] **Step 2: 写删除守卫（先失败）**

新增 `test/snapshot-retired-check.cjs`：断言 `scripts/build-test-snapshot.mjs` 不存在、`package.json` 的 `verify` / `verify:node` 不含 `test:snapshot`、`.github/workflows/verify.yml` 不含 `test:snapshot`、目录 `test/logic/` 与 `test/terrain-logic/` 不存在。
Run: `node test/snapshot-retired-check.cjs`
Expected: FAIL（尚未删除）。

- [ ] **Step 3: 删除快照机制**

删除 `scripts/build-test-snapshot.mjs`、`test/logic/`、`test/terrain-logic/`；从 `package.json` 的 `verify` / `verify:node` 移除 `test:snapshot`；从 `.github/workflows/verify.yml` 阶段 4 移除 `npm run test:snapshot`；`scripts/test-suites.mjs` 移除 `snapshot` 条目；`docs/TESTING.md` / `docs/agent/RUNBOOK.md` / `AGENTS.md` 删除快照前置说明。

- [ ] **Step 4: 验证删除完成**

Run: `node test/snapshot-retired-check.cjs && npm run verify:node && node scripts/run-verify.mjs --check`
Expected: 全部 EXIT 0。

- [ ] **Step 5: 提交并关 issue**

Run: `git add -A test scripts package.json .github/workflows/verify.yml docs && git commit -m "chore(test): 淘汰 CJS 快照机制，全量 Vitest 化 (#54)"`
注意 `-A test` 会纳入生成目录删除，但不得包含 `.atomcode/memory.md`。
Run: `gh issue close 54 --comment "40 组 CJS 全部迁到 Vitest；build-test-snapshot.mjs 与快照目录已删除；verify/CI 全绿 (#54)"`
Expected: #54 CLOSED，10 个 issue 全部关闭。

---

### Task 12: 收尾 —— 全量 verify、tag 与 prerelease Release

**Files:** 无源码修改。

**Interfaces:**

- Consumes: Task 2~11 全部完成。
- Produces: main 全绿；`v1.6.1-alpha.2` tag + prerelease Release；工作区仅剩用户文件。

- [ ] **Step 1: 全量验证**

Run: `npm run verify && node scripts/run-verify.mjs --check`
Expected: EXIT 0；本地浏览器组若无 Chromium，记录环境限制并以 CI `verify` 为最终判据。

- [ ] **Step 2: 核对最终状态**

Run: `git status --short --branch && gh issue list --state open --json number,title && gh pr list --state open --json number,title`
Expected: 无开放 issue / PR；工作区仅 `.atomcode/memory.md` 修改。

- [ ] **Step 3: 打 tag + prerelease Release**

Run: `git tag v1.6.1-alpha.2 && git push origin v1.6.1-alpha.2`
Run: `gh release create v1.6.1-alpha.2 --prerelease --title "v1.6.1-alpha.2 预发布 极寒寒潮" --notes-file <(git log v1.6.0-beta.5..HEAD --pretty=format:'- %s')`
Expected: tag 与 Release 成对存在；Release 标记 prerelease。

---

## 执行记录（运行时填写，不提交）

- Task 2 merge commit SHA: `______`
- Task 3 CI check run URL: `______`
- Task 4 预载结论：抖动 / 真回归（圈选）→ `______`
- Task 5 `verify:node` 退出码: `______`
- Task 6 PR #65 合并 commit: `______`
- Task 12 main `verify` 退出码 / CI run URL: `______`
