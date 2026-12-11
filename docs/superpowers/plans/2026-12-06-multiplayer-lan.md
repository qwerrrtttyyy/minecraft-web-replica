# 独乐不如众乐（多人联机增强）Implementation Plan

**Goal:** 把已有的「双人基础协作」推进为「多人同乐」：宿主持有多个访客（每对端一条 PeerConnection）、房间生命周期与成员管理、玩家位置同步、生物与掉落物实体同步，并在前端补一个**类 Java 交互流程的「对局域网开放」入口 + 扫码加入**。世界模拟仍以宿主为唯一权威，单机关闭时行为逐项不变。

**Architecture:** 全部基于 **流光盘合入后的 `origin/main`** 新起分支（见 Task 0）。改造分四层，沿用既有分层不推倒重来：

- **传输层**：宿主侧从「单条 `RtcTransport`」升级为「每访客一条 `RTCPeerConnection` + DataChannel」，由一个宿主传输聚合器对外暴露既有 `NetTransport` 语义（`send` 广播、`onMessage(from, data)`）。访客侧仍为单条（星型，访客之间不直连）。`LoopbackBus.star()` 已原生支持多 peer，测试设施无需新造。
- **会话层**：`HostSession` 的单一 `reported` 水位改为 **per-peer 水位表**（`Map<peerId, {reported, cooldown}>`）；HELLO/WELCOME/PROGRESS/CLIENT_EDIT 全部按 `from` 归属。编辑史（近窗 + 压缩表 + seq）保持**全房间共享一份**，避免 N 倍内存。
- **协议层**：`PROTOCOL_VERSION` 3 → 4，新增房间 / 成员 / 位置 / 实体消息类型；信封与帧结构不变（详见 PR-1）。
- **交互层**：暂停菜单新增「对局域网开放」入口（单人口径），面板从「一次性创建/加入」升级为「房间视图」（宿主看成员列表，访客看加入状态），并支持把房间码渲染为二维码供扫码加入。

**Tech Stack:** TypeScript 5.6 + three.js 0.170；Vite 6 单文件构建；Vitest / tsgo / Biome 2；WebRTC DataChannel（`iceServers: []`，同网段 host candidate 直连）。除二维码外不新增运行时依赖（二维码方案见 PR-5）。

**决策来源（已确认）：**

- 主题：多人联机增强（「独乐不如众乐」）。
- 范围：多访客、房间、玩家位置、生物 + 掉落物实体、性能、局域网入口 + 扫码加入。
- 版本：**方案 B** —— 流光盘两段合入时不单独占 alpha 号，作为 `1.7.1-alpha.1` 的前置内容进入；联机增强同样落在 `1.7.1-alpha.1`（CHANGELOG 单条目内先「流光（续）」后「独乐不如众乐」，alpha 期可分批提交）。
- 基线：**流光盘合入后的 `origin/main`**；五段交付，一次只合一个 PR。
- 「局域网」定位：交互流程仿真（平台限制见 PR-5），底层仍是 WebRTC + 人工信令。

## Global Constraints

- **前置**：Task 0 完成、流光盘进入 main 后才开分支；基线一律以 `origin/main` 为准，动手前先 fetch 核对。
- **一次只合一个 PR**；每个 PR 从最新 main 开，合并前 rebase main。代理只改代码，统一验证由用户执行。
- **单机零变化**：`core:multiplayer` 是可选模式。不创建房间时不挂 `editHook`、不建连接；已连接时的卸载纪律（单槽位还原、模拟占用归还）在多 PC 下同样成立。
- **宿主唯一权威**：世界系统（火焰 / 作物 / 下落 / TNT）只由宿主推进，访客 `worldSimulationPolicy` 停模拟；多访客各自原子占用。`commitRemote` 四道闸原样保留。
- **确定性红线**：随机一律哈希；禁 `Math.random`；运行期 `entity.id` 不得进入报价 / 同步 key（位置 / 实体同步 key 必须稳定，见 PR-2/PR-3）。
- **协议兼容**：bump `PROTOCOL_VERSION` 后旧版帧被丢弃并计数（现有机制），CHANGELOG 注明「两端须同版本」。
- **性能红线**：strict 口径不得劣化；额外成本由动态分辨率 governor 兜底。多访客广播扇出必须有预算上限与丢弃策略。
- 纹理 / 资源仍全部程序化；不引入外部资源文件；他人未提交工作（`.atomcode/memory.md`、FIRELIGHT-HUNGER 文档等）全程不 add / 不 stash / 不覆盖，提交一律显式 `git add <paths>`。
- 浏览器实景组本机无 Chromium，由 CI 覆盖；Node 侧以 `verify:node` 为准。

## Review Focus

1. **每对端一条 PeerConnection 的归属**：宿主聚合器的 `send` 必须广播给**所有已连接访客**；`onMessage(from)` 的 `from` 必须一一对应到具体 peer（PC / DC 与 peerId 不能串台）。
2. **per-peer 水位独立性**：A 访客卡顿不得拖累 B 的补发；`HELLO` 只重置对应 peer 的 `reported`，不清零全局。
3. **共享编辑史单份性**：seq / 近窗 / 压缩表只存一份；补发按 peer 各取所需，禁止复制 N 份历史。
4. **信令分组**：多套 offer/answer/candidate 按 peer 正确路由，完美协商（impolite/polite）在每条 PC 上独立成立；房间码文本不混投不同 peer 的信令。
5. **卸载与断线**：任一访客断开不影响其他访客与宿主；`close()` 幂等；房间关闭向所有成员广播 BYE。
6. **位置 / 实体同步不改模拟**：同步是表现层，不反向推动世界系统、不写入确定性 key；访客停模拟策略不被绕过。
7. **默认档零变化**：未开房时联机模块内存 / CPU 开销为零（惰性创建）。
8. **协议版本**：bump 后旧版能被识别并计数；坏帧不中断会话。

---

### Task 0: 前置——流光盘合入 main（用户操作，代理备好分支）

**Files:** 无（分支操作 + `origin/main`）

- [ ] **Step 1: 核对分支差距**
      Run: `git rev-list --left-right --count origin/main...origin/feat/post-fx`（预期 main 独有 1 / 分支独有 3）；`...feat/water-vivid`（预期 main 独有 1 / 分支独有 5）。
      Expected: 与实测一致；改动面无重叠（热带风光动 world/block，流光盘动 gfx/render），冲突集中在 `version.ts` / `CHANGELOG.md` / `README.md` / `package.json`。
- [ ] **Step 2: rebase 与合入**
      `feat/post-fx` rebase 到 `origin/main`（解版本类冲突）→ PR-A 合入；再 `feat/water-vivid` rebase 到新 main → PR-B 合入。**合并由用户执行**。
- [ ] **Step 3: 确立基线**
      记录合入后的 `origin/main` HEAD，作为本轮所有分支起点；VERSION 推进到 `1.7.1-alpha.1`。

---

### PR-1: 多访客 + 房间（传输聚合 / per-peer 会话 / 协议 v4 / 房间模型与面板）

**Files:**

- Create: `src/services/replay/hostTransport.ts`
- Modify: `src/services/replay/session.ts`、`linkup.ts`、`rtcTransport.ts`、`protocol.ts`、`transport.ts`（语义说明）
- Modify: `src/ui/multiplayerPanel.ts`、`src/plugins/builtin/multiplayer.ts`
- Test: `test/multiplayer-session.test.ts`、`test/multiplayer-linkup.test.ts`、`test/multiplayer-rtc.test.ts`

**Interfaces:**

- Produces: `HostTransport implements NetTransport`（内部 `Map<peerId, RtcTransport>`）；`HostSession` 支持 per-peer 状态；房间对象 `{ id, members, capacity }`；面板房间视图。
- Consumes: 既有 `NetTransport` 契约、`ManualSignaling`、完美协商（每条 PC 独立 impolite=false）。

- [x] **Step 1: 宿主传输聚合器**
      每个 peer 一条 `RtcTransport`（`selfId='host'`、`polite=false`）；`send` 广播给全部 open 的 peer；`onMessage` 透传 `(peerId, data)`；`close()` 关闭全部。
- [x] **Step 2: `HostSession` per-peer 水位**
      `reported` / `resyncCooldown` 改 `Map<peerId, number>`；HELLO 只重置对应 from；PROGRESS 按 from 更新与补发；`collectMissing(have)` 不变；编辑史单份共享。
- [x] **Step 3: 信令按 peer 分组**
      `SignalMessage` 增可选 `peer` 标签；编解码兼容无标签旧文本（向后兼容）；多访客房间码 = 带标签数组，投递按标签路由，无标签落默认 peer。
- [x] **Step 4: 协议 v4**
      `PROTOCOL_VERSION = 4`；新增成员 / 房间关闭类型常量（取值在本任务内定并写入 docs）；信封与帧结构不变。
- [x] **Step 5: 房间模型**
      宿主 `{ id, members: Map<peerId,name>, capacity }`；上限默认 8（待定，可设置）；离开广播 `MEMBER_LEFT`；关房广播 `ROOM_CLOSED`；超限拒绝加入。
- [x] **Step 6: 面板房间视图**
      保留「创建 / 加入」底层动作；新增成员列表与连接状态、人数显示；宿主显示房间码区域（二维码在 PR-5 加）。
- [x] **Step 7: 验证**
      用例：`LoopbackBus.star(host,[a,b])` 双访客不同水位分别补发；一人 HELLO 不影响另一人；三人房间成员增删；一人断开不影响他人回放；关房全员 BYE。
      Run: `npx vitest run test/multiplayer-*.test.ts test/net-codec.test.ts && npm run typecheck && npm run lint`

**实施记录（本地已提交 `41197d9`）：**

- Step 3/5 形态微调：离开不复用独立 `MEMBER_LEFT` 帧，统一由 `MEMBERS` 全量快照表达（少一帧类型、名单不会自相矛盾）；满房定向发 `ROOM_CLOSED`，与关房同帧型。
- Step 6 落地为「成员行 + 人数/上限 + 多访客分槽信令」；人数上限在面板可调（默认 8，上限 32）。
- Step 7 用例落在新建 `test/multiplayer-room.test.ts`（16 项），既有三个联机测试文件同步通过；`npm run typecheck` 与 Biome 均通过。
- 遗留：浏览器端到端联调（含真实 WebRTC 握手与移动端）由用户执行；Task 0 的流光盘 rebase 合入仍待用户在远程操作。

---

### PR-2: 玩家位置同步

**Files:**

- Create: `src/services/replay/position.ts`
- Modify: `src/services/replay/protocol.ts`、`session.ts` / `linkup.ts`、`src/player/player.ts`（或主循环注入点）、`src/main.ts`
- Test: `test/multiplayer-position.test.ts`

**Interfaces:**

- Produces: `POSITION` 紧凑二进制帧（短 id + float32 ×5：x,y,z,yaw,pitch，约 24B）；远端玩家渲染入口。
- Consumes: `Player.pos` / `eyePosition()` / `viewDirection()`；既有 `events`（`player:move`）。

- [x] **Step 1: 位置帧** 独立于整数 netCodec；默认 15Hz（可配置），停顿超阈值停发；key 用 `peerId`，不用 entity.id。
- [x] **Step 2: 收发与表现** 访客发自身位置 → 宿主转发给其他访客（携带来源）；两端渲染远端玩家（最简模型，先不做装备 / 皮肤），插值平滑、丢帧外推限幅。
- [x] **Step 3: 验证** 帧往返编解码；多人位置不串台；断线清理远端表现；位置同步不触碰世界系统。
      Run: `npx vitest run test/multiplayer-*.test.ts`

**实施记录（本地已提交 `a10b852`）：**

- Step 1 布局比原计划更省：id(len+utf8) + x/z 定点 i16(1/16 格) + y u8(格) + yaw/pitch u8 + flags u8，单人约 13~35B（原 float32×5 约 24B 起）；15Hz 由 `positionIntervalMs` 控制，位移/角度低于门限不发。
- Step 2 渲染复用 `PlayerModel`（与本地玩家同一模型），指数平滑趋近 + yaw 圆周最短路径；未做丢帧外推（15Hz 连续采样下趋近已足够，外推会在卡顿时造假动作）。宿主/访客共用同一张远端位置表。
- 装配面：`BuiltinDeps` 新增 `scene` 与 `addFrameSystem()`，远端玩家渲染经主调度器随帧驱动；面板开关不影响位置同步。
- Step 3 用例落在新建 `test/multiplayer-position.test.ts`（16 项）：编解码往返与坏帧拒绝、星型转发不串台、采样过滤、渲染器增删/趋近/yaw（渲染器经注入替身模型，规避 Node 无 DOM）。`npm run typecheck` / Biome / `npm run build` 均通过。

---

### PR-3: 实体同步（生物 + 掉落物）

**Files:**

- Create: `src/services/replay/entitySync.ts`
- Modify: `src/entity/entity.ts`、`src/entity/droppedItem.ts`、`src/services/replay/linkup.ts`
- Test: `test/multiplayer-entity.test.ts`

**Interfaces:**

- Produces: `ENTITY` 消息（生成 / 移除 / 位置与状态增量）；访客侧镜像实体池。
- Consumes: 既有 `EntitySystem` 与 `CraftAPI.registerEntity` 扩展点；确定性 tuning。

- [x] **Step 1: 权威划分** 宿主唯一模拟：生成 / AI / 受伤 / 掉落全在宿主结算并广播；访客只渲染与播放动画，不本地推进 AI（与 `worldSimulationPolicy` 同构，需明确占用 / 归还）。
  - 落地：`main.ts` gameplay 系统把 `aiService.update` / `entities.update` / 篮球拾取 / `maintainPopulation` / TNT / 下落、以及非 playing 的 `drops.update`、title 屏的实体推进全部收进 `simulateWorldSystems` 门控；占用的获取 / 归还沿用 `acquireWorldSimulation(false)`（joinRoom 时挂、dispose 时还），无新增第二套开关。
- [x] **Step 2: 同步粒度** 首期：位置 / 朝向 / 动画状态 + 生成 / 移除；不同步寻路与 AI 中间态。生物与掉落物同批（掉落物 = 宿主 `rollDrops` 结果同步）。
  - 落地：生成 / 移除经钩子即时发帧；位移由 `HostEntityBroadcaster` 每 200ms 扫描一次，阈值（1/32 格、0.05rad）内不发；访客侧 `RemoteEntityPool` 只做趋近插值与摆腿动画。
- [x] **Step 3: 稳定身份** 核实现有实体 id 是否运行期自增；若不稳定的引入稳定句柄（确定性红线）。
  - 结论：`Entity.id` / `spawnSerial` 都是运行期自增，不能入网。已引入 `netId`（生物 `m:<type>:<n>`、掉落物 `d:<n>`），协议帧只用 netId；跨端重建模型时用注入工厂按 typeId 重建。
- [x] **Step 4: 验证** 宿主刷怪访客看到同一实体；伤害 / 掉落一致；同步开关关闭时访客零开销。
  - Run: `npx vitest run test/multiplayer-entity.test.ts`（20 项：三类帧编解码与坏帧拒绝 / 广播器阈值与快照清理 / 镜像池增删插值 / 会话层星型投递 / link 钩子接线与 dispose 收线）+ 全量 `npx vitest run`（77 文件 529 项）。
  - 浏览器端到端（真实刷怪、伤害与掉落一致性）由用户执行。

**实施记录（本地已提交 `adf5316`）：**

- 新增 `src/services/replay/entitySync.ts`（ENTITY_SPAWN/DESPAWN/MOVE 编解码 + `HostEntityBroadcaster`）与 `src/entity/remoteEntities.ts`（`RemoteEntityPool`）；`entity.ts` / `droppedItem.ts` 仅加 `netId` 与四个生成 / 移除钩子，行为对单机零变化。
- 装配面：`BuiltinDeps` 新增 `entities` / `drops` / `createRemoteEntityObject()`（mob 复用同款 MobModel 构建器 + `BREED.babyScale` 幼崽缩放，drop 复用共享网格），插件不感知建模细节。
- 遗留：实体移动端增量里 baby 成长（age 跨 growTime）暂按生成时的 baby 标记定死，后续如需可在移动帧加 flags；访客射箭等本地表现层行为仍本地推进（不在本轮实体权威范围）。

---

### PR-4: 多访客性能与稳定性

**Files:**

- Add: `src/services/replay/outboundBudget.ts`、`test/multiplayer-budget.test.ts`、`test/multiplayer-experiment.test.ts`
- Modify: `src/services/replay/hostTransport.ts`、`src/services/replay/session.ts`、`src/services/replay/linkup.ts`、`docs/EXPERIMENTS.md`、`docs/TESTING.md`
- 与原计划的差异：不新增 `core/options.ts` 设置行——预算阈值（窗口 1s / 64KiB、慢 peer 水位差 240）作为内部常量并在 EXPERIMENTS §14 说明；UI 只在联机状态里暴露 outbound / slowPeers 计数，不给终端用户旋钮。

- [x] **Step 1: 广播预算** `OutboundBudget` per-peer 滚动窗口（默认 1s / 64KiB）：critical（编辑 / 成员 / 房间控制）恒放行不占配额；resync / position / entity 超限丢弃并计数。`HostTransport.sendOut / sendOutTo` 分类出口 + `slowPeers()`（水位差 > 240）只收关键帧。
- [x] **Step 2: 内存** 编辑史仍单份（4 访客 vs 单人 `bufferedEdits` 差 ≤ 4 条）；per-peer 只有预算窗口与水位小状态，`removePeer` / `forget` 同步收缩；成员上限沿用 capacity=8。
- [x] **Step 3: 实测** 合成基准 `test/multiplayer-experiment.test.ts`（回环星型，1 宿主 + N 访客四档 arm：单人基线 / 三人无预算 / 三人正常预算 / 三人极小预算），数据落 EXPERIMENTS §14；strict 口径未动。帧率 / 内存真机对照仍需浏览器组复测（本机无 Chromium）。
- [x] **Step 4: 文档** EXPERIMENTS §14 + TESTING multiplayer 条目；无新增设置，故无设置链路改动。

**实施记录（本地待提交）**：预算与慢 peer 降级落在传输 / 会话装配层，渲染与单机路径零变化；单测 12 项 + 合成基准 4 项全绿。

---

### PR-5: 局域网联机按钮 + 扫码加入

**Files:**

- Add: `src/services/replay/roomCode.ts`、`src/ui/qrCode.ts`、`test/multiplayer-roomcode.test.ts`
- Modify: `src/ui/multiplayerPanel.ts`、`src/plugins/builtin/multiplayer.ts`、`src/ui/styles.css`（`.mp-qr`）、`CHANGELOG.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/EXPERIMENTS.md`、`docs/TESTING.md`、`package.json` / lock（`qr-creator`）

- [x] **Step 1: 入口与房间码** 暂停菜单「联机」→ 按钮改「对局域网开放」；面板展示房间短码（FNV-1a 6 hex，口头核对）+ 完整 base64 信令；文案对齐 Java「本地世界已开放」语义。
- [x] **Step 2: 扫码** `qr-creator@1.0.0`（MIT，gzip ≈4.75KB）动态 import，仅宿主开房且码非空时加载；无 canvas / 超长（>2800B）/ 加载失败容器内文字降级；构建增量实测 dist +16,569B（+1.2%），记入 EXPERIMENTS §15。
- [x] **Step 3: 加入路径** 粘贴房间码「加入房间」（未连接=joinRoom）；新增③「投递」区（已连接=submitCode，宿主按 peer 标签路由、访客投给房主），把「两次搬运」做成显式按钮。
- [x] **Step 4: 文案与文档** 面板/README/ARCHITECTURE 明示平台限制（无 UDP/mDNS、交互流程仿真、同一网络、手工搬运一次）；CHANGELOG 补全「独乐不如众乐」五段条目。
- [x] **Step 5: 验证** 面板沿用 `.plugin-panel` / `.mc-*` 规范（仅新增 `.mp-qr` 一条样式）；`test/multiplayer-roomcode.test.ts` 7 项（短码锚定值 / jsdom 按钮流程 / 投递 / QR 三态降级）；浏览器组（真实扫码识别率）由用户执行。

**实施记录（本地待提交）**：流程上发现并补上了原面板缺失的一环——宿主/访客都没有「把对方回传信令投回去」的入口（PR-1 只覆盖了「加入」与「复制」，双向搬运只能靠再点一次「加入房间」碰运气）；本次以 `onDeliver` 显式补齐，这是 Java 式单向开放体验能闭环的关键。

---

### 审查后修复（五段合入后整体审查，本地）

对 `6a3a3b8..HEAD` 整体审查出 7 项，已全部修复并补回归（新增 6 项用例，全量 558 绿）：

- [x] **F1 慢 peer 补发死锁**：`HostTransport.sendOutTo` 对 `resync` 豁免 slowPeers 降级（预算仍计），实验假传输语义同步对齐；新增预算层回归用例。
- [x] **F2 实体源接线失效**：`syncHostEntities` 从 setup 期挪到 `onHost` 回调（hostRoom 之后），linkup 内加幂等；测试按生产顺序补回归。
- [x] **F3 幽灵伤害**：`arrows.update` 纳入 `simulateWorldSystems` 门控。
- [x] **F4 GPU 泄漏**：`disposeModel` 导出复用，远端实体池 / 玩家渲染器离场与 despawn 全链路释放；装配工厂仅对生物提供 dispose（掉落物网格共享）。
- [x] **F5 despawn 编码**：body 长度改 UTF-8 字节数，非 ASCII netId 往返回归。
- [x] **F6 朝向阶梯**：镜像池拆分 targetYaw 与当前角，两帧间无新 MOVE 帧也继续趋近。
- [x] **F7 关房语义**：宿主 dispose 发 `ROOM_CLOSED`（访客退出仍 BYE）。
- 顺带：N04 任务卡断言更新为协议 v4 + MEMBERS / ROOM_CLOSED（自 PR-1 起一直 FAIL）。

---

## 明确不做（本轮）

- **自动发现 / 真局域网监听**：浏览器平台不具备，且违背项目「无服务器」原则。
- **服务器 / 账号 / 房间列表 / STUN 打洞**。
- **冲突解决**：沿用「seq 定序 + 同格最后写入」免冲突设计。
- **断线重连续传**：留后续里程碑（房间模型的 `reported` 语义已为它预留）。
- **访客之间直连**（网状）：保持星型，宿主权威。
- **实时阴影贴图 / SSR / planar 反射 / 折射 / 焦散**。
- **后处理默认开启**。

## 交付节奏

Task 0 → PR-1 → PR-2 → PR-3 → PR-4 → PR-5，共五段，一次只合一个。每段结束跑 `npm run verify:node`，CI 浏览器组由用户执行。
