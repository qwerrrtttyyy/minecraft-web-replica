/**
 * CLI 服务端的权威会话层（P1）。
 *
 * 拓扑：服务端是世界唯一权威（编辑序号 / 生物结算 / 伤害都在宿主），前端只做表现与输入。
 * 帧层完全复用联机协议（`services/replay/protocol.ts` v9 信封）与既有编码器：
 *  - `FULL_SNAPSHOT`(29) join 单播：palette + 全量 edits + 实体表 + 玩家 / 历法 / 天气
 *  - `EDIT`(3)            增量：本拍世界编辑（seq 由服务端分配，与联机宿主同一语义）
 *  - `ENTITY_SPAWN_BATCH`(25) / `ENTITY_DESPAWN_BATCH`(26) / `ENTITY_MOVE`(14)
 *  - `STATE`(30)          低频运行状态（节流）
 *  - `MEMBERS`(8)         在线名单（节流）
 *  - `COMMAND`(28)        上行：输入注入（键盘 / 视角 / 边沿 / 触控）+ ping
 *
 * 确定性：seq 只由本模块顺序分配；实体增量只做「变化检测」，不含随机量。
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
  type CommandBody,
  decodeCommand,
  decodeControl,
  decodeMessage,
  encodeCommandMessage,
  encodeControl,
  encodeEditsMessage,
  encodeMembersMessage,
  encodePingMessage,
  MESSAGE_TYPE,
} from '../../services/replay/protocol';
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

export interface ServerSessionOptions {
  host: GameHost;
  port: number;
  hostname?: string;
  maxConnections?: number;
  /** 诊断日志（--verbose 时打印连接 / 命令事件） */
  log?: (line: string) => void;
}

interface Peer {
  id: string;
  name: string;
  conn: WsConnection;
  /** 是否已发送过 join 全量快照（延迟到首个 flush，避开 open 事件竞态） */
  synced: boolean;
}

export class ServerSession {
  private readonly host: GameHost;
  /** 请求端口（0 = 系统分配）；实际端口读 `get port()` */
  private readonly requestedPort: number;
  private readonly hostname: string;
  private readonly maxConnections: number;
  private readonly log: (line: string) => void;
  private ws: WsServer | null = null;
  private peers = new Map<string, Peer>();
  private peerSeq = 0;
  private editSeq = 0;
  private pendingEdits: NetEdit[] = [];
  private spawnQueue: EntitySpawnEvent[] = [];
  private despawnQueue: EntityDespawnEvent[] = [];
  private lastPositions = new Map<string, EntityPos & { yaw: number }>();
  private moveClock = 0;
  private stateClock = 0;
  private membersClock = 0;
  private fullSyncClock = 0;
  private closed = false;
  private boundPort: number | null = null;

  constructor(opts: ServerSessionOptions) {
    this.host = opts.host;
    this.requestedPort = opts.port;
    this.hostname = opts.hostname ?? '127.0.0.1';
    this.maxConnections = opts.maxConnections ?? 8;
    this.log = opts.log ?? (() => {});
  }

  async start(): Promise<void> {
    // 服务模式下世界编辑要进广播管线（与联机宿主同一挂载点）
    this.host.world.editHook = (k, id, source) => {
      this.editSeq += 1;
      this.pendingEdits.push({ seq: this.editSeq, k, id, source });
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
      onClose: () => this.reapPeers(),
    });
    this.ws = started.server;
    this.boundPort = started.port;
    // 命令通道就绪后才允许按键输入（与真实 Input 的 enabled 语义一致）
    this.host.input.enabled = true;
  }

  /** 每拍在 host.step 之后调用：把本拍增量与节流状态推给所有前端 */
  flush(dt: number): void {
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
  }

  get connections(): number {
    return this.peers.size;
  }

  /** 实际监听端口（port 传 0 时为系统分配值）；未启动为 null */
  get port(): number | null {
    return this.boundPort;
  }

  // ---------- 内部 ----------

  private handleOpen(conn: WsConnection): void {
    this.peerSeq += 1;
    const id = `peer-${this.peerSeq}`;
    this.log(`[session] 连接 ${id}（当前 ${this.peers.size + 1}）`);
    const peer: Peer = { id, name: id, conn, synced: false };
    this.peers.set(id, peer);
    conn.onMessage((_from, frame) => this.handleFrame(peer, frame));
    // 全量快照延迟到首个 flush 再单播：握手的 101 响应与首帧可能同包到达，
    // 在 open 事件前投递的帧存在被客户端实现丢掉的竞态（实测踩到），这里统一走拍后广播路径。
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
      default:
        // 其它核心帧型（HELLO / PROGRESS 等）是浏览器联机链路专用，服务端忽略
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

  /** 给新连接补全量快照（幂等，每个 peer 只在首拍发一次） */
  private syncNewPeers(): void {
    for (const peer of this.peers.values()) {
      if (peer.synced || peer.conn.state().connection !== 'connected') continue;
      peer.conn.send(encodeControl(MESSAGE_TYPE.FULL_SNAPSHOT, collectFullSnapshot(this.host, this.memberList())));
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
    this.broadcast(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList()));
  }

  private memberList(): { id: string; name: string }[] {
    return [...this.peers.values()].map((p) => ({ id: p.id, name: p.name }));
  }

  private broadcast(frame: Uint8Array): void {
    for (const [id, peer] of [...this.peers]) {
      // 广播时顺带清理已断开的对端：避免死连接累积，也不再向已关 socket 写入
      if (peer.conn.state().connection !== 'connected') {
        this.peers.delete(id);
        continue;
      }
      peer.conn.send(frame);
    }
  }

  /** 连接关闭后清掉长期引用（WsConnection 自身已失效，这里只维护名单） */
  private reapPeers(): void {
    for (const [id, peer] of [...this.peers]) {
      if (peer.conn.state().connection === 'closed') this.peers.delete(id);
    }
  }
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
