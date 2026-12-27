/**
 * 日志服务（v3 交付的日志工具）。
 *
 * 定位：全应用统一的可订阅日志设施——内存环形缓冲 + 级别 / 作用域过滤 + 多出口
 * （控制台、面板、测试捕获）。它不替代浏览器 console，而是把散落的日志源
 * （插件 ctx.log、联机链路通知、战斗 / 拾取等事件）聚到一处，方便排查与回放。
 *
 * 纯逻辑、无 DOM 依赖；面板与 console sink 由装配层按需接入。
 * 错误归一化 / 全局捕获 / 错误报告见 `ErrorReporter.ts`。
 */

import { type ServiceToken, token } from '../ServiceContainer';

/** 日志服务令牌（组装根 provide；所有插件与内置模块均可取用） */
export const LOG_TOKEN: ServiceToken<LogService> = token<LogService>('log');

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** 级别权重：数值越大越严重，便于做「只记 info 以上」这类过滤 */
export const LOG_LEVEL_WEIGHT: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogEntry {
  /** 单调递增序号（环形覆盖后仍单调，便于排序 / 去重） */
  readonly seq: number;
  /** performance.now() 语义的时间戳（毫秒），适合做相对耗时 */
  readonly time: number;
  /** 绝对墙钟时间（epoch 毫秒），导出 / 跨会话排查用；旧入口可能缺省 */
  readonly wallTime: number;
  readonly level: LogLevel;
  /** 来源作用域：如 'plugin:demo:welcome' / 'net' / 'boot' */
  readonly scope: string;
  readonly message: string;
  /** 结构化细节（对象会被原样保留，由出口决定如何呈现） */
  readonly detail?: unknown;
}

export type LogSink = (entry: LogEntry) => void;

export interface LogServiceOptions {
  /** 环形缓冲容量，默认 500；超出后最旧的条目被覆盖 */
  readonly capacity?: number;
  /** 最低记录级别，默认 'debug'（全收） */
  readonly minLevel?: LogLevel;
}

export interface LogQuery {
  /** 精确级别过滤（'all' 或省略表示不限） */
  readonly level?: LogLevel | 'all';
  /** 最低级别过滤 */
  readonly minLevel?: LogLevel;
  /** 作用域子串（不区分大小写） */
  readonly scope?: string;
  /** 消息 / detail 子串（不区分大小写） */
  readonly search?: string;
  /** 只取 seq 大于该值的条目 */
  readonly sinceSeq?: number;
  /** 最多返回最近 N 条 */
  readonly limit?: number;
}

export interface LogStats {
  /** 当前环形缓冲内的条目数 */
  readonly total: number;
  /** 累计写入（通过级别过滤的）条数 */
  readonly written: number;
  /** 累计因容量覆盖而淘汰的条数 */
  readonly dropped: number;
  readonly capacity: number;
  readonly byLevel: Readonly<Record<LogLevel, number>>;
  readonly scopes: readonly { readonly scope: string; readonly count: number }[];
}

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  cause?: SerializedError;
}

export interface LogChild {
  readonly scope: string;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  captureError(error: unknown, context?: unknown): void;
}

const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

/** 任意实参 → 可读文本：字符串直取，其余尽量 JSON 化，失败则 String() */
export const formatLogArgs = (args: readonly unknown[]): string => {
  const parts = args.map((value) => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  });
  return parts.join(' ');
};

/**
 * Error / 非 Error 异常 → 可 JSON 化的结构（保留 stack 与 cause 链）。
 * 用于日志 detail、错误报告导出；调用方无需自己处理循环引用或不可序列化对象。
 */
export function serializeError(error: unknown, depth = 0): SerializedError {
  if (error instanceof Error) {
    const out: SerializedError = { name: error.name || 'Error', message: error.message };
    if (error.stack) out.stack = error.stack;
    const cause = (error as { cause?: unknown }).cause;
    if (cause !== undefined && depth < 4) out.cause = serializeError(cause, depth + 1);
    return out;
  }
  if (typeof error === 'object' && error !== null) {
    const obj = error as { name?: unknown; message?: unknown; stack?: unknown; cause?: unknown };
    const name = typeof obj.name === 'string' ? obj.name : 'NonError';
    let message: string;
    if (typeof obj.message === 'string') {
      message = obj.message;
    } else {
      try {
        message = JSON.stringify(error) ?? String(error);
      } catch {
        message = String(error);
      }
    }
    const out: SerializedError = { name, message };
    if (typeof obj.stack === 'string') out.stack = obj.stack;
    if (obj.cause !== undefined && depth < 4) out.cause = serializeError(obj.cause, depth + 1);
    return out;
  }
  return { name: 'NonError', message: String(error) };
}

/** 任意值 → JSON 安全值（循环引用 / Error / BigInt / 函数都有可读替身） */
export function safeJson(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'undefined') return undefined;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (value instanceof Error) return serializeError(value);
  if (depth >= 6) return '[MaxDepth]';
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.map((v) => safeJson(v, depth + 1, seen));
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const converted = safeJson(v, depth + 1, seen);
        if (converted !== undefined) out[k] = converted;
      }
      return out;
    } finally {
      // 只把祖先链算作循环引用：同一对象在兄弟分支重复出现时仍完整输出
      seen.delete(value);
    }
  }
  return String(value);
}

/** 单条日志 → 可读文本（含绝对时间、级别、作用域与 detail） */
export function formatLogEntry(entry: LogEntry): string {
  const ts = new Date(entry.wallTime || entry.time).toISOString();
  const head = `[${ts}] [${entry.level.toUpperCase()}] ${entry.scope}: ${entry.message}`;
  if (entry.detail === undefined) return head;
  let detailText: string;
  try {
    detailText = JSON.stringify(safeJson(entry.detail), null, 2);
  } catch {
    detailText = String(entry.detail);
  }
  return `${head}\n  detail: ${detailText}`;
}

const detailToText = (detail: unknown): string => {
  if (detail === undefined) return '';
  try {
    return JSON.stringify(safeJson(detail));
  } catch {
    return String(detail);
  }
};

export class LogService {
  private readonly capacity: number;
  private minWeight: number;
  private minLevelName: LogLevel;
  private readonly buffer: LogEntry[] = [];
  private readonly sinks = new Set<LogSink>();
  private readonly listeners = new Set<(entries: readonly LogEntry[]) => void>();
  private seq = 0;
  private written = 0;
  private dropped = 0;
  private dispatching = 0;

  constructor(options: LogServiceOptions = {}) {
    this.capacity = Math.max(16, options.capacity ?? 500);
    this.minLevelName = options.minLevel ?? 'debug';
    this.minWeight = LOG_LEVEL_WEIGHT[this.minLevelName];
  }

  /** 运行时调整最低记录级别（例如 `?log=warn` 降噪，或调试时切回 debug） */
  setMinLevel(level: LogLevel): void {
    this.minLevelName = level;
    this.minWeight = LOG_LEVEL_WEIGHT[level];
  }

  /** 当前最低记录级别 */
  minLevel(): LogLevel {
    return this.minLevelName;
  }

  debug(scope: string, ...args: unknown[]): void {
    this.write('debug', scope, args);
  }

  info(scope: string, ...args: unknown[]): void {
    this.write('info', scope, args);
  }

  warn(scope: string, ...args: unknown[]): void {
    this.write('warn', scope, args);
  }

  error(scope: string, ...args: unknown[]): void {
    this.write('error', scope, args);
  }

  /**
   * 记录一个异常（error 级别）：自动序列化 Error（含 stack / cause），
   * 并把调用点提供的上下文放进 detail.context。
   */
  captureError(scope: string, error: unknown, context?: unknown): void {
    const detail: Record<string, unknown> = { error: serializeError(error) };
    if (context !== undefined) detail.context = safeJson(context);
    this.write('error', scope, [error], detail);
  }

  /** 写一条日志（args 为消息片段；detail 为可选结构化细节） */
  write(level: LogLevel, scope: string, args: readonly unknown[], detail?: unknown): void {
    if (LOG_LEVEL_WEIGHT[level] < this.minWeight) return;
    // 参数里带 Error 且未显式给 detail 时，自动把 stack 等结构化信息收进 detail
    let resolvedDetail = detail;
    if (resolvedDetail === undefined) {
      const err = args.find((a): a is Error => a instanceof Error);
      if (err) resolvedDetail = serializeError(err);
    }
    const entry: LogEntry = {
      seq: ++this.seq,
      time: (globalThis.performance?.now?.() ?? Date.now()) as number,
      wallTime: Date.now(),
      level,
      scope,
      message: formatLogArgs(args),
      ...(resolvedDetail === undefined ? {} : { detail: resolvedDetail }),
    };
    this.buffer.push(entry);
    this.written++;
    if (this.buffer.length > this.capacity) {
      const remove = this.buffer.length - this.capacity;
      this.buffer.splice(0, remove);
      this.dropped += remove;
    }
    this.dispatching++;
    try {
      for (const sink of [...this.sinks]) {
        try {
          sink(entry);
        } catch (e) {
          // sink 抛错不能影响调用方（例如某面板渲染炸了）
          console.error('[logs] sink 异常', e);
        }
      }
      for (const listener of [...this.listeners]) {
        try {
          listener(this.buffer);
        } catch (e) {
          console.error('[logs] listener 异常', e);
        }
      }
    } finally {
      this.dispatching--;
    }
  }

  /** 是否正在向 sink / listener 派发（console 捕获桥据此避免重入递归） */
  isDispatching(): boolean {
    return this.dispatching > 0;
  }

  /** 当前环形缓冲快照（按时间升序） */
  entries(): readonly LogEntry[] {
    return this.buffer;
  }

  /** 按条件查询缓冲；结果按时间升序 */
  query(query: LogQuery = {}): LogEntry[] {
    const minWeight = query.minLevel ? LOG_LEVEL_WEIGHT[query.minLevel] : 0;
    const scope = query.scope?.trim().toLowerCase() ?? '';
    const search = query.search?.trim().toLowerCase() ?? '';
    let out = this.buffer.filter((e) => {
      if (query.level && query.level !== 'all' && e.level !== query.level) return false;
      if (LOG_LEVEL_WEIGHT[e.level] < minWeight) return false;
      if (scope && !e.scope.toLowerCase().includes(scope)) return false;
      if (query.sinceSeq !== undefined && e.seq <= query.sinceSeq) return false;
      if (search && !`${e.message}\n${detailToText(e.detail)}`.toLowerCase().includes(search)) return false;
      return true;
    });
    if (query.limit !== undefined && query.limit >= 0 && out.length > query.limit) out = out.slice(-query.limit);
    return out;
  }

  /** 缓冲与累计统计（按级别 / 作用域计数、淘汰数） */
  stats(): LogStats {
    const byLevel: Record<LogLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 };
    const scopeCounts = new Map<string, number>();
    for (const e of this.buffer) {
      byLevel[e.level]++;
      scopeCounts.set(e.scope, (scopeCounts.get(e.scope) ?? 0) + 1);
    }
    const scopes = [...scopeCounts.entries()]
      .map(([scope, count]) => ({ scope, count }))
      .sort((a, b) => b.count - a.count || a.scope.localeCompare(b.scope));
    return {
      total: this.buffer.length,
      written: this.written,
      dropped: this.dropped,
      capacity: this.capacity,
      byLevel,
      scopes,
    };
  }

  /** 导出当前缓冲为可读文本（每条含绝对时间 / 级别 / 作用域 / detail） */
  exportText(entries: readonly LogEntry[] = this.buffer): string {
    return entries.map(formatLogEntry).join('\n');
  }

  /** 已注册出口数量（console 捕获桥在无出口时自行回显，避免吞掉输出） */
  sinkCount(): number {
    return this.sinks.size;
  }

  /** 绑定作用域的子日志器（模块内少传 scope，仍写入同一缓冲） */
  child(scope: string): LogChild {
    return {
      scope,
      debug: (...args) => this.debug(scope, ...args),
      info: (...args) => this.info(scope, ...args),
      warn: (...args) => this.warn(scope, ...args),
      error: (...args) => this.error(scope, ...args),
      captureError: (error, context) => this.captureError(scope, error, context),
    };
  }

  /** 清空缓冲（不影响已注册出口的历史行为） */
  clear(): void {
    this.buffer.length = 0;
    for (const listener of [...this.listeners]) {
      try {
        listener(this.buffer);
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 注册出口（console sink / 面板收集器等）；返回注销函数 */
  addSink(sink: LogSink): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  /** 订阅缓冲变化（新增或清空都会回调，参数为整段缓冲） */
  subscribe(listener: (entries: readonly LogEntry[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  static levels(): readonly LogLevel[] {
    return LEVELS;
  }
}

/** console 捕获桥在替换后的 console 方法上挂的原始方法引用（跨模块共享的 Symbol） */
const CONSOLE_ORIGINAL = Symbol.for('minecraft-ts.console-capture.original');

const resolveConsoleFn = (level: LogLevel): ((...args: unknown[]) => void) => {
  const current = console[level] as ((...args: unknown[]) => void) & {
    [CONSOLE_ORIGINAL]?: (...args: unknown[]) => void;
  };
  return (current[CONSOLE_ORIGINAL] ?? current).bind(console);
};

/** 默认控制台出口：按级别映射到 console 方法，便于 devtools 直接看 */
export function consoleSink(minLevel: LogLevel = 'debug'): LogSink {
  const min = LOG_LEVEL_WEIGHT[minLevel];
  // 若 console 已被捕获桥替换，则取回桥接前的原始方法：避免「日志 → 控制台 → 日志」递归。
  // （创建时解析：测试里 spyOn 之后创建的 sink 仍能命中 spy）
  const out: Record<LogLevel, (...args: unknown[]) => void> = {
    debug: resolveConsoleFn('debug'),
    info: resolveConsoleFn('info'),
    warn: resolveConsoleFn('warn'),
    error: resolveConsoleFn('error'),
  };
  return (entry) => {
    if (LOG_LEVEL_WEIGHT[entry.level] < min) return;
    out[entry.level](`[${entry.scope}]`, entry.message, entry.detail ?? '');
  };
}
