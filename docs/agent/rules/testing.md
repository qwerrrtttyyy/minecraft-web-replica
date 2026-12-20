# 规则集 · 测试与门禁（TST）

> 规则索引：[README.md](README.md) · 背景材料：[docs/TESTING.md](../../TESTING.md)

本册约束测试怎么写、门禁怎么过。核心立场见 [TST-001](#tst-001--产品高于测试最高原则)——
它高于本册所有其他条目。

### TST-001 · 产品高于测试（最高原则）

**级别**：MUST

测试是手段，产品的真实正确性与体验才是目的。当测试断言与产品应有行为冲突时，
先判对错：产品对、测试错就修正测试（含快照与夹具）；产品错就修产品。禁止为让测试变绿
而篡改产品逻辑、放宽断言、加 `@ts-ignore` / `.skip`、静默吞错或砍掉真实功能。
`verify` 必须全绿，但「绿」必须来自正确的产品行为与正确的测试，不得靠放水换取。

### TST-002 · 纯逻辑优先

**级别**：SHOULD

能放进 Node 的规则不要放进浏览器组。纯逻辑测试写成 `test/*.test.ts`，由 Vitest 直接
消费 `src` TS，无快照前置（#54 已删除 CJS 快照机制）。

### TST-003 · 新增内容必须同步对应测试组

**级别**：MUST

新方块 / 新群系 / 新生成阶段 → 同步 `test:terrain-system`；新生长、蔓延、枯萎规则 →
同步 `test:botany`；新代谢类型 / 能量规则 / 采集产物 → 同步 `test:plant-energy`；
新插件生态规则 / 扩展植物 → 同步 `test:botany-rules`；新凋落物规则 → 同步 `test:litter`。

### TST-004 · 修缺陷必须带复现回归

**级别**：MUST

修复真实缺陷时，补一条能复现该缺陷的回归，而不是只改实现。回归要能独立失败：
先写测试确认它在旧代码上红，再修实现让它变绿。

### TST-005 · 断言输出带可诊断信息

**级别**：SHOULD

断言失败信息要能直接定位问题（坐标、种子、实际值），失败时无需加日志重跑。

### TST-006 · 门禁内禁绝对墙钟断言

**级别**：MUST

`verify:node` / `verify:browser` / `test:vitest` 里不得出现绝对墙钟断言：一次 GC、
一次调度抢占或 CI 邻居抢核就能让几百毫秒级的预算假失败。能换成**结构量**的一律换掉
（阶段调用次数、方块计数区间、坐标 / 群系约束），这类量对「算法退化成平方」「整层漏填」
同样敏感。耗时可以打印，但要注明「仅作参考，不作为失败条件」。

### TST-007 · 性能守卫用 min-of-N + 宽松阈值

**级别**：MUST

必须守成本时用统一模板：**预热 + N 次均值或 min-of-N + 阈值取实测 10 倍以上 + 注释说明
「只防数量级退化」**，并允许环境变量覆盖阈值。正例：`test/perf.test.ts`（火焰 min-of-5，
实测约 4~5ms/拍、阈值 50ms）与 `test/mesher-hotspot.test.ts`（毫秒只打印，硬断言是
逐通道顶点总数这一结构量）。

### TST-008 · 确定性只约束掉落判定

**级别**：MUST

掉落路径禁止新增 `Math.random()`，一律走 `dropHash(seed, source, index)` / `createRng`。
既有实体 AI 的游荡与生成坐标使用 `Math.random()` 属已知技术债，不作为回归断言目标，
也不为「消灭 `Math.random()`」去重构它们。

### TST-009 · 不提交生成目录与产物

**级别**：MUST

不提交 `dist/`、`test/artifacts/`、`test/logic/`、`test/terrain-logic/`、`coverage/`
等生成目录与产物。截图与实景产物走 CI Artifacts / Release。

### TST-010 · 新增不变量加注入式回归

**级别**：MUST

新增高风险不变量时，在 `src/diagnostics/RuntimeDiagnostics.ts` 增加检查，并在
`test/diagnostics.test.ts` 补一条注入式回归，断言对应 `issue.id` 出现，确保检查项
本身不会静默失效。

### TST-011 · verify 全绿是合并前提

**级别**：MUST

`npm run verify` 全绿是合并前提。CI 红灯的 PR 不会被合并。若某组测试因环境原因
（无 GPU / 无 Chromium / 无外网）无法执行，如实说明并至少跑通 `verify:node`。
