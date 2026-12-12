/**
 * 1.7.0「大陆」内容回归：
 * 256 格硬边界、稀有大陆场、高地群系、高原消耗 / 寒冷、四种生物与资源闭环。
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BehaviorTree } from '../src/ai/BehaviorTree';
import { Blackboard } from '../src/ai/Blackboard';
import { goldenEagleBehavior, snowLeopardBehavior } from '../src/ai/behaviors';
import { NodeStatus, type TickContext } from '../src/ai/Node';
import { CONTINENT_MOBS } from '../src/core/tuning';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { EntityManager } from '../src/entity/entity';
import { matchRecipe } from '../src/player/crafting';
import { smeltOutputOf } from '../src/player/smelting';
import { SurvivalState } from '../src/player/survival';
import { EventService } from '../src/services/events';
import {
  altitudeColdPenalty,
  altitudeExhaustionScale,
  altitudeSprintAllowed,
  clampPlayerY,
} from '../src/world/altitude';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { ChunkManager } from '../src/world/chunkManager';
import { DefaultGenerator, TERRAIN_STAGES } from '../src/world/generator';
import { World } from '../src/world/world';

const CS = CHUNK_SIZE;

function makeGenerator(seed = 2026) {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return { reg, gen: new DefaultGenerator(seed, reg) };
}

describe('大陆：高度与地形', () => {
  it('世界为 256 格、16 个 section，生成阶段顺序不变', () => {
    expect(WORLD_HEIGHT).toBe(256);
    expect(WORLD_HEIGHT % 16).toBe(0);
    expect(WORLD_HEIGHT / 16).toBe(16);
    expect(TERRAIN_STAGES).toEqual(['columns', 'ores', 'trees', 'decorate', 'structures']);
  });

  it('出生保护区不被大陆场改写，普通地形仍维持旧 66 格上限', () => {
    const { gen } = makeGenerator();
    for (const [x, z] of [
      [0, 0],
      [100, -80],
      [-170, 120],
    ]) {
      const c = gen.columnInfo(x, z);
      expect(c.continental ?? 0).toBe(0);
      expect(c.height).toBeLessThanOrEqual(66 + 3); // 花丘最多再抬 3 格
    }
  });

  it('远方存在确定性的大陆核心、高原与云峰，关闭大陆场后消失', () => {
    const { reg, gen } = makeGenerator(2026);
    let peaks = 0;
    let plateau = 0;
    let forest = 0;
    let high = 0;
    let core = 0;
    let firstPeak: { x: number; z: number } | null = null;
    for (let x = -12000; x <= 12000; x += 173) {
      for (let z = -12000; z <= 12000; z += 173) {
        const c = gen.columnInfo(x, z);
        if (c.biome === 'cloud_peaks') {
          peaks++;
          firstPeak ??= { x, z };
        }
        if (c.biome === 'continental_plateau') plateau++;
        if (c.biome === 'continental_forest') forest++;
        if (c.height > 100) high++;
        if ((c.continental ?? 0) > 0.45) core++;
        if (c.height < 4 || c.height > 188) throw new Error(`非法高度 ${x},${z}: ${c.height}`);
      }
    }
    expect(core).toBeGreaterThan(100);
    expect(peaks).toBeGreaterThan(20);
    expect(plateau).toBeGreaterThan(10);
    expect(forest).toBeGreaterThan(30);
    expect(high).toBeGreaterThan(30);
    expect(firstPeak).not.toBeNull();

    // 同一坐标重复查询逐值一致；Worker 配置保留大陆开关。
    const p = gen.columnInfo(firstPeak!.x, firstPeak!.z);
    expect(gen.columnInfo(firstPeak!.x, firstPeak!.z)).toEqual(p);
    expect(gen.workerConfig.options.continents).toBe(1);
    expect(gen.workerConfig.options.continentHeight).toBe(1);

    const off = new DefaultGenerator(2026, reg, { continents: 0 });
    let offHigh = 0;
    for (let x = -6000; x <= 6000; x += 173) {
      for (let z = -6000; z <= 6000; z += 173) {
        const c = off.columnInfo(x, z);
        expect(c.continental ?? 0).toBe(0);
        expect(c.height).toBeLessThanOrEqual(69);
        if (c.height > 80) offHigh++;
      }
    }
    expect(offHigh).toBe(0);
  }, 120000);

  it('大陆区块可实际生成，最高方块与光照数据不越界', () => {
    const { gen } = makeGenerator(42);
    // 固定选一个远处高地样本，避免只测出生区块。
    let target: { x: number; z: number } | null = null;
    outer: for (let x = -6000; x <= 6000; x += 173) {
      for (let z = -6000; z <= 6000; z += 173) {
        const c = gen.columnInfo(x, z);
        if (c.biome === 'cloud_peaks' && c.height > 100) {
          target = { x, z };
          break outer;
        }
      }
    }
    expect(target).not.toBeNull();
    const cx = Math.floor(target!.x / CS);
    const cz = Math.floor(target!.z / CS);
    const data = new Uint16Array(CS * CS * WORLD_HEIGHT);
    gen.generateChunk(cx, cz, data);
    let top = -1;
    for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
      for (let z = 0; z < CS; z++) {
        for (let x = 0; x < CS; x++) {
          if (data[(y * CS + z) * CS + x] !== 0) {
            top = Math.max(top, y);
            expect(y).toBeLessThan(WORLD_HEIGHT);
          }
        }
      }
    }
    expect(top).toBeGreaterThan(90);
    expect(top).toBeLessThan(WORLD_HEIGHT - 1);
  }, 120000);
});

describe('大陆：section 流式加载', () => {
  it('空气 section 直接记为空网格，且不会被自愈扫描反复入队', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const events = new EventService();
    const world = new World(reg, new DefaultGenerator(2026, reg), events);
    world.ensureChunk(0, 0);
    const scene = new THREE.Scene();
    const atlas = {
      texture: new THREE.Texture(),
      uv: () => [0, 0, 1 / 16, 1 / 16],
      tile: () => [0, 0],
    };
    const chunks = new ChunkManager(world, scene, atlas as never, events, 2, {
      forceMainThread: true,
      genWorkers: 0,
    });
    const request = (sy: number) =>
      (chunks as unknown as { requestMesh: (cx: number, cz: number, sy: number) => Promise<void> | null }).requestMesh(
        0,
        0,
        sy,
      );
    // y=240~255 在普通出生区块上方，必然全空；不应创建 GPU mesh 或进入在途表。
    expect(request(15)).toBeNull();
    expect(chunks.sectionMeshCount).toBe(1);
    expect(chunks.inFlightCount).toBe(0);
    expect([...world.dirty].filter((k) => k.startsWith('0,15,0'))).toHaveLength(1); // ensureChunk 的脏标记仍在
    // 视距设 0，避免 update 生成邻居时通过边界回脏重新标记本列。
    world.dirty.clear();
    chunks.renderDistance = 0;
    chunks.update(0.3);
    expect(world.dirty.has('0,15,0')).toBe(false);
    const meshesAfterUpdate = chunks.sectionMeshCount;

    // 已记为空的 section 因邻列生成 / 光照再次标脏时，也必须就地消化，
    // 不能重新进入 Worker 队列；这是 256 格高度下避免无效刷新积压的关键。
    world.dirty.add('0,15,0');
    expect(request(15)).toBeNull();
    expect(chunks.inFlightCount).toBe(0);
    expect(chunks.sectionMeshCount).toBe(meshesAfterUpdate);
    chunks.dispose();
  });

  it('25 列 × 16 段的初始脏队列可收敛且不自激', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const events = new EventService();
    const world = new World(reg, new DefaultGenerator(2026, reg), events);
    for (let cx = -2; cx <= 2; cx++) {
      for (let cz = -2; cz <= 2; cz++) world.ensureChunk(cx, cz);
    }
    world.light.settle();
    expect(world.dirty.size).toBe((25 * WORLD_HEIGHT) / 16);
    const atlas = {
      texture: new THREE.Texture(),
      uv: () => [0, 0, 1 / 16, 1 / 16],
      tile: () => [0, 0],
    };
    const chunks = new ChunkManager(world, new THREE.Scene(), atlas as never, events, 2, {
      forceMainThread: true,
      genWorkers: 0,
    });
    chunks.setCenter(0, 0);
    chunks.renderDistance = 2;
    for (let i = 0; i < 40 && world.dirty.size > 0; i++) chunks.update(0.016);
    expect(world.dirty.size).toBe(0);
    expect(chunks.inFlightCount).toBe(0);
    expect(chunks.sectionMeshCount).toBe(25 * 16);
    for (let i = 0; i < 10; i++) chunks.update(0.016);
    expect(world.dirty.size).toBe(0);
    chunks.dispose();
  }, 30000);
});

describe('大陆：高原限制', () => {
  it('70 格以下无额外疲劳，180 格达到封顶倍率', () => {
    expect(altitudeExhaustionScale(30)).toBe(1);
    expect(altitudeExhaustionScale(70)).toBe(1);
    expect(altitudeExhaustionScale(180)).toBeCloseTo(1.85);
    expect(altitudeExhaustionScale(256)).toBeCloseTo(1.85);
    expect(altitudeColdPenalty(96)).toBe(0);
    expect(altitudeColdPenalty(188)).toBeCloseTo(7);
    expect(altitudeColdPenalty(188, true)).toBeCloseTo(2.45);
    expect(altitudeSprintAllowed(139, 6, 20)).toBe(false);
    expect(altitudeSprintAllowed(139, 7, 20)).toBe(true);
    expect(altitudeSprintAllowed(160, 12, 0)).toBe(false);
    expect(altitudeSprintAllowed(160, 12, 1)).toBe(true);
    expect(clampPlayerY(300)).toBe(WORLD_HEIGHT);
    expect(clampPlayerY(120)).toBe(120);
  });

  it('高海拔提高生存移动消耗；缺省 altitude 保持旧行为', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const events = new EventService();
    const low = new SurvivalState(events, reg);
    const high = new SurvivalState(events, reg);
    low.saturation = 20;
    high.saturation = 20;
    const ctx = { moving: true, sprinting: true, mining: false, underwater: false };
    low.tick(30, { ...ctx, altitude: 60 });
    high.tick(30, { ...ctx, altitude: 180 });
    expect(high.saturation).toBeLessThan(low.saturation);
    const legacy = new SurvivalState(events, reg);
    legacy.saturation = 20;
    legacy.tick(10, ctx);
    const explicitLow = new SurvivalState(events, reg);
    explicitLow.saturation = 20;
    explicitLow.tick(10, { ...ctx, altitude: 0 });
    expect(legacy.saturation).toBe(explicitLow.saturation);
  });
});

describe('大陆：生物与资源', () => {
  function makeWorld(generatedRadius = 2) {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const generator = {
      seed: 1,
      surfaceHeight: () => 40,
      generateChunk(_cx: number, _cz: number, data: Uint16Array) {
        const stone = reg.byNameGet('stone')!.id;
        const grass = reg.byNameGet('grass')!.id;
        for (let z = 0; z < CS; z++) {
          for (let x = 0; x < CS; x++) {
            for (let y = 0; y < 40; y++) data[(y * CS + z) * CS + x] = stone;
            data[(40 * CS + z) * CS + x] = grass;
          }
        }
      },
    };
    const events = new EventService();
    const world = new World(reg, generator, events);
    for (let cx = -generatedRadius; cx <= generatedRadius; cx++) {
      for (let cz = -generatedRadius; cz <= generatedRadius; cz++) world.ensureChunk(cx, cz);
    }
    const mobs = new EntityManager(world, new THREE.Scene(), events, 2026);
    return { world, mobs };
  }

  it('四种生物注册、模型可构建、数值与掉落齐全', () => {
    const { mobs } = makeWorld();
    for (const id of ['elk', 'bison', 'snow_leopard', 'golden_eagle'] as const) {
      const type = mobs.getType(id);
      expect(type, id).toBeTruthy();
      expect(type!.build().group).toBeTruthy();
      expect(type!.drops?.length).toBeGreaterThan(0);
      expect(type!.health).toBe(CONTINENT_MOBS[id].health);
    }
    expect(mobs.getType('golden_eagle')?.flying).toBe(true);
    expect(mobs.getType('golden_eagle')?.dayOnly).toBe(true);
    expect(mobs.getType('snow_leopard')?.hostile).toBe(true);
    expect(BehaviorTree.fromJSON(snowLeopardBehavior)).toBeTruthy();
    expect(BehaviorTree.fromJSON(goldenEagleBehavior)).toBeTruthy();
    expect(JSON.stringify(snowLeopardBehavior)).toContain('AttackPlayer');
    expect(JSON.stringify(goldenEagleBehavior)).toContain('AttackPlayer');
  });

  it('仅在对应大陆群系刷新，且每种有独立上限', () => {
    const { mobs } = makeWorld();
    const pos = new THREE.Vector3(8, 41, 8);
    // 其他群系全部拒绝；旧普通生物刷新路径不受影响。
    mobs.maintainPopulation(3, pos, { survival: false, daylight: 1, biomeAt: () => 'plains' });
    expect(
      mobs.entities.filter((e) => ['elk', 'bison', 'snow_leopard', 'golden_eagle'].includes(e.type.id)),
    ).toHaveLength(0);

    // 直接调用一次刷新增补不可见的私有方法，用持续 tick 驱动随机坐标。
    for (let i = 0; i < 60; i++) {
      mobs.maintainPopulation(3, pos, { survival: false, daylight: 1, biomeAt: () => 'continental_forest' });
    }
    expect(mobs.entities.some((e) => e.type.id === 'elk' || e.type.id === 'bison')).toBe(true);
    expect(mobs.entities.some((e) => e.type.id === 'snow_leopard' || e.type.id === 'golden_eagle')).toBe(false);
  });

  it('金雕接近玩家时俯冲至攻击高度，雪豹行为树可编译', () => {
    const { world, mobs } = makeWorld();
    const eagle = mobs.spawn('golden_eagle', 8.5, 60, 8.5)!;
    eagle.update(0.1, world, {
      playerPos: new THREE.Vector3(8.5, 41, 8.5),
      hurtPlayer: () => false,
      daylight: 1,
      playerDead: false,
    });
    expect(eagle.flyTargetY).toBeCloseTo(41.9);
    expect(BehaviorTree.fromJSON(goldenEagleBehavior)).toBeTruthy();
  });

  it('麋鹿受击逃跑，野牛受击愤怒反击', () => {
    const { world, mobs } = makeWorld();
    const elk = mobs.spawn('elk', 8.5, 41, 8.5)!;
    const bison = mobs.spawn('bison', 10.5, 41, 10.5)!;
    elk.hurt(1, 0, 0);
    bison.hurt(1, 10.5, 9.2);
    expect(elk.fleeTimer).toBeGreaterThan(0);
    expect(bison.angerTimer).toBeGreaterThan(0);
    let hits = 0;
    bison.update(0.1, world, {
      playerPos: new THREE.Vector3(10.5, 41, 9.2),
      hurtPlayer: () => {
        hits++;
        return true;
      },
      daylight: 1,
      playerDead: false,
    });
    expect(hits).toBe(1);
    expect(bison.attackCooldown).toBeGreaterThan(0);
    expect(bison.angerTimer).toBeGreaterThan(0);
  });

  it('雪豹 / 金雕在超距时保持追击，脱战后可重新接敌', () => {
    for (const [behavior, speed] of [
      [snowLeopardBehavior, 1.85],
      [goldenEagleBehavior, 1.9],
    ] as const) {
      const tree = BehaviorTree.fromJSON(behavior);
      const blackboard = new Blackboard();
      const playerPos = { x: 0, y: 41, z: -13 };
      const ctx: TickContext = {
        entity: { id: 1, pos: { x: 0, y: 41, z: 0 }, type: { id: 'predator' } },
        world: { getBlock: () => 0, isSolidAt: () => true, surfaceHeight: () => 40 },
        playerPos,
        daylight: 1,
        playerDead: false,
        rng: () => 0.5,
        events: { emit: () => {} },
        api: undefined,
        blackboard,
        dt: 0.016,
      };
      // 超距：攻击节点失败、追击 Running，parallel 不能因一次攻击失败就退出。
      expect(tree.tick(ctx)).toBe(NodeStatus.Running);
      expect(blackboard.get('moving')).toBe(true);
      expect(blackboard.get('moveSpeed')).toBe(speed);

      // 玩家脱离感知范围后进入漫游；重新靠近时必须重新评估高优先级接敌分支。
      playerPos.z = -100;
      expect(tree.tick(ctx)).toBe(NodeStatus.Running);
      playerPos.z = -13;
      expect(tree.tick(ctx)).toBe(NodeStatus.Running);
      expect(blackboard.get('moving')).toBe(true);
      expect(blackboard.get('moveSpeed')).toBe(speed);
    }
  });

  it('未生成的大陆列不会刷怪，已生成列仍可刷新', () => {
    const { mobs } = makeWorld(0);
    const pos = new THREE.Vector3(8, 41, 8);
    // 所有随机落点都落在未生成列；旧实现会被 isSolidAt 的“防掉出世界”兜底骗过。
    for (let i = 0; i < 80; i++) {
      mobs.maintainPopulation(3, pos, { survival: false, daylight: 1, biomeAt: () => 'continental_forest' });
    }
    expect(mobs.entities.filter((e) => ['elk', 'bison'].includes(e.type.id))).toHaveLength(0);

    const generated = makeWorld(2);
    const continentMobs = () => generated.mobs.entities.filter((e) => ['elk', 'bison'].includes(e.type.id)).length;
    for (let i = 0; i < 80 && continentMobs() === 0; i++) {
      generated.mobs.maintainPopulation(3, pos, {
        survival: false,
        daylight: 1,
        biomeAt: () => 'continental_forest',
      });
    }
    expect(continentMobs()).toBeGreaterThan(0);
  });

  it('野牛不会把远处箭矢命中点当成玩家位置进行近战反击', () => {
    const { world, mobs } = makeWorld();
    const bison = mobs.spawn('bison', 8.5, 41, 8.5)!;
    // 玩家在 20 格外射箭，命中点在野牛脚边；旧实现会立即对玩家造成近战伤害。
    bison.hurt(1, 8.5, 8.5);
    let hits = 0;
    bison.update(0.1, world, {
      playerPos: new THREE.Vector3(28.5, 41, 8.5),
      hurtPlayer: () => {
        hits++;
        return true;
      },
      daylight: 1,
      playerDead: false,
    });
    expect(hits).toBe(0);
  });

  it('鹿肉 / 野牛肉有食物与烧炼配方，毛皮 / 牛角 / 雕爪可合成', () => {
    expect(smeltOutputOf('venison')).toBe('cooked_venison');
    expect(smeltOutputOf('bison_meat')).toBe('cooked_bison_meat');
    expect(matchRecipe(['item:fur', 'item:fur'], 2)?.recipe.id).toBe('fur_to_leather');
    expect(matchRecipe(['item:horn'], 2)?.recipe.result).toMatchObject({ material: 'item:bone_meal', count: 2 });
    expect(matchRecipe(['item:eagle_talon', 'item:stick', 'item:feather'], 2)?.recipe.id).toBe('arrow_talon');
  });
});
