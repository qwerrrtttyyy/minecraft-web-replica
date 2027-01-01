# 规则集 · 工作流（WF）

> 规则索引：[README.md](README.md) · 机器可读清单：[rules.json](rules.json)
> 背景材料：[RUNBOOK.md](../RUNBOOK.md) · [issue-tracker.md](../issue-tracker.md)

本册约束「一次改动从开始到合并」的全过程。所有规则都可用稳定 ID 引用：
在 PR 描述、Issue 评论或提交信息里写 `WF-003` 即可。

### WF-001 · 先读规则，再动代码

**级别**：MUST

任何代码或文档改动开始前，先读本规则集索引页与任务相关的主题册；改动涉及引擎内核时
另读 [docs/ARCHITECTURE.md](../../ARCHITECTURE.md)。禁止在未读规则的情况下「先写再说」——
本仓库多数历史事故都源于撞上已固化的不变量（方块 id 重排、Worker 侧 import three、
bump 版本号漏改断言）。

### WF-002 · 改前确认基线干净

**级别**：MUST

改动前先跑 `npm run typecheck` 与 `npm run lint`，确认基线无错误。基线不干净时先修基线
或换基线分支，不要把历史错误混进本次改动。

### WF-003 · 改后按序回归，不跳组

**级别**：MUST

改完后至少跑：受影响的 `test:*` 单组 → `npm run verify` 全量。`verify` 是唯一验收入口
（清单驱动，见 [docs/TESTING.md](../../TESTING.md)）。不允许只跑「我改的那组」就宣称完成；
不允许用「CI 会跑」替代本地验证。

**无 GPU / 无浏览器环境**：必须整链跑 `npm run verify:node` 并确认进程退出码为 0——它覆盖
`test:permtable`、`check:docs`、`check:rules` 等全部门禁；不能只跑 `npm run lint`、
`npm run typecheck` 或几个单组就宣称「验收全绿」（`lint` 不含 Biome format / import 排序，
完整静态门禁是 `npm run check`）。浏览器实景组（阶段 7、8）是唯一允许留给 CI 的部分，
且必须在交付说明与 PR 描述里如实写明未跑。

**新增 CraftAPI 命名空间方法**：必须同步权限表三处——`src/services/plugins/PluginService.ts`
的 `WRITE_CAPABILITIES` 与 `API_NAMESPACES`、`test/permission-table-check.cjs` 的
`NAMESPACE_CLASSES`，并跑 `npm run test:permtable`；漏一处阶段 1 直接红。

### WF-004 · 提交信息写清「修了什么 / 为什么」

**级别**：MUST

提交信息沿用仓库风格：Conventional Commits 前缀（`feat:` / `fix:` / `docs:` /
`chore:` / `refactor:` / `perf:` / `test:`）+ 简洁中文描述。涉及缺陷修复时正文写明
根因与验证结果。禁止只写 `update`、`fix bug`、`优化` 这类无信息量的信息。

### WF-005 · 新增测试入口必须登记清单

**级别**：MUST

新增纯逻辑测试直接写 `test/<name>.test.ts`（Vitest 自动收集），并在
`scripts/test-suites.mjs` 登记；`verify` / `verify:node` 与 CI 都直接读取该清单，
登记即自动挂链，不要再往 `package.json` 或 workflow 里复制命令链。
`npm run verify:check` 与 `npm run check:ci` 会机械校验清单与 CI 工作流的
一致性——未登记的套件视为孤儿测试。

### WF-006 · 变更范围最小化

**级别**：MUST

一个 PR 只做一件事。禁止顺手重排格式、重命名既有标识符、删除「看起来没用」的代码，
或夹带无关重构。范围外的清理另开 PR，否则评审者无法判断哪处改动是本 PR 的真实意图。

### WF-007 · 任务卡契约：越界即停

**级别**：MUST

按任务卡执行时，`touch.allow` 列出允许改动的路径，`touch.deny` 列出禁止改动的路径。
需要触碰白名单外的文件时，先更新任务卡（并写明理由），再动手。禁止绕过契约直接改
`src/**` 或 `test/**`。

### WF-008 · 长任务拆成可验证的阶段

**级别**：SHOULD

大改动（新增子系统、跨 10 个以上文件的改造）先写计划文档与任务卡，按阶段提交，
每个阶段结束时 `verify` 全绿。禁止一次性提交「半成品 + 全部实现」的混合状态。

### WF-009 · 遇到阻塞如实报告，不硬凑绿灯

**级别**：MUST

验证失败、依赖不可用、环境缺失（无 GPU / 无 Chromium）时，如实记录失败命令、报错原文
与未验证项。不要通过放宽断言、跳过用例或删测试来「制造」绿灯。
