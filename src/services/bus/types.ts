/**
 * PluginBus 核心类型定义
 * 纯逻辑，无 DOM / three.js 依赖
 */

import type { ServiceToken } from '../ServiceContainer';

export type BusChannel = 'sync' | 'frame';

export interface BusCodec<T> {
  encode(value: T): Uint8Array;
  decode(bytes: Uint8Array): T | null;
}

export interface PublishOptions {
  channel?: BusChannel;
  key?: string;
}

export interface SubscribeOptions {
  priority?: number;
}

export interface BusMeta {
  topic: string;
  channel: BusChannel;
  from: string;
  key?: string;
}

export interface BinaryChannelOptions {
  maxBytes?: number;
  overflow?: 'drop-oldest' | 'drop-newest' | 'error';
}

export interface BinaryMeta {
  channel: string;
  from: string;
  byteLength: number;
}

export interface RpcMeta {
  from: string;
  requestId: number;
  signal: AbortSignal;
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type BusRpcErrorCode =
  | 'no-provider'
  | 'timeout'
  | 'cancelled'
  | 'provider-disabled'
  | 'handler-error'
  | 'disposed';

export class BusRpcError extends Error {
  readonly code: BusRpcErrorCode;
  constructor(code: BusRpcErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'BusRpcError';
    this.code = code;
  }
}

export interface BusStats {
  published: number;
  delivered: number;
  coalesced: number;
  dropped: number;
  errors: number;
  binaryBytes: number;
  pendingRpc: number;
  rpcTimeouts: number;
  rpcFailures: number;
}

export interface PluginBusView {
  publish: (topic: string, payload: unknown, opts?: PublishOptions) => void;
  subscribe: (topic: string, handler: (payload: unknown, meta: BusMeta) => void, opts?: SubscribeOptions) => () => void;
  defineChannel: (
    name: string,
    options?: BinaryChannelOptions,
  ) => { provide: (value: Uint8Array) => void; consume: () => Uint8Array | null };
  send: (target: string, channel: string, payload: Uint8Array, opts?: { timeoutMs?: number }) => void;
  onChannel: (channel: string, handler: (payload: Uint8Array, meta: BinaryMeta) => void) => () => void;
  provide: <T>(value: T) => ServiceToken<T>;
  request: <T>(target: string, channel: string, payload: unknown, opts?: RequestOptions) => Promise<T>;
  stats: (owner?: string) => BusStats;
  resetStats: () => void;
}

export interface BusScope {
  readonly view: PluginBusView;
  dispose(): void;
}

export const TOPIC_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function owns(owner: string, name: string): boolean {
  return name.startsWith(owner + ':') && name.length > owner.length + 1;
}
