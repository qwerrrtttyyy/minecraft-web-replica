/**
 * 联机编排（v1.6.0-beta.3 M3；v1.7.1-alpha.1「独乐不如众乐」扩展为多访客）。
 *
 * 宿主侧只做一件事——把本机编辑广播出去：
 *   `world.editHook = (k, id, source) => host.publish(k, id, source)`
 * 访客侧只做一件事——把收到的编辑回放进世界：
 *   `new GuestSession({ transport, world })`（内部走 `world.applyRemoteEdit`）。
 *
 * **多访客形态**：宿主的 N 条 PeerConnection 由 `HostTransport` 聚合成一个
 * `NetTransport`（`send` 广播、`sendTo` 定向、`onMessage` 标注来源 peerId）；
 * 信令文本按 `SignalMessage.peer` 标签路由到对应 peer，互不串台。
 *
 * 信令文本仍是**累积**的 base64 单行串：本地产生过的 offer/answer/candidate 全部留在里面，
 * 操作员反复互相粘贴即可。重复投递由传输层的完美协商与候选去重自然吸收。
 */

import type { BlockId, EditSource } from '../../core/types';
import type { WorldDescriptor } from '../../world/planet';
import { DEFAULT_TRANSPORT_ID, encodeCustomMessage, type NetCustomSender, NetRegistry } from '../net/NetRegistry';
import {
  type AudiencePoint,
  DEFAULT_AOI_RADIUS,
  type DropLike,
  ENTITY_KIND,
  type EntityDespawnEvent,
  type EntityNetEvent,
  type EntityPos,
  type EntitySpawnEvent,
  encodeEntityDespawn,
  encodeEntityDespawnBatch,
  encodeEntitySpawn,
  encodeEntitySpawnBatch,
  HostEntityBroadcaster,
  isWithinAoi,
  type MobLike,
} from './entitySync';
import { DEFAULT_PEER, HostTransport } from './hostTransport';
import { OutboundBudget, type OutboundStats } from './outboundBudget';
import { acquireWorldSimulation } from './policy';
import type { NetPosition } from './position';
import type {
  AttackIntentBody,
  ChatBody,
  DamageBody,
  EntityHurtBody,
  PickupGrantedBody,
  PickupIntentBody,
  PlayerDeathBody,
  PlayerStateBody,
} from './protocol';
import { decodeSignals, encodeSignals, ManualSignaling, type SignalMessage } from './rtcTransport';
import { DEFAULT_ROOM_CAPACITY, GuestSession, HostSession, type SessionWorld } from './session';
import type { NetTransport } from './transport';

export type LinkRole = 'none' | 'host' | 'guest';

/** 房间选项（仅宿主侧生效） */
export interface RoomOptions {
  /** 房东昵称（可选，仅用于展示） */
  readonly name?: string;
  /** 可容纳的访客上限，默认 8 */
  readonly capacity?: number;
}

export interface LinkStatus {
  readonly role: LinkRole;
  readonly signaling: string;
  readonly connection: string;
  readonly channel: string;
  /** 宿主：已播出的 seq 水位；访客：已回放到第几条 */
  readonly progress: number;
  /** 宿主：编辑史内存占用量级（近窗 + 压缩表条目） */
  readonly buffered: number;
  /** 被丢弃的坏帧计数（两端协议版本不符时会持续增长） */
  readonly rejected: number;
  readonly roleName: string;
  /** 在线成员（多访客；不含宿主）；v10 起可带 connected / muted 标记 */
  readonly members: readonly { id: string; name: string; connected?: boolean; muted?: boolean }[];
  /** 已建立的 peer 通道（含默认 peer），用于面板区分信令槽位 */
  readonly peers: readonly string[];
  /** 人数上限（未开房为 0） */
  readonly capacity: number;
  /** 出站预算统计（PR-4；未配置预算时为 null） */
  readonly outbound: OutboundStats | null;
  /** 被判定为「慢」的 peer（只收关键帧） */
  readonly slowPeers: readonly string[];
  /** v10：断线保留座位、等待重连的 peerId（宽限期内） */
  readonly reconnecting: readonly string[];
  /** v10：访客最近一次 RESUME_OK 是否沿用旧座位（未续传为 false） */
  readonly resumed: boolean;
  /** v10：访客本端是否被房主禁言 */
  readonly selfMuted: boolean;
  readonly logs: readonly string[];
}

const LOG_LIMIT = 12;

/** 空集合共享实例：慢 peer 未命中时避免每次 new Set */
const NO_SLOW_PEERS: ReadonlySet<string> = new Set<string>();

/**
 * 编排只需要世界的两个面：本机编辑外发钩子、远端编辑回放入口。
 * `World` 天然满足；测试用存根也能满足，避免把整个引擎拖进单测。
 */
export interface LinkWorld extends SessionWorld {
  editHook?: ((k: string, id: BlockId, source: EditSource) => void) | undefined;
  /** 握手身份（可选）：世界种子与行星描述，缺省时按旧版兼容不校验 */
  generator?: { readonly seed?: number } | undefined;
  planet?: { readonly descriptor: WorldDescriptor } | undefined;
}

/**
 * 传输工厂：默认真实 WebRTC；单测注入内存假传输即可离线跑通整条编排。
 * 宿主多访客下 `peerId` 为具体对端键；`signaling` 是该 peer 专属的手工信令通道
 * （测试用它注入消息，生产路径忽略——真实传输自建）。
 */
export type TransportFactory = (
  selfId: string,
  polite: boolean,
  peerId?: string,
  signaling?: ManualSignaling,
) => NetTransport;

let guestTagCounter = 0;

/**
 * 访客侧的本端信标：让宿主能把多个访客区分开。优先用 Web Crypto 的 UUID
 * （不触碰 `Math.random`，保持确定性红线）；老环境退回「时间戳 + 自增」。
 */
const newGuestTag = (): string => {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return `g-${c.randomUUID().slice(0, 8)}`;
  guestTagCounter += 1;
  return `g-${Date.now().toString(36)}-${guestTagCounter.toString(36)}`;
};

/**
 * 通道建立以后，offer / answer / ICE 都成了历史：把累积的信令文本清空，
 * 避免面板里那串 base64 越拉越长（曾经每次刷新都重新编码整个数组）。
 * @returns 是否真的清空了
 */
export function trimSignalsWhenConnected(channel: string | undefined, produced: SignalMessage[]): boolean {
  if (channel !== 'open' || produced.length === 0) return false;
  produced.length = 0;
  return true;
}

export interface MultiplayerLinkOptions {
  /**
   * 传输 id（v3 PR-2）：从网络扩展点注册表解析，默认 `'rtc'`。
   * 第三方注册自己的传输后，开房时改这个值即可整体替换联机通道。
   */
  readonly transport?: string;
  /** 网络扩展点注册表；未注入时自建一个空表（仅测试 / 旧装配用） */
  readonly registry?: NetRegistry;
  /**
   * 直接注入传输工厂（测试用，优先级高于注册表）。
   * 生产路径请走 `transport` + 注册表，保持「编排不认识具体传输」。
   */
  readonly transportFactory?: TransportFactory;
  /**
   * 心跳间隔（毫秒）：收集本地信令 + 访客上报进度 / 宿主补发缺口。
   * 单测传 0 可关掉定时器；生产默认 500ms。
   */
  readonly pumpIntervalMs?: number;
  /** 位置采样间隔（毫秒）：生产默认 66（约 15Hz）；单测传 0 关掉定时器，手动调 `samplePosition()` */
  readonly positionIntervalMs?: number;
  /** 玩家状态上报间隔（毫秒，v5）：生产默认 500（2Hz）；单测传 0 关掉定时器 */
  readonly playerStateIntervalMs?: number;
  /** 时延探测间隔（毫秒，v7）：生产默认 1000；单测传 0 关掉 */
  readonly pingIntervalMs?: number;
  /** v9：被宿主踢出时的回调（原因来自 KICK 帧体） */
  readonly onKicked?: (reason: string) => void;
  /**
   * 出站预算（PR-4）：非关键帧的 per-peer 窗口配额。默认已启用（1s 窗口 / 64KiB）；
   * 传 `{ maxBytesPerWindow: 0 }` 可关闭限制（仅计数）。
   */
  readonly outbound?: { readonly windowMs?: number; readonly maxBytesPerWindow?: number };
  /** 房间默认选项（宿主侧） */
  readonly room?: RoomOptions;
  /**
   * 兴趣域半径（格，M2）：实体位移与位置帧只发给了该半径内的成员。
   * 默认 64（约 4 区块）；传 Infinity 可退回全房间广播。
   */
  readonly aoiRadius?: number;
  /** v10：宿主自身昵称（聊天 / 成员展示）；默认 `宿主` */
  readonly hostName?: string;
  /** v10：断线保留座位的宽限期（毫秒）；默认 30s */
  readonly resumeGraceMs?: number;
  /** v10：对端失联判定超时（毫秒）；默认 15s；0 关闭 */
  readonly peerTimeoutMs?: number;
  /** v10：单个访客聊天防刷屏最小间隔（毫秒）；默认 150ms */
  readonly chatMinIntervalMs?: number;
  /** v10：注入时钟（毫秒）；单测可传假时钟验证宽限期与限流 */
  readonly now?: () => number;
  /** v10：本地聊天史保留条数；默认 50 */
  readonly chatHistoryLimit?: number;
}

/**
 * 宿主实体源（PR-3）：只要求「可读列表 + 可挂生成 / 移除钩子」。
 * 由组装根把 `EntityManager` / `DropManager` 适配过来（或测试注入假源）。
 */
export interface HostEntitySource {
  /**
   * 回调式遍历（位置参数）：广播器每 200ms 扫一次，连条目对象都不造。
   * typeId / name 仅为兼容 spawn 钩子语义，移动帧只用 netId + pos + yaw。
   */
  eachMob(cb: (netId: string, typeId: string, pos: EntityPos, yaw: number) => void): void;
  eachDrop(cb: (netId: string, name: string, pos: EntityPos) => void): void;
  setMobSpawned(cb: ((e: MobLike) => void) | null): void;
  setMobDespawned(cb: ((netId: string) => void) | null): void;
  setDropSpawned(cb: ((d: DropLike) => void) | null): void;
  setDropRemoved(cb: ((netId: string) => void) | null): void;
}

/**
 * 玩家状态采样值（v5）：宿主与访客同源，只做表现同步，不参与世界权威。
 * 护甲点数由 core:armor 经 `player:state-snapshot` 管道贡献。
 */
export interface PlayerStateSample {
  readonly hp: number;
  readonly food: number;
  readonly armor: number;
}

/** 本端位置采样值（渲染层从 Player 每帧读） */
export interface PositionSample {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly moving: boolean;
}

/** 采样变化的判定门限：低于它不发送（位置是高频低价值数据，能省一帧是一帧） */
const POSITION_MOVE_EPS_SQ = (1 / 32) ** 2;
const POSITION_ANGLE_EPS = 0.03;

/** 角度差按圆周取最短，避免 0 与 2π 附近误判为「大变化」 */
const angleDelta = (a: number, b: number): number => {
  const twoPi = Math.PI * 2;
  return Math.abs(((((a - b) % twoPi) + twoPi * 1.5) % twoPi) - Math.PI);
};

const positionChanged = (a: PositionSample, b: PositionSample): boolean => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  if (dx * dx + dy * dy + dz * dz > POSITION_MOVE_EPS_SQ) return true;
  if (angleDelta(a.yaw, b.yaw) > POSITION_ANGLE_EPS) return true;
  if (Math.abs(a.pitch - b.pitch) > POSITION_ANGLE_EPS) return true;
  return a.moving !== b.moving;
};

export class MultiplayerLink {
  private readonly guestSignaling = new ManualSignaling();
  private readonly transportFactory: TransportFactory | undefined;
  /** 网络扩展点（v3 PR-2）：传输按 id 解析，自定义消息经它分发 */
  private readonly registry: NetRegistry;
  /** v9：被踢出原因（面板可显式提示），disposed 后清空 */
  private kickedReason: string | null = null;
  private readonly onKickedCb: ((reason: string) => void) | undefined;
  /** 本次链路使用的传输 id（默认 'rtc'） */
  private readonly transportId: string;
  private transport: NetTransport | null = null;
  private hostTransport: HostTransport | null = null;
  private host: HostSession | null = null;
  private guest: GuestSession | null = null;
  private world: LinkWorld | null = null;
  /** 本次挂上的钩子与其原值：dispose 只归还属于自己的那一个，不覆盖别的占用者 */
  private publisher: ((k: string, id: BlockId, source: EditSource) => void) | null = null;
  private priorHook: LinkWorld['editHook'] = undefined;
  /** 访客侧停掉本地世界系统模拟；归还函数随 dispose 释放 */
  private releaseSimulation: (() => void) | null = null;
  /** 待搬运信令按 peer 分桶（键 = 信标 / 默认对端）：多访客下各发各的，互不串台 */
  private readonly produced = new Map<string, SignalMessage[]>();
  /**
   * 默认通道是否被**真实旧访客**使用过（收到过它的 SDP / ICE）。
   * 空跑的默认通道 DC 也停在 connecting，仅凭 channel 状态分不出「有人在
   * 握手」与「没人用」；这个标记才是混合房间兼容的准确依据。
   */
  private defaultPeerUsed = false;
  private logs: string[] = [];
  private readonly pumpIntervalMs: number;
  private readonly positionIntervalMs: number;
  private readonly roomOptions: RoomOptions | undefined;
  /** 出站预算（PR-4）：整个编排生命周期共享一份，peer 窗口随 removePeer 清理 */
  private readonly outboundBudget: OutboundBudget;
  /** 本次开房生效的人数上限（未开房为 0） */
  private capacity = 0;
  private pumpTimer = 0;
  private positionTimer = 0;
  /** 玩家状态上报间隔（v5）：0 表示关闭定时器 */
  private readonly playerStateIntervalMs: number;
  /** 玩家状态上报定时器（v5）；未接入采样源或未开房时不启动 */
  private playerStateTimer = 0;
  /** v8：生成 / 移除批量窗口（毫秒），窗口内事件合并成一帧 */
  private static readonly ENTITY_BATCH_MS = 50;
  /** M2：实体位移扫描周期（毫秒）；与旧广播器默认节奏一致 */
  private static readonly ENTITY_MOVE_MS = 200;
  private readonly pendingSpawns: EntitySpawnEvent[] = [];
  private readonly pendingDespawns: EntityDespawnEvent[] = [];
  private entityBatchTimer = 0;
  /** 兴趣域半径（M2）：超出该水平距离的成员不收实体位移 / 对端位置 */
  private readonly aoiRadius: number;
  /** v10：会话治理与聊天配置 */
  private readonly hostName: string;
  /** 当前房间的宿主昵称（hostRoom 可覆盖构造默认值） */
  private roomHostName: string;
  private readonly resumeGraceMs: number;
  private readonly peerTimeoutMs: number;
  private readonly chatMinIntervalMs: number;
  private readonly clock: () => number;
  private readonly chatHistoryLimit: number;
  /** v10：访客稳定标识（跨重连复用；dispose 后清空） */
  private guestClientId: string | null = null;
  private guestName: string | undefined;
  /** v10：本地聊天史（最近 N 条）与订阅者；按 mid 去重（乐观回显 + 宿主回声） */
  private chatLog: ChatBody[] = [];
  private readonly chatListeners = new Set<(msg: ChatBody) => void>();
  private readonly seenChatMids = new Set<string>();
  private readonly chatMidOrder: string[] = [];
  /** M2：实体位移定时器；由编排手动驱动，便于按收件人裁剪 */
  private entityMoveTimer = 0;
  /** 时延探测间隔（v7）：0 表示关闭定时器 */
  private readonly pingIntervalMs: number;
  /** 时延探测定时器（v7） */
  private pingTimer = 0;
  /** 本轮 PING 的 nonce 与发出时刻（同一时刻允许各 peer 各自对时） */
  private lastPingNonce = 0;
  private lastPingAt = 0;
  /** 每 peer 最近一次 RTT（毫秒） */
  private readonly pings = new Map<string, number>();
  private readonly pingListeners = new Set<(id: string, rtt: number) => void>();
  /** 本端在对端眼里的标识：宿主 'host'，访客为加入时的信标 */
  private selfPeerId = 'host';
  private playerStateProvider: (() => PlayerStateSample | null) | null = null;
  private lastSentState: PlayerStateSample | null = null;
  /** 远端玩家状态表（v5）：键 = 对端 id */
  private readonly remotePlayerStates = new Map<string, PlayerStateSample>();
  private readonly playerStateListeners = new Set<(id: string, state: PlayerStateSample) => void>();
  // v6 战斗事件订阅者：宿主侧收访客攻击意图，访客侧收宿主广播的结算结果
  private readonly guestAttackListeners = new Set<(from: string, intent: AttackIntentBody) => void>();
  private readonly damageListeners = new Set<(body: DamageBody) => void>();
  private readonly entityHurtListeners = new Set<(body: EntityHurtBody) => void>();
  private readonly playerDeathListeners = new Set<(body: PlayerDeathBody) => void>();
  private readonly guestPickupListeners = new Set<(from: string, body: PickupIntentBody) => void>();
  private readonly pickupGrantedListeners = new Set<(body: PickupGrantedBody) => void>();
  private readonly guestDeathListeners = new Set<(from: string) => void>();
  /** 本端位置采样源（插件从 Player 接入）；null 表示不同步位置 */
  private positionProvider: (() => PositionSample | null) | null = null;
  /** 上次实际发出去的快照，用于变化过滤 */
  private lastSent: PositionSample | null = null;
  /** 他端最新位置（渲染层每帧读）；键 = peerId */
  private readonly remotePositions = new Map<string, NetPosition>();
  /** 实体事件监听者（镜像池订阅）；仅访客侧有事件流入 */
  private readonly entityListeners = new Set<(event: EntityNetEvent) => void>();
  /** syncHostEntities 的反接线函数（dispose 时自动调用） */
  private stopEntitySync: (() => void) | null = null;
  /** 本链路挂到网络扩展点的自定义消息发送口（dispose 时卸载） */
  private customSender: NetCustomSender | null = null;

  constructor(opts: MultiplayerLinkOptions = {}) {
    this.transportFactory = opts.transportFactory;
    this.registry = opts.registry ?? new NetRegistry();
    this.transportId = opts.transport ?? DEFAULT_TRANSPORT_ID;
    this.onKickedCb = opts.onKicked;
    this.pumpIntervalMs = opts.pumpIntervalMs ?? 500;
    this.positionIntervalMs = opts.positionIntervalMs ?? 66;
    this.playerStateIntervalMs = opts.playerStateIntervalMs ?? 500;
    this.pingIntervalMs = opts.pingIntervalMs ?? 1000;
    this.aoiRadius = opts.aoiRadius ?? DEFAULT_AOI_RADIUS;
    this.roomOptions = opts.room;
    this.outboundBudget = new OutboundBudget(opts.outbound ?? {});
    this.hostName = opts.hostName ?? '宿主';
    this.roomHostName = this.hostName;
    this.resumeGraceMs = opts.resumeGraceMs ?? 30_000;
    this.peerTimeoutMs = opts.peerTimeoutMs ?? 15_000;
    this.chatMinIntervalMs = opts.chatMinIntervalMs ?? 150;
    this.clock = opts.now ?? (() => performance.now());
    this.chatHistoryLimit = opts.chatHistoryLimit ?? 50;
  }

  get role(): LinkRole {
    if (this.host) return 'host';
    if (this.guest) return 'guest';
    return 'none';
  }

  get isActive(): boolean {
    return this.transport !== null;
  }

  /** 本端在对端眼里的标识：宿主 'host'，访客为加入时的信标 */
  get selfId(): string {
    return this.selfPeerId;
  }

  /** 创建房间：本机成为宿主，之后本机的一切方块改动都会广播给所有访客 */
  hostRoom(world: LinkWorld, opts?: RoomOptions): void {
    if (this.isActive) return;
    this.selfPeerId = 'host';
    this.world = world;
    const hostName = opts?.name ?? this.roomOptions?.name ?? this.hostName;
    this.roomHostName = hostName;
    const capacity = opts?.capacity ?? this.roomOptions?.capacity;
    this.capacity = capacity ?? DEFAULT_ROOM_CAPACITY;
    const factory = this.transportFactory;
    const hostTransport = new HostTransport({
      log: (line) => this.log(line),
      // 每条 peer 传输都经网络扩展点解析（v3 PR-2）：测试注入优先，生产按 transportId 建
      createPeerTransport: (peerId, signaling) =>
        factory
          ? factory('host', false, peerId === DEFAULT_PEER ? undefined : peerId, signaling)
          : this.registry.createTransport(this.transportId, {
              selfId: 'host',
              polite: false,
              peerId,
              tag: peerId === DEFAULT_PEER ? undefined : peerId,
              signaling,
              log: (line) => this.log(line),
            }),
      budget: this.outboundBudget,
      slowPeers: () => this.host?.slowPeers() ?? NO_SLOW_PEERS,
    });
    this.hostTransport = hostTransport;
    // 预建默认对端通道：它是**旧协议单访客**的兼容入口，也让离线假传输有出口。
    // 本版本访客会先「举手」（见 joinRoom），随后由命名通道接管；默认通道
    // 在首个命名 peer 建立时退役（submitCode），避免一条永远握不上手的空跑 PC。
    hostTransport.addPeer(DEFAULT_PEER);
    const host = new HostSession({
      transport: hostTransport,
      capacity,
      selfId: 'host',
      // 位置 / 补发走分类出站：预算与慢 peer 降级都在传输层生效
      sendOut: (data, cls, peerId) => {
        if (peerId !== undefined) hostTransport.sendOutTo(peerId, data, cls);
        else hostTransport.sendOut(data, cls);
      },
      // M2：位置帧按各成员最近已知位置做水平面 AOI 裁剪；位置未知者保留
      positionRecipients: (pos) => this.positionAudience(pos),
      // 访客位置到达：只记录给渲染面，不写世界、不参与权威
      onPeerPosition: (peerId, pos) => {
        this.remotePositions.set(peerId, pos);
      },
      // 访客提交的编辑写进宿主世界：用 applyRemoteEdit（不触发 editHook），避免二次广播
      applyLocal: (k, id, source) => {
        world.applyRemoteEdit(k, id, { persist: source === 'persist' });
      },
      // 世界身份（种子 + 行星尺寸）参与握手：不一致的访客被定向拒绝，不串世界
      world,
      // 未知类型帧出口（v3 PR-2）：核心不认识的 type 交给网络扩展点分发，
      // 自定义消息由此进入插件订阅者。
      onUnknownType: (from, type, body) => this.registry.dispatchCustom(from, type, body),
      // 访客上报的状态入表并转发给其他端（回给提交者的那一份由访客自行忽略）
      onPeerState: (peerId, state) => {
        this.acceptRemoteState(peerId, state);
        this.host?.publishState({ ...state, id: peerId });
      },
      // 攻击意图：交给外部仲裁器（core:multiplayer 装配根钩子）处理
      onAttackIntent: (from, intent) => this.emitGuestAttack(from, intent),
      onPickupIntent: (from, body) => this.emitGuestPickup(from, body),
      onDeathNotice: (from) => this.emitGuestDeathNotice(from),
      onPong: (from, nonce) => this.acceptPong(from, nonce),
      hostName,
      resumeGraceMs: this.resumeGraceMs,
      peerTimeoutMs: this.peerTimeoutMs,
      chatMinIntervalMs: this.chatMinIntervalMs,
      chatHistoryLimit: this.chatHistoryLimit,
      now: this.clock,
      onChat: (msg) => this.recordChat(msg),
      onPeerMigrated: (oldId, newId) => this.migratePeerTables(oldId, newId),
    });
    host.onNotice = (line) => this.log(line);
    this.host = host;
    this.transport = hostTransport;
    this.bindCustomSender();
    this.priorHook = world.editHook;
    this.publisher = (k, id, source) => host.publish(k, id, source);
    world.editHook = this.publisher;
    this.startPump();
    this.syncPositionPump(); // provider 可能先于开房注册
    this.syncPlayerStatePump();
    this.syncPingPump();
    this.log(`房间已创建（上限 ${capacity ?? 8} 人，等待对方加入）`);
  }

  /**
   * 加入房间：先把对方贴过来的信令喂进去，再启动访客会话。
   * @returns 解析并投递的信令消息条数（0 表示文本为空或不可解析）
   */
  joinRoom(world: LinkWorld, codeText: string, opts?: { name?: string }): number {
    if (this.isActive) return 0;
    this.world = world;
    // 先建传输（注册信令回调），再投递对方消息，顺序不能反
    const tag = this.guestClientId ?? newGuestTag();
    this.guestClientId = tag;
    this.guestName = opts?.name;
    this.selfPeerId = tag;
    const transport = this.createTransport('guest', true, tag);
    // 举手：告诉宿主「我是这个信标」，宿主据此为本端建一条独立 PC + offer。
    // 没有这一步就形成死锁——宿主不知道该给谁发 offer，而本端又在等 offer。
    // 空占位消息不携带 SDP / ICE，宿主只用它建链，不计入投递条数。
    this.guestSignaling.produce({ peer: tag });
    const session = this.createGuestSession(transport, world, opts?.name, tag);
    this.guest = session;
    this.priorHook = world.editHook;
    this.publisher = (k, id, source) => session.publish(k, id, source);
    world.editHook = this.publisher;
    const count = this.submitCode(codeText);
    session.start();
    this.bindCustomSender();
    // 访客不再本地推进火焰 / 作物 / 下落 / TNT：这些一律由宿主结算后同步过来
    this.releaseSimulation = acquireWorldSimulation(false);
    this.log('已加入：本机只接收世界的权威变化');
    this.startPump();
    this.syncPositionPump();
    this.syncPlayerStatePump();
    this.syncPingPump();
    return count;
  }

  /** v10：构造访客会话（首次加入与重连续传共用同一套回调接线） */
  private createGuestSession(
    transport: NetTransport,
    world: LinkWorld,
    name: string | undefined,
    tag: string,
  ): GuestSession {
    return new GuestSession({
      transport,
      world,
      name,
      peerId: tag,
      clientId: tag,
      onRemotePosition: (peerId, pos) => {
        this.remotePositions.set(peerId, pos);
      },
      onEntityEvent: (event) => this.emitEntityEvent(event),
      // 世界不一致 / 被宿主拒绝时的诊断出口
      onNotice: (line) => this.log(line),
      // 未知类型帧出口（v3 PR-2）：与宿主侧同一个口，自定义消息经网络扩展点分发。
      onUnknownType: (from, type, body) => this.registry.dispatchCustom(from, type, body),
      onRemoteState: (id, state) => this.acceptRemoteState(id, state),
      onDamage: (body) => this.emitRemoteDamage(body),
      onEntityHurt: (body) => this.emitRemoteEntityHurt(body),
      onPlayerDeath: (body) => this.emitRemotePlayerDeath(body),
      onPickupGranted: (body) => this.emitRemotePickupGranted(body),
      onPong: (from, nonce) => this.acceptPong(from || 'host', nonce),
      onKicked: (reason) => {
        this.log(`被房主移出：${reason}`);
        // 顺序要紧：dispose 会清空 kickedReason，所以先退干净再落原因，最后通知外部
        this.dispose();
        this.kickedReason = reason;
        this.onKickedCb?.(reason);
      },
      onChat: (msg) => this.recordChat(msg),
      onResumed: (body) => {
        this.log(
          body.resumed
            ? `已恢复会话（沿用原座位，续传水位 #${body.hostSeq}）`
            : `已重新接入房间（新座位，续传水位 #${body.hostSeq}）`,
        );
      },
    });
  }

  /**
   * v10：访客断线重连。保留稳定 clientId / peerId 与本地已应用水位，重建传输与
   * 会话后发送 RESUME（而不是 HELLO），由宿主按缺口续传。手工信令形态下需要重新
   * 交换一轮信令：本方法会重新举手并产出新的待搬运信令（`code()` 可读）。
   * @param codeText 可选：直接投递对方新一轮信令
   * @returns 投递的信令条数
   */
  resumeRoom(world?: LinkWorld, codeText = ''): number {
    if (!this.isActive || !this.guest || this.role !== 'guest') return 0;
    const old = this.guest;
    const have = old.resumePoint;
    const tag = this.selfPeerId;
    const targetWorld = world ?? this.world;
    if (!targetWorld) return 0;
    this.world = targetWorld;
    try {
      old.close();
    } catch {
      /* 旧传输可能已断开：关闭失败不影响重建 */
    }
    this.guestSignaling.clear();
    this.produced.clear();
    const transport = this.createTransport('guest', true, tag);
    this.guestSignaling.produce({ peer: tag });
    const session = this.createGuestSession(transport, targetWorld, this.guestName, tag);
    this.guest = session;
    this.publisher = (k, id, source) => session.publish(k, id, source);
    targetWorld.editHook = this.publisher;
    const count = this.submitCode(codeText);
    session.resume(have);
    this.bindCustomSender();
    // 重连后重新推送一次位置与状态（新宿主 / 新座位可能没有旧值）
    this.lastSent = null;
    this.lastSentState = null;
    this.log(`已发起重连：从水位 #${have} 续传`);
    return count;
  }

  /**
   * 接入本端位置源（宿主与访客都适用）。传入 null 关闭同步。
   * 面板开关不影响它——只要还在房间里，位置就该持续同步。
   */
  setLocalPositionProvider(provider: (() => PositionSample | null) | null): void {
    this.positionProvider = provider;
    this.lastSent = null;
    this.syncPositionPump();
  }

  // ---------- 玩家状态（v5） ----------

  /**
   * 接入本端玩家状态源（宿主与访客都适用，v5）。返回 null 表示不同步。
   * 采样值只取生命 / 饥饿 / 护甲；`id` 由链路填（宿主 'host'，访客为本端信标）。
   */
  setPlayerStateProvider(provider: (() => PlayerStateSample | null) | null): void {
    this.playerStateProvider = provider;
    this.lastSentState = null;
    this.syncPlayerStatePump();
  }

  /** 远端玩家状态表（键 = 对端 id；不含本端） */
  getPlayerStates(): ReadonlyMap<string, PlayerStateSample> {
    return this.remotePlayerStates;
  }

  /**
   * 标记某对端死亡（v6）：把权威表现值压到 0 血，供 HUD / 后续重生对照。
   * 不删除表项——重生后该 peer 的状态帧会自然覆盖回正常值。
   */
  markPlayerDead(id: string): void {
    const prev = this.remotePlayerStates.get(id);
    const next: PlayerStateSample = { hp: 0, food: prev?.food ?? 0, armor: prev?.armor ?? 0 };
    this.remotePlayerStates.set(id, next);
    this.emitPlayerState(id, next);
  }

  /** 订阅远端玩家状态变化（ HUD 用）；返回退订函数 */
  onPlayerState(listener: (id: string, state: PlayerStateSample) => void): () => void {
    this.playerStateListeners.add(listener);
    return () => {
      this.playerStateListeners.delete(listener);
    };
  }

  private emitPlayerState(id: string, state: PlayerStateSample): void {
    for (const listener of [...this.playerStateListeners]) listener(id, state);
  }

  /** 按当前状态（有无采样源 / 是否已开房）启停玩家状态定时器 */
  private syncPlayerStatePump(): void {
    if (!this.playerStateProvider || !this.isActive || this.playerStateIntervalMs <= 0) {
      this.stopPlayerStatePump();
      return;
    }
    if (this.playerStateTimer === 0) {
      this.playerStateTimer = setInterval(
        () => this.samplePlayerState(),
        this.playerStateIntervalMs,
      ) as unknown as number;
    }
  }

  private stopPlayerStatePump(): void {
    if (this.playerStateTimer !== 0) {
      clearInterval(this.playerStateTimer);
      this.playerStateTimer = 0;
    }
  }

  /** 采一次本端状态：与上次相同则不发（变化触发 + 低频兜底由定时器周期保证） */
  private samplePlayerState(): void {
    const sample = this.playerStateProvider?.();
    if (!sample) return;
    const state: PlayerStateSample = {
      hp: Math.round(sample.hp),
      food: Math.round(sample.food),
      armor: Math.round(sample.armor),
    };
    const last = this.lastSentState;
    if (last && last.hp === state.hp && last.food === state.food && last.armor === state.armor) return;
    this.lastSentState = state;
    const body: PlayerStateBody = { ...state, id: this.selfPeerId };
    if (this.host) this.host.publishState(body);
    else this.guest?.publishState(body);
  }

  // ---------- v10 房间聊天 ----------

  /**
   * 发送一条房间聊天（宿主 / 访客通用）。未开房或空白文本返回 null。
   * 返回本地权威 / 乐观消息（宿主自己的消息 id='host'，访客消息由宿主回写 id/name）。
   */
  sendChat(text: string): ChatBody | null {
    if (!this.isActive) return null;
    if (this.host) {
      const msg = this.host.publishChatText(text, this.roomHostName);
      if (msg) this.recordChat(msg);
      return msg;
    }
    if (this.guest) {
      const msg = this.guest.sendChat(text);
      if (msg) this.recordChat(msg);
      return msg;
    }
    return null;
  }

  /** 本地聊天史（最近 `chatHistoryLimit` 条，按时间顺序） */
  getChatLog(): readonly ChatBody[] {
    return this.chatLog;
  }

  /** 订阅新聊天消息；返回退订函数 */
  onChat(listener: (msg: ChatBody) => void): () => void {
    this.chatListeners.add(listener);
    return () => {
      this.chatListeners.delete(listener);
    };
  }

  private recordChat(msg: ChatBody): void {
    const mid = msg.mid;
    if (mid) {
      if (this.seenChatMids.has(mid)) return;
      this.seenChatMids.add(mid);
      this.chatMidOrder.push(mid);
      // 只保留最近 256 个 mid 做去重，防止长会话无界增长
      if (this.chatMidOrder.length > 256) {
        const old = this.chatMidOrder.shift();
        if (old) this.seenChatMids.delete(old);
      }
    }
    this.chatLog.push(msg);
    if (this.chatLog.length > this.chatHistoryLimit) {
      this.chatLog.splice(0, this.chatLog.length - this.chatHistoryLimit);
    }
    for (const listener of [...this.chatListeners]) listener(msg);
  }

  /** v10：同一 clientId 迁移座位键时，把表现层表一起改名（位置 / 状态 / RTT / 信令桶） */
  private migratePeerTables(oldId: string, newId: string): void {
    if (oldId === newId) return;
    const move = <T>(map: Map<string, T>): void => {
      const v = map.get(oldId);
      if (v === undefined) return;
      map.delete(oldId);
      map.set(newId, v);
    };
    move(this.remotePositions);
    move(this.remotePlayerStates);
    move(this.pings);
    const bucket = this.produced.get(oldId);
    if (bucket) {
      this.produced.delete(oldId);
      this.bucket(newId).push(...bucket);
    }
    this.log(`成员标识迁移：${oldId} → ${newId}`);
  }

  // ---------- v7 时延探测 ----------

  /** 每 peer 最近一次 RTT（毫秒）；未收到应答前不含该 peer */
  getPings(): ReadonlyMap<string, number> {
    return this.pings;
  }

  /** 订阅 RTT 更新（面板用）；返回退订函数 */
  onPing(listener: (id: string, rtt: number) => void): () => void {
    this.pingListeners.add(listener);
    return () => {
      this.pingListeners.delete(listener);
    };
  }

  private syncPingPump(): void {
    if (!this.isActive || this.pingIntervalMs <= 0) {
      if (this.pingTimer !== 0) clearInterval(this.pingTimer);
      this.pingTimer = 0;
      return;
    }
    // 不立即发第一炮：开房瞬间帧多，交给第一个间隔（也避免单测里多出意外帧）
    if (this.pingTimer === 0) {
      this.pingTimer = setInterval(() => this.sendPingNow(), this.pingIntervalMs) as unknown as number;
    }
  }

  private sendPingNow(): void {
    if (!this.isActive) return;
    this.lastPingNonce = (this.lastPingNonce + 1) % 0xffffffff || 1;
    this.lastPingAt = performance.now();
    if (this.host) this.host.sendPing(this.lastPingNonce);
    else this.guest?.sendPing(this.lastPingNonce);
  }

  private acceptPong(from: string, nonce: number): void {
    if (nonce !== this.lastPingNonce || !this.lastPingAt) return;
    const rtt = Math.max(0, performance.now() - this.lastPingAt);
    this.pings.set(from, rtt);
    for (const l of [...this.pingListeners]) l(from, rtt);
  }

  // ---------- v6 战斗事件（链路只搬运，仲裁由装配根注入） ----------

  /** 宿主侧：订阅访客攻击意图；返回退订函数 */
  onGuestAttack(listener: (from: string, intent: AttackIntentBody) => void): () => void {
    this.guestAttackListeners.add(listener);
    return () => {
      this.guestAttackListeners.delete(listener);
    };
  }

  /** 访客侧：上报一次攻击意图给宿主（未加入时静默丢弃） */
  sendAttackIntent(intent: AttackIntentBody): void {
    if (!this.isActive || !this.guest) return;
    this.guest.sendAttackIntent(intent);
  }

  /** 宿主侧：广播伤害结算 / 实体受伤 / 玩家死亡（未开房时静默丢弃） */
  sendDamage(body: DamageBody): void {
    this.host?.publishDamage(body);
  }

  sendEntityHurt(body: EntityHurtBody): void {
    this.host?.publishEntityHurt(body);
  }

  sendPlayerDeath(body: PlayerDeathBody): void {
    this.host?.publishPlayerDeath(body);
  }

  // ---------- v9 房间权限 ----------

  /** 被踢原因（面板显式提示用）；正常游玩为 null */
  getKickedReason(): string | null {
    return this.kickedReason;
  }

  /**
   * 房主移出指定访客。权限：仅宿主、且链路活跃；否则返回 false（权威边界与
   * 攻击仲裁一致——客户端不能越权操作）。
   */
  kickPeer(peerId: string, reason = '被房主移出'): boolean {
    if (!this.isActive || !this.host) {
      this.log('只有房主可以移出成员');
      return false;
    }
    try {
      this.host.kickPeer(peerId, reason);
    } catch (e) {
      this.log(`移出失败：${String(e)}`);
      return false;
    }
    if (this.transport instanceof HostTransport) this.transport.removePeer(peerId);
    this.produced.delete(peerId); // 掉线/移出后其待发桶不得再进聚合串
    this.remotePositions.delete(peerId);
    this.remotePlayerStates.delete(peerId);
    this.pings.delete(peerId);
    this.log(`已移出 ${peerId}：${reason}`);
    return true;
  }

  /**
   * v10：房主禁言 / 解除禁言指定访客（权威边界同 kickPeer：仅宿主可调用）。
   * 被禁言访客的聊天帧由宿主丢弃并计数；成员快照会带 muted 标记广播全房间。
   */
  mutePeer(peerId: string, muted = true): boolean {
    if (!this.isActive || !this.host) {
      this.log('只有房主可以禁言成员');
      return false;
    }
    const ok = this.host.setMuted(peerId, muted);
    if (ok) this.log(`${muted ? '已禁言' : '已解除禁言'} ${peerId}`);
    return ok;
  }

  /** v10：指定成员是否被禁言（宿主侧查询权威状态；访客侧返回 false） */
  isPeerMuted(peerId: string): boolean {
    return this.host?.isMuted(peerId) ?? false;
  }

  // ---------- v6 联机拾取 ----------

  /** 宿主侧：订阅访客的拾取意图；返回退订函数 */
  onGuestPickup(listener: (from: string, body: PickupIntentBody) => void): () => void {
    this.guestPickupListeners.add(listener);
    return () => {
      this.guestPickupListeners.delete(listener);
    };
  }

  /** 访客侧：上报拾取意图（未加入时静默丢弃） */
  sendPickupIntent(body: PickupIntentBody): void {
    if (!this.isActive || !this.guest) return;
    this.guest.sendPickupIntent(body);
  }

  /** 宿主侧：广播拾取结算 */
  sendPickupGranted(body: PickupGrantedBody): void {
    this.host?.publishPickupGranted(body);
  }

  /** 宿主侧：订阅访客死亡宣告；返回退订函数 */
  onGuestDeath(listener: (from: string) => void): () => void {
    this.guestDeathListeners.add(listener);
    return () => {
      this.guestDeathListeners.delete(listener);
    };
  }

  /** 访客侧：本地死亡后通知宿主（未加入时静默丢弃） */
  sendDeathNotice(): void {
    if (!this.isActive || !this.guest) return;
    this.guest.sendDeathNotice();
  }

  private emitGuestDeathNotice(from: string): void {
    for (const l of [...this.guestDeathListeners]) l(from);
  }

  /** 订阅拾取结算：只有 by 与本端标识一致的才入包 */
  onRemotePickupGranted(listener: (body: PickupGrantedBody) => void): () => void {
    this.pickupGrantedListeners.add(listener);
    return () => {
      this.pickupGrantedListeners.delete(listener);
    };
  }

  private emitGuestPickup(from: string, body: PickupIntentBody): void {
    for (const l of [...this.guestPickupListeners]) l(from, body);
  }

  private emitRemotePickupGranted(body: PickupGrantedBody): void {
    for (const l of [...this.pickupGrantedListeners]) l(body);
  }

  /** 订阅宿主广播的伤害 / 实体受伤 / 玩家死亡（两端通用） */
  onRemoteDamage(listener: (body: DamageBody) => void): () => void {
    this.damageListeners.add(listener);
    return () => {
      this.damageListeners.delete(listener);
    };
  }

  onRemoteEntityHurt(listener: (body: EntityHurtBody) => void): () => void {
    this.entityHurtListeners.add(listener);
    return () => {
      this.entityHurtListeners.delete(listener);
    };
  }

  onRemotePlayerDeath(listener: (body: PlayerDeathBody) => void): () => void {
    this.playerDeathListeners.add(listener);
    return () => {
      this.playerDeathListeners.delete(listener);
    };
  }

  private emitGuestAttack(from: string, intent: AttackIntentBody): void {
    for (const l of [...this.guestAttackListeners]) l(from, intent);
  }

  private emitRemoteDamage(body: DamageBody): void {
    for (const l of [...this.damageListeners]) l(body);
  }

  private emitRemoteEntityHurt(body: EntityHurtBody): void {
    for (const l of [...this.entityHurtListeners]) l(body);
  }

  private emitRemotePlayerDeath(body: PlayerDeathBody): void {
    for (const l of [...this.playerDeathListeners]) l(body);
  }

  /** 收到的远端状态入表并通知订阅者；宿主侧同时转发给其他端（表内只留数值，不带 id） */
  private acceptRemoteState(id: string, state: PlayerStateSample): void {
    const sample: PlayerStateSample = { hp: state.hp, food: state.food, armor: state.armor };
    this.remotePlayerStates.set(id, sample);
    this.emitPlayerState(id, sample);
  }

  /** 按当前状态（有无采样源 / 是否已开房）启停位置定时器 */
  private syncPositionPump(): void {
    if (!this.positionProvider || !this.isActive || this.positionIntervalMs <= 0) {
      this.stopPositionPump();
      return;
    }
    if (this.positionTimer === 0) {
      this.positionTimer = setInterval(() => this.samplePosition(), this.positionIntervalMs) as unknown as number;
    }
  }

  /** 他端最新位置表（渲染层每帧读取；不消费、不逐出，掉线由渲染层超时剔除） */
  getRemotePositions(): ReadonlyMap<string, NetPosition> {
    return this.remotePositions;
  }

  /** 订阅实体事件（镜像池用）；返回退订函数 */
  onEntityEvent(listener: (event: EntityNetEvent) => void): () => void {
    this.entityListeners.add(listener);
    return () => {
      this.entityListeners.delete(listener);
    };
  }

  private emitEntityEvent(event: EntityNetEvent): void {
    for (const listener of [...this.entityListeners]) listener(event);
  }

  /** M2：位置帧收件人——按各成员最近已知位置做水平面 AOI 裁剪；未知者保留。 */
  private positionAudience(pos: NetPosition): string[] {
    const out: string[] = [];
    for (const m of this.host?.memberList ?? []) {
      const remote = this.remotePositions.get(m.id);
      if (!remote || isWithinAoi(pos.x, pos.z, remote.x, remote.z, this.aoiRadius)) out.push(m.id);
    }
    return out;
  }

  /** M2：实体位移收件人——键为 peerId；位置未知者标 null，由广播器整收不裁剪。 */
  private entityAudiences(): AudiencePoint[] {
    const out: AudiencePoint[] = [];
    for (const m of this.host?.memberList ?? []) {
      const remote = this.remotePositions.get(m.id);
      out.push(remote ? { id: m.id, x: remote.x, z: remote.z } : { id: m.id, x: null, z: null });
    }
    return out;
  }

  /** M2：实体位移定向发送（单访客 / 测试假传输无聚合定向能力时退回整播）。 */
  private sendEntityFrameTo(peerId: string, data: Uint8Array): void {
    const t = this.transport;
    if (t instanceof HostTransport) {
      t.sendOutTo(peerId, data, 'entity');
    } else {
      this.sendEntityFrame(data);
    }
  }

  /** M2：单次实体位移扫描 + 按收件人裁剪分发（替代广播器的全局 tick）。 */
  private tickEntityMoves(broadcaster: HostEntityBroadcaster): void {
    if (!this.isActive) return;
    const audiences = this.entityAudiences();
    if (audiences.length === 0) return;
    broadcaster.tickTo(audiences, (peerId, data) => this.sendEntityFrameTo(peerId, data));
  }

  /**
   * 原始数据出口：实体帧只有宿主广播（访客不上报实体），因此不加方向参数。
   * 未开房 / 无传输时静默丢弃，避免面板空转时产生无意义报错。
   */
  sendEntityFrame(data: Uint8Array): void {
    if (!this.isActive) return;
    const t = this.transport;
    // 实体增量是非关键帧：多访客下经预算与慢 peer 降级；单访客路径不变
    if (t instanceof HostTransport) {
      t.sendOut(data, 'entity');
    } else if (t?.sendOn) {
      t.sendOn('live', data);
    } else {
      t?.send(data);
    }
  }

  /** v8：生成事件入队（窗口内合并成一帧，省帧头与逐条调用） */
  private queueEntitySpawn(event: EntitySpawnEvent): void {
    if (!this.isActive) return;
    this.pendingSpawns.push(event);
    if (this.entityBatchTimer === 0) {
      this.entityBatchTimer = setInterval(
        () => this.flushEntityBatch(),
        MultiplayerLink.ENTITY_BATCH_MS,
      ) as unknown as number;
    }
  }

  /** v8：移除事件入队 */
  private queueEntityDespawn(event: EntityDespawnEvent): void {
    if (!this.isActive) return;
    this.pendingDespawns.push(event);
    if (this.entityBatchTimer === 0) {
      this.entityBatchTimer = setInterval(
        () => this.flushEntityBatch(),
        MultiplayerLink.ENTITY_BATCH_MS,
      ) as unknown as number;
    }
  }

  /** v8：冲刷批量窗口；单条仍用单帧编码器（避免为小改动多绕一层） */
  private flushEntityBatch(): void {
    const spawns = this.pendingSpawns.splice(0);
    const despawns = this.pendingDespawns.splice(0);
    if (spawns.length === 1) {
      const e = spawns[0];
      const frame = encodeEntitySpawn(e.kind, e.netId, e.typeId, e, e.yaw, { baby: e.baby });
      if (frame) this.sendEntityFrame(frame);
    } else if (spawns.length > 1) {
      const frame = encodeEntitySpawnBatch(spawns);
      if (frame) this.sendEntityFrame(frame);
    }
    if (despawns.length === 1) {
      const frame = encodeEntityDespawn(despawns[0].kind, despawns[0].netId);
      if (frame) this.sendEntityFrame(frame);
    } else if (despawns.length > 1) {
      const frame = encodeEntityDespawnBatch(despawns);
      if (frame) this.sendEntityFrame(frame);
    }
    if (this.pendingSpawns.length === 0 && this.pendingDespawns.length === 0 && this.entityBatchTimer !== 0) {
      clearInterval(this.entityBatchTimer);
      this.entityBatchTimer = 0;
    }
  }

  /**
   * 接线宿主实体源（v6 起）：生成 / 移除经批量窗口发帧，位移增量交给广播器周期扫描。
   * 仅在「已是宿主且活跃」时生效；返回反接线函数（把钩子还原为 null）。
   * 幂等：重复调用（如多次点「开房」）不会叠加 broadcaster 定时器。
   */
  syncHostEntities(source: HostEntitySource): () => void {
    if (!this.isActive || !this.host) return () => {};
    if (this.stopEntitySync) return this.stopEntitySync;
    source.setMobSpawned((e) =>
      this.queueEntitySpawn({
        kind: ENTITY_KIND.MOB,
        netId: e.netId,
        typeId: e.typeId,
        x: e.pos.x,
        y: e.pos.y,
        z: e.pos.z,
        yaw: e.yaw,
        baby: !!e.baby,
      }),
    );
    source.setMobDespawned((netId) => this.queueEntityDespawn({ kind: ENTITY_KIND.MOB, netId }));
    source.setDropSpawned((d) =>
      this.queueEntitySpawn({
        kind: ENTITY_KIND.DROP,
        netId: d.netId,
        typeId: d.name,
        x: d.pos.x,
        y: d.pos.y,
        z: d.pos.z,
        yaw: 0,
        baby: false,
      }),
    );
    source.setDropRemoved((netId) => this.queueEntityDespawn({ kind: ENTITY_KIND.DROP, netId }));
    // 位移不走广播器自带定时器：改由编排按 200ms 手动驱动 tickTo，逐收件人裁剪
    const broadcaster = new HostEntityBroadcaster(undefined, {
      eachMob: source.eachMob,
      eachDrop: source.eachDrop,
    });
    if (this.entityMoveTimer === 0) {
      this.entityMoveTimer = setInterval(
        () => this.tickEntityMoves(broadcaster),
        MultiplayerLink.ENTITY_MOVE_MS,
      ) as unknown as number;
    }
    const stop = (): void => {
      if (this.entityMoveTimer !== 0) {
        clearInterval(this.entityMoveTimer);
        this.entityMoveTimer = 0;
      }
      // v8：停掉批量窗口定时器，并把窗口内剩余事件立刻冲出去（不丢事件）
      if (this.entityBatchTimer !== 0) {
        clearInterval(this.entityBatchTimer);
        this.entityBatchTimer = 0;
      }
      this.flushEntityBatch();
      source.setMobSpawned(null);
      source.setMobDespawned(null);
      source.setDropSpawned(null);
      source.setDropRemoved(null);
      if (this.stopEntitySync === stop) this.stopEntitySync = null;
    };
    // dispose 时由 link 自己收线，调用方不必记得归还
    this.stopEntitySync = stop;
    return stop;
  }

  /** 单次位置采样（定时器驱动；测试可直接调） */
  samplePosition(): void {
    if (!this.positionProvider || !this.isActive) return;
    const s = this.positionProvider();
    if (!s) return;
    if (this.lastSent && !positionChanged(this.lastSent, s)) return;
    this.lastSent = s;
    if (this.host) this.host.publishPosition({ ...s });
    else if (this.guest) this.guest.publishPosition({ ...s });
  }

  /** 启动后台心跳：信令出入站刷新 + 丢包补发 + 掉线成员清理，独立于面板是否可见 */
  private startPump(): void {
    if (this.pumpTimer !== 0 || this.pumpIntervalMs <= 0) return;
    this.pumpTimer = setInterval(() => this.pumpOnce(), this.pumpIntervalMs) as unknown as number;
  }

  private stopPump(): void {
    clearInterval(this.pumpTimer as unknown as Parameters<typeof clearInterval>[0]);
    this.pumpTimer = 0;
  }

  private stopPositionPump(): void {
    if (this.positionTimer === 0) return;
    clearInterval(this.positionTimer as unknown as Parameters<typeof clearInterval>[0]);
    this.positionTimer = 0;
  }

  /** 单次泵（面板 / 测试可直接调，不必等定时器） */
  pump(): void {
    this.pumpOnce();
  }

  private pumpOnce(): void {
    this.tick(); // 收拢本地新产生的信令
    this.guest?.tick(); // 向宿主上报已应用水位（丢了就补）
    // 宿主：清理已断开的 peer（不影响其他在线访客）。
    // v10：断线先保留座位（宽限期内可续传），到期才真正除名并清表现层表。
    if (this.hostTransport) {
      const now = this.clock();
      for (const peerId of this.hostTransport.pollDeadPeers()) {
        this.hostTransport.removePeer(peerId);
        this.produced.delete(peerId); // 同 kickPeer：桶随通道一起消失
        if (this.host?.suspendPeer(peerId)) {
          this.log(`成员断线（保留座位等待重连）：${peerId}`);
        } else {
          this.remotePositions.delete(peerId);
          this.remotePlayerStates.delete(peerId);
          this.pings.delete(peerId);
          this.log(`成员已离开：${peerId}`);
        }
      }
      // v10：心跳失联判定——超过 peerTimeoutMs 没收到任何帧的在线成员同样进入重连宽限
      for (const peerId of this.host?.pollTimeouts(now) ?? []) {
        this.hostTransport.removePeer(peerId);
        this.produced.delete(peerId);
        if (this.host?.suspendPeer(peerId)) {
          this.log(`成员心跳超时（保留座位等待重连）：${peerId}`);
        }
      }
      // v10：宽限期到期的断线座位真正移除
      for (const peerId of this.host?.expireSeats(now) ?? []) {
        this.remotePositions.delete(peerId);
        this.remotePlayerStates.delete(peerId);
        this.pings.delete(peerId);
        this.produced.delete(peerId);
        this.log(`成员座位已过期：${peerId}`);
      }
    }
    // 通道已建立后，offer/answer/ICE 都成了历史：清空累积串，避免面板里的 base64 越拉越长。
    // 宿主多访客下必须**逐 peer** 判断：A 已连通不代表 B 握手中途不再需要它的候选。
    if (this.hostTransport) {
      for (const [peerId, bucket] of this.produced) {
        trimSignalsWhenConnected(this.hostTransport.channelOf(peerId), bucket);
      }
    } else {
      const channel = this.transport?.state?.().channel;
      for (const bucket of this.produced.values()) trimSignalsWhenConnected(channel, bucket);
    }
  }

  /**
   * 取走待搬运的信令文本（复制给对方用）。
   * @param peerId 多访客时可只取某个 peer 的那一份；省略则汇总全部（单访客与旧用法一致）。
   */
  code(peerId?: string): string {
    this.tick();
    const out: SignalMessage[] = [];
    if (peerId === undefined) {
      for (const bucket of this.produced.values()) out.push(...bucket);
    } else {
      const bucket = this.produced.get(peerId);
      if (bucket) out.push(...bucket);
    }
    return encodeSignals(out);
  }

  /** 粘贴对方发来的信令文本；返回实际投递条数 */
  submitCode(text: string): number {
    const messages = decodeSignals(text);
    let delivered = 0;
    if (this.role === 'host' && this.hostTransport) {
      // 按 `peer` 标签路由到对应 PeerConnection；无标签归入默认对端（旧格式兼容）
      for (const msg of messages) {
        const peerId = msg.peer ?? DEFAULT_PEER;
        if (!msg.description && !msg.candidate) {
          // 举手占位：只有信标、没有 SDP / ICE。它唯一的作用是让宿主为本端
          // 建链；不计入投递条数，也不喂给传输层（无事可处理）。
          if (peerId !== DEFAULT_PEER) this.adoptNamedPeer(peerId);
          continue;
        }
        // 无标签 SDP / ICE 只可能来自旧协议访客：标记默认通道「被用过」，
        // 之后即便来了命名访客也不得把它退役（旧访客优先）。
        if (peerId === DEFAULT_PEER) this.defaultPeerUsed = true;
        if (!this.hostTransport.hasPeer(peerId)) this.hostTransport.addPeer(peerId);
        const signaling = this.hostTransport.signalingOf(peerId);
        if (signaling) {
          signaling.deliverRemote(msg);
          delivered += 1;
        }
      }
    } else {
      // 只接受发给本端的信令。宿主预建的默认通道发的是**无标签** offer，
      // 收下它必然错配（answer 会带着本端标签回到另一条 PC，直接
      // setRemoteDescription 失败）；本版本宿主只为举过手的信标建链，
      // 因此过滤掉非本端标签即可让每条 PC 的 offer/answer 往返闭合。
      let ignored = 0;
      for (const msg of messages) {
        if (msg.peer !== this.selfPeerId) {
          ignored += 1;
          continue;
        }
        this.guestSignaling.deliverRemote(msg);
        delivered += 1;
      }
      if (ignored > 0) this.log(`已忽略 ${ignored} 条非本端信令`);
    }
    if (delivered > 0) this.log(`已投递 ${delivered} 条信令`);
    return delivered;
  }

  /**
   * 命名 peer 的首条占位到达：本端建链，并让预建的默认通道退役。
   * 默认通道发的是无标签 offer，只有旧协议访客会用；它一旦收到带标签的
   * 消息就说明对面是本版本访客，那条空跑 PC 只剩浪费，关掉即可。
   * 但旧访客已经用过它（defaultPeerUsed）或它已握上手时不拆，兼容混合房间。
   */
  private adoptNamedPeer(peerId: string): void {
    if (!this.hostTransport) return;
    this.hostTransport.addPeer(peerId); // 幂等：已建则原样取回
    // 退役条件：默认通道既没被旧访客用过，也没握上手。注意不能在
    // hasPeer(peerId) 时提前 return——否则「先收带标签 SDP、后收占位」
    // 的顺序下僵尸 PC 永远留着。
    if (this.defaultPeerUsed) return;
    const fallbackChannel = this.hostTransport.channelOf(DEFAULT_PEER);
    if (fallbackChannel === undefined || fallbackChannel === 'open') return;
    this.hostTransport.removePeer(DEFAULT_PEER);
    this.produced.delete(DEFAULT_PEER);
    // 这行同时是实机冒烟的观测点：确认空跑的默认通道真的被回收了
    this.log('默认通道已退役：命名对端接管');
  }

  /** 面板定时轮询：收集本地新产生的信令，按 peer 分桶 */
  tick(): void {
    if (this.hostTransport) {
      for (const msg of this.hostTransport.drainSignals()) {
        this.bucket(msg.peer ?? DEFAULT_PEER).push(msg);
      }
      return;
    }
    for (const msg of this.guestSignaling.drain()) this.bucket(DEFAULT_PEER).push(msg);
  }

  private bucket(peerId: string): SignalMessage[] {
    let bucket = this.produced.get(peerId);
    if (!bucket) {
      bucket = [];
      this.produced.set(peerId, bucket);
    }
    return bucket;
  }

  status(): LinkStatus {
    const state = this.transport?.state?.();
    const role = this.role;
    const capacity = this.host ? this.capacity : 0;
    return {
      role,
      signaling: state?.signaling ?? 'new',
      connection: state?.connection ?? 'new',
      channel: state?.channel ?? 'new',
      progress: role === 'host' ? (this.host?.head ?? 0) : (this.guest?.watermark ?? 0),
      buffered: this.host?.bufferedEdits ?? 0,
      rejected: (this.host?.rejected ?? 0) + (this.guest?.rejected ?? 0),
      roleName: role === 'host' ? '宿主' : role === 'guest' ? '访客' : '未连接',
      members: this.host ? this.host.memberList : (this.guest?.memberList ?? []),
      peers: this.hostTransport?.peerIds ?? [],
      capacity,
      outbound: this.hostTransport?.outboundStats() ?? null,
      slowPeers: this.host ? [...this.host.slowPeers()] : [],
      reconnecting: this.host ? this.host.reconnectingPeers : [],
      resumed: this.guest?.resumedInfo?.resumed ?? false,
      selfMuted: this.guest?.muted ?? false,
      logs: [...this.logs],
    };
  }

  dispose(): void {
    this.stopPump();
    this.stopPositionPump();
    if (this.entityMoveTimer !== 0) {
      clearInterval(this.entityMoveTimer);
      this.entityMoveTimer = 0;
    }
    this.positionProvider = null;
    this.lastSent = null;
    this.remotePositions.clear();
    this.stopEntitySync?.();
    this.stopEntitySync = null;
    this.kickedReason = null;
    this.entityListeners.clear();
    this.guestAttackListeners.clear();
    this.damageListeners.clear();
    this.entityHurtListeners.clear();
    this.playerDeathListeners.clear();
    this.pingListeners.clear();
    this.guestPickupListeners.clear();
    this.pickupGrantedListeners.clear();
    this.guestDeathListeners.clear();
    this.releaseSimulation?.();
    this.releaseSimulation = null;
    this.stopPlayerStatePump();
    this.chatLog = [];
    this.chatListeners.clear();
    this.seenChatMids.clear();
    this.chatMidOrder.length = 0;
    this.guestClientId = null;
    this.guestName = undefined;
    if (this.pingTimer !== 0) {
      clearInterval(this.pingTimer);
      this.pingTimer = 0;
    }
    this.pings.clear();
    this.remotePlayerStates.clear();
    this.lastSentState = null;
    // 自定义消息通道随链路关闭失效：先卸载发送口，避免下一间房串用旧传输
    if (this.customSender) {
      this.registry.detachSender(this.customSender);
      this.customSender = null;
    }
    // editHook 是单槽位：只在「当前仍是我们挂的那个」时还原，避免踩掉其他占用者
    if (this.world && this.publisher && this.world.editHook === this.publisher) {
      this.world.editHook = this.priorHook;
    }
    this.publisher = null;
    // 访客信令不清空的话，被踢后复用同一 link 再 join 会把带旧 tag 的
    // answer / candidate 发给新宿主，宿主据此建一条幻影通道。
    this.guestSignaling.clear();
    // 宿主卸载 = 关房：发 ROOM_CLOSED 让全房间按「房间已关」处理；访客退出仍发 BYE
    this.host?.close(true);
    this.guest?.close();
    this.transport?.close();
    this.hostTransport = null;
    this.host = null;
    this.guest = null;
    this.transport = null;
    this.world = null;
    this.produced.clear();
  }

  /**
   * 建一条对端传输。测试注入优先；生产经网络扩展点按 `transportId` 解析（v3 PR-2），
   * 编排层因此不再 import 任何具体传输实现。
   */
  private createTransport(selfId: string, polite: boolean, tag?: string): NetTransport {
    const isGuest = selfId === 'guest';
    if (this.transportFactory) {
      const transport = this.transportFactory(
        selfId,
        polite,
        isGuest ? 'host' : DEFAULT_PEER,
        isGuest ? this.guestSignaling : undefined,
      );
      this.transport = transport;
      return transport;
    }
    const transport = this.registry.createTransport(this.transportId, {
      selfId,
      polite,
      peerId: isGuest ? 'host' : DEFAULT_PEER,
      // 访客带本端信标，宿主据此区分多个访客；单访客（默认）不带标签，文本逐字节兼容
      tag: isGuest ? tag : undefined,
      signaling: this.guestSignaling,
      log: (line) => this.log(line),
    });
    this.transport = transport;
    return transport;
  }

  /**
   * 把当前传输挂为自定义消息发送口（自定义帧与核心帧共用同一信封）。
   * 重复调用先卸载旧口，避免同一传输被挂两次。
   */
  private bindCustomSender(): void {
    if (this.customSender) {
      this.registry.detachSender(this.customSender);
      this.customSender = null;
    }
    const transport = this.transport;
    if (!transport) return;
    const sender: NetCustomSender = {
      send: (type, body) => transport.send(encodeCustomMessage(type, body)),
    };
    this.registry.attachSender(sender);
    this.customSender = sender;
  }

  /** 可选日志出口：插件把它接到统一 LogService（v3 日志工具） */
  private logSink: ((line: string) => void) | null = null;

  setLogSink(sink: ((line: string) => void) | null): void {
    this.logSink = sink;
  }

  private log(line: string): void {
    this.logs.push(line);
    if (this.logs.length > LOG_LIMIT) this.logs.splice(0, this.logs.length - LOG_LIMIT);
    try {
      this.logSink?.(line);
    } catch (e) {
      console.error('[mp] 日志出口异常', e);
    }
  }
}
