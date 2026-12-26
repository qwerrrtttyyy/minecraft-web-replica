/**
 * 分位数选择（性能更新 · 零分配 O(n)）。
 *
 * PerfService 的观测窗口是 120 帧环形缓冲，F3 / 诊断采样时每个系统都要算
 * p50 / p95 / max。旧做法是 `scratch.subarray(0, filled).sort()`：
 * 每次调用新建一个 TypedArray 视图对象（每个系统一个），且排序 O(n log n)。
 *
 * 这里改成两次**原地快速选择**（quickselect，平均 O(n)）：只把第 k50 / k95
 * 个顺序统计量放到位，max 在拷贝时顺带求出；scratch 与 out 均由调用方复用，
 * 函数本身零分配。与 TypedArray.prototype.sort 的默认比较语义保持一致
 * （NaN 视为最大，排到最后），因此结果与旧路径数值等价。
 */

export interface Quantiles {
  p50: number;
  p95: number;
  max: number;
}

/** 与 TypedArray.sort 默认比较器一致：NaN 最大；其余按数值升序 */
function less(a: number, b: number): boolean {
  if (Number.isNaN(a)) return false;
  if (Number.isNaN(b)) return true;
  return a < b;
}

/** 原地选第 k 小（0-based）；返回 s[k]，不要求返回时整体有序 */
function quickselect(s: Float32Array, len: number, k: number): number {
  let left = 0;
  let right = len - 1;
  while (left < right) {
    const pivot = s[(left + right) >> 1];
    let i = left;
    let j = right;
    while (i <= j) {
      while (less(s[i], pivot)) i++;
      while (less(pivot, s[j])) j--;
      if (i <= j) {
        const tmp = s[i];
        s[i] = s[j];
        s[j] = tmp;
        i++;
        j--;
      }
    }
    // [left..j] ≤ pivot ≤ [i..right]；j < k < i 时该段全为等价 pivot
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return s[k];
  }
  return s[left];
}

/**
 * 把 ring 的前 filled 个样本拷进 scratch 并求 p50 / p95 / max，写进调用方复用的 out。
 * 下标语义与旧实现一致：`floor(filled * 0.5)` / `floor(filled * 0.95)`，钳到 filled-1。
 */
export function selectQuantiles(ring: Float32Array, filled: number, scratch: Float32Array, out: Quantiles): Quantiles {
  if (filled <= 0) {
    out.p50 = 0;
    out.p95 = 0;
    out.max = 0;
    return out;
  }
  const s = scratch;
  let max = -Infinity;
  let hasNaN = false;
  for (let i = 0; i < filled; i++) {
    const v = ring[i];
    s[i] = v;
    // sort 后最后一个元素就是 max；存在 NaN 时它排最后，故 max 为 NaN
    if (Number.isNaN(v)) hasNaN = true;
    else if (v > max) max = v;
  }
  const k50 = Math.min(filled - 1, Math.floor(filled * 0.5));
  const k95 = Math.min(filled - 1, Math.floor(filled * 0.95));
  out.p50 = quickselect(s, filled, k50);
  out.p95 = quickselect(s, filled, k95);
  out.max = hasNaN ? Number.NaN : max;
  return out;
}
