/**
 * 网络扩展点注册表（v3 PR-2）。
 *
 * 目的：把「联机用哪条传输」与「联机里能跑哪些自定义消息」从内置特权升级为
 * **可按权限申请、可被第三方替换** 的通用能力，同时不放宽信任模型——
 * 注册表本身只服务组装根与受信内置插件；第三方经 `TOKENS.NetCapabilities`
 * 拿到按 manifest.permissions 逐方法裁剪的视图（见 plugins/netCapabilities.ts）。
 *
 * 三件事：
 *  - **传输工厂**：按 id 注册 `NetTransport` 工厂；`MultiplayerLink` 默认解析 `'rtc'`。
 *  - **消息编解码器**：自定义消息类型（≥ `NET_CUSTOM_TYPE_MIN`，避开核心帧号）配一对
 *    `encode` / `decode`；会话层遇到不认识的核心类型时交给本表分发。
 *  - **自定义消息通道**：链路激活期间由 `MultiplayerLink` 绑定 sender，
 *    订阅者经 `onCustomMessage` 收；发送方传裸字节，解码由注册的编解码器负责。
 *
 * 纯逻辑、无 RTC / DOM 依赖，可整块离线单测。
 */

import { encodeMessage } from '../replay/protocol';
import type { ManualSignaling } from '../replay/rtcTransport';
import type { NetTransport } from '../replay/transport';
import { type ServiceToken, token } from '../ServiceContainer';

/**
 * 网络扩展点令牌（组装根 provide）。
 * 注册表本体只对可信内置插件放行；第三方经 `TOKENS.NetCapabilities` 的裁剪视图使用。
 */
export const NET_REGISTRY_TOKEN: ServiceToken<NetRegistry> = token<NetRegistry>('net-registry');

/** 内置传输 id：真实 WebRTC + 手工信令（组装根注册） */
export const DEFAULT_TRANSPORT_ID = 'rtc';

/**
 * 自定义消息类型的起始号。核心帧号（`MESSAGE_TYPE`）目前 ≤ 14 且只会递增，
 * 因此 0x80 以上整段留给第三方，冲突在注册时直接拒绝而不是运行期撞车。
 */
export const NET_CUSTOM_TYPE_MIN = 0x80;

/** 建立一条对端传输所需的全部上下文（相比位置参数更抗演化，第三方只读用不到的字段） */
export interface NetTransportRequest {
  readonly selfId: string;
  /** 主动建通道的一方传 false（impolite），另一方传 true */
  readonly polite: boolean;
  /** 对端标识：消息回调里的 `from` 就是它 */
  readonly peerId: string;
  /** 本端信令标签：多访客下区分各 peer；单访客省略以保持信令文本兼容 */
  readonly tag?: string;
  /** 该 peer 专属的手工信令通道（真实 RTC 自建；测试注入） */
  readonly signaling?: ManualSignaling;
  readonly log?: (line: string) => void;
}

export type NetTransportFactory = (req: NetTransportRequest) => NetTransport;

/** 自定义消息编解码器：`decode` 返回 null 表示坏包，由注册表丢弃并计数 */
export interface NetMessageCodec<T = unknown> {
  encode(value: T): Uint8Array;
  decode(body: Uint8Array): T | null;
}

/** JSON 版编解码器：控制面风格的低频消息够用，二进制布局留给需要的插件自己写 */
export const jsonCodec = <T>(): NetMessageCodec<T> => ({
  encode: (value) => new TextEncoder().encode(JSON.stringify(value)),
  decode: (body) => {
    try {
      return JSON.parse(new TextDecoder().decode(body)) as T;
    } catch {
      return null;
    }
  },
});

export interface CustomMessageEvent {
  readonly type: number;
  /** 来源对端标识；访客侧收到的宿主消息为 'host' */
  readonly from: string;
  /** 已解码的值（未注册编解码器时为 null，此时可用 body 自行解析） */
  readonly value: unknown;
  /** 原始 body，始终保留——解码失败或未注册编解码器时用它兜底 */
  readonly body: Uint8Array;
}

export type CustomMessageHandler = (event: CustomMessageEvent) => void;

/**
 * 链路激活期内的发送口；由 `MultiplayerLink` 挂载 / 卸载。
 * 同一注册表允许多条活跃链路（宿主与访客各一条）：发送时向全部发送口广播，
 * 与星型拓扑「任何一方都能说话」的语义一致。
 */
export interface NetCustomSender {
  send(type: number, body: Uint8Array): void;
}

export class NetRegistry {
  private readonly transportTable = new Map<string, NetTransportFactory>();
  private readonly codecTable = new Map<number, NetMessageCodec>();
  private readonly subscriberSet = new Set<CustomMessageHandler>();
  private readonly senderSet = new Set<NetCustomSender>();
  private droppedCustomCount = 0;

  // ---------- 传输 ----------

  /** 注册传输工厂；id 重复直接抛错（替换请先取回 disposer 注销） */
  registerTransport(id: string, factory: NetTransportFactory): () => void {
    if (!id) throw new Error('[net] 传输 id 不能为空');
    if (this.transportTable.has(id)) throw new Error(`[net] 传输已注册: ${id}`);
    this.transportTable.set(id, factory);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.transportTable.delete(id);
    };
  }

  /** 已注册传输 id（按注册顺序） */
  transports(): readonly string[] {
    return [...this.transportTable.keys()];
  }

  hasTransport(id: string): boolean {
    return this.transportTable.has(id);
  }

  /** 按 id 建一条传输；未注册直接抛错，避免静默退回内置实现 */
  createTransport(id: string, req: NetTransportRequest): NetTransport {
    const factory = this.transportTable.get(id);
    if (!factory) throw new Error(`[net] 未注册的传输: ${id}`);
    return factory(req);
  }

  // ---------- 自定义消息类型 ----------

  /** 注册自定义消息类型编解码器；类型号须在保留段内且不与已注册冲突 */
  registerMessageType(type: number, codec: NetMessageCodec): () => void {
    if (!Number.isInteger(type) || type < NET_CUSTOM_TYPE_MIN || type > 0xff) {
      throw new Error(`[net] 自定义消息类型须在 ${NET_CUSTOM_TYPE_MIN}..255 之间: ${type}`);
    }
    if (this.codecTable.has(type)) throw new Error(`[net] 消息类型已注册: ${type}`);
    this.codecTable.set(type, codec);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.codecTable.delete(type);
    };
  }

  /** 已注册的自定义消息类型（升序） */
  messageTypes(): readonly number[] {
    return [...this.codecTable.keys()].sort((a, b) => a - b);
  }

  // ---------- 自定义消息通道 ----------

  /** 挂载一条活跃链路的发送口（开房 / 加入成功时调用） */
  attachSender(sender: NetCustomSender): void {
    this.senderSet.add(sender);
  }

  /** 卸载发送口（链路 dispose 时调用）；幂等 */
  detachSender(sender: NetCustomSender): void {
    this.senderSet.delete(sender);
  }

  /**
   * 在当前活跃链路内广播一条自定义消息。
   * 没有活跃链路（未开房 / 未加入 / 已退出）时抛错——静默丢包比报错更难查。
   */
  sendCustom(type: number, body: Uint8Array = new Uint8Array(0)): void {
    if (this.senderSet.size === 0) {
      throw new Error('[net] 当前没有活跃的联机链路，无法发送自定义消息');
    }
    for (const sender of [...this.senderSet]) sender.send(type, body);
  }

  /** 订阅自定义消息；返回退订函数。处理函数抛错会被隔离，不影响会话与其他订阅者 */
  onCustomMessage(handler: CustomMessageHandler): () => void {
    this.subscriberSet.add(handler);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.subscriberSet.delete(handler);
    };
  }

  /**
   * 会话层收到「核心不认识的类型」时调用：查表解码后广播给订阅者。
   * 未注册编解码器也算一条有效消息（value 为 null），让只用裸字节的插件也能工作。
   */
  dispatchCustom(from: string, type: number, body: Uint8Array): void {
    if (this.subscriberSet.size === 0) return;
    const codec = this.codecTable.get(type);
    let value: unknown = null;
    if (codec) {
      try {
        value = codec.decode(body);
      } catch {
        value = null;
        this.droppedCustomCount += 1;
      }
      if (value === null) this.droppedCustomCount += 1;
    }
    const event: CustomMessageEvent = { type, from, value, body };
    for (const handler of [...this.subscriberSet]) {
      try {
        handler(event);
      } catch (e) {
        console.error('[net] 自定义消息处理函数异常', e);
      }
    }
  }

  /** 因解码失败被丢弃的自定义消息条数（诊断 / 测试用） */
  get droppedCustom(): number {
    return this.droppedCustomCount;
  }
}

/** 组一条自定义消息帧（会话层与发送口共用，保证信封格式一致） */
export function encodeCustomMessage(type: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  return encodeMessage(type, body);
}
