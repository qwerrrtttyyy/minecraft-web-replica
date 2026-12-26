# Minecraft TS · 项目级经验与硬规则

> **规则正文已迁入 [agent/rules/](agent/rules/README.md)**（81 条，带稳定 ID，可直接在 PR 里引用）。
> 本页保留旧路径的兼容入口：规则分两层——**条文**在规则集，**背景与原理**在
> [experience/](experience/)。

TypeScript + three.js 的体素 Minecraft 复刻。运行时依赖为 three.js（渲染）与 qr-creator（按需加载），构建产物是单文件
`dist/index.html`。

## 硬规则：去规则集读

| 主题       | 规则分册                                                                               | 背景材料                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作流     | [agent/rules/workflow.md](agent/rules/workflow.md)                                     | [agent/RUNBOOK.md](agent/RUNBOOK.md)                                                                                                                                                                 |
| 架构       | [agent/rules/architecture.md](agent/rules/architecture.md)                             | [ARCHITECTURE.md](ARCHITECTURE.md)                                                                                                                                                                   |
| 数据完整性 | [agent/rules/data-integrity.md](agent/rules/data-integrity.md)                         | [experience/version-release.md](experience/version-release.md) · [experience/blocks-atlas.md](experience/blocks-atlas.md) · [experience/plugin-save.md](experience/plugin-save.md)                   |
| 测试与门禁 | [agent/rules/testing.md](agent/rules/testing.md)                                       | [TESTING.md](TESTING.md)                                                                                                                                                                             |
| 文档纪律   | [agent/rules/documentation.md](agent/rules/documentation.md)                           | [README.md](README.md)（索引守卫）                                                                                                                                                                   |
| 分支与发布 | [agent/rules/git-and-release.md](agent/rules/git-and-release.md)                       | [experience/version-release.md](experience/version-release.md)                                                                                                                                       |
| Agent 守则 | [agent/rules/agent-conduct.md](agent/rules/agent-conduct.md)                           | [agent/issue-tracker.md](agent/issue-tracker.md) · [agent/triage-labels.md](agent/triage-labels.md) · [agent/domain.md](agent/domain.md)                                                             |
| 实验与性能 | [agent/rules/experiment-and-performance.md](agent/rules/experiment-and-performance.md) | [EXPERIMENTS.md](EXPERIMENTS.md) · [experience/experiment-diagnostics.md](experience/experiment-diagnostics.md) · [experience/performance-optimizations.md](experience/performance-optimizations.md) |

## 基线命令

命令清单只在 [AGENTS.md 的「常用命令」](../AGENTS.md#1-常用命令)维护一份，本文件不再重复，
避免两份清单漂移。纯逻辑测试位于 `test/*.test.ts`，由 Vitest 直接消费 `src` TS
（CJS 快照机制已于 #54 淘汰，不再有 `test/logic` / `test/terrain-logic` 生成目录）。

## 主题背景

| 主题        | 子页                                                                               | 涵盖                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 版本发布    | [experience/version-release.md](experience/version-release.md)                     | 双轨版本源、bump 与断言同 commit、合并纪律、tag / Release 成对                                                         |
| 方块图集    | [experience/blocks-atlas.md](experience/blocks-atlas.md)                           | 方块 id 只追加（内置 328 种 / 最大 id 364，插件植物 190~197，新内置从 365 起）、图集 tile 只追加、地形配置表与阶段顺序 |
| Worker 快照 | [experience/worker-snapshot.md](experience/worker-snapshot.md)                     | 数据 / 渲染解耦、配置失效、快照契约、Worker 池回退、编辑差分                                                           |
| 生态掉落    | [experience/ecology-drops.md](experience/ecology-drops.md)                         | 确定性掉落、纯数据模块进快照、生态存档、堆肥标脏、生态扩展点                                                           |
| 插件存档    | [experience/plugin-save.md](experience/plugin-save.md)                             | 输入状态机、插件生命周期、权限护栏、存档竞态、内容注册时机                                                             |
| 实验诊断    | [experience/experiment-diagnostics.md](experience/experiment-diagnostics.md)       | 受控实验、冻结场景、运行时诊断、大二进制不入库                                                                         |
| 性能优化    | [experience/performance-optimizations.md](experience/performance-optimizations.md) | 光照 initChunk 种子扫描上界、runQueue 时间检查频率、selectEvictions 扫描节流、粒子空转跳过、透明排序                   |
| CI 排查     | [experience/ci-preload-diagnosis.md](experience/ci-preload-diagnosis.md)           | 移动端首屏预载 resident=57 成因定位（2026-12-04）                                                                      |
| mod 系统    | [MOD-SYSTEM.md](MOD-SYSTEM.md)                                                     | 已定决策、启动时序契约、失败降级、id / 图集天花板与后续阶段                                                            |

「常见排查」已并入 [RUNBOOK 的「常见问题」](agent/RUNBOOK.md#常见问题)。
