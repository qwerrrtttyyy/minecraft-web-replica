/**
 * 日志工具回归：环形缓冲 / 级别过滤 / 多出口 / 订阅 / 清空 / 参数格式化。
 */

import { describe, expect, it, vitest } from 'vitest';
import { buildSessionErrorReport } from '../src/bootstrap/observability';
import {
  buildErrorReport,
  ErrorReporter,
  formatErrorReportText,
  installConsoleCapture,
  installGlobalErrorCapture,
} from '../src/services/logging/ErrorReporter';
import {
  consoleSink,
  formatLogArgs,
  formatLogEntry,
  LOG_LEVEL_WEIGHT,
  type LogEntry,
  LogService,
  safeJson,
  serializeError,
} from '../src/services/logging/LogService';

describe('LogService（v3 日志工具）', () => {
  it('按级别写入并保留时间序与递增 seq', () => {
    const log = new LogService();
    log.info('net', '房间已创建');
    log.warn('net', '丢帧');
    const entries = log.entries();
    expect(entries.map((e) => e.level)).toEqual(['info', 'warn']);
    expect(entries[0].scope).toBe('net');
    expect(entries[1].seq).toBeGreaterThan(entries[0].seq);
    expect(entries[0].time).toBeTypeOf('number');
  });

  it('minLevel 过滤：低于阈值的级别直接丢弃', () => {
    const log = new LogService({ minLevel: 'warn' });
    log.debug('a', 'd');
    log.info('a', 'i');
    log.warn('a', 'w');
    log.error('a', 'e');
    expect(log.entries().map((e) => e.level)).toEqual(['warn', 'error']);
  });

  it('环形缓冲覆盖最旧条目，容量下限 16', () => {
    const small = new LogService({ capacity: 20 });
    for (let i = 0; i < 25; i++) small.info('s', String(i));
    expect(small.entries().map((e) => e.message)).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 5)));

    // 请求容量低于下限时按 16 兜底
    const floor = new LogService({ capacity: 1 });
    for (let i = 0; i < 20; i++) floor.info('s', String(i));
    expect(floor.entries().length).toBe(16);
    expect(floor.entries()[15].message).toBe('19');
  });

  it('sink 实时收到每条日志；抛错被隔离', () => {
    const log = new LogService();
    const seen: LogEntry[] = [];
    const bad = vitest.fn(() => {
      throw new Error('boom');
    });
    log.addSink(bad);
    log.addSink((e) => seen.push(e));
    // detail 走 write 的第四个参数（结构化细节，不进 message 文本）
    log.write('info', 'x', ['hello'], { n: 1 });
    expect(bad).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
    expect(seen[0].detail).toEqual({ n: 1 });
  });

  it('订阅在写入与清空时都收到整段缓冲；退订后不再触发', () => {
    const log = new LogService();
    const calls: number[] = [];
    const off = log.subscribe((entries) => calls.push(entries.length));
    log.info('a', '1');
    log.clear();
    expect(calls).toEqual([1, 0]);
    off();
    log.info('a', '2');
    expect(calls).toEqual([1, 0]);
  });

  it('formatLogArgs：字符串直取、对象 JSON 化、循环引用兜底', () => {
    expect(formatLogArgs(['a', 1, true])).toBe('a 1 true');
    expect(formatLogArgs([{ x: 1 }])).toBe('{"x":1}');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(typeof formatLogArgs([cyclic])).toBe('string');
    expect(formatLogArgs([new Error('bad')])).toContain('bad');
  });

  it('consoleSink 按级别映射且尊重阈值', () => {
    const spy = vitest.spyOn(console, 'debug').mockImplementation(() => {});
    const warnSpy = vitest.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = consoleSink('debug');
    sink({ seq: 1, time: 0, wallTime: 0, level: 'debug', scope: 't', message: 'm' });
    sink({ seq: 2, time: 0, wallTime: 0, level: 'warn', scope: 't', message: 'm' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const highOnly = consoleSink('error');
    highOnly({ seq: 3, time: 0, wallTime: 0, level: 'info', scope: 't', message: 'm' });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    warnSpy.mockRestore();
  });

  it('LOG_LEVEL_WEIGHT 单调递增', () => {
    expect(LOG_LEVEL_WEIGHT.debug).toBeLessThan(LOG_LEVEL_WEIGHT.info);
    expect(LOG_LEVEL_WEIGHT.info).toBeLessThan(LOG_LEVEL_WEIGHT.warn);
    expect(LOG_LEVEL_WEIGHT.warn).toBeLessThan(LOG_LEVEL_WEIGHT.error);
  });

  it('记录绝对时间 wallTime，并支持 query 过滤', () => {
    const log = new LogService({ capacity: 64 });
    const before = Date.now();
    log.info('net', '房间已创建');
    log.write('warn', 'chunks', ['队列积压'], { dirty: 80 });
    log.write('error', 'net', ['连接断开'], { reason: 'socket closed' });
    const entries = log.entries();
    expect(entries[0].wallTime).toBeGreaterThanOrEqual(before);
    expect(entries[0].wallTime).toBeLessThanOrEqual(Date.now());

    expect(log.query({ level: 'warn' }).map((e) => e.message)).toEqual(['队列积压']);
    expect(log.query({ minLevel: 'warn' }).map((e) => e.scope)).toEqual(['chunks', 'net']);
    expect(log.query({ scope: 'NET' }).map((e) => e.message)).toEqual(['房间已创建', '连接断开']);
    expect(log.query({ search: 'socket' }).map((e) => e.message)).toEqual(['连接断开']);
    expect(log.query({ search: 'dirty' }).map((e) => e.message)).toEqual(['队列积压']);
    expect(log.query({ sinceSeq: entries[0].seq }).map((e) => e.message)).toEqual(['队列积压', '连接断开']);
    expect(log.query({ limit: 2 }).map((e) => e.message)).toEqual(['队列积压', '连接断开']);
  });

  it('setMinLevel / minLevel 运行时调整记录阈值', () => {
    const log = new LogService();
    expect(log.minLevel()).toBe('debug');
    log.debug('a', 'd1');
    log.setMinLevel('warn');
    expect(log.minLevel()).toBe('warn');
    log.debug('a', 'd2');
    log.info('a', 'i');
    log.warn('a', 'w');
    log.error('a', 'e');
    expect(log.entries().map((e) => e.message)).toEqual(['d1', 'w', 'e']);
    log.setMinLevel('debug');
    log.debug('a', 'd3');
    expect(log.entries().map((e) => e.message)).toEqual(['d1', 'w', 'e', 'd3']);
  });

  it('stats 统计写入 / 淘汰 / 级别 / 作用域', () => {
    const log = new LogService({ capacity: 16 });
    for (let i = 0; i < 20; i++) log.info(i % 2 === 0 ? 'a' : 'b', String(i));
    log.error('c', 'boom');
    const stats = log.stats();
    expect(stats.total).toBe(16);
    expect(stats.written).toBe(21);
    expect(stats.dropped).toBe(5);
    expect(stats.capacity).toBe(16);
    expect(stats.byLevel.info + stats.byLevel.error).toBe(16);
    expect(stats.byLevel.error).toBe(1);
    expect(stats.scopes.reduce((n, s) => n + s.count, 0)).toBe(16);
  });

  it('captureError / Error 参数自动保留 stack 与上下文', () => {
    const log = new LogService();
    const err = new Error('炸了');
    log.captureError('scheduler', err, { system: 'chunks' });
    log.error('manual', err);
    const [captured, plain] = log.entries();
    expect(captured.level).toBe('error');
    expect((captured.detail as { error: { stack?: string } }).error.stack).toContain('炸了');
    expect((captured.detail as { context: { system: string } }).context.system).toBe('chunks');
    expect((plain.detail as { stack?: string }).stack).toContain('炸了');
  });

  it('child 绑定作用域，exportText / formatLogEntry 带绝对时间与 detail', () => {
    const log = new LogService();
    const child = log.child('world');
    child.info('区块', { n: 1 });
    child.captureError(new Error('bad'), { cx: 2 });
    expect(log.entries().map((e) => e.scope)).toEqual(['world', 'world']);
    const text = log.exportText();
    expect(text).toContain('[INFO] world: 区块');
    expect(text).toContain('{"n":1}');
    expect(text).toContain('[ERROR] world: Error: bad');
    expect(formatLogEntry(log.entries()[0])).toContain('[INFO] world');
  });

  it('serializeError / safeJson 处理 cause 链与循环引用', () => {
    const outer = Object.assign(new Error('outer'), { cause: new Error('inner') });
    const s = serializeError(outer);
    expect(s.name).toBe('Error');
    expect(s.cause?.message).toBe('inner');
    expect(serializeError('text').message).toBe('text');
    expect(serializeError({ message: 'obj' }).message).toBe('obj');

    const cyclic: Record<string, unknown> = { n: 1 };
    cyclic.self = cyclic;
    cyclic.big = 10n;
    cyclic.fn = () => {};
    const safe = safeJson(cyclic) as Record<string, unknown>;
    expect(safe.n).toBe(1);
    expect(safe.self).toBe('[Circular]');
    expect(safe.big).toBe('10');
    expect(String(safe.fn)).toContain('[Function');
    // 兄弟分支共享同一引用不是循环引用，应各自完整输出
    const shared = { x: 1 };
    const dag = safeJson({ a: shared, b: shared }) as { a: { x: number }; b: { x: number } };
    expect(dag.a.x).toBe(1);
    expect(dag.b.x).toBe(1);
  });
});

describe('ErrorReporter（错误库）', () => {
  it('同指纹去重累加次数并更新最近时间；不同栈顶帧分开记录', () => {
    let now = 1000;
    const reporter = new ErrorReporter({ now: () => now });
    const make = (frame: string) => {
      const e = new Error('boom');
      e.stack = `Error: boom\n    at ${frame} (app.ts:1:1)`;
      return e;
    };
    const first = reporter.report(make('foo'), 'scheduler', 'chunks');
    now = 2000;
    const second = reporter.report(make('foo'), 'scheduler', 'chunks');
    expect(first.id).toBe(second.id);
    expect(second.count).toBe(2);
    expect(second.firstTime).toBe(1000);
    expect(second.lastTime).toBe(2000);

    reporter.report(make('bar'), 'window', 'window');
    expect(reporter.list()).toHaveLength(2);
    const sum = reporter.summary();
    expect(sum.unique).toBe(2);
    expect(sum.total).toBe(3);
    expect(sum.bySource.scheduler).toBe(2);
    expect(sum.byScope.chunks).toBe(2);
    expect(sum.lastMessage).toBe('boom');
  });

  it('容量淘汰最旧记录；clear 清空；last 返回最近一条', () => {
    let now = 1;
    const reporter = new ErrorReporter({ capacity: 20, now: () => ++now });
    for (let i = 0; i < 25; i++) reporter.reportMessage(`m${i}`, 'manual', 's');
    expect(reporter.list()).toHaveLength(20);
    expect(reporter.list()[0].message).toBe('m5');
    expect(reporter.summary().total).toBe(20);
    expect(reporter.last()?.message).toBe('m24');
    reporter.clear();
    expect(reporter.list()).toHaveLength(0);
    expect(reporter.last()).toBeNull();
  });

  it('reportMessage / 位置信息 / 上下文可序列化', () => {
    const reporter = new ErrorReporter();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const rec = reporter.reportMessage('plain', 'console', 'console', cyclic, {
      filename: 'main.js',
      line: 9,
      column: 2,
    });
    expect(rec.name).toBe('Message');
    expect(rec.filename).toBe('main.js');
    expect(rec.line).toBe(9);
    expect((rec.context as { self: string }).self).toBe('[Circular]');
  });
});

describe('全局错误 / 控制台捕获', () => {
  function makeTarget() {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const target = {
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    };
    return {
      target,
      dispatch: (type: string, event: unknown) => {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      },
      count: (type: string) => listeners.get(type)?.size ?? 0,
    };
  }

  it('window error / unhandledrejection 进入错误库与日志；卸载后不再捕获', () => {
    const log = new LogService();
    const errors = new ErrorReporter();
    const fake = makeTarget();
    const dispose = installGlobalErrorCapture({ log, errors, target: fake.target });
    expect(fake.count('error')).toBe(1);
    expect(fake.count('unhandledrejection')).toBe(1);

    const err = new Error('脚本炸了');
    fake.dispatch('error', { error: err, filename: 'main.js', lineno: 12, colno: 3 });
    fake.dispatch('error', { message: 'Script error.', filename: 'x.js', lineno: 1, colno: 1 });
    fake.dispatch('unhandledrejection', { reason: 'promise boom' });

    const records = errors.list();
    expect(records.map((r) => r.source)).toEqual(['window', 'window', 'promise']);
    expect(records[0].filename).toBe('main.js');
    expect(records[0].line).toBe(12);
    expect(records[1].message).toBe('Script error.');
    expect(records[2].message).toBe('promise boom');
    const entries = log.entries();
    expect(entries.map((e) => e.scope)).toEqual(['window', 'window', 'promise']);
    expect((entries[0].detail as { error: { stack?: string } }).error.stack).toContain('脚本炸了');

    dispose();
    expect(fake.count('error')).toBe(0);
    fake.dispatch('error', { error: new Error('after dispose') });
    expect(errors.summary().unique).toBe(3);
  });

  it('console.error / warn 汇入日志，error 同时进入错误库；无出口时回显；防重入', () => {
    const log = new LogService();
    const errors = new ErrorReporter();
    const origError = console.error;
    const origWarn = console.warn;
    const seen: unknown[][] = [];
    const mockError = (...args: unknown[]) => seen.push(args);
    const mockWarn = (...args: unknown[]) => seen.push(args);
    console.error = mockError as typeof console.error;
    console.warn = mockWarn as typeof console.warn;
    const dispose = installConsoleCapture({ log, errors });
    try {
      console.error('boom', new Error('bad'));
      console.warn('careful');
      expect(log.entries().map((e) => `${e.level}:${e.scope}`)).toEqual(['error:console', 'warn:console']);
      expect(errors.list()).toHaveLength(1);
      expect(errors.list()[0].message).toContain('bad');
      // 无 sink 时回显原始 console 输出
      expect(seen).toHaveLength(2);

      // 有 sink 时 consoleSink 取回原始 console 方法，不递归；自定义 sink 内再调 console.error 也只入一条 console 记录
      const seenAfter = seen.length;
      const consoleCountBefore = log.query({ scope: 'console' }).length;
      log.addSink(consoleSink('debug'));
      log.error('loop', 'once');
      expect(log.query({ scope: 'loop' })).toHaveLength(1);
      expect(log.query({ scope: 'console' })).toHaveLength(consoleCountBefore);
      expect(seen.length).toBeGreaterThan(seenAfter);

      // 自定义 sink 内直接调用 console.error：日志派发期间桥接直接走原始方法，不递归也不重复入日志
      const seenBeforeSinkCall = seen.length;
      log.addSink((entry) => {
        if (entry.scope === 'loop2') console.error('from sink');
      });
      log.error('loop2', 'once');
      expect(log.query({ scope: 'loop2' })).toHaveLength(1);
      expect(log.query({ scope: 'console', search: 'from sink' })).toHaveLength(0);
      expect(seen.length).toBeGreaterThan(seenBeforeSinkCall);

      // sink 抛错时内部 console.error 同样不能再次触发派发（否则无限递归）
      const seenBeforeThrow = seen.length;
      log.addSink((entry) => {
        if (entry.scope === 'bad') throw new Error('sink boom');
      });
      expect(() => log.error('bad', 'boom')).not.toThrow();
      expect(log.query({ scope: 'bad' })).toHaveLength(1);
      expect(log.query({ scope: 'console', search: 'sink 异常' })).toHaveLength(0);
      expect(seen.length).toBeGreaterThan(seenBeforeThrow);
    } finally {
      dispose();
      console.error = origError;
      console.warn = origWarn;
    }
    expect(console.error).toBe(origError);
    expect(console.warn).toBe(origWarn);
  });
});

describe('错误报告（buildErrorReport / formatErrorReportText）', () => {
  it('汇总环境、错误、诊断、性能与日志，并输出可读文本', () => {
    const log = new LogService({ capacity: 32 });
    const errors = new ErrorReporter();
    log.info('boot', '启动', { mobile: false });
    const err = new Error('渲染失败');
    errors.report(err, 'scheduler', 'render');
    log.captureError('render', err, { frame: 7 });

    const bundle = buildErrorReport({
      version: '9.9.9',
      release: '1.0',
      log,
      errors,
      diagnostics: { report: { ok: false, issues: [{ id: 'x' }] }, snapshot: { mode: 'playing' } },
      perf: { stats: { frames: 10 }, scheduler: { frame: 10 } },
      environment: { userAgent: 'test-agent' },
      now: () => 1_700_000_000_000,
    });

    expect(bundle.generatedAt).toBe('2023-11-14T22:13:20.000Z');
    expect(bundle.version).toBe('9.9.9');
    expect(bundle.release).toBe('1.0');
    expect(bundle.errorSummary.unique).toBe(1);
    expect(bundle.errors).toHaveLength(1);
    expect(bundle.logs).toHaveLength(2);
    expect(bundle.logStats.written).toBe(2);
    expect(bundle.environment.userAgent).toBe('test-agent');
    expect(bundle.diagnostics?.snapshot).toEqual({ mode: 'playing' });
    expect(bundle.perf?.stats).toEqual({ frames: 10 });

    const text = formatErrorReportText(bundle);
    expect(text).toContain('Minecraft TS 错误报告');
    expect(text).toContain('版本: 9.9.9 (1.0)');
    expect(text).toContain('userAgent: test-agent');
    expect(text).toContain('## 错误记录');
    expect(text).toContain('渲染失败');
    expect(text).toContain('## 运行时诊断');
    expect(text).toContain('"mode": "playing"');
    expect(text).toContain('## 性能与调度');
    expect(text).toContain('## 最近日志');
    expect(text).toContain('[INFO] boot: 启动');
  });

  it('buildSessionErrorReport 在首次采样前补跑诊断并合并环境', () => {
    const log = new LogService();
    log.info('boot', '启动');
    const errors = new ErrorReporter();
    errors.reportMessage('x', 'console', 'console');
    const report = { ok: true, checked: 1, errors: 0, warnings: 0, durationMs: 0, issues: [] };
    const snapshot = { version: 'x', mode: 'playing' };
    let ran = 0;
    const runner = {
      last: null as unknown,
      lastSnapshot: null as unknown,
      run() {
        ran++;
        this.last = report;
        this.lastSnapshot = snapshot;
        return report;
      },
    };
    const bundle = buildSessionErrorReport({
      services: {
        log,
        errors,
        perf: { stats: () => ({ frames: 1 }) } as never,
        scheduler: { stats: () => ({ frame: 2 }) } as never,
      },
      diagnostics: { runner: runner as never },
      environment: () => ({ seed: 42 }),
    });
    expect(ran).toBe(1);
    expect(bundle.diagnostics?.report).toEqual(report);
    expect(bundle.diagnostics?.snapshot).toEqual(snapshot);
    expect(bundle.environment.seed).toBe(42);
    expect(bundle.errors).toHaveLength(1);
    expect(bundle.logs).toHaveLength(1);

    // 已有采样结果时不重复跑诊断
    buildSessionErrorReport({
      services: {
        log,
        errors,
        perf: { stats: () => ({ frames: 1 }) } as never,
        scheduler: { stats: () => ({ frame: 2 }) } as never,
      },
      diagnostics: { runner: runner as never },
      environment: () => ({ seed: 42 }),
    });
    expect(ran).toBe(1);
  });

  it('无错误 / 无日志 / 无诊断时输出空态文本', () => {
    const bundle = buildErrorReport({
      version: '1.0.0',
      log: new LogService(),
      errors: new ErrorReporter(),
      now: () => 0,
    });
    expect(bundle.diagnostics).toBeNull();
    expect(bundle.perf).toBeNull();
    const text = formatErrorReportText(bundle);
    expect(text).toContain('（未捕获到错误）');
    expect(text).toContain('（暂无日志）');
  });
});
