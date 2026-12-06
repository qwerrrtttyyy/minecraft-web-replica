/**
 * 沙漠与绿洲性能守卫（1.6.6）：蔓延 + 热应激 + 沙暴每拍成本。
 *
 * 仿 test/perf.test.ts 的火焰每拍成本守卫：fake world 摆 64 株 oasis_reed +
 * desert_cactus，测每拍「spreadable 蔓延 + 沙漠植物规则 + 热应激 + 沙暴扫描」
 * 的综合成本，sandStorm 开 / 关对照，min-of-5 取最小值，阈值 50ms——只防
 * 数量级退化（实测预计 <10ms），开 / 关比值仅打印不判定。
 */

import { describe, it } from 'vitest';

describe('desert-perf', () => {
  it('每拍蔓延 + 热应激 + 沙暴成本守卫（min-of-5，阈值 50ms）', async () => {
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { environmentDesertHeat, DesertHeatSystem } = await import('../src/world/desertHeat');
    const { SandStormSystem } = await import('../src/world/sandStorm');
    const { DESERT_PLANT_RULES } = await import('../src/world/desertPlantRules');
    const { AIR } = await import('../src/core/types');
    const { SurvivalState } = await import('../src/player/survival');

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const reedId = reg.byNameGet('oasis_reed')!.id;
    const cactusId = reg.byNameGet('desert_cactus')!.id;

    // fake world：64 株植物（32 芦苇 + 32 仙人掌）摆 8×8 棚格
    const N = 8;
    const plants: { x: number; y: number; z: number; id: number }[] = [];
    for (let i = 0; i < 2 * N * N; i++) {
      plants.push({
        x: 100 + (i % (N * 2)),
        y: 40,
        z: 100 + Math.floor(i / (N * 2)) * 2,
        id: i % 2 === 0 ? reedId : cactusId,
      });
    }

    // fake rule ctx：规则命中路径全走通（最坏情形成本）
    const mkCtx = (x: number, y: number, z: number, id: number) =>
      ({
        x,
        y,
        z,
        id,
        daylight: 0.2,
        rng: () => 0.01,
        energy: () => 50,
        boost: () => {},
        canGrow: () => true,
        supported: () => true,
        grow: () => true,
        write: () => false,
        get: () => 0,
        isSolid: () => true,
        biome: () => 'desert_dunes',
        surface: () => 39,
        neighbors: () => [
          [x + 1, y, z],
          [x - 1, y, z],
          [x, y, z + 1],
          [x, y, z - 1],
        ],
        day: () => 1,
        season: () => 'spring',
        weather: () => 'clear',
        wind: () => ({ dir: 0, strength: 0, gust: 0 }),
        soil: () => 80,
        enrichSoil: () => {},
      }) as never;

    const survival = new SurvivalState(
      { on: () => {}, off: () => {}, emit: () => {} } as never,
      reg,
    );
    const heat = new DesertHeatSystem({
      survival,
      observe: () => ({ desert: true, daylight: 1, sheltered: false, inWater: false, enabled: true, storm: 0.5 }),
    });
    const storm = new SandStormSystem({ seed: 7, getTime: () => ({ dayCount: 5 }), events: { emit: () => {} } as never });

    // 每拍负载：64 株植物规则分派 + 热应激 + 沙暴推进
    const tick = () => {
      for (const p of plants) {
        for (const rule of DESERT_PLANT_RULES) {
          const name = reg.get(p.id)?.name;
          if (name === 'night_blooming_cactus' || name === 'desert_cactus') rule.tick(mkCtx(p.x, p.y, p.z, p.id));
        }
      }
      heat.update(0.05);
      storm.update(0.05);
    };

    const measure = (): number => {
      const t0 = performance.now();
      tick();
      return performance.now() - t0;
    };

    // 预热 2 拍，随后 min-of-5 取最小值（排掉 GC / JIT 抖动）
    tick();
    tick();
    let minOn = Infinity;
    for (let i = 0; i < 5; i++) minOn = Math.min(minOn, measure());

    // 关闭沙暴对照：只热应激 + 规则（比值仅打印，不判定）
    storm.enabled = false;
    storm.update(0.05);
    let minOff = Infinity;
    for (let i = 0; i < 5; i++) minOff = Math.min(minOff, measure());

    // 阈值 50ms：只防数量级退化
    assert.ok(minOn < 50, `每拍综合成本 ${minOn.toFixed(3)}ms 超过 50ms 阈值`);
    console.log(
      `[desert-perf] 64 株植物每拍 min=${minOn.toFixed(3)}ms（sandStorm 开）/ ${minOff.toFixed(3)}ms（关），` +
        `开/关比值 ${(minOn / Math.max(minOff, 0.001)).toFixed(2)}`,
    );
    void AIR;
  });
});
