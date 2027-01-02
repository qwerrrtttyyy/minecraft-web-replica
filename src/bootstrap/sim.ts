/**
 * 模拟层：把「推进一个逻辑拍」需要的全部系统与门控集中注册到软帧预算调度器。
 *
 * 从 `bootstrap/frame.ts` 抽出（P0 headless 服务端）：本层**不做任何表现**
 * （音频 / 粒子 / HUD / 相机 / 天空网格），只推进世界与玩法状态；所有表现副作用
 * 经 `SimFx` 可选钩子回灌，headless 侧一律缺省（no-op），浏览器侧由 frame.ts 接线。
 * 这样 Node CLI 与浏览器在同一 seed / 同一初始状态下跑出一致的世界。
 */

import type { AIService } from '../ai/AIService';
import { GEO } from '../core/tuning';
import { canPickup } from '../entity/basketball';
import type { DropManager } from '../entity/droppedItem';
import type { EntityManager } from '../entity/entity';
import type { FallingSystem } from '../entity/falling';
import type { ArrowManager } from '../entity/projectile';
import type { PrimedTnt } from '../entity/tnt';
import type { CookingPots } from '../player/cooking';
import { isHeatSource } from '../player/cooking';
import type { Player } from '../player/player';
import type { Smelting } from '../player/smelting';
import type { SurvivalState } from '../player/survival';
import type { EventService } from '../services/events';
import type { FrameScheduler } from '../services/perf';
import type { AtmosphereSnapshot } from '../world/atmosphere';
import type { BlockRegistry } from '../world/blocks';
import { seasonAt, weatherAt } from '../world/ecology';
import type { DefaultGenerator } from '../world/generator';
import type { WeatherSnapshot } from '../world/weather';
import type { WindSample } from '../world/wind';
import type { World } from '../world/world';
import type { CoreSystemParts, SimClock } from './coreSystems';

/** 会话模式（与 GameSession 的 Mode 同源，避免 sim 反向依赖 UI 装配） */
export type SimMode = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

/** 会话的最小契约：模式门控 + 世界爆炸结算 + 存档脏标记 */
export interface SimSession {
  mode: SimMode;
  explode(x: number, y: number, z: number, radius: number): void;
  markDirty(): void;
}

/** 区块调度的结构端口：浏览器传 ChunkManager，headless 传 LogicChunkManager */
export interface SimChunks {
  setCenter(x: number, z: number): void;
  timeAdvances: boolean;
  update(dt: number): void;
  /** 表现数据：渲染季相 / 风场 sway（headless 缺省） */
  setSeason?(mix: AtmosphereSnapshot['seasonMix']): void;
  setWind?(wind: WindSample): void;
}

/** 输入端口：只需每帧轮询手柄（键盘 / 触控由命令通道经 pushEdge 注入） */
export interface SimInput {
  pollGamepad(dt: number): void;
}

/**
 * 表现副作用钩子：全部可选。
 *
 * 为什么是钩子而不是注入空对象：这些副作用的「有没有」比「是什么」更重要——
 * headless 下天气系统照样推进并写 world/light 真源，但不需要建粒子 / 写天空材质，
 * 少一处 if 就少一份「服务端悄悄跑了表现逻辑」的风险。
 */
export interface SimFx {
  /** 玩家是否可更新（浏览器：非摄影模式且相机归属允许；headless：恒 true） */
  canUpdatePlayer?(): boolean;
  /** 攻击蓄力条（HUD） */
  attackCharge?(v: number): void;
  /** 拾取音效（事件 basketball:pickup 仍在模拟层发） */
  pickup?(x: number, y: number, z: number): void;
  /** 轻提示（HUD toast） */
  toast?(message: string): void;
  /** 熔炉面板刷新 */
  furnaceRefresh?(): void;
  /** 天气的视觉写入（天空快照 + 天气粒子） */
  weatherVisual?(weather: WeatherSnapshot): void;
  /** 风的视觉写入（天空 / 区块 sway / 三套粒子） */
  windVisual?(wind: WindSample, focus: { x: number; y: number; z: number }, daylight: number): void;
  /** 季相的视觉写入（天空大气 + 区块季相 + 落叶粒子） */
  seasonVisual?(atmosphere: AtmosphereSnapshot, focus: { x: number; y: number; z: number }): void;
  /** 声景与 BGM（氛围快照驱动） */
  ambienceAudio?(atmosphere: AtmosphereSnapshot, dt: number, playing: boolean): void;
  /** 画渲染器推进（动画相位；headless 无渲染时可缺省） */
  paintingUpdate?(dt: number): void;
}

export interface SimulationDeps {
  scheduler: FrameScheduler;
  registry: BlockRegistry;
  generator: DefaultGenerator;
  world: World;
  chunks: SimChunks;
  clock: SimClock;
  events: EventService;
  player: Player;
  entities: EntityManager;
  drops: DropManager;
  arrows: ArrowManager;
  falling: FallingSystem;
  tntList: PrimedTnt[];
  aiService: AIService;
  survival: SurvivalState;
  smelting: Smelting;
  cooking: CookingPots;
  systems: CoreSystemParts;
  seed: number;
  session: SimSession;
  input: SimInput;
  /** 联机策略：访客侧必须为 false（世界系统由宿主结算后下发） */
  simulateWorldSystems: boolean;
  fx?: SimFx;
}

export function registerSimulation(deps: SimulationDeps): void {
  const {
    scheduler,
    registry,
    generator,
    world,
    chunks,
    clock,
    events,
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
    systems,
    seed,
    session,
    input,
    simulateWorldSystems,
  } = deps;
  const fx = deps.fx ?? {};
  const {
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
    geoQueue,
    geoDamageAcc,
    applyGeoWrite,
  } = systems;

  // AI 每帧帧上下文复用对象（AIService.update 只读取、不持有）：避免每帧新建字面量
  const aiFrameCtx = { playerPos: player.pos, daylight: 1, playerDead: false };
  // 实体帧上下文 / 种群刷新参数复用对象（EntityManager.update / maintainPopulation 均只同步读取、
  // 不持有）：与上方 aiFrameCtx 同理。可变字段在调用点逐帧刷新。
  const entityFrameCtx = {
    playerPos: player.pos,
    daylight: 1,
    playerDead: false,
    playing: true,
    hurtPlayer: (amount: number, cause: string, kind?: 'attack', fromX?: number, fromZ?: number) =>
      player.receiveAttack(amount, cause, kind, fromX, fromZ),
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
  const populationOpts = {
    survival: true,
    daylight: 1,
    flowerAt: (x: number, y: number, z: number) => botany.isFlowerAt(x, y, z),
    wet: false,
    biomeAt: (x: number, z: number) => generator.columnInfo?.(x, z)?.biome ?? 'ocean',
  };

  const playing = () => session.mode === 'playing';

  scheduler.add({
    name: 'sky',
    phase: 'simulate',
    priority: 0,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进昼夜，避免回到游戏后时间跳变
      if (session.mode === 'playing' || session.mode === 'title') clock.update(dt);
    },
  });
  scheduler.add({
    name: 'weather',
    phase: 'simulate',
    priority: 1,
    update: (dt, t) => {
      if (!playing()) return;
      weather.update(dt, t);
      fx.weatherVisual?.(weather.current);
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
      if (!playing()) return;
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
      if (!playing()) return;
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
      chunks.timeAdvances = playing();
      chunks.update(dt);
    },
  });
  scheduler.add({
    name: 'gameplay',
    phase: 'simulate',
    priority: 3,
    update: (dt) => {
      // 手柄每帧轮询：暂停时也要读 Start 键（processEdges 处理恢复）
      input.pollGamepad(dt);
      // 联机访客不本地推进生物 / 掉落物 / AI：生成、移动与死亡一律由宿主结算后经实体帧下发
      if (simulateWorldSystems) {
        // 箭矢命中同样只在宿主侧结算：否则访客会把冻结实体的 hp 打空
        arrows.update(dt, playing());
        drops.update(dt, player.pos, playing());
      }
      if (playing()) {
        // 冻结玩家而不是世界：摄影模式只跳过玩家更新（含玩家侧相机写入）
        if (fx.canUpdatePlayer?.() !== false) player.update(dt);
        // 攻击蓄力条每帧同步（只读玩家蓄力值，暂停 / 摄影模式同样安全）
        fx.attackCharge?.(player.isDrawingBow ? player.bowCharge : player.attackCharge);
        // 以下系统会改世界：联机访客跳过本地推进，避免两端各跑一条时间线而分歧
        if (simulateWorldSystems) {
          aiFrameCtx.playerPos = player.pos;
          aiFrameCtx.daylight = clock.daylight;
          aiFrameCtx.playerDead = survival.dead;
          aiService.update(dt, aiFrameCtx);
          entityFrameCtx.playerPos = player.pos;
          entityFrameCtx.daylight = clock.daylight;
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
            fx.pickup?.(x, y, z);
            if (picked) fx.toast?.('篮球已收回');
            events.emit('basketball:pickup', { x, y, z });
          }
          populationOpts.survival = survival.isSurvival;
          populationOpts.daylight = clock.daylight;
          populationOpts.wet = weather.current.form !== 'none';
          entities.maintainPopulation(dt, player.pos, populationOpts);
          for (let ti = tntList.length - 1; ti >= 0; ti--) {
            const tnt = tntList[ti];
            tnt.update(dt);
            if (tnt.done) tntList.splice(ti, 1);
          }
          falling.update(dt);
        }
        // 熔炉随游戏推进：燃烧 / 进度 / 产出（暂停时不推进，与昼夜同规则）
        smelting.tick(dt);
        fx.furnaceRefresh?.();
        // 汤锅（农夫乐事）：正下方是灶台 / 营火才受热；出菜发事件并标脏
        cooking.tick(
          dt,
          (x, y, z) => isHeatSource(registry.get(world.getBlock(x, y - 1, z)).name),
          (x, y, z, recipe) => {
            events.emit('kitchen:cooked', { x, y, z, recipe: recipe.output, output: recipe.output, count: 1 });
            session.markDirty();
          },
        );
      } else if (session.mode === 'title') {
        if (simulateWorldSystems) {
          titleEntityFrameCtx.playerPos = player.pos;
          titleEntityFrameCtx.daylight = clock.daylight;
          entities.update(dt, titleEntityFrameCtx);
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
      if (!playing() && session.mode !== 'title') return;
      wind.update(dt);
      fx.windVisual?.(wind.current, player.pos, clock.daylight);
    },
  });
  scheduler.add({
    name: 'atmosphere',
    phase: 'simulate',
    priority: 3,
    update: (dt) => {
      const isPlaying = playing();
      // 氛围快照：只在世界推进时采样（标题屏也采样，暂停 / 死亡 / 加载冻结）
      if (isPlaying || session.mode === 'title') {
        atmosphere.update(dt);
        fx.seasonVisual?.(atmosphere.current, player.pos);
      }
      // 环境声景 / 留白流 BGM：只在游玩中发声，暂停 / 标题 / 死亡 / 加载统一淡出，恢复后淡入
      fx.ambienceAudio?.(atmosphere.current, dt, isPlaying);
    },
  });
  scheduler.add({
    name: 'botany',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进生态，避免回到游戏时世界突然变化
      if (!playing()) return;
      player.daylight = clock.daylight;
      if (simulateWorldSystems) {
        botany.update(dt, player.pos.x, player.pos.z, clock.daylight, {
          day: clock.dayCount,
          season: seasonAt(clock.dayCount),
          weather: weatherAt(seed, clock.dayCount),
        });
      }
    },
  });
  // 薄雪层融化：注册位置与上游装配一致（botany 之后），执行顺序不同会改变写入时机
  scheduler.add({
    name: 'snowMelt',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进薄雪融化；联机访客由宿主同步结果
      if (!playing()) return;
      if (simulateWorldSystems) systems.snowMelt.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'fire',
    phase: 'simulate',
    priority: 7,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进火焰；联机访客由宿主同步火焰结果
      if (!playing()) return;
      if (simulateWorldSystems) fire.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'lava',
    phase: 'simulate',
    priority: 7,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进岩浆；联机访客由宿主同步结果
      if (!playing()) return;
      if (simulateWorldSystems) lava.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'warmth',
    phase: 'simulate',
    priority: 8,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进温暖
      if (!playing()) return;
      warmth.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'cold',
    phase: 'simulate',
    priority: 9,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进寒冷
      if (!playing()) return;
      cold.update(dt);
      heat.update(dt);
      aridity.update(dt);
      desertHeat.update(dt);
    },
  });
}
