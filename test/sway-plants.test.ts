/**
 * 「飘摇的植物」内容更新回归（插件 id 307~314 末位追加）。
 *
 * 覆盖：
 * - 8 种风摇植物的 id 契约（307~314 无空洞、插件段末位追加、旧 id 不动）
 * - crossHeight / 群系 spawn / trait 结构
 * - 7 条新规则的纯函数行为（确定性 fake ctx，不依赖概率收敛）
 * - 自然生成选种：群系权重、nearWater 约束、确定性
 */

import { describe, expect, it } from 'vitest';
import { builtinPlugins } from '../src/plugins/builtin';
import { planSwaySpawn, SWAY_PLANTS, SWAY_RULES } from '../src/plugins/builtin/botanySway';
import type { PlantRule, PlantRuleContext } from '../src/world/plantRules';
import type { WindSample } from '../src/world/wind';

const planSpawn = planSwaySpawn;

function plant(name: string) {
  const p = SWAY_PLANTS.find((p) => p.name === name);
  expect(p, `植物 ${name} 应存在`).toBeDefined();
  return p!;
}

function rule(id: string): PlantRule {
  const r = SWAY_RULES.find((r) => r.id.endsWith(id));
  expect(r, `规则 ${id} 应存在`).toBeDefined();
  return r!;
}

/** 确定性 fake ctx：平坦世界 y=20 草方块，风场与随机数可注入 */
function makeCtx(
  plantName: string,
  opts: Partial<{
    wind: WindSample;
    rng: number;
    daylight: number;
    weather: string;
    season: string;
    solidNeighbors: boolean;
  }> = {},
) {
  const wind: WindSample = opts.wind ?? { dx: 1, dz: 0, strength: 0.3, gust: 0.1 };
  const rngValue = opts.rng ?? 0.99; // 缺省恒 > 所有可能的概率门槛 → 概率分支不触发
  const id = plant(plantName).id;
  const writes: { x: number; y: number; z: number; id: number; kind: string }[] = [];
  const boosts: { x: number; y: number; z: number; delta: number }[] = [];
  const ctx: PlantRuleContext = {
    x: 10,
    y: 21,
    z: 10,
    id,
    daylight: opts.daylight ?? 0.5,
    rng: () => rngValue,
    energy: () => 50,
    boost: (x, y, z, delta) => boosts.push({ x, y, z, delta }),
    canGrow: () => true,
    supported: () => true,
    grow: (x, y, z, bid, kind) => {
      writes.push({ x, y, z, id: bid, kind });
      return true;
    },
    write: (x, y, z, bid, kind) => {
      writes.push({ x, y, z, id: bid, kind });
      return true;
    },
    get: (_x, y, _z) => {
      if (y <= 20) return 1; // 地面
      return 0; // 其余全空
    },
    isSolid: (x, y, z) => y <= 20 || (opts.solidNeighbors === true && !(x === 10 && z === 10)),
    biome: () => 'plains',
    surface: () => 20,
    neighbors: (x, y, z) =>
      [
        [x + 1, y, z],
        [x - 1, y, z],
        [x, y, z + 1],
        [x, y, z - 1],
      ] as [number, number, number][],
    day: () => 3,
    season: () => opts.season ?? 'spring',
    weather: () => opts.weather ?? 'clear',
    wind: () => wind,
    soil: () => 100,
    enrichSoil: () => undefined,
  };
  return { ctx, writes, boosts };
}

const noWind: WindSample = { dx: 1, dz: 0, strength: 0, gust: 0 };
const strongWind: WindSample = { dx: 1, dz: 0, strength: 0.6, gust: 0.8 };

describe('sway-plants', () => {
  it('内置插件已登记到组装根（否则方块与规则永不生效）', () => {
    expect(builtinPlugins.some((p) => p.manifest.id === 'core:sway-plants')).toBe(true);
  });

  it('8 种风摇植物占用 307~314，无空洞、既有段不动', () => {
    expect(SWAY_PLANTS.length).toBe(8);
    expect(new Set(SWAY_PLANTS.map((p) => p.id)).size).toBe(8);
    expect(Math.min(...SWAY_PLANTS.map((p) => p.id))).toBe(307);
    expect(Math.max(...SWAY_PLANTS.map((p) => p.id))).toBe(314);
    // 1~306 段（内置 + 既有插件）不动，新植物只允许落在 307~314
    expect(SWAY_PLANTS.filter((p) => p.id < 307).length).toBe(0);
    expect(SWAY_PLANTS.filter((p) => p.id > 314).length).toBe(0);
  });

  it('摇曳几何与生成域契约', () => {
    // 高秆顶格风摆，矮丛贴地
    expect(plant('sway_reed').crossHeight).toBe(1);
    expect(plant('gust_moss').crossHeight).toBeLessThan(0.5);
    expect(plant('hanging_vine').crossHeight).toBeGreaterThan(0.9);
    // 风苇 / 飘带草临水，风郁金香开花产蜜
    expect(plant('sway_reed').nearWater).toBe(true);
    expect(plant('ribbon_grass').nearWater).toBe(true);
    expect(plant('wind_tulip').trait.flower).toBe(true);
    expect(plant('wind_tulip').trait.harvest).toEqual({ item: 'item:nectar', count: 1 });
  });

  it('风苇：静风不动作；强风 + 阵风 + 蓄能向上拔高一节', () => {
    const calm = makeCtx('sway_reed', { wind: noWind, rng: 0.1 });
    expect(rule('sway-reed-tall').tick(calm.ctx)).toBe(false);
    expect(calm.writes.length).toBe(0);

    // rng=0.1 → 概率门全过；能量桩 50 < 80 → 只补能不拔高
    const windy = makeCtx('sway_reed', { wind: strongWind, rng: 0.1 });
    expect(rule('sway-reed-tall').tick(windy.ctx)).toBe(false);
    expect(windy.writes.length).toBe(0);
    expect(windy.boosts.length).toBe(1);

    // 蓄满后阵风拔高：目标 (10, 22, 10) 为空 → grow
    const taller = makeCtx('sway_reed', { wind: strongWind, rng: 0.1 });
    (taller.ctx as { energy: () => number }).energy = () => 90;
    expect(rule('sway-reed-tall').tick(taller.ctx)).toBe(true);
    expect(taller.writes).toEqual([{ x: 10, y: 22, z: 10, id: plant('sway_reed').id, kind: 'grow' }]);
  });

  it('垂藤：只在顶棚或侧墙支撑时朝上攀垂，静风僵住', () => {
    const calm = makeCtx('hanging_vine', { wind: noWind, rng: 0.1 });
    expect(rule('hanging-vine-droop').tick(calm.ctx)).toBe(false);

    // 目标 (10,22,10) 上上方 (10,23,10) 桩为空 → 无支撑不生长
    const free = makeCtx('hanging_vine', { wind: strongWind, rng: 0.1 });
    expect(rule('hanging-vine-droop').tick(free.ctx)).toBe(false);

    // 风郁金香背风落种：风向 (1,0) → 落种点在 (9,21,10)
    const tulip = makeCtx('wind_tulip', { wind: strongWind, rng: 0.1 });
    expect(rule('tulip-leeward').tick(tulip.ctx)).toBe(true);
    expect(tulip.writes).toEqual([{ x: 9, y: 21, z: 10, id: plant('wind_tulip').id, kind: 'spread' }]);
  });

  it('气生藓：贴干补能、离干停滞；蒲苇强风补能', () => {
    const bare = makeCtx('gust_moss', { wind: strongWind, rng: 0.1 });
    expect(rule('moss-trunk').tick(bare.ctx)).toBe(false);
    expect(bare.boosts.length).toBe(0);

    const trunk = makeCtx('gust_moss', { wind: strongWind, rng: 0.1, solidNeighbors: true });
    expect(rule('moss-trunk').tick(trunk.ctx)).toBe(false); // 只 boost 不改世界
    expect(trunk.boosts).toEqual([{ x: 10, y: 21, z: 10, delta: 4 }]);

    const pampas = makeCtx('pampas', { wind: strongWind, rng: 0.1 });
    expect(rule('pampas-wind').tick(pampas.ctx)).toBe(false);
    expect(pampas.boosts).toEqual([{ x: 10, y: 21, z: 10, delta: 6 }]);
  });

  it('风絮草：阵风沿下风最远 3 格落种；飘带草雨天 + 起风叠加补能', () => {
    const puff = makeCtx('drift_puff', { wind: strongWind, rng: 0.01 });
    expect(rule('drift-puff-disperse').tick(puff.ctx)).toBe(true);
    expect(puff.writes).toEqual([{ x: 11, y: 21, z: 10, id: plant('drift_puff').id, kind: 'spread' }]);

    const rain = makeCtx('ribbon_grass', { weather: 'rain', rng: 0.1 });
    expect(rule('ribbon-storm').tick(rain.ctx)).toBe(false);
    expect(rain.boosts).toEqual([{ x: 10, y: 21, z: 10, delta: 8 }]);
    const storm = makeCtx('ribbon_grass', { weather: 'rain', wind: strongWind, rng: 0.1 });
    rule('ribbon-storm').tick(storm.ctx);
    expect(storm.boosts).toEqual([{ x: 10, y: 21, z: 10, delta: 12 }]);
  });

  it('翠帷蕨：柔光窗口内补能扩散，直晒静默', () => {
    const shade = makeCtx('veil_fern', { daylight: 0.3, rng: 0.1 });
    expect(rule('veil-shade').tick(shade.ctx)).toBe(false);
    expect(shade.boosts.length).toBe(1);

    const sun = makeCtx('veil_fern', { daylight: 0.9, rng: 0.1 });
    expect(rule('veil-shade').tick(sun.ctx)).toBe(false);
    expect(sun.boosts.length).toBe(0);
  });

  it('自然生成选种：群系权重生效、nearWater 临水约束、确定性', () => {
    expect(planSpawn('plains', 0.0001, true)).toBeTypeOf('string');
    // 临水约束：同样权重下 nearWater 物种（风苇在前）只在临水时命中，
    // 无水时被跳过、不挤占后面物种的权重， Plains 落到首个非临水种蒲苇
    expect(planSpawn('plains', 0.0001, true)).toBe('sway_reed');
    expect(planSpawn('plains', 0.0001, false)).toBe('pampas');
    // 确定性：同参数两次调用一致
    expect(planSpawn('beach', 0.0005, true)).toBe(planSpawn('beach', 0.0005, true));
  });
});
