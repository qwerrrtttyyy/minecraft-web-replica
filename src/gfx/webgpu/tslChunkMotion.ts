// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * 区块顶点位移的 TSL 等价切片（生产化 L1 · injectSway / injectWaterWave）。
 *
 * GLSL 侧这两处都在 `#include <begin_vertex>` 之后改写 `transformed`（**局部坐标**）；
 * TSL 用 `MeshBasicNodeMaterial.positionNode` 写 `positionLocal`，时机与坐标系一致。
 * 为避免自引用，delta 基于 `positionGeometry`（= attribute('position')）计算，
 * 返回 `positionGeometry + delta`。
 *
 * 世界坐标口径：GLSL 的 `(modelMatrix * vec4(position, 1.0)).xyz` 等价
 * `modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz`，相位 / 哈希 / 波向
 * 全部由世界坐标驱动，相邻区块接缝连续。
 *
 * **数值型 uniform 的帧同步**：waterTime / windStrength / windGust / tide / waveAmp
 * 都是 `{ value: number }`，TSL uniform 捕获的是原始值而非对象，必须用
 * `onFrameUpdate(() => ref.value)` 每帧回读主链（与 daylight 同一个坑）；
 * windDir 是 `THREE.Vector2` 引用，主链 `.set()` 后自然生效。
 *
 * **5 频浪在构图期展开**：GLSL 的 `for (int i=0; i<OCEAN.WAVE_BANDS; i++)` 里
 * `fi` 只依赖循环常量，展开成 5 段常量节点数值逐式一致，且省掉 WGSL 运行期循环。
 *
 * 边界：本文件只做顶点位移等价，不承诺风摆 / 浪形的逐像素视觉等价，也不改
 * 生成 Worker 或玩法语义；默认（WebGL）轨道完全不加载本文件。
 */

import type * as THREE from 'three';
import * as TSLNodes from 'three/webgpu';
import { attribute, cos, Fn, float, fract, modelWorldMatrix, sin, uniform, vec2, vec3, vec4 } from 'three/webgpu';
import { OCEAN } from '../../core/oceanTuning';

// three 0.170 的 TSL 类型声明未覆盖这两个运行期导出，按 any 取用（节点图不变）
const { select, positionGeometry } = TSLNodes as any;

export type ChunkMotionKind = 'sway' | 'wave';

/** 与 chunkManager 的每帧 uniform 集合同一份对象，避免脱钩 */
export interface ChunkMotionUniforms {
  waterTime: { value: number };
  windDir: { value: THREE.Vector2 };
  windStrength: { value: number };
  windGust: { value: number };
  tide: { value: number };
  waveAmp: { value: number };
}

/** 与 GLSL 注入逐式对照用的签名常量（契约自检用，不参与节点构建） */
export const CHUNK_MOTION_TSL_SIGNATURE = [
  'modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz',
  'plantHash = fract(sin(dot(floor(wPos.xz), vec2(127.1, 311.7))) * 43758.5453)',
  'phase = wPos.x * 0.63 + wPos.z * 0.71',
  'bend = (0.030 + 0.050 * wind) * amp',
  'flutter = sin(uSwayTime * (3.1 + plantHash * 1.9) + phase * 3.3)',
  'wd = normalize(uWindDir + vec2(1e-5, 0.0))',
  'ph = dot(wPos.xz, dir) * (k * 0.45) + uTime * (1.1 + fi * 0.27)',
  'disp = clamp(h * 0.085 * amp + uTide * open, -0.12, 0.5)',
  'OCEAN.WAVE_BANDS 构图期展开 5 频',
] as const;

/** number 型 uniform 每帧回读主链同一份对象 */
const frameUniform = (ref: { value: number }) => uniform(ref.value).onFrameUpdate(() => ref.value);

/**
 * 构造 positionNode。由 `tslChunkLight.ts` 按通道挂到材质上：
 * 不透明 / 半透明通道传 'sway'，水面通道传 'wave'，与 GLSL 注入的分发一致。
 */
export function createChunkMotionPositionNode(kind: ChunkMotionKind, u: ChunkMotionUniforms): any {
  const uSwayTime = frameUniform(u.waterTime);
  const uTime = frameUniform(u.waterTime);
  const uWindDir = uniform(u.windDir.value);
  const uWindStrength = frameUniform(u.windStrength);
  const uWindGust = frameUniform(u.windGust);
  const uTide = frameUniform(u.tide);
  const uWaveAmp = frameUniform(u.waveAmp);

  return Fn(() => {
    const aSway = attribute('aSway', 'float');
    // GLSL: (modelMatrix * vec4(position, 1.0)).xyz
    const wPos = modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz;

    if (kind === 'sway') {
      // ---- injectSway：风向 + 持续强度 + 阵风 + 每株哈希相位 ----
      const phase = wPos.x.mul(0.63).add(wPos.z.mul(0.71));
      const plantHash = fract(sin(wPos.xz.floor().dot(vec2(127.1, 311.7))).mul(43758.5453));
      const amp = aSway.mul(float(0.58).add(plantHash.mul(0.42)));
      const gustWave = uWindGust.mul(float(0.62).add(sin(uSwayTime.mul(0.37).sub(phase.mul(0.08))).mul(0.38)));
      const wind = uWindStrength.mul(float(0.55).add(gustWave.mul(0.45)));
      const bend = float(0.03).add(wind.mul(0.05)).mul(amp);
      const flutter = sin(uSwayTime.mul(float(3.1).add(plantHash.mul(1.9))).add(phase.mul(3.3)))
        .mul(0.011)
        .mul(amp)
        .mul(float(0.35).add(wind));
      const breath = float(1.0).sub(wind.mul(0.55));
      const dx = uWindDir.x
        .mul(bend)
        .add(flutter.mul(0.85))
        .add(sin(uSwayTime.mul(1.35).add(phase)).mul(amp).mul(0.018).mul(breath));
      const dz = uWindDir.y
        .mul(bend)
        .add(flutter.mul(0.65))
        .add(
          cos(uSwayTime.mul(1.12).add(phase.mul(1.27)))
            .mul(amp)
            .mul(0.014)
            .mul(breath),
        );
      const gate = select(aSway.greaterThan(0.0), float(1.0), float(0.0));
      return positionGeometry.add(vec3(dx.mul(gate), float(0.0), dz.mul(gate)));
    }

    // ---- injectWaterWave：5 频多向浪 + 潮汐位移 ----
    const open = aSway.clamp(0.0, 1.0);
    const amp = uWaveAmp.mul(open);
    const wd = uWindDir.add(vec2(1e-5, 0.0)).normalize();
    // GLSL 的 for 循环里 fi 只依赖循环常量，构图期展开数值逐式一致
    const h = float(0.0).toVar();
    for (let i = 0; i < OCEAN.WAVE_BANDS; i++) {
      const fi = float(i);
      const ang = fi.mul(2.39996);
      const dir = vec2(wd.x.mul(cos(ang)).sub(wd.y.mul(sin(ang))), wd.x.mul(sin(ang)).add(wd.y.mul(cos(ang))));
      const k = float(0.55).add(fi.mul(0.73));
      const ph = wPos.xz
        .dot(dir)
        .mul(k.mul(0.45))
        .add(uTime.mul(float(1.1).add(fi.mul(0.27))));
      const falloff = float(1.0).div(float(1.0).add(fi.mul(0.65)));
      h.addAssign(
        sin(ph)
          .add(cos(ph.mul(1.37).add(fi)).mul(0.35))
          .mul(falloff),
      );
    }
    const disp = h.mul(0.085).mul(amp).add(uTide.mul(open)).clamp(-0.12, 0.5);
    return positionGeometry.add(vec3(float(0.0), disp, float(0.0)));
  })();
}
