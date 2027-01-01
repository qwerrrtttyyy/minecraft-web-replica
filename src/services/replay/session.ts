/**
 * 联机会话状态机（v1.6.0-beta.3 M2，纯逻辑 + 可注入传输）。
 *
 * 角色：
 *  - **宿主**：唯一编辑权威。本机改动经 `publish()` 分配 seq 并广播；guest 的 `HELLO`
 *    换来 `WELCOME`（当前 seq 水位）。
 *  - **访客**：发送 `HELLO`，收到 `EDIT` 后交给 `EditLog.applyRemote()` 回放；
 *    每 500ms（由 MultiplayerLink 驱动）发 `PROGRESS` 上报自己应用到第几条。
 *
 * 位置同步（v1.7.1-alpha.1 PR-2）：高频、低价值，独立成帧不进编辑史。
 * 访客上报 `CLIENT_POSITION` → 宿主解码、通知渲染面、并把同一 body 重封为
 * `POSITION` 广播全房间；宿主自身采样走 `publishPosition()` 直接广播。
 *
 * **丢包自愈**：宿主只在 `seq > 访客上报值` 时补发缺口，追平后零额外流量。
 * 早期「加入即全量 SNAPSHOT」的做法已移除——历史编辑现在按同样的增量通道补齐。
 * 为了防止内存随游戏时长无界增长，宿主把编辑史压成两层（见 `HISTORY_WINDOW`）：
 * 最近一段保留原始顺序（小缺口直接补），更早的只留「每格最后一次写入」（重同步用）。
 * 因为不同格的编辑可交换、同格只需最后一次，压缩后的重同步仍然收敛到同一世界。
 *
 * 明确不做（留待后续里程碑）：断线重连续传、玩家位置与实体同步、冲突解决。
 */
import { type BlockId, type EditSource, parseBlockKey, WORLD_HEIGHT } from '../../core/types';
import { MAX_BLOCK_ID } from '../../world/blocks';
import { isPlanetSize, type WorldDescriptor } from '../../world/planet';
import { EditLog, type NetEdit } from './editLog';
import {
  decodeEntityDespawn,
  decodeEntityDespawnBatch,
  decodeEntityMove,
  decodeEntitySpawn,
  decodeEntitySpawnBatch,
  type EntityNetEvent,
} from './entitySync';
import type { OutboundClass } from './outboundBudget';
import { decodePositionsMessage, encodePositionsMessage, type NetPosition } from './position';
import {
  type AttackIntentBody,
  type ChatBody,
  type DamageBody,
  decodeAttackIntent,
  decodeChat,
  decodeControl,
  decodeDamage,
  decodeEditsMessage,
  decodeEntityHurt,
  decodeKick,
  decodeMembersMessage,
  decodeMessage,
  decodePickupGranted,
  decodePickupIntent,
  decodePing,
  decodePlayerDeath,
  decodePlayerState,
  decodeResume,
  decodeResumeOk,
  type EntityHurtBody,
  encodeAttackIntentMessage,
  encodeChatMessage,
  encodeControl,
  encodeDamageMessage,
  encodeEditsMessage,
  encodeEntityHurtMessage,
  encodeKickMessage,
  encodeMembersMessage,
  encodeMessage,
  encodePendingEditsMessage,
  encodePickupGrantedMessage,
  encodePickupIntentMessage,
  encodePingMessage,
  encodePlayerDeathMessage,
  encodePlayerStateMessage,
  encodeResumeMessage,
  encodeResumeOkMessage,
  HELLO_BODY,
  MESSAGE_TYPE,
  type PickupGrantedBody,
  type PickupIntentBody,
  type PlayerDeathBody,
  type PlayerStateBody,
  PROGRESS_BODY,
  type ResumeBody,
  type ResumeOkBody,
  type RoomMember,
  sanitizeChatText,
  WELCOME_BODY,
  type WorldIdentity,
} from './protocol';
import type { NetTransport } from './transport';

/** 握手所需的最小世界身份面；宿主可只提供这一部分。 */
export interface SessionWorldIdentity {
  generator?: { readonly seed?: number } | undefined;
  planet?: { readonly descriptor: WorldDescriptor } | undefined;
}

/** 会话需要的世界写入面（`World` 天然满足）；generator / planet 仅用于握手身份。 */
export interface SessionWorld extends SessionWorldIdentity {
  applyRemoteEdit(k: string, id: BlockId, opts?: { persist?: boolean }): boolean;
}

/** 从世界运行时提取身份；缺少 seed 的旧测试存根不发送，缺少 planet 时按 infinite 处理。 */
function identityOf(world: SessionWorldIdentity | undefined): WorldIdentity | undefined {
  const seed = world?.generator?.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return undefined;
  const descriptor = world?.planet?.descriptor ?? { type: 'infinite' as const };
  if (descriptor.type === 'infinite') return { seed, type: 'infinite' };
  if (descriptor.type === 'planet' && isPlanetSize(descriptor.size)) {
    return { seed, type: 'planet', size: descriptor.size };
  }
  return undefined;
}

/** 远端字段存在时严格解析；undefined 表示旧对端未提供，null 表示字段损坏。 */
function parseRemoteIdentity(value: unknown): WorldIdentity | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const w = value as Record<string, unknown>;
  if (typeof w.seed !== 'number' || !Number.isFinite(w.seed)) return null;
  if (w.type === 'infinite') return { seed: w.seed, type: 'infinite' };
  if (w.type === 'planet' && typeof w.size === 'number' && isPlanetSize(w.size)) {
    return { seed: w.seed, type: 'planet', size: w.size };
  }
  return null;
}

function sameWorldIdentity(a: WorldIdentity, b: WorldIdentity): boolean {
  return a.seed === b.seed && a.type === b.type && (a.type === 'infinite' || a.size === b.size);
}

function identityText(w: WorldIdentity | undefined | null): string {
  if (!w) return '未知';
  return w.type === 'planet' ? `planet:${w.size}@${w.seed}` : `infinite@${w.seed}`;
}

const GUEST_NAME = 'guest';

/**
 * 宿主编辑史的「近窗」大小：窗内保留原始顺序，供小缺口直接补发；
 * 溢出部分压成逐格最新值。取 2000 是帧长与补发频率的折中（约几 KB/帧）。
 */
const HISTORY_WINDOW = 2000;
/** 逐格压缩表上限：防住“超大地图 + 超长时间”下的内存长尾 */
const COMPACT_CELL_LIMIT = 200_000;
/** 补发帧可能丢失：连续多少个心跳未收到进度推进就重发同一批 */
const RESYNC_RETRY_HEARTBEATS = 2;
/** 房间默认人数上限（含宿主不计入在线名单，仅计访客） */
export const DEFAULT_ROOM_CAPACITY = 8;
/** v10：断线保留座位的默认宽限期（毫秒）；期内重连按原座位续传 */
export const DEFAULT_RESUME_GRACE_MS = 30_000;
/** v10：宿主判定对端失联的超时（毫秒）；正常 1s 一次 PING 应答 */
export const DEFAULT_PEER_TIMEOUT_MS = 15_000;
/** v10：单个访客聊天的默认最小间隔（毫秒），用于防刷屏 */
export const DEFAULT_CHAT_MIN_INTERVAL_MS = 150;
/** 宿主自己的聊天发送者名称（可被 hostName 覆盖） */
export const HOST_NAME = '宿主';
/** v10：宿主保留的聊天史条数（加入 / 续传时回放给新成员） */
export const DEFAULT_CHAT_HISTORY_LIMIT = 50;

/**
 * 慢 peer 阈值（PR-4）：编辑水位落后宿主超过这个值就认定它消费不过来，
 * 只给它发关键帧（表现层全部降级）。取 240 是「明显落后」而非瞬时抖动——
 * 正常 500ms 心跳 + 补发下几乎不会命中。
 */
export const SLOW_LAG_EDITS = 240;

/** 分类出站发送器：由宿主传输聚合器实现（广播或定向）；未注入时退回普通 send/sendTo */
export type OutboundSender = (data: Uint8Array, cls: OutboundClass, peerId?: string) => void;

export interface HostSessionOptions {
  readonly transport: NetTransport;
  /** 房间可容纳的访客上限（默认 8）；满房后新 HELLO 会被拒收 */
  readonly capacity?: number;
  /** 本端标识，写入 POSITION 帧的 id（默认 'host'） */
  readonly selfId?: string;
  /**
   * 访客位置上报出口（宿主渲染远端玩家用）。
   * 回调只做「记录」，不写世界、不参与 seq——位置不是权威状态。
   */
  readonly onPeerPosition?: (peerId: string, pos: NetPosition) => void;
  /**
   * 把（访客提交的）新编辑写进宿主自己的世界。
   * 实现必须不触发外发钩子——广播由 `commitRemote()` 显式做，否则会二次回环。
   */
  readonly applyLocal?: (k: string, id: BlockId, source: EditSource) => void;
  /**
   * 分类出站出口（PR-4）：位置 / 实体增量 / 历史补发经它发送，由传输层做预算与慢 peer 降级。
   * 未注入时这些帧退回普通广播（旧行为不变）。
   */
  readonly sendOut?: OutboundSender;
  /**
   * 收件人解析（M2 兴趣域）：给定位置，返回该向哪些在线 peer 发送。
   * 返回空数组表示不发；未注入时保持全房间广播（旧行为不变）。
   * 装配侧按各 peer 最近已知位置做水平面 AOI 过滤；位置未知的成员默认保留。
   */
  readonly positionRecipients?: (pos: NetPosition) => readonly string[];
  /** 宿主世界身份：可选；提供 generator.seed / planet.descriptor 时参与握手校验。 */
  readonly world?: SessionWorldIdentity;
  /**
   * 未知类型帧出口（v3 PR-2）：核心不认识的 type 交给网络扩展点分发，
   * 自定义消息由此进入插件订阅者。未注入时静默忽略（保持既有行为）。
   */
  readonly onUnknownType?: (from: string, type: number, body: Uint8Array) => void;
  /**
   * 玩家状态出口（v5）：访客上报的 PLAYER_STATE 到达时调用（已解包，id 取帧内 id，缺失则用 from）。
   * 宿主据此维护各 peer 的权威状态表。
   */
  readonly onPeerState?: (peerId: string, state: PlayerStateBody) => void;
  /**
   * 攻击意图出口（v6）：访客上报 ATTACK_INTENT 时调用（from = 提交者）。
   * 宿主据此在本地做权威近战结算，结果经 ENTITY_HURT / DAMAGE 广播。
   */
  readonly onAttackIntent?: (from: string, intent: AttackIntentBody) => void;
  /** 拾取意图出口（v6）：访客上报 PICKUP_INTENT 时调用；宿主复核后移除并广播 PICKUP_GRANTED */
  readonly onPickupIntent?: (from: string, body: PickupIntentBody) => void;
  /** 死亡宣告出口（v6）：访客本地死亡后通知宿主，由宿主权威回播 PLAYER_DEATH */
  readonly onDeathNotice?: (from: string) => void;
  /** 时延应答出口（v7）：收到对应 PONG 时调用（from = 应答方） */
  readonly onPong?: (from: string, nonce: number) => void;
  /** 踢出出口（v9）：被宿主移出时调用（reason 来自帧体） */
  readonly onKicked?: (reason: string) => void;
  /** v10：宿主自身昵称（聊天 / 成员展示）；默认 `宿主` */
  readonly hostName?: string;
  /** v10：断线保留座位的宽限期（毫秒）；默认 30s */
  readonly resumeGraceMs?: number;
  /** v10：对端失联判定超时（毫秒）；默认 15s */
  readonly peerTimeoutMs?: number;
  /** v10：单个访客聊天的防刷屏最小间隔（毫秒）；默认 150ms */
  readonly chatMinIntervalMs?: number;
  /** v10：宿主保留并回放的聊天史条数；默认 50 */
  readonly chatHistoryLimit?: number;
  /** v10：注入时钟（毫秒）；单测可传假时钟验证宽限期与限流 */
  readonly now?: () => number;
  /** v10：宿主把访客聊天重写为权威身份后广播时回调（供链路记录聊天史） */
  readonly onChat?: (msg: ChatBody) => void;
  /**
   * v10：同一 clientId 从新 peerId 续传时，座位键从旧 id 迁移到新 id 时回调。
   * 链路据此把远端位置 / 状态 / RTT 表一起改名，避免出现两条身份。
   */
  readonly onPeerMigrated?: (oldPeerId: string, newPeerId: string) => void;
}

export class HostSession {
  private readonly log = new EditLog();
  /** 近窗：保留原始顺序，供小缺口补发 */
  private readonly windowEdits: NetEdit[] = [];
  /** 压缩表：更早的编辑只留「每格最后一次写入」，供落后很多的访客重建状态 */
  private readonly compacted = new Map<string, NetEdit>();
  /**
   * 各访客上报的已应用水位：只有 `seq > reported[peer]` 的编辑才需要向该 peer 补发。
   * 多访客下彼此独立——A 卡顿不能拖累 B 的补发。
   */
  private readonly reported = new Map<string, number>();
  /** 补发冷却：防止每个心跳都向同一 peer 重发同一批，又保证丢帧后能重试 */
  private readonly resyncCooldown = new Map<string, number>();
  /** 在线成员名单（peerId -> 昵称），随 HELLO 增减并向全房间广播 */
  private readonly members = new Map<string, string>();
  private readonly capacity: number;
  private rejectedFrames = 0;
  private warnedAboutRejection = false;
  private readonly transport: NetTransport;
  private readonly applyLocal: HostSessionOptions['applyLocal'];
  private readonly selfId: string;
  private readonly onPeerPosition: HostSessionOptions['onPeerPosition'];
  private readonly sendOut: OutboundSender | undefined;
  private readonly positionRecipients: HostSessionOptions['positionRecipients'];
  private readonly worldIdentity: WorldIdentity | undefined;
  private readonly onUnknownType: HostSessionOptions['onUnknownType'];
  private readonly onPeerState: HostSessionOptions['onPeerState'];
  private readonly onAttackIntent: HostSessionOptions['onAttackIntent'];
  private readonly onPickupIntent: HostSessionOptions['onPickupIntent'];
  private readonly onDeathNotice: HostSessionOptions['onDeathNotice'];
  private readonly onPong: HostSessionOptions['onPong'];
  /** v10：断线座位（peerId -> 断线时刻）与稳定 clientId 映射 */
  private readonly disconnectedAt = new Map<string, number>();
  private readonly clientIds = new Map<string, string>();
  /** v10：最近一次收到任意帧的时刻（失联判定） */
  private readonly lastHeard = new Map<string, number>();
  /** v10：热路径优化——逐帧只记录递增帧号，泵采样时再换算 lastHeard，避免每帧读时钟 */
  private frameSeq = 0;
  private readonly lastFrameSeen = new Map<string, number>();
  private readonly lastHeardFrame = new Map<string, number>();
  /** v10：每个 peer 上次被接受的聊天时刻（限流） */
  private readonly lastChatAt = new Map<string, number>();
  /** v10：聊天史环（最近 N 条）与禁言集合 */
  private readonly chatHistory: ChatBody[] = [];
  private readonly mutedPeers = new Set<string>();
  private readonly hostName: string;
  private readonly resumeGraceMs: number;
  private readonly peerTimeoutMs: number;
  private readonly chatMinIntervalMs: number;
  private readonly chatHistoryLimit: number;
  private readonly clock: () => number;
  private readonly onChat: HostSessionOptions['onChat'];
  private readonly onPeerMigrated: HostSessionOptions['onPeerMigrated'];
  private chatCounter = 0;
  private droppedChat = 0;
  private closed = false;

  constructor(opts: HostSessionOptions) {
    this.transport = opts.transport;
    this.applyLocal = opts.applyLocal;
    this.selfId = opts.selfId ?? 'host';
    this.onPeerPosition = opts.onPeerPosition;
    this.sendOut = opts.sendOut;
    this.positionRecipients = opts.positionRecipients;
    this.onUnknownType = opts.onUnknownType;
    this.onPeerState = opts.onPeerState;
    this.onAttackIntent = opts.onAttackIntent;
    this.onPickupIntent = opts.onPickupIntent;
    this.onDeathNotice = opts.onDeathNotice;
    this.onPong = opts.onPong;
    this.hostName = opts.hostName ?? HOST_NAME;
    this.resumeGraceMs = opts.resumeGraceMs ?? DEFAULT_RESUME_GRACE_MS;
    this.peerTimeoutMs = opts.peerTimeoutMs ?? DEFAULT_PEER_TIMEOUT_MS;
    this.chatMinIntervalMs = opts.chatMinIntervalMs ?? DEFAULT_CHAT_MIN_INTERVAL_MS;
    this.chatHistoryLimit = opts.chatHistoryLimit ?? DEFAULT_CHAT_HISTORY_LIMIT;
    this.clock = opts.now ?? (() => performance.now());
    this.onChat = opts.onChat;
    this.onPeerMigrated = opts.onPeerMigrated;
    this.capacity = opts.capacity ?? DEFAULT_ROOM_CAPACITY;
    this.worldIdentity = identityOf(opts.world);
    opts.transport.onMessage((from, data) => this.onMessage(from, data));
  }

  /** 分类发送：注入时走预算通道，否则退回广播（兼容回环测试与旧装配） */
  private out(data: Uint8Array, cls: OutboundClass, peerId?: string): void {
    if (this.sendOut) this.sendOut(data, cls, peerId);
    else if (peerId !== undefined && this.transport.sendTo) this.transport.sendTo(peerId, data);
    else this.transport.send(data);
  }

  /** 本机位置出口：采样器驱动，广播一条 POSITION（id 为本端标识） */
  publishPosition(pos: Omit<NetPosition, 'id'>): void {
    if (this.closed) return;
    const full: NetPosition = { ...pos, id: this.selfId };
    const frame = encodePositionsMessage(MESSAGE_TYPE.POSITION, [full]);
    if (!frame) return;
    if (this.positionRecipients) this.sendToTargets(frame, [this.positionRecipients(full)]);
    else this.out(frame, 'position');
  }

  /**
   * 定向 / 广播二选一的位置投递：
   *  - 覆盖全体成员时走一次广播（省掉逐 peer 重复帧头）；
   *  - 部分覆盖时优先分类出口（预算与慢 peer 降级生效），否则退回 sendTo 逐条；
   *  - 既无分类出口又无定向能力的传输：**不发送**。宁可丢一帧表现层，
   *    也不能把域外成员裁出来的位置又整播回去（那等于绕过 AOI 契约）。
   *    生产链路（linkup）恒注入 sendOut，不会走到这里。
   */
  private sendToTargets(frame: Uint8Array, targetSets: readonly (readonly string[])[]): void {
    const all = new Set<string>(this.members.keys());
    // 还没有任何成员登记（例如刚开房、访客尚未 HELLO）：无从判断子集，
    // 退回整播，保持「空房间也照发」的旧行为。
    if (all.size === 0) {
      this.out(frame, 'position');
      return;
    }
    const merged = new Set<string>();
    for (const set of targetSets) for (const id of set) if (all.has(id)) merged.add(id);
    if (merged.size === 0) return;
    if (merged.size === all.size && all.size > 0) {
      this.out(frame, 'position');
      return;
    }
    if (this.sendOut) {
      for (const id of merged) this.sendOut(frame, 'position', id);
      return;
    }
    if (this.transport.sendTo) {
      for (const id of merged) this.transport.sendTo(id, frame);
      return;
    }
    // 无法定向：丢弃本次投递（见方法注释）
  }

  /** 本机主动改动出口：分配 seq → 记录 → 广播（对应 World.editHook） */
  publish(k: string, id: BlockId, source: EditSource): void {
    if (this.closed) return;
    const edit = this.remember(this.log.pushLocal(k, id, source));
    this.transport.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, [edit]));
  }

  /** 入窗 + 溢出压缩；返回的编辑本身仍用于广播 */
  private remember(edit: NetEdit): NetEdit {
    this.windowEdits.push(edit);
    while (this.windowEdits.length > HISTORY_WINDOW) {
      const old = this.windowEdits.shift();
      if (!old) break;
      // 后压入的覆盖先压入的：Map 里留下的就是这一格的最终态
      if (this.compacted.size < COMPACT_CELL_LIMIT) this.compacted.set(old.k, old);
    }
    return edit;
  }

  /** 当前 seq 水位，给 UI / 测试看 */
  get head(): number {
    return this.log.head;
  }

  /** 内存占用量级（近窗 + 压缩表条目数），给 UI / 测试看 */
  get bufferedEdits(): number {
    return this.windowEdits.length + this.compacted.size;
  }

  /**
   * 慢 peer 判定（PR-4）：编辑水位落后宿主超过 `SLOW_LAG_EDITS` 的对端只收关键帧。
   * 传输聚合器读它做降级；判定只看水位差，不做时间平滑（补发机制本身已抗抖动）。
   * 注意：新加入者 reported=0，房间编辑数超阈值即被判慢——定向补发（resync）在
   * HostTransport.sendOutTo 里豁免此判定，否则它永远追不上水位（死锁）。
   */
  slowPeers(): Set<string> {
    const out = new Set<string>();
    for (const [peerId, reported] of this.reported) {
      if (this.log.head - reported > SLOW_LAG_EDITS) out.add(peerId);
    }
    return out;
  }

  /** 被丢弃的坏帧计数（含协议版本不符） */
  get rejected(): number {
    return this.rejectedFrames;
  }

  /** 在线成员快照（不含宿主）；v10 起带 connected 标记断线保留的座位 */
  get memberList(): RoomMember[] {
    return [...this.members.entries()].map(([id, name]) => ({
      id,
      name,
      connected: !this.disconnectedAt.has(id),
      ...(this.mutedPeers.has(id) ? { muted: true } : {}),
    }));
  }

  /** v10：宿主保留的聊天史快照（最近 N 条，按时间顺序） */
  get chatLog(): readonly ChatBody[] {
    return this.chatHistory;
  }

  /** v10：某成员当前是否被禁言 */
  isMuted(peerId: string): boolean {
    return this.mutedPeers.has(peerId);
  }

  /**
   * v10：房主禁言 / 解除禁言。被禁言访客的 CHAT 帧会被宿主静默丢弃并计数；
   * 立即广播成员快照让全房间看到禁言标记。非成员返回 false。
   */
  setMuted(peerId: string, muted = true): boolean {
    if (!this.members.has(peerId)) return false;
    if (muted) this.mutedPeers.add(peerId);
    else this.mutedPeers.delete(peerId);
    if (!this.closed) this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
    return true;
  }

  /** v10：记住一条聊天史（环状裁剪） */
  private rememberChat(msg: ChatBody): void {
    this.chatHistory.push(msg);
    if (this.chatHistory.length > this.chatHistoryLimit) {
      this.chatHistory.splice(0, this.chatHistory.length - this.chatHistoryLimit);
    }
  }

  /** v10：把聊天史定向回放给新加入 / 重连的访客（按 mid 去重由接收端负责） */
  private replayChatHistory(peerId: string): void {
    if (this.chatHistory.length === 0) return;
    for (const msg of this.chatHistory) {
      const frame = encodeChatMessage(MESSAGE_TYPE.CHAT, msg);
      if (this.transport.sendTo) this.transport.sendTo(peerId, frame);
      else this.transport.send(frame);
    }
  }

  /** v10：被限流丢弃的访客聊天计数 */
  get droppedChatCount(): number {
    return this.droppedChat;
  }

  /** v10：当前保留中的断线座位（重连中成员） */
  get reconnectingPeers(): string[] {
    return [...this.disconnectedAt.keys()];
  }

  /**
   * 关闭会话。`roomClosed=true` 向全房间广播 ROOM_CLOSED（房主主动关房），
   * 否则沿用 BYE（兼容旧版单访客语义）。
   */
  close(roomClosed = false): void {
    if (this.closed) return;
    this.closed = true;
    this.transport.send(encodeMessage(roomClosed ? MESSAGE_TYPE.ROOM_CLOSED : MESSAGE_TYPE.BYE));
    this.transport.close();
  }

  /** 某个 peer 离开（主动退出 / 被踢 / 座位过期）：移出名单并广播最新成员快照 */
  dropPeer(peerId: string): void {
    if (!this.members.has(peerId)) return;
    this.members.delete(peerId);
    this.reported.delete(peerId);
    this.resyncCooldown.delete(peerId);
    this.disconnectedAt.delete(peerId);
    this.lastChatAt.delete(peerId);
    this.lastHeard.delete(peerId);
    this.lastFrameSeen.delete(peerId);
    this.lastHeardFrame.delete(peerId);
    this.mutedPeers.delete(peerId);
    const clientId = [...this.clientIds.entries()].find(([, id]) => id === peerId)?.[0];
    if (clientId) this.clientIds.delete(clientId);
    if (this.closed) return;
    this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
  }

  /**
   * v10：某个 peer 断线（传输关闭 / 心跳超时）。不立即除名，而是保留座位进入
   * 「重连中」状态，宽限期内携带同一 clientId 的 RESUME 可续传并保留水位 / 状态。
   * 宽限到期由 `expireSeats()` 真正移除并广播成员快照。
   */
  suspendPeer(peerId: string): boolean {
    if (!this.members.has(peerId) || this.disconnectedAt.has(peerId)) return false;
    this.disconnectedAt.set(peerId, this.clock());
    if (!this.closed) this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
    return true;
  }

  /**
   * v10：清理宽限期已过的断线座位。返回被移除的 peerId 列表，调用方据此清表现层表。
   */
  expireSeats(now = this.clock()): string[] {
    const expired: string[] = [];
    for (const [peerId, at] of [...this.disconnectedAt]) {
      if (now - at < this.resumeGraceMs) continue;
      this.members.delete(peerId);
      this.disconnectedAt.delete(peerId);
      this.reported.delete(peerId);
      this.resyncCooldown.delete(peerId);
      this.lastChatAt.delete(peerId);
      this.lastHeard.delete(peerId);
      this.lastFrameSeen.delete(peerId);
      this.lastHeardFrame.delete(peerId);
      this.mutedPeers.delete(peerId);
      for (const [clientId, id] of [...this.clientIds]) {
        if (id === peerId) this.clientIds.delete(clientId);
      }
      expired.push(peerId);
    }
    if (expired.length > 0 && !this.closed) {
      this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
    }
    return expired;
  }

  /**
   * v10：失联判定——在线成员超过 `peerTimeoutMs` 未发任何帧即视为掉线。
   * 只返回候选，不直接移除；由调用方走 `suspendPeer`（保留座位）并断传输。
   */
  pollTimeouts(now = this.clock(), timeoutMs = this.peerTimeoutMs): string[] {
    if (timeoutMs <= 0) return [];
    // 热路径优化：把「上次泵之后收到过帧」的成员统一记为 now，避免每帧读时钟
    for (const peerId of this.members.keys()) {
      const seenFrame = this.lastFrameSeen.get(peerId) ?? 0;
      if (seenFrame > (this.lastHeardFrame.get(peerId) ?? 0)) {
        this.lastHeardFrame.set(peerId, seenFrame);
        this.lastHeard.set(peerId, now);
      }
    }
    const out: string[] = [];
    for (const peerId of this.members.keys()) {
      if (this.disconnectedAt.has(peerId)) continue;
      const seen = this.lastHeard.get(peerId);
      if (seen === undefined) continue;
      if (now - seen > timeoutMs) out.push(peerId);
    }
    return out;
  }

  /**
   * v10：宿主发送聊天（本机消息）。文本经清洗后以 `host` 身份广播并返回权威消息；
   * 空白文本返回 null（不发送）。链路自行把返回的消息记入本地聊天史。
   */
  publishChatText(text: string, name = this.hostName): ChatBody | null {
    if (this.closed) return null;
    const clean = sanitizeChatText(text);
    if (!clean) return null;
    this.chatCounter += 1;
    const msg: ChatBody = {
      id: this.selfId,
      name: sanitizeChatText(name).slice(0, 32) || this.hostName,
      text: clean,
      mid: `${this.selfId}:${this.chatCounter}`,
    };
    this.rememberChat(msg);
    this.transport.send(encodeChatMessage(MESSAGE_TYPE.CHAT, msg));
    return msg;
  }

  /** v10：广播一条已构造好的权威聊天消息（供链路 / 测试直接使用） */
  publishChat(msg: ChatBody): void {
    if (this.closed) return;
    this.rememberChat(msg);
    this.transport.send(encodeChatMessage(MESSAGE_TYPE.CHAT, msg));
  }

  /**
   * v10：把 clientId 对应的旧座位键迁移到新 peerId（同一访客换了新传输通道）。
   * 同步迁移水位 / 冷却 / 限流 / 失联时刻，并通知链路迁移表现层表。
   */
  private migrateSeat(oldPeerId: string, newPeerId: string): void {
    if (oldPeerId === newPeerId) return;
    const name = this.members.get(oldPeerId);
    if (name === undefined) return;
    this.members.delete(oldPeerId);
    this.members.set(newPeerId, name);
    const move = <T>(map: Map<string, T>): void => {
      const v = map.get(oldPeerId);
      if (v === undefined) return;
      map.delete(oldPeerId);
      map.set(newPeerId, v);
    };
    move(this.reported);
    move(this.resyncCooldown);
    move(this.disconnectedAt);
    move(this.lastChatAt);
    move(this.lastHeard);
    move(this.lastFrameSeen);
    move(this.lastHeardFrame);
    if (this.mutedPeers.delete(oldPeerId)) this.mutedPeers.add(newPeerId);
    for (const [cid, id] of [...this.clientIds]) {
      if (id === oldPeerId) this.clientIds.set(cid, newPeerId);
    }
    this.onPeerMigrated?.(oldPeerId, newPeerId);
  }

  /**
   * v10：为同一 clientId 查找现存座位（优先 peerId 本身，其次 clientId 映射）。
   * 只接管「断线宽限期内」的旧座位——在线座位不接受被另一个 peerId 凭同 clientId 顶替。
   */
  private seatFor(from: string, clientId: string | undefined): string | undefined {
    if (this.members.has(from)) return from;
    if (!clientId) return undefined;
    const mapped = this.clientIds.get(clientId);
    if (!mapped || !this.members.has(mapped)) return undefined;
    return this.disconnectedAt.has(mapped) ? mapped : undefined;
  }

  /** v10：登记 / 恢复座位并发送 RESUME_OK，返回是否沿用了旧座位 */
  private acceptResume(from: string, body: ResumeBody): boolean {
    let seat = this.seatFor(from, body.clientId);
    if (!seat && this.members.size >= this.capacity) {
      this.onNotice?.(`房间已满（上限 ${this.capacity}），已拒绝重连访客`);
      this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.ROOM_CLOSED));
      return false;
    }
    const resumed = seat !== undefined;
    if (seat && seat !== from) {
      this.migrateSeat(seat, from);
      seat = from;
    }
    const displayName = sanitizeChatText(body.name).slice(0, 32) || this.members.get(from) || GUEST_NAME;
    this.members.set(from, displayName);
    this.disconnectedAt.delete(from);
    // 只有该 clientId 无主 / 属于自己 / 原主已不在时才登记，避免在线座位被同 clientId 覆盖
    const owner = this.clientIds.get(body.clientId);
    if (!owner || owner === from || !this.members.has(owner)) this.clientIds.set(body.clientId, from);
    this.lastHeard.set(from, this.clock());
    this.lastHeardFrame.set(from, this.lastFrameSeen.get(from) ?? 0);
    const head = this.log.head;
    const have = Math.max(0, Math.min(head, Math.floor(body.have)));
    this.reported.set(from, have);
    this.resyncCooldown.set(from, 0);
    const ok: ResumeOkBody = {
      hostSeq: head,
      resumed,
      peerId: from,
      ...(this.worldIdentity ? { world: this.worldIdentity } : {}),
    };
    if (this.transport.sendTo) this.transport.sendTo(from, encodeResumeOkMessage(MESSAGE_TYPE.RESUME_OK, ok));
    else this.transport.send(encodeResumeOkMessage(MESSAGE_TYPE.RESUME_OK, ok));
    this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
    this.replayChatHistory(from);
    this.resync(from);
    return resumed;
  }

  private onMessage(from: string, data: Uint8Array): void {
    if (this.closed) return;
    // v10：任何来自该 peer 的帧都证明通道仍活着；热路径只记递增帧号，不读时钟
    this.frameSeq += 1;
    this.lastFrameSeen.set(from, this.frameSeq);
    const msg = decodeMessage(data);
    if (!msg) {
      this.rejectFrame('无法解析的信令帧');
      return;
    }
    if (msg.type === MESSAGE_TYPE.HELLO) {
      const body = decodeControl<{ name?: string; world?: unknown; clientId?: string }>(msg);
      const name = typeof body?.name === 'string' && body.name.length > 0 ? body.name : GUEST_NAME;
      const clientId =
        typeof body?.clientId === 'string' && body.clientId.length > 0 && body.clientId.length <= 128
          ? body.clientId
          : undefined;
      if (!this.members.has(from) && this.members.size >= this.capacity) {
        // 满房：定向拒收（不广播，避免误伤其他在线访客），对方按房间已关处理
        this.onNotice?.(`房间已满（上限 ${this.capacity}），已拒绝新访客`);
        this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.ROOM_CLOSED));
        return;
      }
      const remoteWorld = parseRemoteIdentity(body?.world);
      if (remoteWorld === null) {
        // 世界信息损坏：只定向拒绝该访客，不广播 BYE 误伤其他玩家
        this.onNotice?.('拒绝世界信息无效的访客');
        this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.BYE));
        return;
      }
      // 任一端缺少身份字段都按旧版本兼容；两端都提供时必须完全一致。
      if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
        this.onNotice?.(
          `拒绝世界身份不一致的访客：host=${identityText(this.worldIdentity)} guest=${identityText(remoteWorld)}`,
        );
        this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.BYE));
        return;
      }
      // v10：同一 clientId 换了通道（旧座位还在宽限期）：迁移座位而不是新建第二条身份
      if (clientId) {
        const prev = this.clientIds.get(clientId);
        if (prev && prev !== from && this.members.has(prev) && this.disconnectedAt.has(prev)) {
          this.migrateSeat(prev, from);
        }
        const owner = this.clientIds.get(clientId);
        if (!owner || owner === from || !this.members.has(owner)) this.clientIds.set(clientId, from);
      }
      // 新加入者默认什么都没拿到：reported 归零，等它的 PROGRESS 心跳把缺口报上来
      this.reported.set(from, 0);
      this.resyncCooldown.set(from, 0);
      this.disconnectedAt.delete(from);
      this.members.set(from, name);
      this.lastHeard.set(from, this.clock());
      this.lastHeardFrame.set(from, this.lastFrameSeen.get(from) ?? 0);
      this.transport.send(encodeControl(MESSAGE_TYPE.WELCOME, WELCOME_BODY(this.log.head, this.worldIdentity)));
      this.transport.send(encodeMembersMessage(MESSAGE_TYPE.MEMBERS, this.memberList));
      this.replayChatHistory(from);
    } else if (msg.type === MESSAGE_TYPE.RESUME) {
      const body = decodeResume(msg);
      if (!body) return;
      const remoteWorld = parseRemoteIdentity(body.world);
      if (remoteWorld === null) {
        this.onNotice?.('拒绝续传：世界信息无效');
        this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.BYE));
        return;
      }
      if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
        this.onNotice?.(
          `拒绝续传：世界身份不一致 host=${identityText(this.worldIdentity)} guest=${identityText(remoteWorld)}`,
        );
        this.transport.sendTo?.(from, encodeMessage(MESSAGE_TYPE.BYE));
        return;
      }
      this.acceptResume(from, body);
    } else if (msg.type === MESSAGE_TYPE.CHAT) {
      const chat = decodeChat(msg);
      if (!chat) return;
      if (this.mutedPeers.has(from)) {
        this.droppedChat += 1;
        return;
      }
      const t = this.clock();
      const last = this.lastChatAt.get(from);
      if (last !== undefined && t - last < this.chatMinIntervalMs) {
        this.droppedChat += 1;
        return;
      }
      this.lastChatAt.set(from, t);
      const name = this.members.get(from) ?? GUEST_NAME;
      this.chatCounter += 1;
      const mid = chat.mid && chat.mid.length <= 64 ? chat.mid : `${from}:${this.chatCounter}`;
      const out: ChatBody = { id: from, name, text: chat.text, mid };
      this.rememberChat(out);
      this.transport.send(encodeChatMessage(MESSAGE_TYPE.CHAT, out));
      this.onChat?.(out);
    } else if (msg.type === MESSAGE_TYPE.PROGRESS) {
      const body = decodeControl<{ have: number }>(msg);
      const have = body && Number.isInteger(body.have) ? body.have : 0;
      const prev = this.reported.get(from) ?? 0;
      if (have > prev) this.reported.set(from, have);
      const cool = this.resyncCooldown.get(from) ?? 0;
      if (cool > 0) this.resyncCooldown.set(from, cool - 1);
      this.resync(from);
    } else if (msg.type === MESSAGE_TYPE.CLIENT_EDIT) {
      let edits: ReturnType<typeof decodeEditsMessage> = null;
      try {
        edits = decodeEditsMessage(msg);
      } catch {
        edits = null;
      }
      if (edits) for (const e of edits) this.commitRemote(e.k, e.id, e.source);
    } else if (msg.type === MESSAGE_TYPE.CLIENT_POSITION) {
      let positions: ReturnType<typeof decodePositionsMessage> = null;
      try {
        positions = decodePositionsMessage(msg);
      } catch {
        positions = null;
      }
      if (!positions || positions.length === 0) return;
      // 位置不是权威状态：不做范围校验（量化层已饱和），只通知渲染面
      for (const p of positions) this.onPeerPosition?.(p.id || from, p);
      // 同一 body 原样重封成 POSITION——省一次重编码，也保证帧格式一致。
      // 注入了 AOI 解析时按收件人分组发送；否则保持全房间广播。
      const frame = encodeMessage(MESSAGE_TYPE.POSITION, msg.body);
      if (this.positionRecipients) {
        const sets = positions.map((p) => this.positionRecipients!(p.id ? p : { ...p, id: from }));
        this.sendToTargets(frame, sets);
      } else {
        this.out(frame, 'position');
      }
    } else if (msg.type === MESSAGE_TYPE.PLAYER_STATE) {
      const state = decodePlayerState(msg);
      if (state) this.onPeerState?.(state.id || from, state);
    } else if (msg.type === MESSAGE_TYPE.ATTACK_INTENT) {
      const intent = decodeAttackIntent(msg);
      if (intent) this.onAttackIntent?.(from, intent);
    } else if (msg.type === MESSAGE_TYPE.PICKUP_INTENT) {
      const body = decodePickupIntent(msg);
      if (body) this.onPickupIntent?.(from, body);
    } else if (msg.type === MESSAGE_TYPE.PLAYER_DEATH_NOTICE) {
      this.onDeathNotice?.(from);
    } else if (msg.type === MESSAGE_TYPE.PING) {
      const ping = decodePing(msg);
      if (ping) this.replyPong(from, ping.nonce);
    } else if (msg.type === MESSAGE_TYPE.PONG) {
      const pong = decodePing(msg);
      if (pong) this.onPong?.(from, pong.nonce);
    } else {
      this.onUnknownType?.(from, msg.type, msg.body);
    }
  }

  /** v9：把指定 peer 踢出房间（先送 KICK，随后由链路断通道）；v10 起立即除名 */
  kickPeer(peerId: string, reason: string): void {
    if (this.closed) return;
    const body = encodeKickMessage(MESSAGE_TYPE.KICK, { reason });
    if (this.transport.sendTo) this.transport.sendTo(peerId, body);
    else this.transport.send(body);
    this.dropPeer(peerId);
  }

  // ---------- v7 时延探测 ----------

  /** 广播 PING（对时开始）；应答走 sendTo 定向回到来源 */
  sendPing(nonce: number): void {
    if (this.closed) return;
    this.transport.send(encodePingMessage(MESSAGE_TYPE.PING, { nonce }));
  }

  /** 定向回 PONG（不广播，避免多访客互踩） */
  protected replyPong(from: string, nonce: number): void {
    const body = encodePingMessage(MESSAGE_TYPE.PONG, { nonce });
    if (this.transport.sendTo) this.transport.sendTo(from, body);
    else this.transport.send(body);
  }

  /** 本机玩家状态出口：宿主广播（v5） */
  publishState(state: PlayerStateBody): void {
    if (this.closed) return;
    this.transport.send(encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, state));
  }

  // ---------- v6 战斗广播（宿主 → 全员） ----------

  /** 伤害结算：受害者为目标玩家标识；宿主已本地落账，这里只负责告知两端 */
  publishDamage(body: DamageBody): void {
    if (this.closed) return;
    this.transport.send(encodeDamageMessage(MESSAGE_TYPE.DAMAGE, body));
  }

  /** 实体受伤：netId + 实际伤害 + 是否致死（致死方的消失帧由实体同步另行发出） */
  publishEntityHurt(body: EntityHurtBody): void {
    if (this.closed) return;
    this.transport.send(encodeEntityHurtMessage(MESSAGE_TYPE.ENTITY_HURT, body));
  }

  /** 玩家死亡：位置 + keepInventory，接收端复用本地重生流程 */
  publishPlayerDeath(body: PlayerDeathBody): void {
    if (this.closed) return;
    this.transport.send(encodePlayerDeathMessage(MESSAGE_TYPE.PLAYER_DEATH, body));
  }

  /** 拾取结算：只有 by 对应的拾取者把物品入包 */
  publishPickupGranted(body: PickupGrantedBody): void {
    if (this.closed) return;
    this.transport.send(encodePickupGrantedMessage(MESSAGE_TYPE.PICKUP_GRANTED, body));
  }

  /** 访客提交一条编辑：分配 seq → 写进宿主世界 → 广播给所有人（含提交者） */
  private commitRemote(k: string, id: BlockId, source: EditSource): void {
    // 宿主权威：访客只能提交「玩家持久编辑」，且坐标 / 方块 id 必须合法。
    // 系统事件（火焰 / 生长 / TNT）只能由宿主侧模拟产生，不接受远端注入。
    if (source !== 'persist') return;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > MAX_BLOCK_ID) return;
    const xyz = typeof k === 'string' ? parseBlockKey(k) : null;
    if (!xyz || Math.abs(xyz[0]) > 1_000_000 || Math.abs(xyz[2]) > 1_000_000) return;
    // y=0 是基岩层：协议把非法坐标串编码成 (0,0,0)，这里一并拒绝
    if (xyz[1] < 1 || xyz[1] >= WORLD_HEIGHT) return;
    const edit = this.remember(this.log.pushLocal(k, id, source));
    // 写入失败不抛给对端：本地存档照常处理，广播仍要发出去让访客拿到同一份序号
    try {
      this.applyLocal?.(k, id, source);
    } catch {
      /* 忽略：见上 */
    }
    this.transport.send(encodeEditsMessage(MESSAGE_TYPE.EDIT, [edit]));
  }

  /**
   * 丢包修复：把访客还没拿到的编辑补发过去。
   * 不乐观推进 `reported`——只有访客 PROGRESS 真正前移才更新水位；
   * 补发帧若丢失，几个心跳后冷却归零会重发同一批。
   */
  private resync(peerId: string): void {
    const reported = this.reported.get(peerId) ?? 0;
    if (reported >= this.log.head) return;
    if ((this.resyncCooldown.get(peerId) ?? 0) > 0) return;
    const missing = this.collectMissing(reported);
    if (missing.length === 0) return;
    this.out(encodeEditsMessage(MESSAGE_TYPE.EDIT, missing), 'resync', peerId);
    this.resyncCooldown.set(peerId, RESYNC_RETRY_HEARTBEATS);
  }

  /**
   * 合并「近窗 + 压缩表」得出补发集合：
   *  - 窗内保留完整顺序（小缺口只补几条）；
   *  - 窗外的格子只带上最后一次写入，因此同步代价取决于**改过多少格**，而不是**改了多少次**。
   * 两者同格时以窗内为准（它更新）。
   */
  private collectMissing(have: number): NetEdit[] {
    const latest = new Map<string, NetEdit>();
    for (const e of this.windowEdits) latest.set(e.k, e);
    for (const [k, e] of this.compacted) if (!latest.has(k)) latest.set(k, e);
    const out: NetEdit[] = [];
    for (const e of latest.values()) if (e.seq > have) out.push(e);
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  private rejectFrame(reason: string): void {
    this.rejectedFrames++;
    if (!this.warnedAboutRejection) {
      this.warnedAboutRejection = true;
      // 最常见原因是两端协议版本不一致；只记一次，避免刷屏
      this.onNotice?.(`${reason}（若持续出现，检查两端协议版本）`);
    }
  }

  /** 可选的诊断出口（linkup 接到面板日志） */
  onNotice?: (line: string) => void;
}

export interface GuestSessionOptions {
  readonly transport: NetTransport;
  /** 回放目标世界（`applyRemoteEdit` 必需，身份字段可选） */
  readonly world: SessionWorld;
  /** 加入时的自我介绍，默认 'guest' */
  readonly name?: string;
  /** 本端标识（信令标签），写入 CLIENT_POSITION 帧的 id；默认 'guest' */
  readonly peerId?: string;
  /** 远端位置出口（渲染别的玩家用）；宿主与其他访客的位置都从这里过 */
  readonly onRemotePosition?: (peerId: string, pos: NetPosition) => void;
  /** 实体事件出口（PR-3）：生物 / 掉落物的生成、移除、位移，交给镜像池 */
  readonly onEntityEvent?: (event: EntityNetEvent) => void;
  /** 世界不一致 / 被宿主拒绝时的诊断出口 */
  readonly onNotice?: (line: string) => void;
  /**
   * 未知类型帧出口（v3 PR-2）：与宿主侧同一个口，自定义消息经网络扩展点分发。
   * `from` 由传输层标注（真实 RTC 下是宿主 peerId）。
   */
  readonly onUnknownType?: (from: string, type: number, body: Uint8Array) => void;
  /** 玩家状态出口（v5）：收到他端（含宿主）的 PLAYER_STATE 时调用；本端自己的回帧已被过滤 */
  readonly onRemoteState?: (id: string, state: PlayerStateBody) => void;
  /** 伤害结算出口（v6）：宿主广播的 DAMAGE 帧到达时调用 */
  readonly onDamage?: (body: DamageBody) => void;
  /** 实体受伤出口（v6）：宿主广播的 ENTITY_HURT 帧到达时调用 */
  readonly onEntityHurt?: (body: EntityHurtBody) => void;
  /** 玩家死亡出口（v6）：宿主广播的 PLAYER_DEATH 帧到达时调用 */
  readonly onPlayerDeath?: (body: PlayerDeathBody) => void;
  /** 拾取结算出口（v6）：宿主广播的 PICKUP_GRANTED 帧到达时调用 */
  readonly onPickupGranted?: (body: PickupGrantedBody) => void;
  /** 时延应答出口（v7）：收到对应 PONG 时调用（访客侧来自宿主） */
  readonly onPong?: (from: string, nonce: number) => void;
  /** 踢出出口（v9）：被宿主移出时调用 */
  readonly onKicked?: (reason: string) => void;
  /** v10：稳定客户端标识（断线重连时携带）；缺省等于 peerId */
  readonly clientId?: string;
  /** v10：收到房间聊天广播（含自己的回显，链路按 mid 去重） */
  readonly onChat?: (msg: ChatBody) => void;
  /** v10：宿主回应 RESUME 后回调；resumed=false 表示按新成员接入但水位已续上 */
  readonly onResumed?: (body: ResumeOkBody) => void;
}

export class GuestSession {
  private readonly log = new EditLog();
  private applied = 0;
  private hostSeq = 0;
  private closed = false;
  /** 待提交给宿主的本地编辑（microtask 合批） */
  private outgoing: { k: string; id: BlockId; source: EditSource }[] = [];
  private flushScheduled = false;
  private rejectedFrames = 0;
  /** 宿主广播的在线成员名单（不含自己也会列出，便于 UI 展示） */
  private members: RoomMember[] = [];
  private worldMismatch = false;
  private mismatchDetail: string | null = null;

  private readonly transport: NetTransport;
  private readonly world: SessionWorld;
  private readonly name: string;
  private readonly peerId: string;
  private readonly onRemotePosition: GuestSessionOptions['onRemotePosition'];
  private readonly onEntityEvent: GuestSessionOptions['onEntityEvent'];
  private readonly worldIdentity: WorldIdentity | undefined;
  private readonly onNotice: GuestSessionOptions['onNotice'];
  private readonly onUnknownType: GuestSessionOptions['onUnknownType'];
  private readonly onRemoteState: GuestSessionOptions['onRemoteState'];
  private readonly onDamage: GuestSessionOptions['onDamage'];
  private readonly onEntityHurt: GuestSessionOptions['onEntityHurt'];
  private readonly onPlayerDeath: GuestSessionOptions['onPlayerDeath'];
  private readonly onPickupGranted: GuestSessionOptions['onPickupGranted'];
  private readonly onPong: GuestSessionOptions['onPong'];
  private readonly onKicked: GuestSessionOptions['onKicked'];
  private readonly clientId: string;
  private readonly onChat: GuestSessionOptions['onChat'];
  private readonly onResumed: GuestSessionOptions['onResumed'];
  private welcomed = false;
  private chatCounter = 0;
  private resumeOk: ResumeOkBody | null = null;
  private selfMuted = false;

  constructor(opts: GuestSessionOptions) {
    this.transport = opts.transport;
    this.world = opts.world;
    this.name = opts.name ?? GUEST_NAME;
    this.peerId = opts.peerId ?? GUEST_NAME;
    this.onRemotePosition = opts.onRemotePosition;
    this.onEntityEvent = opts.onEntityEvent;
    this.onNotice = opts.onNotice;
    this.worldIdentity = identityOf(opts.world);
    this.onUnknownType = opts.onUnknownType;
    this.onRemoteState = opts.onRemoteState;
    this.onDamage = opts.onDamage;
    this.onEntityHurt = opts.onEntityHurt;
    this.onPlayerDeath = opts.onPlayerDeath;
    this.onPickupGranted = opts.onPickupGranted;
    this.onPong = opts.onPong;
    this.onKicked = opts.onKicked;
    this.clientId = opts.clientId ?? '';
    this.onChat = opts.onChat;
    this.onResumed = opts.onResumed;
    opts.transport.onMessage((from, data) => this.onMessage(from, data));
  }

  /** v10：本端稳定客户端标识（跨重连保持不变） */
  get stableId(): string {
    return this.clientId || this.peerId;
  }

  /** v10：已应用水位（连续），作为 RESUME 的续传起点 */
  get resumePoint(): number {
    return this.log.have;
  }

  /** v10：宿主最近一次 RESUME_OK 的内容（未续传为 null） */
  get resumedInfo(): ResumeOkBody | null {
    return this.resumeOk;
  }

  /** v10：本端是否被房主禁言（来自 MEMBERS 成员表） */
  get muted(): boolean {
    return this.selfMuted;
  }

  /** 本机位置出口：采样器驱动，以 CLIENT_POSITION 上报宿主（不带权威） */
  publishPosition(pos: Omit<NetPosition, 'id'>): void {
    if (this.closed) return;
    const frame = encodePositionsMessage(MESSAGE_TYPE.CLIENT_POSITION, [{ ...pos, id: this.peerId }]);
    if (!frame) return;
    // 位置是最新状态流：支持 live 通道的传输走无序通道；旧传输退回可靠 send。
    if (this.transport.sendOn) this.transport.sendOn('live', frame);
    else this.transport.send(frame);
  }

  /** 发起加入：仅一条 HELLO，其余等宿主回应 */
  start(): void {
    this.transport.send(
      encodeControl(MESSAGE_TYPE.HELLO, HELLO_BODY(this.name, this.worldIdentity, this.clientId || undefined)),
    );
  }

  /**
   * v10：断线重连后发起续传。携带稳定 clientId 与已应用水位 `have`；
   * 宿主回应 RESUME_OK 并按缺口补发，本端编辑日志保持不动（按 seq 去重）。
   * @returns 本次上报的续传水位
   */
  resume(have = this.log.have): number {
    if (this.closed) return have;
    this.log.seedAppliedThrough(have);
    if (have > this.hostSeq) this.hostSeq = have;
    const body: ResumeBody = {
      clientId: this.clientId || this.peerId,
      name: this.name,
      have,
      ...(this.worldIdentity ? { world: this.worldIdentity } : {}),
    };
    this.transport.send(encodeResumeMessage(MESSAGE_TYPE.RESUME, body));
    return have;
  }

  /**
   * v10：发送一条房间聊天。文本本地清洗后交宿主按权威身份重写并广播；
   * 返回本地乐观消息（mid 与宿主广播一致，链路据此去重），空白文本返回 null。
   */
  sendChat(text: string): ChatBody | null {
    if (this.closed || this.worldMismatch || this.selfMuted) return null;
    const clean = sanitizeChatText(text);
    if (!clean) return null;
    this.chatCounter += 1;
    const msg: ChatBody = {
      id: this.peerId,
      name: this.name,
      text: clean,
      mid: `${this.peerId}:${this.chatCounter}`,
    };
    this.transport.send(encodeChatMessage(MESSAGE_TYPE.CHAT, msg));
    return msg;
  }

  /**
   * 本机主动改动出口（访客侧）：不带 seq，交给宿主统一编号。
   * 用 microtask 合批——连点放置时一次发一批，避免每条一个消息。
   */
  publish(k: string, id: BlockId, source: EditSource): void {
    if (this.closed || this.worldMismatch) return;
    this.outgoing.push({ k, id, source });
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flushOutgoing();
    });
  }

  private flushOutgoing(): void {
    if (this.outgoing.length === 0 || this.closed) return;
    const batch = this.outgoing;
    this.outgoing = [];
    this.transport.send(encodePendingEditsMessage(MESSAGE_TYPE.CLIENT_EDIT, batch));
  }

  /** 本机玩家状态出口：上报给宿主（v5）；seq 无关，宿主负责转发 */
  publishState(state: PlayerStateBody): void {
    if (this.closed) return;
    this.transport.send(encodePlayerStateMessage(MESSAGE_TYPE.PLAYER_STATE, state));
  }

  /** 攻击意图出口（v6）：只发给宿主，由宿主做权威近战结算 */
  sendAttackIntent(intent: AttackIntentBody): void {
    if (this.closed) return;
    this.transport.send(encodeAttackIntentMessage(MESSAGE_TYPE.ATTACK_INTENT, intent));
  }

  /** 拾取意图出口（v6）：上报给宿主复核；物品由 PICKUP_GRANTED 回执入包 */
  sendPickupIntent(body: PickupIntentBody): void {
    if (this.closed) return;
    this.transport.send(encodePickupIntentMessage(MESSAGE_TYPE.PICKUP_INTENT, body));
  }

  /** 死亡宣告出口（v6）：只带类型，位置与 keepInventory 由宿主按本端状态补齐后回播 */
  sendDeathNotice(): void {
    if (this.closed) return;
    this.transport.send(encodeMessage(MESSAGE_TYPE.PLAYER_DEATH_NOTICE));
  }

  /** 向宿主发时延探测（v7） */
  sendPing(nonce: number): void {
    if (this.closed) return;
    this.transport.send(encodePingMessage(MESSAGE_TYPE.PING, { nonce }));
  }

  /** 心跳：告诉宿主「我应用到第几条了」，宿主据此补发丢掉的帧 */
  tick(): void {
    if (this.closed || this.worldMismatch) return;
    this.transport.send(encodeControl(MESSAGE_TYPE.PROGRESS, PROGRESS_BODY(this.log.have)));
  }

  get appliedCount(): number {
    return this.applied;
  }

  /** 收到的最新 seq 水位（宿主在 WELCOME 里给的基线） */
  get watermark(): number {
    return this.hostSeq;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 宿主明确拒绝，或 WELCOME 表明两端世界身份不一致；此后不再回放远端编辑。 */
  get mismatch(): boolean {
    return this.worldMismatch;
  }

  get mismatchReason(): string | null {
    return this.mismatchDetail;
  }

  private markMismatch(detail: string, closeTransport = false): void {
    if (this.worldMismatch) return;
    this.worldMismatch = true;
    this.mismatchDetail = detail;
    this.outgoing.length = 0;
    this.onNotice?.(detail);
    if (closeTransport) {
      this.closed = true;
      this.transport.close();
    }
  }

  /** 房间在线成员快照（来自宿主的 MEMBERS 帧） */
  get memberList(): readonly RoomMember[] {
    return this.members;
  }

  /** 被丢弃的坏帧计数（含协议版本不符） */
  get rejected(): number {
    return this.rejectedFrames;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.transport.close();
  }

  private onMessage(from: string, data: Uint8Array): void {
    if (this.closed) return;
    // 帧来自对端：解析/分配过程全部兜住异常，一条坏包不能把会话回调打断
    let msg: ReturnType<typeof decodeMessage>;
    try {
      msg = decodeMessage(data);
    } catch {
      this.rejectedFrames++;
      return;
    }
    if (!msg) {
      // 最常见原因是两端协议版本不一致（信封版本位不同）；只记数，不打断会话
      this.rejectedFrames++;
      return;
    }
    // 世界不一致后只等 BYE 收尾：不再回放任何远端编辑。
    if (this.worldMismatch) {
      if (msg.type === MESSAGE_TYPE.BYE && !this.closed) {
        this.closed = true;
        this.transport.close();
      }
      return;
    }
    switch (msg.type) {
      case MESSAGE_TYPE.WELCOME: {
        const body = decodeControl<{ hostSeq: number; world?: unknown }>(msg);
        if (!body) break;
        if (Number.isFinite(body.hostSeq)) this.hostSeq = body.hostSeq;
        const remoteWorld = parseRemoteIdentity(body.world);
        if (remoteWorld === null) {
          this.markMismatch('宿主返回的世界信息无效，已停止世界同步', true);
          break;
        }
        if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
          this.markMismatch(
            `世界不一致，已停止同步：local=${identityText(this.worldIdentity)} host=${identityText(remoteWorld)}`,
          );
        }
        this.welcomed = true;
        break;
      }
      case MESSAGE_TYPE.RESUME_OK: {
        const body = decodeResumeOk(msg);
        if (!body) break;
        this.resumeOk = body;
        if (Number.isFinite(body.hostSeq) && body.hostSeq > this.hostSeq) this.hostSeq = body.hostSeq;
        const remoteWorld = parseRemoteIdentity(body.world);
        if (remoteWorld === null) {
          this.markMismatch('宿主返回的续传世界信息无效，已停止世界同步', true);
          break;
        }
        if (this.worldIdentity && remoteWorld && !sameWorldIdentity(this.worldIdentity, remoteWorld)) {
          this.markMismatch(
            `世界不一致，已停止续传：local=${identityText(this.worldIdentity)} host=${identityText(remoteWorld)}`,
          );
        }
        this.welcomed = true;
        this.onResumed?.(body);
        break;
      }
      case MESSAGE_TYPE.CHAT: {
        const chat = decodeChat(msg);
        if (chat) this.onChat?.(chat);
        break;
      }
      case MESSAGE_TYPE.EDIT:
      case MESSAGE_TYPE.SNAPSHOT: {
        // 正常流程先收到 WELCOME；没有 WELCOME 的旧链路 / 丢包场景仍允许直接回放。
        // 一旦收到过携带不一致身份的 WELCOME，worldMismatch 会在上方拦截所有后续帧。
        if (this.welcomed && this.worldMismatch) return;
        let edits: ReturnType<typeof decodeEditsMessage> = null;
        try {
          edits = decodeEditsMessage(msg);
        } catch {
          edits = null;
        }
        if (edits) {
          this.applied += this.log.applyRemote(this.world, edits);
          // 水位取「实际回放到的最大 seq」——比 WELCOME 里的基线更能反映同步进度
          for (const e of edits) if (e.seq > this.hostSeq) this.hostSeq = e.seq;
        }
        break;
      }
      case MESSAGE_TYPE.MEMBERS: {
        const members = decodeMembersMessage(msg);
        if (members) {
          this.members = members;
          const me = members.find((m) => m.id === this.peerId);
          if (me) this.selfMuted = me.muted === true;
        }
        break;
      }
      case MESSAGE_TYPE.POSITION: {
        let positions: ReturnType<typeof decodePositionsMessage> = null;
        try {
          positions = decodePositionsMessage(msg);
        } catch {
          positions = null;
        }
        if (positions) for (const p of positions) this.onRemotePosition?.(p.id, p);
        break;
      }
      case MESSAGE_TYPE.ENTITY_SPAWN: {
        const event = decodeEntitySpawn(msg);
        if (event) this.onEntityEvent?.({ kind: 'spawn', event });
        break;
      }
      case MESSAGE_TYPE.ENTITY_DESPAWN: {
        const event = decodeEntityDespawn(msg);
        if (event) this.onEntityEvent?.({ kind: 'despawn', event });
        break;
      }
      case MESSAGE_TYPE.ENTITY_SPAWN_BATCH: {
        const events = decodeEntitySpawnBatch(msg);
        if (events) for (const event of events) this.onEntityEvent?.({ kind: 'spawn', event });
        break;
      }
      case MESSAGE_TYPE.ENTITY_DESPAWN_BATCH: {
        const events = decodeEntityDespawnBatch(msg);
        if (events) for (const event of events) this.onEntityEvent?.({ kind: 'despawn', event });
        break;
      }
      case MESSAGE_TYPE.ENTITY_MOVE: {
        const records = decodeEntityMove(msg);
        if (records) this.onEntityEvent?.({ kind: 'move', records });
        break;
      }
      case MESSAGE_TYPE.PLAYER_STATE: {
        const state = decodePlayerState(msg);
        // 自己的回帧（宿主会转发回来）直接忽略，避免预测值被回声覆盖
        if (state && state.id !== this.peerId) this.onRemoteState?.(state.id, state);
        break;
      }
      case MESSAGE_TYPE.DAMAGE: {
        const body = decodeDamage(msg);
        if (body) this.onDamage?.(body);
        break;
      }
      case MESSAGE_TYPE.ENTITY_HURT: {
        const body = decodeEntityHurt(msg);
        if (body) this.onEntityHurt?.(body);
        break;
      }
      case MESSAGE_TYPE.PLAYER_DEATH: {
        const body = decodePlayerDeath(msg);
        if (body) this.onPlayerDeath?.(body);
        break;
      }
      case MESSAGE_TYPE.PICKUP_GRANTED: {
        const body = decodePickupGranted(msg);
        if (body) this.onPickupGranted?.(body);
        break;
      }
      case MESSAGE_TYPE.PING: {
        // 访客与宿主同一套语义：原样回 nonce，方向只指向宿主
        const ping = decodePing(msg);
        if (ping) this.transport.send(encodePingMessage(MESSAGE_TYPE.PONG, { nonce: ping.nonce }));
        break;
      }
      case MESSAGE_TYPE.PONG: {
        const pong = decodePing(msg);
        if (pong) this.onPong?.(from || 'host', pong.nonce);
        break;
      }
      case MESSAGE_TYPE.KICK: {
        const kick = decodeKick(msg);
        if (kick) this.onKicked?.(kick.reason);
        break;
      }
      case MESSAGE_TYPE.BYE:
      case MESSAGE_TYPE.ROOM_CLOSED:
        this.closed = true;
        this.transport.close();
        break;
      default:
        this.onUnknownType?.(from, msg.type, msg.body);
        break;
    }
  }
}
