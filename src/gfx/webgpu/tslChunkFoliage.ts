// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * 区块片元细节的 TSL 等价切片（生产化 L1 · 最后一组 GLSL 注入）。
 *
 * 覆盖 `injectLight` 里此前未节点化的整条片元链：
 * - `FOLIAGE_GLSL`：foliageHash / foliageNoise / foliageTint（温度 × 湿度双线性）；
 * - 花朵逐株色相抖动、folMask 饱和度掩膜、unlit 自发光开关；
 * - 群系染色、季相（春 / 秋 / 冬）、冬雪顶（dFdx/dFdy 面法线）；
 * - `SUN_SHADOW_GLSL`：6 步几何步进的 sunShadowAt，只压暗天空光分量并褪去太阳染色。
 *
 * **构图期展开**：GLSL 的函数调用 / for 循环全部在 JS 构图期对具体节点展开，
 * 不生成 WGSL 自定义函数；`SHADOW_MARCH_STEPS` 的 `if (occ > 0.99) break` 展开为
 * 全 6 步，因 occ 单调 `max`、后续步不会改变最终值，数值一致（常量无 NaN 风险）。
 * 色图锚点直接来自 `FOLIAGE_ANCHORS`，与 `foliageTintGlsl()` / TS 采样同源。
 *
 * **坐标口径**：GLSL 的 `vFolPos = (modelMatrix * vec4(position, 1.0)).xyz` 在
 * `begin_vertex` 注入点、早于风摆位移；这里同样用 `modelWorldMatrix` 乘
 * `positionGeometry`（未位移），避免世界坐标随顶点动画漂移。
 *
 * 边界：只承诺与 GLSL 注入逐式等价 + WGSL 编译通过 + 出画面；不宣称逐像素
 * 视觉等价（容器 SwiftShader 下无法做两后端逐像素对照），也不宣称帧率收益。
 */

import type * as THREE from 'three';
import * as TSLNodes from 'three/webgpu';
import { Fn, float, fract, mix, modelWorldMatrix, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/webgpu';
import { FOLIAGE_ANCHORS } from '../../world/foliageColormap';
import {
  SHADOW_DARKEN,
  SHADOW_MARCH_STEPS,
  SHADOW_SOFTNESS,
  SHADOW_START_DIST,
  SHADOW_STEP_GROWTH,
  type SunShadowUniforms,
} from '../../world/sunShadows';

const { positionGeometry } = TSLNodes as any;

/** 与 GLSL 逐式对照用的签名常量（契约自检用，不参与节点构建） */
export const CHUNK_FOLIAGE_TSL_SIGNATURE = [
  'foliageHash(p3 = fract(vec3(p.xyx) * 0.1031))',
  'foliageNoise(f = f*f*(3-2*f))',
  'foliageTint(hu = h*2, hi = floor(min(hu,1)), tu = t*2)',
  'ck = floor(aClimate + 0.5) / 255',
  'flowerMask = step(0.01, aSway) * (1 - step(0.5, vTint))',
  'folMask = (1-unlit) * step(0.5, vTint) * (1 - smoothstep(0.10,0.22, sat))',
  'seasonW = uSeasonMix.x + uSeasonMix.z + uSeasonMix.w',
  'nSnow = normalize(cross(dFdx(vFolPos), dFdy(vFolPos)))',
  'sunShadowAt: edge / 6 步几何步进 / occ * edge * strength',
  'lit = max(skyPart * (1 - 0.68 * shadowOcc), vLight.y)',
] as const;

export interface ChunkDetailOptions {
  /** 与主链 seasonMix 同一份 Vector4 引用（主链 .set() 自然生效） */
  seasonMix: { value: THREE.Vector4 };
  /** 无 sunShadows 时不构建阴影节点（?rt=off 等价） */
  shadows?: SunShadowUniforms | null;
  /** 与 injectLight 共用同一份图集贴图（雪顶 / overlay 不额外采样源） */
  map: unknown;
}

/** 3×3 锚点网格（行 T=0/.5/1，列 H=0/.5/1），与 foliageColormap 的 GRID 同构 */
const GRID: readonly (readonly (readonly [number, number, number])[])[] = [0, 0.5, 1].map((t) =>
  FOLIAGE_ANCHORS.filter((a) => a.t === t)
    .sort((a, b) => a.h - b.h)
    .map((a) => a.color),
);

const c3 = (c: readonly [number, number, number]) => vec3(c[0], c[1], c[2]);

/** GLSL foliageHash：标量广播显式写 vec3，避免 WGSL 不接受 vec3 += f32 */
const foliageHash = (p: any): any => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  const d = p3.dot(p3.yzx.add(33.33));
  p3.assign(p3.add(vec3(d)));
  return fract(p3.x.add(p3.y).mul(p3.z));
};

/** GLSL foliageNoise：双线性插值的值噪声 */
const foliageNoise = (p: any): any => {
  const i = p.floor();
  const f = p.fract();
  const fu = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(foliageHash(i), foliageHash(i.add(vec2(1.0, 0.0))), fu.x),
    mix(foliageHash(i.add(vec2(0.0, 1.0))), foliageHash(i.add(vec2(1.0, 1.0))), fu.x),
    fu.y,
  );
};

/** GLSL foliageTint：温度 × 湿度 3×3 双线性 */
const foliageTint = (climate: any): any => {
  const [r0, r1, r2] = GRID;
  const t = climate.x.clamp(0.0, 1.0);
  const h = climate.y.clamp(0.0, 1.0);
  const hu = h.mul(2.0);
  const hi = hu.min(1.0).floor();
  const hf = hu.sub(hi);
  const row = (r: readonly (readonly [number, number, number])[]) =>
    mix(mix(c3(r[0]), c3(r[1]), hf), mix(c3(r[1]), c3(r[2]), hf), hi);
  const row0 = row(r0);
  const row1 = row(r1);
  const row2 = row(r2);
  const tu = t.mul(2.0);
  const ti = tu.min(1.0).floor();
  const tf = tu.sub(ti);
  return mix(mix(row0, row1, ti), mix(row1, row2, ti), tf);
};

/** GLSL sunShadowAt：6 步几何步进，构图期展开 */
const sunShadowAt = (wp: any, u: SunShadowUniforms): any => {
  const origin = uniform(u.uShadowOrigin.value);
  const span = uniform(u.uShadowSpan.value).onFrameUpdate(() => u.uShadowSpan.value);
  const sunDir = uniform(u.uShadowSunDir.value);
  const strength = uniform(u.uShadowStrength.value).onFrameUpdate(() => u.uShadowStrength.value);
  const uv = wp.xz.sub(origin).div(span);
  const edge = smoothstep(0.0, 0.06, uv.x.min(uv.y).min(float(1.0).sub(uv.x).min(float(1.0).sub(uv.y))));
  const t = float(SHADOW_START_DIST).toVar();
  const occ = float(0.0).toVar();
  for (let i = 0; i < SHADOW_MARCH_STEPS; i++) {
    const sp = wp.add(sunDir.mul(t));
    const st = sp.xz.sub(origin).div(span).clamp(0.0, 1.0);
    const h = texture(u.uShadowTex.value as any, st).r.mul(255.0);
    occ.assign(occ.max(smoothstep(0.0, SHADOW_SOFTNESS, h.sub(sp.y))));
    t.mulAssign(SHADOW_STEP_GROWTH);
  }
  return occ.mul(edge).mul(strength);
};

/**
 * 构造片元细节节点集合。由 `tslChunkLight.ts` 的 colorNode 按 GLSL 注入顺序消费。
 * 所有分支用 select 门控（GLSL 的 if 是跳过纯函数计算，乘 0 数值等价）。
 */
export function createChunkDetailNodes(o: ChunkDetailOptions): any {
  const { select } = TSLNodes as any;
  // vFolPos：与 GLSL begin_vertex 注入同一坐标（未位移的原始 position）
  const vFolPos = modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz;
  const uSeasonMix = uniform(o.seasonMix.value);
  // sunShadowAt 内有 toVar()，必须包进 Fn 上下文（构图期栈有效）
  const shadows = o.shadows;
  const shadowOcc = shadows ? Fn(() => sunShadowAt(vFolPos, shadows))() : null;

  return {
    vFolPos,
    uSeasonMix,
    shadowOcc,
    select,
    foliageNoise,
    foliageTint,
    shadowDarken: SHADOW_DARKEN,
  };
}
