# 规则集 · 数据完整性（DATA）

> 规则索引：[README.md](README.md) · 背景材料：[blocks-atlas.md](../../experience/blocks-atlas.md)
> · [version-release.md](../../experience/version-release.md) · [plugin-save.md](../../experience/plugin-save.md)

本册约束**不可逆**的数据：方块 id、图集槽位、存档格式、版本号。破坏其中任何一条，
旧存档就会错位或无法载入——这类事故无法靠后续代码修复。

### DATA-001 · 方块 id 只追加

**级别**：MUST

内置方块 id 一律末位追加，不得调整、重排或复用。当前内置方块（含雪层变体与 7 级流水）**360** 种、最大 id **396**，
下一个新内置方块从 **397** 起。旧存档的 `edits` 差分按 id 指向方块，重排会让旧存档
指错方块。新增后同步 `test/terrain-system` 的 id 断言与 [docs/TESTING.md](../../TESTING.md)。

### DATA-002 · mod id 分配器起点随内置顺延

**级别**：MUST

mod 自动分配器 `MOD_BLOCK_ID_START` 必须随内置方块增长同步顺延（当前 397，
容量 65139，即 397~65535）。内置占满某段后必须更新起点与容量断言，否则 mod 方块
会与内置 id 撞车。

### DATA-003 · 图集 tile 只追加

**级别**：MUST

新 painter 必须注册在全部既有 painter 之后，既有 tile 索引保持不变——旧存档的
`edits` 与物品引用指向 tile 索引，重排会让纹理错位。新增物品纹理同样末位追加。

### DATA-004 · 版本双轨单一来源

**级别**：MUST

`src/core/version.ts` 是唯一版本源：`VERSION`（非正式版 `X.Y.Z`）与 `RELEASE`
（正式版 `vN`）分开维护。日常迭代只推进 `VERSION`；`RELEASE` 仅在发布正式版时推进。
`package.json` 只跟 `VERSION` 一致。

### DATA-005 · 版本 bump 与断言同 commit

**级别**：MUST

任何推进 `VERSION` 的 commit，必须在**同一个 commit** 内同步所有断言旧版本号的位置
（测试、README 版本行、文档）。禁止把 bump 与断言同步拆成两个 commit——中间的红色窗口
就是 2026-11-15 的教训。断言应动态读 `package.json` / `version.ts`，禁止硬编码版本字面量。

### DATA-006 · 源码不硬编码版本字面量

**级别**：MUST

`src/**/*.ts` 内禁止出现硬编码版本字符串，一律引用 `src/core/version.ts` 的导出。
`npm run check:version` 会机械扫描。

### DATA-007 · 存档格式向后兼容

**级别**：MUST

存档字段只增不删：新增字段必须可选，旧档按默认值补齐。破坏性变更必须走显式迁移
（如存档 v1 → v2 → v3 的分阶段解析），并且未知版本、非法对象一律拒绝而不是半吊子修复。
坏档按「无存档」处理，不得让玩家丢失进度以外的静默错误。

### DATA-008 · 存档写入是异步的

**级别**：MUST

保存是异步的：用 `dirtyVersion + saveSeq` 保证旧保存回调不会清掉新编辑的脏标记。
禁止「保存完成就无条件清脏」的写法。

### DATA-009 · 编辑差分按 chunkKey 分桶

**级别**：MUST

世界编辑差分必须按 chunkKey 分桶（支持负坐标与跨区块边界），存档导出与回放共用同一份
差分格式。不要把差分拍平成线性数组——大世界里会同时吃满内存与带宽。

### DATA-010 · 纯数据模块可进快照

**级别**：MUST

放进 Worker 快照的模块必须是无 three / 无 DOM 依赖的纯数据或纯函数（如掉落判定、
植物特性）。有渲染或 DOM 副作用的逻辑留在主线程侧。
