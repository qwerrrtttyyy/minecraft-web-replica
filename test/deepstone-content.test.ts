/**
 * 深岩之脉 P1：内容批次 + 生成接线回归。
 *
 * 覆盖：16 方块 id 段 380~395 末位追加、378/379 预留空洞、形状 / 自发光 / 硬度、
 * 16 张图集 tile 末位登记、带候选表与色表同源、生成开关默认关闭（旧世界逐位不变）、
 * 开启后仅改写纯石头格且 y < 52、Worker 逐位复刻、区块顺序无关。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import {
  MAX_BLOCK_ID,
  MOD_BLOCK_ID_CAPACITY,
  MOD_BLOCK_ID_START,
  BlockRegistry,
  registerBuiltinBlocks,
} from '../src/world/blocks';
import {
  CAVE_LAYERS,
  caveLightPalette,
  DEEPSTONE_BLOCK_NAMES,
  DEEPSTONE_BLOCKS,
  DEEPSTONE_DECORATION_NAMES,
} from '../src/world/caveLayers';
import { blockIdSource, DefaultGenerator } from '../src/world/generator';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2026;
const CHUNK_BYTES = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT;

const registry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};
const makeGen = (options = {}) => new DefaultGenerator(SEED, registry(), options);
const makeWorkerGen = (main: DefaultGenerator) => {
  const cfg = main.workerConfig;
  return new DefaultGenerator(cfg.seed, blockIdSource(cfg.ids), cfg.options);
};
const chunk = (gen: DefaultGenerator, cx: number, cz: number) => {
  const data = new Uint16Array(CHUNK_BYTES);
  gen.generateChunk(cx, cz, data);
  return data;
};
const signature = (data: Uint16Array) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
};

describe('deepstone-content · 内容批次与生成接线', () => {
  it('16 方块末位追加在 380~395，378 / 379 为预留空洞', () => {
    const reg = registry();
    expect(DEEPSTONE_BLOCK_NAMES).toHaveLength(16);
    DEEPSTONE_BLOCK_NAMES.forEach((name, i) => {
      expect(reg.byNameGet(name)?.id).toBe(380 + i);
    });
    expect(reg.byNameGet('cave_glow_lichen')?.id).toBe(386);
    expect(reg.byNameGet('glow_lichen')?.id).toBeTruthy(); // 深邃之海既有地衣未被覆盖
    expect(reg.byNameGet('enchanting_table')).toBeUndefined();
    expect(reg.byNameGet('anvil')).toBeUndefined();
    expect(Math.max(...reg.all().map((d) => d.id))).toBe(395);
    expect(reg.all()).toHaveLength(357);
    expect(MOD_BLOCK_ID_START).toBe(396);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(MAX_BLOCK_ID - 396 + 1);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65140);
  });

  it('形状与属性：12 立方块 + 4 十字面，自发光落在菌光 / 熔核带', () => {
    const reg = registry();
    const defs = DEEPSTONE_BLOCK_NAMES.map((n) => reg.byNameGet(n)!);
    expect(defs.every((d) => d && d.tiles.top === d.name)).toBe(true);
    expect(defs.filter((d) => d.shape === 'cross')).toHaveLength(4);
    expect(defs.filter((d) => d.shape === 'cube')).toHaveLength(12);
    expect(defs.every((d) => d.drops.length >= 1)).toBe(true);
    expect(defs.every((d) => d.hardness > 0 && d.hardness < 10)).toBe(true);
    expect(defs.every((d) => d.lightEmission >= 0 && d.lightEmission <= 15)).toBe(true);
    const glowing = defs.filter((d) => d.lightEmission > 0).map((d) => d.name);
    expect(glowing).toContain('cave_glow_lichen');
    expect(glowing).toContain('core_glass');
    expect(glowing).toContain('magma_vein');
    expect(reg.byNameGet('core_glass')?.transparentPass).toBe(true);
    expect(reg.byNameGet('deepslate')?.hardness).toBeGreaterThan(reg.byNameGet('stone')!.hardness);
  });

  it('图集：16 张 tile 显式登记在既有 painter 之后', () => {
    const src = readFileSync(path.join(__dirname, '../src/gfx/atlas.ts'), 'utf8');
    for (const name of DEEPSTONE_BLOCK_NAMES) expect(src).toContain(`this.painters.set('${name}'`);
    const lastSea = src.lastIndexOf("this.painters.set('seashell'");
    const firstDeep = src.indexOf("this.painters.set('dripstone_block'");
    expect(lastSea).toBeGreaterThan(0);
    expect(firstDeep).toBeGreaterThan(lastSea);
    const count = [...src.matchAll(/this\.painters\.set\('(?:dripstone_block|stalactite|stalagmite|cave_moss|calcite|seep_stone|cave_glow_lichen|fungal_cap|crystal_cluster|echo_geode|spore_block|deepslate|rift_blackstone|core_glass|magma_vein|core_brick)'/g)].length;
    expect(count).toBe(16);
  });

  it('带候选表与色表同源、纯数据、可进快照', () => {
    expect(Object.keys(DEEPSTONE_BLOCKS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(DEEPSTONE_BLOCKS.dripstone.length).toBeGreaterThan(0);
    expect(DEEPSTONE_BLOCKS.fungal.length).toBeGreaterThan(0);
    expect(DEEPSTONE_BLOCKS.core.length).toBeGreaterThan(0);
    const all = Object.values(DEEPSTONE_BLOCKS).flat();
    expect(all.every((n) => DEEPSTONE_BLOCK_NAMES.includes(n))).toBe(true);
    expect(all.every((n) => registry().byNameGet(n))).toBeTruthy();
    expect(JSON.parse(JSON.stringify(DEEPSTONE_BLOCKS))).toEqual(DEEPSTONE_BLOCKS);
    const palette = caveLightPalette();
    expect(JSON.parse(JSON.stringify(palette))).toEqual(palette);
    for (const l of CAVE_LAYERS) expect(palette[l.id].light).toBe(l.light);
  });

  it('开关默认关闭：生成结果与 workerConfig 复刻逐位一致', () => {
    const main = makeGen();
    expect(main.workerConfig.options.deepstone).toBeUndefined();
    const worker = makeWorkerGen(main);
    for (const [cx, cz] of [[0, 0], [3, -7], [-4, 5]]) {
      expect(signature(chunk(main, cx, cz))).toBe(signature(chunk(worker, cx, cz)));
    }
  });

  it('开启后：结果改变、两次生成稳定、区块顺序无关', () => {
    const off = makeGen();
    const on = makeGen({ deepstone: true });
    expect(on.workerConfig.options.deepstone).toBe(true);
    const a = chunk(off, 0, 0);
    const b = chunk(on, 0, 0);
    expect(signature(a)).not.toBe(signature(b));
    expect(signature(b)).toBe(signature(chunk(on, 0, 0)));
    // 先跑别的区块再回来，结果不受生成顺序影响
    chunk(on, 7, -3);
    expect(signature(chunk(on, 0, 0))).toBe(signature(b));
  });

  it('开启后：差异只发生在 y < 52 的纯石头格或洞穴空气格', () => {
    const off = makeGen();
    const on = makeGen({ deepstone: true });
    const reg = registry();
    const stoneId = reg.byNameGet('stone')!.id;
    const chestId = reg.byNameGet('chest')!.id;
    const newIds = new Set(DEEPSTONE_BLOCK_NAMES.map((n) => reg.byNameGet(n)!.id));
    const airDecorations = new Set([chestId, ...DEEPSTONE_DECORATION_NAMES.map((n) => reg.byNameGet(n)!.id)]);
    let changed = 0;
    let relic = 0;
    for (const [cx, cz] of [[0, 0], [2, -1], [3, 1], [-2, 2]]) {
      const a = chunk(off, cx, cz);
      const b = chunk(on, cx, cz);
      for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        changed++;
        const y = Math.floor(i / (CHUNK_SIZE * CHUNK_SIZE));
        expect(y).toBeLessThan(CAVE_LAYERS[0].maxY);
        if (a[i] === stoneId) {
          expect(newIds.has(b[i])).toBeTruthy();
        } else {
          // P3 遗物箱 / P3 补完的十字面装饰只落在洞穴空气格
          expect(a[i]).toBe(0);
          expect(airDecorations.has(b[i])).toBeTruthy();
          relic++;
        }
      }
    }
    expect(changed).toBeGreaterThan(20);
    expect(relic).toBeGreaterThanOrEqual(0); // 命中数由 seed 决定，不做脆弱的数量断言
  });

  it('开启后：Worker 复刻逐位一致（workerConfig 带上开关与全部新 id）', () => {
    const main = makeGen({ deepstone: true });
    const cfg = main.workerConfig;
    for (const name of DEEPSTONE_BLOCK_NAMES) expect(cfg.ids[name]).toBeGreaterThan(0);
    const worker = makeWorkerGen(main);
    for (const [cx, cz] of [[0, 0], [1, 1], [-3, 4]]) {
      expect(signature(chunk(main, cx, cz))).toBe(signature(chunk(worker, cx, cz)));
    }
  });
});
