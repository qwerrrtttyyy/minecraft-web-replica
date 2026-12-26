/**
 * 大气模型回归（1.6.10-alpha.2「光影重塑」）：纯函数，不触碰 three / WebGL。
 *
 * 覆盖：天空关键帧（白天逐位对齐 / 夜间压深 / 黎明黄昏分色 / 无硬跳）、
 * 太阳染色、星空门控、降水雾、雾区间（海拔 / 水下）、昼夜光比、海拔归一。
 */

import { describe, expect, it } from 'vitest';
import {
  altitudeFactor,
  dawnWeight,
  fogRange,
  lightPlan,
  MOON_TINT,
  mixHex,
  skyColors,
  skyLightBase,
  starVisibility,
  sunHeightFactor,
  sunTintHex,
  weatherMist,
} from '../src/gfx/atmosphere';

const red = (hex: number) => (hex >> 16) & 0xff;
const green = (hex: number) => (hex >> 8) & 0xff;
const blue = (hex: number) => hex & 0xff;

/** 两个颜色的最大通道差（0~255） */
const channelDelta = (a: number, b: number) =>
  Math.max(Math.abs(red(a) - red(b)), Math.abs(green(a) - green(b)), Math.abs(blue(a) - blue(b)));

describe('mixHex', () => {
  it('端点原样返回，中点落在两色之间', () => {
    expect(mixHex(0x102030, 0x405060, 0)).toBe(0x102030);
    expect(mixHex(0x102030, 0x405060, 1)).toBe(0x405060);
    const mid = mixHex(0x102030, 0x405060, 0.5);
    expect(red(mid)).toBe(40);
    expect(green(mid)).toBe(56);
    expect(blue(mid)).toBe(72);
  });
  it('越界 t 被钳制，不会溢出通道', () => {
    expect(mixHex(0x000000, 0xffffff, 5)).toBe(0xffffff);
    expect(mixHex(0x000000, 0xffffff, -5)).toBe(0x000000);
  });
});

describe('skyColors', () => {
  it('白天稳定在新基线（比改造前深一档，正午不再发白）', () => {
    const day = skyColors(0.5, 0);
    expect(day.top).toBe(0x4f93ff);
    expect(day.horizon).toBe(0xb7d4ff);
    expect(skyColors(0.9, 1)).toEqual(day);
    // 与改造前的 0x5f9dff / 0xc4ddff 明确拉开，避免回归到发白版本
    expect(day.top).not.toBe(0x5f9dff);
    expect(day.horizon).not.toBe(0xc4ddff);
  });
  it('深夜压到新基线，且比白天暗', () => {
    const night = skyColors(-0.8, 0);
    expect(night.top).toBe(0x070c22);
    expect(night.horizon).toBe(0x131c38);
    const lum = (h: number) => 0.2126 * red(h) + 0.7152 * green(h) + 0.0722 * blue(h);
    expect(lum(night.top)).toBeLessThan(lum(0x5f9dff));
    expect(lum(night.horizon)).toBeLessThan(lum(0xc4ddff));
  });
  it('地平线附近出现暖色带：黄昏偏橙、黎明偏粉', () => {
    const dusk = skyColors(0.02, 0).horizon;
    const dawn = skyColors(0.02, 1).horizon;
    // 暖色：红显著高于蓝
    expect(red(dusk)).toBeGreaterThan(blue(dusk) + 40);
    // 黎明比黄昏更偏粉（蓝通道更高），但仍是暖色
    expect(blue(dawn)).toBeGreaterThan(blue(dusk) + 20);
    expect(red(dawn)).toBeGreaterThan(blue(dawn) + 20);
  });
  it('高度角扫描无硬跳（逐格通道差有界）', () => {
    let prev = skyColors(-0.6, 0);
    let maxDelta = 0;
    for (let elev = -0.6; elev <= 0.6; elev += 0.001) {
      const cur = skyColors(elev, 0);
      maxDelta = Math.max(maxDelta, channelDelta(prev.top, cur.top), channelDelta(prev.horizon, cur.horizon));
      prev = cur;
    }
    expect(maxDelta).toBeLessThan(6);
  });
});

describe('dawnWeight', () => {
  it('日出侧为 1、日落侧为 0', () => {
    expect(dawnWeight(0.25)).toBeCloseTo(1, 6);
    expect(dawnWeight(0.75)).toBeCloseTo(0, 6);
  });
  it('整日连续且始终在 [0,1]', () => {
    let prev = dawnWeight(0);
    for (let t = 0; t <= 1; t += 0.001) {
      const cur = dawnWeight(t);
      expect(cur).toBeGreaterThanOrEqual(0);
      expect(cur).toBeLessThanOrEqual(1);
      expect(Math.abs(cur - prev)).toBeLessThan(0.02);
      prev = cur;
    }
    // 边界回绕连续：23:59 与 00:01 的权重几乎相同
    expect(Math.abs(dawnWeight(0.999) - dawnWeight(0.001))).toBeLessThan(0.02);
  });
});

describe('sunTintHex', () => {
  it('正午回到既有暖白，深空回到近白（不给夜间方块光染橙）', () => {
    expect(sunTintHex(0.5, 0)).toBe(0xfff2c0);
    const deepNight = sunTintHex(-0.8, 0);
    expect(deepNight).toBe(0xffe6c8);
    expect(red(deepNight) - blue(deepNight)).toBeLessThan(80);
  });
  it('地平线附近明显偏暖', () => {
    const horizon = sunTintHex(0, 0);
    expect(red(horizon)).toBeGreaterThan(green(horizon));
    expect(green(horizon)).toBeGreaterThan(blue(horizon));
  });
});

describe('starVisibility', () => {
  it('白昼为 0、深夜接近上限', () => {
    expect(starVisibility(1)).toBe(0);
    expect(starVisibility(0)).toBeCloseTo(0.9, 6);
    expect(starVisibility(0, 1)).toBeGreaterThan(starVisibility(0, 0));
  });
  it('随 daylight 单调下降', () => {
    let prev = starVisibility(0);
    for (let d = 0; d <= 1; d += 0.02) {
      const cur = starVisibility(d);
      expect(cur).toBeLessThanOrEqual(prev + 1e-9);
      prev = cur;
    }
  });
});

describe('weatherMist', () => {
  it('晴天无雾，雪比雨更糊，雷暴再加重', () => {
    expect(weatherMist('none', 1)).toBe(0);
    expect(weatherMist('snow', 1)).toBeGreaterThan(weatherMist('rain', 1));
    expect(weatherMist('rain', 1, true)).toBeGreaterThan(weatherMist('rain', 1));
  });
  it('强度与结果都在 0~1', () => {
    expect(weatherMist('rain', 5)).toBeLessThanOrEqual(1);
    expect(weatherMist('snow', -2)).toBeGreaterThanOrEqual(0);
  });
});

describe('fogRange', () => {
  const base = { renderDistance: 80, altitude: 0, mist: 0, underwater: 0 };
  it('近雾早于远雾，且都为正', () => {
    const { near, far } = fogRange(base);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near);
  });
  it('降水压短能见度，高海拔拉长能见度', () => {
    const clear = fogRange(base).far;
    const rain = fogRange({ ...base, mist: 1 }).far;
    const high = fogRange({ ...base, altitude: 1 }).far;
    expect(rain).toBeLessThan(clear);
    expect(high).toBeGreaterThan(clear);
  });
  it('入水切到近距蓝雾（与原实现同一终点值）', () => {
    const { near, far } = fogRange({ ...base, underwater: 1 });
    expect(near).toBeCloseTo(2, 6);
    expect(far).toBeCloseTo(base.renderDistance * 0.42, 6);
  });
  it('渲染距离极小时仍保持 near < far', () => {
    const { near, far } = fogRange({ ...base, renderDistance: 1, mist: 1 });
    expect(far).toBeGreaterThan(near);
  });
});

describe('sunHeightFactor', () => {
  it('正午为 1、地平线接近 0、日落后为 0', () => {
    expect(sunHeightFactor(0.6)).toBe(1);
    expect(sunHeightFactor(0)).toBeLessThan(0.02);
    expect(sunHeightFactor(-0.3)).toBe(0);
  });
  it('地平线以上单调上升，且与 daylight 不等价（黄昏已明显衰减）', () => {
    let prev = sunHeightFactor(-0.02);
    for (let e = -0.02; e <= 0.45; e += 0.005) {
      const cur = sunHeightFactor(e);
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = cur;
    }
    // 黄昏太阳高度约 0.125：daylight 仍接近 1，但高度光强只有三成多
    expect(sunHeightFactor(0.125)).toBeGreaterThan(0.2);
    expect(sunHeightFactor(0.125)).toBeLessThan(0.45);
  });
});

describe('lightPlan', () => {
  it('白天太阳满强度、无月光', () => {
    const plan = lightPlan(1);
    expect(plan.sun).toBeCloseTo(1.08, 6);
    expect(plan.moon).toBe(0);
  });
  it('夜里太阳退到环境底噪，月光接替方向光', () => {
    const plan = lightPlan(0);
    expect(plan.sun).toBeCloseTo(0.1, 6);
    expect(plan.moon).toBeCloseTo(0.36, 6);
    // 夜间总方向光仍弱于白天日照，夜空不会亮成白昼
    expect(plan.moon + plan.sun).toBeLessThan(lightPlan(1).sun);
  });
  it('黄昏按太阳高度压暗直射光，但保留较高环境光', () => {
    const noon = lightPlan(1, 1);
    const dusk = lightPlan(0.96, sunHeightFactor(0.125));
    expect(dusk.sun).toBeLessThan(noon.sun * 0.5);
    expect(dusk.hemi).toBeGreaterThan(noon.hemi * 0.6);
  });
  it('月光在太阳贴近地平线时淡入，且始终非负', () => {
    const dusk = lightPlan(0.15).moon;
    expect(dusk).toBeGreaterThan(0);
    expect(dusk).toBeLessThan(lightPlan(0).moon);
    expect(lightPlan(0.5).moon).toBe(0);
  });
  it('半球光地色随昼夜换色相，月光色为冷蓝', () => {
    const day = lightPlan(1).hemiGround;
    const night = lightPlan(0).hemiGround;
    expect(red(day)).toBeGreaterThan(red(night));
    expect(blue(MOON_TINT)).toBeGreaterThan(red(MOON_TINT));
  });
  it('太阳基值恒为正（诊断反推天气因子的分母安全）', () => {
    for (let d = 0; d <= 1; d += 0.05) expect(lightPlan(d).sun).toBeGreaterThan(0);
  });
});

describe('skyLightBase', () => {
  it('正午为 1、深夜为底噪 0.16，与实体光同向压暗', () => {
    expect(skyLightBase(1, 1)).toBeCloseTo(1, 6);
    expect(skyLightBase(0, 0)).toBeCloseTo(0.16, 6);
  });
  it('黄昏区块天空光低于正午（与地形一起暗下来，但不至于死黑）', () => {
    const dusk = skyLightBase(0.96, sunHeightFactor(0.125));
    expect(dusk).toBeGreaterThan(0.55);
    expect(dusk).toBeLessThan(0.72);
    expect(dusk).toBeLessThan(skyLightBase(1, 1) * 0.75);
  });
  it('黎明仍有可读的填充光（不把世界压成剪影）', () => {
    // 日出后瞬间：daylight 约 0.61、太阳高度光强仅 0.07
    const dawn = skyLightBase(0.61, sunHeightFactor(0.031));
    expect(dawn).toBeGreaterThan(0.35);
    expect(dawn).toBeLessThan(0.5);
  });
});

describe('altitudeFactor', () => {
  it('海平面为 0、约 120 格高为 1，越界钳制', () => {
    expect(altitudeFactor(30, 30)).toBe(0);
    expect(altitudeFactor(150, 30)).toBeCloseTo(1, 6);
    expect(altitudeFactor(-40, 30)).toBe(0);
    expect(altitudeFactor(400, 30)).toBe(1);
  });
});
