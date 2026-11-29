# 硬规则：Worker 与快照

> 索引：[PROJECT-EXPERIENCE.md](../PROJECT-EXPERIENCE.md) · 基线命令单表：[AGENTS.md](../../AGENTS.md#1-常用命令)

## 数据 / 渲染解耦

Worker 侧只允许依赖 `MeshSource` / `MeshSnapshot` 纯数据，禁止 import three / World / TextureAtlas。
主线程与 Worker 共用同一份 `mesher.ts`。

## Worker 配置失效

注册方块 / 纹理后必须让 `ChunkManager.invalidateConfig()` 重建并 `postConfig()` 到每个 Worker，
同时重排已有网格；Worker 会回传 `config-ack`，`chunks.configReady` 是运行时诊断的判据。

## 快照契约

带光照的网格快照必须同时拷贝 `data / sky / block` 三张缓冲；按 16³ section 序列化为
**18 层（16 层 + 上下各 1 层 halo）**，快照带 `y0` 用于把绝对 y 映射到行号；
`SnapshotMeshSource` 仍兼容旧 80/82 行全列布局。Greedy mask key 包含
`id | ao<<8 | sky<<10 | block<<14`，光照不同不合并。（v1.5.1 起 `sky / block` 写的是
**角点光照等级**而非邻居格光照，位布局不变；平滑光照下四角光照不一致的面必须退回逐面输出，
否则合并面只能带一份光、渐变会被抹平。角点光不需要新顶点属性，也不需要新的快照字段——
1 格 halo 已足够。）

## Worker 池构造

`createWorkerPool()` 任一构造失败必须整体 terminate 并回退主线程，禁止留下
「部分实例 + worker 模式」的残池；用 `test:worker-pool` 注入式回归验证。

## 编辑差分

分桶值存已解析的数值坐标（`BlockEdit`），字符串 key 只在 `recordEdit` 解析一次；
`ensureChunk` 不再逐条 `split(',')`。改动用 `test:edits` 覆盖负坐标与跨区块边界。
