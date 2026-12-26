import type { CustomMessageHandler, NetMessageCodec, NetTransportFactory } from '../net/NetRegistry';
import { type ServiceToken, token } from '../ServiceContainer';
import type { PluginPermission } from './PluginContext';

/**
 * 第三方插件可经 `ctx.services.require(TOKENS.NetCapabilities)` 取用的网络能力。
 *
 * 与 `TOKENS.BuiltinDeps`（仅可信内置插件）相对：本对象按 manifest.permissions 裁剪——
 * 授权的方法 bind 回原始实现，未授权的替换为抛错桩（语义同 `WRITE_CAPABILITIES` denyPath）。
 * 只读方法（`transports` / `messageTypes`）不设权限，便于插件探测可用通道。
 */
export interface NetCapabilities {
  /** net:transport：注册传输工厂（按 id），返回注销函数；重复 id 直接抛错 */
  registerTransport(id: string, factory: NetTransportFactory): () => void;
  /** 已注册传输 id（按注册顺序） */
  transports(): readonly string[];
  /** net:message：注册自定义消息类型编解码器（类型号须 ≥ 0x80），返回注销函数 */
  registerMessageType(type: number, codec: NetMessageCodec): () => void;
  /** 已注册的自定义消息类型（升序） */
  messageTypes(): readonly number[];
  /** net:message：在当前活跃联机链路内广播一条自定义消息；无链路时抛错 */
  sendCustom(type: number, body?: Uint8Array): void;
  /** net:message：订阅自定义消息（含解码失败的兜底事件），返回退订函数 */
  onCustomMessage(handler: CustomMessageHandler): () => void;
}

/** 能力方法 → 所需权限；`PluginService.scopeServices` 据此裁剪出插件专属视图 */
export const NET_CAPABILITY_PERMISSIONS: Readonly<Record<string, PluginPermission>> = {
  registerTransport: 'net:transport',
  registerMessageType: 'net:message',
  sendCustom: 'net:message',
  onCustomMessage: 'net:message',
};

/**
 * 服务令牌（组装根 provide，`scopeServices` 按权限放行）。
 * 定义在此处而非 services/index，避免 PluginService ↔ services/index 的循环依赖。
 */
export const NET_CAPABILITIES_TOKEN: ServiceToken<NetCapabilities> = token<NetCapabilities>('net-capabilities');
