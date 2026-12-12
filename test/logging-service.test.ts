/**
 * 日志工具回归：环形缓冲 / 级别过滤 / 多出口 / 订阅 / 清空 / 参数格式化。
 */

import { describe, expect, it, vitest } from 'vitest';

import {
  consoleSink,
  formatLogArgs,
  LOG_LEVEL_WEIGHT,
  type LogEntry,
  LogService,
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
    sink({ seq: 1, time: 0, level: 'debug', scope: 't', message: 'm' });
    sink({ seq: 2, time: 0, level: 'warn', scope: 't', message: 'm' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const highOnly = consoleSink('error');
    highOnly({ seq: 3, time: 0, level: 'info', scope: 't', message: 'm' });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    warnSpy.mockRestore();
  });

  it('LOG_LEVEL_WEIGHT 单调递增', () => {
    expect(LOG_LEVEL_WEIGHT.debug).toBeLessThan(LOG_LEVEL_WEIGHT.info);
    expect(LOG_LEVEL_WEIGHT.info).toBeLessThan(LOG_LEVEL_WEIGHT.warn);
    expect(LOG_LEVEL_WEIGHT.warn).toBeLessThan(LOG_LEVEL_WEIGHT.error);
  });
});
