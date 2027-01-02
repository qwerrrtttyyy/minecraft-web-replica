/**
 * 核心环境系统层（纯逻辑）：火 / 温暖 / 寒冷 / 中暑 / 干旱 / 沙漠热 / 天气 / 寒潮 / 热浪 /
 * 沙尘暴 / 沙暴 / 地质 / 风 / 生态 / 氛围快照。
 *
 * 从 `bootstrap/systems.ts` 抽出（P0 headless 服务端）：本层**不含任何渲染对象**
 * （粒子 / 画渲染器 / 天空网格），只依赖 World、注册表、玩家位置与历法时钟，
 * 因此 Node CLI 与浏览器可以共用同一套环境模拟，保证同一 seed 下两条路径状态一致。
 * 各系统只在构建期读 deps；跨系统引用一律经延迟求值闭包在调用期取值。
 */

import { DESERT_BIOMES } from '../core/desertTuning';
import type { Options } from '../core/options';
import { GEO } from '../core/tuning';
import type { SurvivalState } from '../player/survival';
import type { ParticlesLike } from '../server/view/particles';
import type { EventService } from '../services/events';
import type { DamageKind } from '../services/plugins/extensions';
import { altitudeColdPenalty } from '../world/altitude';
import { AriditySystem } from '../world/aridity';
import { AtmosphereSystem } from '../world/atmosphereSystem';
import type { BlockRegistry } from '../world/blocks';
import { AIR } from '../world/blocks';
import { Botany } from '../world/botany';
import { ColdSystem, environmentPenalty } from '../world/cold';
import { ColdWaveSystem } from '../world/coldWave';
import { DesertHeatSystem } from '../world/desertHeat';
import { DESERT_PLANT_RULES } from '../world/desertPlantRules';
import { DustStormSystem } from '../world/dustStorm';
import { seasonAt } from '../world/ecology';
import { type FireEntityLike, FireSystem } from '../world/fire';
import { FluidFlowSystem } from '../world/fluidFlow';
import type { DefaultGenerator } from '../world/generator';
import { classifyZone, clearTransientWrites, type GeoWrite, GeoWriteQueue } from '../world/geoHazards';
import { GeologySystem } from '../world/geology';
import { HeatSystem } from '../world/heat';
import { HeatWaveSystem } from '../world/heatWave';
import { LavaSystem } from '../world/lava';
import { SandStormSystem } from '../world/sandStorm';
import { SnowMeltSystem } from '../world/snowMelt';
import { WarmthSystem } from '../world/warmth';
import { WeatherSystem } from '../world/weatherSystem';
import { WindSystem } from '../world/wind';
import type { World } from '../world/world';

/** 荒芜的大陆：干燥应激作用的群系 */
export const WASTELAND_ARID_BIOMES: readonly string[] = ['wasteland', 'dead_forest', 'salt_flat'];

/** 历法时钟的结构端口：历法推进由调用方（Sky.update / WorldCalendar.update）负责 */
export interface SimClock {
  readonly dayTime: number;
  readonly daylight: number;
  readonly dayCount: number;
  /** 推进一个逻辑拍（秒） */
  update(dt: number): void;
}

/** 玩家的位置 / 光照接口（避免核心层依赖完整 Player 类） */
export interface SimPlayerProbe {
  readonly pos: { x: number; y: number; z: number };
  readonly eyeInWater: boolean;
  daylight: number;
  setBotany(botany: Botany): void;
}

export interface CoreSystemDeps {
  events: EventService;
  settings: Options;
  seed: number;
  world: World;
  registry: BlockRegistry;
  generator: DefaultGenerator;
  survival: SurvivalState;
  player: SimPlayerProbe;
  /** 实体列表提供者（火焰灼伤判定；与 FireSystem 契约一致） */
  getEntities: () => readonly FireEntityLike[];
  /** 历法真源；浏览器传 Sky（实现 SimClock），headless 传 WorldCalendar */
  clock: SimClock;
  /** 粒子端口；headless 传 NullParticles（fire 只在 enabled 时爆发） */
  particles: ParticlesLike;
  isMobile: boolean;
  /** 读档恢复标记：地质只恢复阶段表现，不重发 start 事件（避免重复排入地形破坏） */
  restoreFromSave?: boolean;
  /** 熔炉热源探测（温暖系统热路径）；缺省视为无燃烧中的熔炉 */
  isFurnaceHeatAt?: (x: number, y: number, z: number) => boolean;
  /** 玩家是否被不可移动的面板占用（营火「直接烤」）：占用时豁免火焰灼伤 */
  isPlayerBusy?: () => boolean;
}

export interface CoreSystemParts {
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
  /** 薄雪层融化（P5-12b）：环境行为，只扫玩家周围已生成区块 */
  snowMelt: SnowMeltSystem;
  /**
   * 分级水流模拟（生存模式更新 v1.6.14）：队列 / 预算有界，仅单人或主机权威推进；
   * 本机写库经 blockChangedHook 唤醒邻格，远端回放不触发（避免联机回环）。
   */
  fluids: FluidFlowSystem;
  /** 岩浆 / 熔岩喷涌（1.6.14）：灼伤 / 引燃 / 喷涌口触发 */
  lava: LavaSystem;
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

export function buildCoreSystems(deps: CoreSystemDeps): CoreSystemParts {
  const {
    events,
    settings,
    seed,
    world,
    registry,
    generator,
    survival,
    player,
    getEntities,
    clock,
    particles,
    isMobile,
  } = deps;

  const playerPos = () => player.pos;
  const clockDayCount = () => clock.dayCount;
  const clockDaylight = () => clock.daylight;

  // 前置声明：warmth 的 environmentPenalty 延迟读 weather.current
  let weather!: WeatherSystem;

  const coldWave = new ColdWaveSystem({ seed, getTime: () => ({ dayCount: clockDayCount() }), events });
  coldWave.enabled = settings.weather && settings.coldWave;
  /** 寒潮强度真源：总闸关闭时一律为 0，三处消费（温暖 / 冻伤 / 天候）共用 */
  const coldWaveIntensity = () => (coldWave.enabled ? coldWave.current.intensity : 0);

  // 热浪系统：镜像寒潮的确定性周期灾害，中暑节拍 / HUD 共用同一份强度
  const heatWave = new HeatWaveSystem({ seed, getTime: () => ({ dayCount: clockDayCount() }), events });
  heatWave.enabled = settings.weather && settings.heatWave;
  const heatWaveIntensity = () => (heatWave.enabled ? heatWave.current.intensity : 0);

  // 沙尘暴系统（荒芜的大陆）
  const dustStorm = new DustStormSystem({ seed, getTime: () => ({ dayCount: clockDayCount() }), events });
  dustStorm.enabled = settings.weather && settings.dustStorm;
  const dustStormIntensity = () => (dustStorm.enabled ? dustStorm.current.intensity : 0);

  // 沙暴系统（沙漠与绿洲）
  const sandStorm = new SandStormSystem({ seed, getTime: () => ({ dayCount: clockDayCount() }), events });
  sandStorm.enabled = settings.weather && settings.sandStorm;
  const sandStormIntensity = () => (sandStorm.enabled ? sandStorm.current.intensity : 0);

  // 地质活动（地脉苏醒）：地震 / 火山 / 海啸共用一份应力真源
  const geology = new GeologySystem({
    seed,
    getTime: () => ({ dayCount: clockDayCount() }),
    getFocus: () => ({ x: playerPos().x, z: playerPos().z }),
    classify: (x, z) => classifyZone(generator.biomeAt?.(x, z) ?? 'ocean'),
    // 读档只恢复阶段表现，不重发 start 事件 → 不重复排入地形破坏
    restoreFromSave: deps.restoreFromSave ?? false,
    events,
  });
  geology.enabled = settings.weather && settings.geology;

  /** 分帧写入队列：灾害集中改写不会一次性拉爆脏区块 / Greedy 重网格 */
  const geoQueue = new GeoWriteQueue();
  const geoTransient: GeoWrite[] = [];
  const geoDamageAcc = { value: 0 };

  const applyGeoWrite = (w: GeoWrite): void => {
    // 关键守卫：未生成区块直接跳过。否则 world.setBlock → ensureChunk 会在主线程
    // 同步跑一遍完整地形生成，绕过流式管线与背压，一帧内拉爆。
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
      // 燃烧中的熔炉也是热源：逐格探测是温暖系统热路径，探针由组装根注入
      return deps.isFurnaceHeatAt?.(x, y, z) ?? false;
    },
    environmentPenalty: () =>
      environmentPenalty(
        weather.current.kind,
        seasonAt(clockDayCount()),
        clockDaylight(),
        isSheltered(),
        settings.weather,
        coldWaveIntensity(),
      ) + altitudeColdPenalty(playerPos().y, isSheltered()),
  });

  // 天候系统：确定性天气 + 统一变暗真源；快照写在 weather.current
  weather = new WeatherSystem({
    seed,
    getTime: () => ({ dayCount: clockDayCount(), daylight: clockDaylight() }),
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
      season: seasonAt(clockDayCount()),
      daylight: clockDaylight(),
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
      daylight: clockDaylight(),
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
      daylight: clockDaylight(),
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
      daylight: clockDaylight(),
      sheltered: isSheltered(),
      inWater: inWaterAt(),
      enabled: settings.weather,
      storm: sandStormIntensity(),
    }),
  });

  // 风场系统：方向 / 强度 / 阵风的唯一运行时真源
  const wind = new WindSystem({
    seed,
    getTime: () => ({ dayCount: clockDayCount() }),
    season: (day) => seasonAt(day),
  });

  // 氛围系统（感官沉浸层）：把历法 / 天候 / 风 / 潮汐 / 日照 / 局部空间汇总为只读快照
  const atmosphere = new AtmosphereSystem({
    seed,
    getTime: () => ({ dayCount: clockDayCount(), dayTime: clock.dayTime, daylight: clockDaylight() }),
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

  const botany = new Botany(world, registry, seed, events, { isMobile });
  player.setBotany(botany);
  for (const rule of DESERT_PLANT_RULES) botany.registerRule(rule);
  botany.setWindProvider(() => wind.current);

  // 薄雪层融化（P5-12b）：总闸随「天气与季节」，与寒冷 / 中暑同口径
  const snowMelt = new SnowMeltSystem({
    world,
    registry,
    seed,
    temperatureAt: (x, z) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
    daylight: () => clockDaylight(),
    isEnabled: () => settings.weather,
  });

  // 分级水流模拟：读档回放不触发 hook 的水体由 listChunks 低强度轮询唤醒；主从推进闸在 frame.ts。
  const fluids = new FluidFlowSystem({
    registry,
    access: {
      getBlock: (x, y, z) => world.getBlock(x, y, z),
      setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
      isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
    },
    listChunks: () => Array.from(world.chunks.values()),
    // 水流冲走的十字面装饰按方块自身掉落表结算（确定性取第一条满概率掉落，'self' 归一为方块名）
    onWash: (_x, _y, _z, def) => {
      if (!survival.isSurvival) return;
      const drop = def.drops.find((d) => (d.chance ?? 1) >= 1 && !d.nightOnly);
      if (!drop) return;
      survival.addDrop(drop.name === 'self' ? def.name : drop.name, drop.count ?? 1);
    },
  });
  const prevBlockChangedHook = world.blockChangedHook;
  world.blockChangedHook = (x, y, z, oldId, newId) => {
    prevBlockChangedHook?.(x, y, z, oldId, newId);
    fluids.onBlockChanged(x, y, z, oldId, newId);
  };

  const fire = new FireSystem({
    world,
    registry,
    events,
    particles,
    hurtPlayer: (amount: number, cause: string) => survival.damage(amount, cause),
    getEntities,
    isPlayerBusy: deps.isPlayerBusy ?? (() => false),
  });

  // 岩浆 / 喷涌（1.6.14）：与火焰同口径，总闸随「天气与季节」
  const lava = new LavaSystem({
    world,
    registry,
    events,
    particles,
    hurtPlayer: (amount: number, cause: string) => survival.damage(amount, cause),
    getEntities,
    isPlayerBusy: deps.isPlayerBusy ?? (() => false),
    getDay: () => clockDayCount(),
    seed,
  });
  lava.enabled = settings.weather;

  return {
    fire,
    lava,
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
    fluids,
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

/** 地质事件结束时清空瞬时水面与伤害节拍（供 sim / frame 复用） */
export function resetGeoTransient(parts: CoreSystemParts): void {
  if (parts.geoTransient.length > 0) {
    parts.geoQueue.enqueue(clearTransientWrites(parts.geoTransient));
    parts.geoTransient.length = 0;
  }
  parts.geoDamageAcc.value = 0;
}
