/**
 * 流浪商人回归（1.6.3-alpha.1）。
 *
 * 覆盖：刷新纯逻辑（窗口 / 落点确定性）、模型、行为树可编译、
 * 限时到访（出现 / 到期离开 / 不重复生成）、开关清退与村庄成员口径。
 */

import { describe, it } from 'vitest';

describe('trader', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { traderSlot, traderSpawnPoint, traderWindow } = await import('../src/core/trader');
    const { TRADER } = await import('../src/core/tuning');
    const { BehaviorTree } = await import('../src/ai/BehaviorTree');
    const { traderBehavior } = await import('../src/ai/behaviors');
    const { buildTrader } = await import('../src/entity/models');
    const { AIService } = await import('../src/ai/AIService');

    let passed = 0;
    const ok = (name: string, cond: unknown, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    console.log('流浪商人回归');

    // ---- 1. 窗口纯逻辑 ----
    {
      ok(
        'slot 边界',
        traderSlot(0) === 0 &&
          traderSlot(599.9) === 0 &&
          traderSlot(600) === 1 &&
          traderSlot(1199) === 1 &&
          traderSlot(1200) === 2,
      );
      const w = traderWindow(2026, 700);
      ok('窗口起点 / 结束时刻', w.slot === 1 && w.start === 600 && w.end === 600 + TRADER.lifetime, `end=${w.end}`);
      ok(
        '窗口判定恒定',
        w.appears === traderWindow(2026, 700).appears && w.appears === traderWindow(2026, 900).appears,
      );
      // 同一 slot 内扫多个时刻，appears 必须一致（实体只在窗口内存活，判定不能中途翻转）
      let stable = true;
      for (let t = 600; t < w.end; t += 37) if (traderWindow(2026, t).appears !== w.appears) stable = false;
      ok('窗口内存活期内 appears 稳定', stable);

      const a = traderSpawnPoint(2026, 1, 0, 0);
      ok('落点同参数恒等', JSON.stringify(a) === JSON.stringify(traderSpawnPoint(2026, 1, 0, 0)));
      const d = Math.hypot(a.x, a.z);
      ok('落点在环形带内', d >= TRADER.spawnMin - 1e-9 && d <= TRADER.spawnMax + 1e-9, `d=${d.toFixed(2)}`);
      const b = traderSpawnPoint(2026, 2, 0, 0);
      ok('不同窗口落点不同', JSON.stringify(a) !== JSON.stringify(b));
    }

    // ---- 2. 模型 ----
    {
      const model = buildTrader();
      ok('商人模型可构建', !!model && !!model.group && typeof model.animate === 'function');
      ok('模型含袍 / 兜帽 / 眼罩 / 双臂双腿等部件', model.group.children.length >= 8, `${model.group.children.length}`);
      model.animate(1.2, true);
      model.animate(2.4, false);
      ok('行走动画不抛错', true);
    }

    // ---- 3. 行为树可编译 ----
    {
      const tree = BehaviorTree.fromJSON(traderBehavior as never);
      ok('traderBehavior 可被行为树解析', !!tree);
    }

    // ---- 4. 实体层：限时到访 ----
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { World } = await import('../src/world/world');
    const { EventService } = await import('../src/services/events/EventService');
    const { EntityManager } = await import('../src/entity/entity');
    const { CHUNK_SIZE: CS } = await import('../src/core/types');
    const events = new EventService();

    const makeWorld = (seed: number) => {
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
        villageAt: () => null,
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
      const world = new World(reg, generator, events);
      for (let cx = -3; cx <= 3; cx++) for (let cz = -3; cz <= 3; cz++) world.ensureChunk(cx, cz);
      return { reg, world, generator };
    };

    // 找一个确定出现的窗口（seed 2026 的窗口序列里挑第一个）
    const seed = 2026;
    let slot = -1;
    for (let s = 0; s < 64 && slot < 0; s++) if (traderWindow(seed, s * TRADER.cooldown).appears) slot = s;
    ok('测试能找到一个出现窗口', slot >= 0, `slot=${slot}`);

    {
      const { world } = makeWorld(seed);
      const entities = new EntityManager(world, new THREE.Scene(), events, seed);
      const ai = new AIService(world, events, undefined, seed);
      ai.registerType('trader', traderBehavior as never);
      entities.setAIService(ai);

      const type = entities.getType('trader');
      ok('商人类型已注册且为村庄成员', !!type && type.village === true && !type.hostile);
      ok('体型取自 TRADER', type!.width === TRADER.width && type!.height === TRADER.height);

      const playerPos = new THREE.Vector3(0, 22, 0);
      world.playTime = slot * TRADER.cooldown + 10;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      const traders = entities.entities.filter((e) => e.type.id === 'trader');
      ok('窗口内生成一位商人', traders.length === 1, `n=${traders.length}`);
      const t = traders[0];
      ok('记录到访序号 serial', t.trader?.serial === slot, `serial=${t.trader?.serial}`);
      const dist = t ? Math.hypot(t.pos.x - 0, t.pos.z - 0) : 999;
      ok(
        '落点在玩家周围环形带内',
        dist >= TRADER.spawnMin - 1 && dist <= TRADER.spawnMax + 1,
        `dist=${dist.toFixed(1)}`,
      );
      const home = t?.aiComponent?.blackboard.get<{ x: number; z: number; radius: number }>('home');
      ok(
        'AI 黑板写入落点与活动半径',
        home?.radius === TRADER.radius && Math.hypot(home!.x - t.pos.x, home!.z - t.pos.z) < 1,
        JSON.stringify(home),
      );

      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok('窗口内不重复生成', entities.entities.filter((e) => e.type.id === 'trader').length === 1);

      // 逻辑时钟（world.time）在暂停 / loading 也会推进；限时到访只认 playTime，
      // 否则开着交易面板商人寿命照样流失
      world.time += 9999;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok('暂停不消耗到访寿命', entities.entities.filter((e) => e.type.id === 'trader').length === 1);

      // 游玩时间到点才离开
      world.playTime = slot * TRADER.cooldown + TRADER.lifetime + 1;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok('到期自行离开', entities.entities.filter((e) => e.type.id === 'trader').length === 0);

      // 不占普通种群配额
      ok('商人不计入普通种群', entities.entities.filter((e) => !e.type.village).length === 0);

      // 开关关闭 → 清退全部村庄成员
      entities.villageEnabled = false;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      ok('关闭开关清退商人', entities.entities.filter((e) => e.type.village).length === 0);
      entities.villageEnabled = true;

      // 下一个出现窗口再访：应重新生成，且 serial 跟随新窗口
      let nextSlot = -1;
      for (let s = slot + 1; s < 96 && nextSlot < 0; s++)
        if (traderWindow(seed, s * TRADER.cooldown).appears) nextSlot = s;
      ok('能找到下一个出现窗口', nextSlot >= 0, `next=${nextSlot}`);
      world.playTime = nextSlot * TRADER.cooldown + 10;
      entities.maintainPopulation(3, playerPos, { survival: false, daylight: 1 });
      const again = entities.entities.filter((e) => e.type.id === 'trader');
      ok('下一窗口重新生成', again.length === 1, `n=${again.length}`);
      ok('serial 跟随新窗口', again[0]?.trader?.serial === nextSlot, `serial=${again[0]?.trader?.serial}`);
    }

    // ---- 5. 确定性：同 seed 落点一致；换 seed 大概率不同 ----
    {
      const key = (s: number) => {
        const { world } = makeWorld(s);
        const m = new EntityManager(world, new THREE.Scene(), events, s);
        world.playTime = slot * TRADER.cooldown + 10;
        m.maintainPopulation(3, new THREE.Vector3(0, 22, 0), { survival: false, daylight: 1 });
        return m.entities
          .filter((e) => e.type.id === 'trader')
          .map((e) => `${e.pos.x.toFixed(2)},${e.pos.z.toFixed(2)}`)
          .join('|');
      };
      const sameA = key(2026);
      const sameB = key(2026);
      ok('同 seed 商人落点一致', sameA === sameB, `${sameA} vs ${sameB}`);
      ok('换 seed 落点不同', key(2027) !== sameA);
    }

    console.log(`trader: ${passed} 项通过`);
  });
});
