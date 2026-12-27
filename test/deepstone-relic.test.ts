/**
 * 深岩之脉 P3：地下遗物回归。
 *
 * 覆盖：战利品池数据契约与材料可用性、列判定确定性、开箱惰性填充、
 * 生成期放箱与运行期判定同源、默认关闭零影响、Worker 逐位复刻。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { CAVE_LAYERS } from '../src/world/caveLayers';
import {
  DEEPSTONE_RELIC_MATERIALS,
  DEEPSTONE_RELIC_POOLS,
  RELIC_CHANCE,
  RELIC_GRID,
  RELIC_ROLLS,
  relicChestAt,
  relicColumnAt,
  relicLayerAtY,
  rollRelicLoot,
  seedRelicChest,
  type RelicChestSink,
} from '../src/world/deepstoneRelics';
import { blockIdSource, DefaultGenerator } from '../src/world/generator';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2026;
const CHUNK_BYTES = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT;
const LAYER = CHUNK_SIZE * CHUNK_SIZE;
const panelsSrc = readFileSync(path.join(__dirname, '../src/bootstrap/panels.ts'), 'utf8');
const bootSrc = readFileSync(path.join(__dirname, '../src/bootstrap/boot.ts'), 'utf8');
const genSrc = readFileSync(path.join(__dirname, '../src/world/generator.ts'), 'utf8');

const registry = () => {
  const r = new BlockRegistry();
  registerBuiltinBlocks(r);
  return r;
};
const makeGen = (options = {}) => new DefaultGenerator(SEED, registry(), options);
const makeWorkerGen = (g: DefaultGenerator) => {
  const c = g.workerConfig;
  return new DefaultGenerator(c.seed, blockIdSource(c.ids), c.options);
};
const chunk = (g: DefaultGenerator, cx: number, cz: number) => {
  const d = new Uint16Array(CHUNK_BYTES);
  g.generateChunk(cx, cz, d);
  return d;
};
const signature = (d: Uint16Array) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) {
    h ^= d[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
};
/** 找出开启态下含遗物箱的区块（确定性扫描，最多 40 个） */
const findRelicChunk = () => {
  const on = makeGen({ deepstone: true });
  const chestId = registry().byNameGet('chest')!.id;
  for (let k = 0; k < 40; k++) {
    const cx = (k % 8) - 4;
    const cz = Math.floor(k / 8) - 2;
    const d = chunk(on, cx, cz);
    let found = 0;
    for (let i = 0; i < d.length; i++) if (d[i] === chestId) found++;
    if (found > 0) return { cx, cz, d, chestId, found, on };
  }
  return null;
};

class MockSink implements RelicChestSink {
  readonly cells = new Map<string, [string, number][]>();
  peek(x: number, y: number, z: number): [string, number][] | null {
    return this.cells.get(`${x},${y},${z}`) ?? null;
  }
  put(x: number, y: number, z: number, material: string, count: number): number {
    const k = `${x},${y},${z}`;
    const list = this.cells.get(k) ?? [];
    list.push([material, count]);
    this.cells.set(k, list);
    return count;
  }
}

describe('deepstone-relic · 地下遗物与战利品', () => {
  it('战利品池数据契约：三带、权重正、数量合法、材料全部已注册', () => {
    expect(Object.keys(DEEPSTONE_RELIC_POOLS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    const reg = registry();
    for (const pool of Object.values(DEEPSTONE_RELIC_POOLS)) {
      expect(pool.length).toBeGreaterThanOrEqual(RELIC_ROLLS[1]);
      for (const e of pool) {
        expect(e.weight).toBeGreaterThan(0);
        expect(e.min).toBeGreaterThan(0);
        expect(e.max).toBeGreaterThanOrEqual(e.min);
        expect(e.max).toBeLessThanOrEqual(64);
      }
    }
    for (const m of DEEPSTONE_RELIC_MATERIALS) expect(reg.byNameGet(m)).toBeTruthy();
    expect(new Set(DEEPSTONE_RELIC_MATERIALS).size).toBe(DEEPSTONE_RELIC_MATERIALS.length);
    expect(JSON.parse(JSON.stringify(DEEPSTONE_RELIC_POOLS))).toEqual(DEEPSTONE_RELIC_POOLS);
    expect(RELIC_CHANCE).toBeGreaterThan(0);
    expect(RELIC_GRID).toBeGreaterThanOrEqual(8);
  });

  it('列判定：确定性、网格中心唯一、y 落在带内且避开接缝', () => {
    const hits: { x: number; z: number; y: number; layer: string }[] = [];
    for (let gx = -6; gx <= 6; gx++) {
      for (let gz = -6; gz <= 6; gz++) {
        for (let ox = 0; ox < RELIC_GRID; ox++) {
          for (let oz = 0; oz < RELIC_GRID; oz++) {
            const x = gx * RELIC_GRID + ox;
            const z = gz * RELIC_GRID + oz;
            const a = relicColumnAt(SEED, x, z);
            expect(a).toEqual(relicColumnAt(SEED, x, z));
            if (!a) continue;
            hits.push({ x, z, y: a.y, layer: a.layer });
            const def = CAVE_LAYERS.find((l) => l.id === a.layer)!;
            expect(a.y).toBeGreaterThanOrEqual(def.minY + 2);
            expect(a.y).toBeLessThanOrEqual(def.maxY - 2);
            expect(relicLayerAtY(a.y)).toBe(a.layer);
            expect(relicChestAt(SEED, x, a.y, z)).toBe(a.layer);
            expect(relicChestAt(SEED, x, a.y + 1, z)).toBeNull();
          }
        }
      }
    }
    expect(hits.length).toBeGreaterThan(5);
    // 每格最多 1 个中心
    const keys = hits.map((h) => `${Math.floor(h.x / RELIC_GRID)},${Math.floor(h.z / RELIC_GRID)}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('战利品抽取：确定性、3~5 项、无重复、数量与材料都在池内', () => {
    const sample = relicColumnAt(SEED, 3, -5) ?? relicColumnAt(SEED, 15, 3);
    // 用一个确定命中的坐标
    let hit: { x: number; y: number; z: number; layer: string } | null = null;
    for (let x = -72; x < 72 && !hit; x++) {
      for (let z = -72; z < 72 && !hit; z++) {
        const c = relicColumnAt(SEED, x, z);
        if (c) hit = { x, y: c.y, z, layer: c.layer };
      }
    }
    expect(hit).toBeTruthy();
    const h = hit!;
    void sample;
    const roll = rollRelicLoot(SEED, h.x, h.y, h.z);
    expect(roll).toEqual(rollRelicLoot(SEED, h.x, h.y, h.z));
    expect(roll.length).toBeGreaterThanOrEqual(RELIC_ROLLS[0]);
    expect(roll.length).toBeLessThanOrEqual(RELIC_ROLLS[1]);
    expect(new Set(roll.map((r) => r[0])).size).toBe(roll.length);
    const pool = DEEPSTONE_RELIC_POOLS[h.layer as keyof typeof DEEPSTONE_RELIC_POOLS];
    for (const [m, n] of roll) {
      const e = pool.find((p) => p.material === m);
      expect(e).toBeTruthy();
      expect(n).toBeGreaterThanOrEqual(e!.min);
      expect(n).toBeLessThanOrEqual(e!.max);
    }
    expect(rollRelicLoot(SEED, h.x, h.y + 1, h.z)).toEqual([]);
  });

  it('惰性填充：首次写入、二次不重灌、非命中坐标不动', () => {
    let h: { x: number; y: number; z: number } | null = null;
    for (let x = -72; x < 72 && !h; x++) {
      for (let z = -72; z < 72 && !h; z++) {
        const c = relicColumnAt(SEED, x, z);
        if (c) h = { x, y: c.y, z };
      }
    }
    expect(h).toBeTruthy();
    const c = h!;
    const sink = new MockSink();
    expect(seedRelicChest(sink, SEED, c.x, c.y, c.z)).toBeGreaterThanOrEqual(RELIC_ROLLS[0]);
    const before = JSON.stringify([...sink.cells]);
    expect(seedRelicChest(sink, SEED, c.x, c.y, c.z)).toBe(0);
    expect(JSON.stringify([...sink.cells])).toBe(before);
    expect(seedRelicChest(sink, SEED, c.x, c.y + 1, c.z)).toBe(0);
    // 玩家已清空过的箱子（空数组）不再灌满
    sink.cells.set(`${c.x},${c.y},${c.z}`, []);
    expect(seedRelicChest(sink, SEED, c.x, c.y, c.z)).toBeGreaterThan(0);
  });

  it('生成接线：遗物箱落在命中坐标、下方实心、默认关闭时不出现', () => {
    const found = findRelicChunk();
    expect(found).toBeTruthy();
    const f = found!;
    for (let i = 0; i < f.d.length; i++) {
      if (f.d[i] !== f.chestId) continue;
      const y = Math.floor(i / LAYER);
      const within = i % LAYER;
      const lx = within % CHUNK_SIZE;
      const lz = Math.floor(within / CHUNK_SIZE);
      const wx = f.cx * CHUNK_SIZE + lx;
      const wz = f.cz * CHUNK_SIZE + lz;
      expect(y).toBeLessThan(CAVE_LAYERS[0].maxY);
      expect(relicChestAt(SEED, wx, y, wz)).toBeTruthy();
      expect(f.d[i - LAYER]).not.toBe(0);
    }
    const off = makeGen();
    const offData = chunk(off, f.cx, f.cz);
    let offChests = 0;
    for (let i = 0; i < offData.length; i++) if (offData[i] === f.chestId) offChests++;
    expect(offChests).toBe(0);
  });

  it('开启态 Worker 逐位复刻（遗物箱同坐标同判定）', () => {
    const found = findRelicChunk();
    expect(found).toBeTruthy();
    const f = found!;
    const worker = makeWorkerGen(f.on);
    expect(signature(chunk(worker, f.cx, f.cz))).toBe(signature(f.d));
    expect(f.on.workerConfig.ids.chest).toBe(f.chestId);
  });

  it('运行期接线静态断言：首次开箱调用惰性填充，坐标走规范坐标', () => {
    expect(panelsSrc).toContain('seedRelicChest(chests, seed, x, p.y, z)');
    expect(panelsSrc).toContain('world.planet.wrapBlock(p.x)');
    expect(panelsSrc).toContain('if (deepstoneEnabled)');
    expect(bootSrc).toContain('deepstone: launch.deepstone,');
    expect(genSrc).toContain('relicColumnAt(this.seed, this.planet.wrapBlock(wx), this.planet.wrapBlock(wz))');
    expect(genSrc).toContain('this.ids.chest = id(');
  });
});
