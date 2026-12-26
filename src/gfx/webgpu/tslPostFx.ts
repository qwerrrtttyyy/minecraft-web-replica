// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * TSL 节点后处理链（WebGPU 技术更新 · 阶段 2 第一步）。
 *
 * 阶段 1 里 WebGPU 后端没有 WebGLRenderer，`PostFX` 只能进入关闭模式；这里用
 * three 0.170 自带的 `PostProcessing` + `pass(scene, camera)` 把渲染接到节点管线：
 *
 *   pass(离屏 HalfFloat 线性) → Grade（对比 / 饱和 / 染色 / 暗角 / 入水扭曲）
 *   → Cinematic 子集（ACES / 阴影冷高光暖 / 暗角 / 胶片颗粒）
 *   → PostProcessing 自动 renderOutput（tone mapping + sRGB 收口）
 *
 * 与阶段 1 的 TSL 材质一样：只依赖 `three/webgpu` 的 TSL，由虚拟 id `tsl-post-fx`
 * 决定实验构建解析到本文件、默认构建解析到替身。参数由 `PostFX` 每帧调用
 * `setFrame(computePostFxFrame(...))` 写入，mood 平滑与档位参数仍是同一真源。
 *
 * **诚实边界**：three 0.170 没有屏幕空间 `bloom()` 节点（`blur` 是 PMREM 立方体模糊），
 * 也没有体积光的现成节点；本步只复刻调色链，泛光与 12 步体积光留待 three 升级后
 * 的阶段 2 后续。另外 WebGL 的 GradePass 位于 OutputPass 之后（sRGB 空间），
 * 节点链在 pass 的线性空间调色，因此**不做逐像素等价承诺**，逐帧对照报告仍待后续。
 */

import * as THREE from 'three';
import {
  clamp,
  cos,
  dot,
  Fn,
  float,
  fract,
  length,
  mix,
  PostProcessing,
  pass,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/webgpu';
import type { PostFxPreset } from '../../core/options';
import type { PostFxFrameParams, PostFxNodePipeline } from '../postFxBackend';
import { setPostFxNodeFactory } from '../postFxBackend';

/** 注册到 `postFxBackend`；由 rendererFactory 在选中 WebGPU 后调用 */
export function installWebGPUPostFxFactory(): void {
  setPostFxNodeFactory((renderer, scene, camera) =>
    createTSLPostFx(renderer as any, scene as THREE.Scene, camera as THREE.Camera),
  );
}

/** 供契约自检使用：实验构建恒为 true */
export function isTSLPostFxBuild(): boolean {
  return true;
}

interface TSLPostFxPipeline extends PostFxNodePipeline {
  readonly postProcessing: PostProcessing;
  readonly uniforms: Record<string, any>;
}

/**
 * 构造节点后处理管线。`renderer` 是 WebGPURenderer（EngineRenderer 结构接口的实例），
 * 默认构建不认识这个类型，故注册处用 unknown 传递。
 */
export function createTSLPostFx(renderer: any, scene: THREE.Scene, camera: THREE.Camera): TSLPostFxPipeline {
  const scenePass = pass(scene, camera);
  const sceneTex = scenePass.getTextureNode('output');

  const u = {
    saturation: uniform(1.05, 'float'),
    contrast: uniform(1.03, 'float'),
    tint: uniform(new THREE.Vector3(1, 1, 1), 'vec3'),
    vignette: uniform(0, 'float'),
    underwater: uniform(0, 'float'),
    time: uniform(0, 'float'),
    intensity: uniform(0, 'float'),
    sunUv: uniform(new THREE.Vector2(0.5, 0.85), 'vec2'),
    sunVis: uniform(1, 'float'),
    daylight: uniform(1, 'float'),
    warmth: uniform(0, 'float'),
    flash: uniform(0, 'float'),
  };

  const colorNode = Fn(() => {
    const uv0 = uv();
    // 入水：两层低频正弦错位模拟折射抖动（与 GradeShader 同式）
    const wx = sin(uv0.y.mul(42).add(u.time.mul(1.7))).add(cos(uv0.x.mul(27).sub(u.time.mul(1.1))));
    const wy = cos(uv0.x.mul(35).sub(u.time.mul(1.3))).add(sin(uv0.y.mul(31).add(u.time.mul(0.9))));
    const uvW = uv0.add(vec2(wx, wy).mul(0.0016).mul(u.underwater));

    // ---- Grade：sRGB→线性差异不做补偿，收口统一交给 renderOutput ----
    const c = sceneTex.uv(uvW);
    const graded = c.rgb.sub(0.5).mul(u.contrast).add(0.5);
    const luma = dot(graded, vec3(0.299, 0.587, 0.114));
    const sat = mix(vec3(luma), graded, u.saturation);
    const tinted = sat.mul(u.tint);
    const d = length(uv0.sub(0.5));
    const vig = float(1).sub(smoothstep(0.32, 0.9, d));
    const base = tinted.mul(mix(float(1), vig, u.vignette));

    // ---- Cinematic 子集：ACES 近似 + 分色 + 暗角 + 胶片颗粒 ----
    // ACES filmic（Narkowicz），与 CinematicShader 同系数
    const x = base.mul(1.05);
    const aces = clamp(x.mul(x.mul(2.51).add(0.03)).div(x.mul(x.mul(2.43).add(0.59)).add(0.14)), 0, 1);
    let col = mix(base, aces, 0.5);
    const l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const shadowTint = vec3(0.94, 0.98, 1.06);
    const highlightTint = vec3(1.05, 1.01, 0.94);
    col = col.mul(mix(shadowTint, highlightTint, smoothstep(0.15, 0.85, l)));
    col = col.mul(mix(vec3(1), vec3(1.06, 0.99, 0.92), u.warmth.mul(0.7)));
    const r = length(uv0.sub(0.5));
    const vigC = float(1).sub(smoothstep(0.35, 0.95, r).mul(0.34));
    col = col.mul(vigC);
    // 胶片颗粒：hash(gl_FragCoord.xy + fract(uTime)*137)；用 uv0 × 帧尺寸近似像素坐标
    const grainSeed = uv0.mul(1280).add(fract(u.time).mul(137));
    const grain = fract(sin(dot(grainSeed, vec2(127.1, 311.7))).mul(43758.5453))
      .sub(0.5)
      .mul(float(0.012).add(float(0.016).mul(float(1).sub(u.daylight))));
    col = col.add(grain);
    // uIntensity 门控：off/vanilla 淡出完成即直通，切档无闪跳
    return vec4(mix(base, col, u.intensity), 1);
  })();

  const postProcessing = new PostProcessing(renderer);
  postProcessing.outputNode = colorNode;

  let preset: PostFxPreset = 'off';
  let disposed = false;

  return {
    postProcessing,
    uniforms: u,
    setPreset(next) {
      preset = next;
      // 档位切换瞬间不需要重建节点图：intensity 由 PostFX 淡入淡出后经 setFrame 写入
    },
    setFrame(p: PostFxFrameParams) {
      u.saturation.value = p.saturation;
      u.contrast.value = p.contrast;
      (u.tint.value as THREE.Vector3).set(p.tintR, p.tintG, p.tintB);
      u.vignette.value = p.vignette;
      u.underwater.value = p.underwater;
      u.time.value = p.time;
      u.intensity.value = p.intensity;
      (u.sunUv.value as THREE.Vector2).set(p.sunUvX, p.sunUvY);
      u.sunVis.value = p.sunVis;
      u.daylight.value = p.daylight;
      u.warmth.value = p.warmth;
      u.flash.value = p.flash;
    },
    setSize(width, height, pixelRatio) {
      // PassNode.updateBefore 每帧按 renderer 的 drawingBufferSize 自行 setSize；
      // 这里只在显式 resize 时同步一次，避免动态分辨率每帧重分配。
      scenePass.setSize(Math.max(1, Math.floor(width * pixelRatio)), Math.max(1, Math.floor(height * pixelRatio)));
    },
    render() {
      if (disposed || preset === 'off') return;
      postProcessing.render();
    },
    dispose() {
      disposed = true;
      scenePass.renderTarget.dispose();
      postProcessing.outputNode = null as any;
      postProcessing.needsUpdate = true;
    },
  };
}
