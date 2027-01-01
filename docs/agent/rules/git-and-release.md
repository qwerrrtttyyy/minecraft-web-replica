# 规则集 · 分支、提交与发布（GIT）

> 规则索引：[README.md](README.md) · 背景材料：[RUNBOOK.md](../RUNBOOK.md)
> · [version-release.md](../../experience/version-release.md)

本册约束合并与发布纪律。这些规则的来源几乎全是真实事故：WIP 上 main 导致整体 revert、
版本 bump 漏改断言导致主干红、裸 tag 无 Release、Pages 绕过绿灯部署。

### GIT-001 · 一次只合一个 PR

**级别**：MUST

合并队列按 PR 编号一次处理一个。禁止多个 PR 排队后批量合入（「排队打饭」）。
队首 PR 红着或冲突：先跳过（记录原因），单独修好 / rebase 后再回队列，
不允许它堵住后面绿的 PR。

### GIT-002 · 合并后立即全量回归

**级别**：MUST

每次合并后**立即**在 main 上跑全量 `npm run verify` 回归。绿了才允许开始下一个合并。
CI 的 `verify` 与 `browser` 检查是闸门，但分支保护的 required check 可被维护者绕过，不能只靠它。

### GIT-003 · 合并前先 rebase

**级别**：MUST

合并前分支必须 rebase 到最新 main。rebase 中出现的版本 bump 冲突按
[DATA-005](#data-005--版本-bump-与断言同-commit) 处理。

### GIT-004 · WIP 永不上 main

**级别**：MUST

任何未完成、未跑绿 `verify` 的工作只能保存在任务分支（`feat/*`）或 `git stash`。
禁止以「先存个快照」为理由直接提交到 main。现场保存 = 切分支提交或 stash，
绝不是 main 上的一个 WIP commit。

### GIT-005 · tag 与 Release 成对

**级别**：MUST

打 tag 的同时必须创建对应 GitHub Release。标题格式 `vX.Y.Z 预发布 <主题>`
（正式版：`vN 正式版 <主题>`），正文包含自上一个 tag 起的 changelog（新增 / 修复 / 流程）
与验证情况；pre-release 标记与版本轨道一致。禁止裸 tag。

### GIT-006 · Pages 只在 verify 绿后部署

**级别**：MUST

`.github/workflows/pages.yml` 必须通过 `workflow_run` 监听 `verify` 成功事件才部署
（跨 workflow 不能用 `needs`）。分支保护可被绕过，单靠它不足以保证线上绿。

### GIT-007 · 普通 PR 不动版本号

**级别**：MUST

日常 PR 不要改 `src/core/version.ts` 与 `package.json` 的版本号——版本推进由维护者
在里程碑提交中完成，且必须同 commit 同步断言（见 [DATA-005](#data-005--版本-bump-与断言同-commit)）。

### GIT-008 · 提交信息格式

**级别**：MUST

沿用 Conventional Commits 前缀 + 简洁中文描述。文档改动用 `docs:`，重构用
`refactor:`，性能用 `perf:`。详见 [WF-004](#wf-004--提交信息写清修了什么--为什么)。

### GIT-009 · 不提交敏感与冗余文件

**级别**：MUST

不提交密钥、令牌、个人数据、大二进制产物与生成目录。见
[EXP-004](#exp-004--大二进制不入库) 与 [TST-009](#tst-009--不提交生成目录与产物)。
