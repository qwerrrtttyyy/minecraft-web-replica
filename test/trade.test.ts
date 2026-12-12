// @vitest-environment jsdom
/**
 * 交易面板与交互接线回归（1.6.3-alpha.1「村民与流浪商人」）。
 * 运行：npx vitest run test/trade.test.ts
 *
 * 覆盖：
 * 1. settleTrade 纯逻辑 —— 付得起 / 材料不足 / take 中途失败回滚 / canProduce 拒绝；
 * 2. TradePanel —— 报价行渲染、付不起压暗、点击成交、不足被拒、空报价、关闭回调；
 * 3. 报价 key 稳定性 —— 村民按村庄归属、商人按到访序号，同 key 报价恒等；
 * 4. player.tryTrade 触发条件 —— 生存模式 + 村庄开关 + village 类型才发 trade:open。
 */
import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';
import { TRADER, type TradeOffer, VILLAGES } from '../src/core/tuning';
import { traderOfferKey, traderOffers, villagerOfferKey, villagerOffers } from '../src/core/village';
import type { Entity } from '../src/entity/entity';
import type { TextureAtlas } from '../src/gfx/atlas';
import type { MaterialId } from '../src/player/crafting';
import { Player } from '../src/player/player';
import { EventService } from '../src/services/events/EventService';
import type { CraftingHost, CraftingMaterial } from '../src/ui/crafting';
import { settleTrade, TradePanel } from '../src/ui/trade';
import type { BlockRegistry } from '../src/world/blocks';

let passed = 0;
const failures: string[] = [];
function ok(name: string, cond: unknown, extra = '') {
  if (cond) passed++;
  else failures.push(`${name}${extra ? ` ${extra}` : ''}`);
}

/** 背包宿主：记录取走 / 退回 / 产出，不依赖 SurvivalState。 */
class FakeHost {
  readonly bag = new Map<string, number>();
  readonly produced: CraftingMaterial[] = [];
  /** 第 N 次 take 起返回 false（模拟中途失败）；0 = 不注入失败 */
  failTakeAfter = 0;
  private takeCalls = 0;
  /** canProduce 返回值；null = 不提供该能力 */
  produceOk: boolean | null = null;
  /** produce 是否返回 false（模拟堆叠上限截断） */
  produceReject = false;

  add(material: string, count: number) {
    this.bag.set(material, (this.bag.get(material) ?? 0) + count);
  }

  count(material: string) {
    return this.bag.get(material) ?? 0;
  }

  getMaterials(): CraftingMaterial[] {
    return [...this.bag].map(([material, count]) => ({ material: material as MaterialId, count }));
  }

  take(material: MaterialId): boolean {
    this.takeCalls++;
    if (this.failTakeAfter > 0 && this.takeCalls > this.failTakeAfter) return false;
    const left = this.bag.get(material) ?? 0;
    if (left <= 0) return false;
    if (left === 1) this.bag.delete(material);
    else this.bag.set(material, left - 1);
    return true;
  }

  giveBack(material: MaterialId): void {
    this.bag.set(material, (this.bag.get(material) ?? 0) + 1);
  }

  produce(material: MaterialId, count: number): boolean {
    if (this.produceReject) return false;
    this.produced.push({ material, count });
    this.bag.set(material, (this.bag.get(material) ?? 0) + count);
    return true;
  }

  canProduce(_material: MaterialId): boolean {
    if (this.produceOk === null) return true;
    return this.produceOk;
  }

  /** 交易结算只需要取放能力 */
  asTradeHost(): CraftingHost {
    return this as unknown as CraftingHost;
  }
}

const atlas = {
  itemIcon: () => ({ toDataURL: () => 'data:image/png;base64,x' }),
  icon: () => ({ toDataURL: () => 'data:image/png;base64,x' }),
} as unknown as TextureAtlas;

const registry = {
  byNameGet: (name: string) => (name ? { id: 1, name, label: name } : undefined),
} as unknown as BlockRegistry;

const offer = (id: string, giveMat: string, giveCount: number, getMat: string, getCount: number) => ({
  offer: { id, give: { mat: giveMat, count: giveCount }, get: { mat: getMat, count: getCount } } as TradeOffer,
  cost: giveCount,
});

function makePanel(host: FakeHost, onClose = vi.fn(), onDeal = vi.fn()) {
  return new TradePanel(host.asTradeHost(), atlas, registry, onClose, onDeal);
}

function rows(panel: TradePanel): HTMLButtonElement[] {
  return [...panel.root.querySelectorAll<HTMLButtonElement>('.trade-row')];
}

describe('trade', () => {
  it('全部断言', () => {
    // ---------- 1. settleTrade 纯逻辑 ----------
    {
      const host = new FakeHost();
      host.add('item:emerald', 5);
      const res = settleTrade(host as unknown as CraftingHost, offer('buy_apple', 'item:emerald', 2, 'item:apple', 6));
      ok('付得起 → ok', res.ok === true);
      ok('实付 = 浮动后 cost', res.ok && res.give.count === 2 && res.give.mat === 'item:emerald');
      ok('实得 = 报价 get', res.ok && res.get.count === 6 && res.get.mat === 'item:apple');
      ok('背包扣 2 个绿宝石', host.count('item:emerald') === 3, `got ${host.count('item:emerald')}`);
      ok('产出 6 个苹果进背包', host.count('item:apple') === 6, `got ${host.count('item:apple')}`);
    }
    {
      const host = new FakeHost();
      host.add('item:emerald', 1);
      const res = settleTrade(
        host as unknown as CraftingHost,
        offer('buy_iron', 'item:emerald', 2, 'item:iron_ingot', 1),
      );
      ok('材料不足 → unaffordable', !res.ok && res.reason === 'unaffordable');
      ok('不足时一物不取', host.count('item:emerald') === 1, `got ${host.count('item:emerald')}`);
      ok('不足时不产出', host.produced.length === 0);
    }
    {
      const host = new FakeHost();
      host.add('item:emerald', 5);
      host.failTakeAfter = 1; // 第 2 次 take 起失败
      const res = settleTrade(
        host as unknown as CraftingHost,
        offer('buy_iron', 'item:emerald', 3, 'item:iron_ingot', 1),
      );
      ok('take 中途失败 → unaffordable', !res.ok && res.reason === 'unaffordable');
      ok('中途失败全额回滚', host.count('item:emerald') === 5, `got ${host.count('item:emerald')}`);
      ok('中途失败不产出', host.produced.length === 0);
    }
    {
      const host = new FakeHost();
      host.add('item:emerald', 5);
      host.produceOk = false;
      const res = settleTrade(host as unknown as CraftingHost, offer('buy_apple', 'item:emerald', 1, 'item:apple', 6));
      ok('背包放不下 → rejected', !res.ok && res.reason === 'rejected');
      ok('rejected 时不取材料', host.count('item:emerald') === 5, `got ${host.count('item:emerald')}`);
    }
    {
      const host = new FakeHost();
      host.add('item:emerald', 5);
      host.produceReject = true; // 产出被拒（如堆叠上限截断）
      const res = settleTrade(host as unknown as CraftingHost, offer('buy_apple', 'item:emerald', 2, 'item:apple', 6));
      ok('产出被拒 → full', !res.ok && res.reason === 'full');
      ok('产出被拒时全额回滚 give', host.count('item:emerald') === 5, `got ${host.count('item:emerald')}`);
      ok('产出被拒时无产出', host.produced.length === 0);
    }

    // ---------- 2. TradePanel ----------
    {
      const host = new FakeHost();
      host.add('item:emerald', 1);
      const onClose = vi.fn();
      const onDeal = vi.fn();
      const panel = makePanel(host, onClose, onDeal);
      ok('初始未打开', panel.isOpen === false);
      panel.show(7, 'villager', [
        offer('buy_apple', 'item:emerald', 1, 'item:apple', 6),
        offer('buy_iron', 'item:emerald', 2, 'item:iron_ingot', 1),
      ]);
      ok('show 后打开', panel.isOpen === true);
      ok('村民标题', panel.root.querySelector('.panel-title')?.textContent === '村民');
      ok('两行报价', rows(panel).length === 2, `rows ${rows(panel).length}`);
      ok(
        '行带稳定 offer id',
        rows(panel)[0]?.dataset.offer === 'buy_apple' && rows(panel)[1]?.dataset.offer === 'buy_iron',
      );
      ok('付得起不压暗', !rows(panel)[0].classList.contains('trade-row-poor'));
      ok('付不起压暗', rows(panel)[1].classList.contains('trade-row-poor'));
      ok('目标 id / kind 记录', panel.targetId === 7 && panel.targetKind === 'villager');

      rows(panel)[0].click();
      ok('点击成交 → onDeal 一次', onDeal.mock.calls.length === 1);
      ok(
        '成交载荷',
        onDeal.mock.calls[0]?.[0]?.entityId === 7 &&
          onDeal.mock.calls[0]?.[0]?.kind === 'villager' &&
          onDeal.mock.calls[0]?.[0]?.offerId === 'buy_apple' &&
          onDeal.mock.calls[0]?.[0]?.give?.mat === 'item:emerald' &&
          onDeal.mock.calls[0]?.[0]?.give?.count === 1 &&
          onDeal.mock.calls[0]?.[0]?.get?.count === 6,
        JSON.stringify(onDeal.mock.calls[0]?.[0]),
      );
      ok('成交后背包变动', host.count('item:emerald') === 0 && host.count('item:apple') === 6);
      ok('成交提示', (panel.root.querySelector('.trade-hint')?.textContent ?? '').includes('成交'));
      ok(
        '成交后背包区刷新',
        panel.root.querySelectorAll('.trade-chip').length === 1,
        `chips ${panel.root.querySelectorAll('.trade-chip').length}`,
      );

      rows(panel)[1].click();
      ok('材料不足被拒 → onDeal 不再触发', onDeal.mock.calls.length === 1);
      ok('不足提示', (panel.root.querySelector('.trade-hint')?.textContent ?? '').includes('材料不足'));
      ok('不足时背包不变', host.count('item:emerald') === 0 && host.count('item:apple') === 6);

      // 产出被拒（堆叠上限）时：不扣材料 + 明确提示
      const fullHost = new FakeHost();
      fullHost.add('item:emerald', 3);
      fullHost.produceReject = true;
      const poor = makePanel(fullHost, vi.fn(), vi.fn());
      poor.show(11, 'villager', [offer('buy_wool', 'item:emerald', 1, 'item:wool', 1)]);
      rows(poor)[0].click();
      ok('产出被拒提示', (poor.root.querySelector('.trade-hint')?.textContent ?? '').includes('未扣材料'));
      ok('产出被拒时 give 分文未扣', fullHost.count('item:emerald') === 3);

      const close = panel.root.querySelector<HTMLButtonElement>('.crafting-close');
      close?.click();
      ok('✕ 触发 onClose', onClose.mock.calls.length === 1);
      panel.hide();
      ok('hide 后关闭', panel.isOpen === false);
    }
    {
      const host = new FakeHost();
      const panel = makePanel(host);
      panel.show(9, 'trader', []);
      ok('商人标题', panel.root.querySelector('.panel-title')?.textContent === '流浪商人');
      ok('空报价给提示', (panel.root.querySelector('.trade-list')?.textContent ?? '').includes('没有可交易的货'));
      ok('空背包给提示', (panel.root.querySelector('.crafting-bag')?.textContent ?? '').includes('没有可用材料'));
    }

    // ---------- 3. 报价 key 稳定性 ----------
    {
      const k1 = villagerOfferKey(2026, 1, 2, 3);
      ok('村民 key 稳定', k1 === villagerOfferKey(2026, 1, 2, 3));
      ok('换序号 key 变', k1 !== villagerOfferKey(2026, 1, 2, 4));
      ok('换格子 key 变', k1 !== villagerOfferKey(2026, 1, 3, 3));
      ok('换 seed key 变', k1 !== villagerOfferKey(2027, 1, 2, 3));
      ok('key 为 32 位无符号整数', Number.isInteger(k1) && k1 >= 0 && k1 <= 0xffffffff, `key ${k1}`);

      const a = villagerOffers(2026, k1);
      const b = villagerOffers(2026, k1);
      ok('同 key 报价恒等', JSON.stringify(a) === JSON.stringify(b));
      ok('报价条数 = offersPerVillager', a.length === VILLAGES.offersPerVillager, `len ${a.length}`);
      ok(
        '每条 cost ≥ 1',
        a.every((r) => r.cost >= 1),
      );
      ok('offer id 不重复', new Set(a.map((r) => r.offer.id)).size === a.length);
      let differs = false;
      for (let i = 4; i < 24 && !differs; i++) {
        if (JSON.stringify(villagerOffers(2026, villagerOfferKey(2026, 1, 2, i))) !== JSON.stringify(a)) differs = true;
      }
      ok('不同村民报价不同', differs);

      const t1 = traderOfferKey(2026, 5);
      ok('商人 key 稳定', t1 === traderOfferKey(2026, 5));
      ok('换到访序号 key 变', t1 !== traderOfferKey(2026, 6));
      const t = traderOffers(2026, t1);
      ok('商人报价条数 = TRADER.offers', t.length === TRADER.offers, `len ${t.length}`);
      ok('商人同 key 恒等', JSON.stringify(t) === JSON.stringify(traderOffers(2026, t1)));
      ok(
        '商人报价只收绿宝石',
        t.every((r) => r.offer.give.mat === 'item:emerald'),
      );
    }

    // ---------- 4. player.tryTrade 触发条件 ----------
    {
      type Fake = {
        entityTarget: { entity: Entity; dist: number } | null;
        survival: { isSurvival: boolean };
        entities: { villageEnabled: boolean };
        events: EventService;
        swingT: number;
      };
      const villager = { id: 42, dead: false, type: { id: 'villager', village: true } } as unknown as Entity;
      const trader = { id: 43, dead: false, type: { id: 'trader', village: true } } as unknown as Entity;
      const cow = { id: 44, dead: false, type: { id: 'cow' } } as unknown as Entity;
      const deadVillager = { id: 45, dead: true, type: { id: 'villager', village: true } } as unknown as Entity;

      const run = (target: Entity | null, opts: { survival?: boolean; enabled?: boolean } = {}) => {
        const events = new EventService();
        const seen: { entityId: number; kind: string }[] = [];
        events.on('trade:open', (p) => seen.push(p));
        const p = Object.create(Player.prototype) as unknown as Fake;
        p.events = events;
        p.survival = { isSurvival: opts.survival ?? true };
        p.entities = { villageEnabled: opts.enabled ?? true };
        p.entityTarget = target ? { entity: target, dist: 2 } : null;
        p.swingT = 0;
        let swings = 0;
        p.swing = () => {
          swings++;
        };
        const handled = (p as unknown as { tryTrade(): boolean }).tryTrade();
        return { handled, seen, swings };
      };

      const a = run(villager);
      ok('右键村民 → 已处理', a.handled === true);
      ok(
        '发出 trade:open(villager)',
        a.seen.length === 1 && a.seen[0].entityId === 42 && a.seen[0].kind === 'villager',
      );
      ok('触发挥臂一次', a.swings === 1, `swings=${a.swings}`);

      const b = run(trader);
      ok('右键商人 → kind=trader', b.handled === true && b.seen[0]?.kind === 'trader' && b.seen[0]?.entityId === 43);

      const c = run(cow);
      ok('非 village 类型不触发', c.handled === false && c.seen.length === 0);

      const d = run(villager, { survival: false });
      ok('创造模式不触发', d.handled === false && d.seen.length === 0);

      const e = run(villager, { enabled: false });
      ok('村庄内容关闭不触发', e.handled === false && e.seen.length === 0);

      const f = run(null);
      ok('无准星目标不触发', f.handled === false && f.seen.length === 0);

      const g = run(deadVillager);
      ok('已死亡不触发', g.handled === false && g.seen.length === 0);
    }

    assert.equal(failures.length, 0, `失败项：\n${failures.join('\n')}`);
    console.log(`trade: ${passed} 项通过`);
  });
});
