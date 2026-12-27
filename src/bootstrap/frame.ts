/**
 * 帧系统层：把各领域 update 闭包按 phase / priority / tier 注册到软预算调度器，
 * 并注册唯一的引擎系统 `frame`。
 *
 * 顺序与原装配根完全一致：input → simulate（天空 / 天气 / 光照 / 灾害 / 区块 / 玩法 /
 * 风 / 生态 / 粒子 / 火 / 温暖 / 寒冷）→ post（UI / 远平面 / 动态分辨率 / 后处理）。
 * 每个系统只在需要时读 `session.mode`，暂停 / 死亡 / 加载期间不推进世界。
 */

import * as THREE from 'three';
import { deepstoneAmbienceInto } from '../audio/deepstoneSoundscape';
import { deepstoneMusicInto } from '../audio/deepstoneMusic';
import { emitDeepstoneMotes } from '../gfx/deepstoneMotes';
import { type MusicMood, musicMoodAt } from '../audio/music';
import { DEFAULT_SOUNDSCAPE, type SoundscapeParams, soundscapeAt } from '../audio/soundscape';
import { GEO } from '../core/tuning';
import { professionDef } from '../core/village';
import { canPickup } from '../entity/basketball';
import { canWritePlayerCamera } from '../photo/photoFrames';
import { isHeatSource } from '../player/cooking';
import { worldSimulationPolicy } from '../services/replay/policy';
import {
  deepstoneDebugInto,
  deepstoneDebugLine,
  makeDeepstoneDebugBuffer,
  makeDeepstoneDebugSnapshot,
} from './deepstoneDebug';
import { makeDeepstoneSenseBuffer, senseDeepstoneInto } from '../world/deepstoneSense';
import { makeDeepstoneMoteBuffer, makeMoteEmission } from '../world/deepstoneMotes';
import { makeCaveMobResolver } from '../world/deepstoneSpawns';
import { seasonAt, weatherAt } from '../world/ecology';
import type { BaseParts } from './base';
import type { EntityParts } from './entities';
import type { UiMutableState } from './hud';
import type { LaunchState } from './launch';
import type { PanelParts } from './panels';
import type { GameSession } from './session';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { WorldParts } from './world';

export interface FrameDeps {
  base: BaseParts;
  launch: LaunchState;
  worldParts: WorldParts;
  survivalParts: SurvivalParts;
  entityParts: EntityParts;
  systemParts: SystemParts;
  panels: PanelParts;
  session: GameSession;
  state: UiMutableState;
}

export function registerFrameSystems(deps: FrameDeps): void {
  const { base, launch, worldParts, survivalParts, entityParts, systemParts, panels, session } = deps;
  const { engine, services, input, sound, particles, postFx, weatherParticles, qualityGovernor } = base;
  const { world, generator, chunks, sky } = worldParts;
  const { registry } = worldParts;
  const { survival, smelting, cooking } = survivalParts;
  const { player, entities, drops, arrows, falling, tntList, aiService } = entityParts;
  const {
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
    flowerParticles,
    leafParticles,
    paintingRenderer,
    geoQueue,
    geoDamageAcc,
    applyGeoWrite,
  } = systemParts;
  const { furnacePanel, photo } = panels;
  const hud = session.hud;
  const { settings } = launch;
  const scheduler = services.scheduler;

  // 焕然视效体积光：复用的太阳投影向量，避免每帧分配（project 会原地改写，故用副本）
  const sunWorld = new THREE.Vector3();
  const sunNdc = new THREE.Vector3();
  const sunScreenUv = new THREE.Vector2();

  // AI 每帧帧上下文复用对象（AIService.update 只读取、不持有）：避免每帧新建字面量
  const aiFrameCtx = { playerPos: player.pos, daylight: 1, playerDead: false };

  // 实体帧上下文 / 种群刷新参数复用对象（EntityManager.update / maintainPopulation 均只同步读取、
  // 不持有）：与上方 aiFrameCtx 同理，省去每帧新建字面量与闭包。可变字段在调用点逐帧刷新。
  const entityFrameCtx = {
    playerPos: player.pos,
    daylight: 1,
    playerDead: false,
    playing: true,
    hurtPlayer: (amount: number, cause: string, kind?: 'attack') => survival.damage(amount, cause, true, kind),
    explode: (x: number, y: number, z: number, radius: number) => session.explode(x, y, z, radius),
  };
  const titleEntityFrameCtx = {
    playerPos: player.pos,
    daylight: 1,
    playerDead: true,
    playing: false,
    hurtPlayer: () => false,
    explode: () => {},
  };
  // 深岩之脉感知层：复用缓冲，逐帧零分配（只在 ?deepstone=1 时驱动）
  const deepstoneBuf = makeDeepstoneSenseBuffer();
  // P7 声景调制复用缓冲：deepstoneAmbienceInto 逐帧覆盖，零分配
  const ambienceBuf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
  // P8 氛围粒子：累加器与发射参数都在调用方缓冲里，逐帧零分配
  const deepstoneMoteBuf = makeDeepstoneMoteBuffer();
  const moteOut = makeMoteEmission();
  // P9 音乐层复用缓冲：deepstoneMusicInto 逐帧覆盖，零分配
  const musicBuf: MusicMood = musicMoodAt(atmosphere.current);
  // P10 F3 诊断：缓冲与节流累加器都在调用方持有，5Hz 才生成一次字符串
  const debugBuf = makeDeepstoneDebugBuffer();
  const debugSnap = makeDeepstoneDebugSnapshot();
  let deepstoneDebugAcc = 0;

  const populationOpts = {
    survival: true,
    daylight: 1,
    flowerAt: (x: number, y: number, z: number) => botany.isFlowerAt(x, y, z),
    wet: false,
    biomeAt: (x: number, z: number) => generator.columnInfo?.(x, z)?.biome ?? 'ocean',
    /** 深岩之脉：仅 ?deepstone=1 赋值；一次绑定 seed 与复用缓冲，逐帧零分配 */
    caveMobAt: undefined as ((x: number, y: number, z: number) => string | null) | undefined,
  };
  if (launch.deepstone) {
    populationOpts.caveMobAt = makeCaveMobResolver(launch.seed, (id) => !!entities.getType(id));
  }

  // ---- 标题电影镜头 ----
  const cinematic = (t: number) => {
    const c = player.pos;
    const a = t * 0.05;
    engine.camera.position.set(c.x + Math.cos(a) * 17, c.y + 9 + Math.sin(t * 0.021) * 2.5, c.z + Math.sin(a) * 17);
    engine.camera.lookAt(c.x, c.y + 2.5, c.z);
  };

  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: () => session.processEdges() });
  scheduler.add({ name: 'photo', phase: 'input', priority: 10, update: (dt) => photo.update(dt) });

  scheduler.add({
    name: 'sky',
    phase: 'simulate',
    priority: 0,
    update: (dt, t) => {
      // 暂停 / 死亡 / 加载时不推进昼夜，避免回到游戏后时间跳变
      if (session.mode === 'playing' || session.mode === 'title') sky.update(dt, t);
    },
  });
  scheduler.add({
    name: 'weather',
    phase: 'simulate',
    priority: 1,
    update: (dt, t) => {
      if (session.mode !== 'playing') return;
      weather.update(dt, t);
      // 写入 sky 供实体光 / 云雾使用：sky.update 在上一帧已读过前一份快照，
      // 天气以 0.4s 量级平滑变化，一帧延迟无感。
      sky.weather = weather.current;
      weatherParticles.setWeather(weather.current);
      fire.rainTick(weather.current.form === 'rain' ? weather.current.intensity : 0);
    },
  });
  scheduler.add({
    name: 'light',
    phase: 'simulate',
    priority: 2,
    update: () => {
      // 光照 BFS 真分帧：initChunk / setBlocks 只跑一个预算，剩余队列在这里逐帧续接。
      world.light.step(2);
      world.light.flush();
    },
  });
  scheduler.add({
    name: 'coldWave',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进寒潮，避免回到游戏后时间跳变
      if (session.mode !== 'playing') return;
      coldWave.update(dt);
      heatWave.update(dt);
      dustStorm.update(dt);
      // 沙暴与沙尘暴同一灾害调度阶段推进（确定性周期，seed + 游戏日派生）
      sandStorm.update(dt);
    },
  });
  scheduler.add({
    name: 'geology',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      if (session.mode !== 'playing') return;
      geology.update(dt);
      // 总闸关闭：尚未落盘的持久改写不再执行，避免「关了开关地形还在变」；
      // 只保留瞬时水面的 air 写回（update 刚发的 end 事件会排入），防止残留水块。
      if (!geology.enabled && geoQueue.length > 0) {
        const cleanup = geoQueue.peek().filter((w) => !w.record && w.material === 'air');
        geoQueue.clear();
        geoQueue.enqueue(cleanup);
      }
      // 分帧消费写入队列：事件同帧排入大量条目也只按预算改写
      geoQueue.step(GEO.writesPerFrame, applyGeoWrite);
      // 生存挑战：主震范围内按节拍掉血（走 survival.damage 的无敌帧）
      const snap = geology.current;
      if (snap.phase !== 'active' || snap.kind === 'none') {
        geoDamageAcc.value = 0;
        return;
      }
      const dx = player.pos.x - snap.epicenter.x;
      const dz = player.pos.z - snap.epicenter.z;
      if (Math.hypot(dx, dz) > GEO.damageRadius) return;
      geoDamageAcc.value += dt;
      if (geoDamageAcc.value >= GEO.damageInterval) {
        geoDamageAcc.value = 0;
        survival.damage(GEO.damage, '地震', true, 'quake');
      }
    },
  });
  scheduler.add({
    name: 'chunks',
    phase: 'simulate',
    priority: 2,
    update: (dt) => {
      chunks.setCenter(player.pos.x, player.pos.z);
      // 只有 playing 帧推进「游玩时间」：暂停（面板 / 菜单）与 loading 不算，
      // 限时刷新增生不会因开着界面而流失寿命（逻辑时钟 world.time 仍每帧推进）
      chunks.timeAdvances = session.mode === 'playing';
      chunks.update(dt);
    },
  });
  scheduler.add({
    name: 'gameplay',
    phase: 'simulate',
    priority: 3,
    update: (dt, t) => {
      // 手柄每帧轮询：暂停时也要读 Start 键（processEdges 处理恢复）
      input.pollGamepad(dt);
      // 联机访客不本地推进生物 / 掉落物 / AI：生成、移动与死亡一律由宿主结算后经实体帧下发
      if (worldSimulationPolicy.simulateWorldSystems) {
        // 箭矢命中同样只在宿主侧结算：否则访客会把冻结实体的 hp 打空
        arrows.update(dt, session.mode === 'playing');
        drops.update(dt, player.pos, session.mode === 'playing');
      }
      if (session.mode === 'playing') {
        // 冻结玩家而不是世界：摄影模式只跳过玩家更新（含玩家侧相机写入）
        if (!photo.active && canWritePlayerCamera(engine.cameraOwner)) player.update(dt);
        // 攻击蓄力条每帧同步（只读玩家蓄力值，暂停 / 摄影模式同样安全）
        hud.setAttackCharge(player.isDrawingBow ? player.bowCharge : player.attackCharge);
        // 以下系统会改世界：联机访客跳过本地推进，避免两端各跑一条时间线而分歧
        if (worldSimulationPolicy.simulateWorldSystems) {
          aiFrameCtx.playerPos = player.pos;
          aiFrameCtx.daylight = sky.daylight;
          aiFrameCtx.playerDead = survival.dead;
          aiService.update(dt, aiFrameCtx);
          entityFrameCtx.playerPos = player.pos;
          entityFrameCtx.daylight = sky.daylight;
          entityFrameCtx.playerDead = survival.dead;
          entities.update(dt, entityFrameCtx);
          // 篮球走近自动拾取（倒序原地遍历：despawn 会删除元素，倒序不受索引位移影响）
          const entityList = entities.entities;
          for (let ei = entityList.length - 1; ei >= 0; ei--) {
            const e = entityList[ei];
            if (!e || e.type.id !== 'basketball') continue;
            const dx = e.pos.x - player.pos.x;
            const dz = e.pos.z - player.pos.z;
            const dy = e.pos.y - player.pos.y;
            const speed = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
            if (!canPickup(Math.hypot(dx, dz), dy, speed, e.pickupCooldown)) continue;
            const { x, y, z } = e.pos;
            entities.despawn(e);
            const picked = survival.addItem('basketball', 1);
            sound.pickup();
            if (picked) hud.toast('篮球已收回');
            services.events.emit('basketball:pickup', { x, y, z });
          }
          populationOpts.survival = survival.isSurvival;
          populationOpts.daylight = sky.daylight;
          populationOpts.wet = weather.current.form !== 'none';
          entities.maintainPopulation(dt, player.pos, populationOpts);
          // 深岩之脉感知 / HUD / 氛围粒子已提到独立的只读调度点 deepstoneSense
          // （联机访客侧同样生效），此处只保留会改世界的系统。
          for (let ti = tntList.length - 1; ti >= 0; ti--) {
            const tnt = tntList[ti];
            tnt.update(dt);
            if (tnt.done) tntList.splice(ti, 1);
          }
          falling.update(dt);
        }
        // 熔炉随游戏推进：燃烧 / 进度 / 产出（暂停时不推进，与昼夜同规则）
        smelting.tick(dt);
        furnacePanel.refresh();
        // 汤锅（农夫乐事）：正下方是灶台 / 营火才受热；出菜发事件并标脏
        cooking.tick(
          dt,
          (x, y, z) => isHeatSource(registry.get(world.getBlock(x, y - 1, z)).name),
          (x, y, z, recipe) => {
            services.events.emit('kitchen:cooked', { x, y, z, recipe: recipe.output, output: recipe.output, count: 1 });
            session.markDirty();
          },
        );
      } else if (session.mode === 'title') {
        cinematic(t);
        if (worldSimulationPolicy.simulateWorldSystems) {
          titleEntityFrameCtx.playerPos = player.pos;
          titleEntityFrameCtx.daylight = sky.daylight;
          entities.update(dt, titleEntityFrameCtx);
        }
      }
    },
  });
  // 深岩之脉：地下带感知 / HUD / 氛围粒子的**只读**调度点。
  // 审查修复：原实现把感知更新塞在 gameplay 的 `simulateWorldSystems` 块里，
  // 联机访客侧整块跳过 → 横幅 / 暗角 / 声景恒地表态。感知只读 (seed, 玩家坐标) +
  // 复用缓冲，不写世界、不改实体、不推进时间线，访客本地计算与宿主一致。
  // 审查修复（第二轮）：注册在 gameplay **之后**、atmosphere **之前**（同 phase / priority，
  // seq 居中）。同优先级按注册序执行，因此感知读到的是本帧 `player.update` 之后的
  // 玩家位置（与第一版内联在 gameplay 内时一致，不再滞后一帧），声景系统仍能读到本帧结果，
  // 不再依赖跨系统的隐式执行顺序。
  scheduler.add({
    name: 'deepstoneSense',
    phase: 'simulate',
    priority: 3,
    update: (dt) => {
      if (session.mode !== 'playing' || !launch.deepstone) {
        // 非游玩态清掉附加行，避免暂停 / 死亡后 F3 残留上一帧的深岩信息
        hud.setDeepstoneDebug(null);
        return;
      }
      const sense = senseDeepstoneInto(
        deepstoneBuf,
        launch.seed,
        world.planet.wrapBlock(player.pos.x),
        player.pos.y,
        world.planet.wrapBlock(player.pos.z),
        dt,
        deepstoneBuf.result.adapt,
      );
      hud.setDeepstoneSense(sense);
      // P8 氛围粒子：纯表现，交给既有粒子池（单 draw call，不新增系统 / 材质）
      emitDeepstoneMotes(
        deepstoneMoteBuf,
        moteOut,
        sense,
        launch.seed,
        player.pos.x,
        player.pos.y,
        player.pos.z,
        dt,
        particles,
      );
      // P10 F3 可观测：与 session 的 0.2s 诊断节流同频，只在 debugOn 时附加一行
      deepstoneDebugAcc += dt;
      if (deepstoneDebugAcc >= 0.2) {
        deepstoneDebugAcc = 0;
        if (session.debugOn) {
          const snap = deepstoneDebugInto(
            debugBuf,
            debugSnap,
            sense,
            launch.seed,
            world.planet.wrapBlock(player.pos.x),
            player.pos.y,
            world.planet.wrapBlock(player.pos.z),
          );
          hud.setDeepstoneDebug(deepstoneDebugLine(snap));
        } else {
          hud.setDeepstoneDebug(null);
        }
      }
    },
  });

  scheduler.add({
    name: 'wind',
    phase: 'simulate',
    priority: 0,
    update: (dt) => {
      // 暂停 / 死亡时不推进风场，避免恢复瞬间相位跳变；标题屏仍可看到花海摆动
      if (session.mode !== 'playing' && session.mode !== 'title') return;
      wind.update(dt);
      chunks.setWind(wind.current);
      flowerParticles.setWind(wind.current);
      leafParticles.setWind(wind.current);
      weatherParticles.setWind(wind.current);
      flowerParticles.daylight = sky.daylight;
      flowerParticles.setFocus(player.pos.x, player.pos.y, player.pos.z);
    },
  });
  scheduler.add({
    name: 'atmosphere',
    phase: 'simulate',
    priority: 3,
    update: (dt) => {
      const playing = session.mode === 'playing';
      // 氛围快照：只在世界推进时采样（标题屏也采样，暂停 / 死亡 / 加载冻结）
      if (playing || session.mode === 'title') {
        atmosphere.update(dt);
        const atmo = atmosphere.current;
        chunks.setSeason(atmo.seasonMix);
        sky.atmosphere = atmo;
        leafParticles.setAutumn(atmo.seasonMix.autumn);
        leafParticles.setDaylight(atmo.daylight);
        leafParticles.setFocus(player.pos.x, player.pos.y, player.pos.z);
      }
      const atmo = atmosphere.current;
      // 环境声景 / 留白流 BGM：只在游玩中发声，暂停 / 标题 / 死亡 / 加载统一淡出，恢复后淡入
      const ambience = soundscapeAt(atmo);
      // 深岩之脉 P7：只在游玩中、开关开启时用感知层结果调制声景参数。
      // deepstoneBuf.result 由同 phase / priority 且更早注册的 deepstoneSense 只读调度点本帧写入；
      // 暂停 / 标题 / 死亡时传原 params，避免读到上一帧残留（updateAmbience 自身也会淡出）。
      sound.updateAmbience(
        launch.deepstone && playing
          ? deepstoneAmbienceInto(ambience, deepstoneBuf.result, ambienceBuf)
          : ambience,
        dt,
        playing,
      );
      const mood = musicMoodAt(atmo);
      // P9 音乐层：与声景共用同一条带插值曲线；条件完全一致，关闭态传原 mood
      sound.updateMusic(
        dt,
        launch.deepstone && playing ? deepstoneMusicInto(mood, deepstoneBuf.result, musicBuf) : mood,
        playing,
      );
    },
  });
  scheduler.add({
    name: 'botany',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进生态，避免回到游戏时世界突然变化
      if (session.mode !== 'playing') return;
      player.daylight = sky.daylight;
      if (worldSimulationPolicy.simulateWorldSystems) {
        botany.update(dt, player.pos.x, player.pos.z, sky.daylight, {
          day: sky.dayCount,
          season: seasonAt(sky.dayCount),
          weather: weatherAt(launch.seed, sky.dayCount),
        });
      }
    },
  });
  scheduler.add({
    name: 'paintings',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // 事件驱动：没有画 / 没有变化时内部只做一次整数比较
      paintingRenderer.update(dt);
    },
  });
  scheduler.add({
    name: 'particles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => particles.update(dt),
  });
  scheduler.add({
    name: 'flowerParticles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => flowerParticles.update(dt),
  });
  scheduler.add({
    name: 'leafParticles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => leafParticles.update(dt),
  });
  scheduler.add({
    name: 'weatherParticles',
    phase: 'simulate',
    priority: 6,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => weatherParticles.update(dt),
  });
  scheduler.add({
    name: 'fire',
    phase: 'simulate',
    priority: 7,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进火焰；联机访客由宿主同步火焰结果
      if (session.mode !== 'playing') return;
      if (worldSimulationPolicy.simulateWorldSystems) fire.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'warmth',
    phase: 'simulate',
    priority: 8,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进温暖
      if (session.mode !== 'playing') return;
      warmth.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'cold',
    phase: 'simulate',
    priority: 9,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进寒冷
      if (session.mode !== 'playing') return;
      cold.update(dt);
      heat.update(dt);
      aridity.update(dt);
      desertHeat.update(dt);
    },
  });

  // 村民在岗环境粒子：纯表现层，低频、少量、按职业色在工作站上方冒一簇；
  // 受设置项「粒子效果」与「村庄内容」双重门控，关闭时不产生任何粒子。
  let ambienceTimer = 0;
  scheduler.add({
    name: 'villageAmbience',
    phase: 'simulate',
    priority: 10,
    update: (dt) => {
      if (session.mode !== 'playing') return;
      if (!settings.villageContent || !particles.enabled) return;
      ambienceTimer -= dt;
      if (ambienceTimer > 0) return;
      ambienceTimer = 0.9;
      for (const e of entities.entities) {
        if (!e.working || !e.station || !e.profession) continue;
        const def = professionDef(e.profession);
        if (!def) continue;
        const y = world.surfaceHeight(e.station.x, e.station.z);
        particles.burst(
          e.station.x + 0.5,
          y + 1.3,
          e.station.z + 0.5,
          [def.particle[0], def.particle[1], def.particle[2]],
          4,
          0.18,
          0.9,
          0.8,
        );
      }
    },
  });

  scheduler.add({
    name: 'ui',
    phase: 'post',
    priority: 0,
    update: (dt) => session.updateUiFrame(dt),
  });

  scheduler.add({
    name: 'farplane',
    phase: 'post',
    priority: 1,
    update: () => {
      // 天穹半径 460 / 星空 430 / 日月 400 必须留在视锥内，下限不能小于 520
      const far = Math.max(520, chunks.renderDistance * 16 * 1.3);
      if (Math.abs(engine.camera.far - far) > 1) {
        engine.camera.far = far;
        engine.camera.updateProjectionMatrix();
      }
    },
  });
  scheduler.add({
    name: 'quality',
    phase: 'post',
    priority: 2,
    update: () => {
      if (session.mode !== 'playing') return;
      if (settings.quality !== 'auto' || !settings.dynamicResolution) return;
      const scale = qualityGovernor.update(base.rawFrame.value);
      if (Math.abs(scale - engine.qualityScale) > 1e-6) engine.setQualityScale(scale);
    },
  });
  scheduler.add({
    name: 'post-fx',
    phase: 'post',
    priority: 9,
    update: (dt) => {
      // 焕然视效：天空饱和度 / 光晕 / 星空随档位平滑联动（0 档完全回到原版天空）
      const skyCinematicTarget = postFx.preset === 'vivid' ? 1 : 0;
      sky.cinematicBlend += (skyCinematicTarget - sky.cinematicBlend) * Math.min(1, dt * 4);
      if (Math.abs(sky.cinematicBlend - skyCinematicTarget) < 0.002) sky.cinematicBlend = skyCinematicTarget;
      if (!postFx.active) return;
      const vs = sky.visualState();
      const sunDir = sky.sunDirection(sunWorld);
      postFx.setMood(
        {
          daylight: vs.daylight,
          weatherDarkness: vs.weatherDarkness,
          flash: vs.weatherFlash,
          sunElevation: sunDir.y,
        },
        dt,
      );
      // ?atmos=legacy / ?rt=off 门控：夜间暖色 tint 关闭
      postFx.setAtmosphereFlags(launch.legacyAtmosphere ?? false, launch.rayTracingOff ?? false);
      // 太阳屏幕投影（体积光束中心）：世界点 = 相机位置 + 方向×400，与 Sky 的太阳贴图同轴
      sunNdc.copy(engine.camera.position).addScaledVector(sunDir, 400).project(engine.camera);
      sunScreenUv.set(sunNdc.x * 0.5 + 0.5, sunNdc.y * 0.5 + 0.5);
      const inFront =
        sunNdc.z > -1 && sunNdc.z < 1 && sunNdc.x > -1.6 && sunNdc.x < 1.6 && sunNdc.y > -1.6 && sunNdc.y < 1.6;
      postFx.setSunScreen(sunScreenUv, inFront && sunDir.y > -0.08 ? 1 : 0);
      // 入水扭曲与天空的水下大气、HUD 叠层共用同一真源 player.eyeInWater
      postFx.setUnderwater(player.eyeInWater && (session.mode === 'playing' || session.mode === 'paused') ? 1 : 0);
    },
  });

  // ---- 调度器驱动：唯一引擎系统，按阶段 / 优先级 / 软帧预算跑全部业务系统 ----
  engine.addSystem({
    name: 'frame',
    update: (dt, t) => scheduler.update(dt, t),
  });
}
