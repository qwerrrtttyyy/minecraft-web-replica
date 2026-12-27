/**
 * 深岩之脉 P5：地下带感知 / 暗适应回归。
 *
 * 纯数据 + 静态接线断言，无 three / DOM / 浏览器：验证带判定与生成期同源、
 * 暗适应单调且无状态、Into 零分配、HUD 节流文案、关闭态零影响。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CAVE_LAYERS, caveColumnAtInto, depthBandInColumnInto, makeCaveBandResult, makeCaveColumn } from '../src/world/caveLayers';
import {
  ADAPT_TAU_ENTER,
  ADAPT_TAU_LEAVE,
  adaptToward,
  DEEPSTONE_HINTS,
  makeDeepstoneSenseBuffer,
  SENSE_TOP_Y,
  senseDeepstone,
  senseDeepstoneInto,
  VEIL_MAX,
  VEIL_QUANTUM,
  veilStep,
} from '../src/world/deepstoneSense';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2028;
const hudSrc = readFileSync(path.join(__dirname, '../src/ui/hud.ts'), 'utf8');
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const cssSrc = readFileSync(path.join(__dirname, '../src/ui/styles.css'), 'utf8');
const launchSrc = readFileSync(path.join(__dirname, '../src/bootstrap/launch.ts'), 'utf8');
const worldSrc = readFileSync(path.join(__dirname, '../src/bootstrap/world.ts'), 'utf8');

describe('deepstone-sense · 地下带感知与暗适应', () => {
  it('常量契约：带表同源、提示全覆盖、阈值合理', () => {
    expect(SENSE_TOP_Y).toBe(CAVE_LAYERS[0].maxY);
    expect(Object.keys(DEEPSTONE_HINTS)).toEqual(CAVE_LAYERS.map((l) => l.id));
    // 审查修正：层索引不得硬编码，否则末尾追加新带会取错 label / tint
    const senseSrc = readFileSync(path.join(__dirname, '../src/world/deepstoneSense.ts'), 'utf8');
    expect(senseSrc).toContain('CAVE_LAYERS.reduce(');
    expect(senseSrc).not.toContain('{ dripstone: 0, fungal: 1, core: 2 }');
    expect(ADAPT_TAU_ENTER).toBeGreaterThan(ADAPT_TAU_LEAVE);
    expect(VEIL_MAX).toBeGreaterThan(0);
    expect(VEIL_MAX).toBeLessThan(0.5);
    expect(VEIL_QUANTUM).toBeGreaterThan(0);
  });

  it('带判定与生成期逐位同源（同一列缓冲、同一 humidity 口径）', () => {
    const buf = makeDeepstoneSenseBuffer();
    const col = makeCaveColumn();
    const band = makeCaveBandResult();
    for (const [x, z] of [[0, 0], [17, -33], [-91, 204], [4096, 12]]) {
      caveColumnAtInto(x, z, SEED, col);
      for (let y = 0; y <= 60; y++) {
        const s = senseDeepstoneInto(buf, SEED, x, y, z, 0, 0);
        depthBandInColumnInto(y, col, 0.5, band);
        expect(s.layer).toBe(band.layer);
        expect(s.edge).toBe(band.edge);
        if (s.layer) {
          const def = CAVE_LAYERS.find((l) => l.id === s.layer)!;
          expect(s.label).toBe(def.label);
          expect(s.tint).toBe(def.tint);
          expect(s.hint).toBe(DEEPSTONE_HINTS[s.layer]);
          expect(s.banner).toContain(def.label);
          expect(s.banner).toContain(`深度 ${s.depth} 格`);
          expect(s.depth).toBe(Math.max(0, Math.floor(SENSE_TOP_Y - y)));
        } else {
          expect(s.visible).toBeFalsy();
          expect(s.banner).toBe('');
          expect(s.veil).toBe(0);
        }
      }
    }
  });

  it('暗适应：dt=0 不变、进入单调上升、离开单调下降、恒在 [0,1]', () => {
    expect(adaptToward(0.4, 1, 0)).toBe(0.4);
    expect(adaptToward(0.4, 0, -1)).toBe(0.4);
    expect(adaptToward(2, 1, 0.1)).toBe(1);
    expect(adaptToward(-1, 1, 0.1)).toBeGreaterThanOrEqual(0);
    let a = 0;
    for (let i = 0; i < 200; i++) {
      const next = adaptToward(a, 1, 1 / 30);
      expect(next).toBeGreaterThanOrEqual(a);
      a = next;
    }
    expect(a).toBeGreaterThan(0.6);
    for (let i = 0; i < 200; i++) {
      const next = adaptToward(a, 0, 1 / 30);
      expect(next).toBeLessThanOrEqual(a);
      a = next;
    }
    expect(a).toBeLessThan(0.3);
    // 进入慢、离开快
    expect(adaptToward(0, 1, 1)).toBeLessThan(adaptToward(1, 0, 1) * -1 + 1);
  });

  it('Into 零分配：返回 result 本身，缓冲可反复复用不串味', () => {
    const buf = makeDeepstoneSenseBuffer();
    const r = senseDeepstoneInto(buf, SEED, 0, 30, 0, 0.5, 0.1);
    expect(r).toBe(buf.result);
    expect(buf.col).toBeTruthy();
    expect(buf.band).toBeTruthy();
    const snapshot = JSON.stringify(r);
    const other = senseDeepstoneInto(buf, SEED, 0, 70, 0, 0, 0);
    expect(other.layer).toBeNull();
    expect(other.adapt).toBe(0);
    const back = senseDeepstoneInto(buf, SEED, 0, 30, 0, 0.5, 0.1);
    expect(JSON.stringify(back)).toBe(snapshot);
    // 便捷入口每次新建缓冲
    expect(senseDeepstone(SEED, 0, 30, 0, 0.5, 0.1)).not.toBe(r);
    // 列缓存：同列重复调用 / 换列 / 换 seed 都必须与「每次新建缓冲」逐位一致
    const cached = makeDeepstoneSenseBuffer();
    for (const [x, z, sd, y] of [
      [0, 0, SEED, 30], [0, 0, SEED, 16], [0, 0, SEED, 4],
      [17, -33, SEED, 30], [17, -33, SEED, 30], [0, 0, SEED, 30],
      [17, -33, SEED + 1, 30], [0, 0, SEED, 30],
    ]) {
      const a = senseDeepstoneInto(cached, sd, x, y, z, 0.016, 0.42);
      const b = senseDeepstone(sd, x, y, z, 0.016, 0.42);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
    expect(cached.colX).toBe(0);
    expect(cached.colZ).toBe(0);
    expect(cached.colSeed).toBe(SEED);
    expect(senseDeepstoneInto(cached, SEED, 0, 30, 0, 0.016, 0.42)).toBe(cached.result);
  });

  it('veil：刚进洞最暗、适应后归零、地表恒零、量化单调', () => {
    const fresh = senseDeepstone(SEED, 0, 30, 0, 0, 0);
    expect(fresh.visible).toBeTruthy();
    expect(fresh.veil).toBeCloseTo(VEIL_MAX, 5);
    const adapted = senseDeepstone(SEED, 0, 30, 0, 0, 1);
    expect(adapted.veil).toBeCloseTo(0, 5);
    expect(senseDeepstone(SEED, 0, 70, 0, 0, 0).veil).toBe(0);
    expect(veilStep(0)).toBe(0);
    expect(veilStep(VEIL_MAX)).toBe(VEIL_QUANTUM);
    expect(veilStep(-1)).toBe(0);
    expect(veilStep(VEIL_MAX * 2)).toBe(VEIL_QUANTUM);
    let prev = -1;
    for (let i = 0; i <= VEIL_QUANTUM; i++) {
      const s = veilStep((i / VEIL_QUANTUM) * VEIL_MAX);
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
  });

  it('确定性：同输入逐位一致，区块 / 调用顺序无关', () => {
    const a = senseDeepstone(SEED, 33, 16, -7, 0.016, 0.42);
    const b = senseDeepstone(SEED, 33, 16, -7, 0.016, 0.42);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const buf = makeDeepstoneSenseBuffer();
    senseDeepstoneInto(buf, SEED, 999, 40, 999, 0.016, 0.9);
    const c = senseDeepstoneInto(buf, SEED, 33, 16, -7, 0.016, 0.42);
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
  });

  it('接线静态断言：唯一开关真源、frame 复用缓冲、HUD 节流、CSS 默认不可见', () => {
    expect(launchSrc).toContain("deepstone: qs.get('deepstone') === '1'");
    expect(worldSrc).toContain('generatorVersion, deepstone } = launch');
    expect(worldSrc).toContain('    deepstone,\n');
    expect(frameSrc).toContain('const deepstoneBuf = makeDeepstoneSenseBuffer();');
    expect(frameSrc).toContain('if (launch.deepstone)');
    expect(frameSrc).toContain('senseDeepstoneInto(');
    expect(frameSrc).toContain('hud.setDeepstoneSense(sense)');
    expect(frameSrc).toContain('world.planet.wrapBlock(player.pos.x)');
    expect(hudSrc).toContain('setDeepstoneSense(s: DeepstoneSense)');
    expect(hudSrc).toContain('if (step !== this.lastVeilStep)');
    expect(hudSrc).toContain('if (s.banner !== this.lastDeepstoneBanner)');
    expect(cssSrc).toContain('.deepstone-veil {');
    expect(cssSrc).toContain('opacity: 0;');
    expect(cssSrc).toContain('.deepstone-banner.show {\n  display: block;\n}');
  });

  it('成本守卫：min-of-N 逐帧感知 + 宽松阈值（只拦结构退化）', () => {
    const buf = makeDeepstoneSenseBuffer();
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        // 固定 adaptIn：不把上一轮的进度带进下一轮，保证每次 run 逐位一致
        const s = senseDeepstoneInto(buf, SEED, i % 128, i % 52, (i * 7) % 128, 1 / 60, 0.3);
        acc += s.adapt + s.depth + s.veil;
      }
      return acc;
    };
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBeCloseTo(base, 3);
      min = Math.min(min, performance.now() - t);
    }
    expect(min).toBeLessThan(500);
  });
});
