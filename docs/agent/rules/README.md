# Agent 规则集

> 本页是规则集的唯一入口。规则条文按主题分册，每条规则有**稳定 ID**
> （如 `DATA-001`、`TST-001`），可在 PR 描述、Issue 评论、提交信息中直接引用。
> 机器可读清单：[rules.json](rules.json) · 校验命令：`npm run check:rules`。

## 为什么有这套规则

本项目 100% 由 AI 编程代理产出（见 README「关于本项目（诚实说明）」），规则集就是
这个项目的**质量控制手段**，不是形式化的贡献指南。历史上反复出现的几类事故，
都在这里被固化成可引用的条目：

- 方块 id 重排 → 旧存档差分指错方块（DATA-001）
- 版本 bump 与断言拆成两个 commit → 主干红（DATA-005）
- Worker 侧 import three → 快照与 Greedy 回归一起崩（ARC-004）
- 为让测试变绿而放宽断言 → 绿灯来自错误行为（TST-001 / AGT-005）
- 文档各写一份 → 同一数字在四处漂移（DOC-002 / DOC-006）

## 怎么用

1. **开工前**：读本页的总表，按主题打开对应分册（不必通读全文）。
2. **提 PR 前**：对照 [docs/TESTING.md](../../TESTING.md) 与本册「改动自查」清单。
3. **评审时**：用规则 ID 标注依据，例如「违反 DATA-001：内置方块 id 不得重排」。
4. **改规则时**：编辑分册正文 → 跑 `npm run check:rules -- --write` 重生成清单与总表。

## 级别定义

| 级别       | 含义                             | 违反后果                             |
| ---------- | -------------------------------- | ------------------------------------ |
| **MUST**   | 必须遵守，无例外                 | PR 会被要求返工；CI 门禁可拦的当场拦 |
| **SHOULD** | 强烈建议，偏离时在 PR 里说明理由 | 评审时讨论                           |
| **MAY**    | 可选做法                         | 无                                   |

## 规则总表

下表由 `npm run check:rules -- --write` 生成，请勿手工编辑。

| 分组 | 分册 | 条数 | MUST | 规则 ID |
| ---- | ---- | ---- | ---- | ------- |

<!-- RULES:START -->

| WF | [工作流](workflow.md) | 9 | 8 | WF-001 / WF-002 / WF-003 / WF-004 / WF-005 / WF-006 / WF-007 / WF-008 / WF-009 |
| ARC | [架构](architecture.md) | 11 | 10 | ARC-001 / ARC-002 / ARC-003 / ARC-004 / ARC-005 / ARC-006 / ARC-007 / ARC-008 / ARC-009 / ARC-010 / ARC-011 |
| DATA | [数据完整性](data-integrity.md) | 10 | 10 | DATA-001 / DATA-002 / DATA-003 / DATA-004 / DATA-005 / DATA-006 / DATA-007 / DATA-008 / DATA-009 / DATA-010 |
| TST | [测试与门禁](testing.md) | 11 | 9 | TST-001 / TST-002 / TST-003 / TST-004 / TST-005 / TST-006 / TST-007 / TST-008 / TST-009 / TST-010 / TST-011 |
| DOC | [文档纪律](documentation.md) | 11 | 7 | DOC-001 / DOC-002 / DOC-003 / DOC-004 / DOC-005 / DOC-006 / DOC-007 / DOC-008 / DOC-009 / DOC-010 / DOC-011 |
| GIT | [分支与发布](git-and-release.md) | 9 | 9 | GIT-001 / GIT-002 / GIT-003 / GIT-004 / GIT-005 / GIT-006 / GIT-007 / GIT-008 / GIT-009 |
| AGT | [Agent 守则](agent-conduct.md) | 13 | 10 | AGT-001 / AGT-002 / AGT-003 / AGT-004 / AGT-005 / AGT-006 / AGT-007 / AGT-008 / AGT-009 / AGT-010 / AGT-011 / AGT-012 / AGT-013 |
| EXP | [实验与性能](experiment-and-performance.md) | 8 | 7 | EXP-001 / EXP-002 / EXP-003 / EXP-004 / EXP-005 / EXP-006 / EXP-007 / EXP-008 |

<!-- RULES:END -->

## 分册说明

| 分册                                                           | 主题                        | 何时必读                 |
| -------------------------------------------------------------- | --------------------------- | ------------------------ |
| [workflow.md](workflow.md)                                     | 从开工到合并的全过程        | 任何改动开始前           |
| [architecture.md](architecture.md)                             | 分层、依赖方向、配置表      | 动 `src/` 时             |
| [data-integrity.md](data-integrity.md)                         | 方块 id、图集、存档、版本号 | 加内容、改存档、动版本时 |
| [testing.md](testing.md)                                       | 测试怎么写、门禁怎么过      | 加测试、改断言时         |
| [documentation.md](documentation.md)                           | 文档分层、真源、索引、归档  | 写文档、移动文档时       |
| [git-and-release.md](git-and-release.md)                       | 分支、提交、合并、发布      | 提 PR、打 tag 时         |
| [agent-conduct.md](agent-conduct.md)                           | Agent 的行为守则            | 自动化 Agent 开工前      |
| [experiment-and-performance.md](experiment-and-performance.md) | 受控实验、性能守卫          | 动渲染 / 性能时          |

## 与其它文档的关系

| 文档                                                      | 关系                                           |
| --------------------------------------------------------- | ---------------------------------------------- |
| [AGENTS.md](../../../AGENTS.md)                           | Agent 入口：命令、目录地图、数据地图、规则索引 |
| [docs/PROJECT-EXPERIENCE.md](../../PROJECT-EXPERIENCE.md) | 硬规则索引（历史入口，现指向本规则集）         |
| [docs/experience/](../../experience/)                     | 踩坑背景与原理推导，规则条目按需链接过去       |
| [RUNBOOK.md](../RUNBOOK.md)                               | 运作手册：日常排查与操作步骤                   |
| [docs/TESTING.md](../../TESTING.md)                       | 测试体系与各测试组职责                         |

规则条文与背景材料是分离的：规则页只写「必须怎么做」和判定标准（要短、要能读完），
背景与实测数据放在 `docs/experience/` 与专题文档。

## 维护

- 新增 / 修改规则：编辑分册 → `npm run check:rules -- --write` → 提交分册 + `rules.json` + 本页总表（同一个 commit）。
- 校验：`npm run check:rules` 会检查 ID 唯一性、级别合法性、正文非空、清单是否过期、
  索引是否覆盖全部规则、交叉引用锚点是否可解析，以及入口文档是否指向本规则集。
