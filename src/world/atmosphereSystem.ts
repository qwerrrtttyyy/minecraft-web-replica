/**
 * 氛围系统运行时（感官沉浸层）：
 * 每帧从现有真源（Sky / WeatherSystem / WindSystem / 潮汐 / 玩家空间探针）采样出
 * 一份只读 AtmosphereSnapshot，供区块季相、天空雾与彩虹、落叶粒子、环境声景、BGM 共用。
 *
 * 只读不写：不修改天气 / 风 / 天空 / 生态的任何状态；不新增存档字段。
 * 空间探针（群系 / 温度 / 遮蔽 / 入水 / 离岸）低频节流（0.25s / 0.5s），数值开销与既有
 * WarmthSystem 同量级。
 */

import type { System, Vec3Like } from '../core/types';
import {
  type AtmosphereSnapshot,
  coastProximityOf,
  createAtmosphereSnapshot,
  seasonMixAt,
  seasonTAt,
  sunElevationAt,
  wetnessStep,
} from './atmosphere';
import { seasonAt } from './ecology';
import { tideAt } from './tide';
import type { WeatherSnapshot } from './weather';
import type { WindSample } from './wind';

export interface AtmosphereProbe {
  biomeAt: (x: number, z: number) => string;
  temperatureAt: (x: number, z: number) => number;
  surfaceHeightAt: (x: number, z: number) => number;
  sheltered: () => boolean;
  inWater: () => boolean;
  underwater: () => boolean;
}

export interface AtmosphereSystemOptions {
  seed: number;
  getTime: () => { dayCount: number; dayTime: number; daylight: number };
  getWeather: () => WeatherSnapshot;
  getWind: () => WindSample;
  getFocus: () => Vec3Like;
  probe: AtmosphereProbe;
  /** 「天气与季节」总闸：false 时输出中性季相 / 无湿气（与 WeatherSystem.enabled 同源） */
  seasonsEnabled?: () => boolean;
}

const SPATIAL_INTERVAL = 0.25;
const COAST_INTERVAL = 0.5;

export class AtmosphereSystem implements System {
  readonly name = 'atmosphere';
  /** 当前快照：原地更新字段，引用保持稳定 */
  current: AtmosphereSnapshot = createAtmosphereSnapshot();
  private spatialAcc = SPATIAL_INTERVAL;
  private coastAcc = COAST_INTERVAL;

  constructor(private readonly opts: AtmosphereSystemOptions) {
    this.refreshSpatial();
  }

  update(dt: number): void {
    if (!(dt > 0)) return;
    const s = this.current;
    const opts = this.opts;
    const t = opts.getTime();
    const weather = opts.getWeather();
    const wind = opts.getWind();
    const focus = opts.getFocus();
    const active = opts.seasonsEnabled?.() ?? true;

    const day = Math.max(0, t.dayCount);
    const dayTime = Math.max(0, Math.min(1, t.dayTime));
    s.day = day;
    s.dayTime = dayTime;
    s.season = seasonAt(day);
    s.seasonT = seasonTAt(day, dayTime);
    s.seasonsActive = active;
    if (active) {
      const mix = seasonMixAt(day, dayTime);
      s.seasonMix.spring = mix.spring;
      s.seasonMix.summer = mix.summer;
      s.seasonMix.autumn = mix.autumn;
      s.seasonMix.winter = mix.winter;
    } else {
      // 关闭「天气与季节」：季相回中性夏天（着色权重 0，画面回到旧基线）
      s.seasonMix.spring = 0;
      s.seasonMix.summer = 1;
      s.seasonMix.autumn = 0;
      s.seasonMix.winter = 0;
    }

    if (active) {
      s.weatherKind = weather.kind;
      s.weatherForm = weather.form;
      s.weatherIntensity = weather.intensity;
      s.weatherDarkness = weather.darkness;
      s.flash = weather.flash;
      s.wetness = wetnessStep(s.wetness, weather.intensity, weather.form, dt);
    } else {
      s.weatherKind = 'clear';
      s.weatherForm = 'none';
      s.weatherIntensity = 0;
      s.weatherDarkness = 1;
      s.flash = 0;
      s.wetness = 0;
    }

    s.wind = wind;
    const tide = tideAt(opts.seed, day, dayTime, active ? weather.intensity : 0);
    s.tideLevel = tide.level;
    s.tidePhase = tide.phase;

    s.daylight = Math.max(0, Math.min(1, t.daylight));
    s.sunElevation = sunElevationAt(dayTime);
    s.isNight = s.daylight < 0.2;

    s.altitude = focus.y;

    this.spatialAcc += dt;
    if (this.spatialAcc >= SPATIAL_INTERVAL) {
      this.spatialAcc = 0;
      this.refreshSpatial();
    }
    this.coastAcc += dt;
    if (this.coastAcc >= COAST_INTERVAL) {
      this.coastAcc = 0;
      this.refreshCoast();
    }
  }

  private refreshSpatial(): void {
    const s = this.current;
    const p = this.opts.getFocus();
    const probe = this.opts.probe;
    const x = Math.floor(p.x);
    const z = Math.floor(p.z);
    s.biome = probe.biomeAt(x, z);
    s.temperature = probe.temperatureAt(x, z);
    s.sheltered = probe.sheltered();
    s.inWater = probe.inWater();
    s.underwater = probe.underwater();
  }

  private refreshCoast(): void {
    const p = this.opts.getFocus();
    this.current.coastProximity = coastProximityOf(this.opts.probe.surfaceHeightAt, p.x, p.z, p.y);
  }
}
