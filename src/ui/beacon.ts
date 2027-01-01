import {
  BEACON_MAX_LEVEL,
  BEACON_PRIMARY_EFFECTS,
  BEACON_SECONDARY_EFFECTS,
  type BeaconPrimary,
  type BeaconSecondary,
  type BeaconSelection,
  beaconRange,
} from '../world/beacon';

/**
 * 信标效果选择面板（P8-B）。
 *
 * 口径：第一效果五选一（急迫 / 迅捷 / 抗性 / 跳跃提升 / 力量），四级金字塔解锁
 * 第二效果「生命恢复」开关；点击立即生效并写入仓库（随存档持久化）。
 * 与附魔台 / 铁砧同属暂停态面板，由宿主 pauseForPanel/resume 管理。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export const BEACON_EFFECT_LABELS: Record<string, string> = {
  haste: '急迫 I',
  speed: '迅捷 I',
  resistance: '抗性 I',
  jumpBoost: '跳跃提升 I',
  strength: '力量 I',
  regeneration: '生命恢复 I',
};

/** 各效果的简要说明（面板副标题下方的小字提示） */
export const BEACON_EFFECT_HINTS: Record<string, string> = {
  haste: '挖掘耗时减半',
  speed: '移动速度 +30%',
  resistance: '受到伤害 -20%',
  jumpBoost: '跳得更高',
  strength: '近战伤害 +30%',
  regeneration: '每 2.5 秒回复 1 点生命',
};

export interface BeaconPanelHost {
  /** 当前金字塔层数 0~4（0 = 未激活） */
  level(): number;
  /** 信标是否处于激活状态（有金字塔且头顶净空） */
  active(): boolean;
  /** 该信标当前生效的选择 */
  selection(): BeaconSelection;
  /** 写入选择（宿主负责持久化与刷新增益） */
  apply(sel: BeaconSelection): void;
  close(): void;
}

export class BeaconPanel {
  readonly root: HTMLElement;
  private subEl: HTMLElement;
  private primaryEl: HTMLElement;
  private secondaryEl: HTMLElement;
  private hintEl: HTMLElement;

  constructor(private host: BeaconPanelHost) {
    this.root = h('div', 'overlay beacon-overlay');
    const panel = h('div', 'mc-panel beacon-panel');

    const head = h('div', 'beacon-head');
    const title = h('div', 'panel-title', '信标');
    const close = h('button', 'mc-btn-small beacon-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.close();
    });
    head.append(title, close);
    panel.appendChild(head);

    this.subEl = h('div', 'beacon-sub', '');
    panel.appendChild(this.subEl);

    panel.appendChild(h('div', 'beacon-section', '第一效果'));
    this.primaryEl = h('div', 'beacon-effects');
    panel.appendChild(this.primaryEl);

    panel.appendChild(h('div', 'beacon-section', '第二效果'));
    this.secondaryEl = h('div', 'beacon-effects');
    panel.appendChild(this.secondaryEl);

    this.hintEl = h('div', 'beacon-hint', '');
    panel.appendChild(this.hintEl);

    panel.appendChild(h('div', 'beacon-note', '选择立即生效并随存档保存；Esc 或 ✕ 关闭'));

    this.root.appendChild(panel);
    this.root.style.display = 'none';
  }

  get isOpen() {
    return this.root.style.display !== 'none';
  }

  show() {
    this.root.style.display = '';
    this.render();
  }

  hide() {
    this.root.style.display = 'none';
  }

  private render() {
    const level = this.host.level();
    const sel = this.host.selection();
    const active = this.host.active();
    this.subEl.textContent = `金字塔 ${level}/${BEACON_MAX_LEVEL} · 半径 ${beaconRange(level)} 格`;

    this.primaryEl.innerHTML = '';
    for (const id of BEACON_PRIMARY_EFFECTS) {
      const btn = h('button', 'beacon-effect', BEACON_EFFECT_LABELS[id]) as HTMLButtonElement;
      btn.title = BEACON_EFFECT_HINTS[id];
      if (!active) btn.disabled = true;
      if (sel.primary === id) btn.classList.add('active');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.host.apply({ primary: id, secondary: sel.secondary });
        this.render();
      });
      this.primaryEl.appendChild(btn);
    }

    this.secondaryEl.innerHTML = '';
    if (level >= BEACON_MAX_LEVEL) {
      for (const id of [...BEACON_SECONDARY_EFFECTS, null] as (BeaconSecondary | null)[]) {
        const label = id === null ? '无' : BEACON_EFFECT_LABELS[id];
        const btn = h('button', 'beacon-effect', label) as HTMLButtonElement;
        btn.title = id === null ? '不启用第二效果' : BEACON_EFFECT_HINTS[id];
        if (!active) btn.disabled = true;
        if ((sel.secondary ?? null) === id) btn.classList.add('active');
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.host.apply({ primary: sel.primary, secondary: id });
          this.render();
        });
        this.secondaryEl.appendChild(btn);
      }
    } else {
      const locked = h('div', 'beacon-locked', `需要 ${BEACON_MAX_LEVEL} 层金字塔解锁`);
      this.secondaryEl.appendChild(locked);
    }

    this.hintEl.textContent = !active
      ? '信标未激活：需要至少一层金字塔且头顶无实心遮挡'
      : (BEACON_EFFECT_HINTS[sel.primary as BeaconPrimary] ?? '');
  }
}
