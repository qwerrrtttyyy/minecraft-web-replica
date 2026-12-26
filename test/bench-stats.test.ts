import { describe, expect, it } from 'vitest';
import {
  type FrameSummary,
  summarizeFrames,
  summarizeFramesSorted,
  summarizeLongTasks,
} from '../src/diagnostics/benchStats';

const round = (n: number) => Math.round(n * 1000) / 1000;

/** 固定 seed，保证失败可复现 */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

describe('性能调优：多顺序统计量选择 vs 旧排序路径逐位等价', () => {
  it('600 组随机分布（含非法值 / 重复 / 单调 / 常量 / 极端量级）全字段一致', () => {
    const rnd = mulberry32(20261219);
    for (let caseNo = 0; caseNo < 600; caseNo++) {
      const n = 1 + Math.floor(rnd() * 1100);
      const mode = caseNo % 6;
      const samples: number[] = [];
      for (let i = 0; i < n; i++) {
        let v: number;
        if (mode === 0)
          v = 14 + rnd() * 8; // 正常帧耗时
        else if (mode === 1)
          v = Math.floor(rnd() * 12) + 1; // 大量重复
        else if (mode === 2)
          v = i * 0.1 + 1; // 单调
        else if (mode === 3)
          v = 16.7; // 常量
        else if (mode === 4)
          v = rnd() * 1e6; // 极端量级
        else v = 1 + rnd() * 200;
        // 每 17 个样本掺一个非法值，验证过滤口径
        if (i % 17 === 0) {
          const bad = rnd();
          v = bad < 0.34 ? Number.NaN : bad < 0.67 ? Number.POSITIVE_INFINITY : -bad;
        }
        samples.push(v);
      }
      expect(summarizeFrames(samples), `case ${caseNo} mode ${mode} n ${n}`).toEqual(summarizeFramesSorted(samples));
    }
  });

  it('边界长度 1..12 全枚举 rank 重复组合', () => {
    for (let n = 1; n <= 12; n++) {
      const samples = Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 7 : 7 + i));
      expect(summarizeFrames(samples), `n=${n}`).toEqual(summarizeFramesSorted(samples));
    }
  });

  it('复用模块级 scratch：大样本后紧跟小样本不残留旧值', () => {
    const big = Array.from({ length: 2048 }, (_, i) => 1000 + i);
    summarizeFrames(big);
    const small = [1, 2, 3];
    expect(summarizeFrames(small)).toEqual(summarizeFramesSorted(small));
    expect(summarizeFrames([])).toEqual(summarizeFramesSorted([]));
    expect(summarizeFrames(big)).toEqual(summarizeFramesSorted(big));
  });
});
