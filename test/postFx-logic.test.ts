/**
 * 后处理（流光）纯逻辑回归：不触碰 WebGL / Chromium，只验证预设参数与 mood 平滑。
 */

import type { Camera, Scene, WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import type { PostFxMood } from '../src/gfx/postFx';
import { POST_FX_PRESET_PARAMS, PostFX } from '../src/gfx/postFx';

const fake = {};

function mood(daylight: number, darkness: number, flash: number): PostFxMood {
  return { daylight, weatherDarkness: darkness, flash };
}

describe('POST_FX_PRESET_PARAMS', () => {
  it('vanilla 无泛光，vivid 有泛光', () => {
    expect(POST_FX_PRESET_PARAMS.vanilla.bloomStrength).toBe(0);
    expect(POST_FX_PRESET_PARAMS.vivid.bloomStrength).toBeGreaterThan(0);
    expect(POST_FX_PRESET_PARAMS.vivid.bloomThreshold).toBeLessThan(POST_FX_PRESET_PARAMS.vanilla.bloomThreshold);
  });
  it('档位恰好三档，无独立 cinematic（焕然视效已并入 vivid）', () => {
    expect(Object.keys(POST_FX_PRESET_PARAMS).sort()).toEqual(['vanilla', 'vivid']);
    expect('cinematic' in POST_FX_PRESET_PARAMS).toBe(false);
  });
  it('vivid 已合并电影级增强：辉光 / 对比强于 vanilla', () => {
    expect(POST_FX_PRESET_PARAMS.vivid.bloomStrength).toBeGreaterThan(POST_FX_PRESET_PARAMS.vanilla.bloomStrength);
    expect(POST_FX_PRESET_PARAMS.vivid.contrast).toBeGreaterThan(POST_FX_PRESET_PARAMS.vanilla.contrast);
  });
  it('所有参数处于合理区间', () => {
    for (const p of Object.values(POST_FX_PRESET_PARAMS)) {
      expect(p.saturation).toBeGreaterThan(0);
      expect(p.saturation).toBeLessThan(2);
      expect(p.contrast).toBeGreaterThan(0);
      expect(p.contrast).toBeLessThan(2);
      expect(p.vignette).toBeGreaterThanOrEqual(0);
      expect(p.vignette).toBeLessThanOrEqual(1);
      expect(p.bloomStrength).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('PostFX mood smoothing', () => {
  function activeFx() {
    const fx = new PostFX(fake as unknown as WebGLRenderer, fake as unknown as Scene, fake as unknown as Camera);
    fx.active = true; // 未进入 composer 时 PostFX 静默忽略 mood
    return fx;
  }
  it('首次调用 snap 到目标，夜局开局即呈夜色，不先闪白', () => {
    const fx = activeFx();
    fx.setMood(mood(0, 0.2, 0), 1 / 60);
    const m = fx.getMood();
    expect(m.daylight).toBe(0);
    expect(m.darkness).toBe(0.2);
    expect(m.flash).toBe(0);
  });
  it('后续调用按 dt 逐步平滑，不越界', () => {
    const fx = activeFx();
    fx.setMood(mood(0, 0.2, 0), 1 / 60);
    fx.setMood(mood(1, 1, 0), 1 / 60);
    const m1 = fx.getMood();
    expect(m1.daylight).toBeGreaterThan(0);
    expect(m1.daylight).toBeLessThan(1);
    expect(m1.darkness).toBeGreaterThan(0.2);
    expect(m1.darkness).toBeLessThan(1);
    // 再多次平滑后收敛
    for (let i = 0; i < 200; i++) fx.setMood(mood(1, 1, 0), 1 / 60);
    const m2 = fx.getMood();
    expect(m2.daylight).toBeCloseTo(1, 1);
    expect(m2.darkness).toBeCloseTo(1, 1);
  });
  it('flash 被 clamp 到 [0,1] 并按 dt 平滑（不跳变）', () => {
    const fx = activeFx();
    fx.setMood(mood(0.5, 0.5, 5), 1 / 60);
    expect(fx.getMood().flash).toBe(1);
    fx.setMood(mood(0.5, 0.5, -3), 1 / 60);
    const after = fx.getMood().flash;
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(1);
    for (let i = 0; i < 200; i++) fx.setMood(mood(0.5, 0.5, -3), 1 / 60);
    expect(fx.getMood().flash).toBeCloseTo(0, 1);
  });
  it('太阳屏幕投影输入可写且不破坏 mood（体积光定位）', () => {
    const fx = activeFx();
    fx.setMood(mood(1, 1, 0), 1 / 60);
    const uv = { x: 0.3, y: 0.8 } as unknown as import('three').Vector2;
    fx.setSunScreen(uv, 1);
    fx.setSunScreen(uv, 5); // 可见度越界被 clamp
    expect(fx.getMood().daylight).toBe(1); // mood 未被投影输入污染
  });
});
