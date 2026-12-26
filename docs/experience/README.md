# 踩坑背景与原理（experience）

> 本目录是**背景材料**：规则（[../agent/rules/](../agent/rules/README.md)）说「必须怎么做」，
> 这里说「为什么」——踩过的坑、原理推导、实测数据。规则页要短到能读完，背景放这里。

| 文档                                                         | 内容                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| [version-release.md](version-release.md)                     | 双轨版本源、bump 与断言同 commit、合并纪律、tag / Release 成对 |
| [blocks-atlas.md](blocks-atlas.md)                           | 方块 id 只追加、图集 tile 只追加、地形配置表与阶段顺序         |
| [worker-snapshot.md](worker-snapshot.md)                     | 数据 / 渲染解耦、配置失效、快照契约、Worker 池回退、编辑差分   |
| [ecology-drops.md](ecology-drops.md)                         | 确定性掉落、纯数据模块进快照、生态存档、堆肥标脏、生态扩展点   |
| [plugin-save.md](plugin-save.md)                             | 输入状态机、插件生命周期、权限护栏、存档竞态、内容注册时机     |
| [experiment-diagnostics.md](experiment-diagnostics.md)       | 受控实验、冻结场景、运行时诊断、大二进制不入库                 |
| [performance-optimizations.md](performance-optimizations.md) | 性能优化实践指南：先测量后修改、行为等价、热点清单             |
| [ci-preload-diagnosis.md](ci-preload-diagnosis.md)           | 移动端首屏预载 resident=57 成因定位（2026-12-04）              |
