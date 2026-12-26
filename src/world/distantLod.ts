import type { BiomeId, IWorldGenerator } from './generator';

/** 单个方位上的远景地形采样结果 */
export interface DistantSample {
  /** 方位角（弧度，0..2π） */
  angle: number;
  /** 该方位远景山脊高度（世界 y，取多环上的最大地形高度） */
  ridge: number;
  /** 山脊最高点所在群系 */
  biome: BiomeId | 'unknown';
  /** 山脊最高点距相机的水平距离（格） */
  distance: number;
}

/** 一整圈远景地形轮廓 */
export interface DistantProfile {
  samples: DistantSample[];
  /** 所有方位中的最高脊高度 */
  maxRidge: number;
  /** 远景覆盖到的群系集合（去重，升序稳定） */
  biomes: BiomeId[];
  /** 实际使用的 LOD 分辨率 */
  segments: number;
  rings: number;
}

export interface DistantLodOptions {
  /** 方位段数（LOD 精度；越多边缘越细，成本越高） */
  segments?: number;
  /** 距离环数（每个方位采样的距离层数） */
  rings?: number;
  /** 起始半径（格，应大于精细渲染距离，避免与真实区块重叠） */
  minRadius?: number;
  /** 最远半径（格） */
  maxRadius?: number;
}

/** LOD 预设：移动端低档采样更稀更省，桌面高档更细 */
export const DISTANT_LOD_PRESETS: Readonly<Record<'low' | 'medium' | 'high', Required<DistantLodOptions>>> = {
  low: { segments: 24, rings: 2, minRadius: 160, maxRadius: 360 },
  medium: { segments: 48, rings: 3, minRadius: 180, maxRadius: 400 },
  high: { segments: 96, rings: 4, minRadius: 200, maxRadius: 460 },
};

const DEFAULTS: Required<DistantLodOptions> = DISTANT_LOD_PRESETS.medium;

/**
 * 超视距远景 LOD 地形采样（纯逻辑，不依赖 three / DOM）。
 *
 * 在相机周围按方位采样**精细渲染距离之外**的地形轮廓：每个方位沿多圈递增距离取地形
 * 高度的最大值当作「远山脊」，据此可驱动远景剪影环的几何、或供 F3 调试展示「遥远的地平线」。
 *
 * - LOD 由 `segments`（方位段数）与 `rings`（距离环数）控制：档位越低采样越稀、成本越省；
 * - 结果对「同一 generator(seed) + 相机坐标 + 参数」完全确定，可安全用于快照 / 回归测试。
 */
export function sampleDistantProfile(
  gen: Pick<IWorldGenerator, 'surfaceHeight' | 'biomeAt'>,
  camX: number,
  camZ: number,
  opts: DistantLodOptions = {},
): DistantProfile {
  const segments = Math.max(4, Math.floor(opts.segments ?? DEFAULTS.segments));
  const rings = Math.max(1, Math.floor(opts.rings ?? DEFAULTS.rings));
  const minRadius = Math.max(1, opts.minRadius ?? DEFAULTS.minRadius);
  const maxRadius = Math.max(minRadius, opts.maxRadius ?? DEFAULTS.maxRadius);

  const samples: DistantSample[] = [];
  const biomeSet = new Set<BiomeId>();
  let maxRidge = 0;

  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    let bestH = -Infinity;
    let bestBiome: BiomeId | 'unknown' = 'unknown';
    let bestDist = minRadius;
    for (let r = 0; r < rings; r++) {
      const t = rings === 1 ? 0 : r / (rings - 1);
      const radius = minRadius + (maxRadius - minRadius) * t;
      const x = Math.round(camX + ca * radius);
      const z = Math.round(camZ + sa * radius);
      const h = gen.surfaceHeight(x, z);
      if (h > bestH) {
        bestH = h;
        bestDist = radius;
        bestBiome = gen.biomeAt ? gen.biomeAt(x, z) : 'unknown';
      }
    }
    samples.push({ angle, ridge: bestH, biome: bestBiome, distance: bestDist });
    if (bestH > maxRidge) maxRidge = bestH;
    if (bestBiome !== 'unknown') biomeSet.add(bestBiome);
  }

  return {
    samples,
    maxRidge,
    biomes: [...biomeSet].sort(),
    segments,
    rings,
  };
}
