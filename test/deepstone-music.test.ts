/**
 * 深岩之脉 P9：地下带音乐层回归 + 共享插值去重断言。
 *
 * 纯数据 + 静态接线断言，无 three / DOM / WebAudio：验证带表契约、入口 / 跨带曲线
 * 与声景同源、MIDI 整数字段、Into 零分配、关闭态零影响、MusicPlayer 零改动。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AMBIENCE_BAND_BLEND,
  AMBIENCE_ENTRY_FADE,
  ambienceCaveWeight,
  caveBlendInto,
  makeCaveBlendResult,
} from '../src/world/deepstoneBlend';
import { CAVE_LAYERS } from '../src/world/caveLayers';
import { makeDeepstoneSenseBuffer, senseDeepstoneInto } from '../src/world/deepstoneSense';
import { DEEPSTONE_MUSIC, deepstoneMusic, deepstoneMusicContractOk, deepstoneMusicInto } from '../src/audio/deepstoneMusic';
import { DEFAULT_SOUNDSCAPE, type SoundscapeParams } from '../src/audio/soundscape';
import { deepstoneAmbienceInto } from '../src/audio/deepstoneSoundscape';
import { type MusicMood, musicMoodAt, pitchesFor } from '../src/audio/music';
import type { AtmosphereSnapshot } from '../src/world/atmosphere';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2032;
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const musicSrc = readFileSync(path.join(__dirname, '../src/audio/music.ts'), 'utf8');
const modSrc = readFileSync(path.join(__dirname, '../src/audio/deepstoneMusic.ts'), 'utf8');
const blendSrc = readFileSync(path.join(__dirname, '../src/world/deepstoneBlend.ts'), 'utf8');
const ambSrc = readFileSync(path.join(__dirname, '../src/audio/deepstoneSoundscape.ts'), 'utf8');

const senseAt = (y: number) => senseDeepstoneInto(makeDeepstoneSenseBuffer(), SEED, 0, y, 0, 0, 0.5);
const baseMood: MusicMood = {
  name: 'bright',
  scale: [0, 2, 4, 7, 9],
  root: 52,
  low: 52,
  high: 79,
  density: 0.62,
  tempo: 64,
  padMix: 0.1,
};

describe('deepstone-music · 地下带音乐层', () => {
  it('数据契约：三带齐全、倍率合法、随深度单调更沉更静、移调整数', () => {
    expect(deepstoneMusicContractOk()).toBeTruthy();
    expect(Object.keys(DEEPSTONE_MUSIC)).toEqual(CAVE_LAYERS.map((l) => l.id));
    for (const l of CAVE_LAYERS) {
      const d = DEEPSTONE_MUSIC[l.id];
      expect(d.densityMul).toBeGreaterThan(0);
      expect(d.densityMul).toBeLessThanOrEqual(1);
      expect(d.tempoMul).toBeGreaterThan(0);
      expect(d.tempoMul).toBeLessThanOrEqual(1);
      expect(d.padAdd).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(d.pitchShift)).toBeTruthy();
      expect(d.pitchShift).toBeLessThanOrEqual(0);
    }
    expect(JSON.parse(JSON.stringify(DEEPSTONE_MUSIC))).toEqual(DEEPSTONE_MUSIC);
    expect(modSrc.includes('Math.random(')).toBeFalsy();
    expect(modSrc).toContain('caveBlendInto');
  });

  it('共享插值去重：曲线只在 deepstoneBlend 实现一次，声景与音乐同 w/t', () => {
    expect(AMBIENCE_ENTRY_FADE).toBe(8);
    expect(AMBIENCE_BAND_BLEND).toBe(4);
    expect(blendSrc).toContain('export function caveBlendInto');
    expect(ambSrc).toContain('caveBlendInto(blendResult, s)');
    // 声景模块不再自行实现淡入 / 跨带公式
    expect(ambSrc).not.toContain('export function ambienceCaveWeight');
    expect(ambSrc).not.toContain('const LAYER_INDEX');
    expect(ambSrc).toContain('export { AMBIENCE_BAND_BLEND, AMBIENCE_ENTRY_FADE, ambienceCaveWeight }');
    const buf = makeCaveBlendResult();
    for (let y = 1; y <= 60; y++) {
      const s = senseAt(y);
      expect(caveBlendInto(buf, s).w).toBe(ambienceCaveWeight(s));
      expect(buf.w).toBeGreaterThanOrEqual(0);
      expect(buf.t).toBeGreaterThanOrEqual(0);
      expect(buf.t).toBeLessThanOrEqual(1);
    }
  });

  it('入口淡入与关闭态：地表逐字段等于原 mood，8 格渐入', () => {
    expect(deepstoneMusic(baseMood, senseAt(70))).toEqual(baseMood);
    expect(deepstoneMusic(baseMood, senseAt(60))).toEqual(baseMood);
    let prevDensity = baseMood.density;
    for (let y = 51; y >= 40; y--) {
      const m = deepstoneMusic(baseMood, senseAt(y));
      expect(m.density).toBeLessThanOrEqual(prevDensity);
      prevDensity = m.density;
    }
    expect(deepstoneMusic(baseMood, senseAt(40)).density).toBeCloseTo(baseMood.density * DEEPSTONE_MUSIC.dripstone.densityMul, 6);
  });

  it('三带调制：越深越稀越慢越低越厚，name / scale 保持原样', () => {
    const rows = [40, 16, 4].map((y) => deepstoneMusic(baseMood, senseAt(y)));
    for (const m of rows) {
      expect(m.name).toBe(baseMood.name);
      expect(m.scale).toBe(baseMood.scale);
      expect(m.tempo).toBeGreaterThanOrEqual(50);
      expect(m.tempo).toBeLessThanOrEqual(70);
      expect(m.padMix).toBeGreaterThanOrEqual(0);
      expect(m.padMix).toBeLessThanOrEqual(1);
      expect(m.low).toBeLessThanOrEqual(m.high);
    }
    expect(rows[0].density).toBeGreaterThan(rows[1].density);
    expect(rows[1].density).toBeGreaterThan(rows[2].density);
    expect(rows[0].tempo).toBeGreaterThan(rows[1].tempo);
    expect(rows[1].tempo).toBeGreaterThan(rows[2].tempo);
    expect(rows[0].padMix).toBeLessThan(rows[1].padMix);
    expect(rows[1].padMix).toBeLessThan(rows[2].padMix);
    expect(rows[0].root).toBeGreaterThan(rows[1].root);
    expect(rows[1].root).toBeGreaterThan(rows[2].root);
  });

  it('MIDI 整数字段：pitchesFor 可安全使用调制后的 mood', () => {
    const buf: MusicMood = { ...baseMood };
    for (let y = 1; y <= 60; y++) {
      const m = deepstoneMusicInto(baseMood, senseAt(y), buf);
      for (const k of ['root', 'low', 'high'] as const) expect(Number.isInteger(m[k])).toBeTruthy();
      const pitches = pitchesFor(m);
      expect(pitches.length).toBeGreaterThan(0);
      for (const p of pitches) expect(Number.isInteger(p)).toBeTruthy();
    }
  });

  it('Into 零分配：返回 out 本身、全字段拷贝、反复复用不串味', () => {
    const out: MusicMood = { ...baseMood };
    expect(deepstoneMusicInto(baseMood, senseAt(40), out)).toBe(out);
    const snapshot = JSON.stringify(out);
    deepstoneMusicInto(baseMood, senseAt(70), out);
    expect(out).toEqual(baseMood);
    expect(deepstoneMusicInto(baseMood, senseAt(40), out)).toBe(out);
    expect(JSON.stringify(out)).toBe(snapshot);
    expect(deepstoneMusic(baseMood, senseAt(40))).not.toBe(out);
  });

  it('与声景同曲线：同一感知下淡入权重与跨带相位逐位一致', () => {
    const ambBuf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
    const blend = makeCaveBlendResult();
    const loud = { ...DEFAULT_SOUNDSCAPE, windGain: 0.8, windFreq: 1600, birdRate: 0.4 };
    for (let y = 60; y >= 1; y--) {
      const s = senseAt(y);
      const b = caveBlendInto(blend, s);
      const a = deepstoneAmbienceInto(loud, s, ambBuf);
      const m = deepstoneMusic(baseMood, s);
      // 声景退场权重 = 1 - w，音乐密度倍率同样由 w / t 驱动（共享同一 blend）
      expect(a.birdRate).toBeCloseTo(0.4 * (1 - b.w), 6);
      if (b.layer) {
        const d = DEEPSTONE_MUSIC[b.layer];
        let den = d.densityMul;
        if (b.t > 0) den = d.densityMul + (DEEPSTONE_MUSIC[CAVE_LAYERS[b.idx + 1].id].densityMul - d.densityMul) * b.t;
        expect(m.density).toBeCloseTo(baseMood.density * (1 - b.w + b.w * den), 6);
      } else {
        expect(m.density).toBe(baseMood.density);
      }
    }
  });

  it('接线静态断言：只调制既有 mood、MusicPlayer 零改动、条件与声景一致', () => {
    expect(frameSrc).toContain('const musicBuf: MusicMood = musicMoodAt(atmosphere.current);');
    expect(frameSrc).toContain('const mood = musicMoodAt(atmo);');
    expect(frameSrc).toContain('launch.deepstone && playing ? deepstoneMusicInto(mood, deepstoneBuf.result, musicBuf) : mood');
    expect(frameSrc).toContain('launch.deepstone && playing');
    expect(modSrc).not.toContain('AudioContext');
    expect(modSrc).not.toContain('createOscillator');
    expect(musicSrc).toContain('export interface MusicMood {');
    expect(musicSrc).toContain('export function musicMoodAt(atmo: AtmosphereSnapshot): MusicMood {');
    expect(musicSrc).toContain('update(dt: number, mood: MusicMood, bus: MusicBus | null, active: boolean): void {');
  });

  it('成本守卫：min-of-N 逐帧调制 + 宽松阈值（只拦结构退化）', () => {
    const out: MusicMood = { ...baseMood };
    const senses = Array.from({ length: 64 }, (_, i) => senseAt(1 + (i % 58)));
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const m = deepstoneMusicInto(baseMood, senses[i % 64], out);
        acc += m.density + m.tempo + m.padMix + m.root;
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
    expect(min).toBeLessThan(500);
  });
});
