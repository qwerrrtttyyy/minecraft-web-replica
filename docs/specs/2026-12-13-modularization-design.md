# 组装根模块化与解构拆分设计

日期：2026-12-13 · 状态：已批准（方案1，用户确认）· 路线：纯重构，零行为改动

## 意图与为什么

`src/main.ts` 是 3573 行的上帝组装根，同时承担：Engine/渲染器创建、设置与 URL 参数、存档读写、世界/区块/天空/光照、实体/AI/全部行为树注册、生存状态与玩家、输入边缘处理（processEdges）、全部游戏系统（火/暖/寒/热/干旱/沙暴/地质/植物/风）的 scheduler 接线、HUD/熔炉/交易/营火/JEI 面板、巨大的 CraftAPI 适配器、插件注册与启用、运行时诊断、`beforeunload` 存档、`__mc` 调试钩子。

`src/services/` 的服务层（EventService / PluginService / ServiceContainer / PerfService / FrameScheduler / TOKENS）已建，但业务对象仍是 `boot()` 的闭包局部变量，插件与测试无法访问或替换，任何横切逻辑都得改 `main.ts`，与 `ARCHITECTURE.md` 规定的 `main → services → 业务模块` 单向依赖在组装根处形同虚设。

本次更新把 `main.ts` 拆成职责聚焦、可独立测试的领域模块，`main.ts` 本身退成薄的 composition root：**建服务 → 注入依赖 → 启插件 → 启动循环**。不改运行时行为、不改公开 API、`window.CraftAPI`、`__mc` 与现有事件语义全部保留。

## 目标 / 非目标 / 反目标

### 目标

1. 新增 `src/bootstrap/` 目录，按领域拆分组装根：`base`、`world`、`survival`、`entities`、`systems`、`ui`、`save`、`api`、`edges`、`wire`、`frame`、`ctx`。
2. `main.ts` 只保留 composition root：创建 Engine/services、顺序调用各 bootstrap `build`、执行 `wire` 跨模块接线、注册 scheduler 系统、启动 engine、页卸载与 `__mc` 钩子。
3. 各模块间依赖经显式 `BootstrapCtx` 与 `*Parts` 接口传递，不再依赖 `boot()` 闭包；插件通过 `ctx.services.require(TOKEN)` 取用，不 import 引擎内部实现。
4. 行为不变：所有事件订阅、面板打开/关闭、存档读写、诊断采样、URL 参数语义与现有测试完全一致。
5. `npm run typecheck`、`npm run build`、`npm run verify` 全绿；无新增测试入口（重构不改行为，不新增断言）。

### 非目标

- 不改方块 id、图集、Worker 快照契约、输入状态机规则（processEdges 搬家后行为不变）。
- 不新增群系、方块、内容或存档字段。
- 不改 `CraftAPI` 对外签名与 `window.CraftAPI` / `__mc` 形状（`__mc` 仍暴露 engine/player/world/chunks/sky/input/hud/entities/atlas/registry/sound/particles/postFx/tntList/survival/drops/botany/falling/arrows/fire/smelting/weather/cold/coldWave/weatherParticles/photo/worldType/terrainMode/services/events/plugins/api/wasm/perf/scheduler/diagnostics 及测试钩子）。
- 不改 `test/` 既有用例。

### 反目标

- 不按功能纵向切片（火焰/暖/寒等跨功能依赖多，极易制造循环引用，与单向原则打架）。
- 不只提纯工具函数（上帝函数本体不动，核心问题未解决）。
- 不在拆分阶段顺手改任何业务逻辑。

## 约束（硬规则，均遵守）

| 规则                                                               | 出处                 | 本次如何满足                                                     |
| ------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------- |
| 方块 id 只追加                                                     | blocks-atlas.md      | 未动方块注册                                                     |
| 数据/渲染解耦，Worker 仅 import MeshSource/MeshSnapshot            | worker-snapshot.md   | 未动 mesher/Worker                                               |
| 输入状态机：暂停/死亡/返回标题 `input.reset()`，`keyup` 无条件处理 | plugin-save.md       | processEdges 搬至 `edges.ts`，行为不变                           |
| 版本双轨，只动 VERSION，RELEASE 保持 v1                            | version-release.md   | 本次是重构，不推进版本                                           |
| 插件只依赖 PluginContext，不 import 引擎内部                       | ARCHITECTURE.md §3.3 | bootstrap 不改插件契约，BuiltinDeps 仍经 TOKENS.BuiltinDeps 提供 |
| 存档竞态：dirtyVersion + saveSeq                                   | plugin-save.md       | collectSave/saveNow/markDirty 搬至 `save.ts`，逻辑不变           |
| 新增纯逻辑测试入口登记 scripts/test-suites.mjs                     | AGENTS.md §4         | 本次不新增测试入口                                               |

## 方案（方案1，细化）

新增 `src/bootstrap/`，每个文件负责一个领域，导出 `buildXxx(ctx): XxxParts`。`ctx` 是 `BootstrapCtx`，持有已建好的基础对象（engine、services、settings、URL 参数等），各模块只读 ctx 中已建对象，不互相直接 import 实现（跨模块引用在 `wire` 阶段通过 parts 对象完成）。

两阶段：

- **build**：各模块独立 `new` 自身对象，只依赖 ctx 中已建对象；返回 `XxxParts`。
- **wire**：所有跨模块事件订阅、回调、交叉引用统一在 `wire.ts` 完成（如 `fire` 需 `hud.campfireOpen`、`warmth` 需 `survival` 与 `isHeatAt`、`geoQueue` 需 `world`/`registry` 等）。

### 模块划分与职责

| 模块     | 文件          | 职责                                                                                                                                                | 返回 Parts 包含                                                                                                                                                     |
| -------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ctx      | `ctx.ts`      | `BootstrapCtx` 定义 + 各 `Parts` 接口                                                                                                               | —                                                                                                                                                                   |
| base     | `base.ts`     | Engine、services、Settings、URL 参数、wasm、PostFX、quality governor、particles/weatherParticles                                                    | engine, services, settings, perfProfile, benchMode, postFx, qualityGovernor, particles, weatherParticles, wasm, atlas?                                              |
| world    | `world.ts`    | BlockRegistry/registerBuiltinBlocks、TextureAtlas、DefaultGenerator、World、ChunkManager、Sky、PlanetJourney                                        | registry, atlas, generator, world, chunks, sky, journey, idOf                                                                                                       |
| survival | `survival.ts` | SurvivalState、hotbar/creativeSlots、Smelting                                                                                                       | survival, hotbar, smelting, craftingHost?                                                                                                                           |
| entities | `entities.ts` | EntityManager、AIService、行为树注册、DropManager、ArrowManager、FallingSystem、TNT 列表                                                            | entities, aiService, drops, arrows, falling, tntList                                                                                                                |
| systems  | `systems.ts`  | Fire/Warmth/Cold/Heat/Aridity/DesertHeat/Weather/ColdWave/HeatWave/DustStorm/SandStorm/Geology/Wind/Botany/FlowerParticles/GeoWriteQueue + 强度闭包 | fire, warmth, cold, heat, aridity, desertHeat, weather, coldWave, heatWave, dustStorm, sandStorm, geology, wind, botany, flowerParticles, geoQueue, *Intensity 闭包 |
| ui       | `ui.ts`       | HUD、FurnacePanel、TradePanel、PhotoMode、TouchControls、PanelHost、JeiPanel、CrackOverlay、BlockHighlight + 各面板 open/close                      | hud, furnacePanel, tradePanel, photo, touch, panelHost, jeiPanel, crackOverlay, highlight, openMenu/resumeGame/...                                                  |
| save     | `save.ts`     | 存档 provider、saved/loadWarning、collectSave/saveNow/applySaveData/markDirty/dirtyVersion/saveSeq、PluginSaveBag                                   | provider, saved, loadWarning, collectSave, saveNow, applySaveData, markDirty, pluginBag, dirtyVersion/saveSeq                                                       |
| api      | `api.ts`      | CraftAPI 大适配器 + window.CraftAPI 挂载                                                                                                            | api                                                                                                                                                                 |
| edges    | `edges.ts`    | processEdges 输入边缘处理                                                                                                                           | processEdges                                                                                                                                                        |
| wire     | `wire.ts`     | 所有跨模块事件订阅与回调接线（fire:ignite/extinguish、block:break 熔炉掉落/花瓣、plant:bloom、geo 事件、冷暖/天气/系统与 sky/chunks/hud 联动等）    | —                                                                                                                                                                   |
| frame    | `frame.ts`    | 把各系统 update 注册到 scheduler（各 scheduler.add 调用）                                                                                           | —                                                                                                                                                                   |

> 后续变更（本文档为当时设计快照）：`PostFX` 于 1.6.11 P1、`quality governor` 与相关画质档位接线
> 于 1.6.11 P2 整体移除，`base` / `ctx` 不再持有对应字段。

`main.ts` 剩余职责（composition root，预计 <200 行）：

1. 创建 uiRoot、orientation gate
2. 解析 URL 参数，创建 Engine（失败降级提示）
3. `createServices()`，创建 PostFX、设置 scheduler 预算、quality governor
4. 顺序调用 `buildBase/buildWorld/buildSurvival/buildEntities/buildSystems/buildUI/buildSave/buildApi/buildEdges`，填入 ctx
5. 调用 `wireAll(ctx, parts)` 做跨模块接线
6. 调用 `registerFrameSystems(ctx, parts)` 把系统注入 scheduler
7. `engine.addSystem(frame)`，`chunks.initialLoad`，标题或自动进入世界，`engine.start()`，`diagnostics.start()`
8. benchMode 基准
9. pagehide/visibilitychange 卸载保存、teardown
10. `__mc` 调试钩子（形状不变）
11. `void boot()`

### 已决定的 how

- 形状/命名：`src/bootstrap/ctx.ts`、`src/bootstrap/{base,world,survival,entities,systems,ui,save,api,edges,wire,frame}.ts`；函数名 `buildXxx`；`Parts` 接口以 `XxxParts` 结尾。
- `BootstrapCtx` 持有只读基础对象，不随 build 递增，避免隐式耦合；跨模块引用经 `wire.ts` 显式完成。
- `processEdges`、`__mc`、`window.CraftAPI`、CraftAPI 大适配器一并拆进 `edges.ts`/`debug.ts`（合并在 edges 与 api）/`api.ts`，行为与签名不变。
- 内置插件与 modPlugins 的 register/enable 保留在 `main.ts` 的 composition root 末尾（属于“启插件”职责，与 bootstrap 的对象建立分开）。
- 版本号、RELEASE、test-suites.mjs、package.json verify 链均不动。

## 留给 builder 的

- 各 `buildXxx` 内部的变量拆分与导入语句，按 main.ts 现有代码逐块搬迁，不改逻辑。
- `wire.ts` 需把 main.ts 中所有 `events.on(...)`、面板 open/close、系统与 sky/chunks/hud 的联动逐一迁移，保证事件订阅集合与执行顺序不变。
- `frame.ts` 需把 main.ts 中全部 `scheduler.add({...})` 迁移，phase/priority/tier/maxDeferFrames 与 update 内容不变。
- `main.ts` 重写后需保留对 `window.CraftAPI`、`__mc`、`engine.start()`、`diagnostics.start()`、卸载保存的全部现有行为。
- 完成后运行 `npm run typecheck && npm run build && npm run verify`，要求 100% 全绿；若有新增未导出符号供测试使用，再按 AGENTS.md §4 登记 `scripts/test-suites.mjs`（本预计不需要）。
