import { describe, expect, it } from 'vitest';
import { summarizeFrames, summarizeLongTasks, type FrameSummary } from '../src/diagnostics/benchStats';

const round = (n: number) => Math.round(n * 1000) / 1000;

describe('benchStats', () => {
  it('[10,20,30,40] → p50=20 p95=40 p99=40 mean=25 over33=1 over50=0', () => {
    const s = summarizeFrames([10, 20, 30, 40]);
    expect(round(s.mean)).toBe(25);
    expect(s.p50).toBe(20);
    expect(s.p95).toBe(40);
    expect(s.p99).toBe(40);
    expect(s.max).toBe(40);
    expect(s.count).toBe(4);
    expect(s.over33).toBe(1); // 40
    expect(s.over50).toBe(0);
  });

  it('空数组 → 全 0', () => {
    const s = summarizeFrames([]);
    const expected: FrameSummary = {
      count: 0,
      mean: 0,
      p50: 0,
      p95: 0,
      p99: 0,
      max: 0,
      over33: 0,
      over50: 0,
    };
    expect(s).toEqual(expected);
  });

  it('单元素 → 所有分位数等于该值', () => {
    const s = summarizeFrames([42]);
    expect(s.count).toBe(1);
    expect(s.mean).toBe(42);
    expect(s.p50).toBe(42);
    expect(s.p95).toBe(42);
    expect(s.p99).toBe(42);
    expect(s.max).toBe(42);
    expect(s.over33).toBe(1);
    expect(s.over50).toBe(0);
  });

  it('NaN / Infinity 被过滤，不污染分位数', () => {
    const s = summarizeFrames([10, 20, NaN, Infinity, 30]);
    expect(s.count).toBe(3);
    expect(round(s.mean)).toBe(20);
    expect(s.p50).toBe(20);
    expect(s.p95).toBe(30);
  });

  it('summarizeLongTasks', () => {
    const s = summarizeLongTasks([{ duration: 60 }, { duration: 120 }, { duration: NaN }]);
    expect(s.count).toBe(3); // 条目总数，NaN 只不计入 total/max
    expect(s.totalMs).toBe(180);
    expect(s.maxMs).toBe(120);
  });

  it('空 longtask → 全 0', () => {
    expect(summarizeLongTasks([])).toEqual({ count: 0, totalMs: 0, maxMs: 0 });
  });
});
