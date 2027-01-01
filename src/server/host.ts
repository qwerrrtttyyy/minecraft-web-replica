/**
 * Headless 游戏宿主：Node CLI 的组装根（对应浏览器的 main.ts + bootstrap/*）。
 *
 * 与浏览器路径共用同一批领域对象（World / Generator / Player / EntityManager /
 * AIService / 环境系统 / Survival），差别只在**平台件注入**：
 * - 渲染：`HeadlessAtlas` 占位 + 真实 THREE.Scene（仅作场景图容器，不建渲染器）
 * - 音频 / 粒子：`NullSound` / `NullParticles`
 * - 模型：`createNullMobModel()` 占位
 * - 输入：`SyntheticInput`（由命令通道注入）
 * - 历法：`WorldCalendar`（Sky 已改为转发到同一实例）
 * - 区块调度：`LogicChunkManager`（只生成数据 + 光照，不建网格）
 *
 * 世界推进走 `bootstrap/sim.ts` 的 registerSimulation（与浏览器同一份逻辑），
 * 因此同一 seed / 同一输入序列下，CLI 与浏览器状态一致。
 */

import * as THREE from 'three';
import { AIService } from '../ai/AIService';
import {
  alpacaBehavior,
  beeBehavior,
  bisonBehavior,
  chickenBehavior,
  cowBehavior,
  crabBehavior,
  creeperBehavior,
  elkBehavior,
  fishBehavior,
  foxBehavior,
  goldenEagleBehavior,
  horseBehavior,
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
  traderBehavior,
  villagerBehavior,
  vultureBehavior,
  zombieBehavior,
} from '../ai/behaviors';
import { SoundBus } from '../ai/sensors';
import { buildCoreSystems, type CoreSystemParts } from '../bootstrap/coreSystems';
import { registerSimulation, type SimMode, type SimSession } from '../bootstrap/sim';
import { DEFAULT_OPTIONS, hostileCapOf, type Options } from '../core/options';
import { NEW_MOBS } from '../core/tuning';
import type { BlockId, GameMode } from '../core/types';
import { registerBasketball } from '../entity/basketball';
import { DropManager } from '../entity/droppedItem';
import { EntityManager } from '../entity/entity';
import { FallingSystem } from '../entity/falling';
import { ArrowManager } from '../entity/projectile';
import { PrimedTnt } from '../entity/tnt';
import { ChestStore } from '../player/chest';
import { CookingPots } from '../player/cooking';
import { EnchantState } from '../player/enchanting';
import { EquipmentState } from '../player/equipmentState';
import { mobXp } from '../player/experience';
import { boxIntersectsBlock } from '../player/physics';
import { type HotbarState, Player } from '../player/player';
import { Smelting } from '../player/smelting';
import { MAX_HEALTH, parseKey, SurvivalState } from '../player/survival';
import { createServices, type Services, TOKENS } from '../services';
import { BlockRegistry, registerBuiltinBlocks } from '../world/blocks';
import { WorldCalendar } from '../world/calendar';
import { DefaultGenerator } from '../world/generator';
import { resolveGeneratorVersion } from '../world/generatorVersion';
import { PaintingStore } from '../world/paintings';
import { normalizeWorldDescriptor, PlanetJourney, type WorldDescriptor } from '../world/planet';
import { World } from '../world/world';
import { LogicChunkManager } from './logicChunks';
import { enableHostPlugins } from './plugins/hostPlugins';
import { SyntheticInput } from './syntheticInput';
import { type AtlasLike, HeadlessAtlas } from './view/atlas';
import { createNullMobModel, createNullPlayerModel } from './view/models';
import { NullParticles } from './view/particles';
import { NullSound, type SoundLike } from './view/sound';

export interface HostOptions {
  seed: number;
  gameMode?: GameMode;
  worldType?: 'default' | 'flat';
  terrainMode?: 'heightfield' | 'density';
  /** 世界半径（区块）；默认 6 */
  radius?: number;
  settings?: Partial<Options>;
}

export interface GameHost {
  services: Services;
  settings: Options;
  world: World;
  registry: BlockRegistry;
  generator: DefaultGenerator;
  calendar: WorldCalendar;
  chunks: LogicChunkManager;
  journey: PlanetJourney;
  survival: SurvivalState;
  hotbar: HotbarState;
  smelting: Smelting;
  cooking: CookingPots;
  chests: ChestStore;
  enchanting: EnchantState;
  toolEquipment: EquipmentState;
  armorEquipment: EquipmentState;
  systems: CoreSystemParts;
  player: Player;
  entities: EntityManager;
  aiService: AIService;
  drops: DropManager;
  arrows: ArrowManager;
  falling: FallingSystem;
  paintings: PaintingStore;
  tntList: PrimedTnt[];
  input: SyntheticInput;
  /** three 场景图容器（headless 仅作实体挂载点，不建渲染器） */
  scene: THREE.Scene;
  /** headless 音效空实现（插件经 BuiltinDeps.sound 取用） */
  sound: SoundLike;
  /** headless 图集占位（无像素绘制；插件注册纹理由插件宿主的 tile 集合承接） */
  atlas: AtlasLike;
  session: SimSession & { mode: SimMode };
  dirty: { value: boolean };
  elapsed: { value: number };
  seed: number;
  worldType: string;
  terrainMode: string;
  /** 推进一个固定步长（秒） */
  step(dt: number): void;
  /** 以玩家为中心预载出生点周围区块（阻塞、一次性） */
  preload(): void;
  /**
   * 启用插件（headless 插件宿主，幂等）。
   * 省略名单 = 内置非 UI 集合；返回 enabled / skipped（未知 id 或启用失败）。
   */
  enablePlugins(ids?: string[]): Promise<{ enabled: string[]; skipped: string[] }>;
}

/** 便捷构造：种子缺省取确定性默认值，保持「随机一律走确定性哈希」红线 */
export function resolveSeed(seed: number | undefined): number {
  if (seed !== undefined && Number.isFinite(seed)) return seed | 0;
  return 20261228;
}

export function createHost(opts: HostOptions): GameHost {
  const settings: Options = { ...DEFAULT_OPTIONS, ...opts.settings };
  const gameMode: GameMode = opts.gameMode ?? 'creative';
  const worldType = opts.worldType ?? 'default';
  const terrainMode = opts.terrainMode ?? 'heightfield';
  const worldDescriptor: WorldDescriptor = normalizeWorldDescriptor(undefined);

  const services = createServices();
  const { events, extensions, scheduler } = services;

  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);

  const generatorVersion = resolveGeneratorVersion(worldType, terrainMode);
  const generator = new DefaultGenerator(opts.seed, registry, {
    worldType,
    terrainMode,
    densityTerrain: terrainMode === 'density',
    planet: worldDescriptor,
    generatorVersion: generatorVersion.id,
  });
  const world = new World(registry, generator, events, extensions, worldDescriptor);
  const journey = new PlanetJourney(world.planet);
  services.container.provide(TOKENS.World, world);

  const calendar = new WorldCalendar();
  calendar.advanceTime = settings.doDaylightCycle;

  const chunks = new LogicChunkManager(world, { radius: opts.radius ?? 6 });

  // ---- 生存层 ----
  const survival = new SurvivalState(events, registry, extensions);
  survival.mode = gameMode;
  const idOf = (n: string) => registry.byNameGet(n)!.id;
  const creativeSlots = [
    ...['grass', 'dirt', 'stone', 'cobblestone', 'oak_planks', 'oak_log', 'glass', 'torch'].map((n) => ({
      kind: 'block' as const,
      id: idOf(n),
    })),
    { kind: 'item' as const, id: 'basketball' },
  ];
  const hotbar: HotbarState =
    gameMode === 'survival'
      ? { slots: [{ kind: 'item', id: 'apple' }, ...Array.from({ length: 8 }, () => null)], index: 0 }
      : { slots: [...creativeSlots], index: 0 };
  if (gameMode === 'survival') {
    survival.addItem('apple', 2);
    survival.addDrop('torch', 8);
  }
  const smelting = new Smelting((x, y, z) => world.canonicalBlockKey(x, y, z));
  const cooking = new CookingPots((x, y, z) => world.canonicalBlockKey(x, y, z));
  const chests = new ChestStore((x, y, z) => world.canonicalBlockKey(x, y, z));
  const enchanting = new EnchantState();
  const toolEquipment = new EquipmentState(events);
  const armorEquipment = new EquipmentState(events);

  // ---- 视图端口（headless 占位） ----
  const atlas = new HeadlessAtlas();
  const sound = new NullSound();
  const particles = new NullParticles();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(settings.fov, 16 / 9, 0.08, 520);
  scene.add(camera);

  // ---- 实体层 ----
  const entities = new EntityManager(world, scene, events, opts.seed, particles, () => createNullMobModel());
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
  const aiService = new AIService(aiWorld, events, undefined, opts.seed, {
    difficulty: settings.difficulty,
    soundBus: new SoundBus(),
    entityProvider: () =>
      entities.entities.map((e) => ({
        id: e.id,
        pos: e.pos,
        type: e.type,
        yaw: e.yaw,
        hp: e.hp,
        maxHp: e.maxHp,
        onGround: e.onGround,
      })),
  });
  entities.setAIService(aiService);
  entities.hostileCap = hostileCapOf(settings.difficulty);

  registerBasketball(entities, () => createNullMobModel());

  // 内置生物行为树（与浏览器装配同表）
  aiService.registerType('pig', pigBehavior);
  aiService.registerType('sheep', sheepBehavior);
  aiService.registerType('zombie', zombieBehavior);
  aiService.registerType('skeleton', skeletonBehavior);
  aiService.registerType('creeper', creeperBehavior);
  aiService.registerType('spider', spiderBehavior);
  aiService.registerType('squid', squidBehavior);
  aiService.registerType('bee', beeBehavior);
  aiService.registerType('crab', crabBehavior);
  aiService.registerType('parrot', parrotBehavior);
  aiService.registerType('vulture', vultureBehavior);
  aiService.registerType('scorpion', scorpionBehavior);
  aiService.registerType('seagull', seagullBehavior);
  aiService.registerType('snow_leopard', snowLeopardBehavior);
  aiService.registerType('golden_eagle', goldenEagleBehavior);
  aiService.registerType('cod', fishBehavior(NEW_MOBS.cod.speed));
  aiService.registerType('salmon', fishBehavior(NEW_MOBS.salmon.speed));
  aiService.registerType('tropical_fish', fishBehavior(NEW_MOBS.tropical_fish.speed));
  aiService.registerType('pufferfish', fishBehavior(NEW_MOBS.pufferfish.speed));
  aiService.registerType('villager', villagerBehavior);
  aiService.registerType('trader', traderBehavior);
  aiService.registerType('cow', cowBehavior);
  aiService.registerType('chicken', chickenBehavior);
  aiService.registerType('rabbit', rabbitBehavior);
  aiService.registerType('horse', horseBehavior);
  aiService.registerType('alpaca', alpacaBehavior);
  aiService.registerType('fox', foxBehavior);
  aiService.registerType('elk', elkBehavior);
  aiService.registerType('bison', bisonBehavior);

  const paintings = new PaintingStore();

  const input = new SyntheticInput();
  const player = new Player(
    world,
    camera,
    input,
    registry,
    atlas,
    events,
    sound,
    particles,
    survival,
    hotbar,
    entities,
    scene,
    false,
    () => createNullPlayerModel(),
  );
  player.paintings = paintings;
  player.equipment = toolEquipment;
  player.enchanting = enchanting;

  const drops = new DropManager({
    scene,
    atlas,
    seed: world.generator.seed,
    world,
    onPickup: (name, count) => survival.addDrop(name, count),
  });
  const arrows = new ArrowManager(scene, atlas, world, entities, events, particles);
  player.dropManager = drops;
  player.arrowManager = arrows;

  const falling = new FallingSystem(world, registry, atlas, scene, events);
  falling.onPlantDrop = (def, x, y, z) => player.collectDrops(def, x, y, z);
  player.setFalling(falling);
  falling.isBlocked = (x, y, z) =>
    boxIntersectsBlock(player.pos, player.width, player.height, x, y, z) ||
    entities.entities.some((e) => boxIntersectsBlock(e.pos, e.width, e.height, x, y, z));

  const tntList: PrimedTnt[] = [];
  const dirty = { value: false };

  // ---- 会话：恒 playing；爆炸结算与浏览器同口径（表现副作用省略） ----
  const session: SimSession & { mode: SimMode } = {
    mode: 'playing',
    markDirty: () => {
      dirty.value = true;
    },
    explode: (cx, cy, cz, r) => {
      const ri = Math.ceil(r);
      const destroyed: [number, number, number, BlockId][] = [];
      for (let dx = -ri; dx <= ri; dx++) {
        for (let dy = -ri; dy <= ri; dy++) {
          for (let dz = -ri; dz <= ri; dz++) {
            if (dx * dx + dy * dy + dz * dz > r * r) continue;
            const x = Math.floor(cx) + dx;
            const y = Math.floor(cy) + dy;
            const z = Math.floor(cz) + dz;
            const id = world.getBlock(x, y, z);
            const def = registry.get(id);
            if (id === 0 || def.liquid || !Number.isFinite(def.hardness)) continue;
            destroyed.push([x, y, z, id]);
          }
        }
      }
      // 批量写入爆炸破坏的方块，光照在末尾统一排空（deferred flush）
      world.setBlocks(destroyed.map(([x, y, z]) => [x, y, z, 0] as [number, number, number, BlockId]));
      for (const [x, y, z, id] of destroyed) {
        if (registry.get(id).name === 'tnt') {
          events.emit('block:ignite', { x, y, z });
        } else {
          events.emit('block:break', { x, y, z, block: id });
        }
        // 爆炸也是一次方块更新：上方失支撑的沙类 / 植物随之处理
        falling.triggerColumn(x, y + 1, z);
      }

      const blastCenter = new THREE.Vector3(cx, cy, cz);
      // 视线检查：被实体方块阻挡则免伤（与浏览器同一口径）
      const hasLineOfSight = (target: THREE.Vector3): boolean => {
        const dir = new THREE.Vector3().subVectors(target, blastCenter);
        const dist = dir.length();
        if (dist === 0) return true;
        dir.normalize();
        return world.raycast(blastCenter.clone(), dir, dist - 0.01) === null;
      };
      const dist = player.pos.distanceTo(blastCenter);
      if (survival.isSurvival && dist < r * 1.6 && hasLineOfSight(player.pos)) {
        survival.damage(Math.round(9 * (1 - dist / (r * 1.6))), '爆炸', true, 'explosion');
      }
      for (const e of entities.entities) {
        const d = e.pos.distanceTo(blastCenter);
        if (d < r * 2.5 && d > 0.01 && hasLineOfSight(e.pos)) {
          const k = 9 / Math.max(1, d);
          e.vel.x += (e.pos.x - cx) * k;
          e.vel.y += 4 * k;
          e.vel.z += (e.pos.z - cz) * k;
        }
      }
      events.emit('explosion', { center: { x: cx, y: cy, z: cz }, radius: r });
      dirty.value = true;
    },
  };

  // ---- 事件接线（逻辑部分；音效 / 粒子等表现副作用在 headless 侧省略） ----
  events.on('survival:death', ({ keepInventory, lost }) => {
    if (keepInventory || !lost || lost.length === 0) return;
    const p = player.pos;
    for (const { key, count } of lost) {
      const stack = parseKey(key);
      const name = stack.kind === 'item' ? `item:${stack.id}` : registry.get(stack.id as BlockId).name;
      drops.spawn(name, count, p.x, p.y + 0.4, p.z, 'death');
    }
  });
  events.on('entity:dead', ({ type, byPlayer }) => {
    if (!byPlayer || !survival.isSurvival) return;
    const xp = mobXp(type, entities.getType(type)?.hostile === true);
    if (xp > 0) survival.addXp(xp);
  });
  events.on('entity:shoot', ({ id, x, y, z, dx, dy, dz, damage, speed }) => {
    if (survival.dead) return;
    arrows.shoot(new THREE.Vector3(x, y, z), new THREE.Vector3(dx, dy, dz), damage, {
      speed,
      owner: 'mob',
      ignoreEntityId: id,
      color: [0.78, 0.78, 0.74],
    });
  });
  events.on('block:ignite', ({ x, y, z }) => {
    tntList.push(new PrimedTnt(world, atlas, registry, scene, x, y, z, session.explode));
  });
  entities.onDrop = (name, count, x, y, z, source) => {
    if (!survival.isSurvival) return;
    drops.spawn(name, count, x, y, z, source);
  };
  player.extensions = extensions;

  // ---- 核心环境系统（与浏览器同一份构建） ----
  const systems = buildCoreSystems({
    events,
    settings,
    seed: opts.seed,
    world,
    registry,
    generator,
    survival,
    player,
    getEntities: () => entities.entities,
    clock: calendar,
    particles,
    isMobile: false,
    restoreFromSave: false,
    isFurnaceHeatAt: (x, y, z) => smelting.hasBurning && smelting.heatAt(x, y, z),
  });

  const elapsed = { value: 0 };
  const host: GameHost = {
    services,
    settings,
    world,
    registry,
    generator,
    calendar,
    chunks,
    journey,
    survival,
    hotbar,
    smelting,
    cooking,
    chests,
    enchanting,
    toolEquipment,
    armorEquipment,
    systems,
    player,
    entities,
    aiService,
    drops,
    arrows,
    falling,
    paintings,
    tntList,
    input,
    scene,
    sound,
    atlas,
    session,
    dirty,
    elapsed,
    seed: opts.seed,
    worldType,
    terrainMode,
    step(dt: number) {
      elapsed.value += dt;
      scheduler.update(dt, elapsed.value);
    },
    preload() {
      chunks.preload();
    },
    enablePlugins: (ids?: string[]) => enableHostPlugins(host, ids),
  };

  // ---- 模拟层（与浏览器共用 registerSimulation；表现钩子一律缺省） ----
  registerSimulation({
    scheduler,
    registry,
    generator,
    world,
    chunks,
    clock: calendar,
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
    seed: opts.seed,
    session,
    input,
    simulateWorldSystems: true,
  });

  // 初始生命值兜底（与读档路径一致：0 血开局先回满，避免出生即死循环）
  if (survival.health <= 0) {
    survival.health = MAX_HEALTH;
    survival.hunger = Math.max(survival.hunger, 10);
  }

  return host;
}
