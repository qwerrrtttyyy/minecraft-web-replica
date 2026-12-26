/**
 * 日志服务（v3 交付的日志工具）。
 *
 * 定位：全应用统一的可订阅日志设施——内存环形缓冲 + 级别 / 作用域过滤 + 多出口
 * （控制台、面板、测试捕获）。它不替代浏览器 console，而是把散落的日志源
 * （插件 ctx.log、联机链路通知、战斗 / 拾取等事件）聚到一处，方便排查与回放。
 *
 * 纯逻辑、无 DOM 依赖；面板与 console sink 由装配层按需接入。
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
  /** performance.now() 语义的时间戳（毫秒） */
  readonly time: number;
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

export class LogService {
  private readonly capacity: number;
  private readonly minWeight: number;
  private readonly buffer: LogEntry[] = [];
  private readonly sinks = new Set<LogSink>();
  private readonly listeners = new Set<(entries: readonly LogEntry[]) => void>();
  private seq = 0;

  constructor(options: LogServiceOptions = {}) {
    this.capacity = Math.max(16, options.capacity ?? 500);
    this.minWeight = LOG_LEVEL_WEIGHT[options.minLevel ?? 'debug'];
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

  /** 写一条日志（args 为消息片段；detail 为可选结构化细节） */
  write(level: LogLevel, scope: string, args: readonly unknown[], detail?: unknown): void {
    if (LOG_LEVEL_WEIGHT[level] < this.minWeight) return;
    const entry: LogEntry = {
      seq: ++this.seq,
      time: (globalThis.performance?.now?.() ?? Date.now()) as number,
      level,
      scope,
      message: formatLogArgs(args),
      ...(detail === undefined ? {} : { detail }),
    };
    this.buffer.push(entry);
    if (this.buffer.length > this.capacity) this.buffer.splice(0, this.buffer.length - this.capacity);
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
  }

  /** 当前环形缓冲快照（按时间升序） */
  entries(): readonly LogEntry[] {
    return this.buffer;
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

/** 默认控制台出口：按级别映射到 console 方法，便于 devtools 直接看 */
export function consoleSink(minLevel: LogLevel = 'debug'): LogSink {
  const min = LOG_LEVEL_WEIGHT[minLevel];
  return (entry) => {
    if (LOG_LEVEL_WEIGHT[entry.level] < min) return;
    const prefix = `[${entry.scope}]`;
    const fn =
      entry.level === 'error'
        ? console.error
        : entry.level === 'warn'
          ? console.warn
          : entry.level === 'debug'
            ? console.debug
            : console.info;
    fn.call(console, prefix, entry.message, entry.detail ?? '');
  };
}
