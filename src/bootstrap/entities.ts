/**
 * 实体层：EntityManager、AIService、行为树注册、掉落物、箭矢、重力、TNT、以及 Player。
 *
 * Player 与 EntityManager/falling 紧密耦合（dropManager / arrowManager / onDrop / onPlantDrop /
 * isBlocked / setFalling），因此同一模块构建并完成交叉引用。读档后的玩家位置/朝向恢复
 * 也在这里完成——它必须早于任何区块中心计算与 HUD 首帧。
 */

import { AIService } from '../ai/AIService';
import {
  beeBehavior,
  crabBehavior,
  creeperBehavior,
  fishBehavior,
  goldenEagleBehavior,
  parrotBehavior,
  pigBehavior,
  scorpionBehavior,
  sheepBehavior,
  skeletonBehavior,
  snowLeopardBehavior,
  spiderBehavior,
  squidBehavior,
  traderBehavior,
  villagerBehavior,
  vultureBehavior,
  zombieBehavior,
} from '../ai/behaviors';
import { NEW_MOBS } from '../core/tuning';
import { registerBasketball } from '../entity/basketball';
import { DropManager } from '../entity/droppedItem';
import { EntityManager } from '../entity/entity';
import { FallingSystem } from '../entity/falling';
import { buildBasketball } from '../entity/models';
import { ArrowManager } from '../entity/projectile';
import type { PrimedTnt } from '../entity/tnt';
import { boxIntersectsBlock } from '../player/physics';
import { Player } from '../player/player';
import { MAX_HEALTH } from '../player/survival';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { LaunchState } from './launch';
import type { SurvivalParts } from './survival';
import type { WorldParts } from './world';

export interface EntityParts {
  entities: EntityManager;
  aiService: AIService;
  drops: DropManager;
  arrows: ArrowManager;
  falling: FallingSystem;
  tntList: PrimedTnt[];
  player: Player;
}

export function buildEntities(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  launch: LaunchState,
): EntityParts {
  const { engine, services } = ctx;
  const { atlas, isMobile, sound, particles } = base;
  const { world, registry } = worldParts;
  const { survival, hotbar } = survivalParts;
  const { events } = services;
  const { seed, saved, gameMode } = launch;

  const entities = new EntityManager(world, engine.scene, events, seed, particles);
  const aiService = new AIService(world, events, undefined, seed);
  entities.setAIService(aiService);

  // 篮球复用实体系统的 spawn / raycast / despawn（disposeModel 自动释放 GPU 资源）
  registerBasketball(entities, buildBasketball);

  // 内置生物行为树
  aiService.registerType('pig', pigBehavior);
  aiService.registerType('sheep', sheepBehavior);
  aiService.registerType('zombie', zombieBehavior);
  aiService.registerType('skeleton', skeletonBehavior);
  aiService.registerType('creeper', creeperBehavior);
  aiService.registerType('spider', spiderBehavior);
  aiService.registerType('squid', squidBehavior);
  // 愿春风永续：蜜蜂访花行为树
  aiService.registerType('bee', beeBehavior);
  aiService.registerType('crab', crabBehavior);
  aiService.registerType('parrot', parrotBehavior);
  // 荒芜的大陆：秃鹫盘旋 / 蝎子夜行追击行为树
  aiService.registerType('vulture', vultureBehavior);
  aiService.registerType('scorpion', scorpionBehavior);
  // 大陆：雪豹伏击 / 金雕俯冲
  aiService.registerType('snow_leopard', snowLeopardBehavior);
  aiService.registerType('golden_eagle', goldenEagleBehavior);
  // 深邃之海：鱼类巡游行为树（速度取各自 NEW_MOBS 数值）
  aiService.registerType('cod', fishBehavior(NEW_MOBS.cod.speed));
  aiService.registerType('salmon', fishBehavior(NEW_MOBS.salmon.speed));
  aiService.registerType('tropical_fish', fishBehavior(NEW_MOBS.tropical_fish.speed));
  aiService.registerType('pufferfish', fishBehavior(NEW_MOBS.pufferfish.speed));
  // 1.6.3 村民与村庄：白天村界内走停、夜晚回村中心
  aiService.registerType('villager', villagerBehavior);
  // 1.6.3 流浪商人：只在到访落点附近徘徊
  aiService.registerType('trader', traderBehavior);

  const player = new Player(
    world,
    engine.camera,
    ctx.input,
    registry,
    atlas,
    events,
    sound,
    particles,
    survival,
    hotbar,
    entities,
    engine.scene,
    isMobile,
  );

  // 可见掉落物：拾取回写生存背包；几何与材质由 DropManager 内部共享缓存
  const drops = new DropManager({
    scene: engine.scene,
    atlas,
    seed: world.generator.seed,
    world,
    particles,
    sound,
    onPickup: (name, count) => survival.addDrop(name, count),
  });

  // 弓箭投射物：复用实体射线判定，命中走 Entity.hurt；网格几何共享，命中即回收
  const arrows = new ArrowManager(engine.scene, atlas, world, entities, events, particles);
  player.dropManager = drops;
  player.arrowManager = arrows;
  player.extensions = services.extensions;

  // 沙 / 沙砾重力：破坏 / 放置 / 爆炸 / 落地的方块更新都走 triggerColumn
  const falling = new FallingSystem(world, registry, atlas, engine.scene, events);
  falling.onPlantDrop = (def, x, y, z) => player.collectDrops(def, x, y, z);
  player.setFalling(falling);
  // H09：落点在玩家/生物 AABB 内的沙块悬停等待，不实体化进实体
  falling.isBlocked = (x, y, z) => {
    if (boxIntersectsBlock(player.pos, player.width, player.height, x, y, z)) return true;
    return entities.entities.some((e) => boxIntersectsBlock(e.pos, e.width, e.height, x, y, z));
  };

  // 生物死亡掉落生成可见物；创造模式不产生掉落
  entities.onDrop = (name, count, x, y, z, source) => {
    if (!survival.isSurvival) return;
    drops.spawn(name, count, x, y, z, source);
  };

  const tntList: PrimedTnt[] = [];

  // 读档恢复玩家位置：必须在 UI 首帧与区块中心计算之前
  if (saved) {
    player.teleport(world.planet.wrapCoord(saved.player.x), saved.player.y, world.planet.wrapCoord(saved.player.z));
    player.yaw = saved.player.yaw;
    player.pitch = saved.player.pitch;
    player.fly = saved.player.fly && gameMode === 'creative';
    if (survival.health <= 0) {
      // 死亡状态下退出，回到游戏时先复活，避免 0 血继续游玩
      survival.health = MAX_HEALTH;
      survival.hunger = Math.max(survival.hunger, 10);
    }
    survival.dead = false;
  }

  return { entities, aiService, drops, arrows, falling, tntList, player };
}
