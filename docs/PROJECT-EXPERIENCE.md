# Minecraft TS · 项目级经验与硬规则

TypeScript + three.js 的体素 Minecraft 复刻。运行时唯一依赖 three.js，构建产物是单文件
`dist/index.html`。本文件只保留**摘要与索引**；架构细节见 [ARCHITECTURE.md](ARCHITECTURE.md)，
运行手册（含常见排查）见 [agent/RUNBOOK.md](agent/RUNBOOK.md)。

## 基线命令

命令清单只在 [AGENTS.md 的「常用命令」单表](../AGENTS.md#1-常用命令)维护一份，
本文件不再重复，避免两份清单漂移。测试快照目录 `test/logic`、`test/terrain-logic`
由脚本现场生成，**不要手改、也不要提交**（已在 `.gitignore`）。

## 硬规则索引（按主题拆分）

改代码前按主题阅读对应子页；25 条硬规则已全部迁出本文件：

| 主题        | 子页                                                                               | 涵盖                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 版本发布    | [experience/version-release.md](experience/version-release.md)                     | 双轨版本源、bump 与断言同 commit、合并纪律、tag / Release 成对                                        |
| 方块图集    | [experience/blocks-atlas.md](experience/blocks-atlas.md)                           | 方块 id 只追加（内置最大 200，插件 190~197，新内置从 201 起）、图集 tile 只追加、地形配置表与阶段顺序 |
| Worker 快照 | [experience/worker-snapshot.md](experience/worker-snapshot.md)                     | 数据 / 渲染解耦、配置失效、快照契约、Worker 池回退、编辑差分                                          |
| 生态掉落    | [experience/ecology-drops.md](experience/ecology-drops.md)                         | 确定性掉落、纯数据模块进快照、生态存档、堆肥标脏、生态扩展点                                          |
| 插件存档    | [experience/plugin-save.md](experience/plugin-save.md)                             | 输入状态机、插件生命周期、权限护栏、存档竞态、内容注册时机                                            |
| 实验诊断    | [experience/experiment-diagnostics.md](experience/experiment-diagnostics.md)       | 受控实验、冻结场景、运行时诊断、大二进制不入库                                                        |
| 性能优化    | [experience/performance-optimizations.md](experience/performance-optimizations.md) | 光照 initChunk 种子扫描上界、runQueue 时间检查频率、selectEvictions 扫描节流、粒子空转跳过、透明排序  |
| mod 系统    | [MOD-SYSTEM.md](MOD-SYSTEM.md)                                                     | 七项已定决策、启动时序契约、失败降级、id / 图集天花板与后续阶段                                       |

「常见排查」已并入 [RUNBOOK 的「常见问题」](agent/RUNBOOK.md#常见问题)。
