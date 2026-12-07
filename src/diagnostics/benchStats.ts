/**
 * 帧耗时摘要：供 D5 真机基准使用。
 *
 * 纯函数，不依赖 DOM / three / performance。与 `PerfService` 的插值口径不同，
 * 分位数采用 **最近等级法（nearest-rank）**：排序后
 * `index = Math.min(n - 1, Math.ceil(q * n) - 1)`，跨环境确定性。
 *
 * 非法值（NaN / Infinity）在统计前被过滤，避免单个异常样本污染分位数。
 */

export interface FrameSummary {
  count: number;
  /** 墙钟帧间隔均值（ms） */
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** 超过 33 ms（≈30 fps）的帧数 */
  over33: number;
  /** 超过 50 ms 的帧数 */
  over50: number;
}

export interface LongTaskSummary {
  count: number;
  totalMs: number;
  maxMs: number;
}

const finite = (v: number): boolean => Number.isFinite(v) && v > 0;

/** 最近等级分位数：q ∈ (0, 1]，返回排序后样本的第 ceil(q*n) 个（1-based）。 */
function percentile(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const index = Math.min(n - 1, Math.ceil(q * n) - 1);
  return sorted[index];
}

export function summarizeFrames(samples: readonly number[]): FrameSummary {
  const values = samples.filter(finite);
  const count = values.length;
  if (count === 0) {
    return { count: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0, over33: 0, over50: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  let over33 = 0;
  let over50 = 0;
  for (const v of values) {
    sum += v;
    if (v > 33) over33++;
    if (v > 50) over50++;
  }
  return {
    count,
    mean: sum / count,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted[count - 1],
    over33,
    over50,
  };
}

export function summarizeLongTasks(entries: readonly { duration: number }[]): LongTaskSummary {
  let total = 0;
  let max = 0;
  for (const e of entries) {
    const d = e.duration;
    if (!finite(d)) continue;
    total += d;
    if (d > max) max = d;
  }
  return { count: entries.length, totalMs: total, maxMs: max };
}
