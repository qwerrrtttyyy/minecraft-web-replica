# P3 代码 mod 与高性能插件通信总线设计

> 日期：2026-12-20
> 状态：已批准（2026-12-20 评审通过，§6 记录评审定案）
> 范围：`minecraft-web-replica` 的两个独立但配套的扩展能力
> 相关文档：[MOD-SYSTEM.md](../../MOD-SYSTEM.md)、[ARCHITECTURE.md](../../ARCHITECTURE.md)、
> [features/extension-api.md](../../features/extension-api.md)

## 1. 意图与成功判据

### 1.1 为什么要做

当前 mod 系统已经完成 P0~P2：

- 构建期扫描 `mods/<id>/mod.json`，由 `scripts/generate-mods.mjs` 生成
  `src/plugins/generated.ts` 的静态 import 列表，产物仍是**单文件 `dist/index.html`**；
- 数据 mod 通过 `compileDataMod` 编译成普通 `PluginDefinition`，经公开
  `PluginService.register()` 注册，不打 trusted 标记，享受现有生命周期、权限裁剪、
  依赖、错误隔离与 `batchAsync`；
- 运行时插件体系（`PluginService` / `PluginContext` / `ExtensionRegistry` / `EventService`）
  已支持 JS setup/teardown、WASM 载体、semver `apiVersion`、权限表与停用清理。

但还缺两块：

1. **代码 mod（P3）**：`mods/` 只能放声明数据，不能放可执行扩展；同时缺少
   代码 mod 的公开契约（入口、manifest 权威来源、可导入边界）。
2. **插件通信**：`EventService` 是游戏事件总线；`ExtensionRegistry` 是扩展点注册表；
   `ctx.provide/require` 是插件私有服务表。跨插件的高频消息、状态合并、二进制通道与
   请求/响应没有统一、可计量、带权限边界的入口。

成功判据：

- 第三方在 `mods/<id>/` 放 `mod.json` + 一个入口文件，即可获得可执行 mod，
  与数据 mod 共用同一套权限、依赖、错误隔离和停用清理，无需改引擎代码；
- `mods/` 代码只能依赖公开 mod API 类型，CI 能静态拦下越界 import；
- 插件之间可以通过三种通道通信（同步热消息 / 按帧合并 / 带 codec 的二进制队列），
  以及带超时、取消和错误回传的 RPC；全部可按插件 id 归属并在停用时自动清理；
- 既有数据 mod、插件与游戏事件行为**零回归**；
- 所有新逻辑可离线单测，继续进入 `npm run verify:node` 门禁。

### 1.2 非目标（本轮明确不做）

- **不提供安全沙箱**：代码 mod 与内置插件同 bundle、同线程、全权执行，信任模型仍是
  「CI + review 的审核制」；不引入 Worker / iframe / VM 隔离。
- **不做运行期下载 / 热装 mod**：不做运行时 zip / eval 加载，仍必须重新构建。
- 不新增物品体系、群系/地形生成阶段扩展、PNG 纹理通路（仍按 MOD-SYSTEM §6 另行设计）。
- 通信总线**仅在进程内工作**：不直接替代 WebRTC 联机、不跨 tab / Worker，也不在本轮
  接入 WASM 载体；后续可在总线上加桥接层，但不在本轮实现。
- 不改变 `EventService` / `ExtensionRegistry` 的现有语义与调用方。

## 2. 约束

- 运行时唯一依赖仍是 `three.js`；新服务纯 TypeScript，无 DOM / RTC 依赖，可 Vitest 直测。
- 构建产物仍是单文件 `dist/index.html`，可 `file://` 打开；代码 mod 必须构建期静态 import。
- 启动顺序契约（MOD-SYSTEM §3）：mod 注册/启用必须早于 `world.commitStagedEdits()` 与
  `smelting.degradeUnknownSlots(...)`；代码 mod 不得走 `registerBuiltin`。
- 权限模型：插件权限清单在 `PluginContext.ts`、`scripts/mod-schema.mjs` 等处镜像，
  由 `test/mods.test.ts` 交叉断言；新增权限必须同步所有镜像与文档计数。
- 性能测试不得用墙钟耗时进门禁（docs/TESTING.md）；用结构量（派发次数、队列深度、
  丢弃数、合并次数、字节数）断言。
- 不破坏现有 `CraftAPI` 签名与 `window.CraftAPI` 形状。

## 3. 方案与取舍

### 3.1 代码 mod（已选方案 A）

| 方案          | 做法                                                                                                                                      | 取舍                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **A（选定）** | 代码 mod = 构建期打包的普通插件：`mod.json` 是 manifest 唯一来源，可选 `entry` 指向入口文件，生成器生成静态 import 并用包装器合成 `setup` | 复用全部插件能力；静态可校验；与单文件 `file://` 一致；代价是仍需重新构建、无沙箱 |
| B             | 独立 HTTP/iframe/Worker 沙箱加载器                                                                                                        | 隔离更真，但与单文件、同步 CraftAPI、现有信任模型冲突，成本最高                   |
| C             | 入口文件直接导出任意 `PluginDefinition`                                                                                                   | 改动最少，但 manifest 两份、权限/覆盖易漂移，静态校验弱                           |

选定 A。核心决策：

- **`mod.json` 是唯一权威**：代码模块只导出行为（`setup`），不能自行声明或追加权限；
  生成的 `PluginDefinition.manifest` 由 `mod.json` 字段构造并冻结。
- **入口显式声明**：`mod.json` 新增可选字段 `entry`（相对 mod 目录、禁止 `..`/绝对路径，
  本轮**仅支持 `.ts`**；`.js` 受 `tsconfig` 的 `allowJs: false` / 无类型声明限制暂不支持）；
  没有 `entry` 即纯数据 mod，行为与今天一致（生成物格式会因支持代码 mod 有结构变化，
  但数据 mod manifest 渲染与校验不变）。
- **数据 + 代码同一 mod**：若同时声明 `tiles/blocks/recipes/...` 与 `entry`，生成器合成
  一个 `PluginDefinition`：setup 先按现有固定顺序注册声明数据，再调用代码入口的
  `setup(ctx)`；任一步抛错都使该 mod 进入 `failed`，不拖垮其它 mod。声明的 teardown
  合并为同一清理链（数据注册走 `batchAsync` 刷新合并，代码注册也处于同一批次）。
- **公开 API 面**：新增 `src/plugins/modApi.ts` 作为唯一稳定入口，re-export 代码 mod
  需要的公开类型（`PluginContext`、`PluginDefinition`、`PluginPermission`、`ModCode` 等）；
  `PLUGIN_API_VERSION` 仍是兼容性判据，`apiVersion` 不匹配在注册期拒绝。
- **静态导入边界**：`check:mods` 扫描入口文件的全部 import / export-from / 动态加载语句，
  只允许 `import type ... from` 解析到公开 `src/plugins/modApi`（不得引用 `src/` 其它内部模块、
  `node_modules`、本地相对模块，也不得出现动态 `import()` / `require`）；防止代码 mod 绕开权限
  直接摸引擎内部状态。边界检查是静态源码扫描，不执行 / 编译 mod 代码。
- **加载顺序**：构建期 `modPlugins` 仍按 mod id 升序生成（保证生成物确定性）；
  运行时 mod 按 `priority` 降序、同优先级 id 升序**顺序** `enable`（依赖由
  `PluginService` 递归先启用并检测环）；同步/异步混布不再用无序 `Promise.all` 导致
  setup 副作用竞态。**方块 id 分配顺序 = 实际 setup / 启用顺序**（即 priority 降序、
  同优先级 id 升序）；`priority` 缺省为 0 时等价于今天的 id 升序，相关文档同步改写
  「生成顺序即 id 分配顺序」的旧表述。内置插件与 Rust V2 的启用顺序保持现状不变。
  失败隔离沿用 `PluginService`（记录 `failed` + warning，其它 mod 继续）。
- **示例与文档**：新增一个代码 mod 示例（使用 `ctx.events` / `ctx.api` 或扩展点之一，
  权限最小化）；更新 MOD-SYSTEM P3 状态、扩展 API 文档、CHANGELOG。

### 3.2 插件通信总线（已选 A + C 结合）

| 方案              | 做法                                                                                                 | 取舍                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **A + C（选定）** | 独立分层 `PluginBus` 服务：sync 同步直调 + frame 按帧合并 + binary 带 codec 的字节队列；其上提供 RPC | 热路径零序列化、状态合并不丢最新、二进制面向大包/WASM/网络；实现面比单层大，但分层清晰可分别测试 |
| B                 | 扩展现有 `EventService`                                                                              | 会把游戏事件热路径与插件通信耦合，优先级/批处理/RPC 污染核心事件语义                             |
| 纯二进制总线      | 只提供 codec 消息                                                                                    | 上限最高但普通 mod 用起来重                                                                      |

选定 A + C。核心决策：

- **独立服务**：新增 `src/services/bus/PluginBus.ts`（纯逻辑）与 token；不改 `EventService`
  派发路径。宿主在组装根创建并提供，frame 通道由现有帧调度/固定节拍驱动 `flush()`，
  服务 dispose 时清理定时/队列（无自有 `setInterval`）。
- **命名空间与权限**：
  - 新增权限 `bus:message`（沿用 `net:message` 的先例，统一门控发布/订阅/RPC）。
  - 话题名必须为 `<插件 id>:<名称>`；发布/提供服务/定义二进制通道只能使用自己的
    `<id>:` 前缀，避免冒充他人；订阅任意合法话题需要权限。
  - **不做 owner 反解析**：插件 id 本身可含 `:`（如 `author:mod`）。所有权判断一律是
    「调用插件完整 id + `:` 前缀」的字符串前缀检查（名称剩余部分非空），不把话题
    拆成 owner/name；订阅时只校验非空与长度/字符集，因此无歧义。
  - 插件经 `ctx.bus` 获得按 id + 权限裁剪、停用自动清理的视图（与 `ctx.events` 一致）；
    `ctx.bus.stats()` 只返回本插件命名空间（自己的话题/通道/请求）的统计，不泄露他插件
    活动；`TOKENS.PluginBus` 原始令牌与全局统计只给组装根/可信内置插件，参照
    `NetCapabilities` 的白名单方式。
- **三种通道**：
  1. `sync`（默认）：`publish(topic, payload)` 立即同步派发；订阅按 `priority` 降序、
     同优先级注册序升序；payload 按引用传递、**不做 JSON/结构化克隆**；单订阅者抛错隔离，
     计入错误统计；递归深度上限（沿用 `MAX_EMIT_DEPTH = 16` 思路）防事件环。
  2. `frame`：`publish(topic, payload, { channel: 'frame', key? })` 入队；`key` 缺省为
     `''`，同一 `(topic, key)` 在本次 flush 前只保留**最新值**（合并计数可观测）；
     flush 顺序为「首次入队顺序」（跨 topic/key 的插入序），同 topic 内订阅者仍按
     priority 降序、注册序升序。订阅默认接收该 topic 的 sync 与 frame 两类消息，
     `BusMeta.channel` 标明来源通道；每 topic 队列有上限，超限按明确策略丢弃并计数
     （默认丢弃最旧 / 保留最新，可配置）。
  3. `binary`：注册命名通道 `defineChannel(name, codec, { maxBytes, overflow })`，
     **仅定义该通道的插件**可 `send(channel, value)`（跨插件方向固定为 owner 发、
     有权限者订阅，需要反向时各自定义通道）；发送经 `codec.encode` 编码为 `Uint8Array`
     入字节队列，`on(channel, handler)` 在 flush 时批量解码派发；`rawCodec` 支持直接
     `Uint8Array`；字节预算超限按 `drop-oldest | drop-newest | error` 策略处理并计数；
     坏包解码失败丢弃并计数；通道名同样要求所属插件前缀，所有权/生命周期跟随注册插件。
- **RPC**：
  - `provide(serviceName, handler)` 注册处理器（名字须为 `<id>:<name>`），返回注销函数；
    重启/停用时自动注销。
  - `request(serviceName, payload, { timeoutMs?, signal? }) => Promise<T>`：
    内部 correlation id 管理 pending；**目标服务无提供者时立即 reject**（错误码
    `no-provider`，不空等到超时）；`timeoutMs` 缺省 **5000ms**（与插件 setup 默认超时一致，
    须为正有限数）；`AbortSignal` 取消；处理器抛错回传为可识别错误；
  - **提供者停用 / 注销时**：其进行中的请求立即以 `provider-disabled` reject，并通过
    `RpcMeta.signal` 向处理器发出 abort；**调用方停用**时其 pending 请求全部 reject 并清理
    计时器；同一请求不会派发给已停用/已注销的提供者。
  - `request` 需要 `bus:message`；`provide` 需要 `bus:message`。RPC 回复走内部通道，
    不要求调用方拥有被调方命名空间。
- **诊断与性能可观测**：`stats()` 返回各通道发布数、投递数、合并数、丢弃数、错误数、
  binary 字节数与队列深度、RPC 进行中/超时/失败数；`resetStats()` 供测试/诊断使用。
  热路径实现要求：topic/subscriber 查找为一次 Map 命中；sync 派发不分配 JSON；
  frame/binary 队列使用数组/环形缓冲并在 flush 后复用；不在派发中产生额外 setInterval。
- **与现有机制的关系**：总线的广播订阅是插件间语义，不替代游戏事件；需要游戏事件的
  插件继续用 `ctx.events`；扩展点继续用 `ctx.extensions`；RPC 提供者不是全局服务容器，
  只对声明权限的插件可见。

## 4. 关键数据与接口草案

### 4.1 `mod.json` 增量

```jsonc
{
  "id": "demo_code",
  "name": "Demo Code Mod",
  "version": "1.0.0",
  "apiVersion": "^2.1.0",
  "permissions": ["bus:message", "api:emit"],
  "entry": "index.ts",
  "dependencies": ["demo@^1.0.0"],
  "optionalDependencies": [],
  "priority": 10,
  "timeoutMs": 5000
}
```

- `entry`：可选；相对路径，本轮仅支持 `.ts`（不支持 `.js`），不允许绝对路径、`.` / `..` 段、
  空路径段或反斜杠。
- `dependencies` / `optionalDependencies` / `priority` / `timeoutMs` / `capabilities`：
  可选，校验规则与 `PluginManifest` 一致，生成时透传。
- 所有内容名前缀、override 等 P2 规则不变。

### 4.2 代码 mod 入口契约

```ts
// mods/demo_code/index.ts
import type { ModCode } from '../../src/plugins/modApi';

const mod: ModCode = {
  setup(ctx) {
    const off = ctx.events.on('block:break', (e) => ctx.log('broken', e));
    ctx.onDispose(off);
  },
};
export default mod;
```

- 入口只能 `export default` 一个 `ModCode`（含 `setup(ctx)`）；不导出命名 `setup`，也不导出 manifest。
- 生成器包装为 `PluginDefinition`：manifest 来自 `mod.json`，setup 先执行声明数据再执行
  代码 setup，收集两者返回的 teardown 后逆序执行（单个 teardown 抛错隔离，不影响其余清理）。

### 4.3 `ctx.bus` 视图（草案）

```ts
interface PluginBusView {
  publish<T>(topic: string, payload: T, opts?: PublishOptions): void;
  subscribe<T>(topic: string, handler: (payload: T, meta: BusMeta) => void, opts?: SubscribeOptions): () => void;
  defineChannel<T>(name: string, codec: BusCodec<T>, opts?: BinaryChannelOptions): () => void;
  send<T>(name: string, value: T): void;
  onChannel<T>(name: string, handler: (value: T, meta: BinaryMeta) => void): () => void;
  provide<I, O>(name: string, handler: (input: I, meta: RpcMeta) => O | Promise<O>): () => void;
  request<I, O>(name: string, input: I, opts?: RequestOptions): Promise<O>;
  stats(): BusStats;
}
```

## 5. 实施边界与测试

- 代码 mod：
  - 更新 `scripts/generate-mods.mjs`、`scripts/mod-schema.mjs`、`scripts/check-mods.mjs`；
    生成器对含/不含 `entry` 的 mod 都能确定性渲染并保持幂等；
  - `src/plugins/dataMod.ts` 增加组合/包装逻辑（或新增 `codeMod.ts`）；
  - `src/bootstrap/session.ts` 改为按确定性顺序启用 mod；
  - 新增 `test/code-mod.test.ts`（合法入口打包、声明数据与代码组合、失败隔离、
    import 边界坏样本、权限越界由 scopeAPI 拦截、生成物幂等/同步）；
  - 示例代码 mod 与现有 demo 并存，不破坏 `test/mods.test.ts` 既有断言。
- 通信总线：
  - 新增 `src/services/bus/PluginBus.ts`、`src/services/plugins/busCapabilities.ts`
    （或等价裁剪视图）与权限 `bus:message`；同步更新权限镜像与 `test/permission-table-check.cjs` 相关断言；
  - 组装根接入服务、flush 驱动与 dispose；
  - 新增 `test/plugin-bus.test.ts`：sync 优先级/错误隔离/深度保护、frame 合并与上限、
    binary codec/坏包/预算溢出三策略、RPC 超时/取消/错误/停用清理、命名空间与权限拒绝、
    stats 计数、dispose 幂等；
  - 新增/扩展文档与 CHANGELOG；如新增测试文件，登记 `scripts/test-suites.mjs` 与
    `package.json` 对应 test 脚本（保持 `check:ci` / `check:docs` 通过）。
- 完成标准：`npm run typecheck`、`npm run lint`、`npm run check:mods`、相关 Vitest
  与 `npm run verify:node` 全绿；版本号不在本设计内擅自推进（除非发布流程要求，按规则单独提交）。

## 6. 评审补齐的决策

独立评审提出的 8 个问题已全部归入上文或在此定案（均为实现层决策，不改变已选方案）：

1. **方块 id 与启用顺序**：统一为「mod 启用顺序 = priority 降序、同优先级 id 升序」；
   setup 内分配方块 id 即按该顺序，文档中旧的「生成顺序即 id 分配顺序」同步改写。
   内置插件 / Rust V2 顺序不动。
2. **owner 解析**：不解析；所有权用调用方完整 id 的 `:` 前缀检查，兼容含 `:` 的插件 id。
3. **frame 订阅与 flush 顺序**：订阅默认同时接收 sync/frame（`BusMeta.channel` 区分）；
   `key` 缺省 `''`；flush 按 (topic,key) 首次入队顺序，订阅者内按 priority 降序 + 注册序。
4. **RPC 边界**：无提供者立即 `no-provider`；默认超时 5000ms；提供者停用使进行中请求
   `provider-disabled` 并 abort 处理器；调用方停用清理其 pending 与计时器。
5. **入口类型**：本轮只支持 `.ts` 代码 mod；不支持 `.js`（避免 `allowJs` / 类型声明问题）。
6. **stats 范围**：`ctx.bus.stats()` 只返回本插件命名空间统计；全局统计仅原始服务/可信内置可见。
7. **binary 发送权**：只允许通道定义者 `send`；其它插件只能 `onChannel` 订阅。
8. **顺序启用范围**：只改 mod 批次的启用顺序；`builtinPlugins`、Rust V2、`enableAll()` 语义保持不变。
9. **混合 mod 清理与导出形状**：只接受默认导出 `ModCode`（不支持命名导出 `setup`）；setup 先执行
   声明式数据注册、再执行代码 setup；两者返回的 teardown 收集后按逆序执行，单个 teardown 抛错
   隔离，不影响其余清理。

## 7. 留给实施者的决定

- `PluginBus` 内部队列数据结构（数组 vs 环形缓冲）与 `stats()` 字段命名，只需满足上述语义；
- 示例代码 mod 的具体玩法（保持最小权限、可离线断言即可）；
- 帧调度中 `flush()` 挂接点选择（优先现有固定节拍/帧系统，避免新增独立计时器）。
