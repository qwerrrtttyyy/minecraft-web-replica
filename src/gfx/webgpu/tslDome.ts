// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * 天穹 dome 的 TSL 节点材质（生产化 L1 · 消除最后一条 ShaderMaterial 兼容提示）。
 *
 * 逐式复刻 `src/gfx/sky.ts` 里 domeMat 的 GLSL：
 *   vertex   vDir = normalize(position); gl_Position = P * MV * position
 *   fragment smootherstep 天顶混合 / 太阳光晕 / 地平线霞光带 / 月光 / 雨后彩虹 /
 *            水下混色 / encodeSRGB / 蓝噪声抖动
 *
 * **颜色空间口径**：裸 ShaderMaterial 不走 `<colorspace_fragment>`，所以 GLSL 手动
 * `encodeSRGB(col)` 写入显示域；WebGPURenderer 的 `Nodes.getOutputNode` 会在输出 pass
 * 再 `renderOutput(...)` 做一次 sRGB 编码。因此节点材质的 colorNode 必须输出**线性值**：
 * 这里先复刻 encodeSRGB + 显示域抖动，再用 srgbToLinear 逆回线性，交给输出 pass 编码，
 * 最终屏幕值与 GLSL 版同式（除 GPU 量化），不产生双重编码。
 *
 * **顶点方向**：`varying(positionGeometry.normalize())` 对应 GLSL 的 `varying vec3 vDir`
 * （顶点阶段归一化），片元再 normalize 一次，插值行为一致。
 *
 * 由 `tslMaterials.ts` 通过 `materialBackend` 注册，默认构建完全不内联本文件。
 */

import * as THREE from 'three';
import * as TSLNodes from 'three/webgpu';
import {
  clamp,
  Fn,
  float,
  If,
  MeshBasicNodeMaterial,
  mix,
  screenCoordinate,
  smoothstep,
  step,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/webgpu';

// three 0.170 的 TSL 类型声明未覆盖这三个运行期导出，按 any 取用（节点图不变）
const { acos, degrees, positionGeometry } = TSLNodes as any;

/** 与 sky.ts 的 domeMat.uniforms 同一份对象：uniform 节点直接引用其 value */
export interface DomeUniforms {
  uTop: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uDaylight: { value: number };
  uWater: { value: THREE.Color };
  uSub: { value: number };
  uRainbow: { value: number };
}

/** GLSL encodeSRGB：mix(c*12.92, 1.055*pow(c,1/2.4)-0.055, step(0.0031308, c)) */
const encodeSRGB = (c: any) => {
  const x = c.max(vec3(0.0));
  return mix(
    x.mul(12.92),
    x
      .pow(1.0 / 2.4)
      .mul(1.055)
      .sub(0.055),
    step(0.0031308, x),
  );
};

/** GLSL encodeSRGB 的逆：mix(c/12.92, pow((c+0.055)/1.055, 2.4), step(0.04045, c)) */
const srgbToLinear = (c: any) => {
  const x = c.max(vec3(0.0));
  return mix(x.div(12.92), x.add(0.055).div(1.055).pow(2.4), step(0.04045, x));
};

/** 供契约自检做「节点图 vs GLSL 逐式」对照的常量，不参与节点构建 */
export const DOME_TSL_SIGNATURE = [
  'varying(positionGeometry.normalize())',
  'smoothstep(-0.12, 0.05, sd.y)',
  'pow(t, 0.68) * 0.96 + h * 0.04',
  'pow(d, 90.0) * 0.5 * vis',
  'exp(-abs(dir.y) * 7.0)',
  'smoothstep(40.3, 40.9, ang)',
  'encodeSRGB',
  'srgbToLinear',
  '(n - 0.5) / 255',
] as const;

export function createDomeNodeMaterial(u: DomeUniforms): any {
  const material = new MeshBasicNodeMaterial();
  material.side = THREE.BackSide;
  material.depthWrite = false;
  material.fog = false;

  // uniform 节点引用同一份 THREE.Color / Vector3 / number：sky.ts 每帧 .copy() / 赋值后自然生效
  const uTop = uniform(u.uTop.value);
  const uHorizon = uniform(u.uHorizon.value);
  const uSunDir = uniform(u.uSunDir.value);
  const uSunColor = uniform(u.uSunColor.value);
  const uDaylight = uniform(u.uDaylight.value);
  const uWater = uniform(u.uWater.value);
  const uSub = uniform(u.uSub.value);
  const uRainbow = uniform(u.uRainbow.value);

  (material as any).colorNode = Fn(() => {
    const vDir = varying(positionGeometry.normalize());
    const dir = vDir.normalize();
    const h = clamp(dir.y, 0.0, 1.0);
    const t = h
      .mul(h)
      .mul(h)
      .mul(h.mul(h.mul(6.0).sub(15.0)).add(10.0));
    const col = mix(uHorizon, uTop, t.pow(0.68).mul(0.96).add(h.mul(0.04))).toVar();
    const sd = uSunDir.normalize();
    const d = dir.dot(sd).max(0.0);
    const vis = smoothstep(-0.12, 0.05, sd.y);
    col.addAssign(uSunColor.mul(d.pow(90.0)).mul(0.5).mul(vis));
    col.addAssign(uSunColor.mul(d.pow(8.0)).mul(0.14).mul(vis));
    // 地平线霞光带
    const hz = dir.xz;
    const sh = sd.xz;
    const hl = hz.length().mul(sh.length());
    If(hl.greaterThan(1e-4), () => {
      const az = hz.dot(sh).div(hl).max(0.0);
      const band = dir.y.abs().mul(-7.0).exp();
      col.addAssign(
        uSunColor
          .mul(az.pow(4.0))
          .mul(band)
          .mul(0.11)
          .mul(vis)
          .mul(float(1.0).sub(uDaylight.mul(0.55))),
      );
    });
    const md = dir.dot(sd.negate()).max(0.0);
    col.addAssign(vec3(0.7, 0.8, 1.0).mul(md.pow(120.0)).mul(0.22).mul(float(1.0).sub(uDaylight)));
    // 雨后彩虹：以反日点为中心 40.5°~42.5° 弧
    If(uRainbow.greaterThan(0.001).and(dir.y.greaterThan(0.0)), () => {
      const ang = degrees(acos(dir.dot(sd.negate()).clamp(-1.0, 1.0)));
      const rbT = ang.sub(40.5).div(2.0).clamp(0.0, 1.0);
      const rbBand = smoothstep(40.3, 40.9, ang).mul(float(1.0).sub(smoothstep(42.1, 42.7, ang)));
      const rb = mix(vec3(0.55, 0.42, 1.0), vec3(0.35, 0.85, 0.95), smoothstep(0.0, 0.25, rbT)).toVar();
      rb.assign(mix(rb, vec3(0.5, 0.95, 0.45), smoothstep(0.2, 0.45, rbT)));
      rb.assign(mix(rb, vec3(1.0, 0.92, 0.4), smoothstep(0.4, 0.65, rbT)));
      rb.assign(mix(rb, vec3(1.0, 0.52, 0.3), smoothstep(0.6, 0.85, rbT)));
      rb.assign(mix(rb, vec3(0.95, 0.25, 0.22), smoothstep(0.82, 1.0, rbT)));
      col.addAssign(
        rb
          .mul(rbBand)
          .mul(uRainbow)
          .mul(0.42)
          .mul(smoothstep(0.0, 0.12, dir.y)),
      );
    });
    col.assign(mix(col, uWater, uSub));
    // 线性→显示域→抖动→逆回线性：输出 pass 的 renderOutput 再编码一次，屏幕值与 GLSL 同式
    const encoded = encodeSRGB(col);
    const n = screenCoordinate.xy.dot(vec2(12.9898, 78.233)).sin().mul(43758.5453).fract();
    const display = encoded.add(n.sub(0.5).div(255.0));
    return vec4(srgbToLinear(display), 1.0);
  })();
  return material;
}
