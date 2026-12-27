/**
 * 群系植被色图（foliage colormap）：温度 × 湿度二维双线性插值。
 *
 * 参照 Minecraft Wiki 的 foliage colormap 形态：颜色由 (temperature, downfall) 两个
 * 气候参数插值得到——冷 → 深绿、干热 → 黄褐、湿热 → 浓绿。锚点数值为本项目自定
 * （不引入原版像素表），作为乘数作用在灰度纹理上（atlas.ts 的 gray()），量纲与
 * 旧的世界坐标噪声染色一致。
 *
 * 单一真源：锚点表同时导出 TS 采样（mesher / 测试）与 chunkManager 注入的 GLSL，
 * 两侧不会漂移。打包：8 位温度 + 8 位湿度 → 一个 float（0..65535），
 * 随顶点通道 aClimate 传输，shader 内解码回 (t, h)。
 */

export interface FoliageAnchor {
  /** 温度：0 极冷 ~ 1 极热 */
  t: number;
  /** 湿度：0 极干 ~ 1 极湿 */
  h: number;
  name: string;
  /** 乘在灰度纹理上的 RGB 系数 */
  color: readonly [number, number, number];
}

/**
 * 3×3 锚点网格：行 = 温度（0 / 0.5 / 1），列 = 湿度（0 / 0.5 / 1）。
 * 中心锚点沿用旧噪声染色的基准绿 (0.92, 1.18, 0.58)。
 */
export const FOLIAGE_ANCHORS: readonly FoliageAnchor[] = [
  { t: 0, h: 0, name: '冷干', color: [0.66, 0.88, 0.6] },
  { t: 0, h: 0.5, name: '冷', color: [0.6, 0.92, 0.56] },
  { t: 0, h: 1, name: '冷湿', color: [0.52, 0.95, 0.52] },
  { t: 0.5, h: 0, name: '温干', color: [1.05, 1.1, 0.5] },
  { t: 0.5, h: 0.5, name: '基准', color: [0.92, 1.18, 0.58] },
  { t: 0.5, h: 1, name: '温湿', color: [0.7, 1.16, 0.5] },
  { t: 1, h: 0, name: '干热', color: [1.28, 1.0, 0.38] },
  { t: 1, h: 0.5, name: '热', color: [1.12, 1.08, 0.46] },
  { t: 1, h: 1, name: '湿热', color: [0.55, 1.12, 0.44] },
];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const mix1 = (a: number, b: number, u: number) => a + (b - a) * u;
const mix3 = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  u: number,
): [number, number, number] => [mix1(a[0], b[0], u), mix1(a[1], b[1], u), mix1(a[2], b[2], u)];

/** 按温度行排序的 3×3 颜色网格（行 T=0/.5/1，列 H=0/.5/1） */
const GRID: readonly (readonly (readonly [number, number, number])[])[] = [0, 0.5, 1].map((t) =>
  FOLIAGE_ANCHORS.filter((a) => a.t === t)
    .sort((a, b) => a.h - b.h)
    .map((a) => a.color),
);

/**
 * 色图采样：返回乘在灰度纹理上的 RGB 系数。
 * 与 foliageTintGlsl() 逐式同构（同一组双线性公式），数值差异仅来自 float32 量化。
 */
export function foliageColor(temperature: number, humidity: number): [number, number, number] {
  const t = clamp01(temperature);
  const h = clamp01(humidity);
  const hu = h * 2;
  const hi = Math.floor(Math.min(hu, 1));
  const hf = hu - hi;
  const rowAt = (r: readonly (readonly [number, number, number])[]) =>
    mix3(mix3(r[0], r[1], hf), mix3(r[1], r[2], hf), hi);
  const ra = rowAt(GRID[0]);
  const rb = rowAt(GRID[1]);
  const rc = rowAt(GRID[2]);
  const tu = t * 2;
  const ti = Math.floor(Math.min(tu, 1));
  const tf = tu - ti;
  return mix3(mix3(ra, rb, ti), mix3(rb, rc, ti), tf);
}

/**
 * 生成 shader 侧的取色函数（chunkManager 注入到不透明 / 半透明 / 水三套材质）。
 * 常量直接来自锚点表，避免 TS 与 GLSL 两处手改漂移。
 */
export function foliageTintGlsl(): string {
  const f3 = (v: number) => v.toFixed(3);
  const c3 = (c: readonly [number, number, number]) => `vec3(${f3(c[0])}, ${f3(c[1])}, ${f3(c[2])})`;
  const [r0, r1, r2] = GRID;
  return `
vec3 foliageTint(vec2 climate) {
  float t = clamp(climate.x, 0.0, 1.0);
  float h = clamp(climate.y, 0.0, 1.0);
  float hu = h * 2.0;
  float hi = floor(min(hu, 1.0));
  float hf = hu - hi;
  vec3 row0 = mix(mix(${c3(r0[0])}, ${c3(r0[1])}, hf), mix(${c3(r0[1])}, ${c3(r0[2])}, hf), hi);
  vec3 row1 = mix(mix(${c3(r1[0])}, ${c3(r1[1])}, hf), mix(${c3(r1[1])}, ${c3(r1[2])}, hf), hi);
  vec3 row2 = mix(mix(${c3(r2[0])}, ${c3(r2[1])}, hf), mix(${c3(r2[1])}, ${c3(r2[2])}, hf), hi);
  float tu = t * 2.0;
  float ti = floor(min(tu, 1.0));
  float tf = tu - ti;
  return mix(mix(row0, row1, ti), mix(row1, row2, ti), tf);
}
`;
}

/** 8 位温度 + 8 位湿度打包进一个 float（0..65535），供顶点通道 aClimate 使用 */
export function packClimate(temperature: number, humidity: number): number {
  const t = Math.round(clamp01(temperature) * 255);
  const h = Math.round(clamp01(humidity) * 255);
  return (t << 8) | h;
}

/** aClimate 解码：与 packClimate 互逆（两端均四舍五入到 1/255） */
export function unpackClimate(packed: number): readonly [number, number] {
  const k = Math.round(Math.min(65535, Math.max(0, packed)));
  return [(k >> 8) / 255, (k & 255) / 255];
}

/** 缺数据兜底：中性气候（0.5, 0.5）= 色图中心的基准绿，确定性且无噪点 */
export const NEUTRAL_PACKED_CLIMATE: number = packClimate(0.5, 0.5);
