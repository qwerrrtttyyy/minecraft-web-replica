/**
 * 深岩之脉 P6：地下带实体接线回归。
 *
 * 纯数据 + 静态接线断言，无 three / DOM / 浏览器：验证刷怪表只引用既有类型、
 * 带判定与生成期同源、列缓存等价、resolver 的注册校验、关闭态零影响。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOSTILE_SPAWN } from '../src/core/tuning';
import {
  CAVE_LAYERS,
  caveColumnAtInto,
  depthBandInColumnInto,
  makeCaveBandResult,
  makeCaveColumn,
} from '../src/world/caveLayers';
import {
  DEEPSTONE_SPAWNS,
  DEEPSTONE_SPAWN_TYPES,
  deepstoneMobAt,
  deepstoneMobAtInto,
  deepstoneSpawnContractOk,
  makeCaveMobResolver,
  makeDeepstoneSpawnBuffer,
  spawnPoolFor,
} from '../src/world/deepstoneSpawns';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2029;
const entitySrc = readFileSync(path.join(__dirname, '../src/entity/entity.ts'), 'utf8');
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const spawnsSrc = readFileSync(path.join(__dirname, '../src/world/deepstoneSpawns.ts'), 'utf8');

describe('deepstone-spawns · 地下带实体接线', () => {
  it('数据契约：三带齐全、类型全在既有敌对池、权重为正', () => {
    expect(deepstoneSpawnContractOk()).toBeTruthy();
    expect(Object.keys(DEEPSTONE_SPAWNS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    for (const layer of CAVE_LAYERS) {
      const pool = spawnPoolFor(layer.id);
      expect(pool).toBe(DEEPSTONE_SPAWNS[layer.id]);
      expect(pool.length).toBeGreaterThan(1);
      for (const e of pool) {
        expect(e.weight).toBeGreaterThan(0);
        expect(HOSTILE_SPAWN.pool).toContain(e.typeId);
      }
    }
    expect(new Set(DEEPSTONE_SPAWN_TYPES).size).toBe(DEEPSTONE_SPAWN_TYPES.length);
    expect(DEEPSTONE_SPAWN_TYPES.length).toBeLessThanOrEqual(HOSTILE_SPAWN.pool.length);
    expect(JSON.parse(JSON.stringify(DEEPSTONE_SPAWNS))).toEqual(DEEPSTONE_SPAWNS);
    expect(spawnsSrc).toContain('Math.random'); // 仅注释中说明「不新增随机源」
    expect(spawnsSrc.includes('Math.random(')).toBeFalsy(); // 实现中不得真正调用
  });

  it('与生成期同源：命中带才返回类型，且类型属于该带候选表', () => {
    const buf = makeDeepstoneSpawnBuffer();
    const col = makeCaveColumn();
    const band = makeCaveBandResult();
    let underground = 0;
    for (const [x, z] of [[0, 0], [17, -33], [-91, 204], [4096, 12]]) {
      caveColumnAtInto(x, z, SEED, col);
      for (let y = 0; y <= 60; y++) {
        const id = deepstoneMobAtInto(buf, SEED, x, y, z);
        depthBandInColumnInto(y, col, 0.5, band);
        if (band.layer === null) {
          expect(id).toBeNull();
          continue;
        }
        underground++;
        expect(id).toBeTruthy();
        expect(DEEPSTONE_SPAWNS[band.layer].map((e) => e.typeId)).toContain(id!);
      }
    }
    expect(underground).toBeGreaterThan(100);
  });

  it('确定性：同输入逐位一致，调用顺序无关', () => {
    const buf = makeDeepstoneSpawnBuffer();
    const a = deepstoneMobAtInto(buf, SEED, 33, 16, -7);
    expect(a).toBe(deepstoneMobAt(SEED, 33, 16, -7));
    deepstoneMobAtInto(buf, SEED, 999, 40, 999);
    deepstoneMobAtInto(buf, SEED + 1, 33, 16, -7);
    expect(deepstoneMobAtInto(buf, SEED, 33, 16, -7)).toBe(a);
    expect(deepstoneMobAtInto(buf, SEED, 33, 70, -7)).toBeNull();
  });

  it('列缓存等价：同列 / 换列 / 换 seed 与每次新建缓冲逐位一致', () => {
    const cached = makeDeepstoneSpawnBuffer();
    const cases: [number, number, number, number][] = [
      [0, 0, SEED, 30], [0, 0, SEED, 16], [0, 0, SEED, 4],
      [17, -33, SEED, 30], [17, -33, SEED, 30], [0, 0, SEED, 30],
      [17, -33, SEED + 1, 30], [0, 0, SEED, 30],
    ];
    for (const [x, z, sd, y] of cases) {
      expect(deepstoneMobAtInto(cached, sd, x, y, z)).toBe(deepstoneMobAt(sd, x, y, z));
    }
    expect(cached.colX).toBe(0);
    expect(cached.colZ).toBe(0);
    expect(cached.colSeed).toBe(SEED);
  });

  it('resolver：isKnown 闸门生效、未注册回落 null、缓冲只建一次', () => {
    const known = new Set(['zombie', 'spider']);
    const resolve = makeCaveMobResolver(SEED, (id) => known.has(id));
    const direct = deepstoneMobAt(SEED, 0, 30, 0);
    expect(resolve(0, 30, 0)).toBe(known.has(direct!) ? direct : null);
    expect(resolve(0, 70, 0)).toBeNull();
    // 结果稳定且顺序无关
    const first = resolve(0, 30, 0);
    resolve(17, -33, 30);
    expect(resolve(0, 30, 0)).toBe(first);
    // 全部拒绝 → 恒 null（调用方应回落原有全局池）
    const deny = makeCaveMobResolver(SEED, () => false);
    for (let y = 1; y < 52; y++) expect(deny(0, y, 0)).toBeNull();
  });

  it('带表分布：每带至少出现 2 种类型，且三带偏好不同', () => {
    const seen: Record<string, Set<string>> = {};
    for (const layer of CAVE_LAYERS) seen[layer.id] = new Set();
    const buf = makeDeepstoneSpawnBuffer();
    const col = makeCaveColumn();
    const band = makeCaveBandResult();
    for (let x = -120; x < 120; x += 3) {
      caveColumnAtInto(x, 0, SEED, col);
      for (let y = 1; y < 52; y += 2) {
        depthBandInColumnInto(y, col, 0.5, band);
        if (!band.layer) continue;
        const id = deepstoneMobAtInto(buf, SEED, x, y, 0);
        if (id) seen[band.layer].add(id);
      }
    }
    for (const layer of CAVE_LAYERS) expect(seen[layer.id].size).toBeGreaterThanOrEqual(2);
    expect(seen.dripstone).not.toEqual(seen.core);
  });

  it('接线静态断言：回调只在地下落点生效、关闭态不传回调', () => {
    expect(spawnsSrc).toContain('makeCaveMobResolver');
    expect(spawnsSrc).toContain('caveColumnAtInto(x, z, seed, buf.col)');
    expect(spawnsSrc).toContain('depthBandInColumnInto(Math.floor(y), buf.col, 0.5, buf.band)');
    expect(entitySrc).toContain('caveMobAt?: (x: number, y: number, z: number) => string | null;');
    expect(entitySrc).toContain('const isCave = Math.random() < HOSTILE_SPAWN.caveChance;');
    expect(entitySrc).toContain('const override = isCave ? caveMobAt?.(x, y, z) : undefined;');
    expect(entitySrc).toContain('const type = override && this.getType(override) ? override : this.pickHostileType();');
    expect(entitySrc).toContain('this.trySpawnHostile(playerPos, opts.daylight, opts.caveMobAt);');
    expect(frameSrc).toContain('if (launch.deepstone) {');
    expect(frameSrc).toContain('populationOpts.caveMobAt = makeCaveMobResolver(launch.seed, (id) => !!entities.getType(id));');
    // 回调只在组装期绑定一次，不在逐帧块里创建闭包
    expect(frameSrc.indexOf('makeCaveMobResolver')).toBeLessThan(frameSrc.indexOf('scheduler.add('));
  });

  it('成本守卫：min-of-N 逐次判定 + 宽松阈值（只拦结构退化）', () => {
    const buf = makeDeepstoneSpawnBuffer();
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const id = deepstoneMobAtInto(buf, SEED, i % 128, i % 52, (i * 7) % 128);
        if (id) acc += id.length;
      }
      return acc;
    };
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBe(base);
      min = Math.min(min, performance.now() - t);
    }
    expect(min).toBeLessThan(500);
  });
});
