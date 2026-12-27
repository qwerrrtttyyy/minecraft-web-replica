/**
 * 深岩之脉 P8：地下带氛围粒子 + 联机访客感知修复回归。
 *
 * 纯数据 + 静态接线断言，无 three / DOM：验证发射累加器确定性、切带重置、
 * 零分配、颜色同源，以及感知调度点脱离 `simulateWorldSystems` 后的访客一致性。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CAVE_LAYERS } from '../src/world/caveLayers';
import {
  DEEPSTONE_MOTES,
  deepstoneMoteContractOk,
  makeDeepstoneMoteBuffer,
  makeMoteEmission,
  MOTE_COUNT_CAP,
  MOTE_JITTER,
  moteEmissionInto,
} from '../src/world/deepstoneMotes';
import { makeDeepstoneSenseBuffer, senseDeepstoneInto } from '../src/world/deepstoneSense';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2031;
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const moteSrc = readFileSync(path.join(__dirname, '../src/world/deepstoneMotes.ts'), 'utf8');
const bridgeSrc = readFileSync(path.join(__dirname, '../src/gfx/deepstoneMotes.ts'), 'utf8');
const particlesSrc = readFileSync(path.join(__dirname, '../src/gfx/particles.ts'), 'utf8');

const senseAt = (y: number) => senseDeepstoneInto(makeDeepstoneSenseBuffer(), SEED, 0, y, 0, 0, 0.5);
const emit = (buf: ReturnType<typeof makeDeepstoneMoteBuffer>, out: ReturnType<typeof makeMoteEmission>, y: number, dt: number) =>
  moteEmissionInto(buf, out, senseAt(y), SEED, 10, y, -5, dt);

describe('deepstone-motes · 地下带氛围粒子', () => {
  it('数据契约：三带齐全、参数合法、主题单调、颜色来自带表', () => {
    expect(deepstoneMoteContractOk()).toBeTruthy();
    expect(Object.keys(DEEPSTONE_MOTES)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(MOTE_JITTER).toBeGreaterThan(0);
    expect(MOTE_COUNT_CAP).toBeLessThanOrEqual(8);
    for (const l of CAVE_LAYERS) {
      const d = DEEPSTONE_MOTES[l.id];
      expect(d.rate).toBeGreaterThan(0);
      expect(d.count).toBeLessThanOrEqual(MOTE_COUNT_CAP);
      expect(d.life).toBeGreaterThan(0);
    }
    expect(DEEPSTONE_MOTES.dripstone.driftY).toBeLessThan(0);
    expect(DEEPSTONE_MOTES.fungal.driftY).toBeGreaterThan(0);
    expect(DEEPSTONE_MOTES.core.driftY).toBeGreaterThan(DEEPSTONE_MOTES.fungal.driftY);
    expect(JSON.parse(JSON.stringify(DEEPSTONE_MOTES))).toEqual(DEEPSTONE_MOTES);
    expect(moteSrc.includes('Math.random(')).toBeFalsy();
    expect(moteSrc).toContain('villageHash');
  });

  it('零分配：Into 返回 out 本身、颜色直接引用 sense.tint、元组复用', () => {
    const buf = makeDeepstoneMoteBuffer();
    const out = makeMoteEmission();
    expect(emit(buf, out, 40, 1)).toBe(out);
    expect(out.color).toBe(senseAt(40).tint);
    const tuple = out.colorTuple;
    emit(buf, out, 16, 2);
    expect(out.colorTuple).toBe(tuple);
    expect(out.colorTuple[0]).toBeCloseTo(out.color[0], 6);
    expect(out.colorTuple[1]).toBeCloseTo(out.color[1], 6);
    expect(out.colorTuple[2]).toBeCloseTo(out.color[2], 6);
  });

  it('累加器：固定速率发射、dt<=0 不推进、带外清零', () => {
    const buf = makeDeepstoneMoteBuffer();
    const out = makeMoteEmission();
    expect(emit(buf, out, 40, 0).bursts).toBe(0);
    expect(emit(buf, out, 40, -1).bursts).toBe(0);
    // rate 2.2/s → 1 秒应发 2 簇
    expect(emit(buf, out, 40, 1).bursts).toBe(2);
    expect(out.emit).toBeTruthy();
    expect(out.def).toBe(DEEPSTONE_MOTES.dripstone);
    // 离开地下清零累加器
    emit(buf, out, 70, 1);
    expect(buf.acc).toBe(0);
    expect(buf.layer).toBeNull();
    expect(out.emit).toBeFalsy();
  });

  it('切带重置：相位不延续、跨带结果与全新缓冲一致', () => {
    const a = makeDeepstoneMoteBuffer();
    const oa = makeMoteEmission();
    const b = makeDeepstoneMoteBuffer();
    const ob = makeMoteEmission();
    // 同序列推进后同时切到菌光带
    for (let i = 0; i < 20; i++) {
      emit(a, oa, 40, 1 / 30);
      emit(b, ob, 40, 1 / 30);
    }
    expect(a.tick).toBe(b.tick);
    expect(emit(a, oa, 16, 1 / 30)).toEqual(emit(b, ob, 16, 1 / 30));
    expect(a.layer).toBe('fungal');
    expect(a.acc).toBeCloseTo(b.acc, 12);
  });

  it('确定性：同输入序列逐位一致、不同 tick 位置不同、抖动落在半径内', () => {
    const run = () => {
      const buf = makeDeepstoneMoteBuffer();
      const out = makeMoteEmission();
      const rows = [];
      for (let i = 0; i < 120; i++) {
        const r = emit(buf, out, 40, 1 / 30);
        if (r.emit) rows.push([r.bursts, r.x, r.y, r.z, r.layer, r.def.rate]);
      }
      return rows;
    };
    expect(run()).toEqual(run());
    const buf = makeDeepstoneMoteBuffer();
    const out = makeMoteEmission();
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const r = emit(buf, out, 40, 1 / 30);
      if (!r.emit) continue;
      seen.add(`${r.x.toFixed(6)},${r.y.toFixed(6)},${r.z.toFixed(6)}`);
      expect(Math.abs(r.x - 10)).toBeLessThanOrEqual(MOTE_JITTER);
      expect(Math.abs(r.y - 40)).toBeLessThanOrEqual(MOTE_JITTER);
      expect(Math.abs(r.z + 5)).toBeLessThanOrEqual(MOTE_JITTER);
    }
    expect(seen.size).toBeGreaterThan(10);
  });

  it('低帧率守卫：单帧簇数封顶 4，不灌满粒子池', () => {
    const buf = makeDeepstoneMoteBuffer();
    const out = makeMoteEmission();
    expect(emit(buf, out, 4, 30).bursts).toBe(4);
    expect(buf.acc).toBe(0);
    expect(out.def).toBe(DEEPSTONE_MOTES.core);
  });

  it('接线静态断言：感知只读调度点独立于 simulateWorldSystems、位于 gameplay 与 atmosphere 之间', () => {
    const senseIdx = frameSrc.indexOf("name: 'deepstoneSense'");
    const gameplayIdx = frameSrc.indexOf("name: 'gameplay'");
    const atmoIdx = frameSrc.indexOf("name: 'atmosphere'");
    expect(senseIdx).toBeGreaterThan(-1);
    // 审查修复（第二轮）：必须晚于 gameplay（读本帧 player.update 后的位置），
    // 但仍早于 atmosphere（声景读本帧感知结果）
    expect(gameplayIdx).toBeLessThan(senseIdx);
    expect(senseIdx).toBeLessThan(atmoIdx);
    expect(frameSrc).toContain("if (session.mode !== 'playing' || !launch.deepstone) {");
    // 感知更新不得再被 simulateWorldSystems 包住
    const senseBlock = frameSrc.slice(senseIdx, atmoIdx);
    // P10：非游玩态清掉 F3 附加行，避免暂停 / 死亡后残留
    expect(senseBlock).toContain('hud.setDeepstoneDebug(null);');
    expect(senseBlock.includes('simulateWorldSystems')).toBeFalsy();
    expect(senseBlock).toContain('hud.setDeepstoneSense(sense)');
    expect(senseBlock).toContain('emitDeepstoneMotes(');
    expect(frameSrc).toContain('const deepstoneMoteBuf = makeDeepstoneMoteBuffer();');
    // 粒子桥接 / 池方法：零新增材质与系统
    expect(bridgeSrc).toContain('particles.ambientMotes(');
    expect(particlesSrc).toContain('ambientMotes(');
    expect(particlesSrc).toContain('for (let i = start; i < this.count; i++) this.vels[i * 3 + 1] = driftY;');
    expect(particlesSrc).toContain('export class Particles implements System');
  });

  it('成本守卫：min-of-N 逐帧发射决策 + 宽松阈值（只拦结构退化）', () => {
    const buf = makeDeepstoneMoteBuffer();
    const out = makeMoteEmission();
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const r = emit(buf, out, 1 + (i % 58), 1 / 60);
        acc += r.bursts + (r.emit ? r.x : 0);
      }
      return acc;
    };
    // 累加器状态跨 run 连续，只比对"能跑完且不退化"的宽松阈值
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      const v = run();
      if (!Number.isFinite(v)) throw new Error('发射决策产生非有限值');
      min = Math.min(min, performance.now() - t);
    }
    expect(Number.isFinite(base)).toBeTruthy();
    expect(min).toBeLessThan(1000);
  });
});
