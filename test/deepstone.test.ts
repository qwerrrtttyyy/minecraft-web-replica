/**
 * 深岩之脉（Deepstone Veins）P0：地下垂直分带纯逻辑回归。
 *
 * 覆盖：配置表不变量、值噪声确定性 / 低频、边界扰动、带边界单调、
 * 带判定（地表 / 三带 / 基岩）、湿度适配度、跨区块接缝、区块顺序无关、
 * 纯数据快照、以及 min-of-N + 宽松阈值的成本守卫（TST-007）。
 */

import { describe, expect, it } from 'vitest';
import { WORLD_HEIGHT } from '../src/core/types';
import {
  bandIntensity,
  CAVE_BOUNDARY_WOBBLE,
  CAVE_LAYERS,
  CAVE_WAVELENGTH,
  type CaveBand,
  caveBandEdges,
  caveBoundaryOffset,
  type CaveColumn,
  caveColumnAt,
  caveColumnAtInto,
  type CaveLayerId,
  caveLightPalette,
  caveValueNoise2,
  depthBand,
  depthBandInColumn,
  depthBandInColumnInto,
  layerById,
  makeCaveBandResult,
  makeCaveColumn,
  nominalLayerAtY,
} from '../src/world/caveLayers';

const SEED = 2026;
const ORDER: readonly CaveBand[] = ['surface', 'dripstone', 'fungal', 'core', 'bedrock'];

describe('deepstone · 地下垂直分带', () => {
  it('配置表不变量：三带、边界连续、间距足够容纳扰动', () => {
    expect(CAVE_LAYERS).toHaveLength(3);
    expect(CAVE_LAYERS.map((l) => l.id)).toEqual(['dripstone', 'fungal', 'core']);
    for (let i = 0; i < CAVE_LAYERS.length; i++) {
      const l = CAVE_LAYERS[i];
      expect(l.minY).toBeGreaterThan(0);
      expect(l.maxY).toBeLessThan(WORLD_HEIGHT);
      expect(l.maxY).toBeGreaterThan(l.minY);
      expect(l.humidity[0]).toBeGreaterThanOrEqual(0);
      expect(l.humidity[1]).toBeLessThanOrEqual(1);
      expect(l.humidity[1]).toBeGreaterThan(l.humidity[0]);
      expect(l.light).toBeGreaterThanOrEqual(0);
      expect(l.light).toBeLessThanOrEqual(15);
      expect(l.tint).toHaveLength(3);
      expect(l.tint.every((c) => c >= 0 && c <= 1)).toBe(true);
      if (i > 0) {
        expect(CAVE_LAYERS[i - 1].minY).toBe(l.maxY);
        expect(CAVE_LAYERS[i - 1].minY - l.minY).toBeGreaterThan(2 * CAVE_BOUNDARY_WOBBLE);
      }
    }
    expect(CAVE_LAYERS[0].maxY).toBe(52);
    expect(CAVE_LAYERS[CAVE_LAYERS.length - 1].minY).toBe(1);
  });

  it('值噪声：确定性、范围 [-1,1]、低频、salt 分流', () => {
    const a = caveValueNoise2(37, -91, SEED, 0x1234);
    expect(a).toBe(caveValueNoise2(37, -91, SEED, 0x1234));
    expect(a).toBeGreaterThanOrEqual(-1);
    expect(a).toBeLessThanOrEqual(1);
    expect(caveValueNoise2(37, -91, SEED + 1, 0x1234)).not.toBe(a);
    expect(caveValueNoise2(37, -91, SEED, 0x1235)).not.toBe(a);
    // 低频：1 格步进的变化远小于跳跃整整一个波长
    for (let i = 0; i < 40; i++) {
      const x = i * 7 - 130;
      const near = Math.abs(caveValueNoise2(x, 21, SEED) - caveValueNoise2(x + 1, 21, SEED));
      const far = Math.abs(caveValueNoise2(x, 21, SEED) - caveValueNoise2(x + CAVE_WAVELENGTH, 21, SEED));
      expect(near).toBeLessThan(0.5);
      expect(far).toBeLessThanOrEqual(2);
    }
  });

  it('边界扰动：整数、有界、确定性、单调边界', () => {
    for (let i = 0; i < 64; i++) {
      const x = i * 13 - 400;
      const z = i * 29 - 700;
      for (const boundary of CAVE_LAYERS.map((l) => l.minY)) {
        const off = caveBoundaryOffset(x, z, SEED, boundary);
        expect(Number.isInteger(off)).toBe(true);
        expect(Math.abs(off)).toBeLessThanOrEqual(CAVE_BOUNDARY_WOBBLE);
        expect(off).toBe(caveBoundaryOffset(x, z, SEED, boundary));
      }
      const edges = caveBandEdges(x, z, SEED);
      expect(edges).toHaveLength(3);
      for (let j = 0; j < edges.length; j++) {
        expect(edges[j].edge).toBeGreaterThanOrEqual(1);
        expect(edges[j].edge).toBeLessThan(WORLD_HEIGHT);
        if (j > 0) expect(edges[j - 1].edge).toBeGreaterThan(edges[j].edge);
      }
    }
  });

  it('带判定：地表 / 三带 / 基岩与典型高度', () => {
    expect(depthBand(60, 8, 8, SEED, 0.5).band).toBe('surface');
    expect(depthBand(52, 8, 8, SEED, 0.5).band).toBe('surface');
    expect(depthBand(0, 8, 8, SEED, 0.5).band).toBe('bedrock');
    expect(depthBand(40, 8, 8, SEED, 0.7).band).toBe('dripstone');
    expect(depthBand(16, 8, 8, SEED, 0.5).band).toBe('fungal');
    expect(depthBand(4, 8, 8, SEED, 0.2).band).toBe('core');
    const r = depthBand(16, 8, 8, SEED, 0.5);
    expect(r.layer).toBe('fungal');
    expect(r.intensity).toBeGreaterThanOrEqual(0);
    expect(r.intensity).toBeLessThanOrEqual(1);
    expect(Number.isInteger(r.edge)).toBe(true);
    expect(r.band).toBe(r.layer);
    expect(depthBand(60, 8, 8, SEED, 0.5).layer).toBeNull();
  });

  it('湿度适配度：带内为 1，带外平滑衰减且钳在 [0,1]', () => {
    for (const l of CAVE_LAYERS) {
      const mid = (l.humidity[0] + l.humidity[1]) / 2;
      expect(bandIntensity(l.id, mid)).toBe(1);
      expect(bandIntensity(l.id, -1)).toBeGreaterThanOrEqual(0);
      expect(bandIntensity(l.id, 2)).toBeLessThanOrEqual(1);
    }
    expect(bandIntensity('core', 1)).toBeLessThan(bandIntensity('core', 0.4));
    expect(bandIntensity('dripstone', 0)).toBeLessThan(bandIntensity('dripstone', 0.5));
    expect(layerById('fungal').label).toBe('菌光带');
    expect(() => layerById('unknown' as CaveLayerId)).toThrow();
  });

  it('确定性：同坐标逐位一致，区块生成顺序无关', () => {
    const xs = [-33, -1, 0, 15, 16, 47, 128];
    const zs = [-48, -1, 0, 15, 16, 63];
    const ys = [1, 4, 8, 16, 24, 40, 52, 60];
    const collect = (reverse: boolean) => {
      const map = new Map<string, string>();
      const xx = reverse ? [...xs].reverse() : xs;
      const zz = reverse ? [...zs].reverse() : zs;
      for (const y of ys) {
        for (const x of xx) {
          for (const z of zz) {
            map.set(`${y},${x},${z}`, JSON.stringify(depthBand(y, x, z, SEED, 0.55)));
          }
        }
      }
      return [...map.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('|');
    };
    expect(collect(false)).toBe(collect(true));
    expect(collect(false)).toBe(collect(false));
  });

  it('跨区块接缝：x/z=15→16 的低频边界连续', () => {
    for (const boundary of CAVE_LAYERS.map((l) => l.minY)) {
      for (let z = -60; z < 60; z += 7) {
        const a = caveBoundaryOffset(15, z, SEED, boundary);
        const b = caveBoundaryOffset(16, z, SEED, boundary);
        expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
      }
      for (let x = -60; x < 60; x += 7) {
        const a = caveBoundaryOffset(x, 15, SEED, boundary);
        const b = caveBoundaryOffset(x, 16, SEED, boundary);
        expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('沿 y 的带序列单调：不会出现逆向跨带或地下空洞', () => {
    for (const [x, z] of [
      [0, 0],
      [15, 16],
      [-47, 33],
    ]) {
      let prev = -1;
      for (let y = WORLD_HEIGHT - 1; y >= 0; y--) {
        const idx = ORDER.indexOf(depthBand(y, x, z, SEED, 0.5).band);
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeGreaterThanOrEqual(prev);
        prev = idx;
      }
    }
  });

  it('纯数据可进快照：配置表与结果对象无函数 / 可序列化', () => {
    expect(JSON.parse(JSON.stringify(CAVE_LAYERS))).toEqual(CAVE_LAYERS);
    const r = depthBand(16, 15, 16, SEED, 0.6);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(Object.values(r).every((v) => typeof v !== 'function')).toBe(true);
    expect(typeof caveValueNoise2).toBe('function');
  });

  it('成本守卫：min-of-N + 宽松阈值（TST-007，结构量为主）', () => {
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) acc += depthBand(i % 64, i % 97 - 48, (i * 7) % 89 - 44, SEED, 0.5).edge;
      return acc;
    };
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBe(base);
      min = Math.min(min, performance.now() - t);
    }
    // 极宽松阈值：只拦「意外引入 O(n²) 结构 / 每次调用重建大对象」，不拦机型抖动
    expect(min).toBeLessThan(1000);
  });

  it('列预计算契约：caveColumnAt 与 caveBandEdges 一致、纯数据、边界单调', () => {
    for (const seed of [2026, 777, -1]) {
      for (let i = 0; i < 24; i++) {
        const x = i * 17 - 200;
        const z = i * 31 - 360;
        const col: CaveColumn = caveColumnAt(x, z, seed);
        expect(JSON.parse(JSON.stringify(col))).toEqual(col);
        expect(col.e0).toBeGreaterThan(col.e1);
        expect(col.e1).toBeGreaterThan(col.e2);
        expect(col.e2).toBeGreaterThanOrEqual(1);
        expect(col.e0).toBeLessThan(WORLD_HEIGHT);
        const edges = caveBandEdges(x, z, seed);
        expect(edges.map((e) => e.edge)).toEqual([col.e0, col.e1, col.e2]);
        expect(edges.map((e) => e.id)).toEqual(['dripstone', 'fungal', 'core']);
        expect(col).toEqual(caveColumnAt(x, z, seed));
      }
    }
  });

  it('列缓冲零分配：caveColumnAtInto 复用同一对象且等价于便捷入口', () => {
    const buf = makeCaveColumn();
    for (const seed of [2026, 777, -1]) {
      for (let i = 0; i < 24; i++) {
        const x = i * 17 - 200;
        const z = i * 31 - 360;
        expect(caveColumnAtInto(x, z, seed, buf)).toBe(buf);
        const before: CaveColumn = caveColumnAt(x, z, seed);
        const snap: CaveColumn = { e0: buf.e0, e1: buf.e1, e2: buf.e2 };
        expect(snap).toEqual(before);
        // 复用缓冲后，先前保存的快照不得被别名污染
        caveColumnAtInto(x + 1, z, seed, buf);
        expect(snap).toEqual(before);
      }
    }
  });

  it('列路径与逐格路径逐位等价（多 seed / 跨区块坐标 / 多湿度）', () => {
    let checked = 0;
    for (const seed of [2026, 777, -1]) {
      for (const [x, z] of [
        [0, 0],
        [15, 16],
        [-47, 33],
      ]) {
        const col = caveColumnAt(x, z, seed);
        for (const hum of [0, 0.25, 0.5, 0.75, 1]) {
          for (let y = 0; y < WORLD_HEIGHT; y += 3) {
            expect(JSON.stringify(depthBandInColumn(y, col, hum))).toBe(
              JSON.stringify(depthBand(y, x, z, seed, hum)),
            );
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('Into 零分配：复用同一 out，字段完整且与便捷入口一致', () => {
    const col = caveColumnAt(15, 16, SEED);
    const out = makeCaveBandResult();
    for (let y = 0; y < WORLD_HEIGHT; y++) {
      const returned = depthBandInColumnInto(y, col, 0.6, out);
      expect(returned).toBe(out);
      expect(out).toEqual(depthBandInColumn(y, col, 0.6));
      expect(ORDER.includes(out.band)).toBe(true);
      expect(out.intensity).toBeGreaterThanOrEqual(0);
      expect(out.intensity).toBeLessThanOrEqual(1);
      expect(Number.isInteger(out.edge)).toBe(true);
    }
    // out 复用后再查一次，仍等于新对象（无残留状态）
    depthBandInColumnInto(0, col, 0.6, out);
    expect(out).toEqual(depthBandInColumn(0, col, 0.6));
  });

  it('名义带与彩色光源色表：零噪声、纯数据、范围合法', () => {
    expect(nominalLayerAtY(60)).toBeNull();
    expect(nominalLayerAtY(0)).toBeNull();
    expect(nominalLayerAtY(40)).toBe('dripstone');
    expect(nominalLayerAtY(16)).toBe('fungal');
    expect(nominalLayerAtY(4)).toBe('core');
    const palette = caveLightPalette();
    expect(JSON.parse(JSON.stringify(palette))).toEqual(palette);
    expect(Object.keys(palette)).toEqual(['dripstone', 'fungal', 'core']);
    for (const l of CAVE_LAYERS) {
      expect(palette[l.id]).toEqual({ light: l.light, tint: l.tint });
    }
  });

  it('列路径成本守卫：min-of-N + 零分配 out（TST-007，极宽松阈值）', () => {
    const cols: CaveColumn[] = [];
    for (let i = 0; i < 64; i++) cols.push(caveColumnAt(i * 7 - 220, i * 11 - 350, SEED));
    const out = makeCaveBandResult();
    const run = () => {
      let acc = 0;
      for (const col of cols) for (let y = 0; y < 64; y++) acc += depthBandInColumnInto(y, col, 0.5, out).edge;
      return acc;
    };
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBe(base);
      min = Math.min(min, performance.now() - t);
    }
    // 只拦「列内循环意外触碰噪声 / 每次查找分配对象」，不拦机型抖动
    expect(min).toBeLessThan(500);
  });
});
