/**
 * 联机编排（v1.6.0-beta.3 M3）：把传输、会话、世界钩子与「人工搬运」的信令文本
 * 收拢成一个对象，供插件 UI 驱动。
 *
 * 宿主侧只做一件事——把本机编辑广播出去：
 *   `world.editHook = (k, id, source) => host.publish(k, id, source)`
 * 访客侧只做一件事——把收到的编辑回放进世界：
 *   `new GuestSession({ transport, world })`（内部走 `world.applyRemoteEdit`）。
 *
 * 信令文本是**累积**的 base64 单行串：本地产生过的 offer/answer/candidate 全部留在里面，
 * 操作员反复互相粘贴即可。重复投递由传输层的完美协商与候选去重自然吸收；
 * 代价是文本会越用越长——等 M3 后续接入真实剪贴板 / 信令中继时再优化。
 */

import type { BlockId, EditSource } from '../../core/types';
import { acquireWorldSimulation } from './policy';
import { decodeSignals, encodeSignals, ManualSignaling, RtcTransport, type SignalMessage } from './rtcTransport';
import { GuestSession, HostSession, type SessionWorld, type SessionWorldIdentity } from './session';
import type { NetTransport } from './transport';

export type LinkRole = 'none' | 'host' | 'guest';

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
  readonly logs: readonly string[];
}

const LOG_LIMIT = 8;

/**
 * 编排只需要世界的两个面：本机编辑外发钩子、远端编辑回放入口。
 * `World` 天然满足；测试用存根也能满足，避免把整个引擎拖进单测。
 */
export interface LinkWorld extends SessionWorld {
  editHook?: ((k: string, id: BlockId, source: EditSource) => void) | undefined;
}

/** 传输工厂：默认真实 WebRTC；单测注入内存假传输即可离线跑通整条编排 */
export type TransportFactory = (selfId: string, polite: boolean) => NetTransport;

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
}

export class MultiplayerLink {
  private readonly signaling = new ManualSignaling();
  private readonly transportFactory: TransportFactory | undefined;
  private transport: NetTransport | null = null;
  private host: HostSession | null = null;
  private guest: GuestSession | null = null;
  private world: LinkWorld | null = null;
  /** 本次挂上的钩子与其原值：dispose 只归还属于自己的那一个，不覆盖别的占用者 */
  private publisher: ((k: string, id: BlockId, source: EditSource) => void) | null = null;
  private priorHook: LinkWorld['editHook'] = undefined;
  /** 访客侧停掉本地世界系统模拟；归还函数随 dispose 释放 */
  private releaseSimulation: (() => void) | null = null;
  private produced: SignalMessage[] = [];
  private logs: string[] = [];
  private readonly pumpIntervalMs: number;
  private pumpTimer = 0;

  constructor(opts: MultiplayerLinkOptions = {}) {
    this.transportFactory = opts.transportFactory;
    this.pumpIntervalMs = opts.pumpIntervalMs ?? 500;
  }

  get role(): LinkRole {
    if (this.host) return 'host';
    if (this.guest) return 'guest';
    return 'none';
  }

  get isActive(): boolean {
    return this.transport !== null;
  }

  /** 创建房间：本机成为宿主，之后本机的一切方块改动都会广播给访客 */
  hostRoom(world: LinkWorld, options: { world?: SessionWorldIdentity } = {}): void {
    if (this.isActive) return;
    this.world = world;
    const transport = this.createTransport('host', false);
    const host = new HostSession({
      transport,
      // 通常直接使用 LinkWorld；显式 world 仅用于世界外观与写入面分离的接入方。
      world: options.world ?? world,
      // 访客提交的编辑写进宿主世界：用 applyRemoteEdit（不触发 editHook），避免二次广播
      applyLocal: (k, id, source) => {
        world.applyRemoteEdit(k, id, { persist: source === 'persist' });
      },
    });
    host.onNotice = (line) => this.log(line);
    this.host = host;
    this.priorHook = world.editHook;
    this.publisher = (k, id, source) => host.publish(k, id, source);
    world.editHook = this.publisher;
    this.startPump();
    this.log(`房间已创建（等待对方加入）`);
  }

  /**
   * 加入房间：先把对方贴过来的信令喂进去，再启动访客会话。
   * @returns 解析并投递的信令消息条数（0 表示文本为空或不可解析）
   */
  joinRoom(world: LinkWorld, codeText: string): number {
    if (this.isActive) return 0;
    this.world = world;
    // 先建传输（注册信令回调），再投递对方消息，顺序不能反
    const transport = this.createTransport('guest', true);
    const session = new GuestSession({
      transport,
      world,
      onNotice: (line) => this.log(line),
    });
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

  /** 启动后台心跳：信令出入站刷新 + 丢包补发，独立于面板是否可见 */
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
    // 通道已建立后，offer/answer/ICE 都成了历史：清空累积串，避免面板里的 base64 越拉越长
    trimSignalsWhenConnected(this.transport?.state?.().channel, this.produced);
  }

  /** 取走当前完整的信令文本（复制给对方用） */
  code(): string {
    this.tick();
    return encodeSignals(this.produced);
  }

  /** 粘贴对方发来的信令文本；返回实际投递条数 */
  submitCode(text: string): number {
    const messages = decodeSignals(text);
    for (const msg of messages) this.signaling.deliverRemote(msg);
    if (messages.length > 0) this.log(`已投递 ${messages.length} 条信令`);
    return messages.length;
  }

  /** 面板定时轮询：收集本地新产生的信令 */
  tick(): void {
    for (const msg of this.signaling.drain()) this.produced.push(msg);
  }

  status(): LinkStatus {
    const state = this.transport?.state?.();
    const role = this.role;
    return {
      role,
      signaling: state?.signaling ?? 'new',
      connection: state?.connection ?? 'new',
      channel: state?.channel ?? 'new',
      progress: role === 'host' ? (this.host?.head ?? 0) : (this.guest?.watermark ?? 0),
      buffered: this.host?.bufferedEdits ?? 0,
      rejected: (this.host?.rejected ?? 0) + (this.guest?.rejected ?? 0),
      roleName: role === 'host' ? '宿主' : role === 'guest' ? '访客' : '未连接',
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
    this.host = null;
    this.guest = null;
    this.transport = null;
    this.world = null;
  }

  private createTransport(selfId: string, polite: boolean): NetTransport {
    if (this.transportFactory) return this.transportFactory(selfId, polite);
    const transport: NetTransport = new RtcTransport({
      selfId,
      peerId: selfId === 'host' ? 'guest' : 'host',
      signaling: this.signaling,
      polite,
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
