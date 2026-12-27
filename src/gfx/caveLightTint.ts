/**
 * 深岩之脉 P2：彩色光源色表（纯数据 / 纯函数，无 three、无 DOM）。
 *
 * 设计约束（与 docs/specs/2026-12-27-deepstone-design.md §4 一致）：
 * - **不改顶点布局**：不新增 attribute / varying，只复用已有的 `vFolPos`（世界坐标）；
 * - **不增 draw call**、不增纹理页、不增存档字段、不新增依赖；
 * - 色表唯一真源是 `CAVE_LAYERS[].tint`，CPU 侧函数与注入的 GLSL 常量同源，
 *   由 `test:cavelight` 做逐值一致性校验；
 * - 默认关闭：关闭时 shader 字符串逐字符不变（视觉回归 / 程序缓存键零影响）。
 *
 * 为什么按 y 取色而不是按方块 id：`vLight.y`（block 光分量）是标量，
 * 无法携带「哪种光源」；而三条地下带本身就是 y 的纯函数，
 * 用世界高度查表既零成本又与 `caveLayers.depthBandInColumnInto` 的带语义对齐。
 * 代价是同名光源在别的高度会被染成该高度的色 —— 这是本实验轨道的已知简化。
 */

import { CAVE_LAYERS, type CaveLayerId } from '../world/caveLayers';

/** 带边界（名义值）与过渡宽度：色表用到的两条边界（24 / 8）间距 16 格，远大于 2×Δ=3，两段权重不会重叠 */
export const CAVE_TINT_BLEND = 1.5;
/** 带表自上而下：dripstone（高 y） → fungal → core（低 y） */
const TINTS: readonly (readonly [number, number, number])[] = CAVE_LAYERS.map((l) => l.tint);
const E_DRIP = CAVE_LAYERS[0].minY;
const E_FUNGAL = CAVE_LAYERS[1].minY;
export const CAVE_TINT_TOP = CAVE_LAYERS[0].maxY;
export const CAVE_TINT_BOTTOM = CAVE_LAYERS[CAVE_LAYERS.length - 1].minY;

/** 与 shader 中 `smoothstep` 同形的 CPU 实现（GLSL 口径：t²(3-2t)） */
function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 三条带的混合权重，恒为 [0,1] 且和为 1（边界过渡处两段不重叠） */
export function caveTintWeights(y: number): readonly [number, number, number] {
  const cy = Math.min(CAVE_TINT_TOP, Math.max(CAVE_TINT_BOTTOM, y));
  const wDrip = smoothstep(E_DRIP - CAVE_TINT_BLEND, E_DRIP + CAVE_TINT_BLEND, cy);
  const wCore = 1 - smoothstep(E_FUNGAL - CAVE_TINT_BLEND, E_FUNGAL + CAVE_TINT_BLEND, cy);
  return [wDrip, 1 - wDrip - wCore, wCore];
}

/** 按世界高度查带色（线性 RGB 乘子），边界连续 */
export function caveTintAt(y: number): readonly [number, number, number] {
  const [a, b, c] = caveTintWeights(y);
  return [
    a * TINTS[0][0] + b * TINTS[1][0] + c * TINTS[2][0],
    a * TINTS[0][1] + b * TINTS[1][1] + c * TINTS[2][1],
    a * TINTS[0][2] + b * TINTS[1][2] + c * TINTS[2][2],
  ];
}

/** 原有方块光基色：夜里偏暖、白天中性（与 chunkManager.injectLight 逐值一致） */
export function legacyBlockTint(daylight: number): readonly [number, number, number] {
  const k = clamp01(daylight * 1.1);
  return [1.1 + (1 - 1.1) * k, 0.97 + (1 - 0.97) * k, 0.82 + (1 - 0.82) * k];
}

/**
 * P2 完整方块光色：原基色 × 带色混合。
 * `enabled=false` 时逐位返回原基色（同页 A/B 的 legacy arm）。
 * 夜里带色最明显，白天回到中性，避免把地表日光染色。
 */
export function caveBlockTint(y: number, daylight: number, enabled: boolean): readonly [number, number, number] {
  const base = legacyBlockTint(daylight);
  if (!enabled) return base;
  const night = 1 - clamp01(daylight * 1.1);
  const t = caveTintAt(y);
  const k = night;
  return [base[0] * (1 - k + k * t[0]), base[1] * (1 - k + k * t[1]), base[2] * (1 - k + k * t[2])];
}

/** 生成 GLSL 常量声明：与 CAVE_LAYERS 同源，测试逐值比对 */
export function caveLightGlslConstants(): string {
  const lines = [
    `const float CAVE_EDGE_DRIP = ${E_DRIP.toFixed(1)};`,
    `const float CAVE_EDGE_FUNGAL = ${E_FUNGAL.toFixed(1)};`,
    `const float CAVE_TINT_BLEND = ${CAVE_TINT_BLEND.toFixed(1)};`,
    `const vec3 CAVE_TINT_DRIP = vec3(${TINTS[0].map((n) => n.toFixed(2)).join(', ')});`,
    `const vec3 CAVE_TINT_FUNGAL = vec3(${TINTS[1].map((n) => n.toFixed(2)).join(', ')});`,
    `const vec3 CAVE_TINT_CORE = vec3(${TINTS[2].map((n) => n.toFixed(2)).join(', ')});`,
  ];
  return lines.join('\n    ');
}

/**
 * fragment shader 注入片段（纯字符串变换，可离线测试，不需要 three / WebGL）。
 * 关闭时返回空串两部分 —— `injectLight` 拼上空串即逐字符等价于原 shader。
 */
export function caveLightShaderParts(enabled: boolean): { decl: string; block: string } {
  if (!enabled) return { decl: '', block: '' };
  return {
    decl: 'uniform float uCaveLight;\n',
    block: `    // 深岩之脉：方块光按世界高度染成三条地下带的色（uCaveLight=0 时整段不注入）
    if (uCaveLight > 0.001) {
      float caveNight = 1.0 - clamp(uDaylight * 1.1, 0.0, 1.0);
      float wDrip = smoothstep(CAVE_EDGE_DRIP - CAVE_TINT_BLEND, CAVE_EDGE_DRIP + CAVE_TINT_BLEND, vFolPos.y);
      float wCore = 1.0 - smoothstep(CAVE_EDGE_FUNGAL - CAVE_TINT_BLEND, CAVE_EDGE_FUNGAL + CAVE_TINT_BLEND, vFolPos.y);
      vec3 caveTint = wDrip * CAVE_TINT_DRIP + (1.0 - wDrip - wCore) * CAVE_TINT_FUNGAL + wCore * CAVE_TINT_CORE;
      blockTint *= mix(vec3(1.0), caveTint, uCaveLight * caveNight);
    }
`,
  };
}

/** 注入到 `vec3 blockTint = ...;` 之后；找不到锚点时抛错（避免静默不生效） */
export function injectCaveLightBlock(fragmentShader: string, enabled: boolean): string {
  const { block } = caveLightShaderParts(enabled);
  if (!block) return fragmentShader;
  const anchor = 'vec3 blockTint = mix(vec3(1.10, 0.97, 0.82), vec3(1.0), clamp(uDaylight * 1.1, 0.0, 1.0));';
  if (!fragmentShader.includes(anchor)) throw new Error('[caveLightTint] 未找到 blockTint 注入锚点');
  return fragmentShader.replace(anchor, `${anchor}\n${block}`);
}

/** 注入后 fragment 头部常量（含 uniform 声明）；关闭时为空串 */
export function caveLightShaderPrefix(enabled: boolean): string {
  const { decl } = caveLightShaderParts(enabled);
  if (!decl) return '';
  return `${decl}${caveLightGlslConstants()}\n`;
}

/** 供 F3 / 调试面板读取：给定 y 落在哪条带的色域（名义带，零噪声） */
export function dominantCaveTintId(y: number): CaveLayerId {
  const [a, b, c] = caveTintWeights(y);
  if (a >= b && a >= c) return CAVE_LAYERS[0].id;
  return b >= c ? CAVE_LAYERS[1].id : CAVE_LAYERS[2].id;
}
