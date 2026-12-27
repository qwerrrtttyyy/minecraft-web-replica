import { describe, expect, it } from 'vitest';
import {
  FIRST_SILENCE_MAX_SECONDS,
  FIRST_SILENCE_MIN_SECONDS,
  firstSilenceSeconds,
  musicMoodAt,
  nextSilenceSeconds,
  PHRASE_MAX_SECONDS,
  PHRASE_MIN_SECONDS,
  pitchesFor,
  planPhrase,
  SILENCE_MAX_SECONDS,
  SILENCE_MIN_SECONDS,
} from '../src/audio/music';
import { mulberry32 } from '../src/core/types';
import { createAtmosphereSnapshot } from '../src/world/atmosphere';

const base = () => ({
  ...createAtmosphereSnapshot(),
  dayTime: 0.5,
  daylight: 1,
  isNight: false,
});

describe('音乐情绪 musicMoodAt', () => {
  it('晴日白天 -> 明亮；夜间 -> 夜；雨 / 秋 / 冬 / 水下各有对应情绪', () => {
    expect(musicMoodAt(base()).name).toBe('bright');
    expect(musicMoodAt({ ...base(), daylight: 0.05, isNight: true }).name).toBe('night');
    expect(musicMoodAt({ ...base(), weatherForm: 'rain', weatherIntensity: 0.7 }).name).toBe('rain');
    expect(musicMoodAt({ ...base(), wetness: 0.8 }).name).toBe('rain');
    expect(musicMoodAt({ ...base(), seasonMix: { spring: 0, summer: 0, autumn: 1, winter: 0 } }).name).toBe('autumn');
    expect(musicMoodAt({ ...base(), seasonMix: { spring: 0, summer: 0, autumn: 0, winter: 1 } }).name).toBe('winter');
    expect(musicMoodAt({ ...base(), underwater: true }).name).toBe('underwater');
  });

  it('不同情绪在音域 / 密度 / 铺底上有差异', () => {
    const bright = musicMoodAt(base());
    const underwater = musicMoodAt({ ...base(), underwater: true });
    expect(underwater.low).toBeLessThan(bright.low);
    expect(underwater.density).toBeLessThan(bright.density);
    expect(underwater.padMix).toBeGreaterThan(bright.padMix);
    expect(underwater.tempo).toBeLessThanOrEqual(70);
  });
});

describe('留白流小品 planPhrase', () => {
  it('各情绪下时长落在 20~45s、音高全部在音阶与音域内、按时间有序', () => {
    const moods = [
      musicMoodAt(base()),
      musicMoodAt({ ...base(), daylight: 0.05, isNight: true }),
      musicMoodAt({ ...base(), weatherForm: 'rain', weatherIntensity: 0.7 }),
      musicMoodAt({ ...base(), underwater: true }),
      musicMoodAt({ ...base(), seasonMix: { spring: 0, summer: 0, autumn: 0, winter: 1 } }),
    ];
    for (const mood of moods) {
      const pool = new Set(pitchesFor(mood));
      expect(pool.size).toBeGreaterThan(4);
      for (let seed = 1; seed <= 6; seed++) {
        const phrase = planPhrase(mood, mulberry32(seed));
        expect(phrase.duration).toBeGreaterThanOrEqual(PHRASE_MIN_SECONDS);
        expect(phrase.duration).toBeLessThanOrEqual(PHRASE_MAX_SECONDS);
        expect(phrase.notes.length).toBeGreaterThan(3);
        let prevTime = -Infinity;
        for (const note of phrase.notes) {
          expect(pool.has(note.midi)).toBe(true);
          expect(note.midi).toBeGreaterThanOrEqual(mood.low);
          expect(note.midi).toBeLessThanOrEqual(mood.high);
          expect(note.time).toBeGreaterThanOrEqual(0);
          expect(note.time).toBeLessThanOrEqual(phrase.duration);
          expect(note.dur).toBeGreaterThan(0);
          expect(note.vel).toBeGreaterThan(0);
          expect(note.vel).toBeLessThanOrEqual(1);
          expect(note.time).toBeGreaterThanOrEqual(prevTime);
          prevTime = note.time;
        }
        if (phrase.padChord) {
          for (const midi of phrase.padChord) expect(pool.has(midi)).toBe(true);
        }
      }
    }
  });

  it('同一种子可复现；不同种子有变化', () => {
    const mood = musicMoodAt(base());
    const a = planPhrase(mood, mulberry32(42));
    const b = planPhrase(mood, mulberry32(42));
    const c = planPhrase(mood, mulberry32(43));
    expect(a).toEqual(b);
    expect(JSON.stringify(a.notes)).not.toBe(JSON.stringify(c.notes));
  });

  it('明亮情绪铺底很轻，雨 / 夜 / 水下才明显加 Pad', () => {
    const bright = musicMoodAt(base());
    const rain = musicMoodAt({ ...base(), weatherForm: 'rain', weatherIntensity: 0.7 });
    expect(bright.padMix).toBeLessThan(0.2);
    expect(rain.padMix).toBeGreaterThan(0.4);
    expect(planPhrase(rain, mulberry32(7)).padChord).not.toBeNull();
  });
});

describe('留白区间', () => {
  it('小品间留白 60~120s，首次留白 6~14s', () => {
    for (let seed = 0; seed < 20; seed++) {
      const rng = mulberry32(seed + 1);
      const s = nextSilenceSeconds(rng);
      expect(s).toBeGreaterThanOrEqual(SILENCE_MIN_SECONDS);
      expect(s).toBeLessThanOrEqual(SILENCE_MAX_SECONDS);
      const f = firstSilenceSeconds(rng);
      expect(f).toBeGreaterThanOrEqual(FIRST_SILENCE_MIN_SECONDS);
      expect(f).toBeLessThanOrEqual(FIRST_SILENCE_MAX_SECONDS);
    }
  });
});
