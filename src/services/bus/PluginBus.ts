import { type Disposable, type ServiceToken, token } from '../ServiceContainer';
import type {
  BinaryChannelOptions,
  BinaryMeta,
  BusCodec,
  BusMeta,
  BusScope,
  BusStats,
  PluginBusView,
  PublishOptions,
  RequestOptions,
  RpcMeta,
  SubscribeOptions,
} from './types';
import { BusRpcError, owns, TOPIC_REGEX } from './types';

export { BusRpcError } from './types';

export interface PluginBusConstructorOptions {
  maxDepth?: number;
  maxFrameKeys?: number;
  rpcTimeoutMs?: number;
}

export const rawCodec: BusCodec<Uint8Array> = {
  encode(value: Uint8Array): Uint8Array {
    return value;
  },
  decode(bytes: Uint8Array): Uint8Array {
    return bytes;
  },
};

// Frame entry for coalescing：key `${topic}\u0000${key ?? ''}`，首次插入顺序天然保留
interface FrameEntry {
  payload: unknown;
  key: string;
  topic: string;
  seq: number;
}

// Binary channel info stored per (owner, channel name)
interface BinaryChannelInfo<T = unknown> {
  owner: string;
  codec: BusCodec<T>;
  maxBytes: number;
  overflow: 'drop-oldest' | 'drop-newest' | 'error';
  queue: Uint8Array[];
  bytes: number;
  errors: number;
  subscribers: Array<{
    handler: (value: unknown, meta: BinaryMeta) => void;
    priority: number;
    seq: number;
  }>;
}

type Subscriber = {
  handler: (payload: unknown, meta: BusMeta) => void;
  priority: number;
  seq: number;
};

function emptyStats(): BusStats {
  return {
    published: 0,
    delivered: 0,
    coalesced: 0,
    dropped: 0,
    errors: 0,
    binaryBytes: 0,
    pendingRpc: 0,
    rpcTimeouts: 0,
    rpcFailures: 0,
  };
}

export class PluginBus implements Disposable {
  private readonly maxDepth: number;
  private readonly maxFrameKeys: number;
  private readonly defaultRpcTimeoutMs: number;
  private readonly ownerSubs = new Map<string, Map<string, Subscriber[]>>();
  private readonly ownerStats = new Map<string, BusStats>();
  // Frame table: owner -> Map<`${topic}\u0000${key ?? ''}`, FrameEntry[]>
  private readonly frameTable = new Map<string, Map<string, FrameEntry[]>>();
  // Binary channels: owner -> Map<channelName, BinaryChannelInfo>
  private readonly binaryChannels = new Map<string, Map<string, BinaryChannelInfo>>();
  // Registered providers: provider name -> { handler, disabled }
  private readonly providers = new Map<string, { handler: unknown; disabled: boolean }>();
  // Pending RPC requests: requestId -> { requestId, caller, providerName, settle }
  private readonly pendingRpc = new Map<
    number,
    {
      requestId: number;
      caller: string;
      providerName: string;
      settle: (error: BusRpcError) => void;
    }
  >();
  private recursionDepth = 0;
  private rpcIdCounter = 0;
  private disposed = false;

  constructor(opts: PluginBusConstructorOptions = {}) {
    this.maxDepth = opts.maxDepth ?? 16;
    this.maxFrameKeys = opts.maxFrameKeys ?? 64;
    this.defaultRpcTimeoutMs = opts.rpcTimeoutMs ?? 5000;
  }

  private ensureOwner(owner: string): void {
    if (!this.ownerSubs.has(owner)) {
      this.ownerSubs.set(owner, new Map());
      this.ownerStats.set(owner, emptyStats());
    }
  }

  /** 注册 RPC 服务；返回注销函数，注销时拒绝所有在途请求 */
  private registerProvider<I, O>(
    owner: string,
    name: string,
    handler: (input: I, meta: RpcMeta) => O | Promise<O>,
  ): () => void {
    if (this.disposed) throw new Error('[bus] 已销毁');
    if (!owns(owner, name)) {
      throw new Error(`[bus] 命名空间不允许: owner="${owner}" name="${name}"`);
    }
    if (this.providers.has(name)) {
      throw new Error(`[bus] 同名 provider 已注册: "${name}"`);
    }

    this.providers.set(name, { handler, disabled: false });

    return () => {
      const provider = this.providers.get(name);
      if (provider) {
        provider.disabled = true;
        for (const pending of this.pendingRpc.values()) {
          if (pending.providerName === name) {
            pending.settle(new BusRpcError('provider-disabled', 'Provider disabled'));
          }
        }
      }
      this.providers.delete(name);
    };
  }

  /** 调用 RPC 服务；所有结算路径共用 settle，保证清理与统计一致 */
  private async invokeProvider<I, O>(
    owner: string,
    name: string,
    input: I,
    opts: RequestOptions | undefined,
    stats: BusStats,
  ): Promise<O> {
    if (this.disposed) throw new Error('[bus] 已销毁');
    if (!name || !name.includes(':')) {
      throw new Error(`[bus] 非法服务名格式: "${name}"`);
    }
    const provider = this.providers.get(name);
    if (!provider) throw new BusRpcError('no-provider');
    if (provider.disabled) throw new BusRpcError('provider-disabled');
    if (opts?.signal?.aborted) throw new BusRpcError('cancelled', 'RPC cancelled');

    const timeoutMs = opts?.timeoutMs ?? this.defaultRpcTimeoutMs;
    if (timeoutMs != null && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new Error(`[bus] 非法的 timeoutMs: ${timeoutMs}`);
    }

    const requestId = ++this.rpcIdCounter;
    const abortController = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let rejectPromise: ((reason: BusRpcError) => void) | null = null;

    const cleanup = () => {
      if (timeoutId != null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (opts?.signal) opts.signal.removeEventListener('abort', onAbort);
      stats.pendingRpc--;
      this.pendingRpc.delete(requestId);
    };

    const settle = (error: BusRpcError) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error.code === 'timeout') stats.rpcTimeouts++;
      if (error.code === 'handler-error') stats.rpcFailures++;
      abortController.abort();
      rejectPromise?.(error);
    };

    const onAbort = () => settle(new BusRpcError('cancelled', 'RPC cancelled'));

    const promise = new Promise<O>((resolve, reject) => {
      rejectPromise = reject;
      stats.pendingRpc++;
      this.pendingRpc.set(requestId, { requestId, caller: owner, providerName: name, settle });

      if (opts?.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
      if (timeoutMs != null) {
        timeoutId = setTimeout(() => settle(new BusRpcError('timeout', 'RPC timeout')), timeoutMs);
      }

      const meta: RpcMeta = { from: owner, requestId, signal: abortController.signal };
      try {
        const result = (provider.handler as (input: I, meta: RpcMeta) => O | Promise<O>)(input, meta);
        const resultPromise = result instanceof Promise ? result : Promise.resolve(result);
        resultPromise.then(
          (value: O) => {
            if (!settled) {
              settled = true;
              cleanup();
              resolve(value);
            }
          },
          (error: unknown) =>
            settle(new BusRpcError('handler-error', error instanceof Error ? error.message : String(error))),
        );
      } catch (error) {
        settle(new BusRpcError('handler-error', error instanceof Error ? error.message : String(error)));
      }
    });

    return promise;
  }

  private checkNamespace(owner: string, topic: string): void {
    if (!TOPIC_REGEX.test(topic)) {
      throw new Error(`[bus] 非法 topic: "${topic}"`);
    }
    if (!owns(owner, topic)) {
      throw new Error(`[bus] 命名空间不允许: owner="${owner}" topic="${topic}"`);
    }
  }

  private dispatch(
    subs: Map<string, Subscriber[]>,
    stats: BusStats,
    owner: string,
    topic: string,
    payload: unknown,
    key: string | undefined,
  ): void {
    if (this.disposed) throw new Error('[bus] 已销毁');
    this.checkNamespace(owner, topic);
    if (++this.recursionDepth > this.maxDepth) {
      this.recursionDepth--;
      stats.errors++;
      return;
    }
    try {
      stats.published++;
      const topicSubs = subs.get(topic);
      if (!topicSubs || topicSubs.length === 0) return;
      let delivered = 0;
      let errors = 0;
      const snapshot = [...topicSubs];
      for (const sub of snapshot) {
        try {
          sub.handler(payload, { topic, channel: 'sync', from: owner, key });
          delivered++;
        } catch {
          errors++;
        }
      }
      stats.delivered += delivered;
      stats.errors += errors;
    } finally {
      this.recursionDepth--;
    }
  }

  private getFrameKeyMap(owner: string): Map<string, FrameEntry[]> {
    if (!this.frameTable.has(owner)) {
      this.frameTable.set(owner, new Map());
    }
    return this.frameTable.get(owner)!;
  }

  private getBinaryChannelMap(owner: string): Map<string, BinaryChannelInfo> {
    if (!this.binaryChannels.has(owner)) {
      this.binaryChannels.set(owner, new Map());
    }
    return this.binaryChannels.get(owner)!;
  }

  /** Publish with channel support: 'sync' dispatches immediately, 'frame' defers to flush */
  publish(owner: string, topic: string, payload: unknown, opts?: PublishOptions): void {
    this.ensureOwner(owner);
    const channel = opts?.channel;
    const key = opts?.key ?? '';
    if (channel === 'frame') {
      this.publishFrame(owner, topic, payload, key);
    } else {
      // Sync channel - immediate dispatch
      this.dispatch(this.ownerSubs.get(owner)!, this.ownerStats.get(owner)!, owner, topic, payload, key);
    }
  }

  private publishFrame(owner: string, topic: string, payload: unknown, key: string): void {
    const keyMap = this.getFrameKeyMap(owner);
    const mapKey = `${topic}\u0000${key ?? ''}`;

    let entries = keyMap.get(mapKey);
    if (!entries) {
      // Check if we need to drop oldest key due to maxFrameKeys limit
      if (keyMap.size >= this.maxFrameKeys && !keyMap.has(mapKey)) {
        const oldestKey = keyMap.keys().next().value;
        keyMap.delete(oldestKey!);
        const firstStats = this.ownerStats.get(owner);
        if (firstStats) {
          firstStats.dropped++;
        }
      }
      entries = [];
      keyMap.set(mapKey, entries);
    }

    // If entries already exist for this (topic,key), update and increment coalesced
    if (entries.length > 0) {
      entries.push({ payload, key, topic, seq: entries.length });
      const stats = this.ownerStats.get(owner)!;
      stats.coalesced++;
    } else {
      entries.push({ payload, key, topic, seq: 0 });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const pending of this.pendingRpc.values()) {
      pending.settle(new BusRpcError('disposed', 'Bus disposed'));
    }
    this.pendingRpc.clear();
    this.providers.clear();
    this.ownerSubs.clear();
    this.ownerStats.clear();
    this.frameTable.clear();
    this.binaryChannels.clear();
    this.recursionDepth = 0;
  }

  getView(owner: string): PluginBusView {
    this.ensureOwner(owner);
    const subs = this.ownerSubs.get(owner)!;
    const stats = this.ownerStats.get(owner)!;
    const frameEntries = this.frameTable.get(owner) || new Map();
    const channelMap = this.binaryChannels.get(owner) || new Map();

    return {
      publish: (topic: string, payload: unknown, opts?: PublishOptions): void => {
        const channel = opts?.channel;
        const key = (opts ?? {}).key ?? '';
        if (channel === 'frame') {
          this.publishFrame(owner, topic, payload, key);
        } else {
          // sync channel - immediate dispatch (existing behavior)
          this.dispatch(subs, stats, owner, topic, payload, key);
        }
      },
      /** Flush frame and binary channels for this owner */
      flush(): void {
        // Dispatch frame entries in Map insertion order
        for (const [, entries] of frameEntries) {
          if (entries.length === 0) continue;
          // Get the latest entry (last one has newest payload)
          const latest = entries[entries.length - 1];
          const { key, topic } = latest;

          // Dispatch to subscribers for this topic
          const topicSubs = subs.get(topic);
          if (topicSubs && topicSubs.length > 0) {
            const snapshot = [...topicSubs];
            let delivered = 0;
            let errors = 0;
            for (const sub of snapshot) {
              try {
                sub.handler(latest.payload, { topic, channel: 'frame', from: owner, key });
                delivered++;
              } catch {
                errors++;
              }
            }
            stats.delivered += delivered;
            stats.errors += errors;
          }
          // Clear entries after dispatch
          entries.length = 0;
        }
        // Dispatch binary channel entries
        for (const [, channel] of channelMap) {
          // Process each queued item
          const snapshot = [...channel.subscribers];
          for (const bytes of channel.queue) {
            // Decode using codec
            const decoded = channel.codec.decode(bytes);
            if (decoded === null) {
              // Bad package - count as dropped, don't dispatch
              stats.dropped++;
              continue;
            }

            // Dispatch to subscribers
            let delivered = 0;
            let errors = 0;
            for (const sub of snapshot) {
              try {
                sub.handler(decoded as unknown, { channel: 'binary', from: owner, byteLength: bytes.length });
                delivered++;
              } catch {
                errors++;
              }
            }
            stats.delivered += delivered;
            stats.errors += errors;
          }
          // Clear the queue and bytes after dispatch
          channel.queue = [];
          channel.bytes = 0;
        }
      },

      subscribe: (
        topic: string,
        handler: (payload: unknown, meta: BusMeta) => void,
        opts?: SubscribeOptions,
      ): (() => void) => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        if (!TOPIC_REGEX.test(topic)) {
          throw new Error(`[bus] 非法 topic: "${topic}"`);
        }
        const priorityRaw = opts?.priority ?? 0;
        const priority = priorityRaw >= 0 ? priorityRaw : 0;
        let topicSubs = subs.get(topic);
        if (!topicSubs) {
          topicSubs = [];
          subs.set(topic, topicSubs);
        }
        const newSeq = topicSubs.length > 0 ? topicSubs[topicSubs.length - 1].seq + 1 : 0;
        const newSub: Subscriber = { handler, priority, seq: newSeq };
        let insertIdx = topicSubs.length;
        for (let i = 0; i < topicSubs.length; i++) {
          const existing = topicSubs[i];
          if (newSub.priority > existing.priority) {
            insertIdx = i;
            break;
          } else if (newSub.priority === existing.priority) {
            if (newSub.seq < existing.seq) {
              insertIdx = i;
              break;
            } else {
              insertIdx = i + 1;
            }
          } else {
            insertIdx = i + 1;
          }
        }
        topicSubs.splice(insertIdx, 0, newSub);
        return () => {
          const idx = topicSubs.indexOf(newSub);
          if (idx !== -1) {
            topicSubs.splice(idx, 1);
            if (topicSubs.length === 0) subs.delete(topic);
          }
        };
      },

      defineChannel: (name: string, opts?: BinaryChannelOptions): (() => void) => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        const channelMap = this.getBinaryChannelMap(owner);
        let channel = channelMap.get(name);

        if (!channel) {
          channel = {
            owner,
            codec: rawCodec,
            maxBytes: opts?.maxBytes ?? 64 * 1024,
            overflow: opts?.overflow ?? 'drop-oldest',
            queue: [],
            bytes: 0,
            errors: 0,
            subscribers: [],
          };
          channelMap.set(name, channel);
        }

        // Return dispose function to unsubscribe
        return () => {
          const ch = channelMap.get(name);
          if (ch) {
            ch.subscribers = ch.subscribers.filter((s) => s && s.handler);
          }
        };
      },

      send: (sOwner: string, name: string, value: unknown): void => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        const channelMap = this.binaryChannels.get(sOwner);
        if (!channelMap) throw new Error('[bus] 无二进制通道');

        const channel = channelMap.get(name);
        if (!channel) throw new Error(`[bus] binary channel "${name}" not defined`);

        if (sOwner !== channel.owner) {
          throw new Error('[bus] 无权限发送');
        }

        try {
          const encoded = channel.codec.encode(value);
          const byteLen = (encoded as Uint8Array).length;

          if (channel.bytes + byteLen > channel.maxBytes) {
            if (channel.overflow === 'drop-oldest') {
              if (channel.queue.length > 0) {
                const oldest = channel.queue.shift()!;
                channel.bytes -= oldest.length;
              }
            } else if (channel.overflow === 'drop-newest') {
              // Drop the new value
              return;
            } else if (channel.overflow === 'error') {
              channel.errors++;
              throw new Error('[bus] binary overflow error');
            }
          }

          channel.queue.push(encoded as Uint8Array);
          channel.bytes += byteLen;
        } catch (e) {
          channel.errors++;
          throw e;
        }
      },

      onChannel: (name: string, handler: (value: unknown, meta: BinaryMeta) => void): (() => void) => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        const channelMap = this.binaryChannels.get(owner);
        if (!channelMap) throw new Error('[bus] 无二进制通道');

        let channel = channelMap.get(name);
        if (!channel) {
          // Create a default channel if not defined
          channel = {
            owner,
            codec: rawCodec,
            maxBytes: 64 * 1024,
            overflow: 'drop-oldest',
            queue: [],
            bytes: 0,
            errors: 0,
            subscribers: [],
          };
          channelMap.set(name, channel);
        }

        const priorityRaw = 0;
        const priority = priorityRaw >= 0 ? priorityRaw : 0;
        const newSeq = channel.subscribers.length > 0 ? channel.subscribers[channel.subscribers.length - 1].seq + 1 : 0;
        const newSub = { handler, priority, seq: newSeq };
        channel.subscribers.push(newSub);

        return () => {
          const idx = channel.subscribers.indexOf(newSub);
          if (idx !== -1) {
            channel.subscribers.splice(idx, 1);
          }
        };
      },

      provide: <I, O>(name: string, handler: (input: I, meta: RpcMeta) => O | Promise<O>): (() => void) =>
        this.registerProvider(owner, name, handler),

      request: <I, O>(name: string, input: I, opts?: RequestOptions): Promise<O> =>
        this.invokeProvider(owner, name, input, opts, stats),

      stats: (_owner?: string): BusStats => ({ ...stats }),

      resetStats: (): void => {
        stats.published = 0;
        stats.delivered = 0;
        stats.coalesced = 0;
        stats.dropped = 0;
        stats.errors = 0;
      },
    };
  }

  createScope(owner: string, allowed?: boolean): BusScope {
    this.ensureOwner(owner);
    const subs = this.ownerSubs.get(owner)!;
    const stats = this.ownerStats.get(owner)!;
    const scopeSubs = new Set<Subscriber>();

    let view: PluginBusView;
    if (allowed === false) {
      const deny = (): never => {
        throw new Error('[缺少权限 bus:message]');
      };
      view = {
        publish: deny,
        subscribe: deny,
        defineChannel: deny,
        send: deny,
        onChannel: deny,
        provide: deny,
        request: deny,
        stats: deny,
        resetStats: deny,
        flush: deny,
      };
    } else {
      const innerInsert = (target: Subscriber[], sub: Subscriber): void => {
        let insertIdx = target.length;
        for (let i = 0; i < target.length; i++) {
          const existing = target[i];
          if (sub.priority > existing.priority) {
            insertIdx = i;
            break;
          } else if (sub.priority === existing.priority) {
            if (sub.seq < existing.seq) {
              insertIdx = i;
              break;
            } else {
              insertIdx = i + 1;
            }
          } else {
            insertIdx = i + 1;
          }
        }
        target.splice(insertIdx, 0, sub);
        scopeSubs.add(sub);
      };

      view = {
        publish: (topic: string, payload: unknown, opts?: PublishOptions): void => {
          this.dispatch(subs, stats, owner, topic, payload, (opts ?? {}).key);
        },

        subscribe: (
          topic: string,
          handler: (payload: unknown, meta: BusMeta) => void,
          opts?: SubscribeOptions,
        ): (() => void) => {
          if (this.disposed) throw new Error('[bus] 已销毁');
          if (!TOPIC_REGEX.test(topic)) {
            throw new Error(`[bus] 非法 topic: "${topic}"`);
          }
          const priorityRaw = opts?.priority ?? 0;
          const priority = priorityRaw >= 0 ? priorityRaw : 0;
          let topicSubs = subs.get(topic);
          if (!topicSubs) {
            topicSubs = [];
            subs.set(topic, topicSubs);
          }
          const newSeq = topicSubs.length > 0 ? topicSubs[topicSubs.length - 1].seq + 1 : 0;
          const newSub: Subscriber = { handler, priority, seq: newSeq };
          innerInsert(topicSubs, newSub);
          return () => {
            const idx = topicSubs.indexOf(newSub);
            if (idx !== -1) {
              topicSubs.splice(idx, 1);
              if (topicSubs.length === 0) subs.delete(topic);
              scopeSubs.delete(newSub);
            }
          };
        },

        defineChannel: () => {
          throw new Error('[缺少权限 bus:message]');
        },
        send: () => {
          throw new Error('[缺少权限 bus:message]');
        },
        onChannel: () => {
          throw new Error('[缺少权限 bus:message]');
        },
        provide: <I, O>(name: string, handler: (input: I, meta: RpcMeta) => O | Promise<O>): (() => void) =>
          this.registerProvider(owner, name, handler),

        request: <I, O>(name: string, input: I, opts?: RequestOptions): Promise<O> =>
          this.invokeProvider(owner, name, input, opts, stats),

        stats: () => ({ ...stats }),
        resetStats: () => {
          throw new Error('[缺少权限 bus:message]');
        },
        flush: () => {
          throw new Error('[缺少权限 bus:message]');
        },
      };
    }

    return {
      view,
      dispose: (): void => {
        // Clean up subscriptions registered through this scope
        for (const sub of scopeSubs) {
          for (const [, topicSubs] of subs) {
            const idx = topicSubs.indexOf(sub);
            if (idx !== -1) {
              topicSubs.splice(idx, 1);
              if (topicSubs.length === 0) {
                // find the topic key to delete from outer map
              }
            }
          }
        }
        // Clean up empty topics for this owner.
        for (const [topic, topicSubs] of subs) {
          if (topicSubs.length === 0) subs.delete(topic);
        }
        // Reject all pending RPCs initiated by this scope's owner
        for (const pending of this.pendingRpc.values()) {
          if (pending.caller === owner) {
            pending.settle(new BusRpcError('disposed', 'Scope disposed'));
          }
        }
      },
    };
  }

  stats(owner?: string): BusStats {
    if (owner) {
      const s = this.ownerStats.get(owner);
      return s ? { ...s } : emptyStats();
    }
    const owners = [...this.ownerSubs.keys()];
    return owners.length > 0 ? { ...this.ownerStats.get(owners[0])! } : emptyStats();
  }

  resetStats(): void {
    for (const s of this.ownerStats.values()) {
      s.published = 0;
      s.delivered = 0;
      s.coalesced = 0;
      s.dropped = 0;
      s.errors = 0;
    }
  }
}

export const PLUGIN_BUS_TOKEN: ServiceToken<PluginBus> = token<PluginBus>('plugin-bus');
