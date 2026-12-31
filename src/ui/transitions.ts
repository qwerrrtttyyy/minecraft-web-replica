/**
 * 界面转场编排（Screen Director）
 * ----------------------------------------------------------------------------
 * 统一管理「标题屏 → 创建世界 → 加载 → 游戏内」这条主流程，以及各级覆盖面板
 * （暂停菜单 / 设置 / 关于 / 方块库 / 帮助 / 按键设置 / 导入导出 / 死亡）的显隐动效。
 *
 * 设计约束：
 * - 动效全部走 Web Animations API（Element.animate），不新增 CSS 类名来驱动，
 *   避免与 styles.css / vanilla-ui.css / ui-polish.css 里的既有动画互相覆盖。
 * - 尊重系统「减少动效」偏好（prefers-reduced-motion）：开启时退化为立即切换。
 * - 每次显隐请求带一个世代号（epoch）：异步收尾只承认自己那一次请求，
 *   快速连点时后到的请求不会被先到的异步收尾覆盖（这是竞态的主要来源）。
 * - 退场动画结束后才写 display:none，动画期间元素仍占位，交叉淡入淡出成立。
 * - 元素的「逻辑开合状态」由调用方维护，与 DOM 显隐解耦：
 *   退场动画期间元素还在屏幕上，但业务逻辑（Esc 优先级链 / 输入捕获 / 摄影准入）
 *   必须认为它已经关了，否则玩家会被一层看不见的遮罩卡住。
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
  /** 缩放终点（1 表示不缩放） */
  scale: number;
}

/**
 * 三档动效基线：
 * - screen 全屏层（标题 / 加载 / 创建世界）：入场从略大处落回原位。放大入场保证
 *   整层始终盖满视口——缩小入场会在边缘露出下层画面（一条可见的亮边），位移同理。
 * - panel 覆盖层（半透明遮罩 + 居中面板）：只做透明度变化。遮罩跟着缩放或位移同样
 *   会露边；面板自身的入场位移交给 .overlay .mc-panel 的既有 CSS 动画。
 * - micro 微交互（提示条 / 快捷栏部件）：位移最小。
 */
export const MOTION: Record<MotionPreset, MotionSpec> = {
  screen: { out: 170, in: 260, shift: 0, scale: 1.02 },
  panel: { out: 120, in: 160, shift: 0, scale: 1 },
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

/* -------------------------------------------------------------------------- *
 * 元素级状态：模块级共享，HUD 与独立面板组件（合成 / 箱子 / 熔炉 …）走同一套规则
 * -------------------------------------------------------------------------- */

/** 每个元素的最新请求序号 */
const epochs = new WeakMap<HTMLElement, number>();
/** 正在运行的动画：同一元素再次显隐时必须先取消，否则旧动画的 fill 会压住新状态 */
const running = new WeakMap<HTMLElement, Animation>();
/** 运行中动画的种类：用于识别「已经在退场」而不再重播一遍 */
const runningKind = new WeakMap<HTMLElement, 'in' | 'out'>();
let epochCounter = 0;

function bump(el: HTMLElement): number {
  epochCounter += 1;
  epochs.set(el, epochCounter);
  return epochCounter;
}

function isCurrent(el: HTMLElement, epoch: number): boolean {
  return epochs.get(el) === epoch;
}

/** 取消元素上正在跑的动画（连同它的 fill），让新状态接管 */
function cancelRunning(el: HTMLElement): void {
  const anim = running.get(el);
  if (!anim) return;
  running.delete(el);
  runningKind.delete(el);
  try {
    anim.cancel();
  } catch {
    /* 动画已结束 */
  }
}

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

/**
 * 显示一个界面层：立即可见，再做淡入。
 * 立即可见是必须的——自动化用例按 getComputedStyle(display) 判定页面是否就绪。
 */
export function showLayer(el: HTMLElement, preset: MotionPreset = 'screen'): void {
  bump(el);
  cancelRunning(el);
  el.style.display = '';
  if (prefersReducedMotion() || !canAnimate(el)) return;
  const { in: dur, shift, scale } = MOTION[preset];
  const anim = el.animate(
    [
      { opacity: 0, transform: `translateY(${shift}px) scale(${scale})` },
      { opacity: 1, transform: 'translateY(0px) scale(1)' },
    ],
    { duration: dur, easing: EASE_OUT, fill: 'none' },
  );
  running.set(el, anim);
  runningKind.set(el, 'in');
  // 入场动画同样不只挂在动画上：时间线停摆时（后台标签页 / 极低帧率），
  // 动画会停在第一帧——那就是 opacity 0，面板成了「看不见却照样挡点击」的遮罩。
  // 兜底定时器到点无条件收掉动画，元素回到基础样式（完全可见）。
  const fallback = setTimeout(() => {
    if (running.get(el) !== anim) return;
    cancelRunning(el);
  }, dur + FALLBACK_MARGIN);
  // 入场动画本身没有后续动作，但被下一次显隐取消时 finished 会拒绝——
  // 必须兜住，否则「显示 → 立刻关闭」这种连点会留下未处理的 Promise 拒绝。
  void finishedOf(anim)
    .then(() => {
      clearTimeout(fallback);
    })
    .catch(() => {
      clearTimeout(fallback);
      /* 被下一次显隐取消 */
    });
}

/**
 * 隐藏一个界面层：先播退场动画，结束后才写 display:none。
 * 动画期间元素仍可见，与另一层的入场构成交叉转场。
 */
export function hideLayer(el: HTMLElement, preset: MotionPreset = 'screen'): void {
  // 已经在退场中：不要打断当前这一场（重播会让画面闪一下），也不动世代号，
  // 否则正在进行的退场会失去收尾资格，元素永远关不掉。
  if (runningKind.get(el) === 'out') return;
  const epoch = bump(el);
  cancelRunning(el);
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
    // fill:forwards 让退场末帧保持住，直到 display:none 落定，
    // 否则动画结束的那一瞬间元素会闪回全不透明。
    { duration: dur, easing: EASE_IN, fill: 'forwards' },
  );
  running.set(el, anim);
  runningKind.set(el, 'out');
  // 兜底：动画的 finished 依赖渲染循环推进——标签页切到后台时 rAF 停摆，
  // 动画永远不结束，界面层就会一直留在屏幕上（甚至再也关不掉）。
  // 因此除了等 finished，还挂一个定时器，到点无条件收尾。
  const settle = () => {
    if (!isCurrent(el, epoch)) return;
    el.style.display = 'none';
    cancelRunning(el);
  };
  const fallback = setTimeout(settle, dur + FALLBACK_MARGIN);
  void finishedOf(anim)
    .then(() => {
      clearTimeout(fallback);
      settle();
    })
    .catch(() => {
      clearTimeout(fallback);
      /* 被 showLayer 取消：此时元素已被新状态接管，保持现状 */
    });
}

/**
 * 覆盖层面板的显隐：视觉淡入淡出，逻辑开合状态由调用方自己维护。
 *
 * 退场一开始就关掉指针命中——渐隐中的遮罩若仍可命中，玩家「关掉设置页后立刻
 * 点方块」会被这层看不见的遮罩吃掉，表现是第一次点击没有任何反应。
 */
export function toggleLayer(el: HTMLElement, open: boolean, preset: MotionPreset = 'panel'): void {
  if (open) {
    el.style.pointerEvents = '';
    showLayer(el, preset);
    return;
  }
  el.style.pointerEvents = 'none';
  hideLayer(el, preset);
}

export class ScreenDirector {
  private readonly root: HTMLElement;
  /** 幕布元素：懒创建，跨转场复用 */
  private veil: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  /** 显示一个界面层：立即可见，再做淡入 + 轻微上浮 */
  show(el: HTMLElement, preset: MotionPreset = 'screen'): void {
    showLayer(el, preset);
  }

  /** 隐藏一个界面层：先播退场动画，结束后才写 display:none */
  hide(el: HTMLElement, preset: MotionPreset = 'screen'): void {
    hideLayer(el, preset);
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
    // 与 hideLayer 同理：幕布盖住后的收尾不能只依赖动画结束，否则后台标签页里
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
