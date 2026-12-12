# docs/ 统一索引

本页是 `docs/` 的统一导航。命令与最容易踩的硬规则摘要见仓库根目录
[AGENTS.md](../AGENTS.md)；版本沿革见 [CHANGELOG.md](../CHANGELOG.md)。

## 活文档

| 文档                                               | 管什么                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)                 | 分层设计、三大服务契约、插件生命周期、网格化 / 地形管线、缺陷修复原理              |
| [MOD-SYSTEM.md](MOD-SYSTEM.md)                     | mod 系统：七项已定决策、启动时序契约、失败降级、id / 图集天花板与后续阶段          |
| [PROJECT-EXPERIENCE.md](PROJECT-EXPERIENCE.md)     | 改代码前必读：硬规则索引与常见排查指针                                             |
| [TESTING.md](TESTING.md)                           | 测试体系、Vitest 入口、各测试组职责与断言数                                        |
| [GEO-UPDATE.md](GEO-UPDATE.md)                     | 地脉苏醒设计契约：应力轴 / 三灾害联动 / 改写口径 / 双真源 / 版本纪律               |
| [GEO-UPDATE-PLAN.md](GEO-UPDATE-PLAN.md)           | 地脉苏醒调度与版本轨草案（已实现，保留作沿革参考）                                 |
| [EXPERIMENTS.md](EXPERIMENTS.md)                   | 3D 优化的受控实验：设置 / 原始数据 / 结论与复现                                    |
| [RUST_PLUGIN_V2.md](RUST_PLUGIN_V2.md)             | Rust 插件 V2：两种 WASM 载体、编译层服务注册、worldgen:column 矿脉扩展             |
| [TECHNICAL-PURGE-PLAN.md](TECHNICAL-PURGE-PLAN.md) | 技术整肃计划：死代码 / 未使用导入 / 版本与测试口径清理，P0~P4 分期任务与验收标准   |
| [agent/RUNBOOK.md](agent/RUNBOOK.md)               | 运作手册：开发流程、基线命令、运行时诊断、常见问题                                 |
| [agent/tasks/](agent/tasks/)                       | 任务卡（`touch.allow` / `outputs` 契约），用 `python3 docs/agent/validate.py` 校验 |
| [agents/issue-tracker.md](agents/issue-tracker.md) | Issue / 规格的存放位置与 `gh` CLI 操作手册                                         |
| [agents/triage-labels.md](agents/triage-labels.md) | 五种标准 triage 角色                                                               |
| [agents/domain.md](agents/domain.md)               | 领域文档约定（GLOSSARY / ADR 懒创建）                                              |
| [releases.md](releases.md)                         | 兼容旧链接的 stub，版本内容指向 CHANGELOG.md                                       |

## 硬规则子页（PROJECT-EXPERIENCE.md 拆分）

| 子页                                                                         | 涵盖                                                                                                  |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [experience/version-release.md](experience/version-release.md)               | 双轨版本源、bump 与断言同 commit、合并纪律、tag / Release 成对                                        |
| [experience/blocks-atlas.md](experience/blocks-atlas.md)                     | 方块 id 只追加（内置最大 200，插件 190~197，新内置从 201 起）、图集 tile 只追加、地形配置表与阶段顺序 |
| [experience/worker-snapshot.md](experience/worker-snapshot.md)               | 数据 / 渲染解耦、配置失效、快照契约、Worker 池回退、编辑差分                                          |
| [experience/ecology-drops.md](experience/ecology-drops.md)                   | 确定性掉落、纯数据模块进快照、生态存档、堆肥标脏、生态扩展点                                          |
| [experience/plugin-save.md](experience/plugin-save.md)                       | 输入状态机、插件生命周期、权限护栏、存档竞态                                                          |
| [experience/experiment-diagnostics.md](experience/experiment-diagnostics.md) | 受控实验、冻结场景、运行时诊断、大二进制不入库                                                        |

## 归档

- [archive/superpowers/](archive/superpowers/)：历史 plan / spec（2026-11-28，功能多已落地，仅作沿革参考）。

> 仓库根目录的 [README.md](../README.md) / [CHANGELOG.md](../CHANGELOG.md) /
> [AGENTS.md](../AGENTS.md) 不属于 `docs/`，但在本索引中一并给出入口。
> 非官方学习项目，与 Mojang / Microsoft 无关。
