/**
 * 深岩之脉 P7：地下带环境声景回归。
 *
 * 纯数据 + 静态接线断言，无 three / DOM / WebAudio：验证带表契约、入口淡入、
 * 地表声源退场、闷音只增不减、水下语义优先、Into 零分配、关闭态零影响。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AMBIENCE_BAND_BLEND,
  AMBIENCE_ENTRY_FADE,
  ambienceCaveWeight,
  DEEPSTONE_AMBIENCE,
  deepstoneAmbience,
  deepstoneAmbienceContractOk,
  deepstoneAmbienceInto,
} from '../src/audio/deepstoneSoundscape';
import { DEFAULT_SOUNDSCAPE, type SoundscapeParams } from '../src/audio/soundscape';
import { CAVE_LAYERS } from '../src/world/caveLayers';
import { makeDeepstoneSenseBuffer, senseDeepstoneInto } from '../src/world/deepstoneSense';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED = 2030;
const frameSrc = readFileSync(path.join(__dirname, '../src/bootstrap/frame.ts'), 'utf8');
const soundSrc = readFileSync(path.join(__dirname, '../src/audio/sound.ts'), 'utf8');
const modSrc = readFileSync(path.join(__dirname, '../src/audio/deepstoneSoundscape.ts'), 'utf8');

const base: SoundscapeParams = {
  windGain: 0.8,
  windFreq: 1600,
  windQ: 0.8,
  oceanGain: 0.6,
  oceanFreq: 700,
  birdRate: 0.4,
  insectGain: 0.3,
  rainGain: 0.5,
  muffled: 0,
  underwater: 0,
};

/** 构造某一带 / 某一深度的感知结果（与生成期同源） */
const senseAt = (y: number) => {
  const buf = makeDeepstoneSenseBuffer();
  return senseDeepstoneInto(buf, SEED, 0, y, 0, 0, 0.5);
};

describe('deepstone-soundscape · 地下带环境声景', () => {
  it('数据契约：三带齐全、倍率合法、随深度单调更封闭', () => {
    expect(deepstoneAmbienceContractOk()).toBeTruthy();
    expect(Object.keys(DEEPSTONE_AMBIENCE)).toEqual(CAVE_LAYERS.map((l) => l.id));
    expect(AMBIENCE_ENTRY_FADE).toBeGreaterThanOrEqual(2);
    for (const l of CAVE_LAYERS) {
      const d = DEEPSTONE_AMBIENCE[l.id];
      expect(d.windGain).toBeGreaterThan(0);
      expect(d.windGain).toBeLessThanOrEqual(1);
      expect(d.windFreq).toBeGreaterThan(0);
      expect(d.windFreq).toBeLessThanOrEqual(1);
      expect(d.muffled).toBeGreaterThan(0);
      expect(d.muffled).toBeLessThanOrEqual(1);
    }
    expect(JSON.parse(JSON.stringify(DEEPSTONE_AMBIENCE))).toEqual(DEEPSTONE_AMBIENCE);
    expect(modSrc.includes('Math.random(')).toBeFalsy();
    expect(modSrc).toContain('clamp, lerp');
  });

  it('入口淡入：地表恒 0、进洞后随深度线性增到 1', () => {
    expect(ambienceCaveWeight(senseAt(70))).toBe(0);
    expect(ambienceCaveWeight(senseAt(0))).toBe(0);
    let prev = -1;
    for (let y = 51; y >= 40; y--) {
      const w = ambienceCaveWeight(senseAt(y));
      expect(w).toBeGreaterThanOrEqual(prev);
      expect(w).toBeLessThanOrEqual(1);
      prev = w;
    }
    expect(ambienceCaveWeight(senseAt(40))).toBe(1);
    // 关闭态等价于原 params：带外权 0，逐字段相同
    expect(deepstoneAmbience(base, senseAt(70))).toEqual(base);
  });

  it('地表声源退场、风变闷变暗：全带生效且符合各自倍率', () => {
    for (const [y, layer] of [[40, 'dripstone'], [16, 'fungal'], [4, 'core']] as const) {
      const s = senseAt(y);
      expect(s.layer).toBe(layer);
      const out = deepstoneAmbience(base, s);
      const d = DEEPSTONE_AMBIENCE[layer];
      expect(out.windGain).toBeCloseTo(base.windGain * d.windGain, 6);
      expect(out.windFreq).toBeCloseTo(base.windFreq * d.windFreq, 4);
      expect(out.birdRate).toBe(0);
      expect(out.insectGain).toBe(0);
      expect(out.rainGain).toBe(0);
      expect(out.oceanGain).toBe(0);
      expect(out.muffled).toBeCloseTo(d.muffled, 6);
      // 未约定的字段保持不变
      expect(out.windQ).toBe(base.windQ);
      expect(out.oceanFreq).toBe(base.oceanFreq);
      expect(out.underwater).toBe(base.underwater);
    }
  });

  it('跨带平滑：入口淡入与带间过渡不产生参数悬崖', () => {
    const buf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
    let maxWind = 0;
    let maxMuff = 0;
    let maxFreq = 0;
    let prev: SoundscapeParams | null = null;
    for (let y = 60; y >= 1; y--) {
      const p = deepstoneAmbienceInto(base, senseAt(y), buf);
      if (prev) {
        maxWind = Math.max(maxWind, Math.abs(p.windGain - prev.windGain));
        maxMuff = Math.max(maxMuff, Math.abs(p.muffled - prev.muffled));
        maxFreq = Math.max(maxFreq, Math.abs(p.windFreq - prev.windFreq));
      }
      prev = { ...p };
    }
    // 直接切带表时这三值约为 0.195 / 0.206 / 270；过渡后必须显著更小
    expect(maxWind).toBeLessThan(0.1);
    expect(maxMuff).toBeLessThan(0.1);
    expect(maxFreq).toBeLessThan(150);
    expect(AMBIENCE_ENTRY_FADE).toBeGreaterThan(4);
    expect(AMBIENCE_BAND_BLEND).toBeGreaterThanOrEqual(3);
  });

  it('闷音只增不减：既有室内 / 水下语义优先，不被带表削掉', () => {
    const sheltered: SoundscapeParams = { ...base, muffled: 1, underwater: 1 };
    const out = deepstoneAmbience(sheltered, senseAt(40));
    expect(out.muffled).toBe(1);
    expect(out.underwater).toBe(1); // 水下独占，本模块不碰
    for (let y = 1; y < 60; y++) {
      const o = deepstoneAmbience(base, senseAt(y));
      expect(o.muffled).toBeGreaterThanOrEqual(base.muffled);
      expect(o.muffled).toBeLessThanOrEqual(1);
    }
  });

  it('Into 零分配：返回 out 本身、全字段拷贝、反复复用不串味', () => {
    const out: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
    expect(deepstoneAmbienceInto(base, senseAt(40), out)).toBe(out);
    expect(out.muffled).toBeGreaterThan(0);
    const snapshot = JSON.stringify(out);
    deepstoneAmbienceInto(base, senseAt(70), out);
    expect(out).toEqual(base);
    expect(deepstoneAmbienceInto(base, senseAt(40), out)).toBe(out);
    expect(JSON.stringify(out)).toBe(snapshot);
    // 便捷入口每次新对象
    expect(deepstoneAmbience(base, senseAt(40))).not.toBe(out);
  });

  it('确定性：同感知结果逐位一致，调用顺序无关', () => {
    const buf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
    const a = JSON.stringify(deepstoneAmbienceInto(base, senseAt(16), buf));
    deepstoneAmbienceInto(base, senseAt(40), buf);
    deepstoneAmbienceInto(base, senseAt(70), buf);
    expect(JSON.stringify(deepstoneAmbienceInto(base, senseAt(16), buf))).toBe(a);
  });

  it('接线静态断言：只调制既有 params、关闭态传原值、SoundEngine 零改动', () => {
    expect(frameSrc).toContain('deepstoneAmbienceInto(ambience, deepstoneBuf.result, ambienceBuf)');
    expect(frameSrc).toContain('launch.deepstone && playing');
    expect(frameSrc).toContain('const ambienceBuf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };');
    // P9 之后 updateMusic 改走调制后的 mood；声景仍只管自己的 params
    expect(frameSrc).toContain('const mood = musicMoodAt(atmo);');
    expect(frameSrc).toContain('sound.updateMusic(');
    expect(frameSrc).toContain('deepstoneMusicInto(mood, deepstoneBuf.result, musicBuf)');
    // 声景纯逻辑不触碰 WebAudio 节点；SoundEngine 保持原样
    expect(modSrc).not.toContain('AudioContext');
    expect(modSrc).not.toContain('createOscillator');
    expect(soundSrc).toContain('private applyAmbience(): void {');
    expect(soundSrc).toContain('updateAmbience(p: SoundscapeParams, dt: number, audible = true): void {');
  });

  it('成本守卫：min-of-N 逐帧调制 + 宽松阈值（只拦结构退化）', () => {
    const buf: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
    const senses = Array.from({ length: 64 }, (_, i) => senseAt(1 + (i % 58)));
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const o = deepstoneAmbienceInto(base, senses[i % 64], buf);
        acc += o.windGain + o.muffled + o.birdRate;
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
