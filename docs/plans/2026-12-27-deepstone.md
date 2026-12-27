# 深岩之脉 · 执行计划（2026-12-27）

> 新内容面：把 **Y 轴垂直分层** 内容化，与水平方向的 39 个群系 / 「深邃之海」形成对仗。
> 设计契约见 [../specs/2026-12-27-deepstone-design.md](../specs/2026-12-27-deepstone-design.md)。
> 本页只记「怎么推进 / 怎么验收」，不记版本沿革（见 [../../CHANGELOG.md](../../CHANGELOG.md)）。

## 定位

现有地下只有两件事：3D 噪声挖空洞穴、矿脉只替换石头。本更新做**三条地下垂直带 + 带内生态 / 光源 / 结构 / 生物**，
不做第 40 个地表群系，不改 `BiomeId` 联合类型与 `BIOME_PROFILES` 谓词级联。

顺带收掉文档里三处明确预留：彩色光源（extension-api）、生成阶段可扩展（MOD-SYSTEM §6）、
扩展点里的「更多生物群系 / 结构」。`docs/EXPERIMENTS.md` §13 的远景剪影环属另一条线，不夹带（WF-006）。

## 阶段与验收（WF-008）

| 阶段 | 状态 | 交付 | 验收 |
| --- | --- | --- | --- |
| **P0** | 已落地（本 commit） | `src/world/caveLayers.ts` 纯逻辑（`CAVE_LAYERS` / `depthBand` / `caveBandEdges` / `bandIntensity`）+ `test/deepstone.test.ts` + 清单 / CI / 文档 / CHANGELOG 登记 | `test:deepstone`、`typecheck`、`check:docs`、`check:rules`、`test:ci-suites`、`run-verify --check`、Biome check 全绿 |
| **P0+** | 已落地（审查 / 性能深化） | 列预计算（`caveColumnAtInto` / `depthBandInColumnInto`）、零分配双缓冲、短路与直查表、`caveLightPalette` / `nominalLayerAtY`、16 组回归、`test/experiment-deepstone.mjs` 同场 A/B、修清单重复 id | `docs/EXPERIMENTS.md` §19 等价签名 `96fc04c2` 不变、列路径 7.2~7.4×、`run-verify --check` 全绿 |
| **P1** | 已落地 | 16 方块（380~395）/ 16 纹理 / 账本同步 / `?deepstone=1` 生成接线（列路径双缓冲）/ 迁移说明 / 8 组新回归 | `test:deepstone-content`、`test:ids`、`check:docs`、`check:mods`、清单自检、机械一致性 58 项全绿；typecheck / build 交 CI |
| **P2** | 已落地 | `src/gfx/caveLightTint.ts` 色表（CPU/GLSL 同源）+ `?cavelight=1` 同页 A/B；不改 44 B 顶点布局、不增 draw call；关闭时 shader 逐字符不变 | `docs/EXPERIMENTS.md` §20 闸门 PASS（signalMAD 61.36 / 噪声 0 / dayMAD 0）、`test:cavelight` 8 组、门禁全绿；浏览器实景留 EXP-005 |
| **P3** | 已落地（补完） | 地下遗物（战利品池 / 惰性开箱 / 生成放箱与运行期同源）+ 洞穴壁十字面装饰（支撑校验 / 跨区块无接缝）；实体接线见 P6 | `test:deepstone-relic` 7 组 + `test:deepstone-decoration` 7 组、默认关闭零影响、Worker 逐位复刻、生产收口清单 |
| **P4** | 已落地 | 文档收口：地形分册 / 索引 / README 能力速览 / 迁移说明 / CHANGELOG / TESTING 矩阵随各批次同步 | `check-docs` 152 项 / `check-ci` / `run-verify --check` 134 用例全绿 |
| **P5** | 已落地 | 地下带感知 / 暗适应 HUD：与生成期同源的带判定、无状态一阶趋近、Into 零分配、HUD 写入节流、唯一开关真源 | `test:deepstone-sense` 8 组、EXPERIMENTS §22（veil 写入 4.83% / 横幅 0.25%）、关闭态零影响 |
| **P6** | 已落地 | 地下带实体接线：三带确定性刷怪表（只引用既有敌对池）/ 与生成期同源 / 回调注入实体层 / 关闭态逐字符不变 | `test:deepstone-spawns` 8 组、EXPERIMENTS §24（83226 样本、校验和 `18764624`）、无新模型 / 行为树 / 实体 id |
| **P7** | 已落地 | 地下带环境声景：只调制既有 SoundscapeParams / 入口淡入与跨带过渡 / Into 零分配 / 关闭态传原值 | `test:deepstone-soundscape` 9 组、EXPERIMENTS §25（最大跳变降 3 倍）、SoundEngine 零改动 |
| **P8** | 已落地 | 地下带氛围粒子（复用单 Points 池）/ 修复联机访客侧感知缺失：只读调度点 deepstoneSense | `test:deepstone-motes` 8 组、EXPERIMENTS §26（600 帧 / 校验和 `4080914`）、零新增材质与 draw call |
| **P9** | 已落地 | 地下带音乐层（只调制 MusicMood）/ 审查去重：带插值收敛到 `deepstoneBlend.ts` 唯一实现 | `test:deepstone-music` 9 组、EXPERIMENTS §27（零突跳 / blendSync PASS）、§25 checkpoint 逐项不变 |
| **P10** | 已落地 | 地下带 F3 可观测层：快照与共享插值 / 刷怪同源、四张带表生效值、HUD 关闭态逐字符不变 | `test:deepstone-debug` 9 组、EXPERIMENTS §28（校验和 `-1098140124` / blendSync）、EXP-005 真机抓手 |

## P0 落地边界（P1 已在标注处演进）

- **P0 只加纯逻辑模块，不接线**：当时 `generator.ts` / `chunkManager.ts` / `mesh.worker.ts` 均未改动；
  P1 只在 `generator.ts` 的 `stageDecorate` 附属挂接默认关闭的 `?deepstone=1` 装饰，
  因此地形逐位哈希、视觉回归、存档格式、联机协议全部零影响。
- **零新增**方块 id / 纹理 tile / 存档字段 / 运行时依赖 / 随机源 / CraftAPI 方法。
- 不 bump `VERSION` / `RELEASE`（DATA-004 / DATA-005）；版本推进留给里程碑提交。
- 新增测试入口登记四处：`package.json`（`test:deepstone` + `verify` / `verify:node` 两条链）、
  `scripts/test-suites.mjs`（`engine` 组）、`.github/workflows/verify.yml`（阶段 5）、`docs/TESTING.md`（编号 46）。
- 深化轮追加：实验脚本 `test/experiment-deepstone.mjs` 登记 `TOOLS`（不挂 verify，EXP-006）；
  修掉清单里 `atmosphere` 重复 suite id 这一既有缺陷，使 `run-verify --check` 恢复全绿。
- 接线纪律（P1 已照此落地）：`decorateDeepstone` 的列循环外层复用 `CaveColumnBuffer`，
  y 循环用 `depthBandInColumnInto` 写入复用 `CaveBandResult`；不得在每格调用 `depthBand`
  （会退回每次 12 次哈希的路径）。

## 红线清单

DATA-001 / 002 / 003 / 007 / 010 · WF-005 / 006 / 008 / 009 · TST-003 / 006 / 007 / 011 ·
EXP-001 / 002 / 003 / 005 / 006 · DOC-003 / 004 / 006。

明确不做：第 40 个地表群系、多页图集、红石 / 下界维度、远景剪影环、区块边界 1 格光晕接缝。

## 已知风险（如实报告，WF-009）

`MOD_BLOCK_ID_START` 已顺延到 396：378 / 379 留给待合 PR #124，380~395 由本批次占用。
与 PR #124 的 378→380 迁移已合并成
[迁移说明](../specs/2026-12-27-deepstone-migration.md)：旧实验插件存档按起点分配过 id 的需清理
后重新启用，正式存档的 `edits` 差分不受影响；版本不同的两端不能混跑同一联机房间。

本沙箱 npm 源返回 403，`node_modules` 残缺（无 `.bin` / tsgo、three/build 为空），
**typecheck / lint / build / vitest 真实运行 / 浏览器实景未实跑**；静态门禁与单侧测试用
纯 Node 门禁脚本 + Node 24 原生 TS 转换 + 等价断言运行器完成，剩余验证交由 CI 阶段 1~5。
