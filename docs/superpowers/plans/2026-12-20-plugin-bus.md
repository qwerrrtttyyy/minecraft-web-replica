# 高性能插件通信总线实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为插件提供独立的进程内 `PluginBus` 服务：sync / frame / binary（带 codec 与字节预算）三种通道，加超时/取消/错误回传的 RPC，权限与生命周期自动清理。

**Architecture:** 新建纯逻辑服务 `src/services/bus/PluginBus.ts`（不依赖 DOM / RTC / three），由 `createServices` 创建并注入容器；`PluginService` 按 `manifest.permissions` 为插件创建归属 id 的作用域视图 `ctx.bus`；组装根在现有帧调度器每帧调用 `flush()`。`EventService` 与 `ExtensionRegistry` 保持不变。

**Tech Stack:** TypeScript strict、Vitest、现有 `ServiceContainer` / `PluginService` / `FrameScheduler`。

**Spec:** `docs/superpowers/specs/2026-12-20-code-mod-and-plugin-bus-design.md`

## Global Constraints

- 运行时唯一依赖仍是 `three.js`；总线纯 TypeScript，无 DOM / 定时器常驻（frame/binary 由宿主 `flush()` 驱动，RPC 超时才用一次性 `setTimeout`）。
- 不修改 `EventService` / `ExtensionRegistry` 现有语义与游戏事件热路径。
- 新增权限 `bus:message`，必须同步 `PluginContext.ts`、`scripts/mod-schema.mjs` 镜像、`docs` 权限计数与相关测试。
- 命名空间所有权：`publish` / `defineChannel` / `provide` 只能使用调用插件完整 id 的 `id + ':'` 前缀（名称剩余非空）；不解析 owner/name，兼容含 `:` 的插件 id。
- `ctx.bus.stats()` 只暴露本插件命名空间统计；全局统计仅原始服务 / 可信内置插件可见。
- 二进制通道只能由定义者 `send`；其他插件有权限可 `onChannel`。
- RPC：无提供者立即 reject `BusRpcError('no-provider')`；默认超时 5000ms；提供者注销/停用使进行中请求 reject `'provider-disabled'` 并 abort 处理器；调用方停用清理 pending 与计时器。
- 性能断言只用结构量（计数、队列深度、合并数、丢弃数、字节数），不用墙钟耗时。
- 新测试登记 `scripts/test-suites.mjs`、`package.json` 的 `verify` / `verify:node`，保持 `npm run check:ci` / `check:docs` 通过；版本号不在本计划内推进。

## Review Focus

1. `ctx.bus` 的 onDispose / 停用清理必须撤销订阅、通道、提供者、pending 请求；停用后旧回调不再触发，所有计时器被清理。
2. frame 合并顺序必须是首次入队顺序；同一 `(topic,key)` 只保留最新值但合并计数正确；不同 key 不互相覆盖。
3. binary 队列三种 `overflow` 策略（`drop-oldest` / `drop-newest` / `error`）与坏包解码失败都必须计数且不抛出到无关发送者。
4. RPC 处理器同步抛错、异步 reject、超时、AbortSignal 取消、提供者停用五种路径都要结束 pending 且只 settle 一次，不泄漏 listener / timer。
5. 无 `bus:message` 权限的插件拿到的方法必须全部拒绝，且不能通过 `ctx.services` 取到原始 `PluginBus`。

---

### Task 1: 总线类型与 sync 核心

**Files:**

- Create: `src/services/bus/types.ts`
- Create: `src/services/bus/PluginBus.ts`
- Test: `test/plugin-bus.test.ts`（新建）

**Interfaces:**

- Consumes: `ServiceContainer` 的 `Disposable`；无其他服务。
- Produces（`types.ts`）：
  - `BusChannel = 'sync' | 'frame'`
  - `BusCodec<T> { encode(value: T): Uint8Array; decode(bytes: Uint8Array): T | null }`
  - `rawCodec: BusCodec<Uint8Array>`
  - `PublishOptions { channel?: BusChannel; key?: string }`
  - `SubscribeOptions { priority?: number }`
  - `BusMeta { topic: string; channel: BusChannel; from: string; key?: string }`
  - `BinaryChannelOptions { maxBytes?: number; overflow?: 'drop-oldest' | 'drop-newest' | 'error' }`
  - `BinaryMeta { channel: string; from: string; byteLength: number }`
  - `RpcMeta { from: string; requestId: number; signal: AbortSignal }`
  - `RequestOptions { timeoutMs?: number; signal?: AbortSignal }`
  - `BusRpcErrorCode = 'no-provider' | 'timeout' | 'cancelled' | 'provider-disabled' | 'handler-error' | 'disposed'`
  - `BusRpcError extends Error { readonly code: BusRpcErrorCode }`
  - `BusStats { published: number; delivered: number; coalesced: number; dropped: number; errors: number; binaryBytes: number; pendingRpc: number; rpcTimeouts: number; rpcFailures: number }`
  - `PluginBusView`（publish / subscribe / defineChannel / send / onChannel / provide / request / stats）
  - `BusScope { readonly view: PluginBusView; dispose(): void }`
- Produces（`PluginBus.ts`）：
  - `export const PLUGIN_BUS_TOKEN: ServiceToken<PluginBus> = token<PluginBus>('plugin-bus')`
  - `class PluginBus implements Disposable`，构造参数 `{ maxDepth?: number; maxFrameKeys?: number; rpcTimeoutMs?: number }`，默认 `16 / 256 / 5000`
  - `publish(owner: string, topic: string, payload: unknown, opts?: PublishOptions): void`
  - `subscribe(owner: string, topic: string, handler: (payload: unknown, meta: BusMeta) => void, opts?: SubscribeOptions): () => void`
  - `createScope(owner: string, allowed?: boolean): BusScope`
  - `stats(owner?: string): BusStats`
  - `resetStats(): void`
  - `dispose(): void`
  - 同步通道：订阅按 priority 降序、同优先级注册序升序；订阅者抛错隔离并计 `errors`；递归深度超过 `maxDepth` 时丢弃并计 `errors`（不抛穿调用方）；`publish` 无订阅者不报错。

- [ ] **Step 1: 写失败测试** — 新建 `test/plugin-bus.test.ts`，覆盖：
  - 订阅顺序：注册 priority 0 / 10 / 0 三个订阅者，断言收到顺序 `[10, 0(先注册), 0(后注册)]`。
  - 错误隔离：第一个订阅者抛错，第二个仍收到，`stats().errors === 1`。
  - 递归保护：订阅者内再次 `publish` 同一 topic 形成递归，最多派发 `maxDepth` 次后停止且不栈溢出。
  - 权限/归属：`publish('a:mod', 'a:mod:topic', 1)` 成功；`publish('a:mod', 'other:topic', 1)` 抛错 `/命名空间/`；`publish('a:mod', 'a:mod:', 1)` 抛错；订阅任意合法 topic 允许。
  - 作用域清理：`const s = bus.createScope('a:mod'); s.view.subscribe('a:mod:topic', fn); s.dispose();` 后再 publish 不触发 fn。
  - `createScope('a:mod', false)` 的所有方法调用抛 `/缺少权限 bus:message/`。
  - scoped stats：`a:one` 与 `b:two` 各发布 1 条不同 topic，`aScope.view.stats().published === 1`、`bScope.view.stats().published === 1`，互不可见他方活动（只统计本插件命名空间）。
- [ ] **Step 2: 运行失败** — `npx vitest run test/plugin-bus.test.ts`，预期模块不存在 FAIL。
- [ ] **Step 3: 实现** — 使用 `Map<string, Sub[]>`、每 topic 订阅数组按 priority 插入/排序（或插入时排序，保持 seq）；dispatch 复制/遍历不修改正在遍历的数组；递归深度计数 try/finally；topic 校验 `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/` 且非空；`owns(owner, name)` 为 `name.startsWith(owner + ':') && name.length > owner.length + 1`；按 owner 维护统计计数。
- [ ] **Step 4: 运行通过** — `npx vitest run test/plugin-bus.test.ts` + `npm run typecheck`，预期 PASS。
- [ ] **Step 5: Commit** — `git add src/services/bus/types.ts src/services/bus/PluginBus.ts test/plugin-bus.test.ts && git commit -m "bus: add plugin bus sync dispatch core"`

---

### Task 2: frame 合并通道与 binary codec 通道

**Files:**

- Modify: `src/services/bus/PluginBus.ts`
- Test: `test/plugin-bus.test.ts`

**Interfaces:**

- Consumes: Task 1 的 `PluginBus` / `types.ts`。
- Produces:
  - `PluginBus.publish` 支持 `{ channel: 'frame', key? }`（默认 key `''`），`flush(): void`。
  - `defineChannel<T>(owner: string, name: string, codec: BusCodec<T>, opts?: BinaryChannelOptions): () => void`
  - `send<T>(owner: string, name: string, value: T): void`
  - `onChannel(owner: string, name: string, handler: (value: unknown, meta: BinaryMeta) => void): () => void`
  - `flush()` 同时派发 frame 合并结果与 binary 队列；frame 首次入队顺序决定跨 `(topic,key)` 的 flush 顺序；默认 `maxBytes = 64 * 1024`、`overflow = 'drop-oldest'`。

- [ ] **Step 1: 写失败测试** — 在 `test/plugin-bus.test.ts` 增加：
  - frame 合并：同一 `(topic,key)` 连续 publish 1,2,3 后 `stats().coalesced === 2`；flush 只收到 3；未 flush 前不派发。
  - frame 多 key / 顺序：对 `(t,'a')`、`(t,'b')`、`(t,'a')` publish，再首次发布 `(t,'c')`，flush 顺序为 `a(newest), b, c`（a 首次入队位置不动）。
  - frame 上限：`maxFrameKeys: 2`，依次入队 a,b,c，a 被丢弃且 `stats().dropped === 1`，flush 收到 b,c。
  - binary 正常：`rawCodec` 定义 `'m:chan'`，订阅者收到字节与 `byteLength`；`send` 由非定义者调用抛错；`onChannel` 任意有权限插件可订阅。
  - binary 坏包：codec `decode` 返回 null，订阅者不触发，`stats().dropped` 增加。
  - binary overflow：对 `drop-oldest`、`drop-newest`、`error` 三种策略分别用 `maxBytes` 较小的通道验证队列保留项 / 抛错 / 计数。
  - 统计：`binaryBytes` 反映当前队列字节，flush 后归零；`flush()` 幂等空队列安全。
- [ ] **Step 2: 运行失败** — `npx vitest run test/plugin-bus.test.ts`，预期 frame/binary 用例 FAIL。
- [ ] **Step 3: 实现**
  - frame 队列用 `Map<string, FrameEntry>`（key `${topic}\u0000${key ?? ''}`），首次插入顺序天然保留；更新只替换 payload 并计 `coalesced`；新 key 超过 `maxFrameKeys` 时删除 Map 第一个元素并计 `dropped`。
  - binary 通道表存 `{ owner, codec, maxBytes, overflow, queue: Uint8Array[], bytes }`；`send` 检查 `owner === channel.owner`；encode 抛错直接抛给调用方并计 `errors`；溢出策略按 spec 实现；flush 时按队列顺序 decode，null 计 `dropped`，再按订阅者 priority/seq 派发，派发后清空队列与 `bytes`。
  - `flush()` 先派发 frame，再派发 binary；订阅者抛错隔离计 `errors`。
- [ ] **Step 4: 运行通过** — `npx vitest run test/plugin-bus.test.ts`，预期 PASS。
- [ ] **Step 5: Commit** — `git add src/services/bus/PluginBus.ts test/plugin-bus.test.ts && git commit -m "bus: add frame coalescing and binary codec channels"`

---

### Task 3: RPC 请求/响应与取消/清理语义

**Files:**

- Modify: `src/services/bus/PluginBus.ts`
- Test: `test/plugin-bus.test.ts`

**Interfaces:**

- Consumes: Task 1/2 的 `PluginBus`、`types.ts`。
- Produces:
  - `provide<I, O>(owner: string, name: string, handler: (input: I, meta: RpcMeta) => O | Promise<O>): () => void`
  - `request<I, O>(owner: string, name: string, input: I, opts?: RequestOptions): Promise<O>`
  - 错误码语义按 Global Constraints；`provide` 名字必须是 `owner:` 前缀；重复注册同名 provider 抛错；注销后立即 `no-provider`。

- [ ] **Step 1: 写失败测试** — 在 `test/plugin-bus.test.ts` 增加：
  - 正常往返：`provide('a:svc','a:svc:add',(x)=>{x.n+1})`，`request('b:caller','a:svc:add',{n:41})` 结果为 42；meta.from 为 `'b:caller'`，meta.requestId 为数字，meta.signal 为 AbortSignal。
  - 无提供者：`await expect(request('b:caller','a:svc:none',1)).rejects.toMatchObject({ code: 'no-provider' })`，且不等待默认超时（用 fake timers 断言无计时器或立即 settle）。
  - 默认超时：`vi.useFakeTimers()` 下提供者永不 resolve，request 不传 timeoutMs，推进 4999ms 仍 pending，5000ms reject `code: 'timeout'`，`stats().rpcTimeouts === 1`。
  - 自定义超时与取消：传 `timeoutMs: 50` reject timeout；传已 abort 或中途 abort 的 `signal` reject `code: 'cancelled'`；清理后 handler 的 `meta.signal.aborted === true`（中途取消场景）。
  - 同步/异步错误：handler throw Error 与返回 rejected Promise 都 reject `code: 'handler-error'` 且 `stats().rpcFailures` 增加；只 settle 一次。
  - 提供者停用：发起 pending 请求后注销 provider（或 `scope.dispose()`），请求 reject `code: 'provider-disabled'`，handler meta.signal.aborted 为 true；`pendingRpc` 回到 0。
  - 调用方停用：请求方 `scope.dispose()` 后其 pending 请求 reject `code: 'disposed'`，计时器清理，结果不再 settle。
  - 注册校验：`provide('a:svc','b:other',...)` 抛命名空间错；重复 `provide` 同名抛错；`request` 服务名格式非法抛错。
- [ ] **Step 2: 运行失败** — `npx vitest run test/plugin-bus.test.ts`，预期 RPC 用例 FAIL。
- [ ] **Step 3: 实现** — pending 表存 `{ requestId, caller, providerOwner, resolve, reject, timer, abortHandler, controller, settled }`；`settle` 辅助函数保证只结算一次并清理 timer/listener；`provide` 返回注销函数同时清理该 provider 名下 pending（reject provider-disabled 并 abort controller）；`createScope.dispose()` 清理该 owner 的订阅/通道/提供者/自身 pending；`dispose()` 清理全部并 reject 所有 pending `'disposed'`；`timeoutMs` 校验为有限正数（`request` 时非法抛错）。
- [ ] **Step 4: 运行通过** — `npx vitest run test/plugin-bus.test.ts`，预期 PASS；`npm run typecheck` 通过。
- [ ] **Step 5: Commit** — `git add src/services/bus/PluginBus.ts test/plugin-bus.test.ts && git commit -m "bus: add RPC with timeout, abort and lifecycle cleanup"`

---

### Task 4: `bus:message` 权限与 `ctx.bus` 裁剪视图接入插件体系

**Files:**

- Modify: `src/services/plugins/PluginContext.ts`（新增权限 + `PluginContext.bus: PluginBusView`）
- Create: `src/services/plugins/busCapabilities.ts`（`BusCapabilities` / token / `BUS_CAPABILITY_PERMISSIONS`）
- Modify: `src/services/plugins/PluginService.ts`（`scopeServices` 放行与裁剪、ctx 创建 `bus`、teardown 清理）
- Modify: `scripts/mod-schema.mjs`（`PERMISSIONS` 镜像）
- Test: `test/plugin-bus.test.ts`（`services/index.ts` 的服务创建与导出在 Task 5 接线）

**Interfaces:**

- Consumes: Task 1~3 的 `PluginBus.createScope(owner, allowed)` 与 `PluginBusView`；`PLUGIN_BUS_TOKEN` 定义在 `src/services/bus/PluginBus.ts`（`TOKENS.PluginBus` 是它的别名，避免 `services/index` ↔ `PluginService` 循环依赖）。
- Produces:
  - `PluginPermission` 联合类型与 `PLUGIN_PERMISSIONS` 增加 `'bus:message'`；`scripts/mod-schema.mjs` 的 `PERMISSIONS` 同步。
  - `src/services/plugins/busCapabilities.ts`：`export type BusCapabilities = PluginBusView`（re-export）、`export const BUS_CAPABILITIES_TOKEN: ServiceToken<BusCapabilities> = token('bus-capabilities')`、`export const BUS_CAPABILITY_PERMISSIONS: Readonly<Record<keyof BusCapabilities, PluginPermission>>`（所有方法映射 `bus:message`，`stats` 也映射；无权插件拿到 deny 视图）。该文件只依赖 `../bus/types`、`../ServiceContainer`、`./PluginContext` 的**类型**，避免循环依赖。
  - `PluginContext` 新增 `readonly bus: PluginBusView`（`PluginContext.ts` 用 `import type { PluginBusView } from '../bus/types'`）。
  - `PluginService.runEnable` 在 `scopeServices` 之前创建 scope：`const rawBus = this.services.optional(PLUGIN_BUS_TOKEN)`；容器未提供总线时（现有单测的简化容器）使用一个 deny fallback 视图，所有方法抛 `[bus] 服务未注册`，保证现有测试 `ctx` 形状完整且不崩；有权限（`bus:message`）且总线存在时 `rawBus.createScope(id, true)`，无权限时 `rawBus.createScope(id, false)`（方法抛 `/缺少权限 bus:message/`）。拿到 `busScope` 后立即 `rec.teardown.push(() => busScope.dispose())`，确保 disable / setup 失败都清理。把 `busScope.view` 传入 `scopeServices(id, scopedExtensions, busView)` 并同时赋给 `ctx.bus`。
  - `scopeServices(id, extensions, busView)`：可信插件可取 `PLUGIN_BUS_TOKEN`（= `TOKENS.PluginBus`）原始令牌（`allow` 对 `PLUGIN_BUS_TOKEN.key` 返回 `trusted`，并从 `base` 读取）；声明 `bus:message` 的插件 `require`/`optional` `BUS_CAPABILITIES_TOKEN`（= `TOKENS.BusCapabilities`）返回传入的本插件 `busView`；否则拒绝 `require` / `optional` 为 undefined；`has` / `keys()` 同步反映（只有 `hasBusCapability` 时 keys 含 `BUS_CAPABILITIES_TOKEN.key`，可信额外含 `PLUGIN_BUS_TOKEN.key`）。`BUS_CAPABILITIES_TOKEN` 不在容器中全局 provide，只是 `scopeServices` 的受控虚拟键（同 `extensions` 的做法）；PluginService 内部直接用从 `./busCapabilities` 导入的 `BUS_CAPABILITIES_TOKEN.key` 与从 `../bus/PluginBus` 导入的 `PLUGIN_BUS_TOKEN`，不要 import `TOKENS`。
- [ ] **Step 1: 写失败测试** — 在 `test/plugin-bus.test.ts` 增加（用真实 `PluginService` + 假 CraftAPI；容器提供 `PLUGIN_BUS_TOKEN`）：
  - 新权限注册通过；未知权限仍拒绝；`scripts/mod-schema.mjs` `PERMISSIONS` 与 `PLUGIN_PERMISSIONS` 等价断言已由 `test/mods.test.ts` 覆盖，补一条 `expect(PERMISSIONS_JS).toContain('bus:message')`。
  - 无权限插件：`ctx.bus.publish(...)` / `ctx.bus.stats()` 抛 `/缺少权限 bus:message/`；`ctx.services.has(BUS_CAPABILITIES_TOKEN)` 为 false，`keys()` 不含；`ctx.services.require` 拒绝；不能取到 `PLUGIN_BUS_TOKEN`（非可信）。
  - 无总线容器的兼容性：不提供 `PLUGIN_BUS_TOKEN` 时启用普通插件不崩，`ctx.bus.publish` 抛 `/服务未注册/`；有权限也一样 fallback。
  - 有权限插件：两个插件 `a:pub` / `b:sub` 均声明 `bus:message`，`a` 发布 `a:pub:hello`，`b` 订阅收到；`a` 不能发布 `b:sub:x`；`ctx.services.require(BUS_CAPABILITIES_TOKEN)` 返回同一作用域视图，可信内置插件可 `require(PLUGIN_BUS_TOKEN)` 拿原始总线。
  - 停用清理：`plugins.disable('b:sub')` 后回调不再触发；`a` 停用后其 `provide` 的 RPC 请求立即 `provider-disabled`，pending 清理；setup 抛错的插件其 scope 也被 dispose。
  - 普通插件（正常 `setup`）启用后 `ctx.bus` 存在（可用且受权限裁剪），旧测试（plugin-v2 等）不回归。
- [ ] **Step 2: 运行失败** — `npx vitest run test/plugin-bus.test.ts`，预期因类型 / 权限缺失 FAIL。
- [ ] **Step 3: 实现**
  - 在 `PluginContext.ts` 增加权限与字段文档；`busCapabilities.ts` 参照 `netCapabilities.ts`，token 定义在此处。
  - `PluginService`：导入 `PLUGIN_BUS_TOKEN`、`BUS_CAPABILITIES_TOKEN`、`BUS_CAPABILITY_PERMISSIONS` 与类型；`scopeServices` 增加 `busView` 参数并按上条放行 / 裁剪；`runEnable` 创建 `busScope`、立即注册 teardown、注入 `ctx.bus`；注意 `dispose()` / teardown 路径与 setup 失败路径都要 dispose（teardown 逆序会先清插件自身订阅，再 dispose bus scope）。
  - 更新 `scripts/mod-schema.mjs` 的 `PERMISSIONS` 列表为 19 项（并更新顶部注释计数）。
- [ ] **Step 4: 运行通过** — `npx vitest run test/plugin-bus.test.ts test/plugin-v2.test.ts test/mods.test.ts && npm run test:permtable && npm run typecheck`，预期 PASS。
- [ ] **Step 5: Commit** — `git add src/services/plugins/PluginContext.ts src/services/plugins/busCapabilities.ts src/services/plugins/PluginService.ts scripts/mod-schema.mjs test/plugin-bus.test.ts && git commit -m "bus: scope plugin bus view by permission and lifecycle"`

---

### Task 5: 组装根接线、帧驱动与文档/门禁登记

**Files:**

- Modify: `src/services/index.ts`（`TOKENS.PluginBus` / `TOKENS.BusCapabilities`、`createServices` 创建 `PluginBus`、`Services.bus`、导出）
- Modify: `src/bootstrap/frame.ts`（每帧调度 `flush()`）
- Modify: `docs/MOD-SYSTEM.md` / `docs/ARCHITECTURE.md` / `docs/features/extension-api.md` / `docs/TESTING.md` / `CHANGELOG.md`（权限计数、测试登记与总线用法）
- Modify: `package.json`（`test:plugin-bus`，加入 `verify` / `verify:node`）
- Modify: `scripts/test-suites.mjs`（`kernel` 组登记 `plugin-bus`）
- Modify: `.github/workflows/verify.yml`（阶段 4 增加 `npm run test:plugin-bus`）
- Test: `test/plugin-bus.test.ts`（补接线相关断言）

**Interfaces:**

- Consumes: Task 4 的 `PluginBus` 服务与 token。
- Produces: `TOKENS.PluginBus: ServiceToken<PluginBus> = PLUGIN_BUS_TOKEN`、`TOKENS.BusCapabilities = BUS_CAPABILITIES_TOKEN`；`Services` 新增 `bus: PluginBus`；`createServices()` 执行 `const bus = container.provide(TOKENS.PluginBus, new PluginBus());` 并在返回对象包含 `bus`；`registerFrameSystems` 在 `simulate` 阶段末尾（`villageAmbience` priority 10 之后）注册关键层调度槽，**不加 `session.mode` 守卫**，保证标题 / 暂停 / 死亡帧也 flush 且不新增 `setInterval`：

```ts
scheduler.add({
  name: 'plugin-bus',
  phase: 'simulate',
  priority: 11,
  tier: 'critical',
  update: () => services.bus.flush(),
});
```

- [ ] **Step 1: 写失败测试** — 在 `test/plugin-bus.test.ts` 断言 `createServices()` 返回的 `bus` 与 `container.require(TOKENS.PluginBus)` 是同一实例；向该 bus 发布 frame 消息后调用 `bus.flush()` 能派发；`container.dispose()` 后再使用 bus 抛 `/已销毁/`（`PluginBus.dispose()` 幂等）；`TOKENS.PluginBus.key` 出现在 `container.keys()`。
- [ ] **Step 2: 运行失败** — `npx vitest run test/plugin-bus.test.ts`，预期因服务未创建 FAIL。
- [ ] **Step 3: 实现**
  - `src/services/index.ts`：导入 `PluginBus` 与 `PLUGIN_BUS_TOKEN`（从 `./bus/PluginBus`）及 `BUS_CAPABILITIES_TOKEN`（从 `./plugins/busCapabilities`），在 `TOKENS` 增加 `PluginBus: PLUGIN_BUS_TOKEN`、`BusCapabilities: BUS_CAPABILITIES_TOKEN`；`createServices` 创建 `bus` 放入容器并加入 `Services` 返回值；导出 `PluginBus` / `PluginBusView` / `BusCodec` / `BusRpcError` / `rawCodec` / `PLUGIN_BUS_TOKEN` 及相关类型。
  - `PluginService` 在 Task 4 中已从 `this.services.optional(PLUGIN_BUS_TOKEN)` 取原始总线；若容器未提供则用 deny fallback 视图（方法抛 `[bus] 服务未注册`）。
  - `src/bootstrap/frame.ts` 在 `villageAmbience` 调度槽之后、`post` 阶段 `ui` 之前加 `plugin-bus` 槽（如上方代码），确保所有 simulate 阶段消息在当帧末合并派发且暂停/标题也 flush；不改现有槽优先级。
  - 文档：MOD-SYSTEM 把旧权限计数（13 / 18 处）统一更新为 19 并增加插件总线简介与权限；ARCHITECTURE 权限表增加 `bus:message`，扩展点总览增加 `PluginBus` / `TOKENS.PluginBus` / `ctx.bus`；extension-api 给出 `ctx.bus` 的 sync/frame/binary/RPC 最小片段；TESTING 增加 `test:plugin-bus` 行与覆盖说明；CHANGELOG 增加条目（不改版本号）。
  - `package.json` 增加 `"test:plugin-bus": "vitest run test/plugin-bus.test.ts"` 并接到 `verify` / `verify:node` 链（放在 `test:plugin-v2` 之后）；`scripts/test-suites.mjs` `kernel` 组加 `{ id: 'plugin-bus', group: 'kernel', cmd: 'npm run test:plugin-bus', label: '插件通信总线 / 权限 / RPC' }`；`.github/workflows/verify.yml` 阶段 4 的 `npm run test:plugin-v2` 之后加 `npm run test:plugin-bus`。
- [ ] **Step 4: 全量相关门禁** — 运行：
  - `npm run test:plugin-bus`
  - `npm run test:plugin-v2`
  - `npm run test:plugin-ui-caps`
  - `npm run test:plugin-net-caps`
  - `npm run test:mods`
  - `npm run test:ci-suites`
  - `npm run check:docs`
  - `npm run typecheck`
  - `npm run lint`
    预期全部 PASS；`check:ci-suites` 必须确认 `plugin-bus` 已被 CI 阶段执行且不重复。
- [ ] **Step 5: Commit** — `git add src/services/index.ts src/services/plugins/PluginService.ts src/bootstrap/frame.ts docs/MOD-SYSTEM.md docs/ARCHITECTURE.md docs/features/extension-api.md docs/TESTING.md CHANGELOG.md package.json scripts/test-suites.mjs test/plugin-bus.test.ts .github/workflows/verify.yml && git commit -m "bus: wire plugin bus into services, frame loop and docs"`（未改动文件不要强行加入）。
