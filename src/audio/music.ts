/**
 * 背景音乐（C418 式留白流）。
 *
 * 纯逻辑（musicMoodAt / planPhrase / 静默区间）与 WebAudio 播放器（MusicPlayer）分开放：
 * - 大部分时间安静：一段 20~45s 的小品弹完，留白 60~120s 再长出下一段；
 * - 情绪跟着环境走（晴 / 雨 / 秋 / 冬 / 夜 / 水下），只在小品边界切换，不中途变脸；
 * - 电钢琴音色 = 正弦基音 + 快速衰减泛音，全部走 SoundEngine 的混响发送；
 * - 音符提前排进 AudioContext 音频时钟（lookahead），帧卡顿不抖拍。
 */

import { clamp, mulberry32 } from '../core/types';
import type { AtmosphereSnapshot } from '../world/atmosphere';

export type MusicMoodName = 'bright' | 'autumn' | 'rain' | 'night' | 'winter' | 'underwater';

export interface MusicMood {
  name: MusicMoodName;
  /** 相对根音的半音集合 */
  scale: readonly number[];
  root: number;
  /** 允许的 MIDI 音域（含端点） */
  low: number;
  high: number;
  /** 音符密度 0~1 */
  density: number;
  /** 速度 BPM（50~70 的慢速自由感） */
  tempo: number;
  /** 铺底 Pad 混合 0~1 */
  padMix: number;
}

const MAJOR_PENTATONIC: readonly number[] = [0, 2, 4, 7, 9];
const MINOR_PENTATONIC: readonly number[] = [0, 3, 5, 7, 10];
const DORIAN: readonly number[] = [0, 2, 3, 5, 7, 9, 10];
const AEOLIAN: readonly number[] = [0, 2, 3, 5, 7, 8, 10];

export const PHRASE_MIN_SECONDS = 20;
export const PHRASE_MAX_SECONDS = 45;
export const SILENCE_MIN_SECONDS = 60;
export const SILENCE_MAX_SECONDS = 120;
export const FIRST_SILENCE_MIN_SECONDS = 6;
export const FIRST_SILENCE_MAX_SECONDS = 14;

const MOODS: Record<MusicMoodName, MusicMood> = {
  bright: {
    name: 'bright',
    scale: MAJOR_PENTATONIC,
    root: 52,
    low: 52,
    high: 79,
    density: 0.62,
    tempo: 64,
    padMix: 0.1,
  },
  autumn: { name: 'autumn', scale: DORIAN, root: 52, low: 52, high: 76, density: 0.55, tempo: 60, padMix: 0.35 },
  rain: { name: 'rain', scale: DORIAN, root: 50, low: 50, high: 74, density: 0.5, tempo: 56, padMix: 0.55 },
  night: { name: 'night', scale: AEOLIAN, root: 48, low: 48, high: 67, density: 0.3, tempo: 52, padMix: 0.45 },
  winter: {
    name: 'winter',
    scale: MINOR_PENTATONIC,
    root: 50,
    low: 50,
    high: 69,
    density: 0.28,
    tempo: 50,
    padMix: 0.5,
  },
  underwater: {
    name: 'underwater',
    scale: MINOR_PENTATONIC,
    root: 45,
    low: 45,
    high: 64,
    density: 0.22,
    tempo: 48,
    padMix: 0.7,
  },
};

/** 当前环境对应的音乐情绪（纯函数） */
export function musicMoodAt(atmo: AtmosphereSnapshot): MusicMood {
  const winter = clamp(atmo.seasonMix.winter, 0, 1);
  const autumn = clamp(atmo.seasonMix.autumn, 0, 1);
  const precip = atmo.weatherForm !== 'none' ? clamp(atmo.weatherIntensity, 0, 1) : 0;
  if (atmo.underwater) return MOODS.underwater;
  if (winter > 0.5) return MOODS.winter;
  if (atmo.isNight || atmo.daylight < 0.3) return MOODS.night;
  if (precip > 0.15 || atmo.wetness > 0.45) return MOODS.rain;
  if (autumn > 0.5) return MOODS.autumn;
  return MOODS.bright;
}

/** 情绪音域内的全部可用音高（严格落在 root + scale 上） */
export function pitchesFor(mood: MusicMood): number[] {
  const out: number[] = [];
  for (let m = mood.low; m <= mood.high; m++) {
    const rel = (((m - mood.root) % 12) + 12) % 12;
    if (mood.scale.includes(rel)) out.push(m);
  }
  return out;
}

export interface MusicNote {
  /** 相对小品起点的秒数 */
  time: number;
  midi: number;
  dur: number;
  vel: number;
}

export interface MusicPhrase {
  notes: MusicNote[];
  /** 小品总时长（秒），落在 [PHRASE_MIN_SECONDS, PHRASE_MAX_SECONDS] */
  duration: number;
  /** 铺底和弦（MIDI 音高）；无铺底为 null */
  padChord: number[] | null;
}

/**
 * 生成一段留白流小品：2 小节主题动机 + 变奏重复 + 收尾长音。
 * 全部音高来自 mood 的 scale；同 rng 序列同结果，便于回归测试。
 */
export function planPhrase(mood: MusicMood, rng: () => number = mulberry32(20261226)): MusicPhrase {
  const beat = 60 / mood.tempo;
  const barDur = beat * 4;
  const minBars = Math.max(2, Math.ceil(PHRASE_MIN_SECONDS / barDur));
  const maxBars = Math.max(minBars, Math.floor(PHRASE_MAX_SECONDS / barDur));
  const bars = minBars + Math.floor(rng() * (maxBars - minBars + 1));
  const duration = bars * barDur;
  const step = beat / 2; // 八分音符
  const stepsPerBar = 8;
  const pool = pitchesFor(mood);
  const motifLen = stepsPerBar * 2;
  const motif: (number | null)[] = new Array(motifLen).fill(null);
  let idx = Math.floor(pool.length / 2);
  for (let s = 0; s < motifLen; s++) {
    const onBeat = s % 2 === 0;
    const p = mood.density * (onBeat ? 1 : 0.55);
    if (s === 0 || rng() < p) {
      if (s > 0) {
        const move = rng();
        const span = move < 0.45 ? 1 : move < 0.75 ? 2 : 0;
        idx = clamp(idx + (rng() < 0.5 ? -span : span), 0, pool.length - 1);
      }
      motif[s] = idx;
    }
  }
  const notes: MusicNote[] = [];
  for (let b = 0; b < bars; b++) {
    for (let s = 0; s < stepsPerBar; s++) {
      let deg = motif[(b % 2) * stepsPerBar + s];
      if (deg === null) continue;
      // 第三小节起加入变奏：少量留白 / 邻音移动
      if (b >= 2) {
        const roll = rng();
        if (roll < 0.18) continue;
        if (roll < 0.38) deg = clamp(deg + (rng() < 0.5 ? -1 : 1), 0, pool.length - 1);
      }
      const t = (b * stepsPerBar + s) * step + (rng() - 0.5) * 0.03;
      const dur = Math.min(beat * 4, step * (1.6 + rng() * 2.8));
      const vel = 0.42 + rng() * 0.38;
      if (t < 0.02 || t > duration - step) continue;
      notes.push({ time: t, midi: pool[deg], dur, vel });
    }
  }
  // 收尾长音（主音），给小品一个自然的结束
  const tailTime = Math.max(0.05, duration - beat * 2);
  notes.push({ time: tailTime, midi: pool[0], dur: Math.min(beat * 6, beat * 3), vel: 0.4 });
  notes.sort((a, b) => a.time - b.time || a.midi - b.midi);

  let padChord: number[] | null = null;
  if (mood.padMix > 0.01 && pool.length > 0) {
    const rootMidi = pool[0];
    const fifth = pool.find((m) => (((m - rootMidi) % 12) + 12) % 12 === 7);
    padChord = fifth === undefined ? [rootMidi] : [rootMidi, fifth];
  }
  return { notes, duration, padChord };
}

/** 小品之间留白时长（秒） */
export function nextSilenceSeconds(rng: () => number = Math.random): number {
  return SILENCE_MIN_SECONDS + rng() * (SILENCE_MAX_SECONDS - SILENCE_MIN_SECONDS);
}

/** 刚进入游玩时的首次留白：比整段留白短，玩家不必干等两分钟 */
export function firstSilenceSeconds(rng: () => number = Math.random): number {
  return FIRST_SILENCE_MIN_SECONDS + rng() * (FIRST_SILENCE_MAX_SECONDS - FIRST_SILENCE_MIN_SECONDS);
}

export interface MusicBus {
  ctx: AudioContext;
  /** 音乐总线：干声与混响发送都由此汇总，音量 / 静音统一受它控制 */
  musicGain: GainNode;
}

interface LiveVoice {
  stop: (when: number) => void;
}

/** WebAudio 留白流播放器：只被 SoundEngine 调用；无音频上下文时整体静默 */
export class MusicPlayer {
  private rng: () => number;
  private phrase: MusicPhrase | null = null;
  private phraseStart = 0;
  private nextNote = 0;
  private silenceLeft: number;
  private playing = false;
  private voices: LiveVoice[] = [];

  constructor(seed = 20261226) {
    this.rng = mulberry32(seed >>> 0 || 1);
    this.silenceLeft = firstSilenceSeconds(this.rng);
  }

  update(dt: number, mood: MusicMood, bus: MusicBus | null, active: boolean): void {
    if (!bus) return;
    const { ctx } = bus;
    const now = ctx.currentTime;
    if (!active) {
      if (this.playing) {
        this.stopAll(now + 0.25);
        this.playing = false;
        this.phrase = null;
      }
      this.silenceLeft = firstSilenceSeconds(this.rng);
      return;
    }
    if (!this.playing) {
      this.silenceLeft -= dt;
      if (this.silenceLeft > 0) return;
      this.phrase = planPhrase(mood, this.rng);
      this.phraseStart = now + 0.25;
      this.nextNote = 0;
      this.playing = true;
      if (this.phrase.padChord && mood.padMix > 0.01) {
        this.playPad(bus, this.phrase.padChord, this.phraseStart, this.phrase.duration, mood.padMix);
      }
    }
    const phrase = this.phrase;
    if (!phrase) return;
    const horizon = now + 1.2;
    while (this.nextNote < phrase.notes.length) {
      const note = phrase.notes[this.nextNote];
      const at = this.phraseStart + note.time;
      if (at > horizon) break;
      this.playNote(bus, note.midi, Math.max(at, now + 0.02), note.dur, note.vel);
      this.nextNote++;
    }
    if (now > this.phraseStart + phrase.duration + 2.5 && this.nextNote >= phrase.notes.length) {
      this.playing = false;
      this.phrase = null;
      this.silenceLeft = nextSilenceSeconds(this.rng);
    }
  }

  reset(): void {
    this.voices = [];
    this.phrase = null;
    this.playing = false;
  }

  private stopAll(when: number): void {
    for (const v of this.voices) v.stop(when);
    this.voices = [];
  }

  private playNote(bus: MusicBus, midi: number, at: number, dur: number, vel: number): void {
    const { ctx, musicGain } = bus;
    const freq = 440 * 2 ** ((midi - 69) / 12);
    const peak = 0.16 * vel;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, at);
    env.gain.linearRampToValueAtTime(peak, at + 0.012);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.38), at + Math.max(0.3, dur));
    env.gain.setTargetAtTime(0.0001, at + Math.max(0.3, dur) + 0.05, 0.9);
    env.connect(musicGain);
    const oscs: OscillatorNode[] = [];
    const partial = (mult: number, gain: number, decay: number, type: OscillatorType = 'sine') => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
      o.connect(g).connect(env);
      o.start(at);
      o.stop(at + Math.max(decay, dur + 2.8) + 0.5);
      oscs.push(o);
    };
    partial(1, 1, dur + 2.8);
    partial(2, 0.28, 0.9);
    partial(3, 0.1, 0.35);
    partial(4, 0.05, 0.18, 'triangle');
    this.voices.push({
      stop: (when) => {
        for (const o of oscs) {
          try {
            o.stop(when);
          } catch {
            /* 已经停止 */
          }
        }
      },
    });
    if (this.voices.length > 120) this.voices.splice(0, 60);
  }

  private playPad(bus: MusicBus, chord: number[], at: number, duration: number, mix: number): void {
    const { ctx, musicGain } = bus;
    const env = ctx.createGain();
    const peak = 0.055 * mix;
    env.gain.setValueAtTime(0.0001, at);
    env.gain.linearRampToValueAtTime(peak, at + 2.2);
    const releaseAt = at + Math.max(2.2, duration - 1.5);
    env.gain.setTargetAtTime(0.0001, releaseAt, 1.3);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 620;
    filter.Q.value = 0.4;
    env.connect(filter);
    filter.connect(musicGain);
    const oscs: OscillatorNode[] = [];
    for (const midi of chord) {
      const f = 440 * 2 ** ((midi - 69) / 12);
      for (const detune of [-5, 5]) {
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = f;
        o.detune.value = detune;
        const g = ctx.createGain();
        g.gain.value = 0.5;
        o.connect(g).connect(env);
        o.start(at);
        o.stop(at + duration + 5);
        oscs.push(o);
      }
    }
    this.voices.push({
      stop: (when) => {
        for (const o of oscs) {
          try {
            o.stop(when);
          } catch {
            /* 已经停止 */
          }
        }
      },
    });
  }
}
