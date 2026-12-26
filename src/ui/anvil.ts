import type { TextureAtlas } from '../gfx/atlas';
import { type AnvilPlan, type EnchantMap, type EnchantmentId, romanLevel } from '../player/enchanting';
import { equipmentDef } from '../player/equipment';
import { itemDef } from '../player/survival';
import type { PanelItem } from './enchanting';

/**
 * 铁砧界面：目标 + 材料两槽 → 结果预览（耐久 / 附魔 / 经验成本），点结果执行。
 * 逻辑全部经 AnvilHost 落到 src/player/enchanting.ts 的 anvilPlan，面板不持状态。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export type AnvilApplyResult = 'ok' | 'none' | 'no-level' | 'too-expensive';

export interface AnvilHost {
  target(): PanelItem | null;
  sacrifice(): PanelItem | null;
  /** 当前组合的结算预览；无效组合返回 kind 'none' */
  plan(): AnvilPlan | null;
  bag(): { material: string; count: number }[];
  /** 放入空槽：目标优先，其次材料位 */
  put(key: string): boolean;
  takeTarget(): void;
  takeSacrifice(): void;
  apply(): AnvilApplyResult;
  onClose(): void;
}

const LABELS: Record<EnchantmentId, string> = {
  sharpness: '锋利',
  efficiency: '效率',
  protection: '保护',
  unbreaking: '耐久',
  sweeping_edge: '横扫之刃',
  power: '力量',
};

function enchantText(map: EnchantMap): string {
  const parts = (Object.entries(map) as [EnchantmentId, number][])
    .filter(([, lvl]) => lvl > 0)
    .map(([id, lvl]) => `${LABELS[id] ?? id} ${romanLevel(lvl)}`);
  return parts.length ? parts.join('　') : '无附魔';
}

export class AnvilPanel {
  readonly root: HTMLElement;
  private targetEl!: HTMLElement;
  private sacEl!: HTMLElement;
  private resultEl!: HTMLElement;
  private costEl!: HTMLElement;
  private bagEl!: HTMLElement;
  private iconCache = new Map<string, string>();
  private bagSignature = '';

  constructor(
    private host: AnvilHost,
    private atlas: TextureAtlas,
  ) {
    this.root = h('div', 'overlay crafting-overlay');
    const panel = h('div', 'mc-panel crafting-panel anvil-panel');

    const head = h('div', 'crafting-head');
    head.append(h('div', 'panel-title', '铁砧'));
    const close = h('button', 'mc-btn-small crafting-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.onClose();
    });
    head.append(close);
    panel.appendChild(head);

    const body = h('div', 'anvil-body');
    this.targetEl = this.slot('anvil-target', () => this.host.takeTarget());
    const plus = h('div', 'anvil-plus', '+');
    this.sacEl = this.slot('anvil-sac', () => this.host.takeSacrifice());
    const arrow = h('div', 'anvil-arrow', '→');
    this.resultEl = h('div', 'crafting-cell anvil-result');
    this.resultEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.apply();
      this.refresh();
    });
    body.append(this.targetEl, plus, this.sacEl, arrow, this.resultEl);
    panel.appendChild(body);

    this.costEl = h('div', 'anvil-cost');
    panel.appendChild(this.costEl);

    panel.appendChild(h('div', 'crafting-bag-title', '背包（点击放入）'));
    this.bagEl = h('div', 'crafting-bag');
    panel.appendChild(this.bagEl);

    this.root.appendChild(panel);
    this.root.style.display = 'none';
  }

  get isOpen() {
    return this.root.style.display !== 'none';
  }

  show() {
    this.root.style.display = '';
    this.refresh();
  }

  hide() {
    this.root.style.display = 'none';
  }

  refresh() {
    if (!this.isOpen) return;
    this.renderSlot(this.targetEl, this.host.target());
    this.renderSlot(this.sacEl, this.host.sacrifice());
    this.renderResult();
    this.renderBag();
  }

  private slot(cls: string, onClick: () => void): HTMLElement {
    const el = h('div', `crafting-cell anvil-slot ${cls}`);
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
      this.refresh();
    });
    return el;
  }

  private renderSlot(el: HTMLElement, item: PanelItem | null) {
    el.textContent = '';
    el.classList.toggle('anvil-slot-empty', !item);
    if (!item) return;
    el.append(this.icon(item.tile), this.badge(item));
    el.title = `${item.label}\n耐久 ${item.durability}/${item.maxDurability}\n${enchantText(item.enchants)}`;
  }

  private renderResult() {
    const plan = this.host.plan();
    const target = this.host.target();
    this.resultEl.textContent = '';
    this.costEl.textContent = '';
    this.resultEl.classList.toggle('anvil-result-disabled', !plan || plan.kind === 'none' || plan.tooExpensive);
    if (!target) {
      this.resultEl.append(h('div', 'anvil-hint', '放入装备'));
      return;
    }
    if (!plan || plan.kind === 'none') {
      this.resultEl.append(h('div', 'anvil-hint', '材料不匹配'));
      this.costEl.textContent = '右侧需要同名装备或对应修理材料';
      return;
    }
    const def = equipmentDef(plan.outputId);
    const resultItem: PanelItem = {
      key: 'result',
      id: plan.outputId,
      label: def?.label ?? plan.outputId,
      tile: def?.tile ?? plan.outputId,
      durability: plan.durability,
      maxDurability: def?.durability ?? plan.durability,
      enchants: plan.enchants,
    };
    this.renderSlot(this.resultEl, resultItem);
    this.costEl.textContent = plan.tooExpensive
      ? `过于昂贵（${plan.xpCost} 级 > 39）`
      : `消耗 ${plan.xpCost} 级经验（含重复使用惩罚）`;
  }

  private renderBag() {
    const bag = this.host.bag();
    const sig = JSON.stringify(bag);
    if (sig === this.bagSignature) return;
    this.bagSignature = sig;
    this.bagEl.textContent = '';
    for (const { material, count } of bag) {
      const cell = h('div', 'crafting-bag-item');
      const item = itemDef(material);
      if (!item) continue;
      cell.append(this.icon(item.tile), h('div', 'crafting-count', String(count)));
      cell.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.host.put(`i:${material}`)) this.refresh();
      });
      this.bagEl.appendChild(cell);
    }
  }

  private icon(tile: string): HTMLElement {
    const icon = h('div', 'crafting-icon');
    let url = this.iconCache.get(tile);
    if (url === undefined) {
      const item = itemDef(tile);
      url = item ? this.atlas.itemIcon(item.tile, 48).toDataURL() : '';
      if (this.iconCache.size > 512) this.iconCache.clear();
      this.iconCache.set(tile, url);
    }
    if (url) icon.style.backgroundImage = `url(${url})`;
    return icon;
  }

  private badge(item: PanelItem): HTMLElement {
    const ratio = Math.max(0, item.durability / item.maxDurability);
    const badge = h('div', 'anvil-durability');
    const fill = h('div', 'anvil-durability-fill');
    fill.style.width = `${(ratio * 100).toFixed(1)}%`;
    fill.style.background = ratio > 0.4 ? '#7ec46a' : ratio > 0.15 ? '#d8b74a' : '#c8564a';
    badge.appendChild(fill);
    return badge;
  }
}
