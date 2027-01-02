import * as THREE from 'three';
import { clamp, lerp, mulberry32, SEA_LEVEL, type System, smoothstep } from '../core/types';
import type { EventService } from '../services/events';
import { type AtmosphereSnapshot, fogAt, rainbowAt } from '../world/atmosphere';
import { WorldCalendar } from '../world/calendar';
import { Noise } from '../world/noise';
import { type WeatherSnapshot, weatherFactor } from '../world/weather';
import {
  altitudeFactor,
  dawnWeight,
  fogRange,
  lightPlan,
  MOON_TINT,
  skyColors,
  skyLightBase,
  starVisibility,
  sunTintHex,
  weatherMist,
} from './atmosphere';
import { getMaterialFactories } from './materialBackend';

/** 水下环境色：天穹整体压向这一色相，与 HUD 的水下叠层共同构成水下氛围 */
const UNDERWATER_SKY = 0x0e2f5e;
/** 水下雾色（比天穹更饱和一点，靠近观察者处仍保留可读性） */
const UNDERWATER_FOG = 0x124079;
/** 深水雾色：仅随深度渐变使用，越深越暗越蓝；近观察者处仍保持可读（历史调过的水下可读性） */
const UNDERWATER_FOG_DEEP = 0x071f45;

/** 天穹 dome 的 uniform 形状：GLSL 与 TSL 两条轨道共用同一份对象 */
interface SkyDomeUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTop: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uDaylight: { value: number };
  uWater: { value: THREE.Color };
  uSub: { value: number };
  uRainbow: { value: number };
}

/**
 * 天空系统：渐变天穹 + 方形太阳/月亮 + 星空 + 体素云层 + 昼夜循环。
 * 同时驱动世界亮度、雾色与实体光照。
 */
export class Sky implements System {
  readonly name = 'sky';
  /** 历法真源：昼夜推进与光照强度统一由 WorldCalendar 计算（headless 服务端共用同一份时间线） */
  private readonly calendar = new WorldCalendar();

  /** 0=午夜 0.25=日出 0.5=正午 0.75=日落 */
  get dayTime(): number {
    return this.calendar.dayTime;
  }
  set dayTime(v: number) {
    this.calendar.dayTime = v;
  }

  get dayLength(): number {
    return this.calendar.dayLength;
  }
  set dayLength(v: number) {
    this.calendar.dayLength = v;
  }

  get daylight(): number {
    return this.calendar.daylight;
  }

  /** 实验性玩法「昼夜循环」：false 时 dayTime 定格，太阳/光照停在当前时刻（对应 /gamerule doDaylightCycle） */
  get advanceTime(): boolean {
    return this.calendar.advanceTime;
  }
  set advanceTime(v: boolean) {
    this.calendar.advanceTime = v;
  }
  /** 实验性玩法「体素云层」：false 时隐藏云并跳过云几何重建（省电） */
  showClouds = true;
  /** 当前天气快照（由 WeatherSystem 每帧写入）；天气变暗的唯一真源 */
  weather: WeatherSnapshot | null = null;
  /** 氛围快照（由 AtmosphereSystem 每帧写入）：驱动大气雾与雨后彩虹 */
  atmosphere: AtmosphereSnapshot | null = null;
  /**
   * 光影模型版本：true = 关键帧大气模型（默认），false = 改造前曲线。
   * 仅作受控实验对照（`?atmos=legacy` / `sky.refined = false`），默认路径不受影响。
   */
  get refined(): boolean {
    return this.calendar.refined;
  }
  set refined(v: boolean) {
    this.calendar.refined = v;
  }
  /** 太阳方向光强度基值（未乘天气因子）：诊断据此反推两套光照通道的天气因子是否一致 */
  sunIntensityBase = 1;
  /** 区块天空光基值（未乘天气因子）：与实体光同源，低太阳高度时一起压暗 */
  lightBase = 1;
  /**
   * 本帧实体光实际乘的天气变暗因子。
   * 区块光（chunks.lightUniform）与实体光必须乘同一个数：天气快照每帧写入，
   * 但 Sky.update 读的是上一帧那份，两边各取一份会在天气切换那一帧差出一大截
   * （表现为「地块暗、实体亮」）。区块光侧改乘这个值，两条通道即严格同源。
   */
  weatherFactorUsed = 1;
  /** 太阳高度光强 0~1（正午 1、地平线 0）：云层染色与光比共用 */
  get sunHeight(): number {
    return this.calendar.sunHeight;
  }

  /** 累计游戏日（从 0 开始）；季节 / 天气历法由此推导 */
  get dayCount(): number {
    return this.calendar.dayCount;
  }

  /** 读档回填时刻与累计天数，保证季节 / 月相与存档一致 */
  setTime(dayTime: number, dayCount: number): void {
    this.calendar.setTime(dayTime, dayCount);
  }

  /** 即时切换云层显示（不必等下一帧 update） */
  setCloudsEnabled(v: boolean): void {
    this.showClouds = v;
    this.clouds.visible = v && this.sub < 0.99;
  }

  private dome: THREE.Mesh;
  private domeMat: THREE.Material;
  /** GLSL 与 TSL 两条轨道共用同一份 uniform 对象，update() 只写这一处 */
  private readonly domeUniforms: SkyDomeUniforms;
  private sun: THREE.Mesh;
  private moon: THREE.Mesh;
  private stars: THREE.Points;
  private starMat: THREE.PointsMaterial;
  /** 第二层星点：与 stars 用不同相位闪烁，避免整片星空同步明灭 */
  private starsB: THREE.Points;
  private starMatB: THREE.PointsMaterial;
  /** 原版 8 相月贴图，按累计游戏天数循环 */
  private moonTextures: THREE.CanvasTexture[] = [];
  private clouds: THREE.Mesh;
  /** 云块网格以世界格为锚点，玩家移动 / 云漂移过大时整体重建（接缝按世界格对齐） */
  private cloudCell = 12;
  private cloudSize = 48;
  private cloudOriginX = 0;
  private cloudOriginZ = 0;
  private cloudDrift = 0;
  private readonly cloudNoise = new Noise(777);
  readonly sunLight: THREE.DirectionalLight;
  /** 夜间月光：与太阳反向的冷色方向光，夜里提供立体感（白天强度为 0） */
  readonly moonLight: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  /** 当前太阳颜色（日出/日落偏暖），区块 shader 用它给天空光染色 */
  readonly sunTint = new THREE.Color(0xffffff);
  /** 天空代表色（地平线为主、混入天顶，已乘天气变暗因子）：水面伪环境反射用 */
  readonly skyColor = new THREE.Color(0xc4ddff);
  private fog: THREE.Fog;
  private group = new THREE.Group();
  private emitAcc = 0;
  /** 目标状态：相机是否没入水中（由 main 每帧写入） */
  private submerged = false;
  /** 平滑后的水下强度 0~1，避免入水瞬间雾与天穹硬切 */
  private sub = 0;

  private cDayTop = new THREE.Color(0x5f9dff);
  private cDayHorizon = new THREE.Color(0xc4ddff);
  private cNightTop = new THREE.Color(0x0a1030);
  private cNightHorizon = new THREE.Color(0x1b2547);
  private cDusk = new THREE.Color(0xf0a765);
  private tmpTop = new THREE.Color();
  private tmpHorizon = new THREE.Color();
  private tmpSun = new THREE.Color();
  private tmpTint = new THREE.Color(0xffffff);
  /** 每帧复用的临时对象：update() 不再分配 Vector3 / Color */
  private tmpSunDir = new THREE.Vector3();
  private cDuskTop = new THREE.Color(0x4a5a8a);
  private cSunset = new THREE.Color(0xf59a55);
  private cWhite = new THREE.Color(0xffffff);
  private cWarm = new THREE.Color(0xffb066);
  private cUnderFog = new THREE.Color(UNDERWATER_FOG);
  /** 夜色云层染色：与月光同色，避免灰云块浮在蓝夜空上 */
  private cMoonTint = new THREE.Color(MOON_TINT);
  private cUnderDeep = new THREE.Color(UNDERWATER_FOG_DEEP);

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private getRenderDistance: () => number,
    private events: EventService,
    isMobile: boolean,
  ) {
    // 天穹
    const domeUniforms: SkyDomeUniforms = {
      uTop: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(0xfff2c0) },
      uDaylight: { value: 1 },
      uWater: { value: new THREE.Color(UNDERWATER_SKY) },
      uSub: { value: 0 },
      uRainbow: { value: 0 },
    };
    this.domeUniforms = domeUniforms;
    // 实验轨道（WEBGPU=1）：注册处提供 TSL 节点材质；默认轨道恒为原 GLSL ShaderMaterial
    const domeNode = getMaterialFactories()?.createDomeMaterial(domeUniforms) as THREE.Material | undefined;
    this.domeMat =
      domeNode ??
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: domeUniforms,
        vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
        fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir;
        uniform vec3 uSunColor; uniform float uDaylight;
        uniform vec3 uWater; uniform float uSub;
        // 天穹是裸 ShaderMaterial，不会自动走 <colorspace_fragment>：
        // 不手动编码时颜色仍是线性值，会明显偏暗偏艳，并和已编码的雾 / 地形出现地平线色差
        vec3 encodeSRGB(vec3 c) {
          c = max(c, vec3(0.0));
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        uniform float uRainbow;
        void main() {
          vec3 dir = normalize(vDir);
          float h = clamp(dir.y, 0.0, 1.0);
          // smootherstep 曲线：比 pow(h, 0.58) 更连续，地平线附近保留更多雾色衔接
          float t = h * h * h * (h * (h * 6.0 - 15.0) + 10.0);
          // 天顶色上提：只按 smootherstep 走时，视平线以上 30° 仍被地平线色主导，
          // 白天容易发白、黄昏整片糊成一块暖色，看不到天空层次
          vec3 col = mix(uHorizon, uTop, pow(t, 0.68) * 0.96 + h * 0.04);
          vec3 sd = normalize(uSunDir);
          float d = max(dot(dir, sd), 0.0);
          float vis = smoothstep(-0.12, 0.05, sd.y);
          col += uSunColor * pow(d, 90.0) * 0.5 * vis;
          col += uSunColor * pow(d, 8.0) * 0.14 * vis;
          // 地平线霞光带：把日出/日落的暖色压向贴近地平线的窄带，并与太阳方位对齐
          vec2 hz = dir.xz; vec2 sh = sd.xz;
          float hl = length(hz) * length(sh);
          if (hl > 1e-4) {
            float az = max(dot(hz, sh) / hl, 0.0);
            float band = exp(-abs(dir.y) * 7.0);
            col += uSunColor * pow(az, 4.0) * band * 0.11 * vis * (1.0 - uDaylight * 0.55);
          }
          float md = max(dot(dir, -sd), 0.0);
          col += vec3(0.7, 0.8, 1.0) * pow(md, 120.0) * 0.22 * (1.0 - uDaylight);
          // 雨后彩虹：以反日点为中心 40.5°~42.5° 弧（内紫蓝 → 外红），只在地平线以上可见
          if (uRainbow > 0.001 && dir.y > 0.0) {
            float ang = degrees(acos(clamp(dot(dir, -sd), -1.0, 1.0)));
            float rbT = clamp((ang - 40.5) / 2.0, 0.0, 1.0);
            float rbBand = smoothstep(40.3, 40.9, ang) * (1.0 - smoothstep(42.1, 42.7, ang));
            vec3 rb = mix(vec3(0.55, 0.42, 1.0), vec3(0.35, 0.85, 0.95), smoothstep(0.0, 0.25, rbT));
            rb = mix(rb, vec3(0.5, 0.95, 0.45), smoothstep(0.2, 0.45, rbT));
            rb = mix(rb, vec3(1.0, 0.92, 0.4), smoothstep(0.4, 0.65, rbT));
            rb = mix(rb, vec3(1.0, 0.52, 0.3), smoothstep(0.6, 0.85, rbT));
            rb = mix(rb, vec3(0.95, 0.25, 0.22), smoothstep(0.82, 1.0, rbT));
            col += rb * rbBand * uRainbow * 0.42 * smoothstep(0.0, 0.12, dir.y);
          }
          col = mix(col, uWater, uSub);
          // 8bit 输出下的蓝噪声式抖动（在编码后的显示域抖动），消除大面积天穹渐变的色带
          float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          gl_FragColor = vec4(encodeSRGB(col) + (n - 0.5) / 255.0, 1.0);
        }`,
      });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(460, 32, 16), this.domeMat);
    this.dome.renderOrder = -10;
    this.group.add(this.dome);

    // 太阳 / 月亮（原版风格的方形贴图）
    this.sun = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 30),
      new THREE.MeshBasicMaterial({ map: makeSunTexture(), transparent: true, fog: false, depthWrite: false }),
    );
    this.sun.renderOrder = -8;
    this.moonTextures = Array.from({ length: 8 }, (_, i) => makeMoonTexture(i));
    this.moon = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({ map: this.moonTextures[0], transparent: true, fog: false, depthWrite: false }),
    );
    this.moon.renderOrder = -8;
    this.group.add(this.sun, this.moon);

    // 星空
    const rng = mulberry32(20261113);
    const starPosA: number[] = [];
    const starPosB: number[] = [];
    const starCount = isMobile ? 450 : 750;
    for (let i = 0; i < starCount; i++) {
      const az = rng() * Math.PI * 2;
      const el = Math.asin(rng() * 0.98);
      const r = 430;
      (i % 2 === 0 ? starPosA : starPosB).push(
        Math.cos(az) * Math.cos(el) * r,
        Math.sin(el) * r,
        Math.sin(az) * Math.cos(el) * r,
      );
    }
    const makeStarLayer = (pos: number[], size: number) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        color: 0xdde6ff,
        size,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0,
        fog: false,
        depthWrite: false,
      });
      const pts = new THREE.Points(geo, mat);
      pts.renderOrder = -9;
      return { pts, mat };
    };
    const layerA = makeStarLayer(starPosA, 2.2);
    const layerB = makeStarLayer(starPosB, 1.6);
    this.stars = layerA.pts;
    this.starMat = layerA.mat;
    this.starsB = layerB.pts;
    this.starMatB = layerB.mat;
    this.group.add(this.stars, this.starsB);

    // 体素云
    this.cloudSize = isMobile ? 36 : 48;
    this.clouds = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        // depthWrite: 云块自身的前脸遮住后方的侧面/顶面，消除“华夫格”状多层叠加，
        // 云因此读成有厚度的体素板；云位于世界最高层之上，不影响任何地形通道的深度关系
        color: 0xffffff,
        vertexColors: true,
        transparent: true,
        opacity: 0.82,
        fog: false,
        depthWrite: true,
      }),
    );
    this.clouds.renderOrder = -5;
    this.group.add(this.clouds);
    this.rebuildClouds(0, 0);
    scene.add(this.group);

    // 雾
    this.fog = new THREE.Fog(0xc4ddff, 60, 140);
    scene.fog = this.fog;

    // 实体光照
    this.sunLight = new THREE.DirectionalLight(0xffffff, 1);
    this.moonLight = new THREE.DirectionalLight(MOON_TINT, 0);
    this.hemi = new THREE.HemisphereLight(0xbfd9ff, 0x8a7f6a, 0.6);
    scene.add(this.sunLight, this.sunLight.target, this.moonLight, this.moonLight.target, this.hemi);
  }

  /**
   * 重建云层几何。格坐标为世界坐标（gx, gz），因此玩家移动 / 云漂移触发重建时，
   * 重叠区域的云块完全一致，不会出现旧实现每 96 格整体跳变的问题；
   * 同时 cloudDrift 只改变位置、不改变格划分，长时间挂机云也不会漂出可视范围。
   */
  private rebuildClouds(centerX: number, centerZ: number): void {
    const cell = this.cloudCell;
    const n = this.cloudSize;
    const originX = Math.round(centerX / cell) * cell;
    const originZ = Math.round(centerZ / cell) * cell;
    this.cloudOriginX = originX;
    this.cloudOriginZ = originZ;
    const gx0 = originX / cell - n / 2;
    const gz0 = originZ / cell - n / 2;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const y = 80;
    const thick = 2.6;
    // 逐面烘焙明暗（顶亮 / 底暗 / 侧面区分 x、z 轴），让方块云读成有厚度的体素而非白色纸片
    const shade = [1, 0.62, 0.74, 0.86, 0.7, 0.8];
    const addBox = (x0: number, z0: number) => {
      const x1 = x0 + cell,
        z1 = z0 + cell,
        y0 = y,
        y1 = y + thick;
      const faces = [
        [
          [x0, y1, z0],
          [x0, y1, z1],
          [x1, y1, z1],
          [x1, y1, z0],
        ],
        [
          [x0, y0, z0],
          [x1, y0, z0],
          [x1, y0, z1],
          [x0, y0, z1],
        ],
        [
          [x0, y0, z0],
          [x0, y0, z1],
          [x0, y1, z1],
          [x0, y1, z0],
        ],
        [
          [x1, y0, z0],
          [x1, y1, z0],
          [x1, y1, z1],
          [x1, y0, z1],
        ],
        [
          [x0, y0, z0],
          [x1, y0, z0],
          [x1, y1, z0],
          [x0, y1, z0],
        ],
        [
          [x0, y0, z1],
          [x0, y1, z1],
          [x1, y1, z1],
          [x1, y0, z1],
        ],
      ];
      for (let f = 0; f < faces.length; f++) {
        const base = pos.length / 3;
        for (const v of faces[f]) {
          pos.push(v[0], v[1], v[2]);
          const s = shade[f];
          col.push(s, s, s);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    };
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const gx = gx0 + i;
        const gz = gz0 + j;
        const v = this.cloudNoise.fbm2(gx / 7.5, gz / 7.5, 3);
        if (v > 0.22) addBox(gx * cell - originX, gz * cell - originZ);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    this.clouds.geometry.dispose();
    this.clouds.geometry = geo;
  }

  /** 由外部（main 的 ui 系统）每帧写入：相机没入水中时切换水下大气表现 */
  setUnderwater(v: boolean) {
    this.submerged = v;
  }

  /** 太阳方向（单位向量） */
  sunDirection(out: THREE.Vector3): THREE.Vector3 {
    const d = this.calendar.sunDirection;
    return out.set(d.x, d.y, d.z);
  }

  timeString(): string {
    const total = this.dayTime * 24 * 60;
    const h = Math.floor(total / 60) % 24;
    const m = Math.floor(total % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /** 供视觉回归断言使用的只读快照（不依赖私有字段名） */
  visualState() {
    return {
      moonPhases: this.moonTextures.length,
      moonPhase: Math.floor(this.calendar.elapsed / this.dayLength) % 8,
      starLayers: 2,
      starOpacity: [this.starMat.opacity, this.starMatB.opacity],
      sunScale: this.sun.scale.x,
      moonScale: this.moon.scale.x,
      cloudOpacity: (this.clouds.material as THREE.MeshBasicMaterial).opacity,
      fogNear: this.fog.near,
      fogFar: this.fog.far,
      fogColor: this.fog.color.getHex(),
      daylight: this.daylight,
      /** 大气模型版本（refined / legacy）：受控实验与回归断言据此区分路径 */
      atmosphere: this.refined ? 'refined' : 'legacy',
      skyTop: this.tmpTop.getHex(),
      skyHorizon: this.tmpHorizon.getHex(),
      sunTint: this.sunTint.getHex(),
      sunIntensityBase: this.sunIntensityBase,
      sunHeight: this.sunHeight,
      lightBase: this.lightBase,
      moonIntensity: this.moonLight.intensity,
      hemiIntensity: this.hemi.intensity,
      weatherKind: this.weather?.kind ?? 'clear',
      weatherDarkness: this.weather ? weatherFactor(this.weather.kind, this.weather.flash) : 1,
      weatherFlash: this.weather?.flash ?? 0,
      rainbow: this.domeUniforms.uRainbow.value as number,
    };
  }

  update(dt: number, _elapsed = 0) {
    // 历法推进（纯逻辑，headless 服务端同一条时间线）：昼夜 / 光照强度唯一真源
    this.calendar.update(dt);
    const elapsed = this.calendar.elapsed;
    // 昼夜冻结只停时间推进；云漂移 / 星空闪烁用连续相位，不受影响，
    // 这样关闭循环后太阳定格但天空仍有微动，符合原版观感且回档不跳变。
    const sunDir = this.sunDirection(this.tmpSunDir);
    const elev = this.calendar.sunElev;
    const dusk = clamp(1 - Math.abs(elev) / 0.32, 0, 1);
    // 水下强度：指数趋近目标值，约 0.2s 完成过渡，避免入/出水瞬间硬切
    const subTarget = this.submerged ? 1 : 0;
    this.sub += (subTarget - this.sub) * Math.min(1, dt * 8);
    if (Math.abs(this.sub - subTarget) < 0.005) this.sub = subTarget;
    const sub = this.sub;
    // 天气变暗因子：方块光（main.ts 的 lightUniform）与本处实体光 / 云雾
    // 必须乘同一个纯函数结果，否则会出现"地块暗、实体亮"。
    const wf = this.weather ? weatherFactor(this.weather.kind, this.weather.flash) : 1;
    // 记住这一帧实际乘的因子：区块光侧要乘同一个数（见 weatherFactorUsed 注释）
    this.weatherFactorUsed = wf;

    // ---- 调色：refined 走关键帧大气模型；legacy 保留改造前的两条插值曲线（受控实验对照）----
    if (this.refined) {
      const dawn = dawnWeight(this.dayTime);
      const sky = skyColors(elev, dawn);
      this.tmpTop.setHex(sky.top);
      this.tmpHorizon.setHex(sky.horizon);
      this.tmpSun.setHex(sunTintHex(elev, dawn));
    } else {
      this.tmpTop.copy(this.cNightTop).lerp(this.cDayTop, this.daylight);
      this.tmpHorizon.copy(this.cNightHorizon).lerp(this.cDayHorizon, this.daylight);
      this.tmpHorizon.lerp(this.cDusk, dusk * 0.42);
      this.tmpTop.lerp(this.cDuskTop, dusk * 0.18);
      this.tmpSun.set(0xfff2c0).lerp(this.cSunset, dusk);
    }

    const u = this.domeUniforms;
    (u.uTop.value as THREE.Color).copy(this.tmpTop);
    (u.uHorizon.value as THREE.Color).copy(this.tmpHorizon);
    (u.uSunDir.value as THREE.Vector3).copy(sunDir);
    u.uDaylight.value = this.daylight;
    u.uSub.value = sub * 0.85;
    u.uRainbow.value = this.atmosphere ? rainbowAt(this.atmosphere) : 0;
    this.tmpSun.set(0xfff2c0).lerp(this.cSunset, dusk);
    (u.uSunColor.value as THREE.Color).copy(this.tmpSun);
    this.sunTint.copy(this.tmpSun);
    // 水面反射取「地平线为主、混入天顶」的代表色；与天穹 shader 共用同一份天气因子
    this.skyColor.copy(this.tmpHorizon).lerp(this.tmpTop, 0.45).multiplyScalar(wf);

    // 跟随相机
    this.group.position.copy(this.camera.position);
    this.sun.position.copy(sunDir).multiplyScalar(400);
    this.sun.lookAt(this.group.position);
    this.moon.position.copy(sunDir).multiplyScalar(-400);
    this.moon.lookAt(this.group.position);
    // 地平线附近的大气折射感：日月略放大，太阳染暖、月亮压暗
    const horizonGlow = 1 - smoothstep(0, 0.38, Math.abs(elev));
    this.sun.scale.setScalar(1 + horizonGlow * 0.45);
    this.moon.scale.setScalar(1 + horizonGlow * 0.3);
    (this.sun.material as THREE.MeshBasicMaterial).color.set(0xffffff).lerp(this.cSunset, horizonGlow * 0.65);
    (this.moon.material as THREE.MeshBasicMaterial).color.set(0xffffff).lerp(this.cDuskTop, horizonGlow * 0.45);
    // 月相：累计游戏天数每过一天推进一相，8 相循环（满月 → 新月 → 满月）
    const phase = Math.floor(elapsed / this.dayLength) % 8;
    const moonMat = this.moon.material as THREE.MeshBasicMaterial;
    if (moonMat.map !== this.moonTextures[phase]) {
      moonMat.map = this.moonTextures[phase];
      moonMat.needsUpdate = true;
    }
    // 两组星以不同相位缓慢闪烁；用 pow 门控，黄昏余晖尚在时不提前冒出
    const starVis = starVisibility(this.daylight);
    this.starMat.opacity = starVis * (0.84 + 0.16 * Math.sin(elapsed * 1.7));
    this.starMatB.opacity = starVis * (0.84 + 0.16 * Math.sin(elapsed * 2.3 + 1.9));
    this.stars.rotation.y = elapsed * 0.004;
    this.starsB.rotation.y = elapsed * 0.004 + 0.35;

    // 云漂移：以世界格为锚点重建，移动/漂移超过 1/4 网格宽度才重建，接缝连续
    // 关闭云层时跳过重建（省 CPU），但不改 cloudDrift 相位——重新开启时云位置连续
    const cam = this.camera.position;
    this.cloudDrift = elapsed * 0.55;
    const patchRadius = (this.cloudSize * this.cloudCell) / 4;
    if (
      this.showClouds &&
      (Math.abs(cam.x - (this.cloudOriginX + this.cloudDrift)) > patchRadius ||
        Math.abs(cam.z - this.cloudOriginZ) > patchRadius)
    ) {
      this.rebuildClouds(cam.x - this.cloudDrift, cam.z);
    }
    this.clouds.position.set(
      this.cloudOriginX - this.group.position.x + this.cloudDrift,
      -this.group.position.y,
      this.cloudOriginZ - this.group.position.z,
    );
    const cloudMat = this.clouds.material as THREE.MeshBasicMaterial;
    // 云层跟随太阳高度：正午偏纯白、低太阳染成暖奶油色、夜里压暗偏冷
    // （原先只看 daylight，黄昏时太阳已贴地平线，云却仍是刺眼纯白，像剪纸贴在橙色天上）
    const s = this.refined ? this.sunHeight : this.daylight;
    cloudMat.color.copy(this.tmpHorizon).lerp(this.cWhite, 0.35 + 0.45 * s);
    cloudMat.color.lerp(this.tmpSun, (1 - s) * 0.6);
    // 入夜后向月光冷色靠拢，灰云不会像补丁一样浮在深蓝夜空上
    cloudMat.color.lerp(this.cMoonTint, clamp((0.2 - s) / 0.2, 0, 1) * 0.5);
    cloudMat.color.multiplyScalar((0.28 + 0.72 * s) * wf);
    cloudMat.opacity = (0.18 + 0.7 * s) * (1 - sub * 0.9);
    this.clouds.visible = this.showClouds && sub < 0.99;

    // 雾：水下切换为近距蓝雾；世界亮度由区块 shader 的天空光 / 方块光分别处理。
    // 大气雾（天气雾 / 晨雾 / 群系雾色）来自 Atmosphere 纯函数，仅在非水下基线之上叠加；
    // 关闭「天气与季节」或未接入 Atmosphere 时严格回到旧基线（R*0.42 / R*0.92）。
    const R = this.getRenderDistance() * 16;
    const atmoFog = this.atmosphere ? fogAt(this.atmosphere, R) : null;
    const baseNear = atmoFog ? atmoFog.near : R * 0.42;
    const baseFar = atmoFog ? atmoFog.far : R * 0.92;
    this.fog.color.copy(this.tmpHorizon);
    if (atmoFog && atmoFog.tintAmount > 0.001 && sub < 0.999) {
      this.tmpTint.setHex(atmoFog.tintColor);
      this.fog.color.lerp(this.tmpTint, atmoFog.tintAmount * (1 - sub));
    }
    this.fog.color.lerp(this.cUnderFog, sub);
    this.fog.color.lerp(this.tmpSun, dusk * 0.045 * (1 - sub));
    this.fog.color.multiplyScalar(lerp(wf, 1, sub));
    if (this.refined) {
      // 能见度：降水压短、高海拔拉长；入水切近距蓝雾。雾色仍取地平线色，和天穹衔接
      const mist = this.weather
        ? weatherMist(this.weather.form, this.weather.intensity, this.weather.kind === 'thunder')
        : 0;
      const range = fogRange({
        renderDistance: R,
        altitude: altitudeFactor(cam.y, SEA_LEVEL),
        mist,
        underwater: sub,
      });
      this.fog.near = range.near;
      this.fog.far = range.far;
    } else {
      // 远景更早雾化，海面与天穹之间不再硬切
      this.fog.near = lerp(baseNear, 2, sub);
      this.fog.far = lerp(baseFar, R * 0.42, sub);
    }
    // A5 深度雾：越深越暗越蓝、雾越浓。画面只有唯一质量，恒定生效（无低档回退）。
    if (sub > 0.001) {
      const depth = Math.max(0, SEA_LEVEL - cam.y);
      const dF = clamp(depth / 28, 0, 1) * sub;
      this.fog.color.lerp(this.cUnderDeep, dF * 0.55);
      this.fog.near = Math.max(0.6, this.fog.near - 1.1 * dF);
      this.fog.far = Math.max(this.fog.near + 4, this.fog.far - R * 0.28 * dF);
    }

    // 实体光照
    const plan = this.refined ? lightPlan(this.daylight, this.sunHeight) : null;
    this.sunIntensityBase = plan ? plan.sun : 0.18 + this.daylight;
    this.lightBase = this.refined ? skyLightBase(this.daylight, this.sunHeight) : 0.16 + 0.84 * this.daylight;
    this.sunLight.position.copy(cam).addScaledVector(sunDir, 120);
    this.sunLight.target.position.copy(cam);
    this.sunLight.intensity = this.sunIntensityBase * wf;
    // 半球光取天顶与地平线的混合色：黎明 / 黄昏是暖色天光，否则阴影会被冷色天顶压成死黑剪影
    this.hemi.color.copy(this.tmpTop).lerp(this.tmpHorizon, 0.55).lerp(this.cWhite, 0.25);
    if (plan) {
      // 月光与太阳反向：白天强度收敛到 0，入夜后接替太阳给世界打光（冷色、弱于日照）
      this.sunLight.color.copy(this.tmpSun);
      this.moonLight.position.copy(cam).addScaledVector(sunDir, -120);
      this.moonLight.target.position.copy(cam);
      this.moonLight.intensity = plan.moon * wf;
      this.moonLight.color.setHex(MOON_TINT);
      this.hemi.intensity = plan.hemi * wf;
      this.hemi.groundColor.setHex(plan.hemiGround);
    } else {
      this.sunLight.color.set(0xffffff).lerp(this.cWarm, dusk * 0.5);
      this.moonLight.intensity = 0;
      this.hemi.intensity = (0.32 + this.daylight * 0.5) * wf;
      this.hemi.groundColor.setHex(0x8a7f6a);
    }

    this.emitAcc += dt;
    if (this.emitAcc > 0.5) {
      this.emitAcc = 0;
      this.events.emit('time:change', { dayTime: this.dayTime, daylight: this.daylight });
    }
  }
}

function makeSunTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fdf6c3';
  ctx.fillRect(0, 0, 16, 16);
  ctx.fillStyle = '#fffbe0';
  ctx.fillRect(2, 2, 12, 12);
  ctx.fillStyle = '#f5e9a8';
  for (const [x, y] of [
    [0, 0],
    [15, 0],
    [0, 15],
    [15, 15],
  ])
    ctx.clearRect(x, y, 1, 1);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeMoonTexture(phase = 0): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const ctx = c.getContext('2d')!;
  const p = ((phase % 8) + 8) % 8;
  // 像素化月盘（半径约 7），逐格判定是否在圆内
  const disc: boolean[][] = [];
  for (let y = 0; y < 16; y++) {
    disc[y] = [];
    for (let x = 0; x < 16; x++) {
      const dx = x - 7.5,
        dy = y - 7.5;
      disc[y][x] = dx * dx + dy * dy <= 50;
    }
  }
  // 8 相：0 满月 → 4 新月 → 7 复圆；前四相阴影自右向左推进，后三相自左向右退去
  const shadowCols = [0, 3, 6, 10, 16, 10, 6, 3][p];
  const fromRight = p <= 4;
  const isShaded = (x: number) => (fromRight ? x >= 16 - shadowCols : x < shadowCols);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if (!disc[y][x]) continue;
      ctx.fillStyle = isShaded(x) ? '#454c58' : '#e6ebf2';
      ctx.fillRect(x, y, 1, 1);
    }
  }
  // 亮面陨石坑与左上高光（只画在月盘内的亮面）
  ctx.fillStyle = '#c3cbd6';
  for (const [cx, cy, size] of [
    [3, 4, 3],
    [9, 2, 2],
    [10, 9, 3],
    [5, 11, 2],
    [12, 5, 2],
  ]) {
    for (let y = cy; y < cy + size; y++) {
      for (let x = cx; x < cx + size; x++) {
        if (disc[y]?.[x] && !isShaded(x)) ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  ctx.fillStyle = '#f6f8fb';
  for (let y = 2; y < 5; y++) {
    for (let x = 2; x < 6; x++) {
      if (disc[y][x] && !isShaded(x)) ctx.fillRect(x, y, 1, 1);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
