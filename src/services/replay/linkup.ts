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
import { DEFAULT_PEER, HostTransport } from './hostTransport';
import { acquireWorldSimulation } from './policy';
import { decodeSignals, encodeSignals, ManualSignaling, RtcTransport, type SignalMessage } from './rtcTransport';
import { DEFAULT_ROOM_CAPACITY, GuestSession, HostSession } from './session';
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
  /** 在线成员（多访客；不含宿主） */
  readonly members: readonly { id: string; name: string }[];
  /** 已建立的 peer 通道（含默认 peer），用于面板区分信令槽位 */
  readonly peers: readonly string[];
  /** 人数上限（未开房为 0） */
  readonly capacity: number;
  readonly logs: readonly string[];
}

const LOG_LIMIT = 8;

/**
 * 编排只需要世界的两个面：本机编辑外发钩子、远端编辑回放入口。
 * `World` 天然满足；测试用存根也能满足，避免把整个引擎拖进单测。
 */
export interface LinkWorld {
  applyRemoteEdit(k: string, id: BlockId, opts?: { persist?: boolean }): boolean;
  editHook?: ((k: string, id: BlockId, source: EditSource) => void) | undefined;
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
  readonly transportFactory?: TransportFactory;
  /**
   * 心跳间隔（毫秒）：收集本地信令 + 访客上报进度 / 宿主补发缺口。
   * 单测传 0 可关掉定时器；生产默认 500ms。
   */
  readonly pumpIntervalMs?: number;
  /** 房间默认选项（宿主侧） */
  readonly room?: RoomOptions;
}

export class MultiplayerLink {
  private readonly guestSignaling = new ManualSignaling();
  private readonly transportFactory: TransportFactory | undefined;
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
  private logs: string[] = [];
  private readonly pumpIntervalMs: number;
  private readonly roomOptions: RoomOptions | undefined;
  /** 本次开房生效的人数上限（未开房为 0） */
  private capacity = 0;
  private pumpTimer = 0;

  constructor(opts: MultiplayerLinkOptions = {}) {
    this.transportFactory = opts.transportFactory;
    this.pumpIntervalMs = opts.pumpIntervalMs ?? 500;
    this.roomOptions = opts.room;
  }

  get role(): LinkRole {
    if (this.host) return 'host';
    if (this.guest) return 'guest';
    return 'none';
  }

  get isActive(): boolean {
    return this.transport !== null;
  }

  /** 创建房间：本机成为宿主，之后本机的一切方块改动都会广播给所有访客 */
  hostRoom(world: LinkWorld, opts?: RoomOptions): void {
    if (this.isActive) return;
    this.world = world;
    const capacity = opts?.capacity ?? this.roomOptions?.capacity;
    this.capacity = capacity ?? DEFAULT_ROOM_CAPACITY;
    const factory = this.transportFactory;
    const hostTransport = new HostTransport({
      log: (line) => this.log(line),
      // 测试注入优先：工厂存在时由调用方为每 peer 建传输（信令通道一并交出，便于测试驱动）
      createPeerTransport: factory
        ? (peerId, signaling) => factory('host', false, peerId === DEFAULT_PEER ? undefined : peerId, signaling)
        : undefined,
    });
    this.hostTransport = hostTransport;
    // 立即建立默认对端通道：本机编辑才有出口，dispose 也有传输可关（单访客兼容路径）
    hostTransport.addPeer(DEFAULT_PEER);
    const host = new HostSession({
      transport: hostTransport,
      capacity,
      // 访客提交的编辑写进宿主世界：用 applyRemoteEdit（不触发 editHook），避免二次广播
      applyLocal: (k, id, source) => {
        world.applyRemoteEdit(k, id, { persist: source === 'persist' });
      },
    });
    host.onNotice = (line) => this.log(line);
    this.host = host;
    this.transport = hostTransport;
    this.priorHook = world.editHook;
    this.publisher = (k, id, source) => host.publish(k, id, source);
    world.editHook = this.publisher;
    this.startPump();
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
    const transport = this.createTransport('guest', true);
    const session = new GuestSession({ transport, world, name: opts?.name });
    this.guest = session;
    this.priorHook = world.editHook;
    this.publisher = (k, id, source) => session.publish(k, id, source);
    world.editHook = this.publisher;
    const count = this.submitCode(codeText);
    session.start();
    // 访客不再本地推进火焰 / 作物 / 下落 / TNT：这些一律由宿主结算后同步过来
    this.releaseSimulation = acquireWorldSimulation(false);
    this.log('已加入：本机只接收世界的权威变化');
    this.startPump();
    return count;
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

  /** 单次泵（面板 / 测试可直接调，不必等定时器） */
  pump(): void {
    this.pumpOnce();
  }

  private pumpOnce(): void {
    this.tick(); // 收拢本地新产生的信令
    this.guest?.tick(); // 向宿主上报已应用水位（丢了就补）
    // 宿主：清理已断开的 peer（不影响其他在线访客）
    if (this.hostTransport) {
      for (const peerId of this.hostTransport.pollDeadPeers()) {
        this.hostTransport.removePeer(peerId);
        this.host?.dropPeer(peerId);
        this.log(`成员已离开：${peerId}`);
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
        if (!this.hostTransport.hasPeer(peerId)) this.hostTransport.addPeer(peerId);
        const signaling = this.hostTransport.signalingOf(peerId);
        if (signaling) {
          signaling.deliverRemote(msg);
          delivered += 1;
        }
      }
    } else {
      for (const msg of messages) this.guestSignaling.deliverRemote(msg);
      delivered = messages.length;
    }
    if (messages.length > 0) this.log(`已投递 ${messages.length} 条信令`);
    return delivered;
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
      members: this.host?.memberList ?? [],
      peers: this.hostTransport?.peerIds ?? [],
      capacity,
      logs: [...this.logs],
    };
  }

  dispose(): void {
    this.stopPump();
    this.releaseSimulation?.();
    this.releaseSimulation = null;
    // editHook 是单槽位：只在「当前仍是我们挂的那个」时还原，避免踩掉其他占用者
    if (this.world && this.publisher && this.world.editHook === this.publisher) {
      this.world.editHook = this.priorHook;
    }
    this.publisher = null;
    this.host?.close();
    this.guest?.close();
    this.transport?.close();
    this.hostTransport = null;
    this.host = null;
    this.guest = null;
    this.transport = null;
    this.world = null;
    this.produced.clear();
  }

  private createTransport(selfId: string, polite: boolean): NetTransport {
    if (this.transportFactory) return this.transportFactory(selfId, polite);
    const isGuest = selfId === 'guest';
    const transport: NetTransport = new RtcTransport({
      selfId,
      peerId: isGuest ? 'host' : DEFAULT_PEER,
      signaling: this.guestSignaling,
      polite,
      // 访客带本端信标，宿主据此区分多个访客；单访客（默认）不带标签，文本逐字节兼容
      tag: isGuest ? newGuestTag() : undefined,
      config: { iceServers: [] }, // 手工信令阶段不做 STUN 打洞：同网段 host candidate 足够
      log: (line) => this.log(line),
    });
    this.transport = transport;
    return transport;
  }

  private log(line: string): void {
    this.logs.push(line);
    if (this.logs.length > LOG_LIMIT) this.logs.splice(0, this.logs.length - LOG_LIMIT);
  }
}
