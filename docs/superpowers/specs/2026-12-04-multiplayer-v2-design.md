# 联机协作 v2 设计（基础协作·已落地形态反抽取）（2026-12-04）

## 意图与为什么

评估报告（2026-11-28，针对 v1.6.0-beta.3）指出：联机代码已合入但**设计文档缺位**——
「代码先行、文档欠账」，后续评审缺少基准。本文档为补账：从已落地的 main 代码反向抽取
设计（范围 / 架构 / 协议 / 边界 / 取舍），作为后续联机相关 PR 的评审基准与「明确不做」
清单的锚点。**代码是已核实的事实源，本文档所有论断均可对应到文件与行为**；若日后代码
演进与本文冲突，以代码为准并同步更新本文。

v2「基础协作」的定位一句话：**点对点、双人、手工信令（复制粘贴）、方块编辑同步**。
不做服务器、账号、房间列表、多人（>1 访客）。

## 现状（已核实，截至 main @ f2412964，1.6.1-alpha.2）

| 层         | 文件                                                                              | 职责                                                                                             |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 插件接入   | `src/plugins/builtin/multiplayer.ts`                                              | `core:multiplayer` 内置插件，`permissions: []`，可选模式；注册暂停菜单面板「联机」               |
| 编排       | `src/services/replay/linkup.ts`                                                   | `MultiplayerLink`：把传输 / 会话 / 世界钩子 / 信令文本收拢成一个对象                             |
| 会话状态机 | `src/services/replay/session.ts`                                                  | `HostSession` / `GuestSession`：序号分配、广播、补发、水位上报                                   |
| 协议       | `src/services/replay/protocol.ts`                                                 | 信封（magic+版本+类型+长度）+ 控制面 JSON + 数据面 netCodec 帧                                   |
| 传输       | `src/services/replay/rtcTransport.ts`、`transport.ts`                             | `RtcTransport`（DataChannel + 完美协商）、`ManualSignaling`（人工信令队列）、`NetTransport` 接口 |
| 编辑日志   | `src/services/replay/editLog.ts`                                                  | seq 定序 / 去重 / 幂等回放 / 缺口跟踪                                                            |
| 分帧       | `src/services/replay/chunking.ts`                                                 | 大帧拆包与重组                                                                                   |
| 模拟策略   | `src/services/replay/policy.ts`                                                   | `worldSimulationPolicy`：访客停本地系统模拟                                                      |
| UI         | `src/ui/multiplayerPanel.ts`                                                      | 「创建房间 / 复制 / 粘贴 / 加入」面板，零协议逻辑                                                |
| 测试       | `test/multiplayer-{session,linkup,rtc,editlog}.test.ts`、`test/net-codec.test.ts` | 四层各有专测；经 `test:vitest`（`vitest run` 全量）进入 CI 阶段 5                                |

## 架构总览

### 角色模型：宿主唯一权威

- **宿主（host）**：唯一编辑权威。本机改动经 `world.editHook` 进入 `HostSession.publish()`
  分配单调递增 `seq` 并广播；同时是**唯一推进确定性世界系统**（火焰 / 作物 / 下落 / TNT）
  的一侧，系统写入同样经 `editHook` 广播。
- **访客（guest）**：`worldSimulationPolicy.simulateWorldSystems = false`（加入时
  `acquireWorldSimulation(false)` 原子占用，dispose 归还）。世界变化只从网络来；本机玩家
  改动经 `CLIENT_EDIT` 提交宿主编号。

两端若各自跑模拟会分叉出两条时间线（同株作物两边都长、同次塌陷两边各自结算），
这是访客停模拟的原因，也是本设计最重要的不变量。

### 数据流

```
宿主本机/系统写入 → world.editHook → HostSession.publish → seq++ → EDIT 广播
访客本机写入     → world.editHook → GuestSession.publish → microtask 合批 → CLIENT_EDIT（无 seq）
                                                     ↓
                                  宿主 commitRemote 校验 → 编 seq → 写宿主世界 → 广播（含提交者）
访客收 EDIT      → EditLog.applyRemote → World.applyRemoteEdit（幂等）
```

### 依赖注入边界（可测性核心）

- `LinkWorld` / `SessionWorld` / `RemoteWorld` 接口只要求世界的两个面：
  `applyRemoteEdit` 与 `editHook`——`World` 天然满足，测试用存根即可跑通整条编排。
- `TransportFactory` 可注入：单测用内存假传输离线验证；生产走 `RtcTransport`。
- 协议层纯函数（encode/decode）零 DOM 依赖，Vitest 直接消费。

## 手工信令流程（无服务器）

`ManualSignaling` 是「队列 + 投递口」，搬运方式（剪贴板 / 未来的 localStorage / 二维码）
不影响协议。当前流程：

1. 宿主点「创建房间」→ `RtcTransport`（impolite 方）触发 `onnegotiationneeded` →
   offer 进 outbox → 面板 `code()` 取走**累积的 base64 单行文本**
   （`JSON.stringify(SignalMessage[])` → base64）→ 任意 IM 发给对方。
2. 访客粘贴到面板 → `joinRoom` → `decodeSignals` → `deliverRemote` → 本地产生 answer →
   回贴给宿主。操作员反复互贴即可；重复投递由完美协商与候选去重吸收。
3. ICE candidate 只在 `connectionState !== 'connected'` 时入队；通道 open 后
   `trimSignalsWhenConnected` 清空累积文本，避免 base64 串无限变长。
4. 协商用**完美协商**：主动建通道一方 impolite（宿主），另一方 polite（访客）；
   offer 冲突时 polite 侧回滚，避免双 offer 死锁。

刻意选择：

- **无 STUN**（`iceServers: []`）：手工信令阶段同网段 host candidate 足够，不依赖任何服务器。
- WebRTC 需要安全上下文（localhost / https）；`file://` 直开不支持。
- 点对点仅支持 **1 名访客**（面板底部明示）。

## 消息协议（v2）

信封：`'M''P' | version:u8 | type:u8 | len:u32-le | body`。version = 2（信封位）。
数据面 body 是一帧 `netCodec`（WASM，自带 CRC32；记录 stride 5：`seq,x,y,z,id|flags`，
`0x100` 位标记 system 来源）；控制面 body 是 JSON（条数个位数，可调试优先）。

| type | 消息        | 方向      | body              | 说明                                             |
| ---- | ----------- | --------- | ----------------- | ------------------------------------------------ |
| 1    | HELLO       | 访客→宿主 | `{name}`          | 发起加入                                         |
| 2    | WELCOME     | 宿主→访客 | `{hostSeq}`       | 告知当前 seq 水位（基线）                        |
| 3    | EDIT        | 宿主→访客 | netCodec 编辑集   | 广播 / 补发共用                                  |
| 4    | SNAPSHOT    | —         | netCodec          | 预留：全量快照（当前未用，「加入即快照」已移除） |
| 5    | BYE         | 双向      | 空                | 关闭会话                                         |
| 6    | PROGRESS    | 访客→宿主 | `{have}`          | 500ms 心跳：已应用水位                           |
| 7    | CLIENT_EDIT | 访客→宿主 | netCodec（seq=0） | 访客提交持久编辑，宿主统一编号                   |

## 丢包自愈与内存预算

- 访客每 500ms（`pumpIntervalMs`，单测可传 0 关闭）上报 `have`；`have` 取
  **缺口前一条**（而非最大 seq）——即使 N+1 先到，宿主仍从 N 补发，避免 N 永久缺失。
- 宿主只在 `seq > reported` 时补发；补发帧可能再丢，`RESYNC_RETRY_HEARTBEATS = 2`
  个心跳未推进则重发同一批（冷却机制，追平后零额外流量）。
- 历史两层防内存无界增长：`HISTORY_WINDOW = 2000` 近窗保序（小缺口直接补）；
  溢出压成**逐格最后一次写入**（`COMPACT_CELL_LIMIT = 200_000`）。同格编辑可交换、
  同格只需最终值，压缩后重同步仍收敛到同一世界。
- 坏帧（解析失败 / 版本不符）计数丢弃、会话不中断；rejected 持续增长即两端版本不符的信号。

## 宿主权威防线（commitRemote 校验）

访客提交的编辑在宿主落账前过四道闸：

1. `source === 'persist'`——系统事件（火焰 / 生长 / TNT）不接受远端注入；
2. `id` 为 0~255 整数；
3. 坐标 `|x|,|z| ≤ 1e6`，`y ∈ [1,79]`（y=0 是基岩层；非法坐标串被编码成 `(0,0,0)` 也一并拒绝）;
4. 通过后由宿主分配 seq、写进宿主世界、广播给所有人（含提交者），写入失败不外抛。

## 卸载纪律（与内置插件一致）

`core:multiplayer` 是**可选模式**：不创建房间时不挂 `editHook`、不建连接，单机行为与
未安装时逐项一致。`editHook` 是单槽位：dispose 只在「当前仍是自己挂的那个」时还原
（`priorHook` 备份），不踩别的占用者；`worldSimulationPolicy` 的归还同理（原子占用令牌）。
做成内置而非插件市场安装的原因：入口是暂停菜单里一个按钮，摩擦最小。

## 边界与明确不做（留待后续里程碑）

- 断线重连续传（当前 BYE 即断，重进房间靠压缩表重同步收敛）；
- 玩家位置与实体同步；
- 冲突解决（seq 定序 + 同格最后写入即「免冲突」设计，第一版明确不做）；
- 多访客房间 / 服务器中继 / STUN 打洞；
- 确定性 RNG：访客不跑模拟所以当前不受影响；但「同种子确定性回放」（评估报告 90 天项）
  依赖 RNG 注入，属于世界系统而非联机层的工程。

## 测试矩阵（与代码一一对应）

| 套件                               | 覆盖                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `test/multiplayer-editlog.test.ts` | seq 去重 / 幂等回放 / 缺口跟踪（gaps→have）                             |
| `test/multiplayer-session.test.ts` | 会话状态机：HELLO/WELCOME 握手、补发、两层历史压缩、commitRemote 四道闸 |
| `test/multiplayer-rtc.test.ts`     | 完美协商、分帧重组、出站缓冲上限（1MB）、信令编解码                     |
| `test/multiplayer-linkup.test.ts`  | 编排：钩子挂接 / 归还、pump 心跳、dispose 顺序、trimSignals             |
| `test/net-codec.test.ts`           | 数据面帧编解码                                                          |

入口：`npm run test:vitest`（`vitest run` 全量，CI 阶段 5）。

## 与评估报告问题清单的映射

- 联机设计文档缺位（本文档即为闭环项）；
- 「Math.random 实体不可确定性回放」：仍开放，属世界系统层（见上「明确不做」末条）；
- 「快照体积」与联机无关（16³ section 网格化项），勿混淆。
