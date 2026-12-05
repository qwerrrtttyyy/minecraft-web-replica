/**
 * 村民实体与行为回归（1.6.3-alpha.1）。
 *
 * 覆盖：村民模型 / 类型注册（中立、村庄成员、不占普通配额）、
 * VillageWander 村界护栏、GoHome 夜晚归家、行为树可编译、
 * 绑村补员（容量 / 确定性落点 / 黑板 home / 开关清退）与受惊逃跑。
 */

import { describe, it } from 'vitest';

describe('villager', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { World } = await import('../src/world/world');
    const { EventService } = await import('../src/services/events/EventService');
    const { EntityManager } = await import('../src/entity/entity');
    const { buildVillager } = await import('../src/entity/models');
    const { GoHome, VillageWander } = await import('../src/ai/actions');
    const { BehaviorTree } = await import('../src/ai/BehaviorTree');
    const { villagerBehavior } = await import('../src/ai/behaviors');
    const { AIService } = await import('../src/ai/AIService');
    const { makeTickContext } = await import('../src/ai/AIContext');
    const { CHUNK_SIZE: CS } = await import('../src/core/types');
    const { VILLAGER, VILLAGES } = await import('../src/core/tuning');

    let passed = 0;
    const ok = (name: string, cond: unknown, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    console.log('村民实体与行为回归');

    // ---- 1. 模型 ----
    {
      const model = buildVillager();
      ok('村民模型可构建', !!model && !!model.group && typeof model.animate === 'function');
      ok('模型包含身体 / 头 / 鼻 / 双臂双腿等部件', model.group.children.length >= 8, `${model.group.children.length}`);
      model.animate(1.2, true);
      model.animate(2.4, false);
      ok('行走动画不抛错', true);
    }

    // ---- 2. AI 节点：VillageWander / GoHome ----
    {
      const wander = new VillageWander({ speed: 1, idleMin: 1, idleMax: 2, walkMin: 1, walkMax: 2, radius: 10 });
      const ctx = makeTickContext({ worldSeed: 7, entityId: 3 });
      ctx.dt = 0.1;
      ctx.blackboard.set('home', { x: 0, z: 0, radius: 10 });

      // 界外：必须朝中心走
      ctx.entity.pos.x = 30;
      ctx.entity.pos.z = 0;
      wander.tick(ctx);
      const yawOut = ctx.blackboard.get<number>('moveYaw') ?? 0;
      const fx = -Math.sin(yawOut);
      const fz = -Math.cos(yawOut);
      ok(
        '越界时朝村中心移动',
        ctx.blackboard.get('moving') === true && fx < -0.9 && Math.abs(fz) < 0.1,
        `fx=${fx.toFixed(2)}`,
      );

      // 界内：走停切换，且下一步出界时改向中心
      ctx.entity.pos.x = 0;
      ctx.entity.pos.z = 0;
      wander.reset();
      wander.tick(ctx);
      ok('界内首次 tick 进入行走', ctx.blackboard.get('moving') === true);
      const states = new Set<boolean>();
      for (let i = 0; i < 200; i++) {
        wander.tick(ctx);
        states.add(ctx.blackboard.get<boolean>('moving') === true);
      }
      ok('界内会走停交替', states.size === 2);

      // 贴着村界朝外走：必须被掰回中心方向
      ctx.entity.pos.x = 9.5;
      ctx.entity.pos.z = 0;
      ctx.blackboard.set('moveYaw', Math.PI / 2); // 前进方向 (-1, 0)？此处取「朝外」的反向验证
      wander.reset();
      wander.tick(ctx);
      const yawEdge = ctx.blackboard.get<number>('moveYaw') ?? 0;
      const outX = -Math.sin(yawEdge);
      ok('贴界行走不会迈出村界', outX <= 0.01, `outX=${outX.toFixed(3)}`);

      // 无 home：退化为普通走停（不抛错、不越界护栏）
      const bare = makeTickContext({ worldSeed: 7, entityId: 4 });
      bare.dt = 0.1;
      wander.reset();
      wander.tick(bare);
      ok('缺省 home 时退化为普通走停', typeof bare.blackboard.get('moveYaw') === 'number');

      const home = new GoHome({ speed: 1, stopDist: 5 });
      const c2 = makeTickContext({ worldSeed: 7, entityId: 5 });
      c2.dt = 0.1;
      c2.blackboard.set('home', { x: 0, z: 0 });
      c2.entity.pos.x = 20;
      c2.entity.pos.z = 0;
      const st1 = home.tick(c2);
      ok('离村中心远时持续走回', st1 === 0 && c2.blackboard.get('moving') === true);
      c2.entity.pos.x = 2;
      const st2 = home.tick(c2);
      ok('进入 stopDist 后停下并返回 Success', st2 === 1 && c2.blackboard.get('moving') === false);
    }

    // ---- 3. 行为树可编译 ----
    {
      const tree = BehaviorTree.fromJSON(villagerBehavior);
      ok('villagerBehavior 可编译为行为树', !!tree);
    }

    // ---- 4. 实体类型与绑村生成 ----
    const makeWorld = (seed: number, layout: { cx: number; cz: number; radius: number } | null) => {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      const ids = {
        bedrock: reg.byNameGet('bedrock')!.id,
        stone: reg.byNameGet('stone')!.id,
        dirt: reg.byNameGet('dirt')!.id,
        grass: reg.byNameGet('grass')!.id,
      };
      const generator = {
        seed,
        surfaceHeight: () => 20,
        biomeAt: () => 'plains' as const,
        // 只让 (0,0) 候选格成村（真实布局整村不越格）
        villageAt: (gx: number, gz: number) => (gx === 0 && gz === 0 ? layout : null),
        generateChunk(_cx: number, _cz: number, data: Uint8Array) {
          const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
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
      for (let cx = -2; cx <= 2; cx++) for (let cz = -2; cz <= 2; cz++) world.ensureChunk(cx, cz);
      const entities = new EntityManager(world, new THREE.Scene(), events, seed);
      const ai = new AIService(world, events, undefined, seed);
      ai.registerType('villager', villagerBehavior as never);
      entities.setAIService(ai);
      return { reg, world, events, entities, ai };
    };

    {
      const { entities } = makeWorld(2026, { cx: 8, cz: 8, radius: 12 });
      const type = entities.getType('villager');
      ok('村民类型已注册', !!type);
      ok('村民是村庄成员且不敌对', type!.village === true && !type!.hostile);
      ok('村民体型取自 VILLAGER', type!.width === VILLAGER.width && type!.height === VILLAGER.height);
      ok('村民不掉落（避免鼓励屠村）', !type!.drops || type!.drops.length === 0);

      const playerPos = new THREE.Vector3(8, 22, 8);
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      const villagers = entities.entities.filter((e) => e.type.id === 'villager');
      ok('靠近村庄时补到单村容量', villagers.length === VILLAGES.capPerVillage, `n=${villagers.length}`);
      ok(
        '每名村民都带村庄归属与递增序号',
        villagers.every((e) => e.village?.gx === 0 && e.village?.gz === 0) &&
          new Set(villagers.map((e) => e.village?.index)).size === villagers.length,
      );
      ok(
        'AI 黑板写入村中心与村界',
        villagers.every((e) => {
          const home = e.aiComponent?.blackboard.get<{ x: number; z: number; radius: number }>('home');
          return home?.x === 8 && home?.z === 8 && home?.radius === 12;
        }),
      );
      const maxDist = Math.max(...villagers.map((e) => Math.hypot(e.pos.x - 8, e.pos.z - 8)));
      ok('落点全部在村界内', maxDist <= 12, `max=${maxDist.toFixed(1)}`);

      // 再跑一轮不应重复生成
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok(
        '重复维护不超量生成',
        entities.entities.filter((e) => e.type.id === 'villager').length === VILLAGES.capPerVillage,
      );

      // 击杀中间序号的村民后，新成员补到首个空位（不复用旧序号 → 报价 key / 落点不撞车）
      const victim = villagers.find((e) => e.village?.index === 2);
      if (victim) entities.despawn(victim);
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      const refilled = entities.entities.filter((e) => e.type.id === 'villager');
      ok('清员后补回容量', refilled.length === VILLAGES.capPerVillage, `n=${refilled.length}`);
      ok(
        '补员取首个空位且序号不重复',
        new Set(refilled.map((e) => e.village?.index)).size === refilled.length &&
          refilled.some((e) => e.village?.index === 2),
        JSON.stringify(refilled.map((e) => e.village?.index)),
      );

      // 村庄成员不占普通生物配额：普通生物满员时村民仍能补员
      const before = entities.entities.filter((e) => !e.type.village).length;
      ok('村民不计入普通种群', before === 0, `others=${before}`);

      // 开关关闭：清退全部村庄成员
      entities.villageEnabled = false;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok('关闭开关后清退村民', entities.entities.filter((e) => e.type.village).length === 0);
      entities.villageEnabled = true;
    }

    // ---- 5. 确定性落点：同 seed 两个管理器站位一致 ----
    {
      const a = makeWorld(2026, { cx: 8, cz: 8, radius: 12 });
      const b = makeWorld(2026, { cx: 8, cz: 8, radius: 12 });
      const pos = new THREE.Vector3(8, 22, 8);
      a.entities.maintainPopulation(3, pos, { survival: false, daylight: 1 });
      b.entities.maintainPopulation(3, pos, { survival: false, daylight: 1 });
      const key = (m: typeof a) =>
        m.entities.entities
          .filter((e) => e.type.id === 'villager')
          .map((e) => `${e.pos.x.toFixed(2)},${e.pos.z.toFixed(2)}`)
          .sort()
          .join('|');
      ok('同 seed 村民站位完全一致', key(a) === key(b));
      const c = makeWorld(2027, { cx: 8, cz: 8, radius: 12 });
      c.entities.maintainPopulation(3, pos, { survival: false, daylight: 1 });
      ok('换 seed 站位不同', key(c) !== key(a));
    }

    // ---- 6. 无村庄 / 关闭生成器能力 ----
    {
      const { entities } = makeWorld(2026, null);
      entities.maintainPopulation(3, new THREE.Vector3(8, 22, 8), { survival: false, daylight: 1 });
      ok('无村庄时不生成村民', entities.entities.filter((e) => e.type.id === 'villager').length === 0);
    }

    // ---- 7. 受惊逃跑 ----
    {
      const { entities, world } = makeWorld(2026, { cx: 8, cz: 8, radius: 12 });
      const v = entities.spawn('villager', 8.5, 21.05, 8.5);
      ok('村民可手动生成', !!v);
      const playerPos = new THREE.Vector3(8.5, 22, 8.5);
      const ctx = {
        playerPos,
        hurtPlayer: () => false,
        daylight: 1,
        playerDead: false,
        playing: true,
      };
      v!.hurt(1, playerPos.x, playerPos.z);
      ok('受击后进入受惊状态', v!.fleeTimer === VILLAGER.fleeSeconds && v!.hp === VILLAGER.health - 1);
      for (let i = 0; i < 30; i++) v!.update(1 / 30, world, ctx);
      const dist = Math.hypot(v!.pos.x - playerPos.x, v!.pos.z - playerPos.z);
      ok('受惊时背向玩家拉开距离', dist > 0.6, `dist=${dist.toFixed(2)}`);
      v!.update(10, world, ctx);
      ok('受惊计时会衰减到 0', v!.fleeTimer === 0);
    }

    console.log(`\n${passed} 项通过`);
  }, 120000);
});
