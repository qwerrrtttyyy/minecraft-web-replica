/**
 * P5-12b 薄雪层融化回归。
 *
 * 覆盖：
 * 1. 规则纯函数：温度阈值 / 天空光门槛 / 直射加成 / 阴影衰减 / 热源必化；
 * 2. 集成：温暖群系消失、寒冷不消失、地下 / 浓阴不消失、热源旁消失；
 * 3. 确定性：同 seed 同推进序列逐格一致，哈希同参一致；
 * 4. 分帧预算：单拍评估 / 融化数不超上限，轮换扫描能覆盖聚焦半径内全部区块；
 * 5. 全局融化：聚焦半径之外的已生成区块由全局轮换补齐，同样随温度 / 日照融化。
 *
 * 零 three / DOM，直吃 src TS（TST-002）。
 */
import { describe, expect, it } from 'vitest';
import { EventService } from '../src/core/events';
import { SNOW_MELT } from '../src/core/tuning';
import { CHUNK_SIZE } from '../src/core/types';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import type { IWorldGenerator } from '../src/world/generator';
import { SnowMeltSystem, snowMeltChance, snowMeltHash } from '../src/world/snowMelt';
import { World } from '../src/world/world';

const CS = CHUNK_SIZE;
const GROUND_Y = 30;

interface FakeGenOpts {
  temperature: (x: number, z: number) => number;
}

/** 合成世界：整片草方块地表（y=GROUND_Y），无装饰、无结构，光照初始化为露天 */
function makeGenerator(reg: BlockRegistry, opts: FakeGenOpts): IWorldGenerator {
  const grass = reg.byNameGet('grass')!.id;
  return {
    seed: 1,
    generateChunk(_cx, _cz, data) {
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          data[(GROUND_Y * CS + lz) * CS + lx] = grass;
        }
      }
    },
    surfaceHeight: () => GROUND_Y,
    biomeAt: () => 'plains',
    columnInfo: (x, z) => ({
      x,
      z,
      height: GROUND_Y,
      biome: 'plains' as const,
      temperature: opts.temperature(x, z),
      humidity: 0.5,
      slope: 0,
    }),
  };
}

function makeWorld(temperature: (x: number, z: number) => number) {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const gen = makeGenerator(reg, { temperature });
  const world = new World(reg, gen, new EventService());
  return { reg, world, layerId: reg.byNameGet('snow_layer')!.id };
}

function placeSnow(world: World, layerId: number, positions: readonly (readonly [number, number])[]): void {
  for (const [x, z] of positions) world.setBlock(x, GROUND_Y + 1, z, layerId);
}

function makeMelt(world: World, reg: BlockRegistry, seed = 20261129, temperature?: (x: number, z: number) => number) {
  return new SnowMeltSystem({
    world,
    registry: reg,
    seed,
    temperatureAt: temperature ?? (() => 0.9),
    daylight: () => 1,
  });
}

function hashData(data: Uint16Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

describe('薄雪层融化 · 规则纯函数', () => {
  it('温度不超过 0.15 一律不化（含恰好在阈值）', () => {
    expect(snowMeltChance({ temperature: 0.15, skyLight: 15, daylight: 1, heatNear: false })).toBe(0);
    expect(snowMeltChance({ temperature: 0.0, skyLight: 15, daylight: 1, heatNear: false })).toBe(0);
    expect(
      snowMeltChance({ temperature: SNOW_MELT.tempThreshold + 1e-6, skyLight: 15, daylight: 1, heatNear: false }),
    ).toBeGreaterThan(0);
  });

  it('天空光低于门槛（地下 / 浓阴）不化，即使温度很高', () => {
    expect(
      snowMeltChance({ temperature: 0.9, skyLight: SNOW_MELT.minSkyLight - 1, daylight: 1, heatNear: false }),
    ).toBe(0);
    expect(
      snowMeltChance({ temperature: 0.9, skyLight: SNOW_MELT.minSkyLight, daylight: 1, heatNear: false }),
    ).toBeGreaterThan(0);
  });

  it('直射（白天 + 高天空光）概率高于阴影，热源必化且不受温度限制', () => {
    const sun = snowMeltChance({ temperature: 0.4, skyLight: 15, daylight: 1, heatNear: false });
    const shade = snowMeltChance({ temperature: 0.4, skyLight: 10, daylight: 1, heatNear: false });
    const night = snowMeltChance({ temperature: 0.4, skyLight: 15, daylight: 0, heatNear: false });
    expect(sun).toBeGreaterThan(shade);
    expect(night).toBeLessThan(sun);
    expect(snowMeltChance({ temperature: 0.02, skyLight: 15, daylight: 1, heatNear: true })).toBe(1);
  });

  it('哈希确定性：同参一致、随 tick 变化', () => {
    const a = snowMeltHash(7, 1, 31, 2, 5);
    expect(snowMeltHash(7, 1, 31, 2, 5)).toBe(a);
    expect(snowMeltHash(7, 1, 31, 2, 6)).not.toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
  });
});

describe('薄雪层融化 · 集成', () => {
  it('温暖群系露天薄雪按节拍消失', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(0, 0);
    placeSnow(world, layerId, [[5, 5]]);
    const melt = makeMelt(world, reg, 20261129, () => 0.9);
    melt.update(SNOW_MELT.interval, { x: 5, z: 5 });
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(0);
    expect(melt.stats.melted).toBe(1);
  });

  it('中温下按概率节奏消失（非每拍必化，但有限拍内必然融化）', () => {
    const { reg, world, layerId } = makeWorld(() => 0.6);
    world.ensureChunk(0, 0);
    placeSnow(world, layerId, [[5, 5]]);
    const melt = makeMelt(world, reg, 4242, () => 0.6);
    let ticks = 0;
    while (world.getBlock(5, GROUND_Y + 1, 5) === layerId && ticks < 20) {
      melt.update(SNOW_MELT.interval, { x: 5, z: 5 });
      ticks++;
    }
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThan(20);
  });

  it('寒冷群系薄雪长期不消失', () => {
    const { reg, world, layerId } = makeWorld(() => 0.05);
    world.ensureChunk(0, 0);
    placeSnow(world, layerId, [[5, 5]]);
    const melt = makeMelt(world, reg, 1, () => 0.05);
    for (let i = 0; i < 30; i++) melt.update(SNOW_MELT.interval, { x: 5, z: 5 });
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(layerId);
    expect(melt.stats.melted).toBe(0);
  });

  it('地下 / 浓阴（天空光 0）薄雪不消失', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(0, 0);
    const chunk = world.getChunk(0, 0)!;
    chunk.sky.fill(0);
    placeSnow(world, layerId, [[5, 5]]);
    const melt = makeMelt(world, reg, 7, () => 0.9);
    for (let i = 0; i < 20; i++) melt.update(SNOW_MELT.interval, { x: 5, z: 5 });
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(layerId);
  });

  it('热源（营火）旁薄雪立即消失，低温也生效', () => {
    const { reg, world, layerId } = makeWorld(() => 0.02);
    world.ensureChunk(0, 0);
    const campfire = reg.byNameGet('campfire')!.id;
    world.setBlock(6, GROUND_Y + 1, 5, campfire);
    placeSnow(world, layerId, [[5, 5]]);
    const melt = makeMelt(world, reg, 99, () => 0.02);
    melt.update(SNOW_MELT.interval, { x: 5, z: 5 });
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(0);
  });

  it('远端（聚焦半径外）区块由全局轮换覆盖，最终也融化', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(5, 5);
    placeSnow(world, layerId, [[88, 88]]);
    const melt = makeMelt(world, reg, 5, () => 0.9);
    // 聚焦点落在 (0,0) 区块，唯一已生成区块在 (5,5)：聚焦子集为空，额度全给全局轮换
    melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    expect(world.getBlock(88, GROUND_Y + 1, 88)).toBe(0);
    expect(melt.stats.globalScanned).toBe(1);
    expect(melt.stats.chunksScanned).toBeLessThanOrEqual(SNOW_MELT.chunksPerTick);
  });

  it('没有聚焦点时也做全局轮换（调用方未传焦点不停融）', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(3, -2);
    placeSnow(world, layerId, [[56, -24]]);
    const melt = makeMelt(world, reg, 6, () => 0.9);
    melt.update(SNOW_MELT.interval, null);
    expect(world.getBlock(56, GROUND_Y + 1, -24)).toBe(0);
    expect(melt.stats.globalScanned).toBe(1);
  });

  it('轮换扫描覆盖聚焦半径内全部区块（25 块薄雪全部消失）', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    const positions: [number, number][] = [];
    for (let cx = -2; cx <= 2; cx++) {
      for (let cz = -2; cz <= 2; cz++) {
        world.ensureChunk(cx, cz);
        positions.push([cx * CS + 8, cz * CS + 8]);
      }
    }
    placeSnow(world, layerId, positions);
    const melt = makeMelt(world, reg, 11, () => 0.9);
    for (let i = 0; i < 8; i++) melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    for (const [x, z] of positions) expect(world.getBlock(x, GROUND_Y + 1, z)).toBe(0);
  });
});

describe('薄雪层融化 · 确定性与预算', () => {
  it('同 seed 两次推进逐格一致', () => {
    const layout: [number, number][] = [];
    for (let i = 0; i < 24; i++) layout.push([2 + (i % 6), 2 + Math.floor(i / 6)]);
    const results: { hash: number; melted: number }[] = [];
    for (let run = 0; run < 2; run++) {
      const { reg, world, layerId } = makeWorld(() => 0.6, 31337);
      world.ensureChunk(0, 0);
      placeSnow(world, layerId, layout);
      const melt = makeMelt(world, reg, 31337, () => 0.6);
      for (let i = 0; i < 8; i++) melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
      results.push({ hash: hashData(world.getChunk(0, 0)!.data), melted: melt.stats.melted });
    }
    expect(results[1].hash).toBe(results[0].hash);
    expect(results[1].melted).toBe(results[0].melted);
  });

  it('聚焦区优先，且聚焦 + 全局合计不超每拍上限', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    for (let cx = -2; cx <= 2; cx++) for (let cz = -2; cz <= 2; cz++) world.ensureChunk(cx, cz);
    for (const [cx, cz] of [
      [10, 0],
      [0, 10],
      [-10, 0],
      [0, -10],
    ] as const)
      world.ensureChunk(cx, cz);
    placeSnow(world, layerId, [[8, 8]]);
    const melt = makeMelt(world, reg, 13, () => 0.9);
    melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    expect(melt.stats.chunksScanned).toBe(SNOW_MELT.chunksPerTick);
    expect(melt.stats.focusScanned).toBe(Math.min(SNOW_MELT.focusChunksPerTick, 25));
    expect(melt.stats.globalScanned).toBe(melt.stats.chunksScanned - melt.stats.focusScanned);
  });

  it('全局轮换确定性：远端区块同 seed 同推进序列逐格一致', () => {
    const cells: [number, number][] = [
      [-1, -1],
      [0, 0],
      [1, 1],
      [8, 0],
      [0, 8],
      [-8, 0],
      [0, -8],
      [8, 8],
    ];
    const run = () => {
      const { reg, world, layerId } = makeWorld(() => 0.7);
      for (const [cx, cz] of cells) world.ensureChunk(cx, cz);
      placeSnow(
        world,
        layerId,
        cells.map(([cx, cz]) => [cx * CS + 8, cz * CS + 8]),
      );
      const melt = makeMelt(world, reg, 778899, () => 0.7);
      for (let i = 0; i < 10; i++) melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
      return cells.map(([cx, cz]) => hashData(world.getChunk(cx, cz)!.data));
    };
    expect(run()).toEqual(run());
  });

  it('单拍评估数不超上限（无融化条件下耗尽评估预算）', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(0, 0);
    // 同一列叠两层薄雪：256 列 × 2 层 = 512 个候选，超过单拍上限；
    // 天空光压到门槛以下 → 全部不化，评估预算成为约束。
    world.getChunk(0, 0)!.sky.fill(0);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        world.setBlock(lx, GROUND_Y + 1, lz, layerId);
        world.setBlock(lx, GROUND_Y + 2, lz, layerId);
      }
    }
    const melt = makeMelt(world, reg, 2026, () => 0.9);
    melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    expect(melt.stats.candidates).toBe(SNOW_MELT.maxEvalPerTick);
    expect(melt.stats.evaluated).toBe(SNOW_MELT.maxEvalPerTick);
    expect(melt.stats.melted).toBe(0);
    expect(melt.stats.chunksScanned).toBeLessThanOrEqual(SNOW_MELT.chunksPerTick);
  });

  it('单拍融化数不超上限（高温露天条件下耗尽融化预算）', () => {
    const { reg, world, layerId } = makeWorld(() => 0.9);
    world.ensureChunk(0, 0);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        world.setBlock(lx, GROUND_Y + 1, lz, layerId);
        world.setBlock(lx, GROUND_Y + 2, lz, layerId);
      }
    }
    const melt = makeMelt(world, reg, 2026, () => 0.9);
    melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    expect(melt.stats.evaluated).toBe(SNOW_MELT.maxMeltsPerTick);
    expect(melt.stats.melted).toBe(SNOW_MELT.maxMeltsPerTick);
    expect(melt.stats.melted).toBeLessThanOrEqual(SNOW_MELT.maxMeltsPerTick);
    expect(melt.stats.evaluated).toBeLessThanOrEqual(SNOW_MELT.maxEvalPerTick);

    // 计时仅打印参考（TST-006：不做绝对墙钟断言）
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) melt.update(SNOW_MELT.interval, { x: 8, z: 8 });
    const ms = (performance.now() - t0) / 50;
    console.log(`[snow-melt] 单拍平均耗时（512 候选饱和）≈ ${ms.toFixed(3)} ms`);
  });
});
