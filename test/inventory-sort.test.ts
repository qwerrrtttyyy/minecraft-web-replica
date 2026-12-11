/**
 * 背包一键整理（合成界面「整理」按钮）纯逻辑回归（Vitest，直接消费 src TS 源码）。
 * 运行：npx vitest run test/inventory-sort.test.ts
 * 覆盖：SurvivalState.sortInventory 的排序序（方块 id 升序 → 物品键名 → 未知键）、
 *       数量与键集合不变、已排序时无操作（不广播事件）、逐条 inventory:change。
 */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events';
import { SurvivalState } from '../src/player/survival';
import type { BlockRegistry } from '../src/world/blocks';

const registry = {
  get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }),
  byNameGet: (n: string) => (n === 'dirt' ? { id: 5 } : undefined),
} as unknown as BlockRegistry;

const keysOf = (s: SurvivalState) => [...s.inventory.keys()];

describe('sortInventory', () => {
  it('方块按 id 升序在前、物品按键名在后，数量不变', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.addBlock(9, 3);
    s.addItem('apple', 2);
    s.addBlock(2, 5);
    s.addItem('basketball', 1);
    expect(keysOf(s)).toEqual(['b:9', 'i:apple', 'b:2', 'i:basketball']);

    s.sortInventory();

    expect(keysOf(s)).toEqual(['b:2', 'b:9', 'i:apple', 'i:basketball']);
    expect(s.countKey('b:2')).toBe(5);
    expect(s.countKey('b:9')).toBe(3);
    expect(s.countKey('i:apple')).toBe(2);
    expect(s.countKey('i:basketball')).toBe(1);
  });

  it('已是目标顺序时为无操作，不广播事件', () => {
    const events = new EventBus();
    const seen: { key: string; count: number }[] = [];
    events.on('inventory:change', (e) => seen.push(e));
    const s = new SurvivalState(events, registry);
    s.addBlock(2);
    s.addBlock(9);
    s.addItem('apple');
    seen.length = 0;

    s.sortInventory();

    expect(seen).toEqual([]);
  });

  it('变化时逐条广播 inventory:change（数量沿用当前值）', () => {
    const events = new EventBus();
    const seen: { key: string; count: number }[] = [];
    events.on('inventory:change', (e) => seen.push(e));
    const s = new SurvivalState(events, registry);
    s.addItem('apple', 2);
    s.addBlock(4, 7);
    seen.length = 0;

    s.sortInventory();

    expect(seen.map((e) => [e.key, e.count])).toEqual([
      ['b:4', 7],
      ['i:apple', 2],
    ]);
  });

  it('未知键统一排尾且不丢失', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.addBlock(2);
    s.inventory.set('x:mod', 6);
    s.addItem('apple');

    s.sortInventory();

    expect(keysOf(s)).toEqual(['b:2', 'i:apple', 'x:mod']);
    expect(s.countKey('x:mod')).toBe(6);
  });

  it('创造模式为空操作（背包本就不可用）', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.mode = 'creative';
    s.sortInventory();
    expect(keysOf(s)).toEqual([]);
  });
});
