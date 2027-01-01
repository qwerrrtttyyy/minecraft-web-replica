import type { TextureAtlas } from '../gfx/atlas';
import { type EnchantMap, type EnchantmentId, type EnchantOption, romanLevel } from '../player/enchanting';
import { equipmentDef } from '../player/equipment';
import { itemDef } from '../player/survival';

/**
 * 附魔台界面：台上物品 + 三选一选项（等级 / 青金石门槛）+ 背包。
 * 与熔炉 / 合成同风格（mc-panel overlay），逻辑全部经 EnchantingHost 落到
 * src/player/enchanting.ts，面板本身不持有业务状态。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

/** 面板内展示用的装备视图 */
export interface PanelItem {
  key: string;
  id: string;
  label: string;
  tile: string;
  durability: number;
  maxDurability: number;
  enchants: EnchantMap;
}

export interface EnchantingHost {
  /** 三个槽位的选项（不可附魔 / 未放物品时为 null） */
  options(): (EnchantOption | null)[];
  item(): PanelItem | null;
  lapis(): number;
  level(): number;
  /** 背包里可附魔的装备列表（面板不直读生存状态） */
  bag(): { material: string; count: number }[];
  /** 从背包把一件装备放上附魔台；返回是否成功 */
  putItem(key: string): boolean;
  takeItem(): void;
  /** 换一批：确定性计数 +1 */
  reroll(): void;
  apply(slot: number): 'ok' | 'no-lapis' | 'no-level' | 'empty';
  onClose(): void;
}

export class EnchantingPanel {
  readonly root: HTMLElement;
  private itemEl!: HTMLElement;
  private optionsEl!: HTMLElement;
  private bagEl!: HTMLElement;
  private metaEl!: HTMLElement;
  private rerollEl!: HTMLButtonElement;
  private iconCache = new Map<string, string>();
  private bagSignature = '';

  constructor(
    private host: EnchantingHost,
    private atlas: TextureAtlas,
  ) {
    this.root = h('div', 'overlay crafting-overlay');
    const panel = h('div', 'mc-panel crafting-panel enchant-panel');

    const head = h('div', 'crafting-head');
    head.append(h('div', 'panel-title', '附魔台'));
    const close = h('button', 'mc-btn-small crafting-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.onClose();
    });
    head.append(close);
    panel.appendChild(head);

    const body = h('div', 'enchant-body');
    this.itemEl = h('div', 'crafting-cell enchant-item');
    this.itemEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.takeItem();
      this.refresh();
    });
    body.appendChild(this.itemEl);
    this.optionsEl = h('div', 'enchant-options');
    body.appendChild(this.optionsEl);
    panel.appendChild(body);

    this.metaEl = h('div', 'enchant-meta');
    panel.appendChild(this.metaEl);

    const actions = h('div', 'enchant-actions');
    this.rerollEl = h('button', 'mc-btn enchant-reroll', '换一批') as HTMLButtonElement;
    this.rerollEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.reroll();
      this.refresh();
    });
    actions.appendChild(this.rerollEl);
    panel.appendChild(actions);

    panel.appendChild(h('div', 'crafting-bag-title', '背包'));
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
    const item = this.host.item();
    this.renderItem(item);
    this.renderOptions(item);
    this.rerollEl.disabled = !item;
    this.metaEl.textContent = item
      ? `背包青金石：${this.host.lapis()}　当前等级：${this.host.level()}`
      : `需要可附魔的装备（剑 / 工具 / 盔甲 / 弓）`;
    this.renderBag();
  }

  private renderItem(item: PanelItem | null) {
    this.itemEl.textContent = '';
    this.itemEl.classList.toggle('enchant-item-empty', !item);
    if (!item) {
      this.itemEl.append(h('div', 'enchant-item-hint', '点击背包装备\n放上附魔台'));
      return;
    }
    const icon = this.icon(item.tile);
    this.itemEl.append(icon, this.durabilityBadge(item));
    const tip = [`${item.label}`];
    for (const [id, lvl] of Object.entries(item.enchants) as [EnchantmentId, number][]) {
      if (lvl > 0) tip.push(`${enchantLabel(id)} ${romanLevel(lvl)}`);
    }
    this.itemEl.title = tip.join('\n');
  }

  private renderOptions(item: PanelItem | null) {
    this.optionsEl.textContent = '';
    const opts = item ? this.host.options() : [];
    for (let slot = 0; slot < 3; slot++) {
      const opt = opts[slot];
      const btn = h('button', 'enchant-option') as HTMLButtonElement;
      btn.disabled = !opt || this.host.lapis() < (opt?.lapis ?? 0) || this.host.level() < (opt?.costLevel ?? 0);
      if (!opt) {
        btn.textContent = '—';
      } else {
        btn.innerHTML =
          `<span class="enchant-option-name">${enchantLabel(opt.enchant)} ${romanLevel(opt.level)}</span>` +
          `<span class="enchant-option-cost">${opt.costLevel} 级 · ${opt.lapis} 青金石</span>`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.host.apply(slot);
          this.refresh();
        });
      }
      this.optionsEl.appendChild(btn);
    }
  }

  private renderBag() {
    // 签名未变则跳过整格重建（主循环每帧都会调 refresh）
    const bag = this.host.bag();
    const sig = JSON.stringify(bag);
    if (sig === this.bagSignature) return;
    this.bagSignature = sig;
    this.bagEl.textContent = '';
    for (const { material, count } of bag) {
      const def = equipmentDef(material);
      if (!def) continue;
      const cell = h('div', 'crafting-bag-item');
      cell.append(this.icon(def.tile), h('div', 'crafting-count', String(count)));
      cell.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.host.putItem(`i:${material}`)) this.refresh();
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

  private durabilityBadge(item: PanelItem): HTMLElement {
    const ratio = Math.max(0, item.durability / item.maxDurability);
    const badge = h('div', 'enchant-durability');
    const fill = h('div', 'enchant-durability-fill');
    fill.style.width = `${(ratio * 100).toFixed(1)}%`;
    fill.style.background = ratio > 0.4 ? '#7ec46a' : ratio > 0.15 ? '#d8b74a' : '#c8564a';
    badge.appendChild(fill);
    return badge;
  }
}

const LABELS: Record<EnchantmentId, string> = {
  sharpness: '锋利',
  efficiency: '效率',
  protection: '保护',
  unbreaking: '耐久',
  sweeping_edge: '横扫之刃',
  power: '力量',
};

function enchantLabel(id: EnchantmentId): string {
  return LABELS[id] ?? id;
}
