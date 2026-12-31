/**
 * 运行系统层：火 / 温暖 / 寒冷 / 中暑 / 干旱 / 沙漠热 / 天气 / 寒潮 / 热浪 / 沙尘暴 / 沙暴 /
 * 地质 / 风 / 植物 / 花粉粒子。
 *
 * 各系统只在构建期读 parts；跨系统引用（warmth 读 weather.current、cold/heat 读 generator/weather、
 * 灾害强度读各自 current）一律经延迟求值闭包在调用期取值，因此 build 顺序不必与原装配根一致。
 * 各系统 `enabled` 在此按 settings 初始化一次，后续由设置变更回调维护。
 */

import { DESERT_BIOMES } from '../core/desertTuning';
import { GEO } from '../core/tuning';
import { ArmorStandRenderer } from '../gfx/armorStandRenderer';
import { BeaconBeamRenderer } from '../gfx/beaconBeam';
import { FlowerParticles } from '../gfx/flowerParticles';
import { ItemFrameRenderer } from '../gfx/itemFrameRenderer';
import { LeafParticles } from '../gfx/leafParticles';
import { PaintingIcons } from '../gfx/paintingIcons';
import { PaintingRenderer } from '../gfx/paintingRenderer';
import type { DamageKind } from '../services/plugins/extensions';
import { altitudeColdPenalty } from '../world/altitude';
import { AriditySystem } from '../world/aridity';
import { AtmosphereSystem } from '../world/atmosphereSystem';
import { AIR } from '../world/blocks';
import { Botany } from '../world/botany';
import { ColdSystem, environmentPenalty } from '../world/cold';
import { ColdWaveSystem } from '../world/coldWave';
import { DesertHeatSystem } from '../world/desertHeat';
import { DESERT_PLANT_RULES } from '../world/desertPlantRules';
import { DustStormSystem } from '../world/dustStorm';
import { seasonAt } from '../world/ecology';
import { FireSystem } from '../world/fire';
import { classifyZone, clearTransientWrites, type GeoWrite, GeoWriteQueue } from '../world/geoHazards';
import { GeologySystem } from '../world/geology';
import { HeatSystem } from '../world/heat';
import { HeatWaveSystem } from '../world/heatWave';
import { SandStormSystem } from '../world/sandStorm';
import { SnowMeltSystem } from '../world/snowMelt';
import { WarmthSystem } from '../world/warmth';
import { WeatherSystem } from '../world/weatherSystem';
import { WindSystem } from '../world/wind';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { LaunchState } from './launch';
import type { SurvivalParts } from './survival';
import type { WorldParts } from './world';

/** 荒芜的大陆：干燥应激作用的群系 */
export const WASTELAND_ARID_BIOMES: readonly string[] = ['wasteland', 'dead_forest', 'salt_flat'];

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
  /** 氛围快照系统（感官沉浸层）：季相 / 湿气 / 雾 / 彩虹 / 声景 / BGM 的唯一真源 */
  atmosphere: AtmosphereSystem;
  botany: Botany;
  snowMelt: SnowMeltSystem;
  flowerParticles: FlowerParticles;
  /** 秋风落叶粒子（只在秋相权重 > 0.05 时活跃） */
  leafParticles: LeafParticles;
  paintingRenderer: PaintingRenderer;
  paintingIcons: PaintingIcons;
  /** P6 展示框渲染器（单 draw call，与画同构） */
  itemFrameRenderer: ItemFrameRenderer;
  /** P6 盔甲架渲染器（每架一 Group，revision 驱动重建） */
  armorStandRenderer: ArmorStandRenderer;
  /** P8-A 信标光束渲染器（激活信标的竖直光柱） */
  beaconBeamRenderer: BeaconBeamRenderer;
  geoQueue: GeoWriteQueue;
  /** 瞬时水面坐标（geo 消退时写回 air） */
  geoTransient: GeoWrite[];
  /** 主震伤害节拍累积器 */
  geoDamageAcc: { value: number };
  /** 分帧写入：未生成区块直接跳过，避免同步生成拉爆主线程 */
  applyGeoWrite: (w: GeoWrite) => void;
  /** 单次灾害事件总入队上限：三类改写共用 */
  enqueueGeoWrites: (...groups: readonly GeoWrite[][]) => void;
  /** 灾害强度真源：总闸关闭时一律为 0 */
  coldWaveIntensity: () => number;
  heatWaveIntensity: () => number;
  dustStormIntensity: () => number;
  sandStormIntensity: () => number;
}

export interface SystemHooks {
  /** 玩家是否被不可移动的面板占用（营火「直接烤」）：占用时豁免火焰灼伤 */
  isPlayerBusy: () => boolean;
}

export function buildSystems(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  launch: LaunchState,
  hooks: SystemHooks,
): SystemParts {
  const { services, settings } = ctx;
  const { events } = services;
  const { world, registry, generator, sky } = worldParts;
  const { survival, smelting } = survivalParts;
  const { player, entities } = entityParts;
  const { seed, saved } = launch;

  const playerPos = () => player.pos;
  const skyDayCount = () => sky.dayCount;
  const skyDaylight = () => sky.daylight;

  // 前置声明：warmth 的 environmentPenalty 延迟读 weather.current
  let weather!: WeatherSystem;

  const coldWave = new ColdWaveSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  coldWave.enabled = settings.weather && settings.coldWave;
  /** 寒潮强度真源：总闸关闭时一律为 0，三处消费（温暖 / 冻伤 / 天候）共用 */
  const coldWaveIntensity = () => (coldWave.enabled ? coldWave.current.intensity : 0);

  // 热浪系统：镜像寒潮的确定性周期灾害，中暑节拍 / HUD 共用同一份强度
  const heatWave = new HeatWaveSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  heatWave.enabled = settings.weather && settings.heatWave;
  const heatWaveIntensity = () => (heatWave.enabled ? heatWave.current.intensity : 0);

  // 沙尘暴系统（荒芜的大陆）
  const dustStorm = new DustStormSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  dustStorm.enabled = settings.weather && settings.dustStorm;
  const dustStormIntensity = () => (dustStorm.enabled ? dustStorm.current.intensity : 0);

  // 沙暴系统（沙漠与绿洲）
  const sandStorm = new SandStormSystem({ seed, getTime: () => ({ dayCount: skyDayCount() }), events });
  sandStorm.enabled = settings.weather && settings.sandStorm;
  const sandStormIntensity = () => (sandStorm.enabled ? sandStorm.current.intensity : 0);

  // 地质活动（地脉苏醒）：地震 / 火山 / 海啸共用一份应力真源
  const geology = new GeologySystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount() }),
    getFocus: () => ({ x: playerPos().x, z: playerPos().z }),
    classify: (x, z) => classifyZone(generator.biomeAt?.(x, z) ?? 'ocean'),
    // 读档只恢复阶段表现，不重发 start 事件 → 不重复排入地形破坏
    restoreFromSave: saved !== null,
    events,
  });
  geology.enabled = settings.weather && settings.geology;

  /** 分帧写入队列：灾害集中改写不会一次性拉爆脏区块 / Greedy 重网格 */
  const geoQueue = new GeoWriteQueue();
  const geoTransient: GeoWrite[] = [];
  const geoDamageAcc = { value: 0 };

  const applyGeoWrite = (w: GeoWrite): void => {
    // 关键守卫：未生成区块直接跳过。否则 world.setBlock → ensureChunk 会在主线程
    // 同步跑一遍完整地形生成，绕过 Worker 流式管线与背压，一帧内拉爆。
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
  const climateAtPlayer = () =>
    generator.columnInfo?.(Math.floor(playerPos().x), Math.floor(playerPos().z)) ?? {
      temperature: 0.5,
      humidity: 0.5,
    };
  const inWaterAt = (): boolean =>
    registry.get(world.getBlock(Math.floor(playerPos().x), Math.floor(playerPos().y + 1), Math.floor(playerPos().z)))
      .liquid;

  // 温暖系统：靠近热源积累温暖，提供轻量回血增益与视觉表现。
  // 热源判定集中在此：火 / 营火 / 灯笼 / 蜡烛，或燃烧中的熔炉。
  // 逐格探测是温暖系统的热路径（每 0.2s 扫 13³ 格），因此热源名先解析成方块 id 集合做数值预筛，
  // 熔炉则用只读 heatAt（不创建 cell）+ hasBurning 预筛，避免旧写法 smelting.cell() 逐格插入空 cell。
  const heatBlockIds = new Set<number>();
  for (const name of ['fire', 'campfire', 'lantern', 'candle']) {
    const def = registry.byNameGet(name);
    if (def) heatBlockIds.add(def.id);
  }
  const warmth = new WarmthSystem({
    survival,
    isHeatAt: (x, y, z) => {
      const id = world.getBlock(x, y, z);
      if (id === AIR) return false;
      if (heatBlockIds.has(id)) return true;
      return smelting.hasBurning && smelting.heatAt(x, y, z);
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

  // 天候系统：确定性天气 + 统一变暗真源；快照写在 weather.current
  weather = new WeatherSystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount(), daylight: skyDaylight() }),
    getFocus: () => ({ x: playerPos().x, y: playerPos().y, z: playerPos().z }),
    temperatureAt: (x, z) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
    blizzard: coldWaveIntensity,
    events,
  });
  weather.enabled = settings.weather;

  const hurt = (amount: number, cause: string, kind?: DamageKind) => {
    survival.damage(amount, cause, false, kind);
  };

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
    hurt,
  });

  const heat = new HeatSystem({
    survival,
    observe: () => ({
      temperature: climateAtPlayer().temperature,
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      inWater: inWaterAt(),
      enabled: settings.weather,
      wave: heatWaveIntensity(),
    }),
    hurt,
  });

  const aridity = new AriditySystem({
    survival,
    observe: () => ({
      arid: WASTELAND_ARID_BIOMES.includes(
        generator.biomeAt?.(Math.floor(playerPos().x), Math.floor(playerPos().z)) ?? '',
      ),
      daylight: skyDaylight(),
      sheltered: isSheltered(),
      inWater: inWaterAt(),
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
      inWater: inWaterAt(),
      enabled: settings.weather,
      storm: sandStormIntensity(),
    }),
  });

  // 风场系统：方向 / 强度 / 阵风的唯一运行时真源
  const wind = new WindSystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount() }),
    season: (day) => seasonAt(day),
  });

  // 氛围系统（感官沉浸层）：把历法 / 天候 / 风 / 潮汐 / 日照 / 局部空间汇总为只读快照
  const atmosphere = new AtmosphereSystem({
    seed,
    getTime: () => ({ dayCount: skyDayCount(), dayTime: sky.dayTime, daylight: skyDaylight() }),
    getWeather: () => weather.current,
    getWind: () => wind.current,
    getFocus: () => playerPos(),
    seasonsEnabled: () => weather.enabled,
    probe: {
      biomeAt: (x, z) => generator.biomeAt?.(x, z) ?? 'plains',
      temperatureAt: (x, z) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
      surfaceHeightAt: (x, z) => generator.surfaceHeight(x, z),
      sheltered: () => isSheltered(),
      inWater: () => inWaterAt(),
      underwater: () => player.eyeInWater,
    },
  });

  const botany = new Botany(world, registry, seed, events, { isMobile: base.isMobile });
  player.setBotany(botany);
  for (const rule of DESERT_PLANT_RULES) botany.registerRule(rule);
  botany.setWindProvider(() => wind.current);

  // 薄雪层融化（P5-12b）：环境行为，只扫玩家周围已生成区块；
  // 总闸随「天气与季节」，与寒冷 / 中暑同口径。
  const snowMelt = new SnowMeltSystem({
    world,
    registry,
    seed,
    temperatureAt: (x, z) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
    daylight: () => skyDaylight(),
    isEnabled: () => settings.weather,
  });

  // 花粉 / 花瓣粒子：只读 Botany 的花卉标记 + 图集平均色，不参与生态逻辑
  const flowerParticles = new FlowerParticles({
    scene: base.engine.scene,
    capacity: base.isMobile ? 120 : 260,
    isMobile: base.isMobile,
    probe: (x, z) => {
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

  // 秋风落叶粒子：探针只找季相阔叶树（oak_leaves / birch_leaves），不依赖生态逻辑
  const seasonalLeafIds = new Set<number>();
  for (const name of ['oak_leaves', 'birch_leaves']) {
    const def = registry.byNameGet(name);
    if (def) seasonalLeafIds.add(def.id);
  }
  const leafParticles = new LeafParticles({
    scene: base.engine.scene,
    capacity: base.isMobile ? 60 : 140,
    isMobile: base.isMobile,
    probe: (x, z) => {
      const floorY = world.surfaceHeight(x, z);
      let canopyY = -1;
      for (let dy = 1; dy <= 14; dy++) {
        const y = floorY + dy;
        if (y >= 255) break;
        if (seasonalLeafIds.has(world.getBlock(x, y, z))) canopyY = y;
      }
      if (canopyY < 0) return null;
      return { y: canopyY, floorY };
    },
  });

  const fire = new FireSystem({
    world,
    registry,
    events,
    particles: base.particles,
    hurtPlayer: (amount: number, cause: string) => survival.damage(amount, cause),
    getEntities: () => entities.entities,
    isPlayerBusy: hooks.isPlayerBusy,
  });

  // ---- 画（1.6.10）：单 draw call 渲染器 + 物品图标缓存 ----
  const paintingRenderer = new PaintingRenderer({
    scene: ctx.engine.scene,
    store: entityParts.paintings,
    world,
    daylight: () => sky.daylight,
  });
  const paintingIcons = new PaintingIcons(entityParts.paintings);

  // ---- P6 展示框：单 draw call 渲染器（背板 + 框内物品） ----
  const itemFrameRenderer = new ItemFrameRenderer({
    scene: ctx.engine.scene,
    store: entityParts.itemFrames,
    world,
    registry,
    atlas: base.atlas,
    daylight: () => sky.daylight,
  });

  // ---- P6 盔甲架：每架一 Group，共享几何 / Lambert 材质 ----
  const armorStandRenderer = new ArmorStandRenderer({
    scene: ctx.engine.scene,
    store: entityParts.armorStands,
    registry,
    atlas: base.atlas,
  });

  // ---- P8-A 信标：激活信标的光柱（revision 驱动重建，未激活不绘制） ----
  const beaconBeamRenderer = new BeaconBeamRenderer({
    scene: ctx.engine.scene,
    store: entityParts.beacons,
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
    atmosphere,
    botany,
    snowMelt,
    flowerParticles,
    leafParticles,
    paintingRenderer,
    paintingIcons,
    itemFrameRenderer,
    armorStandRenderer,
    beaconBeamRenderer,
    geoQueue,
    geoTransient,
    geoDamageAcc,
    applyGeoWrite,
    enqueueGeoWrites,
    coldWaveIntensity,
    heatWaveIntensity,
    dustStormIntensity,
    sandStormIntensity,
  };
}

/** 地质事件结束时清空瞬时水面与伤害节拍（供 wire/frame 复用） */
export function resetGeoTransient(parts: SystemParts): void {
  if (parts.geoTransient.length > 0) {
    parts.geoQueue.enqueue(clearTransientWrites(parts.geoTransient));
    parts.geoTransient.length = 0;
  }
  parts.geoDamageAcc.value = 0;
}
