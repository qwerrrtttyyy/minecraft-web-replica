# Minecraft TS 架构说明（持续更新）

> 目标：把**插件**与**事件**相关的 API 从 `main.ts` 中彻底独立为服务，形成可替换、
> 可测试、有生命周期的架构分层；同时修复实测暴露的缺陷并补齐工程化闭环。
>
> **相关规则**：架构与依赖方向的硬约束见 [agent/rules/architecture.md](agent/rules/architecture.md)
> （ARC-001~ARC-011）；动手前先读 [agent/rules/README.md](agent/rules/README.md)。
> 玩法层面的说明见 [features/](features/)，本文只讲结构与原理。

---

## 0. 设计要点速览

> 这一节是整体结构的速查条目，细节见下文各节。

### 关键设计

- **服务化扩展点**：事件不再是散落的 `new EventBus()`，插件不再是一堆自由函数。
  两者都有身份、生命周期、依赖与权限，统一由 `ServiceContainer` 装配。
- **插件可热插拔**：`CraftAPI.plugins.register/enable/disable/unload`，停用自动撤销
  事件订阅、执行 teardown；初始化失败隔离为 `failed` 并发出 `plugin:error`。
- **事件错误隔离**：单个订阅者抛错不再中断同事件其他订阅者或整帧逻辑。
- **数据驱动**：方块全部经 `BlockRegistry` 注册，渲染 / 碰撞 / 音效 / 图标只查属性，不硬编码 id。
- **三通道网格**：不透明（含镂空植物 alphaTest，以及 `aTint=2` 的自发光方块）/ 半透明 / 水。
- **烘焙光照**：面定向明暗 + 逐顶点 AO 写入顶点色，世界用 `MeshBasicMaterial`，无实时阴影开销；
  天空光 / 方块光也随顶点传入 shader，昼夜与火把照明不增加 draw call。
- **流式加载背压 + 自愈**：dirty 积压超 24 暂停生成；视距内「已生成但无网格」的区块
  每帧自动重新入队；卸载按 `world.chunks` 遍历，杜绝幽灵区块与内存泄漏。
- **性能预算**：像素比封顶、每帧限时生成与网格化、编辑差分按 chunkKey 分桶、粒子单 draw call。
- **运行时诊断**：`CraftAPI.diagnostics.run()` / F3 面板 / 每 10 秒自动采样，覆盖 Worker 配置 ACK、
  幽灵网格、插件依赖悬空、生存数值一致性、存档脏标记老化等不变量；高风险不变量配套注入式回归。
- **存档差分 + 全量校验**：只记录玩家改动；`validateSave()` 一次校验所有字段，坏档当作无存档。

## 1. 旧架构的问题（v1.1.2）

> **历史记录**：本节仅描述 v1.1.2 时期的旧架构，供沿革参考；当前架构以 §2–§8 为准。

| 问题                | 具体表现                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 事件总线是"裸类"    | `core/events.ts` 只有 63 行 `Map<string, Set<Handler>>`，无归属、无错误隔离、无生命周期；8 个模块直接 `import`，`main.ts` 里 11 处 `events.on(...)` 与状态机、UI 混在一起 |
| 扩展 API 不是"插件" | `window.CraftAPI` 是 boot() 末尾手工拼出的 22 个闭包函数，没有 id、版本、依赖、权限、启停，注册后无法回收订阅                                                             |
| 组装根是上帝函数    | `main.ts` 800 行同时承担依赖构造、存档、状态机、事件接线、UI 反馈、系统注册，任何横切逻辑都得改它                                                                         |
| 依赖靠闭包传递      | 运行期对象全是 `boot()` 局部变量，插件/测试无法访问或替换                                                                                                                 |
| 版本四处漂移        | 包名 1.1.2，`package.json` / `CraftAPI.version` / F3 面板都是 1.1.0                                                                                                       |
| 测试产物手工同步    | `test/logic` 与 `test/terrain-logic` 是编译快照，无自动生成，审查报告 v1.1.0 提过、两轮未落地                                                                             |

一句话：**"扩展点"只是几个全局函数，不是可治理的服务。**

---

## 2. 新分层

```
                       ┌──────────────────────────────┐
                       │  main.ts  (组装根 / composition root) │
                       │  建服务 → 注入依赖 → 启插件 → 启动循环  │
                       └───────────────┬──────────────┘
                                       │ provide / require
        ┌──────────────────────────────┼──────────────────────────────┐
        ▼                              ▼                              ▼
┌───────────────┐            ┌────────────────┐            ┌────────────────┐
│ ServiceContainer│◄─────────│  EventService  │◄───────────│ PluginService  │
│  类型化 DI     │  register │  事件服务       │  scope/emit│  插件服务       │
│  逆序 dispose  │           │  EventChannel  │            │  权限 / 生命周期│
└───────┬───────┘            └───────┬────────┘            └───────┬────────┘
        │                            │ 事件                        │ setup(ctx)
        ▼                            ▼                            ▼
┌───────────────┐            ┌────────────────┐            ┌────────────────┐
│ api/ CraftAPI │  薄门面     │ world/player/  │            │ plugins/builtin│
│ (旧 22 项兼容)│◄───────────│ gfx/entity/ui  │            │  + 第三方插件  │
└───────────────┘            └────────────────┘            └────────────────┘
```

**依赖方向单向**：`main → services → 业务模块`；`api/` 只做适配；插件只依赖
`PluginContext`，不 import 引擎内部实现。`core/events.ts` 保留为兼容垫片（再导出），
源码中的 6 个业务模块已迁移到 `services/events`。

### 目录职责

| 路径                               | 职责                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `src/core/`                        | 引擎内核：主循环、类型常量、唯一版本源；`events.ts` 仅兼容再导出           |
| `src/services/ServiceContainer.ts` | `token<T>()` 类型化令牌、`provide/require/optional/has/keys/dispose`       |
| `src/services/events/`             | `GameEvents` 契约、`EventService` 实现、`EventChannel` 命名空间作用域      |
| `src/services/plugins/`            | `PluginContext` 契约、`PluginService` 实现与 `scopeAPI` 权限裁剪           |
| `src/api/`                         | `CraftAPI` 门面：旧 22 项 + 新增 `plugins` / `events` 命名空间             |
| `src/plugins/builtin/`             | 默认启用的内置插件；`deps.ts` 定义 `TOKENS.BuiltinDeps` 契约               |
| `src/plugins/example/`             | 插件开发示例（不默认启用）                                                 |
| `src/diagnostics/`                 | 运行时诊断组：只读快照检查、F3 / CraftAPI 报告、每 10 秒自动采样           |
| `src/player/crafting.ts`           | 合成规则：配方表与网格匹配（纯逻辑，不依赖 DOM / three）                   |
| `src/ui/crafting.ts`               | 合成界面：3×3 网格、结果槽、背包区与配方列表（经 `CraftingHost` 回调取放） |

---

## 3. 三大服务契约

### 3.1 ServiceContainer

```ts
const TOKENS = {
  Events: token<EventService>('events'),
  Plugins: token<PluginService>('plugins'),
  CraftAPI: token<CraftAPI>('api'),
  BuiltinDeps: token<BuiltinDeps>('builtin-deps'),
};

container.provide(TOKENS.Events, new EventService());
const ev = container.require(TOKENS.Events); // 未注册直接抛错，组装期暴露接线错误
container.dispose(); // 逆序调用各服务 dispose()
```

- 禁止重复注册（避免静默覆盖）。
- 类型安全靠 `ServiceToken<T>` 的幽灵字段，运行时只是一个字符串 key。
- `dispose()` 逆序释放：插件服务先于事件服务销毁，不会留下悬挂订阅。

### 3.2 EventService

`on/off/emit` 签名与旧 `EventBus` 完全一致，业务模块零行为改动即可迁移；新增能力：

| 能力                         | 说明                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| 错误隔离                     | 单个订阅者抛错只上报 `setErrorHandler`，不阻断同事件其他订阅者或整帧逻辑 |
| `once` / `waitFor`           | 一次性订阅与 Promise 等待，支持插件异步启动编排                          |
| `scope(ns)` → `EventChannel` | 命名空间订阅作用域，`dispose()` 一键撤销全部订阅                         |
| `onAny`                      | 全局观测钩子，供调试面板 / 事件回放 / 审计                               |
| `stats()`                    | `{ emitted, subscribers, channels }`，测试可直接断言                     |
| 递归深度保护                 | 深度 > 16 拦截并上报，防止两个插件互相 emit 死循环                       |
| `dispose()`                  | 纳入容器统一生命周期                                                     |

新增事件：`chunk:unloaded`、`stream:backpressure`、`service:ready`、
`plugin:registered` / `plugin:enabled` / `plugin:disabled` / `plugin:error`。

自定义事件用声明合并追加：

```ts
declare module './services/events/GameEvents' {
  interface GameEvents {
    'my:thing': { value: number };
  }
}
```

### 3.3 PluginService

```ts
interface PluginDefinition {
  manifest: {
    id: string; // 建议 作者:名称，正则校验
    version?: string;
    description?: string;
    dependencies?: string[]; // enable 时递归先启用，循环依赖拦截
    permissions?: PluginPermission[];
  };
  setup(ctx: PluginContext): void | (() => void) | Promise<void | (() => void)>;
}
```

`PluginContext` 提供：`id`、`events`（EventChannel）、`services`（容器）、
`api`（按权限裁剪的 CraftAPI 视图）、`log`、`onDispose(fn)`。

**生命周期**：

```
register ──► registered ──► enable ──► [递归启用依赖] ──► setup(ctx)
                                          │                   │
                                     失败 ▼                成功 ▼
                                      failed ◄─────────── enabled
                                          │                   │
                                          └──── disable ──────► disabled
                                                    │
                                              (teardown + 订阅清理)
```

| 权限               | 放行能力                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world:write`      | `world.setBlock` / `decorate` / `tnt.ignite` / `entities.spawn`                                                                                                             |
| `player:write`     | `player.teleport` / `setFly` / `break` / `place` / `setCamera`；`survival.setMode` / `respawn` / `give` / `damage` / `heal`                                                 |
| `save:write`       | `save.export` / `import` / `exportFile` / `importFile` / `setProvider`                                                                                                      |
| `api:emit`         | `CraftAPI.emit`、`ctx.events.emit`、`api.events.scope(...).emit`                                                                                                            |
| `blocks:register`  | `registerBlock` / `registerTile` / `registerEntity` / `setGenerator` / `blocks.register`                                                                                    |
| `recipes:register` | `registerRecipe` / `registerSmelt` / `registerFuel`（数据表注册口）                                                                                                         |
| `tuning:register`  | `registerFood` / `registerFlammable`（数值注册口）                                                                                                                          |
| `time:write`       | `time.set` / `time.setDayLength`                                                                                                                                            |
| `settings:write`   | `settings.*`（渲染距离 / 灵敏度 / FOV / 声音 / 音量 / 粒子 / 自动跳跃 / 调试面板 / 贪婪合并 / mesher 线程 / 自动保存间隔 / 导入设置）；`input.setBinding` / `resetBindings` |
| `plugins:manage`   | `plugins.register` / `enable` / `disable` / `unload` / `reload` / `enableAll` / `install`（`list` / `get` / `stats` 只读）                                                  |
| `wasm:use`         | `wasm.setEnabled` / `call` / `callModule` / `registerModule` / `unregisterModule`                                                                                           |
| `botany:register`  | `botany.registerPlant` / `unregisterPlant` / `registerRule` / `unregisterRules` / `pollinate`                                                                               |
| `ui:panel`         | `ctx.services.require(TOKENS.UiCapabilities).registerPanel`（注册暂停菜单面板）                                                                                             |
| `ui:hud`           | `UiCapabilities.anchor` / `decorateSlot`（取 HUD 锚点 / 装饰快捷栏格）                                                                                                      |
| `loop:frame`       | `UiCapabilities.addFrameSystem`（注册逐帧系统，复用主调度器）                                                                                                               |
| `net:transport`    | `ctx.services.require(TOKENS.NetCapabilities).registerTransport`（注册传输工厂，按 id 替换 / 新增联机通道）                                                                 |
| `net:message`      | `NetCapabilities.registerMessageType` / `sendCustom` / `onCustomMessage`（自定义消息类型与链路内收发）                                                                      |

未声明的写能力在插件上下文里会抛错（读能力默认全开）。上表与
`PluginService.ts` 的 `WRITE_CAPABILITIES` 是同一事实的两种呈现，由
`test/permission-table-check.cjs` 机械校验双向锁定（写必入表 / 读不入表 /
未分类即失败）；新增能力请只改权限表，避免「加了写入口忘了加拦截」。宿主服务另走 `ctx.services`：
默认只放行 `extensions`；`builtin-deps` 与 `net-registry`（v3 PR-2）仅可信内置插件；`ui-capabilities`（v3）按
`ui:panel` / `ui:hud` / `loop:frame` 裁剪，`net-capabilities`（v3 PR-2）按 `net:transport` /
`net:message` 裁剪（读方法开放），未授权的方法同样替换为 deny 桩。初始化失败被隔离为 `failed`
并发出 `plugin:error`，**不会拖垮启动流程**。

**权限边界**：`api:emit` 同时约束 `ctx.events` 与 `api.events.scope()` 派生的子通道；
`api.on / off`、`api.events.waitFor / onAny` 都归属插件通道，停用时一并清理。
manifest 在 `register` 时做防御性拷贝，`list() / get()` 返回的也是副本，插件无法
改写自己的 `permissions`。`ctx.services` 仍是受信内部对象；`ctx.api.engine` 自 v1.6.6
起只是只读诊断视图（`isMobile / fps / elapsed / basePixelRatio / aaMode`），引擎句柄
与写入口不再对插件开放。权限是护栏不是沙箱。

**停用与级联**：`disable(A)` / `unload(A)` 默认做反向依赖保护——若仍有启用中的插件依赖 A
则抛错，要求先停用依赖方；显式传 `force=true`（含 `reload(A)`、`dispose()`）才会递归停用
依赖 A 的下游插件（依赖方先 teardown），避免出现「B 仍 enabled 但 A 已停用」的悬浮依赖。

---

## 4. 插件开发示例

```js
CraftAPI.plugins.register({
  manifest: {
    id: 'demo:ore-notify',
    version: '1.0.0',
    description: '挖到矿石时提示',
    permissions: ['api:emit'],
  },
  setup(ctx) {
    // 订阅归属本插件，disable 时自动撤销
    ctx.events.on('block:break', ({ block }) => {
      const def = ctx.api.blocks.get(block);
      if (def.name.includes('ore')) ctx.log('挖到矿石：', def.label);
    });
    ctx.onDispose(() => ctx.log('已清理'));
    return () => ctx.log('teardown'); // 二者都会执行
  },
});
await CraftAPI.plugins.enable('demo:ore-notify');
CraftAPI.plugins.list(); // [{ manifest, state: 'enabled' }]
CraftAPI.plugins.disable('demo:ore-notify');
CraftAPI.plugins.unload('demo:ore-notify');
```

内置插件就是同一套契约：

| 插件                | 订阅                                                                                                      | 职责                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `core:autosave`     | `block:break/place/ignite`、`player:move`、`inventory:change`、`hotbar:select`、`explosion`、`survival:*` | 标记存档脏 / 死亡立即落盘            |
| `core:hud-feedback` | `hotbar:select`、`inventory:change`、`save:done`、`survival:damage/death`、`entity:hurt`                  | HUD 更新、音效、触感、死亡状态机回调 |

`main.ts` 只把 boot() 的局部依赖打包成 `BuiltinDeps` 注册进容器，插件通过
`ctx.services.require(TOKENS.BuiltinDeps)` 取用，不再依赖 main 的作用域。

**统一日志（v3）**：`TOKENS.Log`（`services/logging/LogService.ts`）提供内存环形缓冲、
级别 / 作用域过滤、订阅与多出口（`consoleSink()` / 面板），条目同时记录 `performance.now()`
相对时间与 `wallTime` 绝对时间，并支持 `query()` / `stats()` / `exportText()` / `captureError()`，
以及运行时 `setMinLevel()`（启动参数 `?log=info|warn|error` 可降噪，默认 `debug`）。
插件的 `ctx.log(...)` 已接入（scope `plugin:<id>`），联机链路通知经 `MultiplayerLink.setLogSink()`
汇入（scope `net`）；内置插件 `core:logs` 在暂停菜单提供「运行日志」面板（筛选 / 复制 / 清空）。
所有插件可直接 `ctx.services.require(TOKENS.Log)` 读写。

**错误报告（观测层）**：`TOKENS.Errors`（`services/logging/ErrorReporter.ts`）维护去重计数的
错误库，汇聚以下来源：全局 `window.error` / `unhandledrejection`、`FrameScheduler` 隔离的系统
异常、`EventService` 订阅者异常、`console.warn/error` 捕获桥（带重入保护）。`buildErrorReport()`
把环境信息、错误库、运行时诊断 / 快照、性能统计与最近日志汇总为可复制 / 下载的报告；
会话报告还附带种子、世界类型、生成器版本、渲染距离等复现上下文。
DevTools 新增「错误报告」Tab（有错误时 Tab 显示红点），`__mc.errorReport()` /
`__mc.errorReportText()` 提供控制台入口；F3 面板显示「错误记录」与「日志」统计行。
运行时诊断快照中的 `errors` 字段会报告捕获到的错误记录（`errors.captured`，warn 级）。

---

## 5. 从 v1.1.2 迁移

> **历史记录**：本节是 v1.1.2 的一次性迁移对照，当前代码已全部完成迁移；新增代码不必参照旧写法。

| 旧写法                                      | 新写法                                                            |
| ------------------------------------------- | ----------------------------------------------------------------- |
| `import { EventBus } from '../core/events'` | `import { EventService } from '../services/events'`（垫片仍可用） |
| `const events = new EventBus()`             | `const { container, events, plugins } = createServices()`         |
| `import { createCraftAPI } from './api'`    | `import { createCraftAPI } from './api'`（现为目录，签名不变）    |
| `events.on(...)` 散落在 boot()              | 抽成 `PluginDefinition`，由 `PluginService` 注册/启用             |
| `version: '1.1.0'` 硬编码                   | `import { VERSION } from './core/version'`                        |
| 手工维护 `test/logic/*.js`                  | `npm run test:snapshot` 从源码现场编译                            |

`window.CraftAPI` 旧 22 项与 `window.__mc` 全部保持兼容（`__mc` 另加
`services` / `events` / `plugins` / `api` 便于调试）。

---

## 6. 缺陷修复原理

### 6.1 幽灵区块竞态（P1，实测复现）

v1.1.2 时序：

```
initialLoad():  生成 chunk ──► remesh ──► world.dirty.clear()   ← 无差别清空
主循环 update(): ensureChunk() ──► dirty.add(key)               ← 被 clear 抹掉
结果：chunk.generated=true，meshes 里没有它，dirty 也没有它 → 永久空洞
```

实测 `chunks=114 / mesh=89 / dirty=0` 持续 20 秒不自愈，一次采样差集含
151,749 个实心体素。修复三重保险：

1. `initialLoad()` 删除 `dirty.clear()`，只删自己 remesh 过的 key，并清理半径外残留；
2. 预载期间 `loading=true`，`update()` 直接让开，杜绝并发消费；
3. `update()` 每帧兜底扫描 `world.chunks`：视距内「已生成但无网格」一律重新入队
   （用 `Chunk.cx/cz`，不做字符串 split），**任何路径漏标脏都能自愈**。

### 6.2 流式加载背压与卸载

- dirty 积压 ≥ `BACKLOG_LIMIT=24` 时暂停生成并发出 `stream:backpressure`，
  优先把已有队列网格化，避免传送后 3~4 秒的队列堆积。
- 卸载从「遍历 `meshes`」改为「遍历 `world.chunks`」，生成了却没网格化的区块
  同样释放，堵住内存泄漏；发出 `chunk:unloaded` 便于观测。

#### 三层区块驻留（"chunk survival"）

`src/world/chunkRetention.ts` 的 `selectEvictions()` 是纯数据决策，ChunkManager 只负责执行：

1. 切比雪夫距离 `≤ R+2` 的区块永远保留（视距所需，不因上限被淘汰）；
2. 超出 `R+8` 的区块无条件卸载（内存 / 场景规模兜底）；
3. 两层之间是可回收缓冲区，总驻留超过 `maxChunks`（默认 512，`?maxChunks=N` 覆盖）
   时按 `lastTouch` 从旧到新淘汰，且必须驻留满 10 秒。排序用 `(lastTouch, key)` 双键，
   key 用字典序而非 `localeCompare`，保证跨环境确定性。

时钟是 `World.time`（由 `ChunkManager.update(dt)` 每帧推进的逻辑秒数），不用 `Date.now()`。
"有意义访问"=`ensureChunk()` 新建、`requestMesh()` 网格调度、`setBlock`/`setBlocks` 玩家编辑；
每帧读方块的 `chunkAt()` 不算，否则视距内所有区块持续刷新，LRU 失去区分度。
`World.generatedCount` / `regeneratedCount` 记录累计生成与卸载后重建次数，
`window.__mc.chunkStats()` 与 `test/tuning-baseline.mjs` 的 `churn` 段据此量化"来回走动重复生成"。

M05：新增幂等 `ChunkManager.dispose()`（终止 Worker、结算在途 Promise、释放几何/材质），
由组装根的 `pagehide`（非 bfcache）与 `window.__mc.dispose()` 调用。
M06：网格请求携带 `configRevision`，Worker 原样回显；`invalidateConfig()` 后到达的结果
被丢弃并重新入队，避免旧方块元数据污染新网格。

### 6.3 Pointer Lock

`requestPointerLock()` 在现代浏览器返回 Promise，无用户手势 / iframe 下会 reject。
v1.1.2 未捕获，冒出 `NotAllowedError` 页面异常；`lockFailed` / `dragging` 是死代码，
注释承诺的拖拽降级根本没实现。现在 `.catch()` 转入降级，`mousemove` 在未锁定且
按下左键时用 `clientX/Y` 差值转视角。

### 6.4 其它

`edits` 按 chunkKey 分桶（O(全档) → O(本区块)）；`validateSave()` 全量字段校验；
标题模式高亮同步存档真实模式；`openPalette()` 补发 `game:pause`；版本单一来源 +
`check-version` 机械校验。

---

## 7. 验证矩阵

| 层级     | 命令                          | 内容                                                                                               |
| -------- | ----------------------------- | -------------------------------------------------------------------------------------------------- |
| 版本     | `npm run check:version`       | package.json / version.ts / README 一致                                                            |
| 类型     | `npm run typecheck`           | TypeScript strict，0 error                                                                         |
| 构建     | `npm run build`               | 单文件 `dist/index.html`                                                                           |
| 快照     | `npm run test:snapshot`       | 从当前 TS 源码编译 CJS 测试快照                                                                    |
| 逻辑     | `npm run test:logic`          | 生存 8 组 + 地形 23 组                                                                             |
| 光照     | `npm run test:light`          | 天空光 / 方块光 / 跨区块 / 增量回收 23 组                                                          |
| 服务     | `npm run test:services`       | 容器 / 事件 / 插件 / 存档校验 46 项（含并发启用、初始化中停用、waitFor 清理、emit 门禁、级联停用） |
| 诊断     | `npm run test:diagnostics`    | 运行时诊断组 20 组断言（健康快照 + 异常注入）                                                      |
| 地形体系 | `npm run test:terrain-system` | 方块扩充 + 阶段管线 + 群系配置表 20 组                                                             |
| 实景     | `npm run test:smoke`          | Chromium 桌面 + 移动端，含服务/插件/诊断/Config ACK 断言                                           |
| 视觉     | `npm run test:visual`         | 昼夜 / 火光 / 全部内置方块展示墙 / 挖掘绿条移除；唯一全分辨率直出（21 项）                         |
| 一键     | `npm run verify`              | 以上全部                                                                                           |

测试体系（快照机制、固定种子、新增测试规则）见 [TESTING.md](TESTING.md)。

浏览器测试参数可配置：`MC_HEADLESS=0 MC_GL=desktop` + `xvfb-run`
（需 `--enable-unsafe-swiftshader --disable-gpu-sandbox`）。CI 见
`.github/workflows/verify.yml`，要求实景测试 100% PASS。

> 软件渲染 FPS 约 10，引擎把 `dt` 钳制到 0.05 防穿墙，游戏时间流速约为真实的一半。
> 因此挖掘等耗时断言必须按条件轮询（`waitForFunction`），不能固定 sleep——本版已改。

---

## 8. 网格化管线（v1.3.0）

### 8.1 数据契约

`meshTypes.ts` 把「网格化真正需要的能力」与「活对象」解耦：

| 类型                       | 作用                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MeshSource`               | mesher 唯一的数据入口：`getId / def / isOpaque / getSkyLight / getBlockLight / uv / greedy`                                                               |
| `MeshConfig`               | 低频配置（方块元数据 + tile→UV 表 + greedy 开关 + revision），只在注册变化时重建                                                                          |
| `MeshSnapshot`             | 单个 section（16 层）+ 上下各 1 格 halo 的 `data / sky / block` 三张 `Uint8Array`（各 18×18×18 ≈ 17KB），索引 `((row*W + lz+1)*W + lx+1)`，`row = y - y0` |
| `PackedGeo` / `PackedMesh` | 可 Transfer 的 `Float32Array` / `Uint32Array` 几何（含每顶点 `sky/block`）                                                                                |

同一份 `mesher.ts` 跑两种数据源：

- 主线程 `WorldMeshSource`：直读 `world.getBlock`（降级路径 / 基准对照）
- Worker `SnapshotMeshSource`：只读快照数组，**不 import three / World / Atlas**

> 早期方案打算给 Worker 单独写一份 mesher。实际做法是「一个算法 + 两个数据源」，
> 避免两套实现随迭代漂移 —— 这是本版最重要的结构决策。

### 8.2 分段调度（16³ section）

世界竖向 80 格切成 5 个 16³ section，脏集合、在途表、网格表全部以 `${cx},${sy},${cz}` 为 key：

```
ChunkManager.update()
  ├─ 生成（预算 4ms）→ finalize 时本列 5 段 + 邻居列整列入 world.dirty
  ├─ 网格化（预算 6ms）→ 每段独立派发（least-busy 选 wid，generation++）+ inFlight.set(sectionKey, gen)
  ├─ Worker.onmessage → pendingResults（带 wid / sy 回显，快照 buffer 一并回传进池）
  └─ drain(): 丢弃 generation 过期的结果，按 wid 回退在途计数，其余 buildGeo + position.y = sy*16
```

- **脏粒度**：改一格只脏它所在 section；踩在 y=16/32/48/64 或 x/z 区块边界时连带上下段 / 邻居列。
  光照引擎记录本轮 BFS 实际改动的 y 范围，`flush` 只标脏覆盖该范围的段（天光柱会自然覆盖整段）。
- **顶点坐标**：mesher 三条路径（逐面 / 贪心 / 盒子）都按绝对 y 写顶点，在 `publish()` 出口一次性减去 `yBase`。
- **快照池**：`SnapshotBuffers` 由 Worker Transfer 回主线程，主线程容量 12 的池复用，稳态零分配；
  尺寸不符（配置变更 / 旧版本回传）直接丢弃给 GC。
- **事件语义**：`chunk:meshed` 仍是「每列一次」（首段落地时发），不是每段一次。
- **统计**：`meshStats.chunks` 按列计，`meshStats.quads/vertices` 按段累加；诊断里「每区块 quad」口径不变。

- **Worker 池（v1.3.0）**：默认 `min(hardwareConcurrency-1, 4)` 个 Worker（`?workers=N` 覆盖，夹紧 1..8）；
  派发时选「在途任务数最少」的 Worker（least-busy），解除单 Worker 吞吐上限；任一 Worker
  失败即整体 `fallbackToMain()`。`pickWorker()` 返回 wid 并记一笔在途，`drain` 时按 `wid` 回退。
- **代次去重**：同一区块连续改脏只会保留最新结果，旧结果直接丢弃（不再闪烁）。
- **在途取消**：区块卸载时从 `inFlight` 移除并 `generation++`，回传结果被识别为过期。
- **背压**：`dirty.size + inFlight.size > 80` 时暂停生成（每列 5 段，阈值按 5 倍任务量上调）。
- **自愈**：每 0.25s 扫描视距内「已生成但无网格」的 section 并重新入队；正常路径由生成落地时的本列标脏覆盖，不依赖兜底。
- **降级**：Worker 构造或运行失败 → `fallbackToMain()` 切同步路径；`?mesher=main` 可强制。

### 8.3 Greedy Meshing

按 6 个面方向分别建 mask（`layer → dimU×dimV`），key = `方块 id | AO 档位 | 角点天空光 | 角点方块光`。

合并约束是**四角 AO 与四角角点光照都必须完全相等**：

1. GPU 对大 quad 做双线性插值，四角亮度不同就会被拉长成渐变；
2. 原逐面路径的 `flip`（对角线方向）由 AO 决定，四角相等时恒为 false，合并后三角化方向一致。

因此「合并」只改变顶点组织，不改变任何一个像素的着色。`test/mesher.test.ts`
把网格展开成「通道 × 面方向 × 平面坐标 × 格坐标」的集合逐格比对，实测亮度差 `0.0e+0`。

合并面的局部 UV 为 `0..w / 0..h`，由 `tiledAtlas.ts` 的 `onBeforeCompile` 注入
`fract(vMapUv)` 平铺 —— 图集为 64×64 格，不做平铺会采样到相邻贴图。

### 8.3.1 平滑光照（v1.5.1）

AO 一直是逐顶点的，光照却一直是「整面一个值」，所以墙面、地面在大片区域里是死平的。
v1.5.1 把光照也改成逐顶点：**每个角点取「空气侧」相邻 4 格光照的均值**（原版同款模型）。

- 采样范围：面法向固定在邻居格 N，法向之外的两个切向各跨 2 格 → 每个角点由 4 格决定。
- 实现：4 个角点合起来正好覆盖 N 周围切向的 3×3 补丁，所以先取一次 3×3 补丁（9 格），
  再让 4 个角点各取补丁里的 2×2 均值，比逐角点各取 4 格省一半采样。
- 粒度：角点光量化到 0~15（与体素光照同粒度），让「四角是否一致」是精确判定。
- 一致性：同一张面上相邻方块共享的角点取到的是同一组 4 格 → 角点光在方块边界两侧连续，无接缝。
- 代价：四角光照不一致的面**一律退回逐面输出**（否则合并面只能带一份光，渐变会被抹平），
  实测 quad 数 8039 → 8525（+6%），单区块网格化 CPU 34 ms → 35.8 ms（+5%）。

角点光不需要新的顶点属性：`aLight` 本来就是逐顶点的 vec2，只是此前 4 个顶点写的是同一个值。
快照契约（`data / sky / block` 三张 18×80×18 缓冲）也不变 —— 1 格 halo 已经足够取到角点所需的 4 格。

### 8.3.2 顶点布局与渲染通道（v1.5.1）

第 2 轮 3D 优化的三个改动都以**受控实验**的形式落地（设置 / 原始数据 / 判据见
[EXPERIMENTS.md](EXPERIMENTS.md)），这里只记结论与实现要点。

**顶点布局打包（E1）**：每顶点 60 B → 44 B。

| 旧                                                                            | 新                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `position(3) + uv(2) + color(3) + aLight(2) + aTileRect(4)` = 14 float / 60 B | `position(3) + uv(2) + aShade(1) + aLight(2) + aTileOrigin(2) + aTint(1)` = 11 float / 44 B；平滑光照同期加入 `aSway(1)` → 12 float / 48 B；P4-D 追加 `aClimate(1)` → 13 float / 52 B；P4-E 再追加 `aAdj(1 B)` → 53 B |

- `color` 三分量同值（面定向 × AO），单分量 `aShade` 即可，shader 侧用 `vec3(vShade)`。
- 图集 tile 只需存**起点** `aTileOrigin(2)`，尺寸由新 uniform `uTileSize` 提供；
  片元里 `fract(vLocalUv)` 乘 `uTileSize` 再加起点，与原来的 `aTileRect` 等价。
- 收益只在显存与带宽，着色不变（`test/mesher` 与 `test:visual` 双重锁定）。

**群系色图顶点通道（P4-D，1.6.11）**：每顶点 48 B → 52 B（+8.3%，含 aSway 的基线口径）。

- `aClimate` 单 float 打包 8 位温度 + 8 位湿度（`(t8 << 8) | h8`），数据源是
  生成器 `columnInfo(x, z)`；自定义生成器无该能力时 mesher 回退中性气候
  （色图中心 0.5/0.5），shader 与几何均保持确定性。
- 植被着色从「世界坐标值噪声」换成 `foliageColormap.ts` 的 3×3 锚点双线性插值
  （冷 → 深绿、干热 → 黄褐、湿热 → 浓绿），TS 采样与 shader GLSL 由同一张锚点表生成。
- Greedy 合并把 `aClimate` 一并写入相等判定（`maskClimate`）：相邻但气候不同的植被面
  不合并，避免合并 quad 上出现跨气候的错误渐变；fixture 实测 opaque 顶点 +904（约 +0.7%）。

**邻接位通道（P4-E，1.6.11）**：每顶点追加 1 字节 `aAdj`（52 B → 53 B，+1.9%）。

- 位布局：低 4 位 = 所在面四边的同类邻居位（`bit0 U起点边 / bit1 U终点边 /
  bit2 V起点边 / bit3 V终点边`，与 tile 局部 UV 对齐）；高 4 位 = 族选择子，
  `0` 为通用边邻接，`1..15` 预留给后续族（草侧 overlay 必须使用 ≥1，不能复用 0）。
- 生成范围：只对 `needsAdjacency(def)` 的面计算（阶段一仅玻璃）。内部面已被
  `faceVisible` 的同类剔除处理，这里查的是**面内切向**邻居，跨 section / 区块边界
  由快照 1 格 halo 保证；坐标越界返回空气 → 保留边框（保守）。
- 通道贯穿：`mesher` 逐顶点写（同 quad 4 顶点同值）→ `GeoArrays.adj?: GeoArray` /
  `PackedGeo.adj: Uint8Array` → `packMesh` transfer → Worker 原样回传 →
  `buildGeo` 声明 `aAdj` → shader `attribute float aAdj`（WebGL 无符号字节属性，
  不归一化，shader 收到 0..255）。高 / 低比特语义由 `src/world/adjacency.ts` 单点定义。
- 取舍：也可把掩码塞进 `aTint` 空闲高位或新增 float，但前者让「开关」与几何耦合、
  后者每顶点多 3 B；独立 1 字节通道保持属性语义单一，且为草侧 overlay 预留族位。
- 代价：只多 1 B/顶点 + 玻璃面少量 `getId`；不改变 quad 数、顶点总数与透明排序。

**玻璃去边框（P4-E）**：shader 在 tile 局部坐标里把对应边的 1px 边框像素 alpha 清零
（`borderAdjacency.ts`，只装在透明通道）。选 shader 方案而非「多画无边框变体 +
邻接选 tile」：变体会让图集容量 ×最多 16、tile 起点选择需要第二套 UV/选择通道，
且玻璃不参与 Greedy 合并、`fract(vMapUv)` 已提供稳定局部坐标，零额外带宽即可隐藏边框；
透明排序 / `depthWrite:false` / DoubleSide 行为完全不变。角落位（对角相邻）本阶段未用，
留待草侧 overlay 阶段定义。

**草侧 overlay（P4-F，1.6.11）**：草方块侧面在基础 `grass_side` 之上再叠一层
`grass_side_overlay`（绿色顶带向下渐隐入泥土边缘，atlas 固定 tile + 自绘 painter，
像素语言与既有 painter 一致；材质包 `grass_block_side_overlay` 走别名，不再进 IGNORED）。

- 数据通路复用 P4-E 的 `aAdj` 高 4 位族选择子：**族 1 = 草侧 overlay**，低 4 位沿用
  四边同类邻居位。overlay 的 UV 走 shader uniform `uGrassOverlayUv`（图集固定 tile，
  无需逐顶点携带），因此**顶点布局不变，仍是 53 B/顶点**，带宽增量仅限冷路径的
  `getId`/`def` 查询与族判定。对比方案「扩展 tile 字段」（+8 B/顶点）与
  「族位再背第二个 tile」（位数不够且语义混淆）都不采用。
- 邻接规则：某条 U 边存在同类（草）邻居 → 该边 overlay **不内缩**，否则在 tile 局部
  坐标里做 ~2px smoothstep 收缩；V 边恒满（草顶/底不参与水平收缩）。合并矩形的掩码按
  any 语义统计：一条竖边上任意一格有草即置位，保证竖向合并列不出现半截收缩。
- 合并约束：shader 的收缩量按 `fract(vMapUv)`（tile 局部）计算，**横向合并会把块间缝
  两侧的 U 位藏进同一 quad**，外侧无草时整条边被误判为有邻接；因此启用 overlay 时
  草侧面禁止横向扩宽（w=1），只允许竖向合并，掩码由 `computeFaceEdgeMaskRect` 逐格统计。
- 渲染关系：overlay 与基础面共用同一个不透明 quad，在 `color_fragment` 处按
  `diffuseColor.rgb = mix(base, overlay.rgb, overlay.a * fU0 * fU1)` 逐片元合成，
  位置在光照 / 植被染色注入之前，灰度 overlay 会被既有的 saturation-mask 群系色图自动染色。
  **没有第二份几何 / 第二个 pass**，天然无 z-fight、无透明排序影响，depthWrite 不变。
- 兜底：旧配置缺 overlay tile（`uv('grass_side_overlay') == ZERO_UV`）或快照越界返回空气时
  mesher 整族不写（`aAdj=0`），shader 对族 != 1 不做任何事 —— 退回改动前的 `grass_side` 观感，
  不报错、不发黑。

**邻接族语义表**（`src/world/adjacency.ts` 单点定义）：

| 族（高 4 位） | 消费者                  | 低 4 位语义                             | 启用条件                                       |
| ------------- | ----------------------- | --------------------------------------- | ---------------------------------------------- |
| 0             | 通用边邻接 / 玻璃去边框 | 四边同类邻居位（U0/U1/V0/V1）           | `needsAdjacency(def)`（玻璃）                  |
| 1             | 草侧 overlay（P4-F）    | 同上，表示该边有草邻居 → overlay 不内缩 | `needsGrassOverlay(def)` + 图集有 overlay tile |
| 2..15         | 预留                    | ——                                      | ——                                             |

**抗锯齿分档（E2）**：`?aa=off|msaa`，默认 `off`（1.6.11 P2 撤销 `ssaa`）。

- `off`：原生分辨率，默认档。
- `msaa`：在 `WebGLRenderer` 构造时传 `antialias:true` —— 上下文属性只能在创建时决定，
  所以它在 boot 开头解析，且**不能运行时切换**。
- 像素比恒为 `basePixelRatio`（设备 DPR 按平台上限收窄），无超采样、无运行期改倍率。

**自发光并入不透明通道（E3）**：萤石 / 南瓜灯 / 火把不再开独立 emissive 通道。

- 通道分配在 `mesher.ts` 的 `passFor()`：`lightEmission > 0` 的方块进 `opaque`，
  顶点开关 `aTint = 2`。
- shader 里 `unlit = step(1.5, vTint)`：自发光**跳过光照与植被染色**，
  但保留 `vShade`（面定向 × AO），否则会比旧通道亮一档。
- `?emerge=0` 保留并入前的独立 emissive 通道作对照，`MeshConfig.mergeEmissive`
  贯通 `mesher` / `chunkManager` / `main` 三处。
- 实测：draw call 64 → 47、emissive mesh 49 → 0、program 数不变，
  顶点缓冲与索引缓冲**逐字节相同**，15552 个归一化像素采样**零差异**。

### 8.3.3 Greedy 内层循环标量化（v1.5.4-alpha.2）

Greedy 扫描每区块约 12 万次格子访问，热路径上的临时对象与重复解构会累积成本：

- `FACE_GEOMS` 在模块初始化时一次算出 `uAxis / vAxis / dAxis`、面内切线方向、
  面法线分量 `nx / ny / nz` 与原点，扫描期不再 destructuring `face.normal`。
- `blockAt()` 写入并返回可变数组 `bb` 的做法改为 `U/V/L → bx/by/bz` 局部标量；
  合并 quad 的 `base / duV / dvV` 数组也改成 face 级标量或 quad 级标量。
- `src.isKnown?.()` 在 `meshChunk` 入口 `bind` 一次后复用。注意它是实例方法
  （`SnapshotMeshSource.isKnown` 会读 `this.snapshot`），裸取函数会丢 `this`。
- AO、角点光照、mask key、`emitFace` 的数学与分支一字未改。

输出由 `npm run test:mesher-hotspot`（已挂入 `verify`）的 SHA-256 护栏锁定：
seed 2026 的 24 区块生产路径（`SnapshotMeshSource` + Greedy 默认配置），
quad 顺序或任一顶点属性变化即 FAIL。

曾尝试把 A 段（特殊方块全量扫描）并入 B 段并用 `Uint8Array` 去重：几何属性多重集未变，
但 quad 发射顺序改变（连带 fixture 懒分配的 UV slot 与绝对顶点索引），集合 hash 漂移，
已按「逐字节一致优先」回滚。本机受控 A/B（同进程、ABBA 交替）实测加速比约 1.0×，
未达 1.5× 目标；连移除整段 A 扫描的对照也只有约 1.08×，故保留语义等价的标量化版本。

**B.4 范围缩减（文档裁定）**：Spec B.4 还点名了在 `newGeo()` 中用容量翻倍的预分配 typed array
消除收集期 GC，这一手段**本计划有意未采用**。生产收集路径仍是普通 `number[] + push`，
`newGeo()` 未改成 typed array；Task 1 只放宽了 `GeoArrays` / `packMesh` 契约，使其能按
`GeoArrays.used` 标记的已写入前缀消费 typed array。`used` 字段是为将来真正切换到预分配缓冲的
调用方预留的，本计划内没有生产调用方填写它（仅回归测试显式构造）。因此不要预期收集期 GC 收益：
本轮 meshChunk 实测加速比约 **1.0×**，**1.5× 目标未达成**；保住的是输出逐字节一致这条判据。

### 8.4 性能取舍（实测）

| 指标                                       | 逐面   | Greedy          |
| ------------------------------------------ | ------ | --------------- |
| quad 数（6 区块，3 种子，v1.4.9）          | 11,526 | 6,978（-39.5%） |
| quad 数（6 区块，3 种子，v1.5.1 平滑光照） | 12,507 | 8,525（-31.8%） |
| 单区块网格化 CPU（Node，冷启动）           | 25 ms  | 35 ms           |
| 浏览器内单区块网格化                       | ~7 ms  | ~8.7 ms         |

CPU 略升来自「按面扫描 + 每个可见面一次 AO」；因为整段已移出主线程，渲染不再被阻塞。
v1.3.0 已按 `navigator.hardwareConcurrency` 起 Worker 池（least-busy 派发）把吞吐补回来。

> 注：逐面基线从 11,526 涨到 12,507，是平滑光照把一部分面从「合并面」退回「逐面」所致
> （面覆盖集合本身不变，只是 quad 组织方式变了）。

顶点布局与渲染通道的收益不在这张表里：v1.5.1 把每顶点从 60 B 压到 **48 B**
（含 `aSway`；表内 E1 口径 44 B 不含它，-20%），P4-D 承载群系气候到 **52 B**，
P4-E 追加邻接位到 **53 B**（仍比旧布局低 11.7%）；自发光并入不透明通道把 draw call
从 64 降到 47，两者都不改变着色（见 §8.3.2 与 [EXPERIMENTS.md](EXPERIMENTS.md)）。

### 8.5 运行时诊断组（v1.3.2）

`src/diagnostics/RuntimeDiagnostics.ts` 只接收组装根收集的只读快照，不依赖 three / DOM
业务对象，因此浏览器与 Node 共用同一套检查：

| 入口                          | 用途                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `CraftAPI.diagnostics.run()`  | 手动执行全部检查，返回 `{ ok, checked, errors, warnings, issues, durationMs }` |
| `CraftAPI.diagnostics.last()` | 最近一次自动采样结果                                                           |
| F3 面板                       | 显示「运行时诊断」行                                                           |
| `__mc.diagnostics`            | 控制台调试入口                                                                 |
| `__mc.errorReportText()`      | 环境 + 错误库 + 诊断 + 性能 + 日志的完整文本报告                               |
| 自动采样                      | 每 10 秒一次；异常集合变化时才 `console.groupCollapsed` 输出                   |

覆盖的不变量：版本一致、玩家坐标/摔落值、playing 输入状态、暂停态残留按键、Worker 配置
ACK、Worker 池大小、未初始化光照、幽灵网格、视距内缺网格、网格积压、插件 failed、事件
订阅、生存数值与死亡状态一致、实体数量、存档脏标记老化、观测层捕获的错误记录。

Worker 现在对每条 `config` 消息回传 `config-ack`；`ChunkManager.configReady` 只有在所有
Worker 都确认当前 `revision` 后才为 true。运行时注册方块 / 纹理后，`invalidateConfig()`
会立即重建并下发配置，同时把已有网格重新入队。

### 8.6 地形生成管线（v1.4.0）

`DefaultGenerator.generateChunk()` 不再是一段 100 行的流水账，而是
「构建上下文 → 按固定阶段派发」：

| 阶段         | 职责                                                                          | 关键约束                                           |
| ------------ | ----------------------------------------------------------------------------- | -------------------------------------------------- |
| `columns`    | 地形柱、陡坡露石、雪线、浅海黏土、水、渐隐洞穴                                | 水下地层不挖洞穴，避免空气袋                       |
| `ores`       | 分层矿脉（煤 / 铁 / 金 / 钻石 / 萤石 + 铜 / 红石 / 青金石 / 绿宝石 / 花岗岩） | 只替换石头；`biome` 限制的矿脉逐格校验群系边界     |
| `trees`      | 跨区块树木（橡树 / 白桦 / 云杉 / 金合欢 / 樱花，树种权重来自配置表）          | 由世界坐标候选点决定，邻区块裁剪结果一致           |
| `decorate`   | 花草 / 仙人掌 / 甘蔗 / 海草 / 海带 / 睡莲 / 南瓜                              | 只写在配置表地表方块之上，不覆盖树冠，四邻水位校验 |
| `structures` | 村庄小屋 / 废弃矿井 / 地牢（按世界网格哈希放置）                              | 跨区块裁剪与树木同样确定；模板按世界网格哈希固定   |

地表 / 填充 / 装饰 / 浅滩黏土 / 仙人掌 / 甘蔗 / 树种 / 水下植物 / 睡莲 / 南瓜由
`BIOME_PROFILES`（45 个群系）统一描述（含环礁 atoll、行星式星象群系与溶洞喀斯特群系），构造时解析为方块 id；`TERRAIN_STAGES` 与实例
`stageNames` 是对外可读的契约，`test/terrain-system.test.ts` 直接断言阶段顺序与
配置表驱动的自然生成位置。

**世界类型与地形方式（地形生成更新）**：`TerrainOptions.worldType` 取 `default` / `flat`，
`terrainMode` 取 `heightfield` / `density`，取值与展示文案统一收在
`src/world/worldTypes.ts`。超平坦世界在 `runStage` 中改走固定地层（基岩 + 2 层泥土 +
草方块）与独立的平坦地表装饰，并跳过矿脉 / 晶洞 / 树木 / 结构；`biomeAt` 恒为 `plains`、
`surfaceHeight` 恒为 3。3D 密度场在经典高度场之上叠加 `applyDensityTerrain()`：近地表以下
用两组 3D 噪声掏立体洞穴，陡坡在 h+3 以上堆岩檐，平地偶发悬空岩块；h 顶面与 h+1 / h+2
保持可站立 / 净空契约。两项选择随存档 `worldType` / `terrainMode` 保存，Worker 通过
`workerConfig.options` 复刻同一份生成器。

### 8.7 植物生态与能量体系（v1.4.1）

`Botany`（`src/world/botany.ts`）是独立于地形生成的运行时生态层：

| 设计点   | 实现                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 采样     | 每 0.3s 在玩家周围 24 格内随机取 56 列（移动端 24 列），只处理已生成区块                                                             |
| 高度分布 | 72% 贴地表 ±2 格（花草 / 草方块 / 树苗），28% 深入地下（蘑菇 / 地衣）                                                                |
| 规则表   | 按方块名分派：柱状生长、作物阶段、树苗长树、草方块 / 花草 / 藤蔓 / 睡莲 / 水草 / 地衣蔓延、支撑检查与整列枯萎                        |
| 内在能量 | `plantTraits.ts` 声明代谢类型 / 开花阈值 / 生长耗能 / 共享参数；`Botany` 为每株植物维护 0~100 能量，先充能再执行规则，能量不足则跳过 |
| 环境判定 | solar：天空光 × 昼夜与方块光取大，土壤 +2；hydro：四邻水体或连续水草列；fungal：有效光照 <8，火光（方块光 ≥13）会灼伤                |
| 根系网络 | 能量 ≥80 的植物向同代谢类型邻居转移富余能量；向日葵 / 发光地衣为枢纽（半径 4/3）                                                     |
| 采集     | 能量达到 `bloom` 后空手右键或破坏结算：花蜜 / 额外种子 / 浆果；采集消耗 45 能量，浆果丛退回未成熟                                    |
| 树形     | 与地形阶段共用 `buildTree()`（`src/world/trees.ts`），自然树与树苗树形一致                                                           |
| 事件     | 写入发出 `plant:grow`（grow / spread / decay / ripen / harvest）；开花 / 采集发出 `plant:bloom` 驱动粒子                             |
| 性能     | 单帧代价只与采样次数相关；能量表上限 4096 条按最旧淘汰，不做全图植物表。`test:botany` / `test:plant-energy` 覆盖全部规则             |

### 8.7.1 v1.6 植物系统深化

四个纯数据模块承担规则复杂度，`Botany` 作为唯一状态协调者：

| 模块                   | 接口                                                       | 职责                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/world/ecology.ts` | `seasonAt(day)` / `weatherAt(seed,day)` / `modifiers(env)` | 6 日一季的历法（一年 24 日）、seed 派生天气、三代谢倍率表；默认 spring/clear 全为 1，`Botany.update/tickAt` 的可选 `env` 不传时保持旧行为逐值中性 |
| `src/world/drops.ts`   | `rollDrops(specs, ctx)`                                    | 稳定哈希判定掉落，替代玩家 / 实体两处 `Math.random`；支持 chance / 数量区间 / 昼夜 / 群系条件                                                     |
| `src/world/soil.ts`    | `nutrientAt/consume/enrich/returnToSoil`                   | 与能量并行的土壤养分场；未跟踪格返回 100（天然肥沃），懒初始化保证旧测试中性；上限 1024                                                           |
| `src/world/compost.ts` | `levelOf/nextId/harvestOf`                                 | 堆肥桶等级编码进 block id 110~118，借 `world.edits` 免费持久化；无需独立状态表 / 存档字段                                                         |

新增状态与约束：

- `Botany` 持有 `energy` / `soil` / `env` 三份状态；`grow()` 成功写入后才扣能量与养分，失败都不扣；`decay()` / 破坏采集归还半份养分。
- 玩家空手右键采集蓄能植物；手持 `item:fertilizer`（+35 养分）/ `item:bone_meal`（+55 养分且 +15 能量）右键目标格施肥。
- 猪 / 羊 12% 掉有机肥，新增骷髅怪（夜间 hostile，75% 掉骨粉）；掉落判定全部走 `rollDrops`。
- `Botany.serializeEcology()/restoreEcology()`：紧凑元组存档，逐条校验坐标 / id / trait / 数值范围，同锚点去重、植物与土壤分别截断 1024；坏档丢弃不抛错。`SaveData` 加可选 `botany/dayCount`，`Sky.setTime()` 回填天数。
- `block:break/place` 订阅额外清掉同 x,z 且同 id 的锚点能量，修复柱状 / 藤蔓中间段被拆后残留储能。

### 8.8 内容体系（v1.5.2 正式版）

内容体系由四个新模块承担，接线仍遵守 `main → services → 业务模块` 单向依赖；生成器
不接触 DOM / three：

| 模块                                                    | 接口                                                                                                             | 职责                                                                                                                                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/tuning.ts`                                    | `POPULATION` / `BREED` / `DROPS` / `BREED_FOODS` / `ANIMALS`                                                     | 纯数据数值中心：既有种群 / 交互距离原样搬入，新动物 / 掉落 / 繁殖 / 食物参数集中一处，调参零改调用方                                                 |
| `src/world/dropLogic.ts`                                | `scatterOffset` / `canPickup` / `mergeKey` / `dropsMerge` / `shouldDespawn` / `advanceWater`                     | 可见掉落物的纯判定（无 three / DOM）：确定性散开、拾取半径与延迟、同类合并、超时 / 掉出世界、入水终端下沉与水平衰减                                  |
| `src/entity/droppedItem.ts`                             | `DropManager.spawn / update / clear` 与 `DroppedItem`                                                            | 渲染与生命周期：复用 `moveBody` 做碰撞、按材料键缓存几何 / 共享材质、浮动自转、入水水花与拾取反馈；拾取 / 消失只 `scene.remove`，不 dispose 共享资源 |
| `src/entity/breeding.ts`                                | `isBreedFood` / `pickMate` / `canBreed`                                                                          | 纯规则判定：食物白名单、按实体 id 升序稳定择偶、同类成体求爱且冷却结束才可繁殖；状态字段（age / loveTimer / cooldown）挂在 `Entity` 上               |
| `src/ai/Node.ts` / `Blackboard.ts` / `AIContext.ts`     | `NodeStatus` / `Node.tick` / `Blackboard` / `makeTickContext`                                                    | 行为树基础：节点基类、黑板、确定性 RNG（`mulberry32(hash(worldSeed, entityId, label))`）                                                             |
| `src/ai/composites.ts` / `decorators.ts`                | `Selector` / `Sequence` / `Parallel` / `RandomSelector` / `Inverter` / `Repeater` / `UntilFail` / `UntilSuccess` | 复合节点与装饰器，控制流组合                                                                                                                         |
| `src/ai/conditions.ts` / `actions.ts` / `Perception.ts` | 条件 / 动作节点库 + 只读感知视图                                                                                 | 节点只依赖 `TickContext` 接口，不 import three / World / DOM；副作用经 `ctx.events` / `ctx.api` 发送                                                 |
| `src/ai/BehaviorTree.ts` / `registry.ts`                | `BehaviorTree.fromJSON` / `NodeRegistry`                                                                         | JSON 编译器与节点注册表，支持热重载                                                                                                                  |
| `src/ai/AIService.ts` / `AIComponent.ts`                | `registerType` / `attach` / `update` / `enable` / `disable` / `reloadConfig`                                     | 每帧批量更新、分帧预算，实体 spawn/despawn 时 attach/detach                                                                                          |
| `src/ai/behaviors.ts` + `behaviors/*.json`              | 25 份内置行为树 JSON（`registerType` 注册 29 种实体类型）                                                        | schemaVersion 2 双形态；P5-7 起被动生物全部有树（走停 / 觅食 / 受击逃开 / 狐怕人），未挂树的实体仍走实体层硬编码漫步兜底                             |

新增动物（牛 / 鸡 / 兔）与猪 / 羊一起进入 `ANIMALS` 加权生成表，权重与掉落走
`dropHash(seed, 'spawn:'+serial, 0)` 抽取；五种被动动物均可喂食繁殖。`ITEMS` 追加
6 项（煤炭 / 皮革 / 牛肉 / 鸡蛋 / 羽毛 / 兔肉），煤矿石改掉 `item:coal`，新增
「煤炭 + 木棍 → 4 火把」配方。掉落物**不进存档**（同生态状态之外的临时实体），
由 `DropManager.clear()` 在 newWorld / 返回标题 / 重生时清空。

**确定性范围**：新增的散开与加权抽取一律走 `dropHash(seed, source, index)`，
禁止在这些路径写 `Math.random()`。项目的确定性硬规则（见
[PROJECT-EXPERIENCE.md](PROJECT-EXPERIENCE.md)）只约束**掉落判定**；既有实体 AI
的游荡 / 生成坐标 `Math.random()` 属既有技术债，本轮不动、不承诺跨会话复现。

**图集 append-only 纪律**：图集为 64×64=4096 槽，新 painter 必须在全部既有
painter **之后**追加注册，既有 tile 索引（0..63 及其后各段）保持不变，否则旧存档
`edits` 指向的方块几何会错位。新物品纹理与方块纹理一样末位追加；方块 id 同样只追加
（内容体系本轮不新增方块；合并 v1.7.0 内容植物扩充后总数为 152——原 141 基线 + 11 种新方块，内置 id 到 177）。

### 8.9 火光与饥饿（v1.5.4）

火光与饥饿把「白天耕种 / 狩猎 → 傍晚生火烹饪 → 夜晚守火进食」的核心循环补上，
由火焰、熔炉、温暖三部分 + 一套火光方块与饱和度数值组成。接线仍遵守
`main → services → 业务模块` 单向依赖：`FireSystem` / `WarmthSystem` 实现 `System`，
由 `main.ts` 构造并挂进引擎；熔炉本体为纯逻辑类 `Smelting`，由主循环 `tick(dt)` 驱动。
状态只存内存与存档可选字段，不写世界方块差分：

| 模块                                    | 接口                                                                            | 职责                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/world/blocks.ts` / `mesher.ts`     | `BlockShape`（新增 `'slab' \| 'candle'`）、`emitFace(..., bounds?)` / `emitBox` | 火光方块地基：营火 / 灯笼 / 蜡烛 / 火焰（id 174~177）与任意盒几何，`icon` / `makeBlockGeometry` 同步支持子盒   |
| `src/core/tuning.ts`                    | `FOOD_VALUES` / `FLAMMABLE` / `WARMTH` / `FIRE` / `NEW_ITEMS`                   | 数值中心：16 种可食物与饱和度、103 条可燃概率、温暖与火焰参数集中一处；`NEW_ITEMS` 食物值从 `FOOD_VALUES` 派生 |
| `src/world/fire.ts`                     | `FireSystem` / `isHeatBlock` / `isFireNear` / `scanHeatSources`                 | 火焰蔓延与伤害：双热源、6 邻引燃、寿命熄灭、支撑检查、玩家 / 实体灼伤、刷怪规避                                |
| `src/world/lava.ts` / `lavaEruption.ts` | `LavaSystem` / `lavaEruptionAt` / `lavaVentErupts`                              | 岩浆接触伤害、可燃邻格引燃、喷涌口周期喷发与瞬时 lava 清理；13 日窗口和逐口相位均为种子 + 游戏日纯函数         |
| `src/player/smelting.ts`                | `Smelting` / `SMELT_RECIPES` / `FUEL_UNITS` / `FurnaceSave`                     | per-block 熔炉状态机：输入 / 燃料 / 输出 + 燃烧 / 进度，10s 烧一件，破坏 `take()` 掉落，存档往返               |
| `src/ui/furnace.ts`                     | `FurnacePanel`                                                                  | 熔炉三槽面板 + 进度 / 燃烧条；打开时不暂停游戏                                                                 |
| `src/world/warmth.ts`                   | `WarmthSystem` / `warmthTarget` / `approach` / `MAX_WARMTH`                     | 轻量温暖：靠近热源升、远离降，达标降低回血饥饿门槛                                                             |
| `src/ui/campfire.ts`                    | `CampfirePanel` / `CAMPFIRE_STACK_LIMIT`                                        | 营火两槽「直接烤」面板：点输出即时烤熟 1 个，无燃料无进度；关闭退回槽内材料                                    |
| `src/player/survival.ts`                | `SurvivalState.saturation` / `eat()` / `serialize()` / `restore()`              | 完整饱和度：进食叠加、exhaustion 先扣饱和度、回血门槛、旧档缺省                                                |
| `src/save/save.ts`                      | `SaveData.saturation?` / `warmth?` / `furnaces?`（`cells`） / `isFurnaceSave`   | 存档可选字段与逐条校验；不 bump save version                                                                   |
| `src/core/options.ts`                   | `fireSpread`                                                                    | 设置项「火焰蔓延」默认开启，设置页「实验性玩法」组可关                                                         |

**火焰蔓延**：`FireSystem` 内部以 `Map<key, {x,y,z,age,life}>` 跟踪热源，由玩家周围
定期扫描发现 + 自身点燃直接入表。每拍最多处理 `FIRE.maxPerTick` 个火源，对 6 邻判定：
邻格本身可燃则直接引燃（正下方支撑除外，否则火焰会立刻失去立足点自熄）；邻格是空气
且下方是实心可燃方块则引燃该空气格，让地面火横向铺开。蔓延开关关闭时只燃尽、不引燃，
已有火焰仍按寿命燃尽并造成伤害。点燃 / 熄灭走 `world.setBlock(..., record=false)`，
不写玩家编辑差分，读档后火焰熄灭。玩家 / 实体站在火 / 营火上每 `FIRE.damageInterval`
秒受 `FIRE.damage` 点伤害，实体计时由系统自管（`Entity.hurt` 无无敌帧）。

**事件接线与营火豁免**：`FireSystem` 自身不播音效，只发 `fire:ignite` / `fire:extinguish`；
`main.ts` 订阅 `fire:ignite` 播放 `sound.crackle()`（0.15s 节流，避免蔓延刷屏），
`fire:extinguish` 暂无内置音效、保留订阅作为插件钩子。营火面板打开时 `mode` 保持
`playing` 但输入被禁用，`FireSystem` 经 `isPlayerBusy`（`hud.campfireOpen`）跳过玩家灼伤，
实体伤害不变；面板底部常驻提示「营火中无法移动，Esc 关闭；火焰不会灼伤你」。

**岩浆与喷涌**：`LavaSystem` 复用液体方块的渲染 / 游泳管线，只在玩法层处理岩浆接触伤害、
岩浆块脚下伤害、邻格引燃和喷涌口喷发。扫描半径只负责发现热源与喷涌口；伤害必须命中玩家 /
实体的脚 / 身体格或脚下岩浆块，不能因数格内存在岩浆而扣血。喷涌调度在 `lavaEruption.ts`
中以 13 个游戏日为周期，全球窗口为第 9~11 日（0 起，第 10 日峰值），单口偏移由坐标 + 种子
哈希决定；喷发写入的临时 lava 与火焰一样使用 `record=false`，到期只清理本系统写入且仍为
lava 的格子。`settings.weather` 是总闸，运行时开关经 HUD 设置回调与 `applyAllSettings`
同步到 `lava.enabled`；关闭后不产生新伤害 / 引燃 / 喷发，已有临时 lava 仍会到期清理。

**熔炉与烹饪（融合远端）**：熔炉本体为 `Smelting` 的 per-block 状态（`input/fuel/output`

- `burn/burnMax/progress`），每件物品烧 `SMELT_SECONDS`（10s）；`burn` 耗尽后自动消耗下
  一个燃料，`progress` 满时输入 -1、输出 +1 产物。状态序列化为 `furnaces.cells`（坐标 +
  三槽 + 燃烧 / 进度秒数），`restore()` 逐条校验坐标 / 数值 / 材料白名单后重建，坏条目跳过；
  方块被挖掉时 `take()` 返回三槽内容供掉落。营火定位为光源 + 温暖 + 驱敌，不做第二套熔炉
  UI，改用无燃料两槽「直接烤」面板（`CampfirePanel`）：点输出即时烤熟 1 个，可烤物判定与
  熔炉共用 `smeltOutputOf`，关闭面板把槽内材料退回背包。新增配方：8 圆石 → 熔炉、
  圆石×3 + `#log`×3 + 煤×1 → 营火。

**温暖与饱和度**：`WarmthSystem` 每 0.2s 重算玩家 6 格内最近热源，按
`clamp(1 - dist / (radius + 1), 0, 1) * 100` 求目标值并指数逼近；温暖 ≥ 50 时回血饥饿
门槛由 18 降到 14。饱和度 0~20，进食叠加但不超过当前饥饿值，exhaustion 先扣饱和度、
饱和为 0 再扣饥饿，回血额外要求 `saturation > 0`。可食物值统一由 `FOOD_VALUES` 派生
（`survival.ts` 的 `foodDef`），`tuning.ts` 不再保留重复的 `NEW_ITEMS` 表。两者与
`furnaces` 都是存档可选字段，旧档缺省 `saturation = MAX_HUNGER`（20）/ `warmth = 0`。

**测试与验证**：新增 `test/fire.test.ts` / `test/warmth.test.ts` /
`test/survival-saturation.test.ts` / `test/campfire.test.ts`（Vitest）；
`test/smelting.test.ts` 覆盖熔炉配方 / 燃料 / 状态机 / 存档往返，并扩展兔肉配方与
`crafting_table` / `bookshelf` 燃料；`terrain-system-check` / `botany-rules-check` 的
方块总数 152→156。`check:version` 校验 `VERSION` / `RELEASE` 在唯一版本源与三处声明中一致（现行值见 `src/core/version.ts`）。

### 8.10 后处理链（v1.6.4「流光」）—— 已于 1.6.11 整体移除

`src/gfx/postFx.ts`（EffectComposer / UnrealBloomPass / OutputPass / GradePass / 电影级 pass，
off / vanilla / vivid 三档与 mood 平滑）与引擎 `RenderPipeline` 分流已整体删除：主循环恒为
`renderer.render(scene, camera)`，默认路径逐像素等同 v1.6.4 之前。设置项 `Options.postFx`、
HUD 视频页「画面效果」循环行、URL `?post=` 覆盖同步移除；旧 localStorage 中的 `postFx` 键
不再被白名单识别。同批 P2 又移除了画质档位系统（QualityMode / governor / dynamicResolution / SSAA），
见 §8.14。历史设计存档见 [plans/2026-12-05-post-fx.md](plans/2026-12-05-post-fx.md)。

### 8.11 水面观感升级（跟随「灵动视效」档）—— 已于 1.6.11 归零

原随 `uVivid` 门控的片元升级（fresnel 天空反射 / 日月波光 / 离岸泡沫带 / 焦散微光）已随后处理链
一并移除；chunkManager 只保留动态海洋顶点波形（多频浪 + 潮汐）这一套唯一实现，
P2 起恒定完整波形、无低档回退分支（原 `uOceanQuality` 门控已删）。P3 进一步删除
`?water=legacy` URL 解析占位与 `waterUniforms` 中失去消费者的太阳方向 / 反射色字段，
P3 后续又清掉同样无 shader 消费者的 `uCurrentDir`（每帧 `currentAt()` 洋流采样一并移除），
水面只剩 `uTide` / `uWaveAmp` 两个 uniform。

### 8.12 电影级视觉增强（v1.6.7「焕然一新」，并入灵动视效）—— 已于 1.6.11 整体移除

原独立 `cinematic` 档（曾并入 `vivid`）及其 CinematicPass、`Sky.cinematicBlend` 联动
（天穹提饱和 / 暮光加艳 / 太阳光晕放大 / 双层星空提亮）均已删除，天空回到无档位的唯一实现，
不再有「按档位平滑写入」的帧逻辑。历史 ABBA 数据仍存于 [EXPERIMENTS.md](EXPERIMENTS.md)
§11 / §12 与 `test/artifacts/post-exp/`，仅作存档，不再更新。

#### 保留：大气模型、季相层与高度场太阳阴影（v1.6.10）

以下能力不依赖后处理链 / 画质档位，随 v1.6.11 渲染收敛保留：

- **大气模型**（`src/gfx/atmosphere.ts`）：天空调色 / 雾区间 / 昼夜光比 / 月光 / 星空门控收敛为纯函数，
  以**太阳高度角**为自变量做关键帧插值；`Sky.update()` 只负责读模型写 uniform 与灯光。
  天穹 shader 自带 sRGB 编码（裸 ShaderMaterial 不会走 `<colorspace_fragment>`，漏编码会让天空偏暗偏艳、
  与雾/地形出现地平线色差）；直射光与区块天空光都乘太阳高度曲线，黄昏/黎明世界会一起暗下来；
  夜间太阳方向光退到环境底噪，改由与太阳反向的冷色月光打光；雾距随降水压短、随海拔拉长。
  `?atmos=legacy`（或 `Sky.refined = false`）回到改造前曲线，供受控实验同页翻转，见
  [EXPERIMENTS.md](EXPERIMENTS.md) 第 18 节。`test:atmosphere` 断言关键帧 / 雾 / 光比的纯逻辑。
- **季相与群系植被色图**：`SeasonMix` uniform 按季相权重给染色植被叠加春 / 秋 / 冬色（夏相严格跳过），
  冬季朝上露天染色面叠雪顶；叶色底图由 `aClimate` 打包的群系温度 / 湿度经 `foliageColormap.ts` 解码，
  季相只在该底图之上偏移，不再使用世界坐标程序化噪声。
- **光线追踪太阳阴影**（`src/world/sunShadows.ts`）：体素地表是 2.5D（一列只有一个顶面高度决定
  上方是否被遮挡），因此不做全路径追踪 / 屏幕空间阴影，而是把玩家周围 160×160 格的地表最高方块
  烘成一张 8 位 `DataTexture`，在区块 shader（`ChunkManager.injectLight`）里沿太阳方向做 6 步
  几何步进的 ray march（2 → 2×1.7⁵ ≈ 28 格），命中高度即判遮蔽。命中只压暗**天空光**分量并褪掉
  太阳染色（日落时受光偏暖 / 背光偏冷），方块光不受影响；高度场由 `session.updateUiFrame` 按
  1 秒 / 移动 8 格节流重建（只改 uniform，不重网格化），液体与十字面植物不投影。
  `?rt=off` 让 shader 不注入阴影指令；`auto` 档在移动端与软件光栅器（SwiftShader / llvmpipe）上关闭，
  `?rt=on` 可强制开启。`test:sun-shadows` 断言列顶面扫描 / 跨区块接缝 / 阴影几何 / 昼夜门控。

### 8.13 3D 密度场优化与设置页现代化（v1.6.7-alpha.3）

- **3D 密度场**（`src/world/generator.ts` 的 `applyDensityTerrain`）：洞穴由阈值透镜空腔改为
  「脊线场 `1-|fbm3|`」连通隧道 + 二级噪声扰动，加厚地表结壳（陆地 `crustLand=3` / 海床
  `crustOcean=6`）；岩檐厚度取整 `floor`→`round` 连续化；浮岛厚度与岛心强度正相关形成纺锤 /
  倒锥轮廓。形态参数集中在 `DENSITY` 常量便于受控实验。三条既有契约（保留 h 顶面、h+1/h+2 留空、
  h+3 以上有悬挑）与同种子确定性由 `3d-experiments` 守护。默认 `heightfield` 模式零变化。
- **设置页现代化**（`src/ui/hud.ts` + `src/ui/ui-polish.css`）：面板顶部新增分类导航
  （全部 / 常用 / 玩法 / 实验 / 开发者）+ 实时搜索框；分组标题可点击折叠。过滤只切换显示
  （`applyOptionsFilter`），不动任何选项行 DOM 引用与 `syncOptions` 逻辑；分组元数据记在
  `dataset.category`，打开设置页时清空搜索词避免过滤残留。实测分类 / 搜索过滤正确、0 控制台报错。

### 8.14 画质档位与动态分辨率（v1.6.10）—— 已于 1.6.11 P2 整体移除

原「auto / 高 / 均衡 / 省电」四档 + `QualityGovernor` 跨端动态分辨率整套系统已删除：
`src/gfx/qualityGovernor.ts`、`engine.setQualityScale()` / `qualityScale` 字段、
`Options.quality` / `dynamicResolution` / `frameTarget`、设置页三行、CraftAPI
`settings.quality()` / `setQuality()` 与插件权限键一并移除。画面只有一种质量：
`pixelRatio` 恒等于 `basePixelRatio`（设备原生 DPR，移动端上限 1.25 / 桌面 2），
不做超采样、无运行期降档；性能交给内部优化（本期未做）。旧 localStorage 中的
`quality` / `dynamicResolution` / `frameTarget` 键自然失效（不回迁移）。
水面 `uOceanQuality` 与水下深度雾的降档门控同时移除，恒定最高表现。

### 8.14.1 P3：细腻着色移除与水面参数归零（1.6.11）

- **细腻着色整体删除**：`Options.refinedShading`（默认开启）、设置页开发者组「细腻着色」行、
  `onRefinedShading` 回调与 `injectLight()` 的屏幕空间法线太阳调制 GLSL / `refinedUniforms`
  全部移除；不透明 / 半透明通道回到「烘焙面明暗 × AO + 昼夜天空光 + 方块光」的均匀光照，
  逐像素等同该增强加入前的路径。旧 localStorage 中的 `refinedShading` 键自然失效（不回迁移）。
  注：旧接线只在设置页切换 / 重置 / 导入时写 `uRefined`，冷启动并未把默认值下发到 shader
  （初始 0），因此移除前默认截图本就几乎无该效果，移除后无可测画面差异。
- **`?water=legacy` 彻底移除**：`LaunchState.legacyWater` 字段与 URL 解析删除，
  全仓不再有该对照参数；水面只有 §8.11 的唯一顶点波形实现。`?perf=off` 的语义仅为
  D1 帧预算 / 驻留与 D4 节流等内部优化开关，从不引用水面 legacy 分支。

### 8.15 实体 AI 五层架构（v1.6.10-alpha.1「心智觉醒」）

`src/ai/` 在 1.6.10-alpha.1「心智觉醒」里从行为树骨架扩展为五层递进结构，每层都是纯数据模块
（不 import three / World / DOM），只有最外层与实体层有交互：

```text
感知层 Perception v2（src/ai/Perception.ts + src/ai/sensors.ts）
  FOV 扇形 / DDA 遮挡 / 听觉声源 / 邻近实体 / 危险评估   → SensorSnapshot
        ↓
记忆层 Memory（src/ai/memory.ts）
  威胁 / 兴趣点 / 受击，带 TTL 与置信度衰减            → MemoryEntry
        ↓
目标层 Goals（src/ai/goals.ts）
  效用打分 + 迟滞防抖（1.15×）                        → Goal
        ↓
执行层 BehaviorTree v2（src/ai/BehaviorTree.ts + src/ai/composites.ts）
  goalSelector 按目标选子树（fallback = v1 树）           → 黑板意图
        ↓
运动层 Locomotion（src/ai/locomotion.ts + src/ai/pathfind.ts）
  A* 路径跟随 / 跳跃意图 / 卡住重规划                   → moveYaw / moveSpeed / jumpRequested
        ↓
实体层 src/entity/entity.ts（既有消费通道 + 2 个新增字段）
```

**行为配置形态**：`src/ai/behaviors/*.json` 为唯一真源，schemaVersion 2 采用双形态 —— `root` 是 v1 行为树
（逐字保留既有配置），`goals` 是与 `root` 平级的目标分组；编译成 goalSelector 时以 `root` 作 fallback，
因此未接目标层的调用方（模组、旧断言）拿到的仍是与升级前一致的行为。

**被动生物行为树（P5-7）**：`cow / chicken / rabbit / horse / alpaca / fox / elk / bison` 八份新增 JSON
（schemaVersion 2，纯 `root` 树、不接目标层），只用内置原语，统一骨架为
`selector(recheck) → [sequence(HealthPctLt(pct<90%) + DistanceLt(player, 近) → FleeFrom(minDist)),
randomSelector(Wander, EatGrass)]`。要点：

- 走停与觅食用 `randomSelector` 每 tick 重排（随机走 `ctx.rng('randomSelector')`），不接目标层——
  实测目标层存在粘滞（选择迟滞 1.15× 且当前目标分数不随时间刷新），白天无法稳定切进觅食；
  纯 root 树保证行为混合、逐帧可复现。
- 「受击后逃开」实现为**距离界守卫**（受伤且玩家在近距内才触发，拉开到 `minDist` 自动失效），
  而非计时器；不为它新增原语。
- 狐狸是反向特例：`DistanceLt(7) → FleeFrom(minDist 11)`，人靠近即远离，人不在则游走。
- 麋鹿 / 野牛只有走停 + 觅食；受击逃跑与愤怒反击仍由实体层既有 `fleeTimer` / `angerTimer` 接管，
  避免实体层与 AI 双头决策。
- 速度沿用数值真源 `core/tuning.ts`（牛 / 羊驼 0.9、鸡 1.1、兔 1.4、马 1.6、狐 1.3、麋 1.25、野牛 0.85）。
- 实测 60 个新被动树实体同屏单帧 ≈ 0.1 ms（min-of-5），约 1.7 µs / 实体 / tick，远低于 2 ms 预算。
- 未挂 AI 的实体（模组、旧路径）保留实体层硬编码漫步兜底；`test/passive-behaviors.test.ts`
  锁定加载、确定性（同种子逐帧序列一致）、行为语义与无 `Math.random`。

**边界铁律**

1. AI 层只产出**意图**，物理与渲染仍在实体层：既有黑板字段（`moving / moveSpeed / moveYaw /
   flyTargetY / wantAttack`）语义不变，实体层只新增消费 `jumpRequested`（跨 1 格高差）与
   `shootRequest`（远程箭矢方向）两个字段。
2. 远程攻击不碰 three：`ArrowManager.shoot` 收 `THREE.Vector3`，因此 AI 只写单位向量，
   由组装根注入的 `EntityContext.shoot` 回调转成箭矢。
3. 记忆**不入存档**：沿用「黑板读档重置」约定，读档后记忆自然重建。
4. 难度只进全局设置（`Options.difficulty`）并同步进存档 `settings`，**不新增存档字段**。
5. 随机性一律走 `mulberry32(hash(worldSeed, entityId, label))` 的**持久流**：每实体每 label
   一条流、跨 tick 连续推进（旧实现每 tick 重建并只取首值，会让生物每帧拿到同一个随机数）。

**调度**：`AIService.update` 维持 2ms / 帧预算，按「敌对 → 被动 → 环境」分桶，
超预算时记录桶内游标、下一帧从断点继续（旧实现直接 break，会把本帧剩余实体整段丢掉）。
邻近实体快照按 `AI_PERCEPTION.refreshTicks`（默认 4 帧）节流刷新，避免每帧 O(N²)。

## 8.16 Headless CLI 服务端与状态输出（1.6.10-beta.3 P0）

> 目标：把游戏模拟从浏览器渲染层剥离成 **CLI 服务端**，对外输出 **state_output**，
> 前端可自由选择（现有 three.js 单文件客户端只是其中一种），插件体系保留。
> 分支 `feat/headless-server`；方案与分期见仓库根 `_cli-server-proposal.md`。

### 两条路径共用同一份模拟

- `bootstrap/sim.ts`：全部逻辑推进（天气 / 光照 / 灾害 / 区块时钟 / 玩法 / 生态 / 火 / 温寒…），
  注册到既有 `FrameScheduler`（阶段 / 优先级不变）。表现副作用经可选钩子 `SimFx` 回灌。
- `bootstrap/coreSystems.ts`：纯环境系统构造（无粒子 / 无画渲染器 / 无天空网格）。
- 浏览器 `bootstrap/frame.ts` 只保留：`SimFx` 真实实现 + 输入 / 粒子 / 画 / UI / 远平面注册。
- 历法单一真源：`world/calendar.ts`（`WorldCalendar`），`gfx/sky.ts` 改为转发——两条路径同一条时间线。

### 平台件注入（结构端口 + headless 占位）

消费方类型由具体类收窄为接口，headless 侧注入占位实现，**运行时零新增依赖**：

| 端口            | 浏览器实现                        | headless 实现                                             |
| --------------- | --------------------------------- | --------------------------------------------------------- |
| `AtlasLike`     | `TextureAtlas`（canvas 纹理）     | `HeadlessAtlas`（空几何 / 空纹理 / UV 常量）              |
| `SoundLike`     | `SoundEngine`（WebAudio）         | `NullSound`                                               |
| `ParticlesLike` | `Particles`（THREE.Points）       | `NullParticles`                                           |
| `InputLike`     | `Input`（DOM 事件）               | `SyntheticInput`（命令通道写入）                          |
| 实体 / 玩家模型 | `type.build()` / `PlayerModel`    | `createNullMobModel()` / `createNullPlayerModel()`        |
| 区块调度        | `ChunkManager`（含网格 / Worker） | `LogicChunkManager`（生成 + 光照 + 驻留，dirty 每帧排空） |

`three` 场景图对象（Scene / Group / Vector3 / 材质）在 Node 可安全使用，只有 `WebGLRenderer`
与 canvas 纹理不可用——因此占位策略是「真实场景图 + 无像素资源」，而非重写逻辑。

### CLI 与状态输出

- 本地批处理：`npm run server -- --seed N --ticks M --dt S --out F.jsonl`（JSON Lines 全量快照）。
- **服务模式**：`npm run server -- --serve [--port 8080] [--tick-rate 30]`——零依赖 WebSocket 服务端
  （`src/server/net/wsServer.ts`，Node `http` + 手写 RFC6455 子集：粘包 / 分片重组 / ping-pong / close）。
  任意前端（浏览器 WebSocket、Node 客户端、其他语言）都可直接连接，这是「前端自由」的验收口径。
- 权威会话 `src/server/net/serverSession.ts`：服务端是唯一权威（编辑序号 / 生物结算 / 伤害），帧层完全复用
  `services/replay/protocol.ts` v10 信封（与浏览器联机同版本），并扩展类型表：`COMMAND`(28) 上行输入注入 / `FULL_SNAPSHOT`(29) join 单播 /
  `STATE`(30) 节流广播；下行增量复用 `EDIT`(3)、`ENTITY_SPAWN_BATCH`(25)、`ENTITY_DESPAWN_BATCH`(26)、
  `ENTITY_MOVE`(14)、`MEMBERS`(8)。实体表每 5s 全量校正一次，兜住丢帧漂移。
- **v10 对等能力（与浏览器联机宿主同一口径）**：服务端同样处理 `HELLO`(1) 报名（昵称 + 稳定 `clientId`，
  校验世界身份）、`CHAT`(31) 房间聊天（权威改写身份 / 限流 / 禁言 / 聊天史回放）、`RESUME`(32) 与
  `RESUME_OK`(33) 会话续传（断线保留座位并沿用座位 id、按 `have` 补发缺口）、`PROGRESS`(6) 水位自愈；
  成员表带 `connected` / `muted`。判定口径抽到共享模块：`services/replay/worldIdentity.ts`（世界身份）、
  `services/replay/limits.ts`（v10 共享限额）——服务端只依赖这两个轻量模块，不把整棵浏览器会话图拖进 Node 侧。
  座位宽限期与聊天限流走**虚拟时钟**（按 `flush` 累计的 dt，不读墙钟），断线重连与限流行为因此可离线复现。
- 端到端回归：`test/server-session.test.ts`（裸 WebSocket 客户端：join 拿快照 → STATE 持续 → COMMAND 驱动玩家
  → ping 回执）与 `test/server-session-v10.test.ts`（8 项：HELLO 报名 / 聊天权威改写 / 限流 / 禁言 /
  续传沿用座位 / 座位过期 / 水位自愈 / 世界身份拒绝）；另有一次性 CLI 探针验证 `--serve` 真实进程闭环。
- 尚未做：官方 Web 前端 adapter（P1 剩余）、存档读档、插件宿主 headless 兼容（P2）。

## 9. 后续路线（带验收标准）

| 版本   | 目标                                  | 可机械检查的验收标准                                                                                                                                                                                                              |
| ------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1.5.4 | 火光与饥饿（已完成）                  | 4 个火光方块 id 174~177 append-only；熔炉采用远端 `Smelting` + `FurnacePanel`；`fire` / `warmth` / `survival-saturation` / `campfire` Vitest 与 `smelting-check` 全绿；`terrain-system-check` 方块总数 165；`check:version` 1.5.4 |
| v1.3.0 | Worker 池（least-busy 派发）          | 实景 `workerCount ≥ 1` 断言，回归全绿，多核环境吞吐随核数线性提升                                                                                                                                                                 |
| v1.3.0 | 天空光 / 方块光（已完成）             | `light-check` 21 项断言（v1.3.1 补遮光回收、跨区块天窗与幂等往返回归）；mesher 面覆盖与光照逐格一致                                                                                                                               |
| v1.4.0 | 方块扩充 + 地形生成体系整合（已完成） | `terrain-system-check` 18 组断言：id 45~54 末位追加、阶段顺序、10 种新方块自然生成位置                                                                                                                                            |
| v1.4.1 | 植物生态 + 内在能量体系（已完成）     | 35 种植物 / 树种 append-only；`botany-check` 28 组 + `plant-energy-check` 29 组断言                                                                                                                                               |
| v1.6.0 | 花海扩充 + 植被表现力（已完成）       | 追加 28 种植物（id 92~119）、花圃 / 浮萍 / 洞穴发光植物、植物高度分层与风摆；`terrain-system` 42 组 + `botany` 34 组 + `plant-energy` 32 组断言                                                                                   |
| v1.4.2 | 透明通道按距离排序                    | 玻璃/水叠加无穿帮截图断言                                                                                                                                                                                                         |
| v1.5.0 | 合成系统（已完成）                    | `crafting-check` 43 组断言：配方表结构、有序 / 无序匹配、3×3 内偏移摆放、材料组、背包取放闭环                                                                                                                                     |
| v1.4.3 | AABB 脱困                             | 被方块包围时可在 2 秒内脱出                                                                                                                                                                                                       |
| v1.4.4 | 光照服务化（可选）                    | `LightEngine` 经 `ServiceContainer` 注入且不修改 main.ts 业务代码                                                                                                                                                                 |
| v2.0   | 护甲 / 联机                           | 以插件形式实现，不新增 `main.ts` 事件接线                                                                                                                                                                                         |

> 编号说明：表中 `v1.6.0 花海扩充 + 植被表现力` 与其他历史 `v1.6.0` 标题均沿用早期规划编号，仅作历史记录保留；现行版本号以 `src/core/version.ts` 的 `VERSION` / `RELEASE` 为准。

**当前建议**：不要先上合成/护甲/更多怪物。地形生成已收敛为可测试的阶段管线，
下一步做透明排序与 AABB 脱困。

## 扩展点总览

扩展点分两类：**生态规则**经 `PlantRuleRegistry` 接入，**玩家行为**经通用接口 / 事件接入。
二者都遵守 `main.ts → services → api → 业务模块` 单向依赖，核心自身零处理器，无插件时行为与
旧版逐项相等。确定性掉落接缝见本节末尾。

### 生态扩展点（v1.4.3）

`src/world/plantRules.ts` 提供 `PlantRuleRegistry`（按 owner 批量注销、按方块 id
动态解析名称、支持一个方块命中多条规则）。`Botany` 持有该表，在 `applyAt()` 的
内置分支全部未命中时才构造 `PlantRuleContext` 分派；上下文只暴露读世界、带能量
消耗的写入、能量微调三类能力，写入统一经 `plant:grow` 事件，插件拿不到 `World`。

`CraftAPI.botany` 是对应门面，`PluginService.scopeAPI()` 按 `botany:register`
权限裁剪写入口。内置插件 `core:botany-expansion` 的数据与规则放在
`src/plugins/builtin/botanyContent.ts`（纯数据，可编译进测试快照），装配逻辑放在
`botanyExpansion.ts`。依赖方向仍是 `main.ts → services → api → 业务模块`，
插件不 import 引擎内部实现。

**v1.6 增强**：`PlantRuleContext` 新增 `day()/season()/weather()/wind()/soil(x,y,z)/enrichSoil(x,y,z,delta)`；
`PlantRule.priority?: number` 让 `ruleFor()` 按 `(priority, id)` 双键稳定排序（同优先级按
id 字典序），`list()` 暴露 priority。内置扩展包现含 16 条生态规则 + 1 条凋落物循环规则
（含雨天水生补能、风传粉、蜜蜂花园演示）。`wind()` 由 `src/world/wind.ts` 的 WindSystem
注入，未注入时退回「当日风向 + 中性微风」的旧行为。

### 玩家行为扩展点与插件宿主（A2-5）

护甲 / 工具 / 后续联机插件只经以下通用接口接入，核心自身零处理器，无插件时行为与旧版逐项相等：

| 接口                                            | 语义 | 说明                                                                                                                                           |
| ----------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `survival.damage(amount, cause, iframes, kind)` | —    | `DamageKind = attack / explosion / fall / drown / starve / other`，缺省 `other`；透传进 `combat:damage-incoming` 载荷与 `survival:damage` 事件 |
| `player:use-item`                               | 管道 | 右键使用手持物前，返回 `{ handled: true }` 截断默认放置 / 进食                                                                                 |
| `player:mining`                                 | 管道 | 生存模式开始挖一个方块时改写 `time` / `harvest`（桌面 `mineTick` 与移动端 `tapBreak` 共用 `beginMining`）                                      |
| `player:attack`                                 | 管道 | 生存模式近战命中前改写 `amount`（预填 3）                                                                                                      |
| `player:state-snapshot`                         | 管道 | 采样玩家联机状态前改写载荷（`{ hp, food, armor }`）；`core:armor` 经此贡献护甲点数                                                             |
| `player:used-tool`                              | 通知 | 手持工具完成一次挖掘 / 攻击，供耐久结算                                                                                                        |
| `save:collect` / `save:restore`                 | 通知 | `PluginSaveBag`（`TOKENS.PluginSaveBag`）按世界读写 `SaveData.plugins[插件 id]`；停用插件的数据原样保留                                        |
| `PanelHost`（`TOKENS.PanelHost`）               | 服务 | `register` 暂停菜单面板（与合成面板同一暂停态，关闭回来源）、`anchor` 取快捷栏上方锚点、`decorateSlot` 装饰快捷栏格                            |

纯逻辑适配层在 `src/player/playerHooks.ts`，Player 只调用其中函数，玩法全部留给插件。

**附魔与铁砧**（`core:enchanting`，P5-3）：抽取规则集中在 `src/player/enchanting.ts`
（锋利 / 效率 / 保护 / 耐久的确定性三选一、铁砧修理合并与成本递增），效果经
`player:attack` / `player:mining` / `combat:damage-incoming` / `player:used-tool`
四个扩展点接线；附魔状态、铁砧次数与豁免掷点计数经 `save:collect` / `save:restore`
写入 `SaveData.plugins['core:enchanting']`，面板装配在 `src/bootstrap/panels.ts`。

**效果读取口径**（P5-6）：结算路径与其他插件统一经
`effectLevel(map, id)` / `effectTierOf(source, itemKey, id)` 读取，字段名即附魔 id
（`sharpness` / `efficiency` / `protection` / `unbreaking`，新增附魔只需扩展
`EnchantmentId`），状态经 `EnchantState.enchantMap('i:<itemId>')` 读取，缺失 / 非法归一为 0。
数值公式集中在 `src/player/enchanting.ts` 并注明 wiki 出处：锋利 `0.5×(L+1)`（仅剑）、
效率 `+(1+L²)` 附加挖掘效率（仅工具类别与方块匹配时）、保护 EPF 每点 4% / 总上限 20（80%）、
耐久 `L/(L+1)` 豁免（含护甲四槽与 used-tool 统一入口 `unbreakingSkip`）。弓已纳入 `EQUIPMENT`
（kind `bow`），`power` 附魔仅弓可出，箭伤倍率 = 1 + 0.25×(L+1)（wiki「Power」）。

**联机插件**（`core:multiplayer`，v1.7.1-alpha.1 起）：经 `PanelHost.register` 挂暂停菜单
「联机」面板，协议与会话在 `src/services/replay/`（传输 / 信令 / 会话 / 宿主聚合 /
出站预算 / 房间码），渲染镜像在 `src/entity/remoteEntities.ts` / `remotePlayers.ts`。面板不新增核心接口，只经
PanelHost、帧系统与插件事件接入；房间短码 / 二维码为纯前端展示（qrCode 动态 import）。

**v3 能力开放与联机战斗**（协议 `PROTOCOL_VERSION = 6`，帧号连续递增、坏帧丢弃并计数）：

- **公开扩展面**：UI / 帧循环经 `TOKENS.UiCapabilities`（`ui:panel` / `ui:hud` / `loop:frame`）；
  网络经 `TOKENS.NetCapabilities`（`net:transport` 注册传输工厂、`net:message` 注册自定义消息类型
  并在活跃链路内收发）。二者都在 `PluginService.scopeServices()` 里按 manifest.permissions 逐方法裁剪，
  未授权方法为抛错桩；注册表本体 `TOKENS.NetRegistry` 仅可信内置插件可见。
- **内置传输**：真实 WebRTC + 手工信令注册为 `'rtc'`（`services/net/builtinTransports.ts`），
  编排层（`MultiplayerLink`）只按 id 解析，不再 import 具体传输——第三方可注册自己的传输整体替换通道。
- **帧**：`PLAYER_STATE`（生命 / 饥饿 / 护甲，宿主持有 per-peer 权威表）、`ATTACK_INTENT` /
  `DAMAGE` / `ENTITY_HURT` / `PLAYER_DEATH`（近战统一由宿主仲裁后广播）、`PICKUP_INTENT` /
  `PICKUP_GRANTED`（掉落物）、`PLAYER_DEATH_NOTICE`（访客死亡宣告、宿主回播）。
- **访客侧接缝**：`Player.remoteAttackTarget` / `onRemoteAttack`（仅访客注入，未注入时与单机一致），
  准星命中远端目标时本地只挥手；伤害就地落账走既有 `combat:damage-incoming` 管道，护甲减伤 / 扣耐久零改动生效。
- **房间权限（v9）**：只有宿主能执行权威操作——`kickPeer(peerId)` 移出成员（KICK 帧 + 自退）、
  仲裁攻击意图；访客的越权调用一律被拒（返回 false）。生成 / 移除经 50ms 批量窗口合帧（v8）。
- **联机体系升级（v10）**：协议 `PROTOCOL_VERSION = 10`，新增 `CHAT`(31) / `RESUME`(32) /
  `RESUME_OK`(33)。会话层维护 `clientId -> 座位` 映射与断线座位表：`suspendPeer` 保留座位并广播
  `connected=false`，`expireSeats` 到期除名，`pollTimeouts` 做心跳失联判定；`RESUME` 以访客水位
  `have` 预置回放日志并按缺口补发，换 peerId 时迁移座位与表现层表。聊天由宿主按成员表权威重写
  `id/name` 并做 150ms 限流；本地聊天史按 `mid` 去重。面板新增聊天区与「重新连接」入口（`resumeRoom`）。

**确定性掉落接缝**：`rollDrops(specs, ctx)` 是掉落判定的唯一接缝——测试直接对纯函数
断言概率 / 区间 / 条件，玩家与实体只是两个 adapter（分别以 `b:x,y,z` 与 `e:id:serial`
为来源标识），新增掉落来源不必改判定逻辑。
