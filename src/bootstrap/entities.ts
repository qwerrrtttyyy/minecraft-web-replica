/**
 * 实体层：EntityManager、AIService、行为树注册、掉落物、箭矢、重力、TNT、以及 Player。
 *
 * Player 与 EntityManager/falling 紧密耦合（dropManager / arrowManager / onDrop / onPlantDrop /
 * isBlocked / setFalling），因此同一模块构建并完成交叉引用。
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
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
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

export interface EntityBuildInput {
  seed: number;
  survival: SurvivalParts['survival'];
  hotbar: SurvivalParts['hotbar'];
  /** 农夫乐事：厨锅方块实体表，注入 Player 供右键投料 / 取菜 */
  kitchen: SurvivalParts['cooking'];
}

export function buildEntities(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  input: EntityBuildInput,
): EntityParts {
  const { engine, services } = ctx;
  const { atlas, isMobile, sound, particles } = base;
  const { world, registry, generator } = worldParts;
  const { survival, hotbar, kitchen } = input;
  const { events } = services;

  const entities = new EntityManager(world, engine.scene, events, generator.seed, particles);
  const aiService = new AIService(world, events, undefined, generator.seed);
  entities.setAIService(aiService);

  // 篮球复用实体系统的 spawn / raycast / despawn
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
  // 深邃之海：鱼类巡游行为树
  aiService.registerType('cod', fishBehavior(NEW_MOBS.cod.speed));
  aiService.registerType('salmon', fishBehavior(NEW_MOBS.salmon.speed));
  aiService.registerType('tropical_fish', fishBehavior(NEW_MOBS.tropical_fish.speed));
  aiService.registerType('pufferfish', fishBehavior(NEW_MOBS.pufferfish.speed));
  // 1.6.3 村民与村庄
  aiService.registerType('villager', villagerBehavior);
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

  const drops = new DropManager({
    scene: engine.scene,
    atlas,
    seed: generator.seed,
    world,
    particles,
    sound,
    onPickup: (name, count) => survival.addDrop(name, count),
  });

  const arrows = new ArrowManager(engine.scene, atlas, world, entities, events, particles);
  player.dropManager = drops;
  player.arrowManager = arrows;
  player.kitchen = kitchen;
  player.extensions = services.extensions;

  const falling = new FallingSystem(world, registry, atlas, engine.scene, events);
  falling.onPlantDrop = (def, x, y, z) => player.collectDrops(def, x, y, z);
  player.setFalling(falling);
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

  return { entities, aiService, drops, arrows, falling, tntList, player };
}
