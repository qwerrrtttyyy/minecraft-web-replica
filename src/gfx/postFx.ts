import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { PostFxPreset } from '../core/options';

/**
 * 后处理链（v1.6.4「流光」）。
 *
 * 链序固定：RenderPass → UnrealBloomPass → OutputPass → GradePass。
 * - OutputPass 是色彩空间收口：renderer 全程保持 NoToneMapping + SRGBColorSpace，
 *   tone mapping 与 sRGB 转换只在 OutputPass 做一次，因此「关闭」档（完全绕过本模块）
 *   与既有直出路径的像素基准一致。
 * - GradePass 在 sRGB 空间做饱和 / 对比 / 染色 / 暗角 / 入水扭曲，参数由预设与
 *   每帧 mood（真源：Sky.visualState() + WeatherSystem.darknessFactor()）驱动。
 *
 * 惰性初始化：preset 为 'off' 时不创建任何渲染目标；切档时才构建 composer，
 * 关闭时释放全部 GPU 资源。默认档位对启动与帧耗时为零额外开销。
 */

/** 调色 pass 的着色器：对比 / 饱和 / 染色 / 暗角 / 入水屏幕扭曲 */
const GradeShader = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse: { value: null },
    uSaturation: { value: 1 },
    uContrast: { value: 1 },
    uTint: { value: new THREE.Color(1, 1, 1) },
    uVignette: { value: 0 },
    uUnderwater: { value: 0 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSaturation;
    uniform float uContrast;
    uniform vec3 uTint;
    uniform float uVignette;
    uniform float uUnderwater;
    uniform float uTime;
    varying vec2 vUv;

    void main() {
      vec2 uv = vUv;
      // 入水：两层低频正弦错位模拟折射抖动，幅度随时间缓慢漂移
      if (uUnderwater > 0.001) {
        float wx = sin(uv.y * 42.0 + uTime * 1.7) + cos(uv.x * 27.0 - uTime * 1.1);
        float wy = cos(uv.x * 35.0 - uTime * 1.3) + sin(uv.y * 31.0 + uTime * 0.9);
        uv += vec2(wx, wy) * 0.0016 * uUnderwater;
      }
      vec4 c = texture2D(tDiffuse, uv);
      c.rgb = (c.rgb - 0.5) * uContrast + 0.5;
      float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      c.rgb = mix(vec3(luma), c.rgb, uSaturation);
      c.rgb *= uTint;
      // 暗角：只压边缘，画面中心保持原样（edge0 < edge1，避免反向 smoothstep 的未定义行为）
      float d = distance(vUv, vec2(0.5));
      float vig = 1.0 - smoothstep(0.32, 0.9, d);
      c.rgb *= mix(1.0, vig, uVignette);
      gl_FragColor = c;
    }
  `,
};

/** 各档位的调色 / 泛光初值；后续由受控实验（test/experiment-post.mjs）校准 */
interface PresetParams {
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  saturation: number;
  contrast: number;
  vignette: number;
}

export const POST_FX_PRESET_PARAMS: Record<Exclude<PostFxPreset, 'off'>, PresetParams> = {
  // 原彩：只做轻量饱和 / 对比补偿，观感贴近现状但更通透
  vanilla: { bloomStrength: 0, bloomRadius: 0.6, bloomThreshold: 0.85, saturation: 1.05, contrast: 1.03, vignette: 0 },
  // 灵动视效：泛光 + 更明显的调色与暗角；强度可随昼夜 / 天气微调
  vivid: {
    bloomStrength: 1.05,
    bloomRadius: 0.85,
    bloomThreshold: 0.35,
    saturation: 1.12,
    contrast: 1.05,
    vignette: 0.32,
  },
};

/** mood 输入：真源为 Sky.visualState() / WeatherSystem.darknessFactor()，数值范围均归一 */
export interface PostFxMood {
  /** 白昼强度 0（夜）~1（正午） */
  daylight: number;
  /** 天气明暗 1（晴）~ 更低（雷暴 / 寒潮） */
  weatherDarkness: number;
  /** 闪电瞬时增量 0~1 */
  flash: number;
  /** 太阳高度角 -1~1（用于晨昏暖色）；缺省时按 daylight 推断 */
  sunElevation?: number;
}

export class PostFX {
  preset: PostFxPreset = 'off';
  /** 是否正在走 composer 渲染（false 时 engine 直出，零开销） */
  active = false;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly samples: number;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private grade: ShaderPass | null = null;
  private gradeUniforms: Record<string, THREE.IUniform> | null = null;
  /** 当前档位的参数快照：render() 以其为基准做昼夜调制，测试可直接微调复测 */
  private params: PresetParams = { ...POST_FX_PRESET_PARAMS.vanilla };

  /** 最近一次已知的画布尺寸 / 像素比：构建 composer 时按此初始化 */
  private width = 1;
  private height = 1;
  private pixelRatio = 1;

  private time = 0;
  /** 目标 mood（由 setMouth 写入），render 按 dt 平滑逼近 */
  private moodTarget = { daylight: 1, darkness: 1, flash: 0, lowSun: 0 };
  /** 平滑后的 mood（避免切换天气 / 昼夜跳变时画面闪动） */
  private moodCur = { daylight: 1, darkness: 1, flash: 0, lowSun: 0 };
  private underwater = 0;
  private underwaterTarget = 0;
  /** 首次 setMouth 时是否已把 moodCur snap 到目标（避免夜局以白天启动再慢慢变暗） */
  private _moodInited = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, samples = 0) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.samples = samples;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.pixelRatio = pixelRatio;
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(this.width, this.height);
      this.bloom?.setSize(
        Math.max(1, Math.floor(this.width * pixelRatio)),
        Math.max(1, Math.floor(this.height * pixelRatio)),
      );
    }
  }

  /** 切换预设；'off' 释放 composer，回到引擎直出 */
  setPreset(preset: PostFxPreset): void {
    this.preset = preset;
    if (preset === 'off') {
      this.disposeComposer();
      this.active = false;
      return;
    }
    this.ensureComposer();
    this.active = true;
    const p = POST_FX_PRESET_PARAMS[preset];
    this.params = { ...p };
    if (this.bloom) {
      this.bloom.enabled = p.bloomStrength > 0;
      this.bloom.strength = p.bloomStrength;
      this.bloom.radius = p.bloomRadius;
      this.bloom.threshold = p.bloomThreshold;
    }
    if (this.gradeUniforms) {
      this.gradeUniforms.uSaturation.value = p.saturation;
      this.gradeUniforms.uContrast.value = p.contrast;
      this.gradeUniforms.uVignette.value = p.vignette;
    }
  }

  /** 每帧写入环境情绪（主循环调用；未启用时静默忽略）。
   *  `dt` 为秒；按真实时间平滑（而非按帧），并在首次调用时把 moodCur snap 到目标，
   *  这样夜局开局即呈夜色，不会先闪白再慢慢变暗。 */
  setMood(mood: PostFxMood, dt: number = 1 / 60): void {
    if (!this.active) return;
    const daylight = THREE.MathUtils.clamp(mood.daylight, 0, 1);
    const darkness = THREE.MathUtils.clamp(mood.weatherDarkness, 0, 1.2);
    const flash = THREE.MathUtils.clamp(mood.flash ?? 0, 0, 1);
    // 太阳低角度（晨昏）时偏暖；输入缺省时用 daylight 与中午的距离近似
    const lowSun = THREE.MathUtils.clamp(1 - Math.abs(mood.sunElevation ?? daylight * 2 - 1), 0, 1);
    const step = Math.min(1, dt * 60) * 0.05;
    const flashStep = Math.min(1, dt * 60) * 0.25;
    if (!this._moodInited) {
      this.moodCur = { daylight, darkness, flash, lowSun };
      this.moodTarget = { daylight, darkness, flash, lowSun };
      this._moodInited = true;
      return;
    }
    this.moodTarget = { daylight, darkness, flash, lowSun };
    this.moodCur.daylight += (daylight - this.moodCur.daylight) * step;
    this.moodCur.darkness += (darkness - this.moodCur.darkness) * step;
    this.moodCur.flash += (flash - this.moodCur.flash) * flashStep;
    this.moodCur.lowSun += (lowSun - this.moodCur.lowSun) * step;
  }

  /** 入水程度 0~1（主循环按玩家头部是否浸水写入） */
  setUnderwater(v: number): void {
    this.underwaterTarget = THREE.MathUtils.clamp(v, 0, 1);
  }

  /** 供测试/诊断读取当前平滑后的 mood（副本，外部改动不影响内部）。 */
  getMood(): Readonly<{ daylight: number; darkness: number; flash: number; lowSun: number }> {
    return { ...this.moodCur };
  }

  /** 渲染一帧；仅在 active 时调用 */
  render(dt: number): void {
    if (!this.active || !this.composer) return;
    this.time += dt;
    this.underwater += (this.underwaterTarget - this.underwater) * Math.min(1, dt * 6);
    const u = this.gradeUniforms;
    if (u) {
      const { daylight, darkness, flash, lowSun } = this.moodCur;
      // 夜晚轻微提亮蓝调、压饱和；雷暴整体去饱和；晨昏加暖；闪电瞬时提亮度
      const night = 1 - daylight;
      const storm = THREE.MathUtils.clamp(1 - darkness, 0, 0.6);
      u.uSaturation.value = THREE.MathUtils.clamp(
        this.params.saturation *
          (1 - 0.18 * night - 0.25 * storm + 0.05 * lowSun + 0.15 * (this.preset === 'vivid' ? flash : 0)),
        0.5,
        1.6,
      );
      const tint = (u.uTint.value as THREE.Color).setRGB(1, 1, 1);
      if (this.preset === 'vivid') {
        tint.r += 0.06 * lowSun + 0.02 * flash;
        tint.g += 0.01 * lowSun;
        tint.b += 0.05 * night + 0.02 * flash;
        tint.r -= 0.03 * night;
        tint.b += 0.02 * storm;
        // 闪电瞬时提亮（不只换色）：亮度随 flash 指数收敛
        const bright = 1 + flash * 0.6;
        tint.r *= bright;
        tint.g *= bright;
        tint.b *= bright;
      }
      u.uTime.value = this.time;
      u.uUnderwater.value = this.preset === 'vivid' ? this.underwater : 0;
    }
    if (this.bloom && this.bloom.enabled) {
      // 昼夜自适应：夜里压低阈值、加强强度（灯光在暗背景上更明显）；
      // 白天抬阈值、收强度，避免明亮天空被整片洗白
      const dl = this.moodCur.daylight;
      this.bloom.threshold = this.params.bloomThreshold + 0.5 * dl;
      this.bloom.strength = this.params.bloomStrength * (1 - 0.6 * dl) * (1 + 0.25 * (1 - dl));
    }
    this.composer.render(dt);
  }

  dispose(): void {
    this.disposeComposer();
  }

  private ensureComposer(): void {
    if (this.composer) return;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: this.samples,
    });
    target.texture.name = 'PostFX.composer';
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const half = new THREE.Vector2(Math.max(1, size.x >> 1), Math.max(1, size.y >> 1));
    this.bloom = new UnrealBloomPass(half, 0, 0.6, 0.85);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.gradeUniforms = this.grade.uniforms;
    this.composer.addPass(this.grade);
    this.setSize(this.width, this.height, this.pixelRatio);
  }

  private disposeComposer(): void {
    if (!this.composer) return;
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.renderTarget1.dispose();
    this.composer.renderTarget2.dispose();
    this.composer = null;
    this.bloom = null;
    this.grade = null;
    this.gradeUniforms = null;
  }
}
