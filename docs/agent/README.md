# Agent 工作区

> 本目录是 Agent（AI 编程代理与协作流程）的工作区。**规则正文**从这里开始读：
> [rules/README.md](rules/README.md)。

| 内容                                 | 说明                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| [rules/README.md](rules/README.md)   | **规则集**：81 条规则，8 个主题分册，稳定 ID，机器可读清单 + CI 门禁                                       |
| [rules/rules.json](rules/rules.json) | 机器可读清单（由 `npm run check:rules -- --write` 生成）                                                   |
| [RUNBOOK.md](RUNBOOK.md)             | 运作手册：开发流程、基线命令、运行时诊断、常见问题                                                         |
| [tasks/](tasks/)                     | 任务卡（`touch.allow` / `touch.deny` / `outputs` 契约），用 `python3 docs/agent/validate.py --strict` 校验 |
| [domain.md](domain.md)               | 领域文档约定（GLOSSARY / ADR 懒创建）                                                                      |
| [issue-tracker.md](issue-tracker.md) | Issue / 规格的存放位置与 `gh` CLI 操作手册                                                                 |
| [triage-labels.md](triage-labels.md) | 五种标准 triage 角色                                                                                       |

## 规则分册

| 分册                                                                       | 主题                        |
| -------------------------------------------------------------------------- | --------------------------- |
| [rules/workflow.md](rules/workflow.md)                                     | 从开工到合并的全过程        |
| [rules/architecture.md](rules/architecture.md)                             | 分层、依赖方向、配置表      |
| [rules/data-integrity.md](rules/data-integrity.md)                         | 方块 id、图集、存档、版本号 |
| [rules/testing.md](rules/testing.md)                                       | 测试怎么写、门禁怎么过      |
| [rules/documentation.md](rules/documentation.md)                           | 文档分层、真源、索引、归档  |
| [rules/git-and-release.md](rules/git-and-release.md)                       | 分支、提交、合并、发布      |
| [rules/agent-conduct.md](rules/agent-conduct.md)                           | Agent 行为守则              |
| [rules/experiment-and-performance.md](rules/experiment-and-performance.md) | 受控实验、性能守卫          |

## 任务卡

任务卡是 Agent 的工作单元，字段含义：

| 字段                           | 含义                                   |
| ------------------------------ | -------------------------------------- |
| `id` / `title` / `description` | 任务标识与说明                         |
| `touch.allow`                  | 允许改动的路径白名单；越界要先改任务卡 |
| `touch.deny`                   | 明确禁止改动的路径                     |
| `outputs`                      | 验收产出，逐条由校验器机械检查         |

校验：`npm run check:tasks`（= `python3 docs/agent/validate.py --strict`），CI 阶段 1 执行。
