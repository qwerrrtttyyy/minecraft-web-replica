import { clamp, lerp, mulberry32 } from '../core/types';
import type { SoundMaterial } from '../world/blocks';
import type { MobSoundKind, MobVoice } from './mobVoice';
import { type MusicMood, MusicPlayer } from './music';
import { DEFAULT_SOUNDSCAPE, type SoundscapeParams } from './soundscape';

/**
 * 程序化音效：WebAudio 合成，零音频资源。
 * 挖掘 / 放置 / 脚步 / 引信 / 爆炸 / UI，全部与可见事件绑定。
 *
 * 感官沉浸层起拆成三条子总线：音效（sounds） / 环境声景（ambience，带低通闷音） / 音乐（music，带混响）。
 * 总开关 sound 与音量 volume 仍统管一切（master）。
 */
export class SoundEngine {
  enabled = true;
  /** 音量 0~1，默认 0.5（设置页可调） */
  volume = 0.5;
  /** 背景音乐独立开关（总开关关闭时仍然全部静音） */
  musicEnabled = true;
  /** 音乐音量 0~1 */
  musicVolume = 0.6;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private eatTimeout: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  /** 音效总线：所有 burst / tone 走这里 */
  private sfxBus: GainNode | null = null;
  /** 环境声景链：各声层 → ambienceFilter（lowpass，室内 / 水下变闷）→ ambienceBus → master */
  private ambienceFilter: BiquadFilterNode | null = null;
  private ambienceBus: GainNode | null = null;
  private windSrc: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private oceanSrc: AudioBufferSourceNode | null = null;
  private oceanFilter: BiquadFilterNode | null = null;
  private oceanGain: GainNode | null = null;
  private insectSrc: AudioBufferSourceNode | null = null;
  private insectFilter: BiquadFilterNode | null = null;
  private insectGain: GainNode | null = null;
  /** 常驻循环雨声：单实例噪声源，避免反复 start 叠加成噪音 */
  private rainSrc: AudioBufferSourceNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private rainLevel = 0;
  /** 音乐总线：干声与混响发送都从这里汇总 */
  private musicGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private readonly musicPlayer = new MusicPlayer();
  private ambience: SoundscapeParams = { ...DEFAULT_SOUNDSCAPE };
  private ambienceTime = 0;
  private ambienceApplyAcc = 0;
  private ambienceAudible = true;
  private birdAcc = 0;
  private musicActive = false;

  /** 必须在用户手势中调用一次以解锁音频 */
  async unlock(): Promise<void> {
    if (this.disposed) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume : 0;
      this.master.connect(this.ctx.destination);

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = 1;
      this.sfxBus.connect(this.master);

      // 3s：最长音效是 TNT 引信 1.5s，慢速 playbackRate（0.7）下需要约 2.2s 素材，
      // 再加随机 offset 0.2s 也留有余量；0.5s 会让引信 / 爆炸被截断。
      const len = this.ctx.sampleRate * 3;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

      // 混响：2.2s 衰减噪声脉冲响应（代码生成，零音频资源）
      this.reverbSend = this.buildReverb();

      // 音乐总线：干声 → musicGain → master；musicGain 再送混响 → convolver → master
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0;
      this.musicGain.connect(this.master);
      if (this.reverbSend) this.musicGain.connect(this.reverbSend);

      // 环境声景总线：声层 → ambienceFilter（lowpass，室内/水下变闷）→ ambienceBus → master
      this.ambienceFilter = this.ctx.createBiquadFilter();
      this.ambienceFilter.type = 'lowpass';
      this.ambienceFilter.frequency.value = 20000;
      this.ambienceBus = this.ctx.createGain();
      this.ambienceBus.gain.value = 1;
      this.ambienceFilter.connect(this.ambienceBus).connect(this.master);

      // 常驻雨声底噪：噪声源 → lowpass → 增益 → 环境声景链；setRainLevel 淡入淡出
      this.rainSrc = this.ctx.createBufferSource();
      this.rainSrc.buffer = this.noiseBuf;
      this.rainSrc.loop = true;
      this.rainFilter = this.ctx.createBiquadFilter();
      this.rainFilter.type = 'lowpass';
      this.rainFilter.frequency.value = 2600;
      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = 0;
      this.rainSrc.connect(this.rainFilter).connect(this.rainGain).connect(this.ambienceFilter);
      this.rainSrc.start();

      // 风（带通噪声）/ 海浪（低通噪声）/ 夏夜虫鸣（高通噪声）：常驻循环源，增益由声景参数驱动
      const loopSrc = (rate: number, offset: number) => {
        const src = this.ctx!.createBufferSource();
        src.buffer = this.noiseBuf;
        src.loop = true;
        src.playbackRate.value = rate;
        src.start(0, offset);
        return src;
      };
      this.windSrc = loopSrc(0.72, 0.4);
      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 620;
      this.windFilter.Q.value = 0.7;
      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0;
      this.windSrc.connect(this.windFilter).connect(this.windGain).connect(this.ambienceFilter);

      this.oceanSrc = loopSrc(0.42, 1.1);
      this.oceanFilter = this.ctx.createBiquadFilter();
      this.oceanFilter.type = 'lowpass';
      this.oceanFilter.frequency.value = 520;
      this.oceanGain = this.ctx.createGain();
      this.oceanGain.gain.value = 0;
      this.oceanSrc.connect(this.oceanFilter).connect(this.oceanGain).connect(this.ambienceFilter);

      this.insectSrc = loopSrc(1.6, 2.0);
      this.insectFilter = this.ctx.createBiquadFilter();
      this.insectFilter.type = 'highpass';
      this.insectFilter.frequency.value = 3800;
      this.insectGain = this.ctx.createGain();
      this.insectGain.gain.value = 0;
      this.insectSrc.connect(this.insectFilter).connect(this.insectGain).connect(this.ambienceFilter);

      this.applyRain();
      this.applyAmbience();
    } catch {
      this.ctx = null;
      this.master = null;
      this.noiseBuf = null;
    }
  }

  /** 生成混响发送节点（convolver → master）；失败返回 null，不影响其余音效 */
  private buildReverb(): GainNode | null {
    if (!this.ctx || !this.master) return null;
    try {
      const rate = this.ctx.sampleRate;
      const len = Math.floor(rate * 2.2);
      const buf = this.ctx.createBuffer(2, len, rate);
      const rng = mulberry32(0x51a7c3);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        let lp = 0;
        for (let i = 0; i < len; i++) {
          const t = i / len;
          lp += (rng() * 2 - 1 - lp) * 0.35;
          data[i] = lp * (1 - t) ** 2.4;
        }
      }
      const conv = this.ctx.createConvolver();
      conv.buffer = buf;
      const wet = this.ctx.createGain();
      wet.gain.value = 1;
      conv.connect(wet).connect(this.master);
      const send = this.ctx.createGain();
      send.gain.value = 1;
      send.connect(conv);
      return send;
    } catch {
      return null;
    }
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    if (this.master) this.master.gain.value = v ? this.volume : 0;
    this.applyRain();
    this.applyMusic();
  }

  /** 切后台时挂起音频；回到前台且音频开启时尝试恢复。未解锁音频时保持 no-op。 */
  setBackgrounded(hidden: boolean): void {
    if (!this.ctx) return;
    if (hidden) {
      void this.ctx.suspend().catch(() => {});
      return;
    }
    if (this.enabled) void this.ctx.resume().catch(() => {});
  }

  /** 背景音乐开关 */
  setMusicEnabled(v: boolean) {
    this.musicEnabled = v;
    this.applyMusic();
  }

  /** 音乐音量 0~100 */
  setMusicVolume(v: number) {
    this.musicVolume = clamp(v, 0, 100) / 100;
    this.applyMusic();
  }

  private applyMusic(): void {
    if (!this.ctx || !this.musicGain) return;
    const target = this.enabled && this.musicEnabled && this.musicActive ? this.musicVolume : 0;
    this.musicGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.3);
  }

  /** 雨声强度 0~1，淡入淡出；无上下文时静默 no-op（CI / 未解锁音频） */
  setRainLevel(level: number): void {
    this.rainLevel = clamp(level, 0, 1);
    this.applyRain();
  }

  private applyRain(): void {
    if (!this.ctx || !this.rainGain) return;
    const target = this.enabled ? this.rainLevel * 0.12 : 0;
    this.rainGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.08);
  }

  /** 每帧驱动环境声景（风 / 海浪 / 鸟虫 / 雨 / 室内与水下闷音）；audible=false 时整体淡出（暂停 / 标题 / 死亡） */
  updateAmbience(p: SoundscapeParams, dt: number, audible = true): void {
    this.ambience = p;
    const step = Math.max(0, dt);
    this.ambienceTime += step;
    this.rainLevel = clamp(p.rainGain, 0, 1);
    this.applyRain();
    // WebAudio 参数按 ~10Hz 下发即可（setTargetAtTime 本身有 0.2~0.5s 平滑），避免每帧堆积自动化事件；
    // 可听状态切换时立即下发，不等节流窗口
    const audibleChanged = audible !== this.ambienceAudible;
    this.ambienceAudible = audible;
    this.ambienceApplyAcc += step;
    if (audibleChanged || this.ambienceApplyAcc >= 0.08) {
      this.ambienceApplyAcc = 0;
      this.applyAmbience();
    }
    if (!audible || !this.ctx || !this.ambienceFilter || !this.enabled || !(p.birdRate > 0)) {
      this.birdAcc = 0;
      return;
    }
    this.birdAcc += p.birdRate * step;
    if (this.birdAcc >= 1) {
      this.birdAcc -= 1;
      if (Math.random() < 0.75) this.playBirdChirp();
    }
  }

  private applyAmbience(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const p = this.ambience;
    const muff = clamp(p.muffled, 0, 1);
    const under = clamp(p.underwater, 0, 1);
    if (this.ambienceFilter) {
      const cut = lerp(lerp(20000, 1200, muff), 380, under);
      this.ambienceFilter.frequency.setTargetAtTime(cut, now, 0.25);
    }
    if (this.ambienceBus) {
      const target = (this.ambienceAudible ? 1 : 0) * lerp(lerp(1, 0.45, muff), 0.4, under);
      this.ambienceBus.gain.setTargetAtTime(target, now, 0.25);
    }
    if (this.windGain) this.windGain.gain.setTargetAtTime(clamp(p.windGain, 0, 1) * 0.22, now, 0.3);
    if (this.windFilter) {
      this.windFilter.frequency.setTargetAtTime(clamp(p.windFreq, 120, 3600), now, 0.2);
      this.windFilter.Q.setTargetAtTime(clamp(p.windQ, 0.1, 8), now, 0.2);
    }
    if (this.oceanGain) this.oceanGain.gain.setTargetAtTime(clamp(p.oceanGain, 0, 1) * 0.2, now, 0.5);
    if (this.oceanFilter) this.oceanFilter.frequency.setTargetAtTime(clamp(p.oceanFreq, 120, 2000), now, 0.4);
    const pulse = 0.72 + 0.28 * Math.sin(this.ambienceTime * 1.9);
    if (this.insectGain) this.insectGain.gain.setTargetAtTime(clamp(p.insectGain, 0, 1) * 0.055 * pulse, now, 0.4);
  }

  /** 白昼鸟鸣：2~3 记短促滑音啾鸣，走环境声景链（受室内/水下闷音影响） */
  private playBirdChirp(): void {
    if (!this.ctx || !this.ambienceFilter || !this.enabled) return;
    const ctx = this.ctx;
    const dest = this.ambienceFilter;
    const now = ctx.currentTime;
    const base = 1700 + Math.random() * 1400;
    const notes = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < notes; i++) {
      const t = now + i * (0.07 + Math.random() * 0.05);
      const o = ctx.createOscillator();
      o.type = Math.random() < 0.5 ? 'sine' : 'triangle';
      const f = base * (0.85 + Math.random() * 0.4);
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * (0.75 + Math.random() * 0.6), t + 0.09);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.04 + Math.random() * 0.035, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + 0.15);
    }
  }

  /** 每帧推进背景音乐（留白流）；暂停 / 非游玩状态淡出并停排新音符 */
  updateMusic(dt: number, mood: MusicMood, playing: boolean): void {
    this.musicActive = playing && this.enabled;
    this.applyMusic();
    const bus = this.ctx && this.musicGain ? { ctx: this.ctx, musicGain: this.musicGain } : null;
    this.musicPlayer.update(dt, mood, bus, this.musicActive && this.musicEnabled);
  }

  /** 音量 0~100（设置页滑杆值），立即生效 */
  setVolume(v: number) {
    this.volume = clamp(v, 0, 100) / 100;
    if (this.master && this.enabled) this.master.gain.value = this.volume;
  }

  /** 清理音频资源，取消所有挂起的定时器 */
  dispose(): void {
    this.disposed = true;
    if (this.eatTimeout) {
      clearTimeout(this.eatTimeout);
      this.eatTimeout = null;
    }
    const stopAndNull = (src: AudioBufferSourceNode | null) => {
      if (!src) return;
      try {
        src.stop();
      } catch {
        /* 已停止 */
      }
      src.disconnect();
    };
    stopAndNull(this.rainSrc);
    stopAndNull(this.windSrc);
    stopAndNull(this.oceanSrc);
    stopAndNull(this.insectSrc);
    this.rainSrc = null;
    this.rainFilter = null;
    this.rainGain = null;
    this.windSrc = null;
    this.windFilter = null;
    this.windGain = null;
    this.oceanSrc = null;
    this.oceanFilter = null;
    this.oceanGain = null;
    this.insectSrc = null;
    this.insectFilter = null;
    this.insectGain = null;
    this.sfxBus = null;
    this.ambienceFilter = null;
    this.ambienceBus = null;
    this.musicGain = null;
    this.reverbSend = null;
    this.musicPlayer.reset();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.master = null;
    this.noiseBuf = null;
  }

  private burst(freq: number, dur: number, gain: number, type: BiquadFilterType = 'bandpass', q = 1.2) {
    const out = this.sfxBus ?? this.master;
    if (!this.ctx || !out || !this.noiseBuf || !this.enabled) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(filter).connect(g).connect(out);
    src.start(t, Math.random() * 0.2, dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'square', slideTo?: number) {
    const out = this.sfxBus ?? this.master;
    if (!this.ctx || !out || !this.enabled) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  /** 音高微随机：同一动作连续触发时不腻，幅度按音色需求调整 */
  private vary(freq: number, amount = 0.1): number {
    return freq * (1 + (Math.random() * 2 - 1) * amount);
  }

  private matFreq(mat: SoundMaterial): number {
    switch (mat) {
      case 'stone':
        return 720;
      case 'dirt':
        return 300;
      case 'wood':
        return 480;
      case 'sand':
        return 1100;
      case 'glass':
        return 1700;
      case 'cloth':
        return 240;
      case 'plant':
        return 900;
      case 'liquid':
        return 500;
    }
  }

  dig(mat: SoundMaterial, hardness = 1) {
    const f = this.vary(this.matFreq(mat), 0.1);
    this.burst(f, 0.14, 0.5, 'bandpass', 1.4);
    if (mat === 'glass') this.tone(this.vary(2200), 0.1, 0.12, 'triangle', 1400);
    if (mat === 'stone') this.burst(f * 0.5, 0.1, 0.25, 'lowpass');
    void hardness;
  }

  place(mat: SoundMaterial) {
    const f = this.vary(this.matFreq(mat) * 0.8);
    this.burst(f, 0.1, 0.42, 'bandpass', 1.6);
    this.tone(this.vary(f * 0.5, 0.08), 0.06, 0.1, 'triangle');
  }

  step(mat: SoundMaterial, gain = 0.16) {
    this.burst(this.vary(this.matFreq(mat), 0.2), 0.07, gain, 'lowpass', 0.8);
  }

  splash() {
    this.burst(900, 0.25, 0.3, 'lowpass', 0.7);
  }

  /** 受伤：短促下滑的低音 */
  hurt() {
    this.burst(this.vary(180, 0.08), 0.22, 0.34, 'lowpass', 0.7);
  }

  /** 火焰引燃：短促的噼啪噪声（PR3 火焰蔓延） */
  crackle() {
    this.burst(this.vary(1500, 0.25), 0.07, 0.2, 'highpass', 0.8);
  }

  /** 熔炉烤熟：短促高频「叮」，上行滑音让提示更明确 */
  ding() {
    this.tone(this.vary(1560, 0.05), 0.09, 0.16, 'triangle', 2093);
  }

  /** 近战命中：干脆的打击感，加一记高频「咔」让命中确认更明确 */
  hit() {
    this.burst(this.vary(420, 0.12), 0.1, 0.34, 'bandpass', 2.2);
    this.tone(this.vary(1200, 0.1), 0.045, 0.1, 'square', 600);
  }

  /**
   * 生物音效：按音色分类合成叫声 / 受伤 / 死亡，零音频资源。
   * volume 为距离衰减后的系数（见 mobSoundVolume）；无音频上下文时静默 no-op。
   */
  mob(kind: MobSoundKind, voice: MobVoice, volume = 1) {
    if (volume <= 0) return;
    const v = Math.min(1, volume);
    switch (voice) {
      case 'zombie':
        if (kind === 'ambient') {
          this.tone(this.vary(95, 0.08), 0.55, 0.16 * v, 'sawtooth', 70);
          this.burst(this.vary(240, 0.1), 0.45, 0.1 * v, 'lowpass', 0.8);
        } else if (kind === 'hurt') {
          this.tone(this.vary(150, 0.1), 0.2, 0.2 * v, 'sawtooth', 95);
          this.burst(this.vary(300, 0.1), 0.15, 0.14 * v, 'lowpass', 0.8);
        } else {
          this.tone(this.vary(120, 0.08), 0.7, 0.22 * v, 'sawtooth', 42);
          this.burst(this.vary(200, 0.1), 0.6, 0.16 * v, 'lowpass', 0.6);
        }
        return;
      case 'skeleton':
        if (kind === 'ambient') {
          this.burst(this.vary(1900, 0.15), 0.05, 0.14 * v, 'highpass', 1.2);
          setTimeout(() => this.burst(this.vary(1700, 0.15), 0.05, 0.12 * v, 'highpass', 1.2), 70);
          setTimeout(() => this.burst(this.vary(2100, 0.15), 0.05, 0.1 * v, 'highpass', 1.2), 140);
        } else if (kind === 'hurt') {
          this.burst(this.vary(1800, 0.15), 0.05, 0.18 * v, 'highpass', 1.2);
          setTimeout(() => this.burst(this.vary(1500, 0.15), 0.05, 0.14 * v, 'highpass', 1.2), 60);
        } else {
          this.burst(this.vary(1700, 0.15), 0.06, 0.18 * v, 'highpass', 1.2);
          this.tone(this.vary(900, 0.1), 0.25, 0.12 * v, 'triangle', 400);
        }
        return;
      case 'creeper':
        if (kind === 'ambient') {
          this.burst(this.vary(2600, 0.1), 0.28, 0.08 * v, 'highpass', 0.7);
        } else if (kind === 'hurt') {
          this.burst(this.vary(2000, 0.1), 0.18, 0.16 * v, 'highpass', 0.8);
          this.tone(this.vary(300, 0.1), 0.12, 0.1 * v, 'square', 180);
        } else {
          this.burst(3200, 0.6, 0.2 * v, 'highpass', 0.6);
          this.burst(this.vary(140, 0.1), 0.4, 0.3 * v, 'lowpass', 0.5);
        }
        return;
      case 'spider':
        if (kind === 'ambient') {
          this.burst(this.vary(2800, 0.2), 0.04, 0.1 * v, 'bandpass', 3);
          setTimeout(() => this.burst(this.vary(2500, 0.2), 0.04, 0.09 * v, 'bandpass', 3), 60);
        } else if (kind === 'hurt') {
          this.tone(this.vary(950, 0.1), 0.12, 0.14 * v, 'square', 1500);
        } else {
          this.tone(this.vary(1100, 0.1), 0.35, 0.16 * v, 'square', 380);
          this.burst(this.vary(2400, 0.15), 0.2, 0.1 * v, 'bandpass', 2);
        }
        return;
      case 'scorpion':
        if (kind === 'ambient') {
          this.tone(this.vary(2400, 0.1), 0.03, 0.1 * v, 'square');
          setTimeout(() => this.tone(this.vary(2200, 0.1), 0.03, 0.09 * v, 'square'), 50);
        } else if (kind === 'hurt') {
          this.tone(this.vary(2000, 0.1), 0.06, 0.14 * v, 'square', 1200);
        } else {
          this.tone(this.vary(1800, 0.1), 0.25, 0.14 * v, 'square', 500);
        }
        return;
      case 'beast':
        if (kind === 'ambient') {
          this.tone(this.vary(110, 0.08), 0.4, 0.16 * v, 'sawtooth', 80);
          this.burst(this.vary(180, 0.1), 0.35, 0.12 * v, 'lowpass', 0.9);
        } else if (kind === 'hurt') {
          this.tone(this.vary(170, 0.1), 0.18, 0.2 * v, 'sawtooth', 110);
          this.burst(this.vary(260, 0.1), 0.14, 0.14 * v, 'lowpass', 0.8);
        } else {
          this.tone(this.vary(130, 0.08), 0.6, 0.2 * v, 'sawtooth', 45);
          this.burst(this.vary(170, 0.1), 0.5, 0.16 * v, 'lowpass', 0.6);
        }
        return;
      case 'bird':
        if (kind === 'ambient') {
          this.tone(this.vary(2100, 0.12), 0.08, 0.1 * v, 'triangle', 2700);
          setTimeout(() => this.tone(this.vary(2300, 0.12), 0.08, 0.09 * v, 'triangle', 2900), 90);
        } else if (kind === 'hurt') {
          this.tone(this.vary(1700, 0.1), 0.1, 0.14 * v, 'triangle', 1200);
        } else {
          this.tone(this.vary(1900, 0.1), 0.3, 0.14 * v, 'triangle', 700);
        }
        return;
      default:
        if (kind === 'ambient') {
          this.burst(this.vary(500, 0.2), 0.08, 0.08 * v, 'bandpass', 1.5);
        } else if (kind === 'hurt') {
          this.burst(this.vary(320, 0.12), 0.12, 0.2 * v, 'lowpass', 0.8);
        } else {
          this.burst(this.vary(220, 0.12), 0.35, 0.2 * v, 'lowpass', 0.7);
          this.tone(this.vary(180, 0.1), 0.3, 0.1 * v, 'sine', 70);
        }
    }
  }

  /** 进食：两段咀嚼 */
  eat() {
    this.burst(this.vary(260, 0.1), 0.08, 0.22, 'lowpass', 1.2);
    setTimeout(() => this.burst(this.vary(210, 0.1), 0.08, 0.18, 'lowpass', 1.2), 160);
  }

  /** 投掷篮球：短促上扬的「咻」，与放置 / 进食明确区分 */
  throwBall() {
    this.burst(this.vary(560, 0.12), 0.16, 0.3, 'bandpass', 1.1);
    this.tone(this.vary(320, 0.08), 0.12, 0.12, 'triangle', 620);
  }

  /** 篮球落地弹跳：力度越大越沉、越响 */
  bounce(strength: number) {
    const s = Math.max(0, Math.min(1, strength / 24));
    this.burst(this.vary(200 + s * 260, 0.1), 0.1 + s * 0.06, 0.2 + s * 0.28, 'lowpass', 0.9);
    this.tone(this.vary(150 + s * 120, 0.08), 0.07, 0.08 + s * 0.06, 'sine');
  }

  /** 篮球拾取：清脆两连音 */
  pickup() {
    this.tone(this.vary(880, 0.04), 0.07, 0.14, 'square');
    setTimeout(() => this.tone(this.vary(1320, 0.04), 0.08, 0.12, 'square'), 80);
  }

  fuse() {
    this.burst(this.vary(3200, 0.06), 1.5, 0.16, 'highpass', 0.6);
  }

  explosion() {
    if (!this.ctx || !this.master || !this.enabled) return;
    this.burst(this.vary(180, 0.12), 0.7, 0.9, 'lowpass', 0.5);
    this.burst(this.vary(60, 0.1), 0.9, 0.8, 'lowpass', 0.4);
    this.tone(this.vary(110, 0.08), 0.6, 0.5, 'sine', 30);
  }

  /** 雷声：复用爆炸的低频轰鸣，叠一记高频裂帛 */
  thunder() {
    this.explosion();
    this.burst(this.vary(1800, 0.2), 0.25, 0.16, 'highpass', 0.8);
  }

  click(freq = 660) {
    this.tone(this.vary(freq, 0.05), 0.06, 0.12, 'square');
  }
}
