# 组装根模块化与解构拆分 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `src/main.ts` 3573 行的上帝组装根拆成 `src/bootstrap/` 下按领域聚焦的模块，`main.ts` 退成薄的 composition root（建服务 → 注入依赖 → 启插件 → 启动循环），零行为改动。

**Architecture:** 方案1（按领域拆，一并拆）。新增 `src/bootstrap/{ctx,base,world,survival,entities,systems,ui,save,api,edges,wire,frame}.ts`。两阶段：`buildXxx(ctx)` 独立建对象并返回 `XxxParts`；`wireAll` 统一完成跨模块事件订阅与回调接线；`registerFrameSystems` 把系统注入 scheduler。依赖经显式 `BootstrapCtx` 与 `*Parts` 传递，单向、无闭包。

**Tech Stack:** TypeScript (strict), three.js（唯一运行时依赖），Vitest 直吃 src TS，现有 `src/services/` 服务层契约（ServiceContainer/EventService/PluginService/TOKENS）。

**Spec:** `docs/superpowers/specs/2026-12-13-modularization-design.md`（与本计划同行）。

## Global Constraints

- 方块 id 只追加、不动图集、不动 Worker 快照契约（docs/experience/blocks-atlas.md、worker-snapshot.md）。
- 输入状态机：`processEdges` 搬至 `edges.ts` 后行为不变（暂停/死亡/返回标题 `input.reset()`，`keyup` 无条件处理）。
- 版本双轨：只动 `VERSION` 非本次范围；本次是重构，`RELEASE` 保持 `v1`，不推进版本号。
- 插件只依赖 `PluginContext`，不 import 引擎内部实现；`BuiltinDeps` 仍经 `TOKENS.BuiltinDeps` 提供。
- 存档竞态 `dirtyVersion + saveSeq` 不变（`collectSave/saveNow/markDirty` 搬至 `save.ts`）。
- `CraftAPI` 对外签名、`window.CraftAPI`、`__mc` 形状不变。
- 不新增测试入口（重构不改行为）；`scripts/test-suites.mjs`、`package.json` verify 链不动。
- 完成后 `npm run typecheck`、`npm run build`、`npm run verify` 必须 100% 全绿。

## Review Focus

（由 spec 隐含但未直接有断言的容易出错的输入/条件，逐条 pinned 到任务）

1. `processEdges` 的事件类型集合与暂停/摄影/面板优先级顺序 → Task 10 `edges.ts`，现有 `test:smoke` / `test:options` 等浏览器实景会覆盖。
2. `window.CraftAPI` 与 `__mc` 暴露的全部字段与 getter → Task 9 `api.ts` + Task 13 `main.ts`，`__mc` 钩子被浏览器实景与控制台读取。
3. 跨模块事件订阅集合（`fire:ignite/extinguish`、`block:break` 熔炉掉落/花瓣、`plant:bloom`、geo 事件、冷暖天气与 sky/chunks/hud 联动）不能遗漏或重复订阅 → Task 11 `wire.ts`，`test:services` / `test:diagnostics` 部分覆盖。
4. `scheduler.add` 的 phase/priority/tier/maxDeferFrames 与 update 闭包内容不能变 → Task 12 `frame.ts`，`test:perf-services` 覆盖帧调度。
5. 存档保存的 `dirtyVersion`/`saveSeq`/`saveAcc`/`lastSaveOkAt` 竞态语义 → Task 8 `save.ts`，`test:save-v3` / `test:save-migration` 覆盖。
6. `BuiltinDeps` 字段全部提供给内置插件 → Task 13 `main.ts`，`test:services` 插件部分覆盖。

---

### Task 1: 创建 src/bootstrap/ctx.ts

**Files:**

- Create: `src/bootstrap/ctx.ts`

**Interfaces:**

- Consumes: 无（首个任务，定义基础类型）
- Produces:
  - `export interface BootstrapCtx`：持有已建基础对象（engine、services、settings、perfProfile、benchMode、aaParam 等 URL 参数、worldType/terrainMode 等）。各 `buildXxx` 只读 ctx，不互相 import 实现。
  - 各领域 `Parts` 接口声明：`BaseParts`, `WorldParts`, `SurvivalParts`, `EntityParts`, `SystemParts`, `UIParts`, `SaveParts`, `ApiParts`, `EdgesParts`（字段名与类型，Task 2~10 填充具体类型）。

- [ ] **Step 1: 写 `src/bootstrap/ctx.ts`**，只放接口与类型，不放运行时逻辑。
- [ ] **Step 2: 运行 `npm run typecheck`**，确认无新增错误（此时 ctx.ts 尚未被 import，应 0 新增错误）。

### Task 2: 创建 src/bootstrap/base.ts（基础：Engine/services/settings/wasm/PostFX/粒子）

**Files:**

- Create: `src/bootstrap/base.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`（来自 Task 1）
- Produces: `export function buildBase(ctx: BootstrapCtx): BaseParts`，`BaseParts` 含 `engine`, `services` (`{container, events, plugins, extensions, perf, scheduler}`), `settings`, `perfProfile`, `benchMode`, `postFx`, `qualityGovernor`, `particles`, `weatherParticles`, `wasm`, `atlas`（先于 world 建，供 world 用）、`uiRoot`。

- [ ] **Step 1: 写 `src/bootstrap/base.ts`**，把 main.ts 里 `new Engine`、URL 参数解析、`createServices()`、`new PostFX`、scheduler 预算、`new QualityGovernor`、`new Particles`、`new WeatherParticles`、`new WasmRuntime`、`wasm.init()`、`new TextureAtlas()` 搬迁，行为与签名不变。
- [ ] **Step 2: 运行 `npm run typecheck`**，确认 base.ts 自身无类型错误（未被 main import 前可能有未用导入警告，以 lint 为准）。
- [ ] **Step 3: Commit** `git add src/bootstrap/ctx.ts src/bootstrap/base.ts && git commit -m "bootstrap: add ctx + base module"`

### Task 3: 创建 src/bootstrap/world.ts（世界：registry/atlas/generator/world/chunks/sky）

**Files:**

- Create: `src/bootstrap/world.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`，`BaseParts`（engine, settings, atlas? — atlas 在 base 建，world 复用）
- Produces: `export function buildWorld(ctx: BootstrapCtx, base: BaseParts): WorldParts`，`WorldParts` 含 `registry`, `generator`, `world`, `chunks`, `sky`, `journey`, `idOf`。

- [ ] **Step 1: 写 `src/bootstrap/world.ts`**，把 main.ts 里 `new BlockRegistry`/`registerBuiltinBlocks`、`new DefaultGenerator`、`new World`、`new PlanetJourney`、`container.provide(TOKENS.World, world)`、`new ChunkManager`、`new Sky` 搬迁；`world.stageEdits` 在 save 模块有 `saved` 后统一调用（见 Task 8）。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/world.ts && git commit -m "bootstrap: add world module"`

### Task 4: 创建 src/bootstrap/survival.ts（生存：survival/hotbar/smelting）

**Files:**

- Create: `src/bootstrap/survival.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`（registry）
- Produces: `export function buildSurvival(ctx, base, worldParts): SurvivalParts`，`SurvivalParts` 含 `survival`, `hotbar`, `smelting`, `creativeSlots`。

- [ ] **Step 1: 写 `src/bootstrap/survival.ts`**，把 main.ts 里 `creativeSlots`、`hotbar`、`new SurvivalState`、`survival.mode = gameMode`、`saved?.survival && survival.restore(...)`、新手补给、`new Smelting()` 搬迁；`craftingHost` 在 ui 模块建（需 survival 与 registry）。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/survival.ts && git commit -m "bootstrap: add survival module"`

### Task 5: 创建 src/bootstrap/entities.ts（实体：entities/aiService/drops/arrows/falling/tnt）

**Files:**

- Create: `src/bootstrap/entities.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`
- Produces: `export function buildEntities(...): EntityParts`，`EntityParts` 含 `entities`, `aiService`, `drops`, `arrows`, `falling`, `tntList`。

- [ ] **Step 1: 写 `src/bootstrap/entities.ts`**，把 main.ts 里 `new EntityManager`、`new AIService`、`entities.setAIService`、`registerBasketball`、各 `aiService.registerType(...)`、`new DropManager`、`new ArrowManager`、`new FallingSystem`、`falling.onPlantDrop`、`falling.isBlocked`、`tntList: PrimedTnt[] = []`、`entities.onDrop` 搬迁。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/entities.ts && git commit -m "bootstrap: add entities module"`

### Task 6: 创建 src/bootstrap/systems.ts（运行系统：火/暖/寒/热/干旱/沙暴/地质/植物/风等）

**Files:**

- Create: `src/bootstrap/systems.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`, `EntityParts`
- Produces: `export function buildSystems(...): SystemParts`，含 `fire`, `warmth`, `cold`, `heat`, `aridity`, `desertHeat`, `weather`, `coldWave`, `heatWave`, `dustStorm`, `sandStorm`, `geology`, `wind`, `botany`, `flowerParticles`, `geoQueue` 及各强度闭包（`coldWaveIntensity` 等）、`geoTransient`/`geoDamageAcc`、`applyGeoWrite`/`enqueueGeoWrites`。

- [ ] **Step 1: 写 `src/bootstrap/systems.ts`**，把 main.ts 里各 `new XxxSystem(...)`、`new GeoWriteQueue()`、`new Botany(...)`、`DESERT_PLANT_RULES` 注册、`botany.setWindProvider`、强度闭包、`geoQueue`、`applyGeoWrite`、`enqueueGeoWrites` 搬迁；各系统 `enabled` 初始化留给 wire（需 settings）。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/systems.ts && git commit -m "bootstrap: add systems module"`

### Task 7: 创建 src/bootstrap/ui.ts（界面：hud/熔炉/交易/摄影/触控/面板宿主/JEI/裂纹/高亮）

**Files:**

- Create: `src/bootstrap/ui.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`, `EntityParts`, `SystemParts`
- Produces: `export function buildUI(...): UIParts`，含 `hud`, `furnacePanel`, `tradePanel`, `photo`, `touch`, `panelHost`, `jeiPanel`, `crackOverlay`, `highlight`，以及各面板的 open/close 函数（`openCampfire`/`closeCampfire`、`openFurnace`/`closeFurnace`、`openTrade`/`closeTrade`、`openCrafting`/`closeCrafting`、`openPalette`/`closePalette`、`openOptions`/`closeOptions`、`openMenu`/`resumeGame`、`quitToTitle` 等需与 main 状态机共享，见 Task 13 接口约定）。

- [ ] **Step 1: 写 `src/bootstrap/ui.ts`**，把 main.ts 里 `new HUD(...)` + 各 `on*` 回调、`new FurnacePanel`、`new TradePanel`、`new PhotoMode`、`new TouchControls`、`new PanelHost`、`new BlockHighlight`、`new CrackOverlay`、`jeiPanel` 搬迁；HUD 的大量 `on*` 回调涉及 main 状态机（mode/saveNow/resumeGame 等），在 wire 阶段通过 parts 与 main 的局部状态绑定。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/ui.ts && git commit -m "bootstrap: add ui module"`

### Task 8: 创建 src/bootstrap/save.ts（存档：provider/collectSave/saveNow/applySaveData/markDirty/pluginBag）

**Files:**

- Create: `src/bootstrap/save.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`
- Produces: `export function buildSave(...): SaveParts`，含 `provider`, `saved`, `loadWarning`, `collectSave`, `saveNow`, `applySaveData`, `markDirty`, `pluginBag`, `dirtyVersion`, `saveSeq`, `lastSaveOkAt`, `lastSaveFailToastAt`, `suppressUnloadSave`、`saveAcc`。

- [ ] **Step 1: 写 `src/bootstrap/save.ts`**，把 main.ts 里存档 provider 创建、`loadSaveResult`、`legacy/corrupt/transient-error` 处理、`mirror`（unload）处理、`pendingSeed`/`sessionStorage` 处理、`collectSave`、`saveNow`、`applySaveData`、`markDirty`、`dirtyVersion`/`saveSeq`、`saveAcc`、`debugAcc`、`pluginBag`、`container.provide(TOKENS.PluginSaveBag, pluginBag)`、`collectPluginData` 搬迁；`world.stageEdits(saved.palette, saved.edits)` 在 world 模块有 world 后在此调用（或由 Task 13 main 调用，保持两阶段顺序：plugins.enable 之后）。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/save.ts && git commit -m "bootstrap: add save module"`

### Task 9: 创建 src/bootstrap/api.ts（CraftAPI 大适配器）

**Files:**

- Create: `src/bootstrap/api.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`, `EntityParts`, `SystemParts`, `UIParts`, `SaveParts`
- Produces: `export function buildApi(...): ApiParts`，含 `api`；并在 main.ts 里 `container.provide(TOKENS.CraftAPI, api)`、`window.CraftAPI = api`、`events.emit('service:ready', ...)`。

- [ ] **Step 1: 写 `src/bootstrap/api.ts`**，把 main.ts 里 `createCraftAPI({...})` 的巨大适配器对象搬迁，全部字段与行为不变（`onBlockRegistered` 调用 `chunks.invalidateConfig()`、`rebuildContentIndex`、`setRenderDistance` 等全部保留）。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/api.ts && git commit -m "bootstrap: add api module"`

### Task 10: 创建 src/bootstrap/edges.ts（输入边缘处理 processEdges）

**Files:**

- Create: `src/bootstrap/edges.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`, `BaseParts`, `WorldParts`, `SurvivalParts`, `EntityParts`, `SystemParts`, `UIParts`, `SaveParts`, `ApiParts`
- Produces: `export function buildEdges(...): EdgesParts`，含 `processEdges` 函数；`processEdges` 读取 `input.consumeEdges()` 并分发，行为与 main.ts 原版逐字一致（pause/palette/jei/slot/camera/fly/pick/debug/hud/photo/tapBreak）。

- [ ] **Step 1: 写 `src/bootstrap/edges.ts`**，把 main.ts 里 `processEdges` 函数及其全部 `switch` 分支搬迁，不改判定逻辑与优先级。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/edges.ts && git commit -m "bootstrap: add edges module"`

### Task 11: 创建 src/bootstrap/wire.ts（跨模块事件订阅与回调接线）

**Files:**

- Create: `src/bootstrap/wire.ts`

**Interfaces:**

- Consumes: `BootstrapCtx` 与全部 `*Parts`
- Produces: `export function wireAll(ctx, parts): void`，把 main.ts 中所有 `events.on(...)`、面板 open/close、系统与 sky/chunks/hud 的联动、`fire:ignite` 播放 `sound.crackle`、`block:break` 熔炉掉落/花瓣、`plant:bloom` 粒子、`geo:*` 事件、`cold:wave:*`、`weather:lightning`、`basketball:bounce`、`crafting:open`、`furnace:open`、`trade:open`、`campfire:open` 等逐一迁移；订阅集合与执行顺序与原版一致。

- [ ] **Step 1: 写 `src/bootstrap/wire.ts`**，把 main.ts 里全部 `events.on(...)` 与面板打开/关闭函数的绑定搬迁，经 parts 对象交叉引用。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/wire.ts && git commit -m "bootstrap: add wire module"`

### Task 12: 创建 src/bootstrap/frame.ts（scheduler 系统注册）

**Files:**

- Create: `src/bootstrap/frame.ts`

**Interfaces:**

- Consumes: `BootstrapCtx`（scheduler）与全部 `*Parts`
- Produces: `export function registerFrameSystems(ctx, parts): void`，把 main.ts 里全部 `scheduler.add({name, phase, priority, tier?, maxDeferFrames?, update})` 逐一迁移（edges/photo/sky/weather/light/coldWave/geology/chunks/gameplay/wind/botany/particles/flowerParticles/weatherParticles/fire/warmth/cold/ui/farplane/quality/post-fx），phase/priority/tier/maxDeferFrames 与 update 内容不变。

- [ ] **Step 1: 写 `src/bootstrap/frame.ts`**，把全部 scheduler.add 调用搬迁，不改顺序与参数。
- [ ] **Step 2: 运行 `npm run typecheck`**。
- [ ] **Step 3: Commit** `git add src/bootstrap/frame.ts && git commit -m "bootstrap: add frame module"`

### Task 13: 重写 src/main.ts（composition root）

**Files:**

- Modify: `src/main.ts`

**Interfaces:**

- Consumes: `src/bootstrap/*` 所有模块
- Produces: `main.ts` 只保留：uiRoot/orientation gate、URL 参数解析、`new Engine`（失败降级提示）、`createServices()`、`new PostFX`、scheduler 预算、quality governor、顺序调用 `buildBase/buildWorld/buildSurvival/buildEntities/buildSystems/buildUI/buildSave/buildApi/buildEdges` 填充 ctx、`wireAll`、`registerFrameSystems`、`engine.addSystem({name:'frame', update: scheduler.update})`、`chunks.initialLoad`、`startGame`/`showTitle`、`engine.start()`、`diagnostics.start()`、`benchMode` 基准、`pagehide`/`visibilitychange` 卸载保存、`teardown`、`__mc` 调试钩子（形状与全部字段不变）、`builtinPlugins`/`modPlugins` register/enable（启插件）、`syncRustV2`、commitStagedEdits/熔炉恢复顺序。

- [ ] **Step 1: 重写 `src/main.ts`**，按上述顺序组装，删除所有已搬迁的 build 代码；保留 `void boot();`。
- [ ] **Step 2: 运行 `npm run typecheck`**，必须 0 error。
- [ ] **Step 3: 运行 `npm run build`**，产物 `dist/index.html` 正常生成。
- [ ] **Step 4: Commit** `git add src/main.ts && git commit -m "refactor(main): slim composition root to bootstrap"`

### Task 14: 全量验证与提交

**Files:**

- Modify: 无新增源码（如 typecheck 发现遗漏，在对应 Task 补齐）

- [ ] **Step 1: 运行 `npm run typecheck`**，0 error。
- [ ] **Step 2: 运行 `npm run build`**，单文件 `dist/index.html` 生成。
- [ ] **Step 3: 运行 `npm run verify`**（或 `npm run verify:node` 先跑 Node 侧），全部 100% PASS。
- [ ] **Step 4: 若有未登记的新导出供测试使用，按 AGENTS.md §4 登记 `scripts/test-suites.mjs`**（预计不需要）。
- [ ] **Step 5: Commit** `git add -A && git commit -m "refactor: modularize main.ts into src/bootstrap (verify 全绿)"`

---

## 执行顺序与依赖

Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 → 13 → 14。各任务在前一个任务 commit 后再开始，确保接口（`*Parts` 字段名与类型）在下游使用前已定稿。Task 13 为最大合并点，所有 bootstrap 模块在此汇合。

计划已保存到 `docs/superpowers/plans/2026-12-13-modularization.md`。请审阅：是否捕捉到你的需求？确认无误后我直接开始按任务实施（Native 方式，本会话内逐个 commit）。
