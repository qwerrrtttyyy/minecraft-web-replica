# docs/ 统一索引

本页是 `docs/` 的导航。**规则正文**在 [agent/rules/](agent/rules/README.md)（81 条，带稳定 ID）；
命令与数据速查见根目录 [AGENTS.md](../AGENTS.md)；版本沿革见 [CHANGELOG.md](../CHANGELOG.md)。

> 本索引由 `npm run check:docs` 守卫：`docs/` 下（归档区除外）的每一篇文档，都必须在本页
> 或它所属目录的索引页里登记。新增文档漏登记 = CI 红灯，不会再有「写了但没人找得到」的孤岛。

## 怎么找文档

| 你要做的事                   | 去哪里                                |
| ---------------------------- | ------------------------------------- |
| 了解项目是什么、怎么跑起来   | [README.md](../README.md)             |
| 动手前确认规则与硬约束       | [agent/rules/](agent/rules/README.md) |
| 查某项玩法 / 内容细节        | [features/](features/)                |
| 理解分层、服务契约与渲染管线 | [ARCHITECTURE.md](ARCHITECTURE.md)    |
| 写测试、跑门禁               | [TESTING.md](TESTING.md)              |
| 排查运行时问题、查操作手册   | [agent/RUNBOOK.md](agent/RUNBOOK.md)  |
| 查版本变更与修复记录         | [CHANGELOG.md](../CHANGELOG.md)       |
| 追溯历史计划、规格与审计     | [archive/](archive/)                  |

## 活文档

| 文档                                                                                 | 管什么                                                                                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)                                                   | 分层设计、三大服务契约、插件生命周期、网格化 / 地形管线、缺陷修复原理                                                           |
| [MOD-SYSTEM.md](MOD-SYSTEM.md)                                                       | mod 系统：已定决策、启动时序契约、失败降级、id / 图集天花板与后续阶段                                                           |
| [RUST_PLUGIN_V2.md](RUST_PLUGIN_V2.md)                                               | Rust 插件 V2：两种 WASM 载体、编译层服务注册、worldgen:column 矿脉扩展                                                          |
| [TESTING.md](TESTING.md)                                                             | 测试体系、Vitest 入口、各测试组职责与断言数                                                                                     |
| [EXPERIMENTS.md](EXPERIMENTS.md)                                                     | 3D 优化的受控实验：设置 / 原始数据 / 结论与复现                                                                                 |
| [PROJECT-EXPERIENCE.md](PROJECT-EXPERIENCE.md)                                       | 硬规则索引（旧入口，现指向规则集）                                                                                              |
| [releases.md](releases.md)                                                           | 兼容旧链接的 stub，版本内容统一指向 CHANGELOG.md                                                                                |
| [features/](features/)                                                               | 特性分册总览：方块、地形、生存、光照、联机、生态、扩展 API、移动端                                                              |
| [agent/](agent/)                                                                     | Agent 工作区：规则集、运作手册、任务卡、领域词表、Issue / triage 约定                                                           |
| [specs/](specs/)                                                                     | 现行设计规格（专题契约）                                                                                                        |
| [plans/](plans/)                                                                     | 现行执行计划                                                                                                                    |
| [experience/](experience/)                                                           | 踩坑背景、原理推导与性能实践                                                                                                    |
| [superpowers/specs/](superpowers/specs/2026-12-20-code-mod-and-plugin-bus-design.md) | 现行专题设计：P3 代码 mod 与插件通信总线                                                                                        |
| [superpowers/plans/](superpowers/plans/2026-12-20-code-mod.md)                       | 现行专题执行计划：[代码 mod](superpowers/plans/2026-12-20-code-mod.md) / [插件总线](superpowers/plans/2026-12-20-plugin-bus.md) |

## 归档

- [archive/plans/](archive/plans/)：已完成或被取代的执行计划（含技术整肃、地脉苏醒调度、
  村民与村庄调度）。
- [archive/specs/](archive/specs/)：历史设计规格。
- [archive/audits/](archive/audits/)：代码审查报告。

归档件只作沿革参考，不是现状口径。每一份都在文首标注了状态与取代关系。

> 仓库根目录的 [README.md](../README.md) / [README_EN.md](../README_EN.md) /
> [AGENTS.md](../AGENTS.md) / [CHANGELOG.md](../CHANGELOG.md) 不属于 `docs/`，但在本索引中
> 一并给出入口。
> 非官方学习项目，与 Mojang / Microsoft 无关。
