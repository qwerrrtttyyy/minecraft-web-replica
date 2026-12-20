import { clamp } from '../core/types';

/**
 * 帧预算 governor：跨端动态分辨率的大脑。
 *
 * 输入每帧耗时，输出渲染分辨率倍率。与旧的「移动端 1.2s 阶梯」相比：
 * - 桌面 / 移动同一套逻辑，靠 startScale / minScale / targetFps 区分平台；
 * - 用 p75（近 N 帧）而不是瞬时 FPS，避免单帧抖动引发来回拉锯；
 * - 降档快、升档慢（先保流畅，再谈清晰度）；
 * - 探测屏幕实际刷新率，高刷屏不被按在 60，低刷档不被逼到 30。
 *
 * 默认 'coarse' 模式把倍率限制在固定五档：连续 0.05 微调在移动端会让画面
 * 持续「呼吸」，而且每个档位都要重配帧缓冲；离散档位只在真正跨档时重建。
 */
export interface QualityGovernorConfig {
  /** 目标帧率；effective = min(targetFps, displayHz, maxTargetFps) */
  targetFps: number;
  /** 允许降到的最低渲染分辨率倍率 */
  minScale: number;
  /** 起始 / 最高倍率（对应画质档位上限：high=1、balanced=0.85、power=0.7） */
  maxScale: number;
  /** 移动端 auto 模式的目标帧率上限；不设 = 不额外封顶 */
  maxTargetFps?: number;
  /** 'coarse'（默认）= 离散档位；'fine' = 旧 0.05 步长（?perf=off 对照） */
  stepMode?: 'coarse' | 'fine';
  /** 测试 / 基准：固定刷新率，跳过自动探测 */
  displayHzOverride?: number;
}

export interface QualityGovernorStats {
  scale: number;
  /** 近窗口帧耗时分位数 ms */
  p75: number;
  displayHz: number;
  effectiveTargetFps: number;
  stepMode: 'coarse' | 'fine';
}

/** 统计窗口帧数：足够覆盖一次瞬时卡顿，又不至于让调节过钝 */
const WINDOW = 96;
/** fine 模式降档冷却：连续超预算这么久才降（快速止损，但不被单帧带节奏） */
const DOWN_COOLDOWN_MS = 450;
/** fine 模式升档前的稳定时长：确认真的闲下来才回升清晰度 */
const UP_STABLE_MS = 2500;
/** fine 模式单次调节步长 */
const STEP = 0.05;
/** coarse 模式：降档更快、升档更慢，避免在档位之间来回跳 */
const COARSE_DOWN_COOLDOWN_MS = 300;
const COARSE_UP_STABLE_MS = 3000;
/** coarse 模式阈值：留更大死区，档位之间才有稳定停留 */
const COARSE_DOWN_RATIO = 1.35;
const COARSE_UP_RATIO = 0.8;
const FINE_DOWN_RATIO = 1.08;
const FINE_UP_RATIO = 0.92;
/** 粗调档位（从高到低）；实际使用时会按 [minScale, maxScale] 过滤 */
const COARSE_SCALES = [1, 0.85, 0.7, 0.55, 0.4] as const;

/**
 * 动态海洋表现档位（0=关闭/旧表现，0.5=精简，1=完整）。
 * 由 QualityGovernor 的 update/configure/reset 同步，水面 shader / 水下焦散雾对此读数：
 * - stepMode='fine'（?perf=off 的 A/B 对照）或分辨率倍率 ≤ 0.55 → 0，回退旧水面与旧雾；
 * - 倍率 ≥ 0.85 → 1；其余 0.5。
 * 模块级单例：主循环每帧都会 update，消费者只需读函数，不需要改 bootstrap 接线。
 */
let oceanQuality = 1;
export function oceanFxLevel(): number {
  return oceanQuality;
}
function syncOceanQuality(g: QualityGovernor): void {
  const s = g.scale;
  const fallback = g.stats().stepMode === 'fine' || s <= 0.55;
  oceanQuality = fallback ? 0 : s >= 0.85 ? 1 : 0.5;
}

export class QualityGovernor {
  private cfg: QualityGovernorConfig;
  /** 帧耗时环形缓冲：避免每帧 push/shift 搬运 96 个元素的数组 */
  private readonly samples = new Float64Array(WINDOW);
  private sampleHead = 0;
  private sampleCount = 0;
  /** 缓存的 p75：每 4 帧才重算一次（逐帧排序 96 个样本纯属浪费） */
  private p75Cache = 0;
  private p75Age = 0;
  private startScale: number;
  /** coarse 模式档位表（降序）与当前索引；fine 模式为空 / 不用 */
  private ladder: number[] = [];
  private ladderIndex = 0;
  /** 累计超预算时间 / 稳定低于预算时间 */
  private overMs = 0;
  private underMs = 0;
  /** 实测刷新率（0 = 尚未测出，按 60 处理） */
  private displayHz = 0;
  /** 帧间隔环形缓冲，用于估计刷新率 */
  private readonly intervals = new Float64Array(60);
  private intervalHead = 0;
  private intervalCount = 0;

  constructor(cfg: QualityGovernorConfig) {
    this.cfg = cfg;
    this.startScale = clamp(cfg.maxScale, cfg.minScale, 1);
    this.rebuildLadder();
    this.clearSamples();
    syncOceanQuality(this);
  }

  private get stepMode(): 'coarse' | 'fine' {
    return this.cfg.stepMode ?? 'coarse';
  }

  /** 重新配置（设置变更 / 画质档位切换时调用） */
  configure(cfg: Partial<QualityGovernorConfig>): void {
    Object.assign(this.cfg, cfg);
    this.startScale = clamp(this.startScale, this.cfg.minScale, Math.min(1, this.cfg.maxScale));
    this.rebuildLadder();
    syncOceanQuality(this);
  }

  /** 回到上限并清空统计（切回 auto 档时调用，避免沿用上一档的残余倍率） */
  reset(): void {
    this.startScale = clamp(this.cfg.maxScale, this.cfg.minScale, 1);
    if (this.stepMode === 'coarse') this.snapToLadder();
    this.clearSamples();
    this.overMs = 0;
    this.underMs = 0;
    syncOceanQuality(this);
  }

  /**
   * 每帧喂入本帧墙钟耗时 ms，返回新的渲染分辨率倍率。
   * dtMs 为引擎帧间隔（含 vsync 等待），即用户真实感知的一帧。
   */
  update(dtMs: number): number {
    this.pushSample(dtMs);
    this.pushInterval(dtMs);

    // 样本不足时 p75 没有意义：不累计升降档计时，否则慢帧会在「预热期」
    // 偷偷攒满冷却，刚拿到第一个有效分位数就立刻降档。
    if (this.sampleCount < 8) {
      syncOceanQuality(this);
      return this.startScale;
    }

    const coarse = this.stepMode === 'coarse';
    const budgetMs = 1000 / this.effectiveTargetFps();
    // 阈值留余量：贴着预算跑迟早会被 vsync 抖动打穿
    const wantDown = budgetMs * (coarse ? COARSE_DOWN_RATIO : FINE_DOWN_RATIO);
    const wantUp = budgetMs * (coarse ? COARSE_UP_RATIO : FINE_UP_RATIO);
    const downCooldown = coarse ? COARSE_DOWN_COOLDOWN_MS : DOWN_COOLDOWN_MS;
    const upStable = coarse ? COARSE_UP_STABLE_MS : UP_STABLE_MS;
    const p75 = this.percentile(0.75);

    if (p75 > wantDown) {
      this.overMs += dtMs;
      this.underMs = 0;
      if (this.overMs >= downCooldown) {
        if (this.canStepDown()) {
          this.stepDown();
          this.overMs = 0;
          this.clearSamples(); // 调完清零窗口，下一段重新评估
        } else {
          this.overMs = downCooldown;
        }
      }
    } else if (p75 < wantUp) {
      this.underMs += dtMs;
      this.overMs = 0;
      if (this.underMs >= upStable) {
        if (this.canStepUp()) {
          this.stepUp();
          this.underMs = 0;
          this.clearSamples();
        } else {
          this.underMs = upStable;
        }
      }
    } else {
      // 死区：既不升也不降，计时保持但不清零（迟到的好状态仍算数）
      this.overMs = Math.min(this.overMs + dtMs, downCooldown);
      this.underMs = Math.min(this.underMs + dtMs, upStable);
    }
    syncOceanQuality(this);
    return this.startScale;
  }

  get scale(): number {
    return this.startScale;
  }

  stats(): QualityGovernorStats {
    return {
      scale: this.startScale,
      p75: this.percentile(0.75),
      displayHz: this.displayHz,
      effectiveTargetFps: this.effectiveTargetFps(),
      stepMode: this.stepMode,
    };
  }

  /** 目标帧率 = min(设置值, 屏幕实测刷新率, 平台上限)，下限 24 */
  effectiveTargetFps(): number {
    const hz = this.cfg.displayHzOverride ?? (this.displayHz > 0 ? this.displayHz : 60);
    return Math.max(24, Math.min(this.cfg.targetFps, Math.round(hz), this.cfg.maxTargetFps ?? 240));
  }

  /** 按 maxScale / minScale 重建粗调档位表，并把当前倍率钳到最近档 */
  private rebuildLadder(): void {
    if (this.stepMode !== 'coarse') {
      this.ladder = [];
      return;
    }
    const lo = this.cfg.minScale;
    const hi = Math.min(1, Math.max(lo, this.cfg.maxScale));
    const values = [hi, ...COARSE_SCALES, lo].filter((s) => s >= lo - 1e-6 && s <= hi + 1e-6);
    values.sort((a, b) => b - a);
    const ladder: number[] = [];
    for (const s of values) {
      if (ladder.length === 0 || ladder[ladder.length - 1] - s > 1e-6) ladder.push(s);
    }
    this.ladder = ladder;
    this.snapToLadder();
  }

  private snapToLadder(): void {
    if (this.ladder.length === 0) return;
    let best = 0;
    for (let i = 1; i < this.ladder.length; i++) {
      if (Math.abs(this.ladder[i] - this.startScale) < Math.abs(this.ladder[best] - this.startScale)) best = i;
    }
    this.ladderIndex = best;
    this.startScale = this.ladder[best];
  }

  private canStepDown(): boolean {
    return this.stepMode === 'coarse'
      ? this.ladderIndex < this.ladder.length - 1
      : this.startScale > this.cfg.minScale + 1e-6;
  }

  private canStepUp(): boolean {
    return this.stepMode === 'coarse' ? this.ladderIndex > 0 : this.startScale < this.cfg.maxScale - 1e-6;
  }

  private stepDown(): void {
    if (this.stepMode === 'coarse') {
      this.ladderIndex = Math.min(this.ladder.length - 1, this.ladderIndex + 1);
      this.startScale = this.ladder[this.ladderIndex];
    } else {
      this.startScale = Math.max(this.cfg.minScale, this.startScale - STEP);
    }
  }

  private stepUp(): void {
    if (this.stepMode === 'coarse') {
      this.ladderIndex = Math.max(0, this.ladderIndex - 1);
      this.startScale = this.ladder[this.ladderIndex];
    } else {
      this.startScale = Math.min(this.cfg.maxScale, this.startScale + STEP);
    }
  }

  private clearSamples(): void {
    this.sampleHead = 0;
    this.sampleCount = 0;
    this.p75Cache = 0;
    this.p75Age = 0;
  }

  private pushSample(dtMs: number): void {
    this.samples[this.sampleHead] = dtMs;
    this.sampleHead = (this.sampleHead + 1) % WINDOW;
    if (this.sampleCount < WINDOW) this.sampleCount++;
    if (this.p75Age > 0) this.p75Age--;
  }

  /**
   * 估计屏幕刷新率：取最近 60 帧间隔的 **p10**，而不是中位数。
   * 原因：帧受负载拖慢时中位数会跟着变大（例如 60Hz 屏跑出 25ms 帧会被误判成
   * 40Hz），而 vsync 下单帧不可能快于刷新周期，p10 是「最快的那批帧」的周期，
   * 更接近真实刷新率；无 vsync 场景下也只会偏乐观（目标更严），不会反向放水。
   */
  private pushInterval(dtMs: number): void {
    if (!(dtMs > 1)) return;
    this.intervals[this.intervalHead] = dtMs;
    this.intervalHead = (this.intervalHead + 1) % 60;
    if (this.intervalCount < 60) this.intervalCount++;
    // 刷新率估计不需要每帧重算：攒满 60 帧后每 15 帧复查一次即可
    if (this.intervalCount < 60 || this.intervalHead % 15 !== 0) return;
    const sorted = Array.from(this.intervals).sort((x, y) => x - y);
    const p10 = sorted[Math.max(0, Math.floor(sorted.length * 0.1))];
    const hz = Math.round(1000 / p10);
    if (hz >= 24 && hz <= 240) this.displayHz = hz;
  }

  /**
   * p75：优先返回 4 帧内算好的缓存值。
   * 决策只需要「最近几十毫秒的趋势」，每帧重排 96 个样本没有额外信息量；
   * 缓存把这项开销从 ~96 log 96 次比较/帧降到每 4 帧一次。
   */
  private percentile(q: number): number {
    if (this.p75Age > 0) return this.p75Cache;
    const n = this.sampleCount;
    if (n < 8) return 0; // 样本不足不参与判定
    const sorted = Array.from({ length: n }, (_, i) => this.samples[i]).sort((a, b) => a - b);
    this.p75Cache = sorted[Math.min(n - 1, Math.floor(n * q))];
    this.p75Age = 4;
    return this.p75Cache;
  }
}
