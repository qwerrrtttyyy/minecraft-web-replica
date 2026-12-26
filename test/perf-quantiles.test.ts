/**
 * 分位数快速选择回归（性能更新）：逐位等价 + 耗时守卫。
 *
 * 旧路径是 scratch.subarray().sort()，新路径是 quantiles.ts 的 quickselect。
 * 两者必须对每个样本分布给出完全相同的 p50 / p95 / max，且新路径不得更慢。
 * 纯逻辑、可控数据，不依赖墙钟以外的环境。
 */

import { describe, expect, it } from 'vitest';
import { type Quantiles, selectQuantiles } from '../src/services/perf/quantiles';

const WINDOW = 120;

/** 旧实现（唯一用于对照的基准，保留原始下标语义） */
function sortedQuantiles(ring: Float32Array, filled: number, scratch: Float32Array): Quantiles {
  if (filled === 0) return { p50: 0, p95: 0, max: 0 };
  for (let i = 0; i < filled; i++) scratch[i] = ring[i];
  const view = scratch.subarray(0, filled);
  view.sort();
  return {
    p50: view[Math.min(filled - 1, Math.floor(filled * 0.5))],
    p95: view[Math.min(filled - 1, Math.floor(filled * 0.95))],
    max: view[filled - 1],
  };
}

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('selectQuantiles 与排序路径逐位等价', () => {
  it('空窗口返回全 0', () => {
    const out: Quantiles = { p50: 1, p95: 1, max: 1 };
    expect(selectQuantiles(new Float32Array(WINDOW), 0, new Float32Array(WINDOW), out)).toEqual({
      p50: 0,
      p95: 0,
      max: 0,
    });
  });

  it('单样本 / 双样本的下标钳位与旧路径一致', () => {
    const scratch = new Float32Array(WINDOW);
    const out: Quantiles = { p50: 0, p95: 0, max: 0 };
    for (const values of [[7], [3, 9], [-2, -5], [Number.NaN]]) {
      const ring = new Float32Array(WINDOW);
      for (let i = 0; i < values.length; i++) ring[i] = values[i];
      expect(selectQuantiles(ring, values.length, scratch, out)).toEqual(
        sortedQuantiles(ring, values.length, new Float32Array(WINDOW)),
      );
    }
  });

  it('随机 / 重复 / 极值 / NaN 分布共 600 组全部一致', () => {
    const rnd = mulberry32(20261219);
    const scratch = new Float32Array(WINDOW);
    const oldScratch = new Float32Array(WINDOW);
    const out: Quantiles = { p50: 0, p95: 0, max: 0 };
    for (let caseNo = 0; caseNo < 600; caseNo++) {
      const filled = 1 + Math.floor(rnd() * WINDOW);
      const ring = new Float32Array(WINDOW);
      // 每 20 组混入一种病态分布，覆盖 quickselect 的分区边界
      const mode = caseNo % 5;
      for (let i = 0; i < filled; i++) {
        const r = rnd();
        ring[i] =
          mode === 0
            ? Math.round(r) * 4 // 大量重复
            : mode === 1 && r < 0.05
              ? Number.NaN
              : mode === 2
                ? (i - filled / 2) * 0.25 // 已排序 / 单调
                : mode === 3
                  ? r < 0.5
                    ? -0
                    : r * 1e6 // 负零与极端量级
                  : r * 20;
      }
      const got = selectQuantiles(ring, filled, scratch, out);
      const want = sortedQuantiles(ring, filled, oldScratch);
      expect({ p50: got.p50, p95: got.p95, max: got.max }, `case ${caseNo} (filled=${filled}, mode=${mode})`).toEqual(
        want,
      );
    }
  });

  it('复用 scratch / out 不污染输入 ring，且连续调用结果稳定', () => {
    const rnd = mulberry32(7);
    const ring = new Float32Array(WINDOW);
    for (let i = 0; i < WINDOW; i++) ring[i] = rnd() * 30;
    const before = Float32Array.from(ring);
    const scratch = new Float32Array(WINDOW);
    const out: Quantiles = { p50: 0, p95: 0, max: 0 };
    const want = sortedQuantiles(ring, WINDOW, new Float32Array(WINDOW));
    for (let i = 0; i < 50; i++) {
      const got = selectQuantiles(ring, WINDOW, scratch, out);
      expect({ p50: got.p50, p95: got.p95, max: got.max }).toEqual(want);
    }
    expect(ring).toEqual(before);
  });
});

describe('耗时守卫', () => {
  it('快速选择不慢于原生排序（min-of-5 比值 < 1.0；本地实测约 0.4×）', () => {
    const rnd = mulberry32(99);
    const ring = new Float32Array(WINDOW);
    for (let i = 0; i < WINDOW; i++) ring[i] = rnd() * 20;
    const scratch = new Float32Array(WINDOW);
    const oldScratch = new Float32Array(WINDOW);
    const out: Quantiles = { p50: 0, p95: 0, max: 0 };
    const N = 20000;
    let sink = 0;
    const measure = (fn: () => number) => {
      let best = Infinity;
      for (let round = 0; round < 5; round++) {
        const t0 = performance.now();
        for (let i = 0; i < N; i++) sink += fn();
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    const oldMs = measure(() => sortedQuantiles(ring, WINDOW, oldScratch).p95);
    const newMs = measure(() => selectQuantiles(ring, WINDOW, scratch, out).p95);
    const ratio = newMs / oldMs;
    console.log(`  quickselect ${newMs.toFixed(1)}ms vs sort ${oldMs.toFixed(1)}ms → ${ratio.toFixed(2)}×`);
    expect(sink).toBeGreaterThan(0); // 防死代码消除
    expect(ratio).toBeLessThan(1.0);
  });
});
