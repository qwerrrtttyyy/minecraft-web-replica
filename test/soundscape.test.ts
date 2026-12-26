import { describe, expect, it } from 'vitest';
import { soundscapeAt } from '../src/audio/soundscape';
import { createAtmosphereSnapshot } from '../src/world/atmosphere';

const base = () => ({
  ...createAtmosphereSnapshot(),
  dayTime: 0.5,
  daylight: 1,
  isNight: false,
  wind: { dx: 1, dz: 0, strength: 0.4, gust: 0 },
});

describe('环境声景 soundscapeAt', () => {
  it('晴天白天：有风有鸟、无雨无虫', () => {
    const p = soundscapeAt(base());
    expect(p.windGain).toBeGreaterThan(0.2);
    expect(p.birdRate).toBeGreaterThan(0);
    expect(p.rainGain).toBe(0);
    expect(p.insectGain).toBe(0);
    expect(p.muffled).toBe(0);
    expect(p.underwater).toBe(0);
  });

  it('阵风推高风噪与滤波频率', () => {
    const calm = soundscapeAt(base());
    const gusty = soundscapeAt({ ...base(), wind: { dx: 1, dz: 0, strength: 0.4, gust: 0.9 } });
    expect(gusty.windGain).toBeGreaterThan(calm.windGain);
    expect(gusty.windFreq).toBeGreaterThan(calm.windFreq);
  });

  it('下雨：雨声起、鸟虫停口', () => {
    const p = soundscapeAt({ ...base(), weatherForm: 'rain', weatherIntensity: 0.8 });
    expect(p.rainGain).toBeCloseTo(0.8, 5);
    expect(p.birdRate).toBe(0);
    expect(p.insectGain).toBe(0);
  });

  it('夏夜虫鸣：仅夏季夜间且无雨', () => {
    const summerNight = {
      ...base(),
      daylight: 0.05,
      isNight: true,
      seasonMix: { spring: 0, summer: 1, autumn: 0, winter: 0 },
    };
    const p = soundscapeAt(summerNight);
    expect(p.insectGain).toBeGreaterThan(0.1);
    expect(p.birdRate).toBe(0);

    const winterNight = {
      ...summerNight,
      seasonMix: { spring: 0, summer: 0, autumn: 0, winter: 1 },
    };
    expect(soundscapeAt(winterNight).insectGain).toBe(0);

    const rainySummer = { ...summerNight, weatherForm: 'rain' as const, weatherIntensity: 0.5 };
    expect(soundscapeAt(rainySummer).insectGain).toBe(0);
  });

  it('冬季白昼鸟鸣显著减少', () => {
    const summer = soundscapeAt(base());
    const winter = soundscapeAt({
      ...base(),
      temperature: 0.2,
      seasonMix: { spring: 0, summer: 0, autumn: 0, winter: 1 },
    });
    expect(winter.birdRate).toBeLessThan(summer.birdRate * 0.5);
  });

  it('室内遮蔽：风变小并标记 muffled；水下更闷且鸟声消失', () => {
    const open = soundscapeAt(base());
    const indoor = soundscapeAt({ ...base(), sheltered: true });
    expect(indoor.windGain).toBeLessThan(open.windGain);
    expect(indoor.muffled).toBe(1);
    expect(indoor.birdRate).toBeLessThan(open.birdRate);

    const under = soundscapeAt({ ...base(), underwater: true });
    expect(under.underwater).toBe(1);
    expect(under.windGain).toBeLessThan(open.windGain * 0.5);
    expect(under.birdRate).toBe(0);
  });

  it('海浪随离岸接近度与潮位变化，内陆为 0', () => {
    const inland = soundscapeAt({ ...base(), coastProximity: 0, tideLevel: 0.8 });
    expect(inland.oceanGain).toBe(0);

    const shoreLow = soundscapeAt({ ...base(), coastProximity: 0.9, tideLevel: -0.8 });
    const shoreHigh = soundscapeAt({ ...base(), coastProximity: 0.9, tideLevel: 0.8 });
    expect(shoreLow.oceanGain).toBeGreaterThan(0);
    expect(shoreHigh.oceanGain).toBeGreaterThan(shoreLow.oceanGain);
    expect(shoreHigh.oceanFreq).toBeGreaterThan(shoreLow.oceanFreq);
  });

  it('荒芜群系几乎无鸟鸣', () => {
    const desert = soundscapeAt({ ...base(), biome: 'desert', temperature: 0.9 });
    expect(desert.birdRate).toBe(0);
  });
});
