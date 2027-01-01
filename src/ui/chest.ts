import type { TextureAtlas } from '../gfx/atlas';
import { CHEST_SLOTS, type ChestSlot } from '../player/chest';
import { itemDef } from '../player/survival';
import type { BlockRegistry } from '../world/blocks';
import { toggleLayer } from './transitions';

/**
 * 箱子储物界面：上半 27 格箱内槽位，下半背包材料列表。
 * 点背包物品 → 存入；点箱内槽位 → 整叠取回。逻辑经 ChestHost 回调落到 ChestStore。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export interface ChestHost {
  /** 当前箱子的 27 格槽位（无则给全空） */
  cell(): readonly (ChestSlot | null)[];
  /** 背包里可存入的材料（材料名与箱内槽位同口径：物品名 / 方块名） */
  getMaterials(): { material: string; count: number }[];
  /** 点背包物品：把该材料尽量存入箱子，返回是否移动了物品 */
  put(material: string): boolean;
  /** 点箱内槽位：整叠取回背包 */
  take(index: number): void;
  /** 用户关闭界面 */
  onClose(): void;
}

export class ChestPanel {
  readonly root: HTMLElement;
  /** 逻辑开合状态：与 DOM 显隐解耦（退场动画期间元素仍在屏幕上，但业务上已经关了） */
  private openFlag = false;
  private gridEl!: HTMLElement;
  private bagEl!: HTMLElement;
  private titleEl!: HTMLElement;
  private iconCache = new Map<string, string>();
  private bagSignature = '';

  constructor(
    private host: ChestHost,
    private atlas: TextureAtlas,
    private registry: BlockRegistry,
  ) {
    this.root = h('div', 'overlay crafting-overlay');
    const panel = h('div', 'mc-panel crafting-panel chest-panel');

    const head = h('div', 'crafting-head');
    this.titleEl = h('div', 'panel-title', '箱子');
    const close = h('button', 'mc-btn-small crafting-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.host.onClose();
    });
    head.append(this.titleEl, close);
    panel.appendChild(head);

    this.gridEl = h('div', 'chest-grid');
    panel.appendChild(this.gridEl);

    panel.appendChild(h('div', 'crafting-bag-title', '背包（点击存入，点击箱格取回）'));
    this.bagEl = h('div', 'crafting-bag chest-bag');
    panel.appendChild(this.bagEl);

    this.root.appendChild(panel);
    this.root.style.display = 'none';
  }

  get isOpen() {
    return this.openFlag;
  }

  show(title = '箱子') {
    this.titleEl.textContent = title;
    this.openFlag = true;
    toggleLayer(this.root, true);
    this.bagSignature = '';
    this.refresh();
  }

  hide() {
    this.openFlag = false;
    toggleLayer(this.root, false);
  }

  refresh() {
    if (!this.isOpen) return;
    this.renderGrid();
    this.renderBag();
  }

  private renderGrid() {
    this.gridEl.textContent = '';
    const slots = this.host.cell();
    for (let i = 0; i < CHEST_SLOTS; i++) {
      const slot = slots[i] ?? null;
      const el = h('div', `crafting-cell chest-slot${slot ? '' : ' empty'}`);
      if (slot) {
        const icon = h('div', 'crafting-icon') as HTMLDivElement;
        const url = this.iconUrl(slot.material);
        if (url) icon.style.backgroundImage = `url(${url})`;
        el.append(icon, h('div', 'crafting-count', String(slot.count)));
        el.title = `${this.labelOf(slot.material)} ×${slot.count}`;
      }
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.host.take(i);
        this.refresh();
      });
      this.gridEl.appendChild(el);
    }
  }

  private renderBag() {
    const materials = this.host.getMaterials();
    const sig = JSON.stringify(materials);
    if (sig === this.bagSignature) return;
    this.bagSignature = sig;
    this.bagEl.textContent = '';
    if (materials.length === 0) {
      this.bagEl.appendChild(h('div', 'crafting-bag-empty', '背包是空的'));
      return;
    }
    for (const { material, count } of materials) {
      const cell = h('div', 'crafting-bag-item chest-bag-item');
      const icon = h('div', 'crafting-icon') as HTMLDivElement;
      const url = this.iconUrl(material);
      if (url) icon.style.backgroundImage = `url(${url})`;
      cell.append(icon, h('div', 'crafting-count', String(count)));
      cell.title = this.labelOf(material);
      cell.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.host.put(material)) this.refresh();
      });
      this.bagEl.appendChild(cell);
    }
  }

  private labelOf(material: string): string {
    return itemDef(material)?.label ?? this.registry.byNameGet(material)?.label ?? material;
  }

  private iconUrl(material: string): string {
    if (this.iconCache.size > 512) this.iconCache.clear();
    const cached = this.iconCache.get(material);
    if (cached !== undefined) return cached;
    let url = '';
    const item = itemDef(material);
    if (item) url = this.atlas.itemIcon(item.tile, 48).toDataURL();
    else {
      const def = this.registry.byNameGet(material);
      if (def) url = this.atlas.icon(def, 48).toDataURL();
    }
    this.iconCache.set(material, url);
    return url;
  }
}
