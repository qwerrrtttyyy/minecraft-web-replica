/**
 * D5 真机基准：35 秒固定场景，输出可复制的 JSON，供 `?bench=1` 与 `?perf=off` 做真机 A/B。
 *
 * 基准在引擎主循环之外独立运行一个 rAF 采样环，既不改变游戏逻辑，也不写存档。
 * 总时长 35 s：warmup(5s，不采样) → idle(5s，静止) → walk(20s，按住 W 前进) → look(5s，原地转视角)。
 *
 * 结果通过覆盖层 `<pre>` JSON 与「复制 JSON」按钮暴露，并挂到 `window.__mc.bench.result()`。
 */

import type { Engine } from '../core/engine';
import type { Input } from '../input/input';
import type { Player } from '../player/player';
import type { ChunkManager } from '../world/chunkManager';
import { type FrameSummary, type LongTaskSummary, summarizeFrames, summarizeLongTasks } from './benchStats';

export interface BenchDeps {
  engine: Engine;
  player: Player;
  input: Input;
  chunks: ChunkManager;
  scheduler: { stats(): unknown };
  version: string;
  seed: number;
  perfProfile: 'on' | 'off';
}

export interface BenchResult {
  seed: number;
  perfProfile: 'on' | 'off';
  version: string;
  userAgent: string;
  devicePixelRatio: number;
  innerWidth: number;
  innerHeight: number;
  basePixelRatio: number;
  /** 恒为 1：P2 起无运行时缩放，字段保留供基准脚本口径不变 */
  qualityScale: number;
  pixelRatio: number;
  phases: { warmup: FrameSummary; idle: FrameSummary; walk: FrameSummary; look: FrameSummary };
  longTasks: LongTaskSummary;
  chunks: {
    meshStats: NonNullable<ChunkManager['meshStats']>;
    meshApplyStats: NonNullable<ChunkManager['meshApplyStats']>;
  };
  scheduler: unknown;
}

export interface BenchController {
  start(): void;
  stop(): void;
  result(): BenchResult;
}

const PHASES = ['warmup', 'idle', 'walk', 'look'] as const;
const PHASE_SEC = { warmup: 5, idle: 5, walk: 20, look: 5 };
const TOTAL_SEC = 35;

const KEY_FORWARD = 'KeyW';

export function createBench(deps: BenchDeps): BenchController {
  const { engine, player, chunks, scheduler, version, seed, perfProfile } = deps;

  let raf = 0;
  let observer: PerformanceObserver | null = null;
  const longTasks: { duration: number }[] = [];
  let started = false;
  let startTime = 0;
  let lastTs = 0;
  let phase: (typeof PHASES)[number] = 'warmup';

  const samples: Record<string, number[]> = {
    warmup: [],
    idle: [],
    walk: [],
    look: [],
  };

  /** 相位名称由 elapsed 秒决定 */
  const currentPhase = (elapsedSec: number): (typeof PHASES)[number] => {
    if (elapsedSec < PHASE_SEC.warmup) return 'warmup';
    if (elapsedSec < PHASE_SEC.warmup + PHASE_SEC.idle) return 'idle';
    if (elapsedSec < PHASE_SEC.warmup + PHASE_SEC.idle + PHASE_SEC.walk) return 'walk';
    return 'look';
  };

  const pressForward = () => {
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: KEY_FORWARD, key: 'w' }));
    } catch {
      /* 无法合成按键时忽略，walk 阶段负载略低 */
    }
  };

  const releaseForward = () => {
    try {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: KEY_FORWARD, key: 'w' }));
    } catch {
      /* ignore */
    }
  };

  const loop = (ts: number) => {
    const now = performance.now();
    const elapsedSec = (now - startTime) / 1000;
    const next = currentPhase(elapsedSec);

    // 35 s 结束：停止并保留覆盖层
    if (elapsedSec >= TOTAL_SEC) {
      stop();
      return;
    }

    // 相位切换：首帧间隔不计入，切换时触发按键
    if (next !== phase) {
      phase = next;
      lastTs = ts;
      if (phase === 'walk') pressForward();
      else if (phase === 'look') releaseForward();
      raf = requestAnimationFrame(loop);
      return;
    }

    // 帧间隔 = 相邻 rAF 时间戳差；首帧（lastTs===0）不计入
    let dt = 0;
    if (lastTs !== 0) {
      dt = ts - lastTs;
      if (dt > 0 && dt < 2000) samples[phase].push(dt); // 剔除异常极大值
    }
    lastTs = ts;

    // look 阶段原地转视角（不依赖鼠标）
    if (phase === 'look') {
      player.yaw += 1.2 * (dt / 1000);
    }

    raf = requestAnimationFrame(loop);
  };

  function start(): void {
    if (started) return;
    started = true;
    startTime = performance.now();
    lastTs = 0;
    phase = 'warmup';

    if (typeof PerformanceObserver !== 'undefined') {
      try {
        observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.entryType === 'longtask') longTasks.push({ duration: e.duration });
          }
        });
        observer.observe({ entryTypes: ['longtask'] });
      } catch {
        observer = null; // 不支持时跳过
      }
    }

    raf = requestAnimationFrame(loop);
  }

  function stop(): void {
    started = false;
    cancelAnimationFrame(raf);
    raf = 0;
    observer?.disconnect();
    observer = null;
    releaseForward();
    // 基准结束后绘制结果覆盖层，供真机拍照 / 复制 JSON
    const res = result();
    if (res) createOverlay(res);
  }

  function result(): BenchResult {
    const summary = (name: string): FrameSummary => summarizeFrames(samples[name]);
    return {
      seed,
      perfProfile,
      version,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      devicePixelRatio: typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1,
      innerWidth: typeof innerWidth !== 'undefined' ? innerWidth : 0,
      innerHeight: typeof innerHeight !== 'undefined' ? innerHeight : 0,
      basePixelRatio: engine.basePixelRatio,
      qualityScale: 1, // 已无动态分辨率，恒定全分辨率
      pixelRatio: engine.renderer.getPixelRatio(),
      phases: {
        warmup: summary('warmup'),
        idle: summary('idle'),
        walk: summary('walk'),
        look: summary('look'),
      },
      longTasks: summarizeLongTasks(longTasks),
      chunks: {
        meshStats: chunks.meshStats,
        meshApplyStats: chunks.meshApplyStats,
      },
      scheduler: scheduler.stats(),
    };
  }

  /** 固定在左上角的结果覆盖层：JSON +「复制 JSON」按钮。 */
  function createOverlay(res: BenchResult): void {
    if (document.getElementById('mc-bench-overlay')) return;
    const box = document.createElement('div');
    box.id = 'mc-bench-overlay';
    box.style.position = 'fixed';
    box.style.top = '8px';
    box.style.left = '8px';
    box.style.zIndex = '99999';
    box.style.pointerEvents = 'auto';
    box.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
    box.style.fontSize = '11px';
    box.style.lineHeight = '1.4';
    box.style.color = '#e8e8e8';
    box.style.background = 'rgba(0, 0, 0, 0.75)';
    box.style.border = '1px solid #444';
    box.style.borderRadius = '6px';
    box.style.padding = '10px 12px';
    box.style.maxWidth = '420px';
    box.style.maxHeight = '80vh';
    box.style.overflow = 'auto';
    box.style.boxSizing = 'border-box';

    const pre = document.createElement('pre');
    pre.style.margin = '0 0 8px 0';
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.wordBreak = 'break-all';
    pre.textContent = JSON.stringify(res, null, 2);
    box.appendChild(pre);

    const btn = document.createElement('button');
    btn.textContent = '复制 JSON';
    btn.style.padding = '4px 10px';
    btn.style.fontSize = '11px';
    btn.style.cursor = 'pointer';
    btn.onclick = () => {
      const text = JSON.stringify(res, null, 2);
      if (typeof navigator.clipboard?.writeText === 'function') {
        navigator.clipboard.writeText(text).catch(() => selectText(pre));
      } else {
        selectText(pre);
      }
    };
    box.appendChild(btn);

    const hint = document.createElement('div');
    hint.style.marginTop = '6px';
    hint.style.fontSize = '10px';
    hint.style.color = '#888';
    hint.textContent = '35 s 基准结束；walk 阶段关注 p95、>33 ms / >50 ms 帧数、apply.peak 与驻留区块数。';
    box.appendChild(hint);

    document.body.appendChild(box);
  }

  /** 复制失败时兜底：全选 <pre> 文本。 */
  function selectText(el: HTMLElement): void {
    const sel = document.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  return { start, stop, result };
}
