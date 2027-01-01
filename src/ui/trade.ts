import type { ResolvedOffer } from '../core/village';
import { professionDef } from '../core/village';
import type { TextureAtlas } from '../gfx/atlas';
import type { MaterialId } from '../player/crafting';
import type { BlockRegistry } from '../world/blocks';
import type { CraftingHost } from './crafting';
import { materialIcon, materialLabel } from './materialView';
import { toggleLayer } from './transitions';

/**
 * 交易面板（1.6.3-alpha.1「村民与流浪商人」）。
 *
 * 报价本身是纯数据（core/village.ts 确定性抽取 + 价格浮动），面板只负责
 * 「显示 + 结算」：点一条报价即结算一次，背包区实时反映剩余材料。
 *
 * 与合成 / 营火面板一样不直接碰 SurvivalState：取放走 CraftingHost。
 * 结算失败时必须把已取走的材料如数退回，绝不吞玩家物品。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

/** 交易对象种类：决定标题与报价表来源 */
export type TradeKind = 'villager' | 'trader';

/** 一次成交的事件载荷（与 GameEvents 的 trade:deal 同形） */
export interface TradeDealPayload {
  entityId: number;
  kind: TradeKind;
  offerId: string;
  give: { mat: string; count: number };
  get: { mat: string; count: number };
}

/** 结算结果：失败时给原因，便于提示文案与测试断言 */
export type TradeResult =
  | { ok: true; give: { mat: string; count: number }; get: { mat: string; count: number } }
  | { ok: false; reason: 'unaffordable' | 'rejected' | 'full' };

/** 结算只需要宿主的取放能力（测试里可用极简假宿主） */
export type TradeHost = Pick<CraftingHost, 'getMaterials' | 'take' | 'giveBack' | 'produce' | 'canProduce'>;

/**
 * 结算一条报价：先确认付得起（不预扣），再逐个 take，最后 produce。
 * take 中途失败（背包被并发改动等）时把已取走的如数 giveBack。
 * canProduce 返回 false（背包已满）时一物不取。
 */
export function settleTrade(host: TradeHost, resolved: ResolvedOffer): TradeResult {
  const { give, get } = resolved.offer;
  const cost = resolved.cost;
  if (host.canProduce && !host.canProduce(get.mat)) return { ok: false, reason: 'rejected' };
  const have = host.getMaterials().find((m) => m.material === give.mat)?.count ?? 0;
  if (have < cost) return { ok: false, reason: 'unaffordable' };
  let taken = 0;
  while (taken < cost && host.take(give.mat)) taken++;
  if (taken < cost) {
    for (let i = 0; i < taken; i++) host.giveBack(give.mat);
    return { ok: false, reason: 'unaffordable' };
  }
  // 产出被拒（堆叠上限截断等）：把已取走的如数退回，绝不吞玩家材料
  if (!host.produce(get.mat, get.count)) {
    for (let i = 0; i < taken; i++) host.giveBack(give.mat);
    return { ok: false, reason: 'full' };
  }
  return { ok: true, give: { mat: give.mat, count: cost }, get: { mat: get.mat, count: get.count } };
}

/** 报价分组（按玩家视角）：出售换绿宝石 / 购买花绿宝石 / 以物易物 */
const TRADE_GROUPS = [
  { id: 'sell', title: '出售（换绿宝石）' },
  { id: 'buy', title: '购买（花绿宝石）' },
  { id: 'barter', title: '以物易物' },
] as const;
type TradeGroupId = (typeof TRADE_GROUPS)[number]['id'];

const EMERALD = 'item:emerald';

/** 报价所属分组：玩家拿到绿宝石 = 出售；付绿宝石 = 购买；两边都不是 = 以物易物 */
export function tradeGroupOf(offer: { give: { mat: string }; get: { mat: string } }): TradeGroupId {
  if (offer.get.mat === EMERALD) return 'sell';
  if (offer.give.mat === EMERALD) return 'buy';
  return 'barter';
}

export class TradePanel {
  readonly root: HTMLElement;
  /** 逻辑开合状态：与 DOM 显隐解耦（退场动画期间元素仍在屏幕上，但业务上已经关了） */
  private openFlag = false;
  private titleEl!: HTMLElement;
  private badgeEl!: HTMLImageElement;
  private listEl!: HTMLElement;
  private hintEl!: HTMLElement;
  private bagEl!: HTMLElement;

  private offers: ResolvedOffer[] = [];
  private entityId = 0;
  private kind: TradeKind = 'villager';
  private hint = '';
  private iconCache = new Map<string, string>();

  constructor(
    private host: CraftingHost,
    private atlas: TextureAtlas,
    private registry: BlockRegistry,
    private onClose: () => void,
    private onDeal: (payload: TradeDealPayload) => void,
  ) {
    this.root = h('div', 'overlay trade-overlay');
    const panel = h('div', 'mc-panel trade-panel');

    const head = h('div', 'crafting-head');
    this.badgeEl = h('img') as HTMLImageElement;
    this.badgeEl.className = 'trade-badge';
    this.badgeEl.draggable = false;
    this.badgeEl.alt = '';
    this.badgeEl.style.display = 'none';
    this.titleEl = h('div', 'panel-title', '村民');
    const close = h('button', 'mc-btn-small crafting-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });
    head.append(this.badgeEl, this.titleEl, close);
    panel.appendChild(head);

    this.listEl = h('div', 'trade-list');
    panel.appendChild(this.listEl);

    this.hintEl = h('div', 'trade-hint', '');
    panel.appendChild(this.hintEl);

    panel.appendChild(h('div', 'crafting-bag-title', '背包'));
    this.bagEl = h('div', 'crafting-bag');
    panel.appendChild(this.bagEl);

    panel.appendChild(h('div', 'cooking-note', '交易中无法移动，Esc 关闭'));

    this.root.appendChild(panel);
    this.root.style.display = 'none';
  }

  get isOpen() {
    return this.openFlag;
  }

  /** 当前交易对象的实体 id（关闭事件载荷用） */
  get targetId() {
    return this.entityId;
  }

  /** 当前交易对象种类 */
  get targetKind() {
    return this.kind;
  }

  show(entityId: number, kind: TradeKind, offers: readonly ResolvedOffer[], profession?: string) {
    this.entityId = entityId;
    this.kind = kind;
    this.offers = [...offers];
    this.hint = '';
    const def = professionDef(profession);
    this.titleEl.textContent = kind === 'trader' ? '流浪商人' : def ? `村民 · ${def.label}` : '村民';
    if (def) {
      this.badgeEl.src = this.atlas.itemIcon(def.badge, 48).toDataURL();
      this.badgeEl.alt = def.label;
      this.badgeEl.style.display = '';
    } else {
      this.badgeEl.style.display = 'none';
    }
    this.openFlag = true;
    toggleLayer(this.root, true);
    this.refresh();
  }

  hide() {
    this.offers = [];
    this.hint = '';
    this.openFlag = false;
    toggleLayer(this.root, false);
  }

  /** 点击 ✕：面板不自行 hide，交给宿主决定（要发事件 + 恢复游戏） */
  private close() {
    this.onClose();
  }

  private onOfferClick(index: number) {
    const resolved = this.offers[index];
    if (!resolved) return;
    const res = settleTrade(this.host, resolved);
    if (res.ok) {
      this.hint = `成交：${this.labelOf(res.give.mat)} ×${res.give.count} 换 ${this.labelOf(res.get.mat)} ×${res.get.count}`;
      this.onDeal({
        entityId: this.entityId,
        kind: this.kind,
        offerId: resolved.offer.id,
        give: res.give,
        get: res.get,
      });
    } else if (res.reason === 'rejected') {
      this.hint = '背包已满，换不下';
    } else if (res.reason === 'full') {
      this.hint = '背包放不下所得，未扣材料';
    } else {
      this.hint = `材料不足：需要 ${this.labelOf(resolved.offer.give.mat)} ×${resolved.cost}`;
    }
    this.refresh();
  }

  private refresh() {
    this.hintEl.textContent = this.hint;
    this.renderList();
    this.renderBag();
  }

  private renderList() {
    this.listEl.innerHTML = '';
    if (this.offers.length === 0) {
      this.listEl.appendChild(h('div', 'crafting-bag-empty', '对方今天没有可交易的货'));
      return;
    }
    const have = new Map<string, number>();
    for (const m of this.host.getMaterials()) have.set(m.material, m.count);
    // 按分组渲染（1.6.8-alpha.2）：分组只影响显示顺序，点击仍按原始下标结算，报价语义不变
    for (const group of TRADE_GROUPS) {
      const rows = this.offers
        .map((resolved, i) => ({ resolved, i }))
        .filter(({ resolved }) => tradeGroupOf(resolved.offer) === group.id);
      if (rows.length === 0) continue;
      this.listEl.appendChild(h('div', 'trade-group', group.title));
      for (const { resolved, i } of rows) {
        const row = h('button', 'trade-row') as HTMLButtonElement;
        row.dataset.offer = resolved.offer.id;
        if ((have.get(resolved.offer.give.mat) ?? 0) < resolved.cost) row.classList.add('trade-row-poor');
        row.append(
          this.sideOf(resolved.offer.give.mat, resolved.cost),
          h('span', 'trade-arrow', '→'),
          this.sideOf(resolved.offer.get.mat, resolved.offer.get.count),
        );
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onOfferClick(i);
        });
        this.listEl.appendChild(row);
      }
    }
  }

  /** 报价一侧：图标 + 数量 + 名称 */
  private sideOf(material: MaterialId, count: number): HTMLElement {
    const side = h('span', 'trade-side');
    const img = h('img') as HTMLImageElement;
    img.src = this.iconOf(material);
    img.alt = this.labelOf(material);
    img.draggable = false;
    side.append(img, h('span', 'trade-count', `×${count}`), h('span', 'trade-label', this.labelOf(material)));
    return side;
  }

  private renderBag() {
    this.bagEl.innerHTML = '';
    const materials = this.host.getMaterials();
    if (materials.length === 0) {
      this.bagEl.appendChild(h('div', 'crafting-bag-empty', '背包里没有可用材料'));
      return;
    }
    for (const m of materials) {
      const chip = h('div', 'crafting-chip trade-chip');
      const img = h('img') as HTMLImageElement;
      img.src = this.iconOf(m.material);
      img.alt = this.labelOf(m.material);
      img.draggable = false;
      chip.append(img, h('span', 'crafting-count', `x${m.count}`));
      this.bagEl.appendChild(chip);
    }
  }

  private iconOf(material: MaterialId): string {
    const cached = this.iconCache.get(material);
    if (cached) return cached;
    const url = materialIcon(material, this.atlas, this.registry);
    this.iconCache.set(material, url);
    return url;
  }

  private labelOf(material: MaterialId): string {
    return materialLabel(material, this.registry);
  }
}
