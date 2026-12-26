// @vitest-environment jsdom
/**
 * 熔炉面板回归（Vitest + jsdom，直接消费 src TS 源码）。
 *
 * 重点锁定 v1.6.6 性能改动的行为契约：主循环每帧调 refresh()，而背包格 DOM
 * 只在「材料签名」变化时重建 —— 烧炼期间签名恒定，跳过整格重建；一旦材料
 * 数量 / 种类变化必须立即重建，不能显示陈旧数据。
 */
import { describe, expect, it, vi } from 'vitest';
import type { TextureAtlas } from '../src/gfx/atlas';
import type { FurnaceCell } from '../src/player/smelting';
import { type FurnaceHost, FurnacePanel } from '../src/ui/furnace';
import type { BlockRegistry } from '../src/world/blocks';

class FakeHost {
  cellValue: FurnaceCell = { input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 };
  readonly bag = new Map<string, number>();
  putCalls: string[] = [];
  cell(): FurnaceCell {
    return this.cellValue;
  }
  getMaterials(): { material: string; count: number }[] {
    return [...this.bag].map(([material, count]) => ({ material, count }));
  }
  put(material: string): boolean {
    this.putCalls.push(material);
    if (!this.bag.has(material)) return false;
    const left = this.bag.get(material)!;
    if (left <= 0) return false;
    if (left === 1) this.bag.delete(material);
    else this.bag.set(material, left - 1);
    return true;
  }
  returnSlot(): void {}
  collect(): void {}
  onClose = vi.fn();
}

const atlas = {
  itemIcon: () => ({ toDataURL: () => 'data:image/png;base64,x' }),
  icon: () => ({ toDataURL: () => 'data:image/png;base64,x' }),
} as unknown as TextureAtlas;
const registry = { byNameGet: (name: string) => ({ id: 1, name }) } as unknown as BlockRegistry;

function makePanel(host: FakeHost): FurnacePanel {
  return new FurnacePanel(host as unknown as FurnaceHost, atlas, registry);
}

function bagOf(panel: FurnacePanel): HTMLElement {
  const el = panel.root.querySelector<HTMLElement>('.crafting-bag');
  expect(el, '缺少背包容器').not.toBeNull();
  return el!;
}

function observeBag(el: HTMLElement): { records: MutationRecord[]; stop: () => void } {
  const records: MutationRecord[] = [];
  const obs = new MutationObserver((rs) => records.push(...rs));
  obs.observe(el, { childList: true });
  return { records, stop: () => obs.disconnect() };
}

/** MutationObserver 回调在微任务里 flush */
const flushMutations = () => new Promise((r) => setTimeout(r, 0));

function counts(el: HTMLElement): string[] {
  return [...el.querySelectorAll('.crafting-count')].map((n) => n.textContent ?? '');
}

describe('熔炉面板', () => {
  it('材料未变时连续 refresh 不重建背包 DOM（每帧调用的去重契约）', async () => {
    const host = new FakeHost();
    host.bag.set('i:coal', 5);
    host.bag.set('stone', 12);
    const panel = makePanel(host);
    panel.show();
    const bag = bagOf(panel);
    expect(bag.childElementCount).toBe(2);

    const ob = observeBag(bag);
    for (let i = 0; i < 8; i++) panel.refresh();
    await flushMutations();
    ob.stop();
    expect(ob.records.length).toBe(0);
    expect(bag.childElementCount).toBe(2);
  });

  it('数量变化后 refresh 立即重建，不错过更新', async () => {
    const host = new FakeHost();
    host.bag.set('i:coal', 5);
    const panel = makePanel(host);
    panel.show();
    const bag = bagOf(panel);

    host.bag.set('i:coal', 3);
    const ob = observeBag(bag);
    panel.refresh();
    await flushMutations();
    ob.stop();
    expect(ob.records.length).toBeGreaterThan(0);
    expect(counts(bag)).toContain('3');
  });

  it('新物品加入触发重建；空背包首帧不误建', () => {
    const host = new FakeHost();
    const panel = makePanel(host);
    panel.show();
    const bag = bagOf(panel);
    expect(bag.childElementCount).toBe(0);

    host.bag.set('iron_ore', 2);
    panel.refresh();
    expect(bag.childElementCount).toBe(1);
    expect(counts(bag)).toEqual(['2']);
  });

  it('签名对特殊字符材料名无碰撞（mod 命名空间/任意名）', () => {
    // ['a|b':1] 与 ['a':1, 'b':...] 等错位组合不得判为同一份材料
    const host = new FakeHost();
    host.bag.set('mod:x|y', 1);
    const panel = makePanel(host);
    panel.show();
    const bag = bagOf(panel);
    expect(bag.childElementCount).toBe(1);

    host.bag.clear();
    host.bag.set('mod:x', 1);
    host.bag.set('y', 1);
    panel.refresh();
    expect(bag.childElementCount).toBe(2); // 若签名碰撞会错误地保持 1
  });

  it('点背包格经 host.put 扣减并触发重绘', () => {
    const host = new FakeHost();
    host.bag.set('i:coal', 2);
    const panel = makePanel(host);
    panel.show();
    const item = bagOf(panel).querySelector<HTMLElement>('.crafting-bag-item');
    expect(item).not.toBeNull();
    item!.click();
    expect(host.putCalls).toEqual(['i:coal']);
    expect(host.bag.get('i:coal')).toBe(1); // put 成功后签名变化 → 已重绘
    expect(counts(bagOf(panel))).toEqual(['1']);
  });
});
