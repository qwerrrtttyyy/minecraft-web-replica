/**
 * 界面转场编排（Screen Director）
 * ----------------------------------------------------------------------------
 * 统一管理「标题屏 → 创建世界 → 加载 → 游戏内」这条主流程上所有界面层的显隐动效。
 *
 * 设计约束：
 * - 动效全部走 Web Animations API（Element.animate），不新增 CSS 类名来驱动，
 *   避免与 styles.css / vanilla-ui.css / ui-polish.css 里的既有动画互相覆盖。
 * - 尊重系统「减少动效」偏好（prefers-reduced-motion）：开启时退化为立即切换。
 * - 每次显隐请求带一个世代号（epoch）：异步收尾只承认自己那一次请求，
 *   快速连点时后到的请求不会被先到的异步收尾覆盖（这是竞态的主要来源）。
 * - 退场动画结束后才写 display:none，动画期间元素仍占位，交叉淡入淡出成立。
 *
 * 本模块不碰任何游戏逻辑，只管「什么时候该看见什么」。
 */

/** 动效档位：不同层级用不同的位移与时长 */
export type MotionPreset = 'screen' | 'panel' | 'micro';

export interface MotionSpec {
  /** 退场时长（ms） */
  out: number;
  /** 入场时长（ms） */
  in: number;
  /** 位移距离（px） */
  shift: number;
  /** 缩放起点（1 表示不缩放） */
  scale: number;
}

/** 三档动效基线：屏幕级最明显，面板级克制，微交互最小 */
export const MOTION: Record<MotionPreset, MotionSpec> = {
  screen: { out: 170, in: 260, shift: 20, scale: 0.985 },
  panel: { out: 130, in: 200, shift: 10, scale: 0.98 },
  micro: { out: 80, in: 120, shift: 4, scale: 1 },
};

const EASE_OUT = 'cubic-bezier(0.16, 0.84, 0.44, 1)';
const EASE_IN = 'cubic-bezier(0.55, 0, 0.85, 0.35)';

/**
 * 动画收尾的兜底余量（ms）。
 * 动画时长之外再等这么久就无条件收尾——后台标签页 / 极低帧率下
 * 动画可能永远不「结束」，界面层与幕布都不能只挂在那个 promise 上。
 */
const FALLBACK_MARGIN = 400;

/** 系统级「减少动效」偏好：开启时所有转场退化为立即切换 */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** jsdom / 老浏览器没有 WAAPI：此时只做显隐，不做动画 */
function canAnimate(el: HTMLElement): boolean {
  return typeof el.animate === 'function';
}

/** 动画对象上的 finished 是 Promise；老实现可能没有，做一次防御 */
function finishedOf(anim: Animation): Promise<void> {
  const p = (anim as unknown as { finished?: Promise<void> }).finished;
  return p ?? Promise.resolve();
}

export class ScreenDirector {
  private readonly root: HTMLElement;
  /** 每个元素的最新请求序号 */
  private readonly epoch = new WeakMap<HTMLElement, number>();
  private counter = 0;
  /** 幕布元素：懒创建，跨转场复用 */
  private veil: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  private bump(el: HTMLElement): number {
    this.counter += 1;
    this.epoch.set(el, this.counter);
    return this.counter;
  }

  private isCurrent(el: HTMLElement, epoch: number): boolean {
    return this.epoch.get(el) === epoch;
  }

  /**
   * 显示一个界面层：立即可见，再做淡入 + 轻微上浮。
   * 立即可见是必须的——自动化用例按 getComputedStyle(display) 判定页面是否就绪。
   */
  show(el: HTMLElement, preset: MotionPreset = 'screen'): void {
    this.bump(el);
    el.style.display = '';
    if (prefersReducedMotion() || !canAnimate(el)) return;
    const { in: dur, shift, scale } = MOTION[preset];
    el.animate(
      [
        { opacity: 0, transform: `translateY(${shift}px) scale(${scale})` },
        { opacity: 1, transform: 'translateY(0px) scale(1)' },
      ],
      { duration: dur, easing: EASE_OUT, fill: 'none' },
    );
  }

  /**
   * 隐藏一个界面层：先播退场动画，结束后才写 display:none。
   * 动画期间元素仍可见，与另一层的入场构成交叉转场。
   */
  hide(el: HTMLElement, preset: MotionPreset = 'screen'): void {
    const epoch = this.bump(el);
    if (prefersReducedMotion() || !canAnimate(el)) {
      el.style.display = 'none';
      return;
    }
    const { out: dur, shift, scale } = MOTION[preset];
    const anim = el.animate(
      [
        { opacity: 1, transform: 'translateY(0px) scale(1)' },
        { opacity: 0, transform: `translateY(-${shift}px) scale(${scale})` },
      ],
      { duration: dur, easing: EASE_IN, fill: 'none' },
    );
    // 兜底：动画的 finished 依赖渲染循环推进——标签页切到后台时 rAF 停摆，
    // 动画永远不结束，界面层就会一直留在屏幕上（甚至再也关不掉）。
    // 因此除了等 finished，还挂一个定时器，到点无条件收尾。
    const fallback = setTimeout(() => {
      if (!this.isCurrent(el, epoch)) return;
      el.style.display = 'none';
      try {
        anim.cancel();
      } catch {
        /* 动画已结束 */
      }
    }, dur + FALLBACK_MARGIN);
    void finishedOf(anim)
      .then(() => {
        clearTimeout(fallback);
        // 期间又被 show() 了：不要把新状态覆盖掉
        if (this.isCurrent(el, epoch)) el.style.display = 'none';
      })
      .catch(() => {
        clearTimeout(fallback);
        /* 动画被取消（元素被复用）时忽略 */
      });
  }

  /**
   * 交叉切换两个界面层：退场与入场同时进行，视觉上是一层化开另一层。
   * from 为 null 表示纯入场；to 为 null 表示纯退场。
   */
  swap(from: HTMLElement | null, to: HTMLElement | null, preset: MotionPreset = 'screen'): void {
    if (from && from !== to) this.hide(from, preset);
    if (to && to !== from) this.show(to, preset);
  }

  /**
   * 单元素入场：淡入 + 轻微上浮。
   * 用 WAAPI 而不是 CSS 类：类名会被既有样式表覆盖，也不便与错峰延迟配合。
   */
  fadeIn(el: HTMLElement, preset: MotionPreset = 'micro', delayMs = 0): void {
    if (prefersReducedMotion() || !canAnimate(el)) return;
    const { in: dur, shift } = MOTION[preset];
    el.animate(
      [
        { opacity: 0, transform: `translateY(${shift}px)` },
        { opacity: 1, transform: 'translateY(0px)' },
      ],
      { duration: dur, delay: delayMs, easing: EASE_OUT, fill: 'none' },
    );
  }

  /**
   * 元素错峰入场：给一组元素依次播入场动画。
   * 用于「进入世界后 HUD 各部件依次就位」这类编排。
   */
  stagger(els: HTMLElement[], preset: MotionPreset = 'micro', stepMs = 70): void {
    els.forEach((el, i) => {
      this.fadeIn(el, preset, i * stepMs);
    });
  }

  /**
   * 幕布覆盖：幕布完全遮住画面时执行 mutate，然后揭幕。
   * 用于「离开世界 → 回到标题」这类需要彻底切断视觉连续性的切换。
   */
  cover(mutate: () => void, opts?: { color?: string; ms?: number }): void {
    const ms = opts?.ms ?? 260;
    if (prefersReducedMotion() || !canAnimate(this.root)) {
      mutate();
      return;
    }
    const veil = this.ensureVeil(opts?.color);
    const anim = veil.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: ms,
      easing: EASE_IN,
      fill: 'none',
    });
    // 与 hide() 同理：幕布盖住后的收尾不能只依赖动画结束，否则后台标签页里
    // 「回到标题」会卡在幕布后面，既回不去也看不见。
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      mutate();
      const out = veil.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: ms,
        easing: EASE_OUT,
        fill: 'none',
      });
      void finishedOf(out).catch(() => {
        veil.style.opacity = '0';
      });
    };
    const fallback = setTimeout(finish, ms + FALLBACK_MARGIN);
    void finishedOf(anim)
      .then(() => {
        clearTimeout(fallback);
        finish();
      })
      .catch(() => {
        clearTimeout(fallback);
        /* 取消时直接收尾，避免幕布残留挡住界面 */
        finish();
        veil.style.opacity = '0';
      });
  }

  /** 幕布元素：一次性创建并常驻，靠 opacity 控制显隐 */
  private ensureVeil(color?: string): HTMLElement {
    if (this.veil) return this.veil;
    const el = document.createElement('div');
    el.className = 'ux-veil';
    el.style.background = color ?? 'rgba(8, 8, 12, 0.92)';
    el.style.opacity = '0';
    this.root.appendChild(el);
    this.veil = el;
    return el;
  }
}
