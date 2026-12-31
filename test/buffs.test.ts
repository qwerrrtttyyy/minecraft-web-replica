/**
 * P7-1 buffs 容器回归（纯逻辑，假时钟）。
 */
import { describe, expect, it } from 'vitest';
import { BUFF_IDS, Buffs } from '../src/world/buffs';

describe('buffs · 授予 / 过期', () => {
  it('授予后持有；到期即失效；剩余时间单调递减', () => {
    let now = 10;
    const b = new Buffs(() => now);
    expect(b.has('haste')).toBe(false);
    b.grant('haste', 5);
    expect(b.has('haste')).toBe(true);
    expect(b.remaining('haste')).toBeCloseTo(5, 6);
    now = 12;
    expect(b.remaining('haste')).toBeCloseTo(3, 6);
    now = 15; // 恰到期不算持有（[grant, grant+ttl) 左闭右开）
    expect(b.has('haste')).toBe(false);
  });

  it('重复授予刷新到期时间（范围内持续存在 → 每拍续期）', () => {
    let now = 0;
    const b = new Buffs(() => now);
    b.grant('haste', 4);
    now = 3;
    b.grant('haste', 4);
    now = 6.9;
    expect(b.has('haste')).toBe(true);
    now = 7.1;
    expect(b.has('haste')).toBe(false);
  });

  it('ttl=0 / 负数视为立即失效，且不留下条目', () => {
    const now = 0;
    const b = new Buffs(() => now);
    b.grant('haste', 0);
    expect(b.has('haste')).toBe(false);
    b.grant('waterBreathing', -1);
    expect(b.has('waterBreathing')).toBe(false);
  });

  it('revoke 立即移除；clear 清空；prune 只清过期条目', () => {
    let now = 0;
    const b = new Buffs(() => now);
    b.grant('haste', 10);
    b.grant('waterBreathing', 1);
    b.prune();
    expect(b.has('haste')).toBe(true);
    expect(b.has('waterBreathing')).toBe(true); // 未到期，惰性判定仍有效
    b.revoke('haste');
    expect(b.has('haste')).toBe(false);
    now = 2;
    b.prune(); // waterBreathing 已过期被清掉
    expect(b.has('waterBreathing')).toBe(false);
    b.clear();
    expect(BUFF_IDS.every((id) => !b.has(id))).toBe(true);
  });
});
