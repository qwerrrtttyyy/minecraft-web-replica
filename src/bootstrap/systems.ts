/**
 * 运行系统层：火/暖/寒/热/干旱/沙漠热/天气/寒潮/热浪/沙尘暴/沙暴/地质/风/植物/花粉粒子。
 *
 * 各系统仅在构建期读 ctx/parts；跨系统引用（如 warmth 读 weather.current、
 * cold/heat/aridity/desertHeat 读 generator/weather）经延迟求值闭包在调用期
 * 取值，故 build 顺序不必严格匹配 main.ts 原顺序。各系统 `enabled` 在 wire
 * 阶段按 settings 设定。
 */

import { DESERT_BIOMES } from '../core/desertTuning';
import { GEO } from '../core/tuning';
import { FlowerParticles } from '../gfx/flowerParticles';
import type { SaveData } from '../save/save';
import type { DamageKind } from '../services/plugins/extensions';
import { altitudeColdPenalty } from '../world/altitude';
import { AriditySystem } from '../world/aridity';
import { AIR } from '../world/blocks';
import { Botany } from '../world/botany';
import { ColdSystem, environmentPenalty } from '../world/cold';
import { ColdWaveSystem } from '../world/coldWave';
import { DesertHeatSystem } from '../world/desertHeat';
import { DESERT_PLANT_RULES } from '../world/desertPlantRules';
import { DustStormSystem } from '../world/dustStorm';
import { seasonAt } from '../world/ecology';
import { FireSystem, isHeatBlock } from '../world/fire';
import { classifyZone, type GeoWrite, GeoWriteQueue } from '../world/geoHazards';
import { GeologySystem } from '../world/geology';
import { HeatSystem } from '../world/heat';
import { HeatWaveSystem } from '../world/heatWave';
import { SandStormSystem } from '../world/sandStorm';
import { WarmthSystem } from '../world/warmth';
import { WeatherSystem } from '../world/weatherSystem';
import { WindSystem } from '../world/wind';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SurvivalParts } from './survival';
import type { WorldParts } from './world';

export interface SystemParts {
  fire: FireSystem;
  warmth: WarmthSystem;
  cold: ColdSystem;
  heat: HeatSystem;
  aridity: AriditySystem;
  desertHeat: DesertHeatSystem;
  weather: WeatherSystem;
  coldWave: ColdWaveSystem;
  heatWave: HeatWaveSystem;
  dustStorm: DustStormSystem;
  sandStorm: SandStormSystem;
  geology: GeologySystem;
  wind: WindSystem;
  botany: Botany;
  flowerParticles: FlowerParticles;
  geoQueue: GeoWriteQueue;
  /** 瞬时水面坐标（geo 消退时写回 air） */
  geoTransient: Array<{ x: number; y: number; z: number; material: string; record: boolean }>;
  /** 主震伤害节拍累积器（{value} 形供 wire 读写） */
  geoDamageAcc: { value: number };
  applyGeoWrite: (w: { x: number; y: number; z: number; material: string; record: boolean }) => void;
  enqueueGeoWrites: (...groups: readonly GeoWrite[][]) => void;
  coldWaveIntensity: () => number;
  heatWaveIntensity: () => number;
  dustStormIntensity: () => number;
  sandStormIntensity: () => number;
}

export interface SystemBuildInput {
  seed: number;
  saved: SaveData | null;
  playerPos: () => { x: number; y: number; z: number };
  skyDayCount: () => number;
  skyDaylight: () => number;
  isPlayerBusy: () => boolean;
}

export function buildSystems(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  input: SystemBuildInput,
): SystemParts {
  const { services, settings } = ctx;
  const { events } = services;
  const { world, registry, generator } = worldParts;
  const { survival } = survivalParts;
  const { seed, saved, playerPos, skyDayCount, skyDaylight, isPlayerBusy } = input;

  // 前置声明：warmth 的 environmentPenalty 延迟读 weather.current，后续赋值。
  let weather!: WeatherSystem;

  /** 各灾害强度闭包（由对应系统更新，供其他系统 observe 读取） */
  const coldWaveIntensityValue = 0;
  const heatWaveIntensityValue = 0;
  const dustStormIntensityValue = 0;
  const sandStormIntensityValue = 0;
  const coldWaveIntensity = () => coldWaveIntensityValue;
  const heatWaveIntensity = () => heatWaveIntensityValue;
  const dustStormIntensity = () => dustStormIntensityValue;
  const sandStormIntensity = () => sandStormIntensityValue;

  const coldWave = new ColdWaveSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  const heatWave = new HeatWaveSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  const dustStorm = new DustStormSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  const sandStorm = new SandStormSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });

  const geology = new GeologySystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount() }),
    getFocus: () => ({ x: playerPos().x, y: playerPos().y, z: playerPos().z }),
    classify: (x: number, z: number) => classifyZone(generator.biomeAt?.(x, z) ?? 'ocean'),
    restoreFromSave: saved !== null,
    events,
  });

  const geoQueue = new GeoWriteQueue();
  let geoTransient: SystemParts['geoTransient'] = [];
  let geoDamageAccValue = 0;
  const applyGeoWrite = (w: { x: number; y: number; z: number; material: string; record: boolean }): void => {
    const cx = Math.floor(w.x / 16);
    const cz = Math.floor(w.z / 16);
    if (!world.getChunk(cx, cz)?.generated) return;
    const id = w.material === 'air' ? AIR : registry.byNameGet(w.material)?.id;
    if (id === undefined) return;
    world.setBlock(w.x, w.y, w.z, id, w.record);
  };
  const enqueueGeoWrites = (...groups: readonly GeoWrite[][]): void => {
    let left = GEO.maxWritesPerEvent;
    for (const group of groups) {
      if (left <= 0) break;
      geoQueue.enqueue(group.slice(0, left));
      left -= Math.min(group.length, left);
    }
  };

  const isSheltered = (): boolean => {
    const p = playerPos();
    const by = Math.floor(p.y + 2);
    const WORLD_HEIGHT = 256;
    return by >= 0 && by < WORLD_HEIGHT && registry.get(world.getBlock(Math.floor(p.x), by, Math.floor(p.z))).solid;
  };

  const warmth = new WarmthSystem({
    survival,
    isHeatAt: (x: number, y: number, z: number) => {
      const name = registry.get(world.getBlock(x, y, z)).name;
      return isHeatBlock(name) || name === 'lantern' || name === 'candle';
    },
    environmentPenalty: () =>
      environmentPenalty(
        weather.current.kind,
        seasonAt(skyDayCount()),
        skyDaylight(),
        isSheltered(),
        settings.weather,
        coldWaveIntensity(),
      ) + altitudeColdPenalty(playerPos().y, isSheltered()),
  });

  weather = new WeatherSystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount(), daylight: skyDaylight() }),
    getFocus: () => ({ x: playerPos().x, y: playerPos().y, z: playerPos().z }),
    temperatureAt: (x: number, z: number) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
    blizzard: coldWaveIntensity,
    events,
  });

  const cold = new ColdSystem({
    survival,
    observe: () => ({
      kind: weather.current.kind,
      season: seasonAt(skyDayCount()),
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      enabled: settings.weather,
      wave: coldWaveIntensity(),
      altitudePenalty: altitudeColdPenalty(playerPos().y, isSheltered()),
    }),
    hurt: (amount: number, cause: string, kind?: DamageKind) => {
      survival.damage(amount, cause, false, kind);
    },
  });

  const heat = new HeatSystem({
    survival,
    observe: () => ({
      temperature: generator.columnInfo?.(Math.floor(playerPos().x), Math.floor(playerPos().z))?.temperature ?? 0,
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(playerPos().x), Math.floor(playerPos().y + 1), Math.floor(playerPos().z)),
      ).liquid,
      enabled: settings.weather,
      wave: heatWaveIntensity(),
    }),
    hurt: (amount: number, cause: string, kind?: DamageKind) => {
      survival.damage(amount, cause, false, kind);
    },
  });

  const aridity = new AriditySystem({
    survival,
    observe: () => ({
      arid: ['wasteland', 'dead_forest', 'salt_flat'].includes(
        generator.biomeAt?.(Math.floor(playerPos().x), Math.floor(playerPos().z)) ?? '',
      ),
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(playerPos().x), Math.floor(playerPos().y + 1), Math.floor(playerPos().z)),
      ).liquid,
      enabled: settings.weather,
      storm: dustStormIntensity(),
    }),
  });

  const desertHeat = new DesertHeatSystem({
    survival,
    observe: () => ({
      desert: DESERT_BIOMES.includes(generator.biomeAt?.(Math.floor(playerPos().x), Math.floor(playerPos().z)) ?? ''),
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(playerPos().x), Math.floor(playerPos().y + 1), Math.floor(playerPos().z)),
      ).liquid,
      enabled: settings.weather,
      storm: sandStormIntensity(),
    }),
  });

  const wind = new WindSystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount() }),
    season: (day: number) => seasonAt(day),
  });

  const botany = new Botany(world, registry, seed, events, { isMobile: base.isMobile });
  for (const rule of DESERT_PLANT_RULES) botany.registerRule(rule);

  const flowerParticles = new FlowerParticles({
    scene: base.engine.scene,
    capacity: base.isMobile ? 120 : 260,
    isMobile: base.isMobile,
    probe: (x: number, z: number) => {
      const h = world.surfaceHeight(x, z);
      for (let dy = 0; dy <= 2; dy++) {
        const y = h + dy;
        const id = world.getBlock(x, y, z);
        if (!botany.isFlowerBlock(id)) continue;
        return { y, color: base.atlas.avgColor(registry.get(id).tiles.side) };
      }
      return null;
    },
  });

  const fire = new FireSystem({
    world,
    registry,
    events,
    particles: base.particles,
    hurtPlayer: (amount: number, cause: string) => survival.damage(amount, cause),
    getEntities: () => entityParts.entities.entities,
    isPlayerBusy,
  });

  return {
    fire,
    warmth,
    cold,
    heat,
    aridity,
    desertHeat,
    weather,
    coldWave,
    heatWave,
    dustStorm,
    sandStorm,
    geology,
    wind,
    botany,
    flowerParticles,
    geoQueue,
    get geoTransient() {
      return geoTransient;
    },
    set geoTransient(v) {
      geoTransient = v;
    },
    get geoDamageAcc() {
      return { value: geoDamageAccValue };
    },
    set geoDamageAcc(v) {
      geoDamageAccValue = v.value;
    },
    applyGeoWrite,
    enqueueGeoWrites,
    coldWaveIntensity,
    heatWaveIntensity,
    dustStormIntensity,
    sandStormIntensity,
  };
}
