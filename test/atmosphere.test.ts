import { describe, expect, it } from 'vitest';
import { SEA_LEVEL } from '../src/core/types';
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
    expect(w).toBeGreaterThan(0.75);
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
