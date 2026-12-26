# 联机 v3 策划：生存同步 · 战斗交互 · 能力开放（2026-12-12）

> 状态：**方向已拍板（2026-12-12），细节实施时定稿**。承接 `2026-12-06-multiplayer-lan.md`（五段 + 审查修复已完成，未合入 main）。
>
> 决策来源（用户 2026-12-12 拍板）：
> ① 联机要达到「Minecraft 程度」，本轮覆盖 **生存状态同步 + 战斗与实体交互**；
> ② 「联机和护甲都用插件实现」的含义 = **开放成第三方可用的通用能力**（公开网络与 UI 扩展点，联机可被复用/替换）；
> ③ 「提高性能」口径 = **全局帧率 + 多访客负载**。
>
> 引用一律写符号名，不写行号。事实基线见 §2，动手前先 fetch 复核。

## 1. 目标与非目标

### 目标

1. **玩家级联机**：生命 / 饥饿 / 护甲值 / 伤害 / 死亡重生的同步；一切伤害由宿主权威结算并广播。
2. **战斗与实体交互**：玩家互相攻击、玩家对生物攻击、生物对玩家伤害、掉落物拾取；实体状态（受伤/死亡）两端一致。
3. **能力开放**：UI（面板 / HUD 锚点 / 逐帧调度）与网络（传输工厂 / 消息类型）从 trusted 内置特权升级为**权限门控的公开扩展面**；`core:multiplayer` 迁为普通消费者，证明第三方可复用/替换。
4. **性能**：建立真机测量基线（`PerfService.top`），按实测清扫 Top 热点；多访客带宽 / 内存 / 帧开销有守卫，strict 口径不劣化。

### 非目标（本轮）

聊天、名字标签 / 皮肤 / 手持外观（社交与外观未勾选）；真 · LAN 自动发现（浏览器无 UDP/mDNS，平台限制）；断线重连续传；服务器 / 账号 / 房间列表；冲突解决（沿用 seq 定序）。

## 2. 基线事实（已核实）

| 项                                                             | 值                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin/main`                                                  | `966d048`（v1.6.7 已发布；含流光盘两段、荒芜的大陆、Rust 插件 V2、地形声明拆分）                                                                                                                                                              |
| `feat/multiplayer-lan`（本地 = `origin/feat/multiplayer-lan`） | `8ac95c5`。**五段 + 审查修复已由 PR #86 / #96 全量集成进 main**：联机全链路（`services/replay/**`、`entity/remote*`、插件与面板、协议与测试）与 main 逐字节一致，分支 tip 仅剩版本号 / CHANGELOG / 文档措辞差异                               |
| 协议                                                           | `PROTOCOL_VERSION = 4`；`MESSAGE_TYPE` 含 HELLO / WELCOME / EDIT / SNAPSHOT(预留未用) / BYE / PROGRESS / CLIENT_EDIT / MEMBERS / ROOM_CLOSED / POSITION / CLIENT_POSITION / ENTITY_SPAWN / DESPAWN / MOVE                                     |
| 插件门控                                                       | `PluginService` 私有 `trusted:Set`（仅 `registerBuiltin` 写入）；`scopeServices` 仅对 trusted 放行 `TOKENS.BuiltinDeps`；`scopeAPI` 按 `WRITE_CAPABILITIES` 裁剪 + `copyObject` 原型隔离                                                      |
| 传输抽象                                                       | `NetTransport`（`selfId` / `send` / `sendTo?` / `onMessage` / `close` / `state?`）；`MultiplayerLinkOptions.transportFactory` 已可注入                                                                                                        |
| 伤害入口                                                       | `SurvivalState.damage`（`iframes` → `extensions.reduce(COMBAT_DAMAGE_INCOMING)` 改写 → `emit('survival:damage')`；归零走 `die()` emit `survival:death`）；玩家攻击 = `Player.attack` → `resolveAttack`（`player:attack` 管道）→ `Entity.hurt` |

**未选择的方向**：不把 `services/replay/**`、`entity/remote*` 从核心目录物理迁出（用户未选 relocate）；本轮只做「能力开放」，物理归属留待后续评估。

## 3. 工作流 A：能力开放（前置底座）

目标：让「面板 / HUD / 帧调度 / 网络」成为第三方也能申请的公开能力，同时收紧而非放宽信任模型。

### A1 UI 门面

- 新增权限（命名待定）：`ui:panel`、`ui:hud`、`loop:frame`。
- 实现方式（PR-1 落地）：新增权限 `ui:panel` / `ui:hud` / `loop:frame`，能力放在服务层——
  第三方经 `ctx.services.require(TOKENS.UiCapabilities)` 取用按权限裁剪的视图（未授权方法 deny 桩）；
  不放进 CraftAPI（避免机械表膨胀）、不走 `BuiltinDeps` 直发（可信边界不变）。
- 验收：未授权插件调用即抛错；授权插件可挂面板 / 取 HUD 锚点 / 注册帧系统。

### A2 网络扩展点

- 公开面（拟 `api.net` namespace）：注册传输工厂（`NetTransport` 实现，按 id）、注册自定义消息类型（编解码器）、`send` / `broadcast` / `subscribe`。
- `core:multiplayer` 改造：默认注册 `rtc` 传输（`RtcTransport` + `ManualSignaling`），经公开面收发；`MultiplayerLink` 仍拥有编排（`HostSession` / `GuestSession` / `EditLog` / seq / 水位 / 补发）。
- 已知耦合：`ManualSignaling` 与 `chunking` 偏 RTC 专用，抽象边界在 PR-2 内逐条核实，不为抽象而抽象。

### A3 示例验证

`src/plugins/example/` 新增一个最小插件：用公开面挂面板 + 注册 dummy 传输并发一条消息。作为「第三方可用」的实证与回归样本。

## 4. 工作流 B：生存与战斗同步

### B1 协议（v4 → v5，bump 后旧帧丢弃并计数，CHANGELOG 注明两端同版本）

| 帧              | 方向      | 内容                                        | 频率                          |
| --------------- | --------- | ------------------------------------------- | ----------------------------- |
| `PLAYER_STATE`  | 双向      | peerId + hp / food / armor 值               | 变化触发 + 低频兜底（约 2Hz） |
| `ATTACK_INTENT` | 访客→宿主 | 目标（玩家 peerId / 生物 netId）+ 朝向      | 事件触发                      |
| `DAMAGE`        | 宿主→全员 | 目标 + amount + kind（attack / mob / env…） | 事件触发                      |
| `ENTITY_HURT`   | 宿主→全员 | netId + amount + 来源 + 是否致死            | 事件触发                      |
| `PICKUP_INTENT` | 访客→宿主 | dropNetId                                   | 事件触发                      |
| `PLAYER_DEATH`  | 宿主→全员 | peerId + 位置 + keepInventory               | 事件触发                      |

帧形态在实施 PR 内定稿并写入 `docs/`；沿用 netId 稳定句柄，禁止运行期 `entity.id` 入帧（确定性红线）。

### B2 宿主仲裁模型

- **玩家状态**：宿主维护 per-peer 状态表（hp / food / armor 权威值）；各端本地持有预测值用于即时 HUD。
- **饥饿 / 回血**：本地演进 + 变化上报，宿主转发给其他端（弱一致；LAN 漂移可忽略）。若选择强一致方案（宿主全权威），工程量大且需把 `SurvivalState` 搬宿主，**待拍板**。
- **伤害收敛**：一切伤害事件在宿主结算后广播 `DAMAGE`；接收端走「远端伤害」入口——构造一次本地 `SurvivalState.damage(kind)` 调用，使既有 `combat:damage-incoming` 管道（`core:armor` 减伤 / 扣耐久）**无需改动即联机生效**。
- **玩家→生物**：宿主本地执行 `Player.attack` / `Entity.hurt` 结算（生物权威在宿主），广播 `ENTITY_HURT`；死亡 / 掉落沿用既有 `ENTITY_SPAWN` / `DESPAWN` 与掉落帧。
- **生物→玩家 / 环境伤害**：宿主本地已发生的（`strike` / 河豚 / 爆炸 / 摔落 / 火焰）→ 补发 `DAMAGE` 帧（自己为目标时本地直接走既有路径）。
- **死亡**：宿主广播 `PLAYER_DEATH`；本地死亡流程复用 `die()`，重生流程沿用。

### B3 HUD

远端玩家血条 / 护甲值 / 饥饿：经公开 HUD 锚点（A1 未完成时先用门控内置通道，随后改道）。

## 5. 工作流 C：性能

- **C1 测量**：`PerfService.top` 输出纳入 smoke（浏览器组）；Node 合成基准覆盖「1 宿主 + N 访客」四档 arm（沿用 `test/multiplayer-experiment.test.ts` 方法论）。
- **C2 清扫候选**（按实测排序，不做无测量依据的改动）：`sortTransparent` 数组复用 / 节流、`selectEvictions`、`setBlock` 跳脏、Worker 池扩容实验、光照 BFS、实体/AI/生态每帧遍历、UI DOM 每帧全量写（改脏检查/降频）、vivid 后处理门控。
- **C3 守卫**：结构量 / 数值口径守护（计时断言按 `docs/TESTING.md` 不进门禁）；多访客 arm 数据落 `EXPERIMENTS.md`；strict 口径不得劣化。

## 6. 交付分段（一次只合一个 PR，合并前 rebase main，合并由用户执行）

| PR                                      | 内容                                                                                                             | 验收要点                                                                                 |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **0 收尾（已核实，无需重复合流）**      | 结论：五段 + 审查修复已在 `origin/main`（PR #86 / #96 全量集成），无未合入的功能内容                             | 剩余动作：决定是否退役 `feat/multiplayer-lan` 旧分支；v3 直接基于 `origin/main` 开新分支 |
| **1 能力开放底座（PR-1 已实施，待审）** | 新权限 `ui:panel` / `ui:hud` / `loop:frame` + `TOKENS.UiCapabilities` 服务层门面 + `demo:ui-caps` 示例与回归用例 | 未授权 deny；授权可挂面板/锚点/帧系统；回归用例                                          |
| **2 网络扩展点**                        | `api.net`（传输工厂/消息类型注册）+ `core:multiplayer` 迁移为消费者                                              | 传输可替换；协议/会话行为不变；坏传输隔离                                                |
| **3 玩家状态**                          | `PLAYER_STATE` + per-peer 状态表 + 远端 HUD                                                                      | 往返编解码、丢包/乱序、断线清理；不改模拟                                                |
| **4 战斗与实体**                        | `ATTACK_INTENT` / `DAMAGE` / `ENTITY_HURT` / `PLAYER_DEATH` + 宿主仲裁接线                                       | 护甲减伤联机生效；死亡/掉落一致；伤害不反向推动世界系统                                  |
| **5 交互补完**                          | `PICKUP_INTENT` 与其余交互（E 键类）+ 实体事件补齐                                                               | 访客拾取宿主结算；despawn 收线                                                           |
| **6 性能专项**                          | C1 测量 + C2 清扫 + C3 守卫                                                                                      | 实测对比数据落文档；strict 口径对照                                                      |

每段结束跑 `npm run verify:node`；浏览器实景由用户执行。

## 7. 风险

- **RTT 输入延迟**：宿主仲裁使攻击/受伤有往返延迟；LAN 预期 <20ms，文档明示，不做预测回滚（留后续）。
- **抽象耦合**：`ManualSignaling` / `chunking` 与 RTC 绑定，`api.net` 边界需如实暴露限制。
- **攻击面扩大**：UI/网络能力开放给第三方 = 权限审批 + 信任模型文档必须同步（MOD-SYSTEM §2 已明说不设防沙箱）。
- **协议兼容**：v5 后旧版帧丢弃并计数；两端同版本。
- **范围蔓延**：B 段以「伤害一致 + 死亡可见 + 可打怪拾取」为验收下限，外观/聊天不进本轮。

## 8. 已决事项（2026-12-12 拍板）

1. 版本号：**实施时再定**（不阻塞策划与 PR-0）。
2. 起步方式：**先收尾合流** —— 已核实五段早已随 PR #86/#96 进入 `origin/main`（v1.6.7），收尾无对象；v3 直接基于 `origin/main` 开新分支（见 §2、§6 PR-0）。
3. 饥饿 / 回血模型：**本地演进 + 变化上报 + 宿主转发**（低延迟、弱一致；LAN 漂移可忽略，§4 B2）。

## 9. 实施记录

### PR-1 能力开放底座（feat/multiplayer-v3，未合并）

- **落地方式**：能力挂在服务层，不进 `CraftAPI`，避免机械权限表（`test/permission-table-check.cjs`）膨胀。
  - 新增 `src/services/plugins/capabilities.ts`：`UiCapabilities` 契约 + `UI_CAPABILITY_PERMISSIONS`（方法→权限）+ `UI_CAPABILITIES_TOKEN`。
  - `PluginService.scopeServices()` 放行第三类令牌 `ui-capabilities`，按 manifest.permissions 返回逐方法裁剪视图；未授权方法为抛错桩。
  - `main.ts` 组装根把 `PanelHost` + `scheduler` 包成 `TOKENS.UiCapabilities` 注册进容器。
- **新增权限**：`ui:panel` / `ui:hud` / `loop:frame`（`PLUGIN_PERMISSIONS` 白名单同步）。
- **示例**：`src/plugins/example/uiCaps.ts`（`demo:ui-caps`）演示面板注册、快捷栏装饰、帧系统注册与 dispose 注销。
- **验证**：`test/plugin-ui-capabilities.test.ts`（6 例）已登记进 `verify` / `verify:node` 聚合链、`scripts/test-suites.mjs`（kernel 组）与 CI 阶段 4；`verify:check` 通过。
- **未做**：网络扩展点（PR-2）与联机行为改动不在本段。

### PR-2 网络扩展点（feat/multiplayer-v3，未合并）

- **新增** `src/services/net/NetRegistry.ts`：传输工厂注册表（按 id）、自定义消息编解码器表
  （保留类型段 ≥ 0x80）、链路激活期发送口与订阅者；解码失败计数，订阅者异常隔离。
- **新增** `src/services/net/builtinTransports.ts`：把原先写死在编排层的 `RtcTransport` 构造
  注册成 `'rtc'` 传输；`MultiplayerLink` 新增 `transport`（id）与 `registry` 选项，不再 import 具体传输。
- **会话层开口**：`HostSession` / `GuestSession` 新增 `onUnknownType`，核心不认识的帧交给注册表分发；
  发送口按「向全部活跃链路广播」工作（星型语义）。
- **公开面**：`TOKENS.NetCapabilities` + 权限 `net:transport` / `net:message`，
  `PluginService.scopeServices` 放行并按权限逐方法裁剪（读方法 `transports` / `messageTypes` 开放）；
  注册表本体 `TOKENS.NetRegistry` 仅可信内置插件可见。
- **`core:multiplayer` 迁为消费者**：改为 `new MultiplayerLink({ registry, transport: DEFAULT_TRANSPORT_ID })`。
- **示例**：`src/plugins/example/netCaps.ts`（`demo:net-caps`）注册占位传输与 JSON 自定义消息并订阅。
- **验证**：`test/plugin-net-capabilities.test.ts`（13 例，含两端到端收发）已登记进 verify / verify:node、
  `scripts/test-suites.mjs`（kernel 组）与 CI 阶段 4；既有 8 个联机测试文件 121 例无回归。

### PR-3 玩家状态（feat/multiplayer-v3，未合并）

- **协议 v5**：`PROTOCOL_VERSION = 5`，新增 `PLAYER_STATE`（JSON 控制面：`id` + hp / food / armor）；
  两端同版本，旧帧照旧丢弃并计数。
- **链路**：`MultiplayerLink.setPlayerStateProvider()` 接入本端采样；`HostSession` / `GuestSession`
  分别开 `onPeerState` / `onRemoteState` 口；宿主把访客上报的状态入 per-peer 权威表并转发给其他端
  （回给提交者的那一份由访客按 id 自行忽略）。变化触发 + 2Hz 兜底，`dispose` 清表停表。
- **远端 HUD**：`plugins/builtin/multiplayerStates.ts` 挂 `above-hotbar-right`，订阅状态变化逐行刷新，
  掉线行由定时器摘除；纯表现层，不参与权威。
- **护甲贡献**：新增扩展点 `player:state-snapshot`，`core:armor` 注册处理器把 `min(20, armorPoints)`
  填进载荷——护甲首次进入联机状态帧，且仍以插件形式实现。
- **验证**：`test/multiplayer-player-state.test.ts`（5 例）已登记进 verify / verify:node、测试清单 kernel 组与 CI 阶段 4。

### PR-4a 战斗帧搬运层（feat/multiplayer-v3，未合并）

- **协议 v6**：新增 `ATTACK_INTENT` / `DAMAGE` / `ENTITY_HURT` / `PLAYER_DEATH`（JSON 控制面），
  全部带结构校验的解码器（坏包丢弃）；任务卡校验同步到版本 6。
- **会话层**：`HostSession` 收 ATTACK_INTENT（`onAttackIntent`）并新增 `publishDamage` /
  `publishEntityHurt` / `publishPlayerDeath`；`GuestSession` 新增 `sendAttackIntent` 与
  `onDamage` / `onEntityHurt` / `onPlayerDeath` 出口。
- **链路层**：`MultiplayerLink` 暴露 `onGuestAttack` / `sendAttackIntent`（访客侧）、
  `sendDamage` / `sendEntityHurt` / `sendPlayerDeath`（宿主侧）与三个远端事件订阅口；
  链路只搬运，仲裁由装配根注入（下一步接线）。
- **验证**：`test/multiplayer-combat-protocol.test.ts`（4 例）已登记进 verify / verify:node、
  测试清单 kernel 组与 CI 阶段 4。

### PR-4b 宿主仲裁接线（feat/multiplayer-v3，未合并）

- `core:multiplayer` 订阅 `link.onGuestAttack`：新增导出纯函数 `arbitrateGuestAttack()`——
  打生物按 netId 找本端实体、经 `player:attack` 管道算伤害后本地 `hurt`，广播 `ENTITY_HURT`；
  打玩家广播 `DAMAGE`，目标为宿主时就地 `SurvivalState.damage`（护甲减伤自动生效）。
- 宿主自身 `survival:damage` / `survival:death` 转广播 `DAMAGE` / `PLAYER_DEATH`；
  访客侧只对「target == 自己」的 `DAMAGE` 就地落账（同样过自己的 `combat:damage-incoming`），
  避免回声与重复扣血。
- `MultiplayerLink` 增 `selfId` 只读 getter（状态帧与战斗结算共用同一标识）。
- 测试补一条宿主仲裁用例（mob 命中/缺失目标、玩家目标广播与本地落账）；
  `npm run verify:node` 全绿。
- **尚未接线**：访客侧「攻击输入 → ATTACK_INTENT」的本地拦截（需要玩家准星目标与远端镜像位置的对齐），
  列入 PR-5 前的收尾项。

### PR-5 交互补完（feat/multiplayer-v3，未合并）

- **访客攻击意图拦截**：`Player` 新增可选 `remoteAttackTarget` / `onRemoteAttack`（仅访客注入，
  未注入时行为与单机逐字节一致）。准星命中远端目标时本地只挥手，伤害由宿主仲裁。
- **准星目标解析**：新纯函数模块 `plugins/builtin/remoteAttackTarget.ts`——在远端玩家与
  镜像实体目标点中按视线挑最近命中（触及 4.5m、半径 1.2m），带单测。
- **联机拾取**：新增 `PICKUP_INTENT` / `PICKUP_GRANTED` 帧；`DropManager.removeByNetId()`
  供宿主复核（距离 + 存在性）后移除并回执；访客走近远端掉落物自动发起（1.8m、250ms 节拍），
  回执 `by == 自己` 才入包。
- **测试**：`test/remote-attack-target.test.ts`（4 例）、`test/multiplayer-pickup.test.ts`（3 例），
  已登记进 verify / verify:node、测试清单 kernel 组与 CI 阶段 4；任务卡校验同步到含拾取帧。

### PR-6a 性能基线（feat/multiplayer-v3，未合并）

- 新增测量工具 `test/multiplayer-perf-bench.test.ts`（按惯例不挂 verify）：动态星型总线 +
  固定帧数，输出「1 宿主 + N 访客」下 PLAYER_STATE 上行与实体增量下行的每帧纯逻辑开销。
- 首测：上行约 3.6 µs/帧且不随人数放大；下行约 0.2~0.6 µs/帧（投递走 microtask）；
  出站字节只与帧大小 × 帧数相关，预算窗口未触发丢弃。结论：协议 / 会话 / 预算层不是
  当前瓶颈候选，清扫优先级应来自真机 `PerfService.top`。数据与读法见 `docs/EXPERIMENTS.md` §16。
- **待续**：C2 清扫与 C3 守卫需要真机帧率数据（浏览器组），本段只落地基线与口径。

### PR-4c 访客死亡权威宣告（feat/multiplayer-v3，未合并）

- 新增 `PLAYER_DEATH_NOTICE`（访客 → 宿主，无 body）：访客死亡是本地发生的（饥饿 /
  远端伤害就地落账），但「谁死了」必须由宿主回播 `PLAYER_DEATH`，其他端才看得到。
- `MultiplayerLink.markPlayerDead(id)`：把该 peer 的权威表现状态压到 0 血并通知订阅者，
  表项保留（重生后状态帧自然覆盖）。
- `core:multiplayer`：访客侧 `survival:death` → `sendDeathNotice()`；宿主侧收到后
  `markPlayerDead` + 用远端位置广播 `PLAYER_DEATH`。
- 测试：战斗协议套件补一条（6 例全绿）；任务卡校验含 `PLAYER_DEATH_NOTICE`。

### PR-6b 基线补充：准星目标解析（feat/multiplayer-v3，未合并）

- `test/multiplayer-perf-bench.test.ts` 增场景 C：按住攻击键时每帧调用一次的
  `pickRemoteTarget`，对照镜像实体数 0 / 8 / 32。
- 实测：单次约 0.16~0.5 µs，32 个镜像也不到 0.5 µs（≈帧预算的 0.003%），
  且随数量几乎不增长。结论是不需要优化；数据与读法补入 `docs/EXPERIMENTS.md` §16。

### 运行时验证：浏览器实景 smoke（Xvfb）

- `npm run test:smoke:xvfb`（MC_HEADLESS=0，真实 WebGL 主循环）**141 项全部通过、失败 0**：
  覆盖启动、触控层、摇杆移动、准星命中、长按挖掘、放置 / 进食语义、动态分辨率与网格化降级等。
  这证明 v3 的插件装配（core:multiplayer / core:armor）、Player 攻击钩子与网络扩展点接线
  没有破坏单机行为（未注入远程钩子时逐字节沿用原路径）。

### 运行时验证：浏览器 profile 全量（Xvfb）

- `npm run verify:browser`（gate + build + 浏览器实景，xvfb-run）：**19 PASS / 0 FAIL / 0 DRY-RUN**。
  含桌面 + 移动端 smoke、设置页持久化闭环、像素级视觉回归——确认 v3 的插件装配、
  Player 攻击钩子、网络扩展点与协议改动在真实 WebGL 主循环下不破坏既有行为。
  单独复跑 `npm run test:smoke:xvfb` 为 141/141。

### PR-4d 生物 → 远端玩家伤害（feat/multiplayer-v3，未合并）

- 缺口：实体 AI 的目标选择只认本地玩家（`EntityContext.playerPos`），怪物打不到访客。
- 方案（低侵入）：宿主侧 200ms 周期扫描——纯函数 `plugins/builtin/mobThreat.ts`
  的 `collectMobAttacks()` 在敌对且有攻击力的生物的攻击范围内挑最近远端玩家，
  按「netId:目标」记账冷却（1.05s），产出后经 `DAMAGE` 广播；访客就地落账，
  护甲减伤 / 扣耐久自动生效。不动实体行为树，权威仍在宿主。
- 测试：`test/multiplayer-mob-threat.test.ts`（5 例），登记进 verify / verify:node、
  测试清单 kernel 组与 CI 阶段 4。

- PR-4d 后复跑 `npm run test:smoke:xvfb`：**141/141**，确认新增的宿主侧 200ms 扫描定时器
  在真实 WebGL 主循环下无运行时错误（未开房时立即返回）。

### PR-6c C1 测量设施：浏览器 PerfService 探针（feat/multiplayer-v3，未合并）

- `test/survival-smoke.mjs` 桌面主流程末尾新增采样：读 `PerfService.format(6)` 与 `stats()`
  并作为一条 smoke 断言打印（只测量、不设阈值，计时断言按 docs/TESTING.md 不进门禁）。
- 首测（无头 Chromium + 软件 WebGL，seed=2026）：帧 avg 76.5 / p95 95.5 ms；热点
  gameplay 0.5 · warmth 0.5 · chunks 0.3 · fire 0.2 · photo 0.1 · sky 0.1（CPU 侧均 <1ms，
  整帧由软件光栅化主导）。数据与读法见 `docs/EXPERIMENTS.md` §16 场景 D。
- 意义：C2 清扫现在有可复现的同一行输出口径；多访客 arm 只需在同一探针下加联机负载即可横向比较。
- PR-6c 后复跑 `npm run verify:browser`：**19 PASS / 0 FAIL / 0 DRY-RUN**（含新采样项；
  本次探针行：帧 avg 99.1 / p95 187.4ms，热点 warmth 0.8 · chunks 0.6 · gameplay 0.6）。

### 修复：访客掉线清理远端状态表（feat/multiplayer-v3，未合并）

- 问题：`pumpOnce` 的死链分支只删 `remotePositions`，`remotePlayerStates` 没有出口；
  而远端 HUD 的行正是靠「状态表消失」剔除，所以已离开的访客会一直挂在右上角。
- 修复：同步 `delete(peerId)`，与位置表同口径；`test/multiplayer-player-state.test.ts`
  补回归用例（把宿主侧 peer 通道置为 closed → `link.pump()` → 表项消失，6/6 通过）。

### 性能整理：准星/拾取热路径零分配（feat/multiplayer-v3，未合并）

- `RemoteEntityPool.snapshot()`（每次调用 new 一个 Map）改为 `eachTarget(fn)` 零分配遍历。
  使用点都在访客侧高频路径：按住攻击键时每帧的准星解析、每 250ms 的拾取扫描——原实现
  会在移动端制造每帧垃圾。
- `pickRemoteTarget` 的输入从 `mobs: Map` 改为 `forEachMob` 回调；基线脚本同步改为回调形态后
  复测（实体数 0/8/32：约 0.14~0.6µs/次，与改造前同量级，但不再有分配）。

### 加固：宿主仲裁的距离与目标在线复核（feat/multiplayer-v3，未合并）

- `arbitrateGuestAttack` 此前只信 intent 的 targetId：访客可以对任意远的生物结算、
  也可以给已离线的玩家广播伤害。现在宿主先取攻击者位置（不在场直接丢弃），
  生物目标需在 4.5m 水平 / 2.5m 垂直内；玩家目标必须是宿主或远端位置表里的在线访客。
- 测试补三条边界（攻击者离线、目标 ghost、在线访客正常广播），并把「广播」与
  「宿主本地落账」拆成两个 spy 断言（6/6 通过）。

### 修复：暂停期停止联机计时器（feat/multiplayer-v3，未合并）

- 问题：生物威胁扫描与访客拾取扫描是插件内的 `setInterval`，不随游戏暂停停止——
  宿主暂停 / 打开菜单时实体模拟已冻结，但远端访客仍会持续被怪物结算伤害。
- 修复：订阅 `game:pause` 记录暂停态，两个计时器在暂停期直接返回；dispose 时退订。
- 该修复后复跑 `npm run test:smoke:xvfb`：**142/142**（覆盖打开菜单 / 恢复游戏的 pause 事件路径）。

### 加固：宿主侧攻击限流（feat/multiplayer-v3，未合并）

- 客户端的出手间隔可被伪造，宿主在仲裁入口按攻击者加 0.2s 最小间隔（略宽于客户端
  `COMBAT.minInterval=0.15`，容忍网络抖动），防止高频意图刷伤害。

## 10. 交付总览（供审阅，2026-12-12）

分支 `feat/multiplayer-v3`（基于 `origin/main` 966d048），提交按主题分组如下（含本总览）：

| 主题                                                                             | 提交                                                                        |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 能力开放底座（UI / 帧循环权限与服务层）                                          | `b668576`                                                                   |
| 网络扩展点（NetRegistry + net:transport / net:message，core:multiplayer 消费者） | `0af12d6`                                                                   |
| 玩家状态同步（协议 v5 + 宿主权威表 + 远端 HUD + 护甲贡献）                       | `1aa3c26`                                                                   |
| 战斗帧搬运（协议 v6）→ 宿主仲裁接线 → 死亡宣告 → 生物→访客伤害                   | `bccdb4e`、`b86c0a1`、`d6eb3ce`、`9c1e200`                                  |
| 交互补完（访客攻击意图拦截 + 联机拾取）                                          | `5912cc6`                                                                   |
| 性能（C1 基线 + 准星场景 + 浏览器探针；热路径去分配）                            | `5f83f17`、`b1cee88`、`7579fe4`、`0a2469a`                                  |
| 加固 / 修复（掉线清理、暂停门控、仲裁距离与在线复核、出手限流、dispose 清理）    | `0888ac5`、`4cecba3`、`18b4eeb`、`f8f8d95`、`3830b4d`                       |
| 文档与验证记录                                                                   | `e935658`、`4220115`、`4cbeb75`、`16fed27`、`6602d2a`、`511328f`、`332b60f` |

**验证口径**：每段结束跑 `npm run verify:node`；浏览器侧 `npm run verify:browser`（19 PASS / 0 FAIL）
与 `npm run test:smoke:xvfb`（142/142）。逐段实施记录见 §9，性能数据见 `docs/EXPERIMENTS.md` §16。

**剩余（需外部输入）**：真机多访客帧率对照（C2/C3）；弓等远程联网与 E 键交互联网（策划案非目标 / 后续）；
版本号与 CHANGELOG（按约定 release 时定）。

**最终 HEAD 复验（d5d1112 + 限流修复后）**：`npm run verify:browser` 再跑一次仍为
**19 PASS / 0 FAIL / 0 DRY-RUN**；探针行（无头软件 WebGL）：帧 avg 109.1 / p95 216.9 ms，
热点 warmth 0.8 · gameplay 0.7 · chunks 0.4 · fire 0.4 —— CPU 侧系统仍全部 <1ms。

### PR-7 统一日志工具（feat/multiplayer-v3，未合并）

- **服务**：`src/services/logging/LogService.ts`——内存环形缓冲（默认 500，下限 16）、四级
  （debug/info/warn/error）+ `minLevel`、作用域标签、订阅 + 多出口（sink），sink / listener
  抛错被隔离；`consoleSink()` 按级别映射 console。令牌 `TOKENS.Log`（所有插件可取用）。
- **接入**：`ctx.log` 由裸 console 改为写入 LogService（scope `plugin:<id>`）；
  联机链路通知经 `MultiplayerLink.setLogSink()` 汇入（scope `net`）；装配根挂 console sink 并记一条 boot。
- **面板**：内置插件 `core:logs` 注册暂停菜单「运行日志」——级别筛选、作用域过滤、
  自动滚动、复制、清空（`plugins/builtin/logsPanel.ts`）。
- **测试**：`test/logging-service.test.ts`（8 例），登记进 verify / verify:node、测试清单 kernel 组与 CI 阶段 4。

### PR-8 时延测量 PING/PONG（协议 v7，feat/multiplayer-v3，未合并）

- **帧**：`PING` / `PONG`（body `{nonce}`），双向皆可发起；收到方原样回 nonce。
- **会话**：`HostSession` 应答走 `sendTo` 定向（避免多访客互踩）；两端各加 `onPong` 出口。
- **链路**：`pingIntervalMs`（默认 1s）周期对时，`getPings()` 给出每 peer RTT，
  `onPing` 供 UI 订阅；掉线清表、dispose 停表。
- **面板**：宿主成员列表显示每人 `名字 xxxms`；访客侧改显 `宿主 xxxms`（修正「房间里 0 人」的误导）。
- **测试**：编解码 + 双端 RTT 往返（`test:multiplayer-combat` 现 7 例）；任务卡校验跟进到 v7。

### PR-9 面板可观测性（feat/multiplayer-v3，未合并）

- 联机状态栏新增：非关键出站累计字节（超预算丢弃计数）、慢连接 peer 列表——
  排查卡顿 / 掉线时不必再翻控制台。数据源是既有 `LinkStatus.outbound / slowPeers`。

### PR-10 联机性能大幅优化：实体增量广播热路径（feat/multiplayer-v3，未合并）

- 热点：宿主每 200ms 扫描全体生物 / 掉落物构造 ENTITY_MOVE，旧实现每次全量 `map` 出
  数组与条目对象、每 tick 一个 `Set` 去重、逐条造 `Uint8Array` 再拼 body。
- 改造：数据源改位置参数回调（`HostEntitySource.eachMob/eachDrop`）、快照 epoch 标记、
  变更缓冲复用、`encodeEntityMove` 复用 scratch + `TextEncoder.encodeInto`。
- **实测提速**（基线脚本内新旧同测）：50 实体 3.0×、200 实体 5.4×；200 实体单 tick
  约 119µs → 22µs。数据见 `docs/EXPERIMENTS.md` §16 场景 E。
- 附带修正：探测定时器不再在开房瞬间多发一帧 PING（原先让若干单测多出一帧）。

### PR-11 成员状态面板 + 镜像受击反馈（feat/multiplayer-v3，未合并）

- **成员状态行**：联机面板新增 `mp-peer-stats` 列表——每位成员一行
  `名字 ❤hp/20 🍗food/20 🛡armor/20 · RTTms`（宿主侧全员；访客侧显示宿主）。
  数据源为既有 `getPlayerStates()` + `getPings()`，随面板 300ms 轮询刷新。
- **镜像受击反馈**：`RemoteEntityPool.flash(netId)` 让对应镜像短促放大（220ms、+16%），
  由 `link.onRemoteEntityHurt` 驱动——宿主的 ENTITY_HURT 现在在远端可见。
  仅脉冲期改缩放，结束自动归位，无常态开销。
- **测试**：`test/remote-entity-flash.test.ts`（2 例），登记进 verify / verify:node、
  清单 kernel 组与 CI 阶段 4。

### PR-12 死亡镜像倒地淡出（feat/multiplayer-v3，未合并）

- `RemoteEntityPool.kill(netId)`：致死一击（`ENTITY_HURT.fatal`）触发 500ms 倒地 + 下沉 +
  缩小动画；期间宿主随后发来的 `ENTITY_DESPAWN` 不抢拍（dying 守卫），播完才移除。
- 普通伤害仍走 `flash()` 短促放大。测试补一条（倒地 → DESPAWN 不提前消失 → 动画结束移除）。

### PR-13 协议 v8：实体生成 / 移除批量帧（feat/multiplayer-v3，未合并）

- 新帧 `ENTITY_SPAWN_BATCH` / `ENTITY_DESPAWN_BATCH`；宿主把 **50ms 窗口**内的生成 /
  移除事件合并成一帧（单条仍走单帧编码器），访客会话解包后逐条回调。反接线时冲刷窗口内
  剩余事件，不丢。
- 价值：刷怪潮 / 大面积清理时帧数下降明显，帧头与 per-frame 开销被摊薄。

### PR-14 协议 v9 + 房间权限：KICK 与房主移出（feat/multiplayer-v3，未合并）

- 新帧 `KICK`（宿主 → 单个访客，body `{reason}`）。
- `HostTransport.removePeer()`（既有实现，含预算 forget）；`HostSession.kickPeer()`
  定向发送（多访客走 `sendTo`）；访客会话解出后 **自退并回调 `onKicked(reason)`**。
- 权限边界：`MultiplayerLink.kickPeer()` **仅宿主且链路活跃**可用，否则返回 false——
  与攻击仲裁同一套「客户端不可越权」口径。
- 面板：宿主侧成员行新增「移出」按钮；被踢方在日志工具留下原因（scope net/plugin）。
- 测试：编解码 + 端到端（房主踢人 → 访客收因自退、非宿主调用被拒）；任务卡校验跟进 v9。

### 代码审查修复（feat/multiplayer-v3，未合并）

- **被踢原因丢失（顺序 bug）**：`onKicked` 先写 `kickedReason` 再 `dispose()`，而 dispose
  会清空该字段——`getKickedReason()` 永远读到 null。改为「先退干净 → 落原因 → 通知外部」，
  并补回归断言。
- **逐帧分配**：镜像池 update 的死亡动画循环无条件复制 `[...entries]`；改为先探测确有
  死亡实体才复制（无死亡时零分配）。

### 审查项修复：面板成员行复用（feat/multiplayer-v3，未合并）

- `renderPeerStats` 改为**跨刷新复用行节点与「移出」按钮**，只更新文本；成员离开才移除节点。
  消除原先每 300ms replaceChildren 重建导致「按下瞬间点击被吞」的问题。
- dispose 清理复用节点。新增 `test/multiplayer-panel-reuse.test.ts`（jsdom，2 例）：
  同一按钮引用保持、点击调用 kickPeer、访客侧无按钮、离开成员行被清。
