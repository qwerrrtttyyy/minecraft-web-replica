/**
 * 深岩之脉 P10：地下带 F3 可观测层回归。
 *
 * 纯数据 + 静态接线断言，无 three / DOM：验证快照与共享插值 / 刷怪同源、
 * 四张带表当前生效值、Into 零分配、文本稳定性、HUD 关闭态逐字符不变。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEEPSTONE_MUSIC } from '../src/audio/deepstoneMusic';
import { DEEPSTONE_AMBIENCE } from '../src/audio/deepstoneSoundscape';
import {
  deepstoneDebug,
  deepstoneDebugContractOk,
  deepstoneDebugInto,
  deepstoneDebugLine,
  makeDeepstoneDebugBuffer,
  makeDeepstoneDebugSnapshot,
} from '../src/bootstrap/deepstoneDebug';
import { lerp } from '../src/core/types';
import { CAVE_LAYERS } from '../src/world/caveLayers';
import { caveBlendInto, makeCaveBlendResult } from '../src/world/deepstoneBlend';
import { DEEPSTONE_MOTES } from '../src/world/deepstoneMotes';
import { makeDeepstoneSenseBuffer, senseDeepstoneInto } from '../src/world/deepstoneSense';
import { DEEPSTONE_SPAWNS, deepstoneMobAt } from '../src/world/deepstoneSpawns';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2033;
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const hudSrc = readFileSync(path.join(__dirname, '../src/ui/hud.ts'), 'utf8');
const modSrc = readFileSync(path.join(__dirname, '../src/bootstrap/deepstoneDebug.ts'), 'utf8');

const senseAt = (y: number) => senseDeepstoneInto(makeDeepstoneSenseBuffer(), SEED, 0, y, 0, 0, 0.5);

describe('deepstone-debug · 地下带 F3 可观测层', () => {
  it('数据契约：四张带表齐全、无随机源、无硬编码层下标', () => {
    expect(deepstoneDebugContractOk()).toBeTruthy();
    expect(Object.keys(DEEPSTONE_AMBIENCE)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(Object.keys(DEEPSTONE_MUSIC)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(Object.keys(DEEPSTONE_MOTES)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(Object.keys(DEEPSTONE_SPAWNS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(modSrc.includes('Math.random(')).toBeFalsy();
    expect(modSrc).toContain('caveBlendInto(buf.blend, sense)');
    expect(modSrc).toContain('CAVE_LAYERS[idx + 1].id');
    expect(modSrc).not.toContain('LAYER_INDEX');
  });

  it('与共享插值同源：w/t/label/depth/edge 逐位一致', () => {
    const buf = makeDeepstoneDebugBuffer();
    const out = makeDeepstoneDebugSnapshot();
    const blend = makeCaveBlendResult();
    for (let y = 1; y <= 60; y++) {
      const s = senseAt(y);
      const snap = deepstoneDebugInto(buf, out, s, SEED, 0, y, 0);
      const b = caveBlendInto(blend, s);
      expect(snap.w).toBe(b.w);
      expect(snap.t).toBe(b.t);
      expect(snap.label).toBe(s.label);
      expect(snap.layer).toBe(s.layer);
      expect(snap.depth).toBe(s.depth);
      expect(snap.edge).toBe(s.edge); // P5 预留的 F3 字段终于用上
      expect(snap.adapt).toBe(s.adapt);
      expect(snap.veil).toBe(s.veil);
    }
  });

  it('带外中性：地表快照全部归零、文案固定', () => {
    for (const y of [60, 70, 0]) {
      const s = deepstoneDebug(senseAt(y), SEED, 0, y, 0);
      expect(s.layer).toBeNull();
      expect(s.w).toBe(0);
      expect(s.t).toBe(0);
      for (const k of ['windGain', 'windFreq', 'muffled', 'densityMul', 'tempoMul', 'pitchShift', 'moteRate', 'moteCount', 'spawnPool'] as const) {
        expect(s[k]).toBe(0);
      }
      expect(s.spawnType).toBeNull();
      expect(deepstoneDebugLine(s)).toBe('深岩: 地表（无地下带）');
    }
  });

  it('带内生效值：t=0 取本带表值，t>0 取两带 lerp', () => {
    const buf = makeDeepstoneDebugBuffer();
    const out = makeDeepstoneDebugSnapshot();
    const blend = makeCaveBlendResult();
    for (let y = 1; y <= 51; y++) {
      const s = senseAt(y);
      const snap = deepstoneDebugInto(buf, out, s, SEED, 0, y, 0);
      if (!s.layer) continue;
      const b = caveBlendInto(blend, s);
      const nextId = b.idx < CAVE_LAYERS.length - 1 ? CAVE_LAYERS[b.idx + 1].id : s.layer;
      const expectVal = (pick: (id: string) => number) =>
        lerp(pick(s.layer!), pick(nextId), b.t);
      expect(snap.windGain).toBeCloseTo(expectVal((id) => DEEPSTONE_AMBIENCE[id as keyof typeof DEEPSTONE_AMBIENCE].windGain), 9);
      expect(snap.muffled).toBeCloseTo(expectVal((id) => DEEPSTONE_AMBIENCE[id as keyof typeof DEEPSTONE_AMBIENCE].muffled), 9);
      expect(snap.densityMul).toBeCloseTo(expectVal((id) => DEEPSTONE_MUSIC[id as keyof typeof DEEPSTONE_MUSIC].densityMul), 9);
      expect(snap.pitchShift).toBeCloseTo(expectVal((id) => DEEPSTONE_MUSIC[id as keyof typeof DEEPSTONE_MUSIC].pitchShift), 9);
      expect(snap.moteRate).toBeCloseTo(expectVal((id) => DEEPSTONE_MOTES[id as keyof typeof DEEPSTONE_MOTES].rate), 9);
      expect(snap.spawnPool).toBe(DEEPSTONE_SPAWNS[s.layer].length);
    }
  });

  it('刷怪同源：spawnType 与 deepstoneMobAt 逐位一致', () => {
    const buf = makeDeepstoneDebugBuffer();
    const out = makeDeepstoneDebugSnapshot();
    for (const [x, z] of [[0, 0], [17, -33], [-91, 204]]) {
      for (let y = 1; y <= 55; y += 3) {
        const s = senseDeepstoneInto(makeDeepstoneSenseBuffer(), SEED, x, y, z, 0, 0.5);
        const snap = deepstoneDebugInto(buf, out, s, SEED, x, y, z);
        expect(snap.spawnType).toBe(deepstoneMobAt(SEED, x, y, z));
      }
    }
  });

  it('Into 零分配：返回 out 本身、缓冲复用、反复调用逐位一致', () => {
    const buf = makeDeepstoneDebugBuffer();
    const out = makeDeepstoneDebugSnapshot();
    const s = senseAt(16);
    expect(deepstoneDebugInto(buf, out, s, SEED, 0, 16, 0)).toBe(out);
    const line = deepstoneDebugLine(out);
    deepstoneDebugInto(buf, out, senseAt(40), SEED, 0, 40, 0);
    expect(deepstoneDebugInto(buf, out, s, SEED, 0, 16, 0)).toBe(out);
    expect(deepstoneDebugLine(out)).toBe(line);
    expect(deepstoneDebug(s, SEED, 0, 16, 0)).not.toBe(out);
  });

  it('文本稳定性：两轮逐位一致、量化字段齐全、无非有限值', () => {
    const run = () => {
      const buf = makeDeepstoneDebugBuffer();
      const out = makeDeepstoneDebugSnapshot();
      const lines = [];
      for (let y = 1; y <= 60; y++) lines.push(deepstoneDebugLine(deepstoneDebugInto(buf, out, senseAt(y), SEED, 0, y, 0)));
      return lines;
    };
    expect(run()).toEqual(run());
    const line = deepstoneDebugLine(deepstoneDebug(senseAt(16), SEED, 0, 16, 0));
    for (const key of ['深岩:', '曲线 w=', '声景', '音乐', '粒子', '刷怪']) expect(line).toContain(key);
    expect(line.includes('NaN')).toBeFalsy();
    expect(line.includes('undefined')).toBeFalsy();
    expect(line.includes('\n')).toBeFalsy();
    // 量化到两位小数（运行器无 toMatch，直接用正则 test）
    expect(/w=\d+\.\d{2} t=\d+\.\d{2}/.test(line)).toBeTruthy();
  });

  it('接线静态断言：HUD 关闭态逐字符不变、frame 5Hz 节流、只读调度点', () => {
    expect(hudSrc).toContain('private debugBase: string | null = null;');
    expect(hudSrc).toContain('private deepstoneDebugLine: string | null = null;');
    expect(hudSrc).toContain('setDeepstoneDebug(line: string | null): void {');
    expect(hudSrc).toContain('const full = this.deepstoneDebugLine ? `${this.debugBase}\\n${this.deepstoneDebugLine}` : this.debugBase;');
    expect(hudSrc).toContain('this.debugEl.textContent = full;');
    expect(frameSrc).toContain('deepstoneDebugInto(');
    expect(frameSrc).toContain('hud.setDeepstoneDebug(deepstoneDebugLine(snap))');
    expect(frameSrc).toContain('deepstoneDebugAcc >= 0.2');
    expect(frameSrc).toContain('session.debugOn');
    const si = frameSrc.indexOf("name: 'deepstoneSense'");
    const gi = frameSrc.indexOf("name: 'gameplay'");
    const ai = frameSrc.indexOf("name: 'atmosphere'");
    expect(gi).toBeLessThan(si);
    expect(si).toBeLessThan(ai);
    expect(frameSrc.slice(si, ai).includes('simulateWorldSystems')).toBeFalsy();
  });

  it('成本守卫：min-of-N 诊断快照 + 宽松阈值（只拦结构退化）', () => {
    const buf = makeDeepstoneDebugBuffer();
    const out = makeDeepstoneDebugSnapshot();
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const y = 1 + (i % 58);
        const s = deepstoneDebugInto(buf, out, senseAt(y), SEED, y, y, 0);
        acc += s.w + s.t + s.windGain + s.densityMul + (s.spawnType?.length ?? 0);
      }
      return acc;
    };
    const v = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBeCloseTo(v, 6);
      min = Math.min(min, performance.now() - t);
    }
    expect(min).toBeLessThan(1500);
  });
});
