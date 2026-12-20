/**
 * 大气模型（「光影重塑」）：纯函数，不依赖 three / DOM。
 *
 * 天空、雾、昼夜光比集中在这里，`Sky` 只做「读模型 → 写 uniform / 灯光」。
 * 自变量优先用**太阳高度角**（-1~1）而不是 dayTime：高度角同时决定日出日落、
 * 蓝调时刻与正午，读档 / 摄影定格时刻也不会出现「时刻对、天色不对」。
 *
 * 颜色一律使用 sRGB 十六进制，与 `new THREE.Color(hex)` 同域，便于和既有调色常量逐位对齐。
 */

import { clamp, lerp, smoothstep } from '../core/types';

export type Hex = number;

/** 关键帧：同一高度角上，黎明与黄昏可以取不同暖色（黎明偏粉、黄昏偏橙） */
interface SkyStop {
  /** 太阳高度角（单位向量 y 分量） */
  elev: number;
  /** 天顶色 */
  top: Hex;
  /** 地平线色（黄昏侧） */
  horizon: Hex;
  /** 黎明侧地平线色；缺省时与黄昏相同 */
  dawnHorizon?: Hex;
}

/**
 * 天空调色关键帧。白天两帧与改造前的 `cDayTop / cDayHorizon` 逐位一致，
 * 保证正午观感不漂移；夜间压得更深，交界处新增「蓝调 → 玫瑰 → 金橙」过渡。
 */
const SKY_STOPS: readonly SkyStop[] = [
  { elev: -0.35, top: 0x070c22, horizon: 0x131c38 },
  { elev: -0.16, top: 0x0e1734, horizon: 0x223058 },
  { elev: -0.07, top: 0x27355f, horizon: 0x8a5f74, dawnHorizon: 0x7d6480 },
  { elev: 0.0, top: 0x46567f, horizon: 0xe8995f, dawnHorizon: 0xdf8f9c },
  { elev: 0.09, top: 0x5a7fb8, horizon: 0xeebd93, dawnHorizon: 0xe7b0b4 },
  // 白天两帧：比改造前略深一档。编码修正后旧常量在天穹上会发白，远景雾也偏灰
  { elev: 0.22, top: 0x4f93ff, horizon: 0xb7d4ff },
  { elev: 0.6, top: 0x4f93ff, horizon: 0xb7d4ff },
];

/** 太阳染色关键帧：地平线附近偏暖，正午回到既有 0xfff2c0；深空回到近白，避免给夜间方块光染橙 */
interface SunStop {
  elev: number;
  tint: Hex;
  dawnTint?: Hex;
}

const SUN_STOPS: readonly SunStop[] = [
  { elev: -0.2, tint: 0xffe6c8 },
  { elev: -0.08, tint: 0xff9a5c },
  { elev: 0.0, tint: 0xffb27a, dawnTint: 0xffb0a8 },
  { elev: 0.16, tint: 0xfff2c0 },
  { elev: 0.6, tint: 0xfff2c0 },
];

/** 夜间半球光的地面反照色：冷灰蓝，替代白天暖土色，夜里不再「地面发黄」 */
const NIGHT_GROUND = 0x2a3350;
const DAY_GROUND = 0x8a7f6a;
/** 月光色：冷蓝，与白天暖阳拉开色相，夜间立体感来自方向差而不是单纯提亮 */
export const MOON_TINT: Hex = 0x9db9ff;

const chR = (h: Hex) => (h >> 16) & 0xff;
const chG = (h: Hex) => (h >> 8) & 0xff;
const chB = (h: Hex) => h & 0xff;

/** 按 sRGB 分量线性混合两个十六进制颜色（感知上比线性空间混合更接近原版像素调色） */
export function mixHex(from: Hex, to: Hex, t: number): Hex {
  const k = clamp(t, 0, 1);
  const red = Math.round(lerp(chR(from), chR(to), k));
  const green = Math.round(lerp(chG(from), chG(to), k));
  const blue = Math.round(lerp(chB(from), chB(to), k));
  return (clamp(red, 0, 255) << 16) | (clamp(green, 0, 255) << 8) | clamp(blue, 0, 255);
}

/** 关键帧插值：smoothstep 收头，避免相邻关键帧交界出现硬折线（色带） */
function sampleStops<T extends { elev: number }>(stops: readonly T[], elev: number): [T, T, number] {
  if (elev <= stops[0].elev) return [stops[0], stops[0], 0];
  const last = stops[stops.length - 1];
  if (elev >= last.elev) return [last, last, 0];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const c = stops[i + 1];
    if (elev <= c.elev) {
      const t = (elev - a.elev) / (c.elev - a.elev);
      return [a, c, t * t * (3 - 2 * t)];
    }
  }
  return [last, last, 0];
}

/** 黎明权重：0 = 黄昏侧，1 = 黎明侧（以正午 0.5 为分界，余弦过渡避免跳变） */
export function dawnWeight(dayTime: number): number {
  const t = ((dayTime % 1) + 1) % 1;
  return clamp((1 + Math.cos((t - 0.25) * Math.PI * 2)) / 2, 0, 1);
}

export interface SkyColors {
  top: Hex;
  horizon: Hex;
}

/** 采样天顶 / 地平线颜色 */
export function skyColors(elevation: number, dawn: number): SkyColors {
  const [a, c, t] = sampleStops(SKY_STOPS, elevation);
  const hzA = a.dawnHorizon === undefined ? a.horizon : mixHex(a.horizon, a.dawnHorizon, dawn);
  const hzC = c.dawnHorizon === undefined ? c.horizon : mixHex(c.horizon, c.dawnHorizon, dawn);
  return { top: mixHex(a.top, c.top, t), horizon: mixHex(hzA, hzC, t) };
}

/** 采样太阳染色（水面高光 / 区块天空光共用同一真源） */
export function sunTintHex(elevation: number, dawn: number): Hex {
  const [a, c, t] = sampleStops(SUN_STOPS, elevation);
  const tintA = a.dawnTint === undefined ? a.tint : mixHex(a.tint, a.dawnTint, dawn);
  const tintC = c.dawnTint === undefined ? c.tint : mixHex(c.tint, c.dawnTint, dawn);
  return mixHex(tintA, tintC, t);
}

/**
 * 星空可见度：白昼为 0，暮光结束后快速浮现；电影级档略微提亮。
 * 与原实现同一条曲线，保证夜间星点不因重塑而「突然变暗 / 变亮」。
 */
export function starVisibility(daylight: number, cinematic = 0): number {
  return (1 - clamp(daylight, 0, 1)) ** 2.2 * (0.9 + 0.35 * clamp(cinematic, 0, 1));
}

/** 降水造成的能见度衰减 0~1（雪比雨更糊，雷暴再重一点） */
export function weatherMist(form: 'none' | 'rain' | 'snow', intensity: number, thunder = false): number {
  const k = clamp(intensity, 0, 1);
  if (form === 'none') return 0;
  const base = form === 'snow' ? 1 : 0.85;
  return clamp(k * base + (thunder ? 0.08 : 0), 0, 1);
}

export interface FogRangeInput {
  /** 渲染距离（方块数，不是区块数） */
  renderDistance: number;
  /** 视线高度 0~1（0 = 海平面及以下，1 = 高原 / 雪峰） */
  altitude: number;
  /** 降水雾 0~1 */
  mist: number;
  /** 入水强度 0~1（平滑后） */
  underwater: number;
}

/**
 * 雾区间：远雾跟渲染距离走；降水把能见度压短，高海拔则拉长（山顶看得更远），
 * 入水切到近距蓝雾（与原实现同一终点值）。
 */
export function fogRange(input: FogRangeInput): { near: number; far: number } {
  const R = Math.max(16, input.renderDistance);
  const mist = clamp(input.mist, 0, 1);
  const alt = clamp(input.altitude, 0, 1);
  const sub = clamp(input.underwater, 0, 1);
  const landNear = R * 0.42 * (1 - 0.08 * mist) * (1 + 0.1 * alt);
  const landFar = R * 0.92 * (1 - 0.24 * mist) * (1 + 0.16 * alt);
  const near = lerp(landNear, 2, sub);
  const far = lerp(landFar, R * 0.42, sub);
  return { near, far: Math.max(far, near + 8) };
}

export interface LightPlan {
  /** 太阳方向光强度（**未乘天气因子**；天气因子由 Sky 统一乘，诊断据此反推） */
  sun: number;
  /** 月光方向光强度（未乘天气因子） */
  moon: number;
  /** 半球光强度（未乘天气因子） */
  hemi: number;
  /** 半球光地面反照色 */
  hemiGround: Hex;
}

/**
 * 太阳高度对可见光强的贡献：正午 1、地平线 0、日落后 0。
 * 只用 `daylight` 做光比会在地平线附近仍保持「正午亮度」，天空已经变色而地面没暗，
 * 观感像贴了一层滤镜——这里用太阳高度单独压一条曲线，让暖光真正落在世界上。
 */
export function sunHeightFactor(elevation: number): number {
  return smoothstep(-0.02, 0.4, elevation);
}

/**
 * 昼夜光比：夜里太阳光退到环境底噪，改由冷色月光提供方向性。
 * 返回的是**未乘天气因子**的基值，天气因子由 Sky 统一乘一次（诊断据此反推一致性）。
 * `sunHeight` 缺省等于 `daylight`，便于不关心太阳高度曲线的调用方保持旧行为。
 */
export function lightPlan(daylight: number, sunHeight = daylight): LightPlan {
  const d = clamp(daylight, 0, 1);
  const s = clamp(sunHeight, 0, 1);
  // 月光在太阳贴近地平线时淡入（daylight 0.30 → 0.04），深夜满强度
  const moonGate = clamp((0.3 - d) / 0.26, 0, 1);
  return {
    sun: 0.1 + 0.98 * s,
    moon: 0.36 * moonGate * moonGate * (3 - 2 * moonGate),
    // 半球光主要来自天穹亮度，受太阳高度影响但衰减更缓：黎明 / 黄昏保留柔和环境光
    hemi: 0.3 + 0.5 * (0.5 * d + 0.5 * s),
    hemiGround: mixHex(NIGHT_GROUND, DAY_GROUND, clamp(0.5 * d + 0.5 * s, 0, 1)),
  };
}

/**
 * 区块天空光基值（未乘天气因子）：跟**天穹亮度**（daylight）走，
 * 只对低太阳做温和惩罚，避免黎明把世界压成剪影（区块没有方向光，压太狠会一片死黑）。
 */
export function skyLightBase(daylight: number, sunHeight: number): number {
  const d = clamp(daylight, 0, 1);
  const s = clamp(sunHeight, 0, 1);
  return 0.16 + 0.84 * d * (0.45 + 0.55 * s);
}

/** 视线高度归一（0 = 海平面及以下，1 = 约 120 格高） */
export function altitudeFactor(eyeY: number, seaLevel: number): number {
  return clamp((eyeY - seaLevel) / 120, 0, 1);
}
