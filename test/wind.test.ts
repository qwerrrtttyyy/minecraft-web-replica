/**
 * 迁移自 test/wind-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('wind', () => {
  it('全部断言', async () => {
    /**
     * 风场与花卉授粉回归（「愿春风永续」）。
     * 运行：node test/wind-check.cjs（需先 npm run test:snapshot）
     *
     * 覆盖：
     * - 风向的季节方位与「隔日顺时针偏一格」确定性
     * - 持续强度 / 阵风包络的取值范围与确定性
     * - WindSystem 的时间推进与关闭回退
     * - Botany 的风场注入 / 花卉标记 / nearestFlower / pollinate
     * - PlantRuleContext.wind() 在无注入时退回旧行为，有注入时读到 WindSystem 采样
     */
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { World } = await import('../src/world/world');
    const { Botany } = await import('../src/world/botany');
    const { EventService } = await import('../src/services/events/EventService');
    const { WIND, WindSystem, ZERO_WIND, sampleWind, windDirectionAt, windGustAt, windStrengthAt } = await import(
      '../src/world/wind'
    );
    const { FLOWER_CLUSTER, planFlowerCluster, windDirection } = await import('../src/plugins/builtin/botanyContent');
    const { CHUNK_SIZE: CS } = await import('../src/core/types');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('风场与授粉回归（愿春风永续）');

    // ---- 1. 风向 ----
    ok('春东（day 3 不偏移）', windDirectionAt('spring', 3).dx === 1 && windDirectionAt('spring', 3).dz === 0);
    ok('夏南（day 3 不偏移）', windDirectionAt('summer', 3).dx === 0 && windDirectionAt('summer', 3).dz === 1);
    ok('秋西（day 3 不偏移）', windDirectionAt('autumn', 3).dx === -1 && windDirectionAt('autumn', 3).dz === 0);
    ok('冬北（day 3 不偏移）', windDirectionAt('winter', 3).dx === 0 && windDirectionAt('winter', 3).dz === -1);
    ok(
      'day % 3 !== 0 顺时针偏一格：春→南',
      windDirectionAt('spring', 1).dx === 0 && windDirectionAt('spring', 1).dz === 1,
    );
    ok(
      '旧导出 windDirection 与新真源一致',
      JSON.stringify(windDirection('spring', 1)) === JSON.stringify(windDirectionAt('spring', 1)),
    );

    // ---- 2. 强度 / 阵风 ----
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < 400; i++) {
      const season = ['spring', 'summer', 'autumn', 'winter'][i % 4];
      const s = windStrengthAt(12345, i, i * 0.37, season);
      const g = windGustAt(12345, i, i * 0.37);
      min = Math.min(min, s);
      max = Math.max(max, s);
      assert.ok(s >= WIND.minStrength && s <= WIND.maxStrength, `strength 越界 ${s}`);
      assert.ok(g >= 0 && g <= 1, `gust 越界 ${g}`);
    }
    ok(
      '强度落在 [min, max]',
      min >= WIND.minStrength && max <= WIND.maxStrength,
      `${min.toFixed(3)}~${max.toFixed(3)}`,
    );
    ok('强度非恒定（有慢波）', max - min > 0.05, (max - min).toFixed(3));
    const strengthA = windStrengthAt(7, 9, 12.3, 'spring');
    const strengthB = windStrengthAt(7, 9, 12.3, 'spring');
    const gustA = windGustAt(7, 9, 12.3);
    const gustB = windGustAt(7, 9, 12.3);
    ok('强度确定性', strengthA === strengthB);
    ok('阵风确定性', gustA === gustB);
    const sample = sampleWind(7, 'autumn', 9, 12.3);
    ok(
      'sampleWind 与分量一致',
      sample.dx === windDirectionAt('autumn', 9).dx &&
        sample.dz === windDirectionAt('autumn', 9).dz &&
        sample.strength === windStrengthAt(7, 9, 12.3, 'autumn') &&
        sample.gust === windGustAt(7, 9, 12.3),
    );

    // ---- 3. WindSystem ----
    let day = 1;
    const wind = new WindSystem({ seed: 42, getTime: () => ({ dayCount: day }), season: () => 'spring' });
    const first = { ...wind.current };
    wind.update(0);
    ok('dt=0 不改变采样', JSON.stringify(wind.current) === JSON.stringify(first));
    wind.update(1 / 60);
    ok(
      'update 后仍在合法范围',
      wind.current.strength >= 0 && wind.current.strength <= 1 && wind.current.gust >= 0 && wind.current.gust <= 1,
    );
    wind.enabled = false;
    wind.update(1 / 60);
    ok('关闭风场回到中性微风', wind.current.strength === ZERO_WIND.strength && wind.current.gust === 0);
    wind.enabled = true;
    day = 3;
    wind.update(1 / 60);
    ok('换日后方向仍由季节 + 天数决定', wind.current.dx === windDirectionAt('spring', 3).dx);

    // ---- 4. Botany 集成 ----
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
      seed: 20261129,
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
    const botany = new Botany(world, reg, 20261129, events, { interval: 0.35, attempts: 1, radius: 8 });

    ok('花卉标记：poppy 是花', botany.isFlowerBlock(ids.poppy));
    ok('花卉标记：草方块不是花', !botany.isFlowerBlock(ids.grass));
    ok('无注入时 currentWind 为中性微风', botany.currentWind().strength === ZERO_WIND.strength);
    botany.setWindProvider(() => sample);
    ok(
      '注入后 currentWind 透传',
      botany.currentWind().strength === sample.strength && botany.currentWind().dx === sample.dx,
    );

    world.setBlock(5, 21, 5, ids.poppy);
    ok('isFlowerAt 命中 poppy', botany.isFlowerAt(5, 21, 5));
    ok('isFlowerAt 不把泥土当花', !botany.isFlowerAt(5, 20, 5));
    const near = botany.nearestFlower(5, 21, 5, 4);
    ok('nearestFlower 找到 poppy', !!near && near.x === 5 && near.z === 5 && near.block === ids.poppy);

    let pollinated = null;
    events.on('plant:pollinated', (e) => (pollinated = e));
    const before = botany.energyAt(5, 21, 5);
    ok('pollinate 返回 true', botany.pollinate(5, 21, 5, 10));
    ok('pollinate 提升能量', botany.energyAt(5, 21, 5) === Math.min(100, before + 10));
    ok('pollinate 发事件', !!pollinated && pollinated.x === 5 && pollinated.block === ids.poppy);
    ok('pollinate 对非花返回 false', botany.pollinate(5, 20, 5, 10) === false);

    // ---- 5. 规则上下文 wind() ----
    // id 92 在「仅内置」的注册表里是空位（92~97 为插件花卉预留洞位）
    const testPlant = reg.register({
      id: 92,
      name: 'test_wind_plant',
      label: '测试风植物',
      shape: 'cross',
      solid: false,
      opaque: false,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 0,
      sound: 'plant',
      tiles: { top: 'poppy', bottom: 'poppy', side: 'poppy' },
    });
    botany.registerTrait('test_wind_plant', {
      metabolism: 'solar',
      bloom: 80,
      growthCost: 10,
      shareRadius: 1,
      sharePower: 1,
    });
    let captured = null;
    botany.registerRule({
      id: 'test:wind',
      owner: 'test',
      plants: ['test_wind_plant'],
      tick(ctx) {
        captured = ctx.wind();
        return false;
      },
    });
    world.setBlock(7, 21, 7, testPlant.id);
    botany.setWindProvider(null);
    botany.tickAt(7, 21, 7);
    ok('无注入时规则读到中性微风', !!captured && captured.strength === ZERO_WIND.strength);
    botany.setWindProvider(() => sample);
    botany.tickAt(7, 21, 7);
    ok(
      '有注入时规则读到 WindSystem 采样',
      !!captured && captured.strength === sample.strength && captured.gust === sample.gust,
    );

    // ---- 6. 蜜蜂引力评分（beeAttract） ----
    {
      const attract = reg.register({
        id: 93,
        name: 'test_attract_flower',
        label: '测试蜜源花',
        shape: 'cross',
        solid: false,
        opaque: false,
        liquid: false,
        transparentPass: false,
        lightEmission: 0,
        hardness: 0,
        sound: 'plant',
        tiles: { top: 'poppy', bottom: 'poppy', side: 'poppy' },
      });
      botany.registerTrait('test_attract_flower', {
        metabolism: 'solar',
        bloom: 70,
        growthCost: 10,
        shareRadius: 1,
        sharePower: 5,
        flower: true,
        beeAttract: 7,
      });
      world.setBlock(9, 21, 9, attract.id);
      // 虞美人就在脚边（距离 0），但蜜源花引力 7 → 评分 32-49 < 0，蜜蜂宁可多飞 4 格
      const best = botany.nearestFlower(5, 21, 5, 9);
      ok(
        'beeAttract 引力让蜜蜂优先选择远处的蜜源花',
        !!best && best.block === attract.id,
        best ? `${best.x},${best.z}` : 'null',
      );
      world.setBlock(9, 21, 9, 0);
    }

    // ---- 7. 水生花卉不参与蜜蜂寻花 ----
    {
      const water = reg.register({
        id: 94,
        name: 'test_water_flower',
        label: '测试水生花',
        shape: 'cross',
        solid: false,
        opaque: false,
        liquid: false,
        transparentPass: false,
        lightEmission: 0,
        hardness: 0,
        sound: 'plant',
        waterPlant: true,
        tiles: { top: 'poppy', bottom: 'poppy', side: 'poppy' },
      });
      botany.registerTrait('test_water_flower', {
        metabolism: 'hydro',
        bloom: 70,
        growthCost: 10,
        shareRadius: 1,
        sharePower: 5,
        flower: true,
      });
      world.setBlock(6, 21, 6, water.id);
      const best = botany.nearestFlower(5, 21, 5, 3);
      ok('水生花卉被寻花排除', !!best && best.block === ids.poppy, best ? `block=${best.block}` : 'null');
      world.setBlock(6, 21, 6, 0);
    }

    // ---- 8. 花田条带聚类（flower_forest） ----
    {
      const seed = 20261129;
      ok('非 flower_forest 群系不聚类', planFlowerCluster('plains', 3, 4, seed) === null);
      const a = planFlowerCluster('flower_forest', 12, 7, seed);
      const b = planFlowerCluster('flower_forest', 12, 7, seed);
      ok('聚类选种确定性', a === b);
      // 找一个有花田的聚类单元，断言单元内所有被铺填的列都是同一种花
      let coherent = false;
      let sampled = 0;
      for (let cx = -4; cx <= 4 && !coherent; cx++) {
        for (let cz = -4; cz <= 4 && !coherent; cz++) {
          const probe = planFlowerCluster(
            'flower_forest',
            cx * FLOWER_CLUSTER.cell + 2,
            cz * FLOWER_CLUSTER.cell + 2,
            seed,
          );
          if (!probe) continue;
          const cols = new Set();
          for (let dx = 0; dx < FLOWER_CLUSTER.cell; dx++) {
            for (let dz = 0; dz < FLOWER_CLUSTER.cell; dz++) {
              const x = cx * FLOWER_CLUSTER.cell + dx;
              const z = cz * FLOWER_CLUSTER.cell + dz;
              const name = planFlowerCluster('flower_forest', x, z, seed);
              if (name) cols.add(name);
              sampled++;
            }
          }
          coherent = cols.size === 1;
        }
      }
      ok('同一聚类单元内必为同一种花', coherent, `sampled=${sampled}`);
      const flowers = new Set();
      for (let x = -40; x <= 40; x += 1) {
        const name = planFlowerCluster('flower_forest', x, 3, seed);
        if (name) flowers.add(name);
      }
      ok(
        '聚类选种只产出 8 种新花卉',
        [...flowers].every((n) => FLOWER_CLUSTER.flowers.includes(n)),
        [...flowers].join(','),
      );
    }

    log(`\n全部通过：${passed} 项`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
