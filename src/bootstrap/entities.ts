/**
 * 实体层：EntityManager、AIService、行为树注册、掉落物、箭矢、重力、TNT、以及 Player。
 *
 * Player 与 EntityManager/falling 紧密耦合（dropManager / arrowManager / onDrop / onPlantDrop /
 * isBlocked / setFalling），因此同一模块构建并完成交叉引用。读档后的玩家位置/朝向恢复
 * 也在这里完成——它必须早于任何区块中心计算与 HUD 首帧。
 */

import * as THREE from 'three';
import { AIService } from '../ai/AIService';
import {
  alpacaBehavior,
  beeBehavior,
  bisonBehavior,
  caveBatBehavior,
  chickenBehavior,
  cowBehavior,
  crabBehavior,
  creeperBehavior,
  elkBehavior,
  fishBehavior,
  foxBehavior,
  goldenEagleBehavior,
  horseBehavior,
  karstBeetleBehavior,
  meteorWispBehavior,
  parrotBehavior,
  pigBehavior,
  rabbitBehavior,
  scorpionBehavior,
  seagullBehavior,
  sheepBehavior,
  skeletonBehavior,
  snowLeopardBehavior,
  spiderBehavior,
  squidBehavior,
  starMothBehavior,
  traderBehavior,
  villagerBehavior,
  vultureBehavior,
  zombieBehavior,
} from '../ai/behaviors';
import { SoundBus } from '../ai/sensors';
import { type MobSoundKind, mobSoundVolume } from '../audio/mobVoice';
import { hostileCapOf } from '../core/options';
import { NEW_MOBS } from '../core/tuning';
import type { BlockId } from '../core/types';
import { registerBasketball } from '../entity/basketball';
import { DropManager } from '../entity/droppedItem';
import { EntityManager } from '../entity/entity';
import { FallingSystem } from '../entity/falling';
import { buildBasketball } from '../entity/models';
import { ArrowManager } from '../entity/projectile';
import type { PrimedTnt } from '../entity/tnt';
import { SnowTracks } from '../gfx/snowTracks';
import { clearDeathDrops, takeStashedDurability } from '../player/deathDrops';
import { equipmentDef } from '../player/equipment';
import { mobXp } from '../player/experience';
import { boxIntersectsBlock } from '../player/physics';
import { Player } from '../player/player';
import { MAX_HEALTH, parseKey } from '../player/survival';
import { ArmorStandStore } from '../world/armorStands';
import { BeaconStore } from '../world/beacon';
import { Buffs } from '../world/buffs';
import { ItemFrameStore } from '../world/itemFrames';
import { PaintingStore } from '../world/paintings';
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
  paintings: PaintingStore;
  /** P6 展示框仓库：墙前空气格里的装饰实体（存档持久） */
  itemFrames: ItemFrameStore;
  /** P6 盔甲架仓库：地面站立的装饰实体（存档持久） */
  armorStands: ArmorStandStore;
  /** P8-A 信标仓库：场景中信标的位置 / 激活状态（方块本身在区块数据里，不入存档） */
  beacons: BeaconStore;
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
  const { survival, hotbar, enchanting, toolEquipment, armorEquipment } = survivalParts;
  const { events } = services;
  const { seed, saved, gameMode } = launch;
  const { settings } = ctx;

  // 死亡装备耐久暂存只属于当前这段世界会话：新游戏 / 读档重建实体层时全清，
  // 避免上一局没被拾取的暂存条目串味（同 deathDrops.ts 的口径说明）。
  clearDeathDrops();

  const entities = new EntityManager(world, engine.scene, events, seed, particles);
  // 感知层的世界视图：补上液体 / 危险方块判定（注册表驱动的语义留在组装根）
  const aiWorld = {
    getBlock: (x: number, y: number, z: number) => world.getBlock(x, y, z),
    isSolidAt: (x: number, y: number, z: number) => world.isSolidAt(x, y, z),
    surfaceHeight: (x: number, z: number) => world.surfaceHeight(x, z),
    isLiquid: (x: number, y: number, z: number) => {
      const id = world.getBlock(x, y, z);
      return id !== 0 && registry.get(id).liquid;
    },
    isHazard: (x: number, y: number, z: number) => {
      const id = world.getBlock(x, y, z);
      if (id === 0) return false;
      const name = registry.get(id).name;
      return name === 'fire' || name === 'lava' || name === 'magma';
    },
  };
  // 声源总线：玩家脚步等短时事件，生物听觉查询（每帧清理）
  const soundBus = new SoundBus();
  const aiService = new AIService(aiWorld, events, undefined, seed, {
    difficulty: settings.difficulty,
    soundBus,
    entityProvider: () =>
      entities.entities.map((e) => ({
        id: e.id,
        pos: e.pos,
        type: e.type,
        yaw: e.yaw,
        hp: e.hp,
        maxHp: e.maxHp,
        onGround: e.onGround,
        baby: e.baby,
      })),
  });
  entities.setAIService(aiService);
  // 难度档的敌对数量上限立即生效（normal 档 = 旧基线）
  entities.hostileCap = hostileCapOf(settings.difficulty);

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
  // 溶洞更新：洞穴蝙蝠夜行游荡 / 溶洞甲虫夜间追击
  aiService.registerType('cave_bat', caveBatBehavior);
  aiService.registerType('karst_beetle', karstBeetleBehavior);
  // 行星式更新：补齐星蛾 / 陨星浮灵行为树注册（此前仅导出未挂到 AIService）
  aiService.registerType('star_moth', starMothBehavior);
  aiService.registerType('meteor_wisp', meteorWispBehavior);
  // 动态海洋：海鸥海岸踱步（起飞 / 怕玩家飞离由 Entity.update 同帧接管）
  aiService.registerType('seagull', seagullBehavior);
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
  // P5-7 被动生物行为树：牛 / 鸡 / 兔 / 马 / 羊驼（走停 + 觅食 + 受击逃开）、
  // 狐狸（怕人远离）、麋鹿 / 野牛（走停 + 觅食；受击与愤怒仍由实体层既有计时接管）
  aiService.registerType('cow', cowBehavior);
  aiService.registerType('chicken', chickenBehavior);
  aiService.registerType('rabbit', rabbitBehavior);
  aiService.registerType('horse', horseBehavior);
  aiService.registerType('alpaca', alpacaBehavior);
  aiService.registerType('fox', foxBehavior);
  aiService.registerType('elk', elkBehavior);
  aiService.registerType('bison', bisonBehavior);

  // 画仓库：1.6.9 绘画台与画系统
  const paintings = new PaintingStore();
  // P6 展示框仓库：与画同构的「位置即身份」逻辑层
  const itemFrames = new ItemFrameStore();
  // P6 盔甲架仓库：站立装饰实体，同样位置即身份
  const armorStands = new ArmorStandStore();
  // P8-A 信标仓库：事件驱动 + 区块轮询发现场景中的信标（激活状态实时计算）
  const beacons = new BeaconStore(world, registry, events);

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
  player.paintings = paintings;
  player.itemFrames = itemFrames;
  player.armorStands = armorStands;
  player.beacons = beacons;
  // P7-2 状态效果容器（潮涌核心等来源授予）；时钟用 world.time，瞬态不入存档
  player.buffs = new Buffs(() => world.time);
  // P8-B：生存层只读查询效果（当前用于信标「抗性」减伤）
  survival.buffs = player.buffs;
  // P5-13：踩踏留痕贴花渲染层（纯表现，不进存档）
  player.snowTracks = new SnowTracks(engine.scene);
  // P5-5：格挡扣盾牌耐久 / 读「横扫之刃」附魔等级，与 core:tools / 附魔台共用状态实例
  player.equipment = toolEquipment;
  player.enchanting = enchanting;

  // 可见掉落物：拾取回写生存背包；几何与材质由 DropManager 内部共享缓存
  const drops = new DropManager({
    scene: engine.scene,
    atlas,
    seed: world.generator.seed,
    world,
    particles,
    sound,
    onPickup: (name, count) => {
      if (!survival.addDrop(name, count)) return;
      // S5 死亡掉落闭环：仅「item:<id>」可能带暂存耐久；普通方块 / 物品掉落直接返回
      if (!name.startsWith('item:')) return;
      const id = name.slice(5);
      const durability = takeStashedDurability(id);
      if (durability === undefined) return;
      const def = equipmentDef(id);
      if (!def) return;
      (def.slot ? armorEquipment : toolEquipment).setDurability(`i:${id}`, durability);
    },
  });

  // 弓箭投射物：复用实体射线判定，命中走 Entity.hurt；网格几何共享，命中即回收
  const arrows = new ArrowManager(engine.scene, atlas, world, entities, events, particles);
  player.dropManager = drops;
  player.arrowManager = arrows;

  // 死亡掉落（原版体验还原工程 PR-3）：keepInventory 关闭时把背包内容物变成可见掉落物，
  // 而不是直接清空。位置散布复用 DropManager 的确定性 scatterOffset（同 seed+source+index
  // 永远同一组偏移），不引入 Math.random。
  events.on('survival:death', ({ keepInventory, lost }) => {
    if (keepInventory || !lost || lost.length === 0) return;
    const p = player.pos;
    for (const { key, count } of lost) {
      const stack = parseKey(key);
      const name = stack.kind === 'item' ? `item:${stack.id}` : registry.get(stack.id as BlockId).name;
      drops.spawn(name, count, p.x, p.y + 0.4, p.z, 'death');
    }
  });
  // 怪物箭矢命中玩家：玩家 AABB 与受击结算在这里接入（箭矢管理器不直接依赖生存模块）
  arrows.playerTarget = {
    pos: player.pos,
    width: player.width,
    height: player.height,
    onHit: (damage: number, fromX: number, fromZ: number) =>
      player.receiveAttack(damage, '骷髅的箭', 'attack', fromX, fromZ),
  };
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

  // 击杀经验（基础体验还原工程 第二轮）：仅玩家造成的死亡给经验，自然死亡 / 环境致死不给
  events.on('entity:dead', ({ type, byPlayer }) => {
    if (!byPlayer || !survival.isSurvival) return;
    const xp = mobXp(type, entities.getType(type)?.hostile === true);
    if (xp > 0) survival.addXp(xp);
  });

  const tntList: PrimedTnt[] = [];

  // 生物音效：实体层只发带坐标的事件，这里按距离衰减播放（越远越轻，超出可闻范围静音）
  const playMobSound = (kind: MobSoundKind, type: string, x: number, y: number, z: number) => {
    const volume = mobSoundVolume(Math.hypot(x - player.pos.x, y - player.pos.y, z - player.pos.z));
    if (volume <= 0) return;
    sound.mob(kind, entities.getType(type)?.voice ?? 'generic', volume);
  };
  events.on('entity:ambient', ({ type, x, y, z }) => playMobSound('ambient', type, x, y, z));
  events.on('entity:hurt', ({ type, x, y, z }) => playMobSound('hurt', type, x, y, z));
  events.on('entity:dead', ({ type, x, y, z }) => playMobSound('death', type, x, y, z));

  // 苦力怕引信：点燃瞬间嘶嘶声（只响一次），之后按进度在身体周围喷白烟做爆炸前闪烁
  events.on('entity:fuse', ({ x, y, z, ignited, progress }) => {
    if (ignited && mobSoundVolume(Math.hypot(x - player.pos.x, y - player.pos.y, z - player.pos.z)) > 0) sound.fuse();
    // 白烟散在身体四周（spread 取 0.8），否则会被膨胀的身体整个挡住
    particles.burst(x, y + 0.3, z, [0.95, 0.95, 0.92], ignited ? 6 : 4 + Math.round(progress * 8), 0.8, 1.8, 0.7);
  });

  // 怪物射击：AI 层只发瞄准结果，箭矢实体与命中结算在这里生成（跳过射手自身）
  events.on('entity:shoot', ({ id, x, y, z, dx, dy, dz, damage, speed }) => {
    if (survival.dead) return;
    arrows.shoot(new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, dz), damage, {
      speed,
      owner: 'mob',
      ignoreEntityId: id,
      color: [0.78, 0.78, 0.74],
    });
    sound.click(520);
  });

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

  return { entities, aiService, drops, arrows, falling, tntList, player, paintings, itemFrames, armorStands, beacons };
}
