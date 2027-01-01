/**
 * 区块驻留（"chunk survival"）策略：纯数据决策，不依赖 World / three / DOM。
 *
 * 规则（三层）：
 * 1. `keepRadius` 内（切比雪夫距离）的区块永远保留 —— 它们是当前视距所需；
 * 2. 超出 `hardRadius` 的区块无条件卸载 —— 给内存和场景规模兜底；
 * 3. 两层之间是可回收缓冲区：总驻留超过 `maxResident` 时，按 `lastTouch`
 *    从旧到新淘汰，且必须已驻留满 `minResidencySec`。
 *
 * 排序用 (lastTouch, key) 双键，key 用字典序而非 localeCompare，保证跨环境确定性。
 */
export interface RetentionChunk {
  cx: number;
  cz: number;
  /** 逻辑时间（秒）：创建时刻 */
  createdAt: number;
  /** 逻辑时间（秒）：最近一次有意义访问 */
  lastTouch: number;
}

export interface RetentionOptions {
  centerX: number;
  centerZ: number;
  keepRadius: number;
  hardRadius: number;
  /** 总驻留上限；视距内区块优先保留，不因上限被淘汰 */
  maxResident: number;
  minResidencySec: number;
  now: number;
  /** 可选拓扑距离（切比雪夫）；缺省为规范坐标与连续中心的逐轴绝对差。 */
  distance?: (cx: number, cz: number) => number;
}

const compareKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * 区块生成圆的覆盖判定（与 ChunkManager.spiral 完全一致）。
 * 未生成列的脏标记不得按更大的方形 margin 滞留在 world.dirty：圆外方内的未生成列
 * 不会被 spiral(R) 生成，脏标记也就永远无人消费（dirty 恒定不归零）。已生成驻留列
 * 仍按方形 margin 补齐边界网格。
 */
export function inChunkGenRadius(dx: number, dz: number, radius: number): boolean {
  return dx * dx + dz * dz <= radius * radius + 1;
}

/** 驻留策略三元组：总上限 / 缓冲外沿 / 最短驻留秒数 */
export interface ResidencyPolicy {
  maxResident: number;
  retentionMargin: number;
  minResidencySec: number;
}

/**
 * 平台默认值。
 *
 * 移动端收敛到 128/3/4：实测驻留上限 512 让移动端长期背着数倍于视距的几何与
 * 区块数据，是 GC 尖峰和长帧的主要来源；桌面保持原值不动。
 */
export const RESIDENCY_POLICY: { readonly desktop: ResidencyPolicy; readonly mobile: ResidencyPolicy } = {
  desktop: { maxResident: 512, retentionMargin: 8, minResidencySec: 10 },
  mobile: { maxResident: 128, retentionMargin: 3, minResidencySec: 4 },
};

/**
 * 平台默认值 + 显式覆盖（覆盖值优先，非有限值回落平台默认）。
 * 返回值每次新建，调用方修改不会污染 {@link RESIDENCY_POLICY}。
 */
export function resolveResidencyPolicy(
  mobile: boolean,
  overrides: Partial<Record<keyof ResidencyPolicy, number | undefined>> = {},
): ResidencyPolicy {
  const base = mobile ? RESIDENCY_POLICY.mobile : RESIDENCY_POLICY.desktop;
  const cap = overrides.maxResident;
  const margin = overrides.retentionMargin;
  const residency = overrides.minResidencySec;
  return {
    maxResident: cap !== undefined && Number.isFinite(cap) ? Math.max(1, Math.floor(cap)) : base.maxResident,
    retentionMargin:
      margin !== undefined && Number.isFinite(margin) ? Math.max(2, Math.floor(margin)) : base.retentionMargin,
    minResidencySec:
      residency !== undefined && Number.isFinite(residency) ? Math.max(0, residency) : base.minResidencySec,
  };
}

/** 返回需要卸载的区块 key（已按淘汰顺序排列：强制卸载在前，LRU 次之） */
export function selectEvictions(chunks: Iterable<readonly [string, RetentionChunk]>, opts: RetentionOptions): string[] {
  const forced: string[] = [];
  const buffer: { key: string; touch: number; createdAt: number }[] = [];
  let kept = 0;

  for (const [key, c] of chunks) {
    const d = opts.distance
      ? opts.distance(c.cx, c.cz)
      : Math.max(Math.abs(c.cx - opts.centerX), Math.abs(c.cz - opts.centerZ));
    if (d <= opts.keepRadius) {
      kept++;
      continue;
    }
    if (d > opts.hardRadius) {
      forced.push(key);
      continue;
    }
    buffer.push({ key, touch: c.lastTouch, createdAt: c.createdAt });
  }

  // 上限只约束视距之外的缓冲区：视距本身超限时不淘汰视距内区块（否则会出现空洞）
  const budget = Math.max(0, opts.maxResident - kept);
  if (buffer.length <= budget) return forced;

  buffer.sort((a, b) => a.touch - b.touch || compareKey(a.key, b.key));
  let need = buffer.length - budget;
  for (const c of buffer) {
    if (need === 0) break;
    if (opts.now - c.createdAt < opts.minResidencySec) continue;
    forced.push(c.key);
    need--;
  }
  return forced;
}
