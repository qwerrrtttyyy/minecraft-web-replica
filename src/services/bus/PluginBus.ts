import { ServiceToken, Disposable, token } from '../ServiceContainer';

export interface PluginBusConstructorOptions {
  maxDepth?: number;
  maxFrameKeys?: number;
  rpcTimeoutMs?: number;
}

export type BusChannel = 'sync' | 'frame';

export interface BusCodec<T> {
  encode(value: T): Uint8Array;
  decode(bytes: Uint8Array): T | null;
}

export const rawCodec: BusCodec<Uint8Array> = {
  encode(value: Uint8Array): Uint8Array { return value; },
  decode(bytes: Uint8Array): Uint8Array { return bytes; },
};

export interface PublishOptions { channel?: BusChannel; key?: string; }
export interface SubscribeOptions { priority?: number; }
export interface BusMeta { topic: string; channel: BusChannel; from: string; key?: string; }
export interface BinaryChannelOptions { maxBytes?: number; overflow?: 'drop-oldest' | 'drop-newest' | 'error'; }
export interface BinaryMeta { channel: string; from: string; byteLength: number; }
export interface RpcMeta { from: string; requestId: number; signal: AbortSignal; }
export interface RequestOptions { timeoutMs?: number; signal?: AbortSignal; }
export type BusRpcErrorCode = 'no-provider' | 'timeout' | 'cancelled' | 'provider-disabled' | 'handler-error' | 'disposed';
export class BusRpcError extends Error { readonly code: BusRpcErrorCode; constructor(code: BusRpcErrorCode, msg?: string) { super(msg ?? code); this.code = code; } }
export interface BusStats { published: number; delivered: number; coalesced: number; dropped: number; errors: number; binaryBytes: number; pendingRpc: number; rpcTimeouts: number; rpcFailures: number; }
export interface PluginBusView {
  publish: (topic: string, payload: unknown, opts?: PublishOptions) => void;
  subscribe: (topic: string, handler: (payload: unknown, meta: BusMeta) => void, opts?: SubscribeOptions) => () => void;
  defineChannel: (name: string, options?: BinaryChannelOptions) => { provide: (value: Uint8Array) => void; consume: () => Uint8Array | null; };
  send: (target: string, channel: string, payload: Uint8Array, opts?: { timeoutMs?: number }) => void;
  onChannel: (channel: string, handler: (payload: Uint8Array, meta: BinaryMeta) => void) => () => void;
  provide: <T>(value: T) => ServiceToken<T>;
  request: <T>(target: string, channel: string, payload: unknown, opts?: RequestOptions) => Promise<T>;
  stats: (owner?: string) => BusStats;
}
export interface BusScope { readonly view: PluginBusView; dispose(): void; }

type Subscriber = { handler: (payload: unknown, meta: BusMeta) => void; priority: number; seq: number; };

export class PluginBus implements Disposable {
  private maxDepth: number;
  private ownerSubs = new Map<string, Map<string, Subscriber[]>>();
  private ownerStats = new Map<string, BusStats>();
  private disposed = false;

  constructor(opts: PluginBusConstructorOptions = {}) {
    this.maxDepth = opts.maxDepth ?? 16;
  }

  getView(owner: string): PluginBusView {
    if (!this.ownerSubs.has(owner)) {
      this.ownerSubs.set(owner, new Map());
      this.ownerStats.set(owner, { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 });
    }
    const subs = this.ownerSubs.get(owner)!;
    const stats = this.ownerStats.get(owner)!;

    return {
      publish: (topic: string, payload: unknown, opts?: PublishOptions) => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        const topicSubs = subs.get(topic);
        if (!topicSubs || topicSubs.length === 0) return;
        let delivered = 0, errors = 0;
        for (const handler of topicSubs) {
          try {
            handler(payload, { topic, channel: 'sync' as const, from: owner, key: (opts ?? {}).key });
            delivered++;
          } catch { errors++; }
        }
        stats.published++;
        stats.delivered += delivered;
        stats.errors += errors;
      },

      subscribe: (topic: string, handler: (payload: unknown, meta: BusMeta) => void, opts?: SubscribeOptions): () => void => {
        if (this.disposed) throw new Error('[bus] 已销毁');
        const priority = ((opts ?? {}).priority ?? 0) >= 0 ? (opts ?? {}).priority ?? 0 : 0;
        if (!this.ownerSubs.has(owner)) {
          this.ownerSubs.set(owner, new Map());
          this.ownerStats.set(owner, { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 });
        }
        const ownerSubs = this.ownerSubs.get(owner)!;
        let topicSubs = ownerSubs.get(topic);
        if (!topicSubs) { topicSubs = []; ownerSubs.set(topic, topicSubs); }
        const newSeq = topicSubs.length > 0 ? topicSubs[topicSubs.length - 1].seq + 1 : 0;
        const newSub: Subscriber = { handler, priority, seq: newSeq };
        let insertIdx = topicSubs.length;
        for (let i = 0; i < topicSubs.length; i++) {
          const existing = topicSubs[i];
          if (newSub.priority > existing.priority) { insertIdx = i; break; }
          else if (newSub.priority === existing.priority) {
            if (newSub.seq < existing.seq) { insertIdx = i; break; }
            else { insertIdx = i + 1; }
          }
          else { insertIdx = i + 1; }
        }
        topicSubs.splice(insertIdx, 0, newSub);
        return () => {
          const idx = topicSubs.indexOf(newSub);
          if (idx !== -1) topicSubs.splice(idx, 1);
          if (topicSubs.length === 0) ownerSubs.delete(topic);
        };
      },

      defineChannel: (_name: string, _options?: { maxBytes?: number; overflow?: 'drop-oldest' | 'drop-newest' | 'error' }) => {
        throw new Error('[bus] binary channel not implemented yet');
      },

      send: (_target: string, _channel: string, _payload: Uint8Array, _opts?: { timeoutMs?: number }) => {
        throw new Error('[bus] binary send not implemented yet');
      },

      onChannel: (_channel: string, _handler: any) => {
        throw new Error('[bus] binary onChannel not implemented yet');
      },

      provide: <T>(_value: T): ServiceToken<T> => token<T>('bus:' + Math.random().toString(36).slice(2, 13)) as unknown as ServiceToken<T>,

      request: async <T>(_target: string, _channel: string, _payload: unknown, _opts?: RequestOptions): Promise<T> => {
        throw new Error('[bus] RPC not implemented yet');
      },

      stats: (owner?: string): BusStats => {
        if (owner) {
          const s = this.ownerStats.get(owner);
          return s ? { ...s } : { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 };
        }
        const owners = [...this.ownerSubs.keys()];
        return owners.length > 0 ? { ...this.ownerStats.get(owners[0])! } : { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 };
      },

      resetStats: (owner?: string) => {
        if (owner) {
          const s = this.ownerStats.get(owner);
          if (s) { s.published = 0; s.delivered = 0; s.coalesced = 0; s.dropped = 0; s.errors = 0; }
        } else {
          for (const s of this.ownerStats.values()) { s.published = 0; s.delivered = 0; s.coalesced = 0; s.dropped = 0; s.errors = 0; }
        }
      },
    };
  }

  createScope(owner: string, allowed?: boolean): BusScope {
    if (!this.ownerSubs.has(owner)) {
      this.ownerSubs.set(owner, new Map());
      this.ownerStats.set(owner, { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 });
    }
    const subs = this.ownerSubs.get(owner)!;
    const stats = this.ownerStats.get(owner)!;
    const scopeSubs = new Set<Subscriber>();

    let view: PluginBusView;
    if (allowed === false) {
      view = {
        publish: (_t: string, _p: unknown, _o?: PublishOptions) => { throw new Error('[缺少权限 bus:message]'); },
        subscribe: (_t: string, _h: (payload: unknown, meta: BusMeta) => void, _o?: SubscribeOptions): () => void => { throw new Error('[缺少权限 bus:message]'); },
        defineChannel: (_n: string, _o?: any) => { throw new Error('[缺少权限 bus:message]'); },
        send: (_t: string, _c: string, _p: Uint8Array, _o?: any) => { throw new Error('[缺少权限 bus:message]'); },
        onChannel: (_c: string, _h: any) => { throw new Error('[缺少权限 bus:message]'); },
        provide: <T>(_v: T): ServiceToken<T> => { throw new Error('[缺少权限 bus:message]'); },
        request: async <T>(_t: string, _c: string, _p: unknown, _o?: RequestOptions): Promise<T> => { throw new Error('[缺少权限 bus:message]'); },
        stats: (_o?: string): BusStats => { return { published: 0, delivered: 0, coalesced: 0, dropped: 0, errors: 0, binaryBytes: 0, pendingRpc: 0, rpcTimeouts: 0, rpcFailures: 0 }; },
        resetStats: () => { throw new Error('[缺少权限 bus:message]'); },
      };
    } else {
      const innerInsert = (target: Subscriber[], sub: Subscriber) => {
        let insertIdx = target.length;
        for (let i = 0; i < target.length; i++) {
          const existing = target[i];
          if (sub.priority > existing.priority) { insertIdx = i; break; }
          else if (sub.priority === existing.priority) {
            if (sub.seq < existing.seq) { insertIdx = i; break; }
            else { insertIdx = i + 1; }
          }
          else { insertIdx = i + 1; }
        }
        target.splice(insertIdx, 0, sub);
        scopeSubs.add(sub);
      };

      view = {
        publish: (topic: string, payload: unknown, opts?: PublishOptions) => {
          if (this.disposed) throw new Error('[bus] 已销毁');
          const topicSubs = subs.get(topic);
          if (!topicSubs || topicSubs.length === 0) return;
          let delivered = 0, errors = 0;
          for (const handler of topicSubs) {
            try {
              handler(payload, { topic, channel: 'sync' as const, from: owner, key: (opts ?? {}).key });
              delivered++;
            } catch { errors++; }
          }
          stats.published++;
          stats.delivered += delivered;
          stats.errors += errors;
        },
        subscribe: (topic: string, handler: (payload: unknown, meta: BusMeta) => void, opts?: SubscribeOptions): () => void => {
          const priority = ((opts ?? {}).priority ?? 0) >= 0 ? (opts ?? {}).priority ?? 0 : 0;
          let topicSubs = subs.get(topic);
          if (!topicSubs) { topicSubs = []; subs.set(topic, topicSubs); }
          const newSeq = topicSubs.length > 0 ? topicSubs[topicSubs.length - 1].seq + 1 : 0;
          const newSub: Subscriber = { handler, priority, seq: newSeq };
          innerInsert(topicSubs, newSub);
          return () => {
            const idx = topicSubs.indexOf(newSub);
            if (idx !== -1) topicSubs.splice(idx, 1);
            if (topicSubs.length === 0) subs.delete(topic);
            scopeSubs.delete(newSub);
          };
        },
        defineChannel: (_n: string, _o?: any) => { throw new Error('[缺少权限 bus:message]'); },
        send: (_t: string, _c: string, _p: Uint8Array, _o?: any) => { throw new Error('[缺少权限 bus:message]'); },
        onChannel: (_c: string, _h: any) => { throw new Error('[缺少权限 bus:message]'); },
        provide: <T>(_v: T): ServiceToken<T> => { throw new Error('[缺少权限 bus:message]'); },
        request: async <T>(_t: string, _c: string, _p: unknown, _o?: RequestOptions): Promise<T> => { throw new Error('[缺少权限 bus:message]'); },
        stats: (_o?: string): BusStats => { return { ...stats }; },
        resetStats: () => { throw new Error('[缺少权限 bus:message]'); },
      };
    }

    return {
      view,
      dispose: () => {
        for (const sub of scopeSubs) {
          for (const [topic, topicSubs] of subs) {
            const idx = topicSubs.indexOf(sub);
            if (idx !== -1) { topicSubs.splice(idx, 1); if (topicSubs.length === 0) subs.delete(topic); }
          }
        }
        stats.published = 0; stats.delivered = 0; stats.coalesced = 0; stats.dropped = 0; stats.errors = 0;
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ownerSubs.clear();
    this.ownerStats.clear();
  }
}
