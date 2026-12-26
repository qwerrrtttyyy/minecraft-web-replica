// biome-ignore-all lint/suspicious/noExplicitAny: 节点管线由实验构建注入，注册处用宽松类型隔离轨道
/**
 * 后处理节点管线注册处（WebGPU 技术更新 · 阶段 2 第一步）。
 *
 * 与阶段 1 的 `materialBackend.ts` 同一套「唯一注册处」模式：启动决策选中 WebGPU 后
 * 由 `rendererFactory` 调 `installWebGPUPostFxBackend()` 注册工厂；默认 WebGL 构建下
 * 工厂为 null，`PostFX` 的构造与逐帧行为逐位不变。
 *
 * 同时把「mood → 帧参数」的公式收敛成纯函数 `computePostFxFrame`，WebGL composer 分支
 * 与 TSL 节点分支共用同一真源，避免两处调色口径漂移（test:post-fx-logic 守卫）。
 *
 * 纯数据模块，不 import three / three/webgpu，可在 Node / Vitest 直接测。
 */

import type { PostFxPreset } from '../core/options';

/** 平滑后的 mood 快照（与 PostFX.getMood() 同形状） */
export interface SmoothedMood {
  daylight: number;
  darkness: number;
  flash: number;
  lowSun: number;
}

/** 预设参数快照（与 POST_FX_PRESET_PARAMS 的单档形状一致） */
export interface FramePresetParams {
  saturation: number;
  contrast: number;
  vignette: number;
}

/** 一帧后处理参数：WebGL uniform 与 TSL uniform 的唯一真源 */
export interface PostFxFrameParams {
  saturation: number;
  contrast: number;
  tintR: number;
  tintG: number;
  tintB: number;
  vignette: number;
  underwater: number;
  time: number;
  /** 电影级增强强度（切档淡入淡出后的值） */
  intensity: number;
  sunUvX: number;
  sunUvY: number;
  sunVis: number;
  daylight: number;
  warmth: number;
  flash: number;
  /** 昼夜自适应泛光系数，节点管线在 0.170 无 bloom 节点时仅用于诊断 */
  bloomDaylight: number;
}

/**
 * 与 WebGL `PostFX.render()` 旧公式逐位等价的参数计算。
 * 抽出来给两条轨道共用；任何改动都会同时影响 WebGL 像素基准与 WebGPU 节点画面。
 */
export function computePostFxFrame(
  mood: SmoothedMood,
  params: FramePresetParams,
  preset: PostFxPreset,
  time: number,
  underwater: number,
  sunUvX: number,
  sunUvY: number,
  sunVis: number,
  cinematicIntensity: number,
): PostFxFrameParams {
  const { daylight, darkness, flash, lowSun } = mood;
  const rich = preset === 'vivid';
  const night = 1 - daylight;
  const storm = Math.min(0.6, Math.max(0, 1 - darkness));
  const saturation = Math.min(
    1.6,
    Math.max(0.5, params.saturation * (1 - 0.18 * night - 0.25 * storm + 0.05 * lowSun + 0.15 * (rich ? flash : 0))),
  );
  let r = 1;
  let g = 1;
  let b = 1;
  if (rich) {
    r += 0.06 * lowSun + 0.02 * flash;
    g += 0.01 * lowSun;
    b += 0.05 * night + 0.02 * flash;
    r -= 0.03 * night;
    b += 0.02 * storm;
    const bright = 1 + flash * 0.6;
    r *= bright;
    g *= bright;
    b *= bright;
  }
  return {
    saturation,
    contrast: params.contrast,
    tintR: r,
    tintG: g,
    tintB: b,
    vignette: params.vignette,
    underwater: rich ? underwater : 0,
    time,
    intensity: cinematicIntensity,
    sunUvX,
    sunUvY,
    sunVis,
    daylight,
    warmth: lowSun,
    flash: rich ? flash : 0,
    bloomDaylight: daylight,
  };
}

/** TSL 节点后处理管线的对外契约（PostFX 只认这个形状） */
export interface PostFxNodePipeline {
  setPreset(preset: PostFxPreset): void;
  setFrame(params: PostFxFrameParams): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  render(dt: number): void;
  dispose(): void;
}

/** 工厂参数用 unknown：默认构建不应认识 WebGPURenderer 类型 */
export type PostFxNodeFactory = (renderer: unknown, scene: unknown, camera: unknown) => PostFxNodePipeline;

let factory: PostFxNodeFactory | null = null;

/** 只有实验构建 + 后端决策选 WebGPU 时才会调用 */
export function setPostFxNodeFactory(next: PostFxNodeFactory | null): void {
  factory = next;
}

export function getPostFxNodeFactory(): PostFxNodeFactory | null {
  return factory;
}

/** 测试隔离用：把注册处恢复为默认 WebGL 状态 */
export function resetPostFxNodeFactory(): void {
  factory = null;
}

/** 供诊断 / F3 判断当前是否走节点后处理 */
export const hasPostFxNodeFactory = (): boolean => factory !== null;
