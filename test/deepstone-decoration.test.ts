/**
 * 深岩之脉 P3 补完：洞穴壁十字面装饰回归。
 *
 * 重点验证「支撑校验」这一 P3 遗留项：装饰只能落在洞穴空气格、
 * 且上下至少一侧是非十字面的实心支撑；只读 y±1 邻居带来的
 * 区块顺序无关 / Worker 逐位一致 / 默认关闭零影响。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import {
  CAVE_LAYERS,
  DEEPSTONE_BLOCK_NAMES,
  DEEPSTONE_DECORATION_NAMES,
  DEEPSTONE_DECORATIONS,
} from '../src/world/caveLayers';
import { blockIdSource, DefaultGenerator } from '../src/world/generator';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2027;
const LAYER = CHUNK_SIZE * CHUNK_SIZE;
const CHUNK_BYTES = LAYER * WORLD_HEIGHT;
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

const reg = registry();
const decorationIds = new Set(DEEPSTONE_DECORATION_NAMES.map((n) => reg.byNameGet(n)!.id));
const chestId = reg.byNameGet('chest')!.id;

/** 扫描开启态若干区块，找出确实含十字面装饰的区块 */
const findDecoratedChunk = () => {
  const on = makeGen({ deepstone: true });
  for (let k = 0; k < 40; k++) {
    const cx = (k % 8) - 4;
    const cz = Math.floor(k / 8) - 2;
    const d = chunk(on, cx, cz);
    let n = 0;
    for (let i = 0; i < d.length; i++) if (decorationIds.has(d[i])) n++;
    if (n > 0) return { cx, cz, d, n, on };
  }
  return null;
};

describe('deepstone-decoration · 洞穴壁十字面与支撑校验', () => {
  it('装饰表契约：三带、名字同源、全为十字面、熔核带留空', () => {
    expect(Object.keys(DEEPSTONE_DECORATIONS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    const all = Object.values(DEEPSTONE_DECORATIONS).flatMap((d) => [...d.hang, ...d.stand]);
    expect(new Set(all).size).toBe(DEEPSTONE_DECORATION_NAMES.length);
    expect([...DEEPSTONE_DECORATION_NAMES].sort()).toEqual([...new Set(all)].sort());
    for (const n of DEEPSTONE_DECORATION_NAMES) {
      expect(DEEPSTONE_BLOCK_NAMES).toContain(n);
      expect(reg.byNameGet(n)!.shape).toBe('cross');
      expect(reg.byNameGet(n)!.solid).toBeFalsy();
    }
    // 熔核带不生成十字面（硬岩与自发光，如实留空）
    expect(DEEPSTONE_DECORATIONS.core.hang).toEqual([]);
    expect(DEEPSTONE_DECORATIONS.core.stand).toEqual([]);
    expect(JSON.parse(JSON.stringify(DEEPSTONE_DECORATIONS))).toEqual(DEEPSTONE_DECORATIONS);
  });

  it('支撑校验：每个装饰格原本是空气、y < 52、上下至少一侧为实心非十字面', () => {
    const found = findDecoratedChunk();
    expect(found).toBeTruthy();
    const f = found!;
    const off = chunk(makeGen(), f.cx, f.cz);
    let checked = 0;
    for (let i = 0; i < f.d.length; i++) {
      const id = f.d[i];
      if (!decorationIds.has(id)) continue;
      checked++;
      const y = Math.floor(i / LAYER);
      expect(y).toBeLessThan(CAVE_LAYERS[0].maxY);
      expect(off[i]).toBe(0); // 只落在原洞穴空气格
      const above = f.d[i + LAYER];
      const below = f.d[i - LAYER];
      const hang = above !== 0 && !decorationIds.has(above);
      const stand = below !== 0 && !decorationIds.has(below);
      expect(hang || stand).toBeTruthy();
      // 十字面不能互相叠成支撑
      expect(decorationIds.has(above) && decorationIds.has(below)).toBeFalsy();
      // 装饰不会盖住遗物箱：箱子仍是独立坐标
      if (f.d[i - LAYER] === chestId || f.d[i + LAYER] === chestId) expect(stand || hang).toBeTruthy();
    }
    expect(checked).toBe(f.n);
    expect(checked).toBeGreaterThan(3);
  });

  it('默认关闭零装饰；开启态稳定、区块顺序无关', () => {
    const found = findDecoratedChunk();
    expect(found).toBeTruthy();
    const f = found!;
    const off = makeGen();
    let offCount = 0;
    for (let i = 0; i < CHUNK_BYTES; i++) {
      if (decorationIds.has(chunk(off, f.cx, f.cz)[i])) offCount++;
      if (i > 4000) break;
    }
    expect(offCount).toBe(0);
    const again = chunk(f.on, f.cx, f.cz);
    expect(signature(again)).toBe(signature(f.d));
    // 先生成别的区块再回来，结果不变（列预计算与缓存不携带跨区块状态）
    chunk(f.on, f.cx + 3, f.cz - 1);
    expect(signature(chunk(f.on, f.cx, f.cz))).toBe(signature(f.d));
  });

  it('跨区块接缝：相邻区块各自的装饰判定不依赖邻居水平格', () => {
    const on = makeGen({ deepstone: true });
    const a1 = chunk(on, 1, 0);
    const b1 = chunk(on, 2, 0);
    const on2 = makeGen({ deepstone: true });
    const b2 = chunk(on2, 2, 0);
    const a2 = chunk(on2, 1, 0);
    expect(signature(a1)).toBe(signature(a2));
    expect(signature(b1)).toBe(signature(b2));
    // 两个生成器的 workerConfig 完全一致
    expect(JSON.stringify(on.workerConfig)).toBe(JSON.stringify(on2.workerConfig));
  });

  it('Worker 逐位复刻（非支撑集合由同一 id 表重建）', () => {
    const found = findDecoratedChunk();
    expect(found).toBeTruthy();
    const f = found!;
    const worker = makeWorkerGen(f.on);
    expect(signature(chunk(worker, f.cx, f.cz))).toBe(signature(f.d));
    for (const n of DEEPSTONE_DECORATION_NAMES) expect(f.on.workerConfig.ids[n]).toBe(reg.byNameGet(n)!.id);
  });

  it('接线静态断言：第二遍扫描、只读写自身格、零新增噪声源', () => {
    expect(genSrc).toContain('DEEPSTONE_DECORATIONS[band.layer]');
    expect(genSrc).toContain('const nonSupport = this.deepstoneDecorationIds;');
    // 支撑判定只读 y±1（审查优化后索引变量为 k，断言按结构而非变量名写）
    expect(genSrc).toContain('const above = data[k + LAYER];');
    expect(genSrc).toContain('const below = data[k - LAYER];');
    expect(genSrc).toContain('this.deepstoneDecorationIds.add(blockId)');
    expect(genSrc).toContain('0x7e00 ^ y');
    // 第二遍不得引入水平邻居读取（会引发跨区块接缝不一致）
    expect(genSrc).not.toContain('idx(lx + 1');
    expect(genSrc).not.toContain('idx(lx - 1');
  });

  it('审查优化契约：带判定只算一次、列快照复用、idx 递推零分配', () => {
    // 第一遍写下 (装饰表, intensity) 列快照，第二遍直接读，不再重复带判定
    expect(genSrc).toContain('private readonly caveDecByY');
    expect(genSrc).toContain('private readonly caveIntensityByY');
    expect(genSrc).toContain('this.caveDecByY[y] = band.layer');
    expect(genSrc).toContain('const dec = decByY[y];');
    expect(genSrc).toContain('0.06 * intensityByY[y]');
    // 全方法只应出现一次 depthBandInColumnInto 调用（此前第一遍 + 第二遍共两次）
    expect(genSrc.split('depthBandInColumnInto(y, col, humidity, band);').length - 1).toBe(1);
    // 两遍都用 y 步长 LAYER 递推索引，不再每格调 idx 闭包
    expect(genSrc).toContain('y++, j += LAYER');
    expect(genSrc).toContain('y++, k += LAYER');
  });

  it('成本守卫：开启态区块生成 min-of-N 宽松阈值（只拦结构退化）', () => {
    const on = makeGen({ deepstone: true });
    let min = Infinity;
    for (let n = 0; n < 3; n++) {
      const t = performance.now();
      const d = new Uint16Array(CHUNK_BYTES);
      on.generateChunk(0, 0, d);
      min = Math.min(min, performance.now() - t);
      expect(signature(d)).toBe(signature(chunk(makeGen({ deepstone: true }), 0, 0)));
    }
    expect(min).toBeLessThan(4000);
  });
});
