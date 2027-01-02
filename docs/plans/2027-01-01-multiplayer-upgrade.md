# 联机体系升级 v10：会话续传 · 房间聊天 · 连接治理（2027-01-01）

> 基线：`origin/main`（协议 v9）。目标：把联机从「断线只能重开」推进为可持续运营的房间体系，
> 不新增依赖、不改单机模拟与确定性红线。

## 范围

1. **协议 v10**：`PROTOCOL_VERSION` 9 → 10；新增 `CHAT`(31) / `RESUME`(32) / `RESUME_OK`(33)；
   `MEMBERS` 成员项可选 `connected`（旧格式缺省在线）。
2. **会话续传**：宿主保留断线座位（`resumeGraceMs` 默认 30s）、心跳失联判定
   （`peerTimeoutMs` 默认 15s）、`RESUME` 按水位补发、`clientId` 换 peerId 时座位迁移；
   访客 `resumeRoom` 重新握手并用同一 `clientId` 续传。
3. **房间聊天**：宿主权威重写身份、文本清洗 / 200 字截断、单访客 150ms 限流、本地聊天史按 `mid` 去重；
   宿主保留最近 50 条聊天史，加入 / 续传时定向回放。
4. **成员禁言**：房主 `mutePeer` 禁言 / 解除；成员表带 `muted`，被禁言访客聊天输入禁用、直发帧被宿主丢弃。
5. **面板**：聊天区（输入 / 发送 / 历史）、「重新连接」按钮、重连中 / 已禁言标记与状态栏计数。
6. **热路径优化**：失联判定逐帧只记递增帧号（泵采样折算 `lastHeard`），面板聊天渲染只比较末条签名。
7. **Headless CLI 服务端对齐 v10**（第二阶段）：服务端同样处理 `HELLO` / `CHAT` / `RESUME` / `PROGRESS`，
   成员表带 `connected` / `muted`；共享口径抽到 `services/replay/worldIdentity.ts` 与
   `services/replay/limits.ts`；座位宽限期与聊天限流走虚拟时钟（不读墙钟，便于离线复现）。

## 验收

- `npm run test:multiplayer-upgrade`（19 项）与既有联机回归全绿；
- `npm run test:server:session:v10`（8 项，服务端 v10 专项）全绿；
- `npm run typecheck` / `npm run check` / `npm run check:docs` / `npm run check:tasks` 通过；
- 协议旧帧仍被丢弃并计数（两端须同版本）。
