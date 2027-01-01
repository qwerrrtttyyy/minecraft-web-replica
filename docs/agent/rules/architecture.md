# 规则集 · 架构（ARC）

> 规则索引：[README.md](README.md) · 背景材料：[docs/ARCHITECTURE.md](../../ARCHITECTURE.md)

本册约束代码分层与依赖方向。设计原理与管线细节见
[docs/ARCHITECTURE.md](../../ARCHITECTURE.md)，这里只钉死「不能怎么写」。

### ARC-001 · 依赖方向单向

**级别**：MUST

依赖方向严格单向：`main → services → 业务模块`。业务模块之间不互相 import 内部实现；
跨模块协作走服务容器注入或事件。禁止出现反向依赖形成的环。

### ARC-002 · api/ 只做薄适配

**级别**：MUST

`src/api/` 是对外门面，只做旧签名兼容与命名空间转接（`plugins` / `events` 等），
不实现业务逻辑。新能力要同时出现在 `CraftAPI` 命名空间与插件上下文中时，实现放服务层，
`api/` 只做转发。

### ARC-003 · 插件只依赖 PluginContext

**级别**：MUST

插件代码只能通过 `PluginContext` 访问世界 / 玩家 / 存档 / 事件能力，禁止 import 引擎
内部实现（`src/world/*`、`src/player/*` 等）。未声明的写能力在插件上下文里会直接抛错
——这是护栏，不要用 `as any` 绕过。

### ARC-004 · Worker 侧只依赖纯数据

**级别**：MUST

Worker 侧只允许依赖 `MeshSource` / `MeshSnapshot` 纯数据，**禁止 import three /
World / TextureAtlas**。主线程与 Worker 共用同一份 `mesher.ts`。破坏这条会同时破坏
快照保真测试与 Greedy 等价性测试。

### ARC-005 · 装配根只做装配

**级别**：MUST

装配根（`src/bootstrap/`）只负责「建服务 → 注入依赖 → 启插件 → 启动循环」。
业务逻辑、规则表、数值表不放进装配根。`src/main.ts` 保持为薄入口。

### ARC-006 · 配置表优先于分支散落

**级别**：MUST

地表 / 填充 / 花草 / 浅滩黏土 / 仙人掌 / 甘蔗一律写进 `BIOME_PROFILES`；合成配方写进
`src/player/crafting.ts` 的 `CRAFTING_RECIPES`；数值写进 `src/core/tuning.ts`。
禁止在地形阶段或 UI 里散落 `if (biome === ...)` / `switch (blockId)` 这类分支。

### ARC-007 · 纯逻辑模块不碰 three 与 DOM

**级别**：MUST

掉落判定、繁殖规则、植物特性、寻路等需要单测的逻辑必须能脱离 three 与 DOM 运行，
这样才能进 Vitest 直接消费 `src` TS。把渲染 / DOM 调用从这类模块里拆出去。

### ARC-008 · 生成阶段顺序是契约

**级别**：MUST

`TERRAIN_STAGES = ['columns', 'ores', 'trees', 'decorate', 'structures']` 是对外契约。
插入新阶段必须同步更新阶段顺序断言（`test/terrain-system`）与相关文档。

### ARC-009 · 数值集中，不散落魔法数

**级别**：SHOULD

生存、火焰、温暖、食物、掉落等数值集中在 `src/core/tuning.ts` 等数值中心。
新增数值时先找归属位置，避免同一含义的常量在多处各写一份。

### ARC-010 · 新增高风险不变量加运行时检查

**级别**：MUST

新增高风险不变量优先加到 `src/diagnostics/RuntimeDiagnostics.ts`，并在
`test/diagnostics.test.ts` 补一条注入式回归，确保检查项不会静默失效。

### ARC-011 · 渲染通道与顶点布局是公开契约

**级别**：MUST

顶点属性布局（`aShade` / `aLight` / `aTileOrigin` / `aTint` / `aClimate`）与三通道网格划分
（不透明 / 半透明 / 水）被 Worker、mesher、快照测试共同依赖。改动布局必须同步
更新 `test/mesher` 的逐通道顶点总数基线与顶点布局说明。
