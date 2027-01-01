/**
 * 帧系统层（浏览器装配路径）：把逻辑模拟与表现副作用组装到软预算调度器。
 *
 * 逻辑推进已抽到 `bootstrap/sim.ts`（headless 服务端共用）：本模块只补三件事——
 * ① 用真实表现对象实现 SimFx 钩子；② 注册纯表现系统（粒子 / 画 / UI / 远平面）；
 * ③ 注册 input 与标题电影镜头。注册顺序与原装配根一致，行为保持不变。
 */

import { musicMoodAt } from '../audio/music';
import { soundscapeAt } from '../audio/soundscape';
import { professionDef } from '../core/village';
import { canWritePlayerCamera } from '../photo/photoFrames';
import { worldSimulationPolicy } from '../services/replay/policy';
import type { BaseParts } from './base';
import type { EntityParts } from './entities';
import type { UiMutableState } from './hud';
import type { LaunchState } from './launch';
import type { PanelParts } from './panels';
import type { GameSession } from './session';
import { registerSimulation, type SimFx, type SimulationDeps } from './sim';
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
  const { engine, services, input, sound, particles, weatherParticles } = base;
  const { world, generator, chunks, sky } = worldParts;
  const { registry } = worldParts;
  const { survival, smelting, cooking } = survivalParts;
  const { player, entities, drops, arrows, falling, tntList, aiService } = entityParts;
  // 本文件只负责表现接线：逻辑系统推进在 bootstrap/sim.ts（headless 共用）
  const {
    fluids,
    flowerParticles,
    leafParticles,
    paintingRenderer,
    itemFrameRenderer,
    armorStandRenderer,
    beaconBeamRenderer,
  } = systemParts;
  const { furnacePanel, photo } = panels;
  const hud = session.hud;
  const { settings } = launch;
  const scheduler = services.scheduler;

  // ---- 逻辑模拟（与 headless 服务端同一份推进），表现副作用经 fx 回灌 ----
  const fx: SimFx = {
    canUpdatePlayer: () => !photo.active && canWritePlayerCamera(engine.cameraOwner),
    attackCharge: (v) => hud.setAttackCharge(v),
    pickup: () => sound.pickup(),
    toast: (message) => hud.toast(message),
    furnaceRefresh: () => furnacePanel.refresh(),
    weatherVisual: (weather) => {
      sky.weather = weather;
      weatherParticles.setWeather(weather);
    },
    windVisual: (wind, focus, daylight) => {
      chunks.setWind(wind);
      flowerParticles.setWind(wind);
      leafParticles.setWind(wind);
      weatherParticles.setWind(wind);
      flowerParticles.daylight = daylight;
      flowerParticles.setFocus(focus.x, focus.y, focus.z);
    },
    seasonVisual: (atmosphere, focus) => {
      chunks.setSeason(atmosphere.seasonMix);
      sky.atmosphere = atmosphere;
      leafParticles.setAutumn(atmosphere.seasonMix.autumn);
      leafParticles.setDaylight(atmosphere.daylight);
      leafParticles.setFocus(focus.x, focus.y, focus.z);
    },
    ambienceAudio: (atmosphere, dt, playing) => {
      sound.updateAmbience(soundscapeAt(atmosphere), dt, playing);
      sound.updateMusic(dt, musicMoodAt(atmosphere), playing);
    },
    paintingUpdate: (dt) => paintingRenderer.update(dt),
  };

  const simDeps: SimulationDeps = {
    scheduler,
    registry,
    generator,
    world,
    chunks,
    clock: sky,
    events: services.events,
    player,
    entities,
    drops,
    arrows,
    falling,
    tntList,
    aiService,
    survival,
    smelting,
    cooking,
    systems: systemParts,
    seed: launch.seed,
    session,
    input,
    simulateWorldSystems: worldSimulationPolicy.simulateWorldSystems,
    fx,
  };
  registerSimulation(simDeps);

  // ---- 输入 ----
  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: () => session.processEdges() });
  scheduler.add({ name: 'photo', phase: 'input', priority: 10, update: (dt) => photo.update(dt) });

  // ---- 标题电影镜头 ----
  const cinematic = (t: number) => {
    const c = player.pos;
    const a = t * 0.05;
    engine.camera.position.set(c.x + Math.cos(a) * 17, c.y + 9 + Math.sin(t * 0.021) * 2.5, c.z + Math.sin(a) * 17);
    engine.camera.lookAt(c.x, c.y + 2.5, c.z);
  };
  scheduler.add({
    name: 'cinematic',
    phase: 'simulate',
    priority: 3,
    update: (_dt, t) => {
      if (session.mode === 'title') cinematic(t);
    },
  });

  // ---- 画渲染器（事件驱动；headless 由 fx.paintingUpdate 缺省跳过） ----
  scheduler.add({
    name: 'fluids',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      // 单人 / 联机主机权威推进；暂停或访客模式禁用并清空队列，访客只回放宿主 setBlock
      const canSim = session.mode === 'playing' && worldSimulationPolicy.simulateWorldSystems;
      fluids.enabled = canSim;
      if (!canSim) {
        fluids.clearQueue();
        return;
      }
      fluids.update(dt);
    },
  });
  scheduler.add({
    name: 'paintings',
    phase: 'simulate',
    priority: 4,
    update: (dt) => fx.paintingUpdate?.(dt),
  });

  // ---- 粒子（纯表现，软预算可降级） ----
  scheduler.add({
    name: 'itemFrames',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // P6 展示框：与画同口径的事件驱动更新
      itemFrameRenderer.update(dt);
    },
  });
  scheduler.add({
    name: 'armorStands',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // P6 盔甲架：revision 事件驱动，静止时只有一次整数比较
      armorStandRenderer.update(dt);
    },
  });
  scheduler.add({
    name: 'beaconBeams',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // P8-A 信标：revision 驱动重建 + 光柱呼吸透明度；无激活信标时近零开销
      beaconBeamRenderer.update(dt);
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

  // ---- post ----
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

  // ---- 调度器驱动：唯一引擎系统，按阶段 / 优先级 / 软帧预算跑全部业务系统 ----
  engine.addSystem({
    name: 'frame',
    update: (dt, t) => scheduler.update(dt, t),
  });
}
