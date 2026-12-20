# 实体 AI 全面升级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐任务执行本计划。步骤用复选框（- [ ]）追踪。
>
> 本计划对应内容更新 **1.6.10-alpha.1「心智觉醒」**。

**Goal:** 把 `src/ai/` 从行为树骨架升级为有感知、记忆、寻路、目标与难度的实体智能层，
让生物真正「会看、会记、会绕、会躲、会射」，并以一次可验收的内容更新形式发布。

**Architecture:** 五层递进（感知 → 记忆 → 目标 → 执行 → 运动），每层一个独立提交、一个独立任务卡、
可单独 revert。AI 层只产出**意图**（黑板字段），物理与渲染仍在实体层；
感知 / 记忆 / 目标 / 寻路四层全部为纯数据模块（不 import three / World / DOM），可脱离浏览器单测。

**Tech Stack:** TypeScript 5.6（strict）+ three.js 0.170（唯一运行时依赖）；Vitest 5 / tsgo / Biome 2 / Vite 6 单文件构建；
Node 侧 `verify:node` 为本机验收权威，浏览器实景组由 CI 覆盖。

**Spec:** [../specs/2026-12-06-entity-ai-overhaul-design.md](../specs/2026-12-06-entity-ai-overhaul-design.md)

**Task cards:** `docs/agent/tasks/AI00.yaml` ~ `AI09.yaml`（`touch.allow / outputs` 契约，用 `python3 docs/agent/validate.py` 校验）

---

## Global Constraints

- 目标版本 `VERSION = '1.6.10-alpha.1'`，`RELEASE = 'v1'` 不动；`package.json.version` 与 README「当前非正式版」行必须同 commit 同步（RUNBOOK 铁律 1）。
- **0 新增方块 id**（内置上限 255、mod 起点 256 不变）、**0 新增纹理 tile**、**0 新增存档字段**、**0 新增运行时依赖**。
- AI 层四模块（`sensors / memory / goals / pathfind / locomotion / targeting`）不得 import three / World / DOM / entity。
- AI 只写黑板意图；实体层只允许**新增**消费 `jumpRequested` 一个字段，不改既有黑板字段语义。
- 随机性一律走 `mulberry32(hash(worldSeed, entityId, label))` 的**持久流**（每实体每 label 一条，跨 tick 连续）；本次**不新增** `Math.random`，也**不清理** `entity.ts` 里既有的游荡 / 生成坐标技术债。
- AI 总预算维持 2ms / 帧，但实现改为优先级调度 + 断点续跑（超预算只跳过低优先级，不丢帧）。
- 新增测试组必须同时进入 `package.json` 的 `verify` / `verify:node` 链、`scripts/test-suites.mjs` 清单、`.github/workflows/verify.yml` 阶段；
  三处缺一即 `npm run check:ci` 变红。
- 既有 `test/ai.test.ts` 53 项语义保持不变；因修复 P3 / P4 / P5 需要调整断言时，必须在 CHANGELOG 明写「改了哪条、为什么」。
- 分支纪律：每个任务卡一个提交，提交信息写清「修了什么 / 为什么」；不 force push、不在 main 上留 WIP（RUNBOOK 铁律 4）。
- 阶段 A 的任务卡输出用「关键词声明式」检查占位；阶段 C 内必须把 `docs/agent/validate.py` 的相关检查**收紧为真实符号检查**。

---

## Review Focus

1. **AI 不得越权**：grep 新增 AI 文件不得出现 `three` / `World` / `document` / `window`；远程攻击只能写 `shootRequest`，由实体层转 `ArrowManager.shoot`。
2. **意图契约不破**：既有黑板字段（`moving / moveSpeed / moveYaw / flyTargetY / wantAttack`）语义不变，实体层既有分支零改动。
3. **性能不炸**：30 只敌对生物同屏 AI 帧成本 ≤ 2ms；相对基线上升 ≤ 20%；寻路有 `maxExpansions` 硬上限与缓存。
4. **确定性**：同 seed 同输入的 AI 决策序列可复现；不得在 AI 层出现 `Math.random()` / `Date.now()` 做决策。
5. **门禁三处同步**：新增测试组在 `package.json`、`scripts/test-suites.mjs`、`.github/workflows/verify.yml` 三处齐全，否则 `check:ci` 报「缺少套件」。
6. **版本与文档同 commit**：`check:version` / `check:docs` 绿；CHANGELOG 新章节与 README / AGENTS / ARCHITECTURE / TESTING 同步。

---

### Task 1: 基线取证与分支准备

**Files:** 无源码修改（只读 + 建分支）。

**Interfaces:**

- Consumes: `origin/main @ ec4d15e`。
- Produces: `feat/ai-overhaul` 分支 + 基线门禁日志 + 缺陷复现脚本（`test/ai-regress.test.ts`，把 P3 / P4 / P5 固化成失败断言）。

- [ ] **Step 1: 建分支**

Run: `git checkout -b feat/ai-overhaul origin/main && git status --short --branch`
Expected: 分支 `feat/ai-overhaul`，工作区干净。

- [ ] **Step 2: 跑基线门禁**

Run: `npm ci && npm run check:version && npm run typecheck && npm run verify:node`
Expected: 全部 EXIT 0（浏览器组不在 Node 链内，本机无 GPU 由 CI 覆盖）。

- [ ] **Step 3: 写缺陷复现断言**

新增 `test/ai-regress.test.ts`（先写会失败的断言，Task 2 起转绿）：

1. `FleeFrom` 触发后黑板 `moving === true` 且 `moveSpeed > 0`（当前 P3 失败）。
2. 同实体连续两次 tick 的 `rng('probe')` 取值**不同**（当前 P4 失败）。
3. 预算耗尽时，**高优先级实体**仍被 tick（当前 P5 失败）。
4. `Perception.getNearby` 能返回注入的邻近实体（当前 P2 失败）。

- [ ] **Step 4: 确认复现**

Run: `npx vitest run test/ai-regress.test.ts`
Expected: 4 条断言 FAIL，且失败原因与 spec 的 P2 / P3 / P4 / P5 一一对应（把输出贴进任务卡备注）。

---

### Task 2: RNG 持久流 + AIService 预算调度改造

**Files:** `src/ai/AIService.ts`、`src/ai/AIContext.ts`、`test/ai-regress.test.ts`

**Interfaces:**

- Consumes: Task 1 的复现断言。
- Produces: `AIService.rngFor(entityId)` 持久流；优先级调度 + 断点续跑的 `update()`。

- [ ] **Step 1: 持久 RNG 流**

在 `AIService` 内维护 `Map<string, () => number>`，键为 `entityId + ':' + label`；
取用时若不存在则 `mulberry32(hashSeed(seed, entityId, label))` 建流并缓存，调用只推进流不再重建。
`.makeTickContext` 同步改为复用同一套缓存语义（测试与运行时一致）。

- [ ] **Step 2: 优先级调度**

实体分三类：`hostile`（最高）> `passive` > `ambient`（鱼 / 鱿鱼等）。
每帧先按优先级分桶，再按桶内稳定顺序 tick。

- [ ] **Step 3: 预算断点续跑**

用 `performance.now()` 取代 `Date.now()`；超预算时**记录游标**（本帧处理到哪个实体），
下一帧从游标继续，敌对实体永远优先获得预算；游标跨帧不丢实体。

- [ ] **Step 4: 断言转绿 + 回归**

Run: `npx vitest run test/ai-regress.test.ts test/ai.test.ts`
Expected: 复现断言 2 / 3 转绿（1 / 4 留给 Task 3 / Task 5），既有 53 项仍绿。

- [ ] **Step 5: 提交**

Run: `git add src/ai/AIService.ts src/ai/AIContext.ts test/ai-regress.test.ts && git commit -m "fix(ai): RNG 改持久流、AI 预算改优先级调度 + 断点续跑"`
Expected: 提交成功，工作区干净。

---

### Task 3: 感知层 v2（FOV / DDA / 听觉 / 邻近实体）

**Files:** `src/ai/Perception.ts`、新增 `src/ai/sensors.ts`、`src/ai/AIService.ts`、`src/core/tuning.ts`、`test/ai-perception.test.ts`

**Interfaces:**

- Consumes: Task 2 的调度骨架。
- Produces: `SensorSnapshot`、`SoundBus`、`Perception.sense()`、`AI_PERCEPTION` 数值中心。

- [ ] **Step 1: 定义快照与声源**

`src/ai/sensors.ts`: `SensorSnapshot`、`NearbyEntity`、`SoundCue`、`SoundBus`（`emit/clear/listen`）。

- [ ] **Step 2: DDA 遮挡 + FOV**

改造 `Perception.canSee`：FOV 判定（水平 `AI_PERCEPTION.fovDeg`、垂直 `fovVerticalDeg`）+ DDA 体素步进遮挡；
保留旧签名兼容（可选参数默认走新逻辑）。

- [ ] **Step 3: 听觉**

新增 `hear(cue, entity, radius)`；敌对生物听觉半径 > 视觉半径；声源由实体层产生（挖掘 / 攻击 / 奔跑 / 爆炸）。

- [ ] **Step 4: 邻近实体注入**

`AIService` 持有 `entityProvider`，每 4 tick 拉一次邻近实体快照并缓存；`Perception` 构造时接收该快照。

- [ ] **Step 5: 危险评估**

`hazard`: `inWater / underSky / darkness / lavaNear / fallRisk`。

- [ ] **Step 6: 测试**

新增 `test/ai-perception.test.ts`（~34 组）：FOV 边界、穿墙、听觉半径、邻近实体、危险评估、零分配复用。
Run: `npx vitest run test/ai-perception.test.ts`
Expected: 全绿；`test/ai-regress.test.ts` 第 4 条转绿。

- [ ] **Step 7: 提交**

Run: `git add src/ai test/ai-perception.test.ts src/core/tuning.ts && git commit -m "feat(ai): 感知层 v2——FOV 扇形 / DDA 遮挡 / 听觉 / 邻近实体 / 危险评估"`

---

### Task 4: 记忆层（威胁 / 兴趣点 / TTL 与置信度衰减）

**Files:** 新增 `src/ai/memory.ts`、`src/ai/AIService.ts`、`test/ai-memory.test.ts`

**Interfaces:**

- Consumes: Task 3 的 `SensorSnapshot`。
- Produces: `Memory`（`remember/recall/forget/tick`）、`MemoryEntry`。

- [ ] **Step 1: 实现 Memory**

按 spec §4.2；置信度线性衰减，TTL 归零移除；不写入存档。

- [ ] **Step 2: 接入行为树生命周期**

`AIComponent` 持有 `Memory`；`AIService.update` 每 tick 调 `memory.tick(dt)`；
视觉丢失时自动把最后已知位置写入 `threat/player`。

- [ ] **Step 3: 测试**

新增 `test/ai-memory.test.ts`（~20 组）：TTL、衰减、过期清理、写入 / 读出、跨实体隔离。
Run: `npx vitest run test/ai-memory.test.ts`

- [ ] **Step 4: 提交**

Run: `git add src/ai/memory.ts src/ai/AIService.ts test/ai-memory.test.ts && git commit -m "feat(ai): 记忆层——威胁 / 兴趣点记忆 + TTL 与置信度衰减"`

---

### Task 5: 寻路与运动（A* / 跳跃意图 / 卡住重规划 / 群体避让）

**Files:** 新增 `src/ai/pathfind.ts`、`src/ai/locomotion.ts`、`src/ai/actions.ts`、`src/entity/entity.ts`（仅新增 `jumpRequested` 消费）、`test/ai-pathfind.test.ts`

**Interfaces:**

- Consumes: Task 3 的世界视图接口。
- Produces: `findPath(world, start, goal, opts)`、`Locomotion`、黑板字段 `jumpRequested`。

- [ ] _*Step 1: A* 寻路_*

8 邻域；高度差 ≤ 1 可跨越；落差 > 3 不可通行；`maxExpansions` 默认 512，超限返回失败（不抛异常、不卡死）。

- [ ] **Step 2: 路径跟随**

`Locomotion.followPath(ctx)` 消费路径首点，写 `moveYaw / moveSpeed`；到达半径取下一节点；共线点平滑。

- [ ] **Step 3: 跳跃意图**

下一步需上升 1 格 → 写 `jumpRequested = true`。
实体层**仅新增**：`onGround` 且 `jumpRequested` → 给向上速度，用后立即清标志。

- [ ] **Step 4: 卡住重规划**

连续 `stuckTicks`（12）位移 < 0.05 格 → 路径失效 → 重规划；每秒上限 `replanBudget`。

- [ ] **Step 5: 群体避让**

近邻同向实体施加分离力（横向偏移），避免叠格。

- [ ] **Step 6: 测试**

新增 `test/ai-pathfind.test.ts`（~30 组）：绕墙、跨 1 格、不可达、展开上限、平滑、卡住重规划、避让。
Run: `npx vitest run test/ai-pathfind.test.ts`

- [ ] **Step 7: 提交**

Run: `git add src/ai/pathfind.ts src/ai/locomotion.ts src/ai/actions.ts src/entity/entity.ts test/ai-pathfind.test.ts && git commit -m "feat(ai): 寻路与运动——A* 绕障 / 跳跃意图 / 卡住重规划 / 群体避让"`

---

### Task 6: 目标层（效用选择 / 迟滞防抖 / GoalSelector）

**Files:** 新增 `src/ai/goals.ts`、`src/ai/BehaviorTree.ts`、`src/ai/composites.ts`、`src/ai/behaviors.ts`、`test/ai-goals.test.ts`

**Interfaces:**

- Consumes: Task 3 / 4 的 `SensorSnapshot` 与 `Memory`。
- Produces: `scoreGoals(ctx, memory)`、`Goal`、复合节点 `GoalSelector`。

- [ ] **Step 1: 目标类型与打分**

按 spec §4.3；`base × weight × context`；紧急目标（受击 / 濒死）立即重算。

- [ ] **Step 2: 迟滞防抖**

新目标分 > 当前 × 1.15 才切换。

- [ ] **Step 3: GoalSelector 复合节点**

按当前目标分选子树执行；子树在 JSON 里以 `goal` 字段分组。

- [ ] **Step 4: 行为树目标分组**

给 13 种生物的行为加 `goal` 分组（先在 `behaviors.ts` 里做，Task 7 再迁 JSON）。

- [ ] **Step 5: 测试**

新增 `test/ai-goals.test.ts`（~22 组）：效用选择、迟滞、紧急抢占、记忆驱动、并列分数稳定序。
Run: `npx vitest run test/ai-goals.test.ts`

- [ ] **Step 6: 提交**

Run: `git add src/ai/goals.ts src/ai/BehaviorTree.ts src/ai/composites.ts src/ai/behaviors.ts test/ai-goals.test.ts && git commit -m "feat(ai): 目标层——效用打分 / 迟滞防抖 / GoalSelector 复合节点"`

---

### Task 7: 战斗、远程与白天行为

**Files:** `src/ai/actions.ts`、`src/ai/behaviors.ts`、新增 `src/ai/targeting.ts`、`src/entity/entity.ts`（仅 `shootRequest` 消费）、`test/ai-combat.test.ts`

**Interfaces:**

- Consumes: Task 4 的威胁记忆、Task 5 的运动层。
- Produces: `pickTarget()`、`ShootArrow`、`SeekShade`、`AttackPlayer` 前摇。

- [ ] **Step 1: 目标选择权重**

按 spec §4.5；只在**可见**威胁中选，记忆位置用于搜索。

- [ ] **Step 2: 攻击前摇**

`AttackPlayer` 增加 `windup` 与 `critChance`；前摇期间不动。

- [ ] **Step 3: 远程单位**

新增 `ShootArrow` 动作，**只写** `shootRequest`；实体层转 `ArrowManager.shoot`。
骷髅行为改「保持 4~12 格 + 需视线 + 射箭」。

- [ ] **Step 4: 白天躲避**

新增 `SeekShade`（头顶有遮蔽的格）；敌对生物 `daylight > 0.7` 时停止追击并寻阴凉；已在灼烧者优先 `Flee`。

- [ ] **Step 5: 群体协同**

同类敌对 ≥ 2 时一只切 `flank`（绕侧后）。

- [ ] **Step 6: 测试**

新增 `test/ai-combat.test.ts`（~28 组）：目标权重、前摇冷却、远程意图、白天躲避、协同、难度系数。
Run: `npx vitest run test/ai-combat.test.ts`

- [ ] **Step 7: 提交**

Run: `git add src/ai src/entity/entity.ts test/ai-combat.test.ts && git commit -m "feat(ai): 战斗升级——目标权重 / 攻击前摇 / 骷髅远程 / 白天躲阴凉 / 群体协同"`

---

### Task 8: 难度系统

**Files:** `src/core/tuning.ts`、`src/core/options.ts`、`src/entity/entity.ts`（刷怪量缩放）、`src/ui/**`（设置页一行）、`test/ai-difficulty.test.ts`

**Interfaces:**

- Consumes: Task 3 / 7 的感知与战斗系数。
- Produces: `AI_DIFFICULTY` 数值中心、`Options.difficulty`。

- [ ] **Step 1: 数值中心**

按 spec §4.5 写 `AI_DIFFICULTY`（四档 × 视觉 / 听觉 / 伤害 / 刷怪上限 / 记忆 TTL / 攻击冷却）。

- [ ] **Step 2: 设置项**

`Options.difficulty`（默认 `normal`），设置页加一行选择；沿用 `options.ts` 的持久化与存档 `settings` 同步。

- [ ] **Step 3: 刷怪量联动**

`POPULATION` 的 `targetNight / hostileCap` 按难度 `spawnCap` 缩放；和平难度 = 0 敌对；
创造 / 旁观模式不生成敌对。

- [ ] **Step 4: 测试**

新增 `test/ai-difficulty.test.ts`（~16 组）：四档系数、缩放单调性、和平难度不刷怪、设置持久化。
Run: `npx vitest run test/ai-difficulty.test.ts`

- [ ] **Step 5: 提交**

Run: `git add src/core/tuning.ts src/core/options.ts src/entity/entity.ts src/ui test/ai-difficulty.test.ts && git commit -m "feat(ai): 难度系统——四档难度系数 + 刷怪量缩放 + 设置项"`

---

### Task 9: 行为树 v2 与 13 种生物行为统一到 JSON

**Files:** `src/ai/BehaviorTree.ts`、`src/ai/conditions.ts`、`src/ai/actions.ts`、`src/ai/registry.ts`、`src/ai/behaviors/**`、`src/ai/behaviors.ts`、`src/main.ts`、`test/ai-tree-v2.test.ts`

**Interfaces:**

- Consumes: Task 3~7 的新节点。
- Produces: v1 / v2 双 schema 编译、节点扩库、插件注册入口。

- [ ] **Step 1: 双 schema**

`fromJSON` 接受 `schemaVersion: 1 | 2`（缺省按 v1）；v2 增加 `goal` 分组；v1 行为树逐条保持原语义。

- [ ] **Step 2: 节点扩库**

条件：`CanSeeTarget / HasMemory / MemoryFresh / GoalIs / InFov / NearbyCount / HazardNearby / IsShaded`；
动作：`MoveTo / SearchLastKnown / SeekShade / EatGrass / ShootArrow / Graze / Idle`。

- [ ] **Step 3: 插件注册入口**

`AIService.registerNode(name, ctor)`；NodeRegistry 保持唯一注册口。

- [ ] **Step 4: 行为统一到 JSON**

13 种生物行为全部迁到 `src/ai/behaviors/*.json`；`behaviors.ts` 只留参数化工厂（如 `fishBehavior(speed)`）；
保留 pig / sheep / zombie / skeleton 四个既有 JSON 文件名（validate.py 契约依赖）。

- [ ] **Step 5: 接线**

`src/main.ts` 挂载新的感知 / 记忆 / 目标 / 寻路依赖；实体生成 / 消亡的 attach / detach 不变。

- [ ] **Step 6: 测试**

新增 `test/ai-tree-v2.test.ts`（~18 组）：v2 编译、v1 兼容、GoalSelector、插件节点、未知节点报错。
Run: `npx vitest run test/ai-tree-v2.test.ts test/ai.test.ts`
Expected: 既有 53 项仍绿（v1 行为逐条等价）。

- [ ] **Step 7: 提交**

Run: `git add src/ai src/main.ts test/ai-tree-v2.test.ts && git commit -m "feat(ai): 行为树 v2 双 schema + 节点扩库 + 13 种行为统一 JSON"`

---

### Task 10: 测试组接入门禁与性能守卫

**Files:** `package.json`、`scripts/test-suites.mjs`、`.github/workflows/verify.yml`、新增 `test/ai-perf.test.ts`、`docs/agent/validate.py`

**Interfaces:**

- Consumes: Task 3~9 的全部测试文件。
- Produces: 新测试组在 verify / verify:node / 清单 / CI 四处齐全；`validate.py` 收紧为真实符号检查。

- [ ] **Step 1: 性能守卫**

新增 `test/ai-perf.test.ts`：30 只敌对生物同屏，AI 帧成本 ≤ 2ms（min-of-5）。

- [ ] **Step 2: package.json**

新增 `test:ai:overhaul`（聚合本次 7 个新测试文件）与 `test:ai:perf`；挂入 `verify` 与 `verify:node`（kernel 组）。

- [ ] **Step 3: 清单登记**

`scripts/test-suites.mjs` 新增 `ai-overhaul`、`ai-perf` 两条（group: kernel）。

- [ ] **Step 4: CI 阶段**

`.github/workflows/verify.yml` 阶段 4（kernel）追加 `&& npm run test:ai:overhaul && npm run test:ai:perf`。

- [ ] **Step 5: 一致性守卫**

Run: `npm run check:ci && node scripts/run-verify.mjs --check`
Expected: PASS（清单与 CI 阶段完全对齐）。

- [ ] **Step 6: 收紧任务卡校验器**

把 `docs/agent/validate.py` 中本批次的「关键词声明式」检查改为**真实符号检查**
（如 `ai perception v2` → 断言 `src/ai/Perception.ts` 导出 `SensorSnapshot` / `sense`；
`ai pathfinding` → 断言 `findPath` 存在；`ai goals` → 断言 `scoreGoals` 存在；
`ai difficulty` → 断言 `AI_DIFFICULTY` 与 `Options.difficulty` 存在；
`ai tree v2` → 断言双 schema 分支存在；`ai suite` → 断言测试文件与 `verify` 链齐全；
`ai overhaul release` → 断言 CHANGELOG 章节与版本三处一致）。
Run: `python3 docs/agent/validate.py --strict`
Expected: 0 FAIL、0 WARN。

- [ ] **Step 7: 提交**

Run: `git add package.json scripts/test-suites.mjs .github/workflows/verify.yml test/ai-perf.test.ts docs/agent/validate.py && git commit -m "test(ai): 新测试组接入 verify/CI 链 + AI 帧预算守卫 + 校验器收紧为符号检查"`

---

### Task 11: 文档与版本收口

**Files:** `src/core/version.ts`、`package.json`、`README.md`、`AGENTS.md`、`CHANGELOG.md`、`docs/ARCHITECTURE.md`、`docs/TESTING.md`、`docs/README.md`

**Interfaces:**

- Consumes: Task 3~10 的实现与测试。
- Produces: 版本 `1.6.10-alpha.1`，三处同步；CHANGELOG 新章节；文档索引更新。

- [ ] **Step 1: 版本 bump（同一 commit）**

`src/core/version.ts` → `VERSION = '1.6.10-alpha.1'`（`RELEASE` 仍 `v1`）；`package.json.version` 同步；
README「当前非正式版」行同步。断言处版本号若为硬编码须同 commit 改（RUNBOOK 铁律 1）。

- [ ] **Step 2: CHANGELOG**

顶部新增 `## [1.6.10-alpha.1] 心智觉醒 - 2026-12-06`，含「内容更新 / 兼容性 / 验证」三段，
逐条写清：感知 v2、记忆、A* 寻路、目标层、战斗与远程、难度系统、行为树 v2、修掉的 P1~P12。

- [ ] **Step 3: 架构与测试文档**

`docs/ARCHITECTURE.md` 新增「实体 AI 五层架构」章节；`docs/TESTING.md` 登记新测试组与断言数；
`docs/README.md` 索引补充（活文档表）；`AGENTS.md` 目录地图补 `src/ai/` 分层说明与新测试组。

- [ ] **Step 4: 门禁**

Run: `npm run check:version && npm run check:docs && npm run check:tasks`
Expected: 全绿。

- [ ] **Step 5: 提交**

Run: `git add src/core/version.ts package.json README.md AGENTS.md CHANGELOG.md docs && git commit -m "release: 1.6.10-alpha.1 心智觉醒（实体 AI 全面升级）"`

---

### Task 12: 全量验收与 PR

**Files:** 无源码修改（GitHub 操作 + 验收取证）。

**Interfaces:**

- Consumes: Task 1~11 的全部提交。
- Produces: `npm run verify` 全绿的证据 + PR #83。

- [ ] **Step 1: 全量门禁**

Run: `npm run verify`（含浏览器实景；本机无 GPU 时用 `npm run verify:node` 并由 CI 覆盖浏览器组）
Expected: EXIT 0。

- [ ] **Step 2: 性能对照**

同 seed 同场景，对比基线与本分支的 AI 帧成本，上升 ≤ 20%。

- [ ] **Step 3: 推送分支**

Run: `git push origin feat/ai-overhaul`
Expected: 成功；`git rev-list --left-right --count origin/main...feat/ai-overhaul` 右侧 > 0。

- [ ] **Step 4: 开 PR**

PR 标题：`feat: 心智觉醒 1.6.10-alpha.1——实体 AI 全面升级`
正文按下方「PR 描述草案」填写。

- [ ] **Step 5: 等 CI**

Run: `gh pr view 83 --json statusCheckRollup,mergeable`
Expected: 全部 check SUCCESS、`mergeable=MERGEABLE`。有 FAIL 则回对应 Task 修复后重推，**禁止 force**。

- [ ] **Step 6: 合并与回归**

合并后按 RUNBOOK 铁律 2：立即在 main 上跑全量 `npm run verify`，绿了才允许开下一个 PR。

---

## PR 描述草案

```markdown
## 内容更新：心智觉醒 1.6.10-alpha.1

> 实体 AI 全面升级：感知 / 记忆 / 寻路 / 目标 / 战斗与难度五层重做。

### 内容更新

- **感知层 v2**：FOV 扇形（水平 120° / 垂直 90°）、DDA 精确遮挡、听觉声源、邻近实体注入、危险评估（岩浆 / 深水 / 黑暗 / 坠落）。
- **记忆层**：威胁 / 兴趣点记忆，带 TTL 与置信度线性衰减——**看得见会追，看不见会搜，记忆过期会放弃**。
- **寻路与运动**：A*（8 邻域 + 跨 1 格高差 + 展开上限 512）、路径平滑、跳跃意图、卡住重规划、群体避让。
- **目标层**：效用打分（觅食 / 避险 / 战斗 / 搜索 / 回家 / 休憩 / 社交 / 游荡）+ 迟滞防抖（1.15×）。
- **战斗升级**：目标选择权重、攻击前摇、**骷髅改为远程射箭**、白天寻阴凉、群体协同绕后。
- **难度系统**：四档（和平 / 简单 / 普通 / 困难）—— 感知半径、伤害倍率、刷怪量、记忆时长、攻击冷却五项联动。
- **行为树 v2**：v1 / v2 双 schema 向后兼容；条件与动作节点扩库；插件可注册自定义节点。

### 修掉的问题（全部有回归断言）

| 编号  | 问题                           | 修复                            |
| ----- | ------------------------------ | ------------------------------- |
| P1/P2 | 感知每 tick 重建、邻近实体恒空 | 感知 v2 复用快照 + 实体列表注入 |
| P3    | 逃跑动作不产生移动             | 逃跑写移动意图，实体层消费      |
| P4    | 每帧重掷同一个随机数           | 每实体每 label 一条持久 RNG 流  |
| P5    | AI 预算超支＝当帧丢弃实体      | 优先级调度 + 断点续跑           |
| P6    | 直线追击、遇墙卡死             | A* 寻路 + 跳跃 + 卡住重规划     |
| P7/P8 | 无 FOV、无记忆、隔墙锁定       | FOV + 遮挡 + 威胁记忆 + 搜索    |
| P9    | 骷髅用近战行为                 | 远程射箭（复用既有箭矢系统）    |
| P10   | 白天敌对生物仍贴脸             | 白天寻阴凉 + 灼烧优先逃跑       |
| P11   | 无难度概念                     | 四档难度数值中心 + 设置项       |
| P12   | 记忆无过期机制                 | TTL + 置信度衰减                |

### 兼容性

- 存档格式不变（0 新增字段）；难度走全局设置并同步进存档 `settings`。
- 0 新增方块 id、0 新增纹理 tile、0 新增运行时依赖。
- 行为树 v1 JSON 继续可编译，既有 mod 行为配置不破。

### 测试

- 新增 7 组测试（感知 / 记忆 / 寻路 / 目标 / 战斗 / 行为树 v2 / 性能），既有 `test:ai` 53 项语义保持。
- `npm run verify` 全绿；`npm run check:ci` 绿（清单 ↔ CI 阶段一致）。
- AI 帧预算守卫：30 只敌对生物同屏 ≤ 2ms，相对基线上升 ≤ 20%。
```

---

## 附录：任务卡与提交对应关系

| 任务卡 | 标题                       | 对应 Task      | 主要产出                                         |
| ------ | -------------------------- | -------------- | ------------------------------------------------ |
| AI00   | 校验器扩展（本批次关键词） | Task 10 Step 6 | `docs/agent/validate.py`                         |
| AI01   | 感知层 v2                  | Task 3         | `src/ai/sensors.ts`、`Perception` 改造           |
| AI02   | 记忆层                     | Task 4         | `src/ai/memory.ts`                               |
| AI03   | 寻路与运动                 | Task 5         | `src/ai/pathfind.ts`、`src/ai/locomotion.ts`     |
| AI04   | 目标层                     | Task 6         | `src/ai/goals.ts`、`GoalSelector`                |
| AI05   | 战斗与远程                 | Task 7         | `src/ai/targeting.ts`、`ShootArrow`、`SeekShade` |
| AI06   | 难度系统                   | Task 8         | `AI_DIFFICULTY`、`Options.difficulty`            |
| AI07   | 行为树 v2 与行为迁移       | Task 9         | 双 schema、节点扩库、13 份 JSON                  |
| AI08   | 测试组接入门禁             | Task 10        | verify / 清单 / CI / 性能守卫                    |
| AI09   | 文档与版本收口             | Task 11        | 版本 1.6.10-alpha.1、CHANGELOG、文档同步         |
