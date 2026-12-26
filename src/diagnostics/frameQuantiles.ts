/**
 * 帧样本分位数选择（性能调优 · 零分配近 O(n)）。
 *
 * `summarizeFrames` 旧路径为 `samples.filter(finite)` → `[...values].sort((a,b)=>a-b)`：
 * 1000 帧样本要两次全量复制 + 一次带 JS 比较器的排序（O(n log n)）。这里改用
 * **原地多顺序统计量选择**：只把最近等级法需要的 4 个下标（p50 / p95 / p99 / max）
 * 放到位，其余元素不要求有序。
 *
 * 关键性质：Hoare 分区完成后 `s[k]` 是第 k 小，且 `[0..k-1]` 全部 ≤ `s[k]` ≤
 * `[k+1..len-1]`。因此按 rank 升序依次选择时，下一轮可以从上一个 rank 起步，
 * 总工作量约 n + 0.5n + 0.05n + 0.01n ≈ 1.6n，而非 4 次完整 quickselect。
 *
 * 输入已被 `finite` 过滤（正的有限数），无 NaN / ±0 分歧，故与 `(a,b)=>a-b`
 * 的排序结果**逐位等价**。scratch / ranks / out 全部由调用方复用，函数本身零分配。
 */

/**
 * 在 `[left, right]` 内原地选第 k 小（0-based），返回 `s[k]`。
 * 调用方保证 `left <= k <= right`，且 `[0..left-1]` 已不大于 `[left..right]` 中的任意值。
 */
export function quickselectFrom(s: Float64Array, left: number, right: number, k: number): number {
  while (left < right) {
    const pivot = s[(left + right) >> 1];
    let i = left;
    let j = right;
    while (i <= j) {
      while (s[i] < pivot) i++;
      while (pivot < s[j]) j--;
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

/** 按 ranks 升序一次分治求解多个顺序统计量，结果写入 out（与 ranks 等长）。 */
export function selectRanks(s: Float64Array, len: number, ranks: readonly number[], out: Float64Array): void {
  let from = 0;
  for (let i = 0; i < ranks.length; i++) {
    const k = Math.min(len - 1, Math.max(from, ranks[i]));
    out[i] = quickselectFrom(s, from, len - 1, k);
    from = k;
  }
}

/** 最近等级分位数下标：q ∈ (0, 1]，返回第 ceil(q*n) 个（1-based）对应的 0-based 下标。 */
export const nearestRank = (n: number, q: number): number => Math.min(n - 1, Math.ceil(q * n) - 1);
