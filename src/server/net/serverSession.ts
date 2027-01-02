/**
 * CLI 服务端的权威会话层（P1）。
 *
 * 拓扑：服务端是世界唯一权威（编辑序号 / 生物结算 / 伤害都在宿主），前端只做表现与输入。
 * 帧层完全复用联机协议（`services/replay/protocol.ts` v10 信封）与既有编码器：
 *  - `FULL_SNAPSHOT`(29) join 单播：palette + 全量 edits + 实体表 + 玩家 / 历法 / 天气
 *  - `EDIT`(3)            增量：本拍世界编辑（seq 由服务端分配，与联机宿主同一语义）
 *  - `ENTITY_SPAWN_BATCH`(25) / `ENTITY_DESPAWN_BATCH`(26) / `ENTITY_MOVE`(14)
 *  - `STATE`(30)          低频运行状态（节流）
 *  - `MEMBERS`(8)         成员名单（节流；v10 起带 `connected` / `muted`）
 *  - `COMMAND`(28)        上行：输入注入（键盘 / 视角 / 边沿 / 触控）+ ping
 *  - `HELLO`(1)           v10：客户端报名昵称与稳定 `clientId`（附带世界身份校验）
 *  - `PROGRESS`(6)        v10：客户端上报已应用水位，服务端据此补发缺口
 *  - `CHAT`(31)           v10：房间聊天（服务端按成员表权威改写身份）
 *  - `RESUME`(32) / `RESUME_OK`(33) v10：断线重连按水位续传（座位宽限期内沿用旧座位）
 *
 * 确定性：seq 只由本模块顺序分配；实体增量只做「变化检测」，不含随机量。
 * 时间口径：座位宽限期与聊天限流走**虚拟时钟**（按 `flush` 累计的 dt），不读墙钟——
 * 这样断线重连与限流行为可离线复现（不依赖真实经过时间）。
 */

import type { InputEdge } from '../../input/input';
import type { NetEdit } from '../../services/replay/editLog';
import {
  ENTITY_KIND,
  type EntityDespawnEvent,
  type EntityMoveRecord,
  type EntityPos,
  type EntitySpawnEvent,
  encodeEntityDespawnBatch,
  encodeEntityMove,
  encodeEntitySpawnBatch,
} from '../../services/replay/entitySync';
import {
  DEFAULT_CHAT_HISTORY_LIMIT,
  DEFAULT_CHAT_MIN_INTERVAL_MS,
  DEFAULT_RESUME_GRACE_MS,
  HOST_NAME,
} from '../../services/replay/limits';
import {
  CHAT_MID_MAX,
  CHAT_NAME_MAX,
  type ChatBody,
  type CommandBody,
  decodeChat,
  decodeCommand,
  decodeControl,
  decodeMessage,
  decodeResume,
  encodeChatMessage,
  encodeCommandMessage,
  encodeControl,
  encodeEditsMessage,
  encodeMembersMessage,
  encodeMessage,
  encodePingMessage,
  encodeResumeOkMessage,
  MESSAGE_TYPE,
  type RoomMember,
  sanitizeChatText,
  WELCOME_BODY,
} from '../../services/replay/protocol';
import { identityOf, parseRemoteIdentity, sameWorldIdentity } from '../../services/replay/worldIdentity';
import type { GameHost } from '../host';
import { collectFullSnapshot, collectSnapshot, type ServerSnapshot } from '../state';
import { startWebSocketServer, type WsConnection, type WsServer } from './wsServer';

/** 变化检测阈值：位置（格） / 朝向（弧度），低于阈值不发帧 */
const MOVE_POS_EPS = 0.05;
const MOVE_YAW_EPS = 0.02;
/** 节流周期（秒） */
const MOVE_INTERVAL = 0.2;
const STATE_INTERVAL = 0.5;
const MEMBERS_INTERVAL = 1;
/** 全量实体校正周期（秒）：兜住丢帧导致的实体表漂移 */
const FULL_SYNC_INTERVAL = 5;

/**
 * 宿主编辑史的「近窗」大小（与浏览器联机宿主同口径）：窗内保留原始顺序，
 * 溢出部分压成逐格最新值，供重连 / 水位落后时收敛世界。
 */
const HISTORY_WINDOW = 2000;
/** 逐格压缩表上限：防住“超大地图 + 超长时间”下的内存长尾 */
const COMPACT_CELL_LIMIT = 200_000;
/** 补发帧可能丢失：连续多少个心跳未推进水位就重发同一批 */
const RESYNC_RETRY_HEARTBEATS = 2;

export interface ServerSessionOptions {
  host: GameHost;
  port: number;
  hostname?: string;
  maxConnections?: number;
  /** 诊断日志（--verbose 时打印连接 / 命令事件） */
  log?: (line: string) => void;
  /** v10：断线保留座位的宽限期（毫秒），缺省 30s */
  resumeGraceMs?: number;
  /** v10：单个客户端聊天的最小间隔（毫秒），缺省 150ms */
  chatMinIntervalMs?: number;
  /** v10：保留的聊天史条数，缺省 50 */
  chatHistoryLimit?: number;
}

interface Peer {
  /** 稳定座位标识：断线宽限期内保留，重连后沿用同一个 id */
  id: string;
  /** 展示昵称（HELLO 报名；缺省为座位 id） */
  name: string;
  /** 客户端稳定标识（HELLO / RESUME 携带）；未报名时为 undefined */
  clientId?: string;
  readonly conn: WsConnection;
  /** 客户端最近上报的已应用水位（服务端据此判断缺口） */
  have: number;
  /** 断线时刻（虚拟时钟毫秒）；null 表示在线 */
  suspendedAt: number | null;
  /** 是否被服务端禁言（禁言状态跨重连保留） */
  muted: boolean;
  /** 是否已下发过全量快照 */
  synced: boolean;
  /** 补发冷却：连续多少次心跳不重发同一批缺口 */
  resyncCooldown: number;
}

export class ServerSession {
  private readonly host: GameHost;
  /** 请求端口（0 = 系统分配）；实际端口读 `get port()` */
  private readonly requestedPort: number;
  private readonly hostname: string;
  private readonly maxConnections: number;
  private readonly log: (line: string) => void;
  private readonly resumeGraceMs: number;
  private readonly chatMinIntervalMs: number;
  private readonly chatHistoryLimit: number;
  private ws: WsServer | null = null;
  private peers = new Map<string, Peer>();
  /** 连接 → 座位：断开回调按连接反查座位（座位迁移后旧连接不再命中） */
  private readonly connPeers = new Map<WsConnection, Peer>();
  /** 客户端稳定标识 → 座位 id */
  private readonly clientIds = new Map<string, string>();
  private peerSeq = 0;
  private editSeq = 0;
  private pendingEdits: NetEdit[] = [];
  /** 编辑史近窗（原始顺序） */
  private readonly editWindow: NetEdit[] = [];
  /** 溢出窗外的逐格最新值 */
  private readonly compacted = new Map<string, NetEdit>();
  private spawnQueue: EntitySpawnEvent[] = [];
  private despawnQueue: EntityDespawnEvent[] = [];
  private lastPositions = new Map<string, EntityPos & { yaw: number }>();
  private moveClock = 0;
  private stateClock = 0;
  private membersClock = 0;
  private fullSyncClock = 0;
  /** 虚拟时钟（毫秒）：按 flush 累计的 dt，用于座位宽限期与聊天限流 */
  private clockMs = 0;
  private readonly chatHistory: ChatBody[] = [];
  private readonly lastChatAt = new Map<string, number>();
  private chatCounter = 0;
  private droppedChat = 0;
  private closed = false;
  private boundPort: number | null = null;
  /** 本机世界身份（HELLO / RESUME 校验用）；在构造器里取，避免字段初始化早于 host 赋值 */
  private readonly worldIdentity;

  constructor(opts: ServerSessionOptions) {
    this.host = opts.host;
    this.requestedPort = opts.port;
    this.hostname = opts.hostname ?? '127.0.0.1';
    this.maxConnections = opts.maxConnections ?? 8;
    this.log = opts.log ?? (() => {});
    this.resumeGraceMs = opts.resumeGraceMs ?? DEFAULT_RESUME_GRACE_MS;
    this.chatMinIntervalMs = opts.chatMinIntervalMs ?? DEFAULT_CHAT_MIN_INTERVAL_MS;
    this.chatHistoryLimit = opts.chatHistoryLimit ?? DEFAULT_CHAT_HISTORY_LIMIT;
    this.worldIdentity = identityOf(this.host.world);
  }

  async start(): Promise<void> {
    // 服务模式下世界编辑要进广播管线（与联机宿主同一挂载点）
    this.host.world.editHook = (k, id, source) => {
      this.editSeq += 1;
      const edit: NetEdit = { seq: this.editSeq, k, id, source };
      this.rememberEdit(edit);
      this.pendingEdits.push(edit);
    };
    // 生物生成 / 移除事件入队（位置在 flush 时读取，避免事件载荷携带快照）
    this.host.services.events.on('entity:spawn', ({ id }) => {
      const e = this.host.entities.entities.find((x) => x.id === id);
      if (!e) return;
      this.spawnQueue.push({
        kind: ENTITY_KIND.MOB,
        netId: e.netId,
        typeId: e.type.id,
        x: round3(e.pos.x),
        y: round3(e.pos.y),
        z: round3(e.pos.z),
        yaw: round3(e.yaw),
        baby: false,
      });
    });
    this.host.services.events.on('entity:despawn', ({ id }) => {
      const e = this.host.entities.entities.find((x) => x.id === id);
      if (e) this.despawnQueue.push({ kind: ENTITY_KIND.MOB, netId: e.netId });
    });
    // 可见掉落物是另一套生命周期（DropManager 自带钩子）
    this.host.drops.onItemSpawned = (item) => {
      this.spawnQueue.push({
        kind: ENTITY_KIND.DROP,
        netId: item.netId,
        typeId: item.name,
        x: round3(item.pos.x),
        y: round3(item.pos.y),
        z: round3(item.pos.z),
        yaw: 0,
        baby: false,
      });
    };
    this.host.drops.onItemRemoved = (item) => {
      this.despawnQueue.push({ kind: ENTITY_KIND.DROP, netId: item.netId });
    };

    const started = await startWebSocketServer({
      port: this.requestedPort,
      hostname: this.hostname,
      maxConnections: this.maxConnections,
      onOpen: (conn: WsConnection) => this.handleOpen(conn),
      onClose: (conn: WsConnection) => this.handleClose(conn),
    });
    this.ws = started.server;
    this.boundPort = started.port;
    // 命令通道就绪后才允许按键输入（与真实 Input 的 enabled 语义一致）
    this.host.input.enabled = true;
  }

  /** 每拍在 host.step 之后调用：把本拍增量与节流状态推给所有前端 */
  flush(dt: number): void {
    // 虚拟时钟推进（座位宽限期 / 聊天限流的唯一时间来源）
    this.clockMs += dt * 1000;
    this.expireSeats();
    this.syncNewPeers();
    if (this.closed || this.peers.size === 0) {
      // 没有前端时也照常清空队列，避免无人观看时堆积
      this.pendingEdits.length = 0;
      this.spawnQueue.length = 0;
      this.despawnQueue.length = 0;
      return;
    }
    if (this.pendingEdits.length > 0) {
      this.broadcast(encodeEditsMessage(MESSAGE_TYPE.EDIT, this.pendingEdits));
      this.pendingEdits = [];
    }
    if (this.despawnQueue.length > 0) {
      const frame = encodeEntityDespawnBatch(this.despawnQueue);
      for (const e of this.despawnQueue) this.lastPositions.delete(e.netId);
      this.despawnQueue = [];
      if (frame) this.broadcast(frame);
    }
    if (this.spawnQueue.length > 0) {
      this.broadcastSpawns(this.spawnQueue);
      this.spawnQueue = [];
    }

    this.moveClock += dt;
    if (this.moveClock >= MOVE_INTERVAL) {
      this.moveClock = 0;
      this.flushMoves();
    }
    this.stateClock += dt;
    if (this.stateClock >= STATE_INTERVAL) {
      this.stateClock = 0;
      this.broadcastState();
    }
    this.membersClock += dt;
    if (this.membersClock >= MEMBERS_INTERVAL) {
      this.membersClock = 0;
      this.broadcastMembers();
    }
    this.fullSyncClock += dt;
    if (this.fullSyncClock >= FULL_SYNC_INTERVAL) {
      this.fullSyncClock = 0;
      this.flushFullEntities();
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await this.ws?.close();
    this.ws = null;
    this.peers.clear();
    this.connPeers.clear();
    this.clientIds.clear();
  }

  get connections(): number {
    return this.peers.size;
  }

  /** 实际监听端口（port 传 0 时为系统分配值）；未启动为 null */
  get port(): number | null {
    return this.boundPort;
  }

  // ---------- v10 房间能力（对外查询 / 房主操作） ----------

  /** v10：成员快照（含 connected 在线态与 muted 禁言标记） */
  get memberList(): RoomMember[] {
    return [...this.peers.values()].map((p) => ({
      id: p.id,
      name: p.name,
      connected: p.suspendedAt === null,
      ...(p.muted ? { muted: true } : {}),
    }));
  }

  /** v10：保留中的聊天史（最近 N 条，按时间顺序） */
  get chatLog(): readonly ChatBody[] {
    return this.chatHistory;
  }

  /** v10：因禁言 / 限流被丢弃的聊天条数 */
  get droppedChatCount(): number {
    return this.droppedChat;
  }

  /** v10：当前处于「重连中」的座位（断线但仍在宽限期内） */
  get reconnectingPeers(): string[] {
    return [...this.peers.values()].filter((p) => p.suspendedAt !== null).map((p) => p.id);
  }

  /** v10：某成员当前是否被禁言 */
  isMuted(peerId: string): boolean {
    return this.peers.get(peerId)?.muted ?? false;
  }

  /**
   * v10：房主禁言 / 解除禁言某成员。被禁言者的 CHAT 帧被服务端丢弃并计数，
   * 成员表立即广播禁言标记。非成员返回 false。
   */
  setMuted(peerId: string, muted = true): boolean {
    const peer = this.peers.get(peerId);
    if (!peer) return false;
    peer.muted = muted;
    this.broadcastMembers();
    return true;
  }

  /**
   * v10：服务端自己发言（房主 / 运维）。文本按宿主口径清洗后广播全房间并计入聊天史。
   */
  publishChat(text: string, name = HOST_NAME): ChatBody | null {
    const clean = sanitizeChatText(text);
    if (!clean) return null;
    this.chatCounter += 1;
    const msg: ChatBody = {
      id: 'host',
      name: sanitizeChatText(name).slice(0, CHAT_NAME_MAX) || HOST_NAME,
      text: clean,
      mid: `host:${this.chatCounter}`,
    };
    this.rememberChat(msg);
    this.broadcast(encodeChatMessage(MESSAGE_TYPE.CHAT, msg));
    return msg;
  }

  // ---------- 内部 ----------

  private handleOpen(conn: WsConnection): void {
    this.peerSeq += 1;
    const id = `peer-${this.peerSeq}`;
    this.log(`[session] 连接 ${id}（当前 ${this.peers.size + 1}）`);
    const peer: Peer = {
      id,
      name: id,
      conn,
      have: 0,
      suspendedAt: null,
      muted: false,
      synced: false,
      resyncCooldown: 0,
    };
    this.peers.set(id, peer);
    this.connPeers.set(conn, peer);
    conn.onMessage((_from, frame) => this.handleFrame(peer, frame));
    // 全量快照延迟到首个 flush 再单播：握手的 101 响应与首帧可能同包到达，
    // 在 open 事件前投递的帧存在被客户端实现丢掉的竞态（实测踩到），这里统一走拍后广播路径。
  }

  /** v10：连接断开。不立即除名，而是保留座位进入「重连中」，宽限期内可续传。 */
  private handleClose(conn: WsConnection): void {
    const peer = this.connPeers.get(conn);
    if (!peer) return; // 座位已迁给他人（或已清理）：旧连接的关闭事件不影响新座位
    this.connPeers.delete(conn);
    if (peer.suspendedAt !== null) return;
    peer.suspendedAt = this.clockMs;
    this.log(`[session] ${peer.id} 断线，保留座位 ${Math.round(this.resumeGraceMs / 1000)}s`);
    this.broadcastMembers();
  }

  private handleFrame(peer: Peer, frame: Uint8Array): void {
    const msg = decodeMessage(frame);
    if (!msg) return;
    switch (msg.type) {
      case MESSAGE_TYPE.COMMAND: {
        const cmd = decodeCommand(msg);
        if (cmd) {
          this.log(`[session] ${peer.id} 命令 ${cmd.kind}`);
          this.applyCommand(peer, cmd);
        }
        break;
      }
      case MESSAGE_TYPE.PING: {
        const nonce = decodeControl<{ nonce?: number }>(msg);
        if (nonce && typeof nonce.nonce === 'number')
          peer.conn.send(encodePingMessage(MESSAGE_TYPE.PONG, { nonce: nonce.nonce }));
        break;
      }
      case MESSAGE_TYPE.HELLO:
        this.handleHello(peer, msg);
        break;
      case MESSAGE_TYPE.RESUME:
        this.handleResume(peer, msg);
        break;
      case MESSAGE_TYPE.PROGRESS:
        this.handleProgress(peer, msg);
        break;
      case MESSAGE_TYPE.CHAT:
        this.handleChat(peer, msg);
        break;
      default:
        // 其它核心帧型（CLIENT_EDIT / POSITION 等）是浏览器联机链路专用，服务端忽略
        break;
    }
  }

  private applyCommand(peer: Peer, cmd: CommandBody): void {
    const input = this.host.input;
    switch (cmd.kind) {
      case 'input.key':
        input.setKey(cmd.code, cmd.down);
        break;
      case 'input.look':
        input.addLook(cmd.dx, cmd.dy);
        break;
      case 'input.edge':
        input.pushEdge(cmd.edge as InputEdge);
        break;
      case 'input.touch':
        input.setTouchButtons(cmd.opts);
        break;
      case 'ping':
        peer.conn.send(encodeCommandMessage(MESSAGE_TYPE.COMMAND, { kind: 'ping', nonce: cmd.nonce }));
        break;
    }
  }

  /** v10：客户端报名（昵称 + 稳定 clientId）。世界身份不符时定向拒绝该连接。 */
  private handleHello(peer: Peer, msg: { type: number; body: Uint8Array }): void {
    const body = decodeControl<{ name?: string; world?: unknown; clientId?: string }>(msg);
    if (!this.worldAccepted(peer, body?.world)) return;
    const clientId = this.readClientId(body?.clientId);
    const name = this.readName(body?.name);
    if (clientId) {
      // 同一访客重连：座位 id 沿用旧座位（成员表引用保持稳定），禁言状态一并继承
      const seat = this.claimClientId(peer, clientId);
      // 迁移成功时 claimClientId 已登记；首次报名在此登记
      if (!seat) this.clientIds.set(clientId, peer.id);
      peer.clientId = clientId;
    }
    if (name) peer.name = name;
    peer.have = 0;
    peer.suspendedAt = null;
    peer.synced = false; // 报名即按新成员接入：下拍补发全量快照
    // 与浏览器联机宿主同口径：WELCOME 给出宿主当前水位与身份，客户端据此建立基线
    peer.conn.send(encodeControl(MESSAGE_TYPE.WELCOME, WELCOME_BODY(this.editSeq, this.worldIdentity)));
    this.log(`[session] ${peer.id} 报名 ${peer.name}`);
    this.broadcastMembers();
  }

  /** v10：断线重连续传。沿用宽限期内的旧座位并按水位补发缺口；座位已过期则按新成员接入。 */
  private handleResume(peer: Peer, msg: { type: number; body: Uint8Array }): void {
    const body = decodeResume(msg);
    if (!body) return;
    if (!this.worldAccepted(peer, body.world)) return;
    const have = Math.max(0, Math.min(this.editSeq, body.have));
    const seat = this.claimClientId(peer, body.clientId);
    if (!seat) this.clientIds.set(body.clientId, peer.id);
    peer.clientId = body.clientId;
    const name = this.readName(body.name);
    if (name) peer.name = name;
    peer.have = have;
    peer.suspendedAt = null;
    // 沿用旧座位：客户端仍握着自己那份世界，不重发全量快照，只补水位之后的缺口。
    // 座位已过期（按新成员接入）：客户端可能已丢状态，补全量快照更安全。
    peer.synced = seat !== null;
    const ok = { hostSeq: this.editSeq, resumed: seat !== null, peerId: peer.id };
    peer.conn.send(encodeResumeOkMessage(MESSAGE_TYPE.RESUME_OK, ok));
    this.log(`[session] ${peer.id} 续传 ${seat ? '（沿用旧座位）' : '（新座位）'} have=${have}`);
    this.sendBackfill(peer, have);
    this.replayChatHistory(peer);
    this.broadcastMembers();
  }

  /** v10：客户端上报已应用水位。落后时按缺口补发（收敛语义：逐格最新值）。 */
  private handleProgress(peer: Peer, msg: { type: number; body: Uint8Array }): void {
    const body = decodeControl<{ have?: number }>(msg);
    const have = body?.have;
    if (typeof have !== 'number' || !Number.isInteger(have) || have < 0) return;
    const clamped = Math.min(have, this.editSeq);
    // 水位回退说明客户端丢了帧：立即按缺口补发，不受补发冷却限制
    const behind = clamped < peer.have;
    peer.have = clamped;
    if (!behind) {
      if (peer.resyncCooldown > 0) {
        peer.resyncCooldown -= 1;
        return;
      }
      this.sendBackfill(peer, peer.have);
      return;
    }
    this.sendBackfill(peer, peer.have);
  }

  /** v10：客户端聊天提交。服务端按成员表权威改写身份，并做禁言 / 限流判定。 */
  private handleChat(peer: Peer, msg: { type: number; body: Uint8Array }): void {
    const chat = decodeChat(msg);
    if (!chat) return;
    if (peer.muted) {
      this.droppedChat += 1;
      return;
    }
    const last = this.lastChatAt.get(peer.id);
    if (last !== undefined && this.clockMs - last < this.chatMinIntervalMs) {
      this.droppedChat += 1;
      return;
    }
    this.lastChatAt.set(peer.id, this.clockMs);
    this.chatCounter += 1;
    const mid = chat.mid && chat.mid.length <= CHAT_MID_MAX ? chat.mid : `${peer.id}:${this.chatCounter}`;
    // 身份由服务端权威改写：客户端自报的 id / name 一律作废
    const out: ChatBody = { id: peer.id, name: peer.name, text: chat.text, mid };
    this.rememberChat(out);
    this.broadcast(encodeChatMessage(MESSAGE_TYPE.CHAT, out));
  }

  /** 读客户端稳定标识（长度受限；非法返回 undefined） */
  private readClientId(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) return undefined;
    return raw;
  }

  /** 读客户端昵称（清洗 + 截断；空串返回 undefined） */
  private readName(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const clean = sanitizeChatText(raw).slice(0, CHAT_NAME_MAX);
    return clean.length > 0 ? clean : undefined;
  }

  /** 世界身份校验：字段损坏或与本机不符时定向拒绝该连接（只拒这一方） */
  private worldAccepted(peer: Peer, remote: unknown): boolean {
    const parsed = parseRemoteIdentity(remote);
    if (parsed === null) {
      this.log(`[session] ${peer.id} 世界信息损坏，已拒绝`);
      this.rejectPeer(peer);
      return false;
    }
    if (parsed === undefined) return true; // 旧对端未提供：按旧版兼容放行
    if (this.worldIdentity && !sameWorldIdentity(this.worldIdentity, parsed)) {
      this.log(`[session] ${peer.id} 世界身份不一致，已拒绝`);
      this.rejectPeer(peer);
      return false;
    }
    return true;
  }

  /** 定向拒绝一条连接：先送 BYE，再移出名单并关链路（被拒者不应出现在成员表） */
  private rejectPeer(peer: Peer): void {
    peer.conn.send(encodeMessage(MESSAGE_TYPE.BYE));
    this.removeSeat(peer);
    try {
      peer.conn.close();
    } catch {
      /* 忽略收尾竞争 */
    }
  }

  /**
   * v10：把同一 clientId 的身份交给当前连接。旧座位仍在宽限期内则沿用其座位 id
   * 与禁言状态；旧座位已过期则清理并按新成员接入。返回被沿用的旧座位（null = 新座位）。
   */
  private claimClientId(peer: Peer, clientId: string): Peer | null {
    const seatId = this.clientIds.get(clientId);
    if (!seatId) return null;
    const seat = this.peers.get(seatId);
    if (!seat || seat === peer) return null;
    if (seat.suspendedAt !== null && this.clockMs - seat.suspendedAt >= this.resumeGraceMs) {
      this.removeSeat(seat);
      return null;
    }
    const oldKey = peer.id;
    const oldConn = seat.conn;
    const wasOnline = seat.suspendedAt === null;
    peer.id = seat.id; // 座位 id 沿用：成员表引用在重连前后保持稳定
    peer.muted = seat.muted;
    peer.clientId = clientId;
    // 三处都要改：新连接自己的临时键、旧座位的键、重新登记沿用后的键
    this.peers.delete(oldKey);
    this.peers.delete(seat.id);
    this.peers.set(peer.id, peer);
    this.clientIds.set(clientId, peer.id);
    this.connPeers.delete(oldConn);
    if (wasOnline) {
      // 旧连接仍在用同一 clientId：关掉它，身份只保留一份
      try {
        oldConn.close();
      } catch {
        /* 忽略收尾竞争 */
      }
    }
    return seat;
  }

  /** 移除座位（宽限期到期或过期清理） */
  private removeSeat(peer: Peer): void {
    this.peers.delete(peer.id);
    this.lastChatAt.delete(peer.id);
    if (peer.clientId && this.clientIds.get(peer.clientId) === peer.id) this.clientIds.delete(peer.clientId);
    this.connPeers.delete(peer.conn);
  }

  /** v10：宽限期到期的座位真正除名 */
  private expireSeats(): void {
    let changed = false;
    for (const peer of [...this.peers.values()]) {
      if (peer.suspendedAt === null) continue;
      if (this.clockMs - peer.suspendedAt < this.resumeGraceMs) continue;
      this.removeSeat(peer);
      changed = true;
    }
    if (changed) this.broadcastMembers();
  }

  /** v10：记住一条编辑（近窗 + 逐格压缩），供水位补发与重连续传收敛世界 */
  private rememberEdit(edit: NetEdit): void {
    this.editWindow.push(edit);
    while (this.editWindow.length > HISTORY_WINDOW) {
      const old = this.editWindow.shift();
      if (!old) break;
      // 后压入的覆盖先压入的：Map 里留下的就是这一格的最终态
      if (this.compacted.size < COMPACT_CELL_LIMIT) this.compacted.set(old.k, old);
    }
  }

  /**
   * v10：收集水位之后的缺口（收敛语义：每格只取最新一条，按 seq 升序）。
   * 与浏览器联机宿主同口径：重同步关心「世界是否收敛」，不重放中间过程。
   */
  private collectMissing(have: number): NetEdit[] {
    const latest = new Map<string, NetEdit>();
    for (const e of this.editWindow) latest.set(e.k, e);
    for (const [k, e] of this.compacted) if (!latest.has(k)) latest.set(k, e);
    const out: NetEdit[] = [];
    for (const e of latest.values()) if (e.seq > have) out.push(e);
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  /** v10：向指定连接补发水位之后的缺口（重连 / 落后自愈共用） */
  private sendBackfill(peer: Peer, have: number): void {
    if (have >= this.editSeq) return;
    const missing = this.collectMissing(have);
    if (missing.length === 0) return;
    peer.conn.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, missing));
    peer.resyncCooldown = RESYNC_RETRY_HEARTBEATS;
  }

  /** v10：记住一条聊天史（环状裁剪） */
  private rememberChat(msg: ChatBody): void {
    this.chatHistory.push(msg);
    if (this.chatHistory.length > this.chatHistoryLimit) {
      this.chatHistory.splice(0, this.chatHistory.length - this.chatHistoryLimit);
    }
  }

  /** v10：把聊天史定向回放给新加入 / 重连的连接（接收端按 mid 去重） */
  private replayChatHistory(peer: Peer): void {
    for (const msg of this.chatHistory) {
      peer.conn.send(encodeChatMessage(MESSAGE_TYPE.CHAT, msg));
    }
  }

  /** 给新连接补全量快照（幂等，每个座位只在首拍发一次） */
  private syncNewPeers(): void {
    for (const peer of [...this.peers.values()]) {
      if (peer.synced || peer.conn.state().connection !== 'connected') continue;
      peer.conn.send(encodeControl(MESSAGE_TYPE.FULL_SNAPSHOT, collectFullSnapshot(this.host, this.memberList)));
      peer.synced = true;
    }
  }

  private flushMoves(): void {
    const records: EntityMoveRecord[] = [];
    for (const e of this.host.entities.entities) {
      const prev = this.lastPositions.get(e.netId);
      const pos = { x: round3(e.pos.x), y: round3(e.pos.y), z: round3(e.pos.z) };
      const yaw = round3(e.yaw);
      if (
        prev &&
        Math.abs(prev.x - pos.x) < MOVE_POS_EPS &&
        Math.abs(prev.y - pos.y) < MOVE_POS_EPS &&
        Math.abs(prev.z - pos.z) < MOVE_POS_EPS &&
        Math.abs(prev.yaw - yaw) < MOVE_YAW_EPS
      ) {
        continue;
      }
      records.push({ netId: e.netId, ...pos, yaw });
      this.lastPositions.set(e.netId, { ...pos, yaw });
    }
    if (records.length > 0) {
      const frame = encodeEntityMove(records);
      if (frame) this.broadcast(frame);
    }
  }

  private flushFullEntities(): void {
    const all: EntitySpawnEvent[] = this.host.entities.entities.map((e) => ({
      kind: ENTITY_KIND.MOB,
      netId: e.netId,
      typeId: e.type.id,
      x: round3(e.pos.x),
      y: round3(e.pos.y),
      z: round3(e.pos.z),
      yaw: round3(e.yaw),
      baby: false,
    }));
    if (all.length > 0) this.broadcastSpawns(all);
  }

  private broadcastSpawns(events: readonly EntitySpawnEvent[]): void {
    const frame = encodeEntitySpawnBatch(events);
    if (!frame) return;
    for (const e of events) this.lastPositions.set(e.netId, { x: e.x, y: e.y, z: e.z, yaw: e.yaw });
    this.broadcast(frame);
  }

  private broadcastState(): void {
    const snap: ServerSnapshot = collectSnapshot(this.host, Math.floor(this.host.elapsed.value));
    this.broadcast(encodeControl(MESSAGE_TYPE.STATE, snap));
  }

  private broadcastMembers(): void {
    this.broadcast(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
  }

  private broadcast(frame: Uint8Array): void {
    for (const peer of [...this.peers.values()]) {
      // 广播时顺带清理已断开的对端：避免死连接累积，也不再向已关 socket 写入
      if (peer.conn.state().connection !== 'connected') {
        if (peer.suspendedAt === null) {
          peer.suspendedAt = this.clockMs;
          this.connPeers.delete(peer.conn);
        }
        continue;
      }
      peer.conn.send(frame);
    }
  }
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
