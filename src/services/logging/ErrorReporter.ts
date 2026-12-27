/**
 * 错误归一化、全局捕获与错误报告（观测层）。
 *
 * 纯逻辑模块：不依赖 three / DOM。全局 error / unhandledrejection 与 console 捕获
 * 通过可注入的 target / console 工作，Node 下可直接用假 target 做回归。
 *
 * 能力：
 * - ErrorReporter：把任意异常归一化为结构化记录，按「名称 + 消息 + 栈顶帧」去重计数；
 * - installGlobalErrorCapture：window error / unhandledrejection → 错误库 + LogService；
 * - installConsoleCapture：console.warn / console.error → LogService + 错误库（带防递归）；
 * - buildErrorReport / formatErrorReportText：汇总环境、诊断、性能、日志与错误的可导出报告。
 */

import {
  formatLogArgs,
  formatLogEntry,
  type LogEntry,
  type LogService,
  type LogStats,
  type SerializedError,
  safeJson,
  serializeError,
} from './LogService';

export type ErrorSource = 'window' | 'promise' | 'console' | 'scheduler' | 'event' | 'log' | 'manual';

export interface ErrorRecord {
  readonly id: number;
  readonly source: ErrorSource;
  readonly scope: string;
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly filename?: string;
  readonly line?: number;
  readonly column?: number;
  readonly firstTime: number;
  readonly lastTime: number;
  readonly count: number;
  readonly context?: unknown;
}

export interface ErrorSummary {
  readonly unique: number;
  readonly total: number;
  readonly bySource: Readonly<Record<string, number>>;
  readonly byScope: Readonly<Record<string, number>>;
  readonly lastTime?: number;
  readonly lastMessage?: string;
}

export interface ErrorReporterOptions {
  /** 错误记录容量，默认 200；超出后最旧的记录被淘汰 */
  readonly capacity?: number;
  /** 时钟注入（测试用），默认 Date.now */
  readonly now?: () => number;
}

export interface ErrorLocation {
  readonly filename?: string;
  readonly line?: number;
  readonly column?: number;
}

interface MutableErrorRecord {
  id: number;
  source: ErrorSource;
  scope: string;
  name: string;
  message: string;
  stack?: string;
  filename?: string;
  line?: number;
  column?: number;
  firstTime: number;
  lastTime: number;
  count: number;
  context?: unknown;
}

const topStackFrame = (stack?: string): string => {
  if (!stack) return '';
  for (const line of stack.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('at ')) return trimmed.slice(0, 160);
  }
  return '';
};

const copyRecord = (r: MutableErrorRecord): ErrorRecord => ({
  id: r.id,
  source: r.source,
  scope: r.scope,
  name: r.name,
  message: r.message,
  ...(r.stack !== undefined ? { stack: r.stack } : {}),
  ...(r.filename !== undefined ? { filename: r.filename } : {}),
  ...(r.line !== undefined ? { line: r.line } : {}),
  ...(r.column !== undefined ? { column: r.column } : {}),
  firstTime: r.firstTime,
  lastTime: r.lastTime,
  count: r.count,
  ...(r.context !== undefined ? { context: r.context } : {}),
});

export class ErrorReporter {
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly records: MutableErrorRecord[] = [];
  private readonly byFingerprint = new Map<string, MutableErrorRecord>();
  private seq = 0;

  constructor(options: ErrorReporterOptions = {}) {
    this.capacity = Math.max(16, options.capacity ?? 200);
    this.now = options.now ?? (() => Date.now());
  }

  /** 归一化并记录一个异常；同指纹（名称 + 消息 + 栈顶帧）只累加次数 */
  report(
    error: unknown,
    source: ErrorSource = 'manual',
    scope = 'app',
    context?: unknown,
    location?: ErrorLocation,
  ): ErrorRecord {
    return this.insert(serializeError(error), source, scope, context, location);
  }

  /** 记录一条纯文本错误（无 Error 对象时使用） */
  reportMessage(
    message: string,
    source: ErrorSource = 'manual',
    scope = 'app',
    context?: unknown,
    location?: ErrorLocation,
  ): ErrorRecord {
    return this.insert({ name: 'Message', message }, source, scope, context, location);
  }

  private insert(
    serialized: SerializedError,
    source: ErrorSource,
    scope: string,
    context?: unknown,
    location?: ErrorLocation,
  ): ErrorRecord {
    const fingerprint = `${serialized.name}|${serialized.message}|${topStackFrame(serialized.stack)}`;
    const time = this.now();
    const existing = this.byFingerprint.get(fingerprint);
    if (existing) {
      existing.count++;
      existing.lastTime = time;
      if (existing.context === undefined && context !== undefined) existing.context = safeJson(context);
      if (existing.filename === undefined && location?.filename !== undefined) existing.filename = location.filename;
      if (existing.line === undefined && location?.line !== undefined) existing.line = location.line;
      if (existing.column === undefined && location?.column !== undefined) existing.column = location.column;
      return copyRecord(existing);
    }
    const record: MutableErrorRecord = {
      id: ++this.seq,
      source,
      scope,
      name: serialized.name,
      message: serialized.message,
      ...(serialized.stack !== undefined ? { stack: serialized.stack } : {}),
      ...(location?.filename !== undefined ? { filename: location.filename } : {}),
      ...(location?.line !== undefined ? { line: location.line } : {}),
      ...(location?.column !== undefined ? { column: location.column } : {}),
      firstTime: time,
      lastTime: time,
      count: 1,
      ...(context !== undefined ? { context: safeJson(context) } : {}),
    };
    this.records.push(record);
    this.byFingerprint.set(fingerprint, record);
    if (this.records.length > this.capacity) {
      const removed = this.records.shift();
      if (removed) {
        for (const [key, value] of this.byFingerprint) {
          if (value === removed) {
            this.byFingerprint.delete(key);
            break;
          }
        }
      }
    }
    return copyRecord(record);
  }

  /** 当前错误记录（按首次出现顺序，返回副本） */
  list(): ErrorRecord[] {
    return this.records.map(copyRecord);
  }

  /** 最近 N 条错误记录 */
  recent(limit = 20): ErrorRecord[] {
    return this.records.slice(-Math.max(0, limit)).map(copyRecord);
  }

  /** 汇总统计（唯一数 / 总次数 / 来源与作用域分布 / 最近错误） */
  summary(): ErrorSummary {
    const bySource: Record<string, number> = {};
    const byScope: Record<string, number> = {};
    let total = 0;
    let lastTime: number | undefined;
    let lastMessage: string | undefined;
    let latest = -Infinity;
    for (const r of this.records) {
      total += r.count;
      bySource[r.source] = (bySource[r.source] ?? 0) + r.count;
      byScope[r.scope] = (byScope[r.scope] ?? 0) + r.count;
      if (r.lastTime > latest) {
        latest = r.lastTime;
        lastTime = r.lastTime;
        lastMessage = r.message;
      }
    }
    return {
      unique: this.records.length,
      total,
      bySource,
      byScope,
      ...(lastTime !== undefined ? { lastTime } : {}),
      ...(lastMessage !== undefined ? { lastMessage } : {}),
    };
  }

  /** 最近一次错误（无记录返回 null） */
  last(): ErrorRecord | null {
    let latest: MutableErrorRecord | null = null;
    for (const r of this.records) {
      if (!latest || r.lastTime >= latest.lastTime) latest = r;
    }
    return latest ? copyRecord(latest) : null;
  }

  clear(): void {
    this.records.length = 0;
    this.byFingerprint.clear();
  }

  dispose(): void {
    this.clear();
  }
}

// ============================================================================
// 全局错误捕获
// ============================================================================

export interface ErrorEventLike {
  message?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
  error?: unknown;
}

export interface RejectionEventLike {
  reason?: unknown;
}

/** 可注入的全局事件目标（浏览器传 window；测试传假对象） */
export interface ErrorEventTargetLike {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface GlobalCaptureDeps {
  log: LogService;
  errors: ErrorReporter;
  target?: ErrorEventTargetLike | null;
}

/** 安装 window error / unhandledrejection 捕获；返回卸载函数 */
export function installGlobalErrorCapture(deps: GlobalCaptureDeps): () => void {
  const target = deps.target;
  if (!target) return () => {};
  const onError = (raw: unknown): void => {
    const ev = (raw ?? {}) as ErrorEventLike;
    const location: ErrorLocation = {
      ...(ev.filename !== undefined ? { filename: ev.filename } : {}),
      ...(ev.lineno !== undefined ? { line: ev.lineno } : {}),
      ...(ev.colno !== undefined ? { column: ev.colno } : {}),
    };
    const context = { ...location };
    if (ev.error !== undefined) {
      deps.errors.report(ev.error, 'window', 'window', context, location);
      deps.log.captureError('window', ev.error, context);
    } else {
      const message = ev.message && ev.message.length > 0 ? ev.message : '未知脚本错误';
      deps.errors.reportMessage(message, 'window', 'window', context, location);
      deps.log.error('window', message, context);
    }
  };
  const onRejection = (raw: unknown): void => {
    const ev = (raw ?? {}) as RejectionEventLike;
    const reason = ev.reason !== undefined ? ev.reason : '未知未处理的 Promise 拒绝';
    deps.errors.report(reason, 'promise', 'promise');
    deps.log.captureError('promise', reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

// ============================================================================
// console 捕获
// ============================================================================

export type ConsoleCaptureLevel = 'warn' | 'error';

export interface ConsoleCaptureDeps {
  log: LogService;
  errors?: ErrorReporter;
  /** 捕获级别，默认 warn + error */
  levels?: readonly ConsoleCaptureLevel[];
}

/**
 * 把散落各模块的 console.warn / console.error 汇入 LogService（error 同时进错误库）。
 * 带重入保护：LogService 的 consoleSink 写回 console 时直接走原始方法，不会递归。
 * 返回卸载函数（恢复原始 console 方法）。
 */
export function installConsoleCapture(deps: ConsoleCaptureDeps): () => void {
  const levels = deps.levels ?? (['warn', 'error'] as const);
  const originals: Partial<Record<ConsoleCaptureLevel, (...args: unknown[]) => void>> = {};
  const CONSOLE_ORIGINAL = Symbol.for('minecraft-ts.console-capture.original');
  let depth = 0;

  for (const level of levels) {
    const raw = console[level] as ((...args: unknown[]) => void) & {
      [CONSOLE_ORIGINAL]?: (...args: unknown[]) => void;
    };
    // 嵌套安装时取最内层的原始方法，避免「桥接 → 桥接」互相转发
    const original = (raw[CONSOLE_ORIGINAL] ?? raw).bind(console);
    originals[level] = raw;
    const patched = (...args: unknown[]): void => {
      // depth：桥自身派发期间的重入；isDispatching：日志派发（sink / listener）期间
      // 调用 console 时直接走原始方法，避免「sink 抛错 → console.error → 再派发」递归。
      if (depth > 0 || deps.log.isDispatching()) {
        original(...args);
        return;
      }
      depth++;
      try {
        deps.log.write(level, 'console', args);
        if (level === 'error' && deps.errors) {
          const err = args.find((a): a is Error => a instanceof Error);
          if (err) deps.errors.report(err, 'console', 'console');
          else deps.errors.reportMessage(formatLogArgs(args), 'console', 'console');
        }
        // 还没有任何日志出口时自行回显，避免捕获桥吞掉控制台输出
        if (deps.log.sinkCount() === 0) original(...args);
      } catch {
        original(...args);
      } finally {
        depth--;
      }
    };
    (patched as unknown as Record<symbol, unknown>)[CONSOLE_ORIGINAL] = original;
    console[level] = patched as (typeof console)[typeof level];
  }

  return () => {
    for (const level of levels) {
      const original = originals[level];
      if (original) console[level] = original as (typeof console)[typeof level];
    }
  };
}

// ============================================================================
// 错误报告
// ============================================================================

export interface ErrorReportBundle {
  readonly generatedAt: string;
  readonly version: string;
  readonly release?: string;
  readonly environment: Record<string, unknown>;
  readonly errorSummary: ErrorSummary;
  readonly errors: ErrorRecord[];
  readonly diagnostics: { report: unknown; snapshot: unknown } | null;
  readonly perf: { stats: unknown; scheduler: unknown } | null;
  readonly logStats: LogStats;
  readonly logs: LogEntry[];
}

export interface ErrorReportInput {
  readonly version: string;
  readonly release?: string;
  readonly log: LogService;
  readonly errors: ErrorReporter;
  readonly diagnostics?: { readonly report?: unknown; readonly snapshot?: unknown } | null;
  readonly perf?: { readonly stats?: unknown; readonly scheduler?: unknown } | null;
  readonly environment?: Record<string, unknown>;
  readonly now?: () => number;
  /** 报告中最多携带的日志条数，默认 500 */
  readonly maxLogs?: number;
}

/** 汇总为可 JSON 序列化 / 可复制下载的错误报告包 */
export function buildErrorReport(input: ErrorReportInput): ErrorReportBundle {
  const now = input.now ?? (() => Date.now());
  const logs = input.log.entries().slice(-(input.maxLogs ?? 500));
  return {
    generatedAt: new Date(now()).toISOString(),
    version: input.version,
    ...(input.release ? { release: input.release } : {}),
    environment: (safeJson(input.environment ?? {}) ?? {}) as Record<string, unknown>,
    errorSummary: input.errors.summary(),
    errors: input.errors.list(),
    diagnostics: input.diagnostics
      ? {
          report: safeJson(input.diagnostics.report ?? null) ?? null,
          snapshot: safeJson(input.diagnostics.snapshot ?? null) ?? null,
        }
      : null,
    perf: input.perf
      ? {
          stats: safeJson(input.perf.stats ?? null) ?? null,
          scheduler: safeJson(input.perf.scheduler ?? null) ?? null,
        }
      : null,
    logStats: input.log.stats(),
    logs: logs.map((e) => ({
      ...e,
      ...(e.detail !== undefined ? { detail: safeJson(e.detail) } : {}),
    })),
  };
}

/** 错误报告包 → 人类可读文本（可直接贴进 Issue） */
export function formatErrorReportText(bundle: ErrorReportBundle): string {
  const lines: string[] = [];
  lines.push('Minecraft TS 错误报告');
  lines.push(`版本: ${bundle.version}${bundle.release ? ` (${bundle.release})` : ''}`);
  lines.push(`生成时间: ${bundle.generatedAt}`);

  const envEntries = Object.entries(bundle.environment);
  if (envEntries.length > 0) {
    lines.push('环境:');
    for (const [k, v] of envEntries) lines.push(`  ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  }

  const sum = bundle.errorSummary;
  lines.push('');
  lines.push(`错误汇总: 唯一 ${sum.unique} / 总计 ${sum.total} 次`);
  const sourceText = Object.entries(sum.bySource)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  if (sourceText) lines.push(`  来源: ${sourceText}`);

  lines.push('');
  lines.push('## 错误记录');
  if (bundle.errors.length === 0) {
    lines.push('（未捕获到错误）');
  } else {
    for (const e of bundle.errors) {
      lines.push(
        `#${e.id} [${e.source}/${e.scope}] ${e.name}: ${e.message} ×${e.count}（首次 ${new Date(e.firstTime).toISOString()}，最近 ${new Date(e.lastTime).toISOString()}）`,
      );
      if (e.filename !== undefined || e.line !== undefined) {
        lines.push(`  位置: ${e.filename ?? '?'}:${e.line ?? '?'}:${e.column ?? '?'}`);
      }
      if (e.stack) {
        lines.push('  堆栈:');
        for (const l of e.stack.split('\n')) lines.push(`    ${l}`);
      }
      if (e.context !== undefined) lines.push(`  上下文: ${JSON.stringify(e.context)}`);
    }
  }

  if (bundle.diagnostics) {
    lines.push('');
    lines.push('## 运行时诊断');
    lines.push(JSON.stringify(bundle.diagnostics.report, null, 2));
    lines.push('');
    lines.push('## 运行时快照');
    lines.push(JSON.stringify(bundle.diagnostics.snapshot, null, 2));
  }

  if (bundle.perf) {
    lines.push('');
    lines.push('## 性能与调度');
    lines.push(JSON.stringify(bundle.perf, null, 2));
  }

  lines.push('');
  lines.push(
    `## 最近日志（${bundle.logs.length} 条 / 累计写入 ${bundle.logStats.written}，淘汰 ${bundle.logStats.dropped}）`,
  );
  if (bundle.logs.length === 0) lines.push('（暂无日志）');
  else lines.push(bundle.logs.map(formatLogEntry).join('\n'));

  return lines.join('\n');
}
