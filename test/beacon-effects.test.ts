/**
 * P8-B 信标效果接线回归（纯逻辑）：buff 目录、生存层减伤与生命恢复、移动 / 跳跃 / 攻击只读查询。
 */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events';
import { MAX_HEALTH, SurvivalState } from '../src/player/survival';
import { BUFF_IDS, Buffs } from '../src/world/buffs';

const registry = {
  get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }),
  byNameGet: (n: string) => (n === 'dirt' ? { id: 5 } : undefined),
};

describe('P8-B 信标效果', () => {
  it('buff 目录收录全部信标效果 id', () => {
    for (const id of ['haste', 'speed', 'resistance', 'jumpBoost', 'strength', 'regeneration']) {
      expect(BUFF_IDS).toContain(id);
    }
  });

  it('抗性 I：无 buff 全伤；持有时 -20%', () => {
    const s = new SurvivalState(new EventBus(), registry);
    const buffs = new Buffs(() => 0);
    s.buffs = buffs;
    s.damage(10, '测试', false);
    expect(s.health).toBe(MAX_HEALTH - 10);
    buffs.grant('resistance', 5);
    s.damage(10, '测试', false);
    expect(s.health).toBeCloseTo(MAX_HEALTH - 18, 6);
  });

  it('生命恢复 I：每 2.5 秒回 1 点；无 buff 不回', () => {
    let now = 0;
    const s = new SurvivalState(new EventBus(), registry);
    const buffs = new Buffs(() => now);
    s.buffs = buffs;
    s.health = 10;
    const idle = { moving: false, sprinting: false, mining: false, underwater: false };
    // 饥饿拉满，避免与饱食回血混淆；信标回血独立于饥饿
    s.hunger = 20;
    s.saturation = 0;
    buffs.grant('regeneration', 5);
    for (let i = 0; i < 50; i++) {
      now += 0.1;
      s.tick(0.1, { ...idle, hasBuff: (id) => buffs.has(id as never) });
    }
    // 5 秒 ÷ 2.5 = 2 次，每次 1 点
    expect(s.health).toBe(12);
    buffs.clear();
    const before = s.health;
    for (let i = 0; i < 50; i++) {
      now += 0.1;
      s.tick(0.1, { ...idle, hasBuff: () => false });
    }
    expect(s.health).toBe(before);
  });
});
