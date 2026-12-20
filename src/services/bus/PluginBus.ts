import { type Disposable, type ServiceToken, token } from '../ServiceContainer';
import type {
  BusCodec,
  BusMeta,
  BusRpcErrorCode,
  BusScope,
  BusStats,
  PluginBusView,
  PublishOptions,
  RequestOptions,
  SubscribeOptions,
} from './types';
import { owns, TOPIC_REGEX } from './types';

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

export class BusRpcError extends Error {
  readonly code: BusRpcErrorCode;
  constructor(code: BusRpcErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'BusRpcError';
    this.code = code;
  }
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
  private readonly ownerSubs = new Map<string, Map<string, Subscriber[]>>();
  private readonly ownerStats = new Map<string, BusStats>();
  private recursionDepth = 0;
  private disposed = false;

  constructor(opts: PluginBusConstructorOptions = {}) {
    this.maxDepth = opts.maxDepth ?? 16;
  }

  private ensureOwner(owner: string): void {
    if (!this.ownerSubs.has(owner)) {
      this.ownerSubs.set(owner, new Map());
      this.ownerStats.set(owner, emptyStats());
    }
  }

  /** 命名空间所有权：topic 必须是 owner + ':' 前缀且名称剩余非空。 */
  private checkNamespace(owner: string, topic: string): void {
    if (!TOPIC_REGEX.test(topic)) {
      throw new Error(`[bus] 非法 topic: "${topic}"`);
    }
    if (!owns(owner, topic)) {
      throw new Error(`[bus] 命名空间不允许: owner="${owner}" topic="${topic}"`);
    }
  }

  /** 同步通道派发：订阅按 priority 降序、同优先级注册序升序；抛错隔离；递归受 maxDepth 保护。 */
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

  getView(owner: string): PluginBusView {
    this.ensureOwner(owner);
    const subs = this.ownerSubs.get(owner)!;
    const stats = this.ownerStats.get(owner)!;

    return {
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

      defineChannel: () => {
        throw new Error('[bus] binary channel not implemented yet');
      },

      send: () => {
        throw new Error('[bus] binary send not implemented yet');
      },

      onChannel: () => {
        throw new Error('[bus] binary onChannel not implemented yet');
      },

      provide: <T>(_value: T): ServiceToken<T> =>
        token<T>('bus:' + Math.random().toString(36).slice(2, 13)) as unknown as ServiceToken<T>,

      request: async <T>(_target: string, _channel: string, _payload: unknown, _opts?: RequestOptions): Promise<T> => {
        throw new Error('[bus] RPC not implemented yet');
      },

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
        provide: () => {
          throw new Error('[缺少权限 bus:message]');
        },
        request: async () => {
          throw new Error('[缺少权限 bus:message]');
        },
        stats: () => ({ ...stats }),
        resetStats: () => {
          throw new Error('[缺少权限 bus:message]');
        },
      };
    }

    return {
      view,
      dispose: (): void => {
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ownerSubs.clear();
    this.ownerStats.clear();
    this.recursionDepth = 0;
  }
}

export const PLUGIN_BUS_TOKEN: ServiceToken<PluginBus> = token<PluginBus>('plugin-bus');
