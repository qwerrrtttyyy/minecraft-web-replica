/**
 * keepInventory 默认值回归（vanilla-max P5-1）。
 *
 * 口径：选项默认与生存状态机字段默认都为 false（对齐原版 /gamerule keepInventory），
 * 但已持久化的老配置（localStorage 里显式 true）仍被 loadOptions 尊重——回退语义不变。
 */

import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import { DEFAULT_OPTIONS, loadOptions, normalizeOptions, OPTIONS_KEY } from '../src/core/options';
import { SurvivalState } from '../src/player/survival';

const registry = {
  get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }),
  byNameGet: (n: string) => (n === 'dirt' ? { id: 5 } : undefined),
};

describe('keepInventory 默认值（原版口径）', () => {
  it('DEFAULT_OPTIONS 默认 false', () => {
    expect(DEFAULT_OPTIONS.keepInventory).toBe(false);
  });

  it('SurvivalState 字段默认 false：不设置时死亡走掉落路径', () => {
    const s = new SurvivalState(new EventBus(), registry);
    expect(s.keepInventory).toBe(false);
    s.addDrop('apple', 1);
    let lost = 0;
    s.events.on('survival:death', (p: { lost?: { key: string; count: number }[] }) => {
      lost = p.lost?.length ?? 0;
    });
    s.damage(999, '测试');
    expect(s.dead).toBe(true);
    expect(lost).toBe(1);
    expect([...s.inventory.keys()]).toHaveLength(0);
  });

  it('无本地记录时 loadOptions 回退到默认 false', () => {
    // node 环境没有 localStorage，loadOptions 内部 try/catch 回落 base
    expect(loadOptions().keepInventory).toBe(false);
  });

  it('已持久化的 true 仍被尊重；缺字段按 fallback 回退', () => {
    const original = (globalThis as { localStorage?: unknown }).localStorage;
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    try {
      store.set(OPTIONS_KEY, JSON.stringify({ keepInventory: true }));
      expect(loadOptions().keepInventory).toBe(true);
      expect(normalizeOptions({ keepInventory: true }).keepInventory).toBe(true);

      // 记录里缺该字段：按调用方 fallback 回退（语义不变）
      store.set(OPTIONS_KEY, JSON.stringify({}));
      expect(loadOptions().keepInventory).toBe(false);
      expect(loadOptions({ keepInventory: true }).keepInventory).toBe(true);
      expect(normalizeOptions({}, { keepInventory: true }).keepInventory).toBe(true);
      expect(normalizeOptions({}).keepInventory).toBe(false);
    } finally {
      if (original === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = original;
    }
  });
});
