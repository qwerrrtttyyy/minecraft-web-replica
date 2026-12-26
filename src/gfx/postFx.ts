import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { PostFxPreset } from '../core/options';
import { SEA_LEVEL } from '../core/types';
import { oceanFxLevel } from './qualityGovernor';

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
    /** A5 水下焦散：世界坐标驱动，受 depth 与 qualityGovernor 档位门控 */
    uCaustic: { value: 0 },
    uCamXZ: { value: new THREE.Vector2() },
    uWaterDepth: { value: 0 },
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
    uniform float uCaustic;
    uniform vec2 uCamXZ;
    uniform float uWaterDepth;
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
      // A5 程序化焦散：世界坐标锚定 + 时间漂移；只增亮不压暗，深水衰减，
      // 保护历史调过的水下可读性。uCaustic 由 qualityGovernor 档位门控，?perf=off 为 0 直通。
      if (uUnderwater > 0.001 && uCaustic > 0.001) {
        vec2 wp = uCamXZ + (vUv - 0.5) * 24.0;
        float t = uTime;
        vec2 a = wp * 1.15 + vec2(t * 0.21, -t * 0.16);
        float c1 = sin(a.x + sin(a.y * 1.3 + t * 0.6));
        float c2 = sin(a.y - sin(a.x * 0.9 - t * 0.5));
        float caust = pow(max(c1 * c2, 0.0), 5.0);
        float depthGain = 1.0 - smoothstep(0.0, 28.0, uWaterDepth) * 0.75;
        c.rgb += vec3(0.42, 0.72, 0.95) * caust * 0.12 * uCaustic * depthGain * uUnderwater;
      }
      // 暗角：只压边缘，画面中心保持原样（edge0 < edge1，避免反向 smoothstep 的未定义行为）
      float d = distance(vUv, vec2(0.5));
      float vig = 1.0 - smoothstep(0.32, 0.9, d);
      c.rgb *= mix(1.0, vig, uVignette);
      gl_FragColor = c;
    }
  `,
};

/**
 * 电影级调色 pass（v1.6.7「焕然一新」并入 vivid 灵动视效）：电影级调色 + 体积光，仅在 vivid 档启用。
 *
 * 单 pass 完成：ACES 近似 tonemap 曲线 → 阴影冷 / 高光暖分色 → 太阳径向光束
 * （从 uSunUv 出发的亮度采样，昼夜与天气门控）→ 径向色差 → 暗角 → 胶片颗粒。
 * uIntensity 由档位淡入淡出驱动，为 0 时输出直通，保证切档无闪跳；
 * 本 pass 位于 GradePass 之后、sRGB 空间，与既有调色链叠加而非替换。
 */
const CinematicShader = {
  name: 'CinematicShader',
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uIntensity: { value: 1 },
    uSunUv: { value: new THREE.Vector2(0.5, 0.85) },
    uSunVis: { value: 1 },
    uDaylight: { value: 1 },
    uWarmth: { value: 0 },
    uFlash: { value: 0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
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
    uniform float uTime;
    uniform float uIntensity;
    uniform vec2 uSunUv;
    uniform float uSunVis;
    uniform float uDaylight;
    uniform float uWarmth;
    uniform float uFlash;
    uniform vec2 uResolution;
    varying vec2 vUv;

    // ACES filmic 近似（Narkowicz），把线性-ish 的 sRGB 输入压向电影级肩部
    vec3 aces(vec3 x) {
      const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }
    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }

    void main() {
      // 直通档（off/vanilla 或淡出完成）：一次采样原样输出，几乎零成本
      if (uIntensity <= 0.001) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }
      vec2 uv = vUv;
      vec2 center = uv - 0.5;
      float r = length(center);

      // 径向色差：越靠边缘 RGB 采样偏移越大，中心几乎不影响可读性
      float ca = 0.0016 * r * uIntensity;
      vec3 base;
      base.r = texture2D(tDiffuse, uv + center * ca).r;
      base.g = texture2D(tDiffuse, uv).g;
      base.b = texture2D(tDiffuse, uv - center * ca).b;

      // 体积光：从太阳屏幕位置向像素连线上采样亮度，越亮的光源投出越长的光束。
      // 夜间 / 雷暴 / 太阳在画面外时收束，避免整屏泛白。
      vec3 rays = vec3(0.0);
      float vis = uSunVis * (0.25 + 0.75 * uDaylight);
      if (vis > 0.001) {
        const int STEPS = 12;
        vec2 delta = (uv - uSunUv) / float(STEPS) * 0.65;
        vec2 p = uv;
        float decay = 1.0;
        float weight = 0.0;
        for (int i = 0; i < STEPS; i++) {
          p -= delta;
          vec3 s = texture2D(tDiffuse, clamp(p, 0.0, 1.0)).rgb;
          float bright = max(luma(s) - 0.62, 0.0);
          rays += s * bright * decay;
          weight += decay;
          decay *= 0.93;
        }
        rays /= max(weight, 1e-4);
      }
      // 晨昏暖色 + 闪电冷白，随昼夜 / 天气着色
      vec3 rayTint = mix(vec3(0.55, 0.72, 1.0), vec3(1.0, 0.78, 0.48), uWarmth);
      rayTint = mix(rayTint, vec3(1.0), uFlash * 0.65);
      float rayStrength = 0.85 * vis * (1.0 - r * 0.55);
      vec3 col = base + rays * rayTint * rayStrength;

      // 电影级 tonemap 曲线：轻微 ACES 化，抬起暗部、压住高光肩部
      vec3 graded = mix(col, aces(col * 1.05), 0.5);
      // 分色：阴影偏冷蓝、高光偏暖金，晨昏进一步加暖
      float l = luma(graded);
      vec3 shadowTint = vec3(0.94, 0.98, 1.06);
      vec3 highlightTint = vec3(1.05, 1.01, 0.94);
      graded *= mix(shadowTint, highlightTint, smoothstep(0.15, 0.85, l));
      graded *= mix(vec3(1.0), vec3(1.06, 0.99, 0.92), uWarmth * 0.7);

      // 暗角：只压边缘，配合色差强化纵深
      float vig = 1.0 - smoothstep(0.35, 0.95, r) * 0.34;
      graded *= vig;

      // 胶片颗粒：极轻，按像素 + 时间变化，弱光下更明显
      float grain = (hash(gl_FragCoord.xy + fract(uTime) * 137.0) - 0.5) * (0.012 + 0.016 * (1.0 - uDaylight));
      graded += grain;

      gl_FragColor = vec4(mix(base, graded, uIntensity), 1.0);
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
  // 灵动视效（焕然一新后合并电影级增强）：更强辉光底座 + 更高对比，
  // 电影级 tonemap / 体积光由链尾 CinematicShader 按本档强度叠加。
  vivid: {
    bloomStrength: 1.35,
    bloomRadius: 0.92,
    bloomThreshold: 0.28,
    saturation: 1.14,
    contrast: 1.09,
    vignette: 0.18,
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
  /** 电影级 pass（vivid 灵动视效启用；off/vanilla 时 uIntensity 门控直通） */
  private cinematic: ShaderPass | null = null;
  private cinematicUniforms: Record<string, THREE.IUniform> | null = null;
  /** 当前档位的参数快照：render() 以其为基准做昼夜调制，测试可直接微调复测 */
  private params: PresetParams = { ...POST_FX_PRESET_PARAMS.vanilla };

  /** 最近一次已知的画布尺寸 / 像素比：构建 composer 时按此初始化 */
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  /** 已实际应用到 composer 的基准尺寸 / 倍率（0 = 尚未应用，强制走一次完整 setSize） */
  private composerW = 0;
  private composerH = 0;
  private composerPR = 0;

  private time = 0;
  /** 平滑后的 mood（避免切换天气 / 昼夜跳变时画面闪动） */
  private moodCur = { daylight: 1, darkness: 1, flash: 0, lowSun: 0 };
  private underwater = 0;
  private underwaterTarget = 0;
  /** 太阳在屏幕上的归一化坐标 / 可见度（由主循环每帧从 Sky 投影写入，供体积光使用） */
  private sunUv = new THREE.Vector2(0.5, 0.85);
  private sunVis = 1;
  /** 电影级增强强度：切档时淡入淡出，避免体积光 / 分色突变 */
  private cinematicIntensity = 0;
  private cinematicTarget = 0;
  /** 首次 setMouth 时是否已把 moodCur snap 到目标（避免夜局以白天启动再慢慢变暗） */
  private _moodInited = false;
  /** ?atmos=legacy 门控标志 */
  private _legacyAtmosphere = false;
  /** ?rt=off 门控标志 */
  private _rayTracingOff = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, samples = 0) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.samples = samples;
    this._legacyAtmosphere = false;
    this._rayTracingOff = false;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.width = w;
    this.height = h;
    this.pixelRatio = pixelRatio;
    const composer = this.composer;
    if (!composer) return;
    const sizeChanged = w !== this.composerW || h !== this.composerH;
    const ratioChanged = pixelRatio !== this.composerPR;
    if (sizeChanged || ratioChanged) {
      // 倍率只能经 setPixelRatio 写入（它内部会按新倍率重建 renderTarget1/2 与**全部 pass**，
      // 含 bloom 的各级 mip）。早先这里无条件再调一次 setSize + bloom.setSize，于是
      // 动态分辨率每降一档就把整条后处理链重分配 2~3 遍（软件渲染下实测单次可达数百 ms）。
      // 现在只在尺寸真的变了时补一次 setSize，bloom 由 composer 统一按 pass 尺寸重建。
      composer.setPixelRatio(pixelRatio);
      if (sizeChanged) composer.setSize(w, h);
      this.composerW = w;
      this.composerH = h;
      this.composerPR = pixelRatio;
    }
    if (this.cinematicUniforms) {
      (this.cinematicUniforms.uResolution.value as THREE.Vector2).set(
        Math.max(1, Math.floor(w * pixelRatio)),
        Math.max(1, Math.floor(h * pixelRatio)),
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
    // 切档目标：仅 vivid 启用电影级 pass，其余档淡出到 0（pass 仍挂载但直通）
    this.cinematicTarget = preset === 'vivid' ? 1 : 0;
    if (this.cinematic) this.cinematic.enabled = true; // 常驻挂载，靠 uIntensity 门控，避免切档重建 composer
    if (preset === 'vivid') {
      // 首次切入时直接 snap，避免从 off 淡入时先闪一下无调优画面
      this.cinematicIntensity = 1;
      if (this.cinematicUniforms) this.cinematicUniforms.uIntensity.value = 1;
    }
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
      this._moodInited = true;
      return;
    }
    this.moodCur.daylight += (daylight - this.moodCur.daylight) * step;
    this.moodCur.darkness += (darkness - this.moodCur.darkness) * step;
    this.moodCur.flash += (flash - this.moodCur.flash) * flashStep;
    this.moodCur.lowSun += (lowSun - this.moodCur.lowSun) * step;
  }

  /** 入水程度 0~1（主循环按玩家头部是否浸水写入） */
  /** Set atmosphere/rendering mode flags that gate the night warm tint */
  setAtmosphereFlags(legacyAtmosphere: boolean, rayTracingOff: boolean): void {
    this._legacyAtmosphere = legacyAtmosphere;
    this._rayTracingOff = rayTracingOff;
  }
  setUnderwater(v: number): void {
    this.underwaterTarget = THREE.MathUtils.clamp(v, 0, 1);
  }

  /**
   * 写入太阳的屏幕投影（供 vivid 档体积光定位光束中心）。
   * `uv` 为归一化屏幕坐标（0~1，原点左下），`vis` 为可见度：太阳在视锥内且在地平线上时为 1。
   * 非 vivid 档静默接收供切档时复用，不产生开销。
   */
  setSunScreen(uv: THREE.Vector2, vis: number): void {
    this.sunUv.copy(uv);
    this.sunVis = THREE.MathUtils.clamp(vis, 0, 1);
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
    const rich = this.preset === 'vivid';
    const u = this.gradeUniforms;
    if (u) {
      const { daylight, darkness, flash, lowSun } = this.moodCur;
      // 夜晚轻微提亮蓝调、压饱和；雷暴整体去饱和；晨昏加暖；闪电瞬时提亮度
      const night = 1 - daylight;
      const storm = THREE.MathUtils.clamp(1 - darkness, 0, 0.6);
      u.uSaturation.value = THREE.MathUtils.clamp(
        this.params.saturation * (1 - 0.18 * night - 0.25 * storm + 0.05 * lowSun + 0.15 * (rich ? flash : 0)),
        0.5,
        1.6,
      );
      const tint = (u.uTint.value as THREE.Color).setRGB(1, 1, 1);
      if (rich) {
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
      u.uUnderwater.value = rich ? this.underwater : 0;
      // A5：焦散只在 vivid 档 + governor 完整档启用；深度 / 世界坐标每帧从相机读取，
      // 不新增 draw call，也不降低水下可读性（只增亮）。
      u.uCaustic.value = rich ? oceanFxLevel() : 0;
      const cam = this.camera.position;
      (u.uCamXZ.value as THREE.Vector2).set(cam.x, cam.z);
      u.uWaterDepth.value = Math.max(0, SEA_LEVEL - cam.y);
    }
    if (this.bloom && this.bloom.enabled) {
      // 昼夜自适应：夜里压低阈值、加强强度（灯光在暗背景上更明显）；
      // 白天抬阈值、收强度，避免明亮天空被整片洗白
      const dl = this.moodCur.daylight;
      this.bloom.threshold = this.params.bloomThreshold + 0.5 * dl;
      this.bloom.strength = this.params.bloomStrength * (1 - 0.6 * dl) * (1 + 0.25 * (1 - dl));
    }
    // 电影级增强：强度淡入淡出 + 每帧写入 mood / 太阳投影 / 时间
    this.cinematicIntensity += (this.cinematicTarget - this.cinematicIntensity) * Math.min(1, dt * 5);
    if (Math.abs(this.cinematicIntensity - this.cinematicTarget) < 0.002) {
      this.cinematicIntensity = this.cinematicTarget;
    }
    const cu = this.cinematicUniforms;
    if (cu) {
      const { daylight, flash, lowSun } = this.moodCur;
      cu.uIntensity.value = this.cinematicIntensity;
      cu.uTime.value = this.time;
      (cu.uSunUv.value as THREE.Vector2).copy(this.sunUv);
      cu.uSunVis.value = this.sunVis;
      cu.uDaylight.value = daylight;
      // ?atmos=legacy / ?rt=off 门控：夜间暖色 tint 关闭
      cu.uWarmth.value = this._legacyAtmosphere || this._rayTracingOff ? 0 : lowSun;
      cu.uFlash.value = this.preset === 'vivid' ? flash : 0;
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
    // 电影级 pass 常驻链尾：靠 uIntensity 门控，off/vanilla 时直通（base==graded）
    this.cinematic = new ShaderPass(CinematicShader);
    this.cinematicUniforms = this.cinematic.uniforms;
    this.cinematic.enabled = false;
    this.cinematic.uniforms.uIntensity.value = 0;
    this.composer.addPass(this.cinematic);
    // composer 刚建好，缓存尺寸归零后强制走一次完整 setSize（EffectComposer 用
    // renderTarget 构造时把 _width 记成设备像素，必须用 CSS 尺寸覆写一次）
    this.composerW = 0;
    this.composerH = 0;
    this.composerPR = 0;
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
    this.cinematic = null;
    this.cinematicUniforms = null;
  }
}
