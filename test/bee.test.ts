/**
 * 迁移自 test/bee-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('bee', () => {
  it('全部断言', async () => {
    /**
     * 蜜蜂回归（「愿春风永续」）。
     * 运行：node test/bee-check.cjs（需先 npm run test:snapshot）
     *
     * 覆盖：
     * - 蜜蜂模型可构建、翅膀动画可调用
     * - 实体类型：飞行 / 日行 / 生命 / 蜂巢掉落
     * - 飞行物理：无重力、朝 flyTargetY 趋近
     * - BeeForage 行为树节点：寻花、飞向花、悬停授粉、发 bee:pollinate
     * - 种群：无花不刷新、上限 4、夜晚 / 雨天清退
     */
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { World } = await import('../src/world/world');
    const { EventService } = await import('../src/services/events/EventService');
    const { EntityManager } = await import('../src/entity/entity');
    const { buildBee } = await import('../src/entity/models');
    const { BeeForage } = await import('../src/ai/actions');
    const { BehaviorTree } = await import('../src/ai/BehaviorTree');
    const { beeBehavior } = await import('../src/ai/behaviors');
    const { Blackboard } = await import('../src/ai/Blackboard');
    const { CHUNK_SIZE: CS } = await import('../src/core/types');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    function makeWorld(seed = 20261129) {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      const ids = {
        bedrock: reg.byNameGet('bedrock').id,
        stone: reg.byNameGet('stone').id,
        dirt: reg.byNameGet('dirt').id,
        grass: reg.byNameGet('grass').id,
        poppy: reg.byNameGet('poppy').id,
      };
      const generator = {
        seed,
        surfaceHeight: () => 20,
        biomeAt: () => 'plains',
        generateChunk(_cx, _cz, data) {
          const idx = (x, y, z) => (y * CS + z) * CS + x;
          for (let z = 0; z < CS; z++) {
            for (let x = 0; x < CS; x++) {
              data[idx(x, 0, z)] = ids.bedrock;
              for (let y = 1; y <= 18; y++) data[idx(x, y, z)] = ids.stone;
              data[idx(x, 19, z)] = ids.dirt;
              data[idx(x, 20, z)] = ids.grass;
            }
          }
        },
      };
      const events = new EventService();
      const world = new World(reg, generator, events);
      world.ensureChunk(0, 0);
      return { reg, world, events, ids };
    }

    log('蜜蜂回归（愿春风永续）');

    // ---- 1. 模型 ----
    const model = buildBee();
    ok('蜜蜂模型可构建', !!model && !!model.group && typeof model.animate === 'function');
    ok('模型包含身体 / 头 / 翅膀等部件', model.group.children.length >= 6);
    model.animate(1.2, true);
    model.animate(2.4, false);
    ok('翅膀动画不抛错', true);

    // ---- 2. 实体类型 ----
    const { world, events, ids } = makeWorld();
    const entities = new EntityManager(world, new THREE.Scene(), events, 20261129);
    const beeType = entities.getType('bee');
    ok('蜜蜂类型已注册', !!beeType);
    ok('蜜蜂是飞行生物', beeType.flying === true);
    ok('蜜蜂是日行生物', beeType.dayOnly === true);
    ok('蜜蜂生命为 4', beeType.health === 4);
    ok(
      '蜜蜂掉落蜂巢',
      beeType.drops.some((d) => d.name === 'item:honeycomb'),
    );
    ok('蜜蜂不进入 ANIMALS 加权表', !entities.entities.some((e) => e.type.id === 'bee'));

    // ---- 3. 飞行物理 ----
    const bee = entities.spawn('bee', 5.5, 22, 5.5);
    ok('蜜蜂可生成', !!bee);
    const startY = bee.pos.y;
    bee.flyTargetY = 26;
    for (let i = 0; i < 30; i++) {
      bee.update(1 / 30, world, {
        playerPos: new THREE.Vector3(0, 22, 0),
        hurtPlayer: () => false,
        daylight: 1,
        playerDead: false,
        playing: true,
      });
    }
    ok('飞行生物朝目标高度上升', bee.pos.y > startY + 0.5, `${startY.toFixed(2)} → ${bee.pos.y.toFixed(2)}`);
    ok('飞行生物不坠落', bee.pos.y > 20);

    // ---- 4. BeeForage ----
    const ctxBase = {
      entity: { id: 99, pos: { x: 0, y: 22, z: 0 }, type: { id: 'bee' } },
      world: {
        getBlock: () => 0,
        isSolidAt: () => false,
        surfaceHeight: () => 20,
      },
      playerPos: { x: 0, y: 22, z: 0 },
      daylight: 1,
      playerDead: false,
      rng: () => 0.5,
      events: { emit: (type, payload) => emitted.push({ type, payload }) },
      api: null,
      blackboard: new Blackboard(),
      dt: 0.1,
    };
    const emitted = [];
    const flower = { x: 4, y: 21, z: 4, block: ids.poppy };
    let pollinateCalls = 0;
    const forage = new BeeForage({ radius: 9, speed: 2.1, pollinateTime: 0.3, pollinateAmount: 10 });
    const ctx = {
      ...ctxBase,
      api: {
        findFlower: () => flower,
        pollinate: () => {
          pollinateCalls++;
          return true;
        },
      },
    };
    forage.tick(ctx);
    ok(
      '寻花后写入移动方向',
      ctx.blackboard.get('moving') === true && typeof ctx.blackboard.get('moveYaw') === 'number',
    );
    ok('寻花后写入飞行目标高度', Math.abs(ctx.blackboard.get('flyTargetY') - (flower.y + 0.7)) < 1e-6);

    // 直接把蜜蜂放到花前，推进授粉计时
    const ctx2 = {
      ...ctx,
      entity: { id: 99, pos: { x: flower.x + 0.5, y: flower.y + 0.7, z: flower.z + 0.5 }, type: { id: 'bee' } },
      blackboard: new Blackboard(),
      dt: 0.2,
    };
    forage.tick(ctx2);
    forage.tick(ctx2);
    ok('到达花前悬停不移动', ctx2.blackboard.get('moving') === false);
    ok('停留足够时间后授粉', pollinateCalls >= 1, `calls=${pollinateCalls}`);
    ok(
      '授粉发 bee:pollinate 事件',
      emitted.some((e) => e.type === 'bee:pollinate' && e.payload.beeId === 99),
    );

    // 没有花：低空漫游
    const ctx3 = { ...ctx, api: { findFlower: () => null }, blackboard: new Blackboard(), dt: 0.1 };
    forage.reset();
    forage.tick(ctx3);
    ok('无花时退化为低空漫游', ctx3.blackboard.get('moving') === true && ctx3.blackboard.get('flyTargetY') > 22);

    // ---- 5. 行为树可构造 ----
    const tree = BehaviorTree.fromJSON(beeBehavior);
    ok('beeBehavior 可编译为行为树', !!tree);

    // ---- 6. 种群刷新 / 清退 ----
    const { world: w2, events: e2, ids: ids2 } = makeWorld();
    const em2 = new EntityManager(w2, new THREE.Scene(), e2, 20261129);
    ok('无花时不刷新蜜蜂', em2.trySpawnBee(new THREE.Vector3(5, 22, 5), () => false) === false);
    // 造一朵花，确保能找到
    w2.setBlock(8, 21, 8, ids2.poppy);
    let spawned = false;
    for (let i = 0; i < 30 && !spawned; i++) {
      spawned = em2.trySpawnBee(new THREE.Vector3(8, 22, 8), (_x, y) => y === 21);
    }
    ok('有花时可刷新蜜蜂', spawned);
    // 上限 4：手动补满后再刷新应失败
    while (em2.entities.filter((e) => e.type.id === 'bee').length < 4) {
      em2.spawn('bee', 8.5, 22, 8.5);
    }
    ok('蜜蜂上限 4', em2.trySpawnBee(new THREE.Vector3(8, 22, 8), () => true) === false);
    // 夜晚 / 雨天清退
    em2.maintainPopulation(3, new THREE.Vector3(8, 22, 8), { survival: true, daylight: 0.1, wet: true });
    ok('夜晚 / 雨天清退日行蜜蜂', em2.entities.filter((e) => e.type.id === 'bee').length === 0);

    // ---- 7. 目标花被挖掉后重新寻花 / 遇墙绕行 ----
    {
      const flowerA = { x: 4, y: 21, z: 4, block: ids.poppy };
      const flowerB = { x: -6, y: 21, z: -6, block: ids.poppy };
      let current = flowerA;
      let alive = true;
      const forage = new BeeForage({ radius: 9, speed: 2.1, pollinateTime: 0.3, pollinateAmount: 10 });
      const mk = (pos) => ({
        ...ctxBase,
        entity: { id: 7, pos: pos, type: { id: 'bee' } },
        blackboard: new Blackboard(),
        dt: 1,
        api: {
          findFlower: () => current,
          isFlower: () => alive,
          pollinate: () => true,
        },
      });

      // 锁定 A
      const c1 = mk({ x: 0, y: 22, z: 0 });
      forage.tick(c1);
      ok('蜜蜂锁定目标花 A', Math.abs(c1.blackboard.get('flyTargetY') - (flowerA.y + 0.7)) < 1e-6);

      // A 被挖掉 → 立即放弃并锁定 B（扫描节流被 dt=1 直接击穿）
      alive = false;
      current = flowerB;
      const c2 = mk({ x: 1, y: 22, z: 1 });
      forage.tick(c2);
      ok('目标花失效后立即重寻', Math.abs(c2.blackboard.get('flyTargetY') - (flowerB.y + 0.7)) < 1e-6);

      // 通往 B 的前下方被两格实心方块挡住 → 侧向绕行并抬高
      const yawToTarget = Math.atan2(-(flowerB.x + 0.5 - 2), -(flowerB.z + 0.5 - 2));
      const aheadX = Math.floor(2 - Math.sin(yawToTarget) * 0.8);
      const aheadZ = Math.floor(2 - Math.cos(yawToTarget) * 0.8);
      const c3 = mk({ x: 2, y: 22, z: 2 });
      c3.world = {
        getBlock: () => 0,
        isSolidAt: (x, y, z) => x === aheadX && z === aheadZ && (y === 22 || y === 23),
        surfaceHeight: () => 20,
      };
      forage.tick(c3);
      const steeredYaw = c3.blackboard.get('moveYaw');
      const expectYaw = yawToTarget - Math.PI * 0.5; // rng=0.5 → 不满足 <0.5 → side=-1
      const norm = (a) => Math.atan2(Math.sin(a), Math.cos(a));
      ok(
        '前下方被挡时侧向绕行',
        Math.abs(norm(steeredYaw - expectYaw)) < 1e-6,
        `${steeredYaw.toFixed(3)} vs ${expectYaw.toFixed(3)}`,
      );
      ok(
        '绕行时抬高飞行目标',
        c3.blackboard.get('flyTargetY') >= 22 + 1.6 - 1e-6,
        `flyY=${c3.blackboard.get('flyTargetY')}`,
      );
    }

    log(`\n全部通过：${passed} 项`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
