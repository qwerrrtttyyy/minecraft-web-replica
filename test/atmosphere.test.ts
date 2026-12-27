/**
 * 大气模型回归（1.6.10-alpha.2「光影重塑」）：纯函数，不触碰 three / WebGL。
 *
 * 覆盖：天空关键帧（白天逐位对齐 / 夜间压深 / 黎明黄昏分色 / 无硬跳）、
 * 太阳染色、星空门控、降水雾、雾区间（海拔 / 水下）、昼夜光比、海拔归一；
 * 以及感官沉浸层大气快照（季节 / 天气 / 湿度 / 彩虹 / 群系雾 / 海岸探针）。
 */

import { describe, expect, it } from 'vitest';
import { SEA_LEVEL } from '../src/core/types';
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
import {
  coastProximityOf,
  createAtmosphereSnapshot,
  fogAt,
  rainbowAt,
  seasonMixAt,
  seasonTAt,
  sunElevationAt,
  wetnessStep,
} from '../src/world/atmosphere';
import { AtmosphereSystem } from '../src/world/atmosphereSystem';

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

describe('季节权重 seasonMixAt', () => {
  it('季内纯段权重为 1，且四元和恒为 1', () => {
    for (const day of [0.5, 6.5, 12.5, 18.5, 20, 30.25]) {
      const mix = seasonMixAt(day, 0.2);
      const sum = mix.spring + mix.summer + mix.autumn + mix.winter;
      expect(sum).toBeCloseTo(1, 6);
      expect(Object.values(mix).every((v) => v >= 0)).toBe(true);
    }
    const summer = seasonMixAt(7, 0.3);
    expect(summer.summer).toBe(1);
    expect(summer.spring).toBe(0);
    expect(summer.autumn).toBe(0);
    expect(summer.winter).toBe(0);
  });

  it('夏天非过渡期严格 { summer: 1 }（季相着色权重为 0）', () => {
    const mix = seasonMixAt(8, 0.5);
    expect(mix).toEqual({ spring: 0, summer: 1, autumn: 0, winter: 0 });
  });

  it('季末 1.5 天连续过渡，跨日与跨年（冬→春）无跳变', () => {
    const before = seasonMixAt(5.999, 0);
    const after = seasonMixAt(6, 0);
    // 交界两侧接近纯夏
    expect(before.summer).toBeGreaterThan(0.999);
    expect(after.summer).toBe(1);
    expect(Math.abs(before.summer - after.summer)).toBeLessThan(0.002);

    const winterEnd = seasonMixAt(23.999, 0);
    const nextSpring = seasonMixAt(24, 0);
    expect(winterEnd.spring).toBeGreaterThan(0.999);
    expect(nextSpring.spring).toBe(1);
    expect(Math.abs(winterEnd.spring - nextSpring.spring)).toBeLessThan(0.002);
  });

  it('过渡段按 smoothstep 推进且权重互补', () => {
    // 春→夏 过渡窗口：4.5~6 天
    const early = seasonMixAt(4.8, 0);
    const late = seasonMixAt(5.8, 0);
    expect(early.spring).toBeGreaterThan(late.spring);
    expect(late.summer).toBeGreaterThan(early.summer);
    expect(early.spring + early.summer).toBeCloseTo(1, 6);
    expect(late.spring + late.summer).toBeCloseTo(1, 6);
  });

  it('季内进度 seasonTAt 单调且落在 0~1', () => {
    expect(seasonTAt(6, 0)).toBe(0);
    expect(seasonTAt(6, 0.5)).toBeCloseTo(0.5 / 6, 6);
    expect(seasonTAt(7, 0)).toBeCloseTo(1 / 6, 6);
  });
});

describe('雨后湿度 wetnessStep', () => {
  it('下雨时快速上升，雨停后缓慢衰减', () => {
    let w = 0;
    for (let i = 0; i < 120; i++) w = wetnessStep(w, 0.8, 'rain', 1 / 60);
    expect(w).toBeGreaterThan(0.7);
    const after1s = wetnessStep(w, 0, 'none', 1);
    const after20s = wetnessStep(after1s, 0, 'none', 19);
    expect(after20s).toBeLessThan(after1s);
    expect(after20s).toBeGreaterThan(0.15);
  });

  it('降雪不算打湿；dt=0 不改变数值', () => {
    let w = 0;
    for (let i = 0; i < 60; i++) w = wetnessStep(w, 0.9, 'snow', 1 / 60);
    expect(w).toBe(0);
    expect(wetnessStep(0.4, 0.9, 'rain', 0)).toBe(0.4);
  });
});

describe('大气雾 fogAt', () => {
  it('关闭「天气与季节」严格回旧基线', () => {
    const atmo = createAtmosphereSnapshot();
    atmo.seasonsActive = false;
    atmo.weatherForm = 'rain';
    atmo.weatherIntensity = 1;
    const f = fogAt(atmo, 80);
    expect(f.near).toBeCloseTo(80 * 0.42, 6);
    expect(f.far).toBeCloseTo(80 * 0.92, 6);
    expect(f.tintAmount).toBe(0);
  });

  it('晴朗正午平原为基线；降雨显著拉近雾距', () => {
    const clear = createAtmosphereSnapshot();
    clear.dayTime = 0.5;
    const base = fogAt(clear, 80);
    expect(base.near).toBeCloseTo(80 * 0.42, 6);
    expect(base.far).toBeCloseTo(80 * 0.92, 6);
    expect(base.tintAmount).toBe(0);

    const rain = { ...clear, weatherForm: 'rain' as const, weatherIntensity: 0.9 };
    const foggy = fogAt(rain, 80);
    expect(foggy.far).toBeLessThan(base.far * 0.7);
    expect(foggy.near).toBeLessThan(base.near);
    expect(foggy.far).toBeGreaterThan(foggy.near * 1.5);
  });

  it('晴朗清晨水边起晨雾；寒带 / 沙漠带群系雾色', () => {
    const dawn = createAtmosphereSnapshot();
    dawn.dayTime = 0.25;
    dawn.coastProximity = 1;
    const f = fogAt(dawn, 80);
    expect(f.far).toBeLessThan(80 * 0.92);

    const cold = { ...createAtmosphereSnapshot(), biome: 'snowy_tundra', temperature: 0.05 };
    const fc = fogAt(cold, 80);
    expect(fc.tintAmount).toBeGreaterThan(0.2);
    const desert = { ...createAtmosphereSnapshot(), biome: 'desert', temperature: 0.8 };
    const fd = fogAt(desert, 80);
    expect(fd.tintAmount).toBeGreaterThan(0.2);
    expect(fd.tintColor).not.toBe(fc.tintColor);
  });

  it('夜间群系 / 雨雾色随天光淡出，不把亮色混进暗地平线', () => {
    const dayCold = { ...createAtmosphereSnapshot(), biome: 'snowy_tundra', temperature: 0.05 };
    const nightCold = { ...dayCold, dayTime: 0.9, daylight: 0, isNight: true };
    expect(fogAt(dayCold, 80).tintAmount).toBeGreaterThan(0.2);
    expect(fogAt(nightCold, 80).tintAmount).toBe(0);

    const nightRain = {
      ...nightCold,
      weatherKind: 'rain' as const,
      weatherForm: 'rain' as const,
      weatherIntensity: 1,
    };
    expect(fogAt(nightRain, 80).tintAmount).toBe(0);

    // 黄昏处于淡出过渡区：仍保留部分雾色，但弱于白昼
    const dusk = { ...nightCold, daylight: 0.25, isNight: false };
    const duskAmt = fogAt(dusk, 80).tintAmount;
    expect(duskAmt).toBeGreaterThan(0);
    expect(duskAmt).toBeLessThan(fogAt(dayCold, 80).tintAmount);
  });
});

describe('雨后彩虹 rainbowAt', () => {
  const base = (): ReturnType<typeof createAtmosphereSnapshot> => ({
    ...createAtmosphereSnapshot(),
    daylight: 1,
    sunElevation: 0.3,
    weatherForm: 'none',
    weatherIntensity: 0,
    wetness: 0.9,
  });

  it('雨停 + 低太阳 + 地面还湿时出现', () => {
    expect(rainbowAt(base())).toBeGreaterThan(0.5);
  });

  it('仍在下雨 / 深夜 / 太阳过高 / 水下 / 关闭总闸均为 0', () => {
    expect(rainbowAt({ ...base(), weatherForm: 'rain', weatherIntensity: 0.7 })).toBe(0);
    expect(rainbowAt({ ...base(), daylight: 0.05 })).toBe(0);
    expect(rainbowAt({ ...base(), sunElevation: 0.95 })).toBe(0);
    expect(rainbowAt({ ...base(), underwater: true })).toBe(0);
    expect(rainbowAt({ ...base(), seasonsActive: false })).toBe(0);
  });

  it('湿度衰减后彩虹随之淡去', () => {
    expect(rainbowAt({ ...base(), wetness: 0.2 })).toBe(0);
    expect(rainbowAt({ ...base(), wetness: 0.55 })).toBeLessThan(rainbowAt(base()));
  });
});

describe('太阳仰角与海岸探针', () => {
  it('sunElevationAt 与日轨一致：日出 0 / 正午最高', () => {
    expect(sunElevationAt(0.25)).toBeCloseTo(0, 5);
    expect(sunElevationAt(0.5)).toBeGreaterThan(0.9);
    expect(sunElevationAt(0.75)).toBeCloseTo(0, 5);
  });

  it('coastProximityOf：内陆 0、贴岸高、开阔海保留低沉底、高空归零', () => {
    const allWater = () => SEA_LEVEL - 8;
    const allLand = () => SEA_LEVEL + 10;
    expect(coastProximityOf(allLand, 0, 0, SEA_LEVEL + 10)).toBe(0);
    expect(coastProximityOf(allWater, 0, 0, SEA_LEVEL + 2)).toBeCloseTo(0.35, 5);

    // 东侧 10 格起是海，玩家站在岸上
    const shore = (x: number) => (x >= 10 ? SEA_LEVEL - 5 : SEA_LEVEL + 6);
    const prox = coastProximityOf(shore, 0, 0, SEA_LEVEL + 6);
    expect(prox).toBeGreaterThan(0.7);

    // 飞得太高听不到海浪
    expect(coastProximityOf(shore, 0, 0, SEA_LEVEL + 40)).toBe(0);
  });
});

describe('AtmosphereSystem 运行时汇总', () => {
  it('雨天湿气上升、季相扣除总闸外随日历推进；关闭总闸输出中性且探针继续低频刷新', () => {
    let weather = {
      day: 7,
      kind: 'rain' as const,
      form: 'rain' as const,
      intensity: 0.8,
      darkness: 0.72,
      flash: 0,
    };
    let active = true;
    let probes = 0;
    const system = new AtmosphereSystem({
      seed: 123,
      getTime: () => ({ dayCount: 7, dayTime: 0.4, daylight: 0.9 }),
      getWeather: () => weather,
      getWind: () => ({ dx: 1, dz: 0, strength: 0.5, gust: 0.2 }),
      getFocus: () => ({ x: 0, y: 70, z: 0 }),
      seasonsEnabled: () => active,
      probe: {
        biomeAt: () => {
          probes++;
          return 'plains';
        },
        temperatureAt: () => 0.5,
        surfaceHeightAt: () => SEA_LEVEL + 4,
        sheltered: () => false,
        inWater: () => false,
        underwater: () => false,
      },
    });
    for (let i = 0; i < 180; i++) system.update(1 / 60);
    expect(system.current.wetness).toBeGreaterThan(0.7);
    expect(system.current.season).toBe('summer');
    expect(system.current.seasonMix).toEqual({ spring: 0, summer: 1, autumn: 0, winter: 0 });
    expect(system.current.weatherForm).toBe('rain');
    expect(system.current.seasonsActive).toBe(true);
    expect(probes).toBeGreaterThan(2);
    expect(probes).toBeLessThan(15); // 0.25s 节流，3 秒内不会每帧探测

    active = false;
    weather = { ...weather, kind: 'clear', form: 'none', intensity: 0, darkness: 1 };
    system.update(1 / 60);
    expect(system.current.seasonsActive).toBe(false);
    expect(system.current.wetness).toBe(0);
    expect(system.current.weatherForm).toBe('none');
    expect(system.current.seasonMix).toEqual({ spring: 0, summer: 1, autumn: 0, winter: 0 });
  });
});
