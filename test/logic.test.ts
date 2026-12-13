/**
 * 生存状态机纯逻辑回归（Vitest，直接消费 src TS 源码）。
 * 运行：npm run test:logic:vitest
 * 断言语义与 test/logic-check.cjs 一一对应（迁移，未改动断言行为）。
 */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events';
import { canHostileSpawnAt, effectiveLight, isOutsideSafeZone } from '../src/entity/spawnRules';
import { bedSpawn, DAWN, isNight, nextDawn } from '../src/player/bedRules';
import { MAX_HUNGER, SurvivalState } from '../src/player/survival';
import { rollDrops } from '../src/world/drops';

const registry = {
  get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }),
  byNameGet: (n: string) => (n === 'dirt' ? { id: 5 } : undefined),
};

describe('生存状态机', () => {
  it('addDrop / countKey / inventory:change 事件', () => {
    const ev = new EventBus();
    const s = new SurvivalState(ev, registry);
    let changes = 0;
    ev.on('inventory:change', () => changes++);

    // P1-9: give('apple') / count('apple') 现在必须可用
    s.addDrop('apple', 3);
    expect(s.countKey('i:apple')).toBe(3);
    s.addDrop('item:porkchop', 2);
    expect(s.countKey('i:porkchop')).toBe(2);
    s.addDrop('dirt', 4);
    expect(s.countKey('b:5')).toBe(4);
    expect(changes).toBe(3);
  });

  it('consume 顺序：先扣再生效；不足时不改变计数', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.addDrop('apple', 3);
    const stack = { kind: 'item', id: 'apple' };
    expect(s.consume(stack, 1)).toBe(true);
    expect(s.countKey('i:apple')).toBe(2);
    expect(s.consume(stack, 99)).toBe(false);
    expect(s.countKey('i:apple')).toBe(2);
  });

  it('饥饿满时 eat 返回 false，物品不应被扣', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.addDrop('apple', 2); // 与原脚本一致：进入该场景时苹果为 2
    s.hunger = MAX_HUNGER;
    expect(s.eat('apple')).toBe(false);
    expect(s.countKey('i:apple')).toBe(2);
  });

  it('伤害无敌帧与死亡', () => {
    const s = new SurvivalState(new EventBus(), registry);
    expect(s.damage(4, 'test')).toBe(true);
    expect(s.health).toBe(16);
    expect(s.damage(4, 'test')).toBe(false); // iframes should block
    s.health = 1;
    s.iframes = 0;
    expect(s.damage(5, 'fatal')).toBe(true);
    expect(s.dead).toBe(true);
  });

  it('序列化 / 恢复', () => {
    const ev = new EventBus();
    const s = new SurvivalState(ev, registry);
    s.addDrop('apple', 3);
    s.addDrop('dirt', 4);
    s.consume({ kind: 'item', id: 'apple' }, 1); // 与原脚本一致：序列化时苹果为 2
    s.damage(4, 'test');
    s.health = 12;
    s.dead = false;
    const snap = s.serialize();
    const s2 = new SurvivalState(new EventBus(), registry);
    s2.restore(snap);
    expect(s2.health).toBe(12);
    expect(s2.countKey('i:apple')).toBe(2);
    expect(s2.countKey('b:5')).toBe(4);
    expect(s2.dead).toBe(false);
  });

  it('tick：饥饿消耗与氧气', () => {
    const s3 = new SurvivalState(new EventBus(), registry);
    s3.mode = 'survival';
    for (let i = 0; i < 200; i++) s3.tick(0.1, { moving: true, sprinting: true, mining: false, underwater: false });
    // 饱和度缓冲：200 tick（20s 疾跑 = 4 点消耗）先扣 1 点饱和度，hunger 不变
    expect(s3.saturation).toBeLessThan(MAX_HUNGER);
    expect(s3.hunger).toBe(MAX_HUNGER);
    for (let i = 0; i < 200; i++) s3.tick(0.1, { moving: false, sprinting: false, mining: false, underwater: true });
    expect(s3.breath).toBe(0);
  });

  it('饱和度：进食叠加与上限', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.hunger = 10;
    s.saturation = 0;
    expect(s.eat('apple')).toBe(true);
    expect(s.hunger).toBe(14);
    expect(s.saturation).toBe(2.4);

    const capped = new SurvivalState(new EventBus(), registry);
    capped.hunger = 4;
    capped.saturation = 8;
    capped.eat('porkchop');
    expect(capped.hunger).toBe(10);
    expect(capped.saturation).toBe(10); // 不超过当前 hunger
  });

  it('饱和度：exhaustion 先扣饱和度再扣饥饿', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.hunger = 20;
    s.saturation = 1;
    for (let i = 0; i < 250; i++) s.tick(0.1, { moving: true, sprinting: true, mining: false, underwater: false });
    expect(s.saturation).toBe(0);
    expect(s.hunger).toBe(20);

    const dry = new SurvivalState(new EventBus(), registry);
    dry.hunger = 20;
    dry.saturation = 0;
    for (let i = 0; i < 250; i++) dry.tick(0.1, { moving: true, sprinting: true, mining: false, underwater: false });
    expect(dry.saturation).toBe(0);
    expect(dry.hunger).toBe(19);
  });

  it('饱和度：回血门槛要求 saturation > 0', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.health = 10;
    s.hunger = 19;
    s.saturation = 0;
    const heals: number[] = [];
    const origHeal = s.heal.bind(s);
    s.heal = (a: number) => {
      heals.push(a);
      origHeal(a);
    };
    for (let i = 0; i < 200; i++) s.tick(0.1, { moving: false, sprinting: false, mining: false, underwater: false });
    expect(heals.length).toBe(0);
    expect(s.health).toBe(10);
  });

  it('饱和度：serialize / restore 往返与旧档缺省', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.hunger = 12;
    s.saturation = 3.2;
    const snap = s.serialize();
    expect(snap.saturation).toBe(3.2);
    const s2 = new SurvivalState(new EventBus(), registry);
    s2.restore(snap);
    expect(s2.saturation).toBe(3.2);
    const s3 = new SurvivalState(new EventBus(), registry);
    s3.saturation = 5;
    s3.restore({ health: 10, hunger: 10, breath: 15, inventory: [], spawn: { x: 0, y: 40, z: 0 } });
    expect(s3.saturation).toBe(MAX_HUNGER);
  });
});

// 确定性掉落（P02）：同 seed+source 可复现，概率 / 数量区间 / 条件可测
describe('确定性掉落 rollDrops', () => {
  const ctx = { seed: 20261115, source: 'b:3,20,5' };
  const specs = [
    { name: 'item:apple', chance: 0.5 },
    { name: 'item:fertilizer', chance: 1, min: 2, max: 4 },
  ];

  it('同 seed+source 必须产出完全一致', () => {
    expect(rollDrops(specs, ctx)).toEqual(rollDrops(specs, ctx));
  });
  it('chance 0 不掉落；chance 1 必掉落', () => {
    expect(rollDrops([{ name: 'x', chance: 0 }], ctx).length).toBe(0);
    expect(rollDrops([{ name: 'x', chance: 1 }], ctx).length).toBe(1);
  });
  it('数量区间 [2,4] 必须遵守且真的会变化', () => {
    const counts: number[] = [];
    for (let i = 0; i < 60; i++) {
      const got = rollDrops([{ name: 'x', chance: 1, min: 2, max: 4 }], { ...ctx, source: `b:${i},0,0` });
      counts.push(got[0].count);
    }
    expect(counts.every((c) => c >= 2 && c <= 4)).toBe(true);
    expect(new Set(counts).size).toBeGreaterThan(1);
  });
  it('nightOnly 白天不掉落', () => {
    expect(rollDrops([{ name: 'x', chance: 1, nightOnly: true }], { ...ctx, daylight: 1 }).length).toBe(0);
  });
  it('biome 条件不满足时不掉落', () => {
    expect(rollDrops([{ name: 'x', chance: 1, biome: 'forest' }], { ...ctx, biome: 'plains' }).length).toBe(0);
  });
});

// ---- 床与就寝规则（1.6.8-alpha.2 原版体验还原工程）----
describe('床与就寝规则', () => {
  it('夜晚窗口：日落到午夜、午夜到日出前；正午与黄昏不算夜晚', () => {
    expect(isNight(0.8)).toBe(true);
    expect(isNight(0.95)).toBe(true);
    expect(isNight(0.0)).toBe(true);
    expect(isNight(0.2)).toBe(true);
    expect(isNight(0.5)).toBe(false);
    expect(isNight(0.7)).toBe(false);
    // 归一化：越界与负值按模 1 处理
    expect(isNight(1.85)).toBe(true);
    expect(isNight(-0.2)).toBe(true);
  });

  it('nextDawn：日落后睡→次日清晨；午夜后睡→当天清晨', () => {
    expect(nextDawn(0.9)).toEqual({ dayTime: DAWN, dayDelta: 1 });
    expect(nextDawn(0.8)).toEqual({ dayTime: DAWN, dayDelta: 1 });
    expect(nextDawn(0.1)).toEqual({ dayTime: DAWN, dayDelta: 0 });
    expect(nextDawn(0.0)).toEqual({ dayTime: DAWN, dayDelta: 0 });
  });

  it('bedSpawn：落在床格中心、高度与床面一致', () => {
    expect(bedSpawn(3, 64, -2)).toEqual({ x: 3.5, y: 64, z: -1.5 });
  });

  it('SurvivalState.setSpawn：写入后可序列化往返，且不污染其他状态', () => {
    const s = new SurvivalState(new EventBus(), registry);
    s.addDrop('apple', 2);
    s.setSpawn({ x: 12.5, y: 70, z: -4.5 });
    const saved = s.serialize();
    expect(saved.spawn).toEqual({ x: 12.5, y: 70, z: -4.5 });
    const t = new SurvivalState(new EventBus(), registry);
    t.restore(saved);
    expect(t.spawn).toEqual({ x: 12.5, y: 70, z: -4.5 });
    expect(t.countKey('i:apple')).toBe(2);
  });
});

// ---- 刷怪门槛（1.6.8-alpha.2 原版体验还原工程 PR-2）----
describe('刷怪光照门槛与安全区', () => {
  it('有效光照：天空光按日照折算，与方块光取大', () => {
    expect(effectiveLight(15, 0, 1)).toBe(15);
    expect(effectiveLight(15, 0, 0)).toBe(0);
    expect(effectiveLight(4, 9, 1)).toBe(9);
    expect(effectiveLight(0, 3, 0.5)).toBe(3);
  });

  it('敌意生物只在足够暗的位置生成（阈值 7）', () => {
    // 满月夜晚的天空光按日照折算后趋近 0，可刷
    expect(canHostileSpawnAt(15, 0, 0)).toBe(true);
    expect(canHostileSpawnAt(8, 0, 0.1)).toBe(true);
    // 白天 / 火把旁不刷
    expect(canHostileSpawnAt(15, 0, 1)).toBe(false);
    expect(canHostileSpawnAt(0, 8, 0)).toBe(false);
    expect(canHostileSpawnAt(0, 7, 0)).toBe(true);
  });

  it('出生点安全区：中心 24 格内不刷，边界外可刷', () => {
    expect(isOutsideSafeZone(0, 0, 0, 0)).toBe(false);
    expect(isOutsideSafeZone(23, 0, 0, 0)).toBe(false);
    expect(isOutsideSafeZone(24, 0, 0, 0)).toBe(true);
    expect(isOutsideSafeZone(17, 17, 0, 0)).toBe(true); // 距离 ≈ 24.04
    // 半径可被调用方覆盖（联机等场景可调）
    expect(isOutsideSafeZone(5, 0, 0, 0, 8)).toBe(false);
    expect(isOutsideSafeZone(8, 0, 0, 0, 8)).toBe(true);
  });
});

// ---- 死亡掉落（1.6.8-alpha.2 原版体验还原工程 PR-3）----
describe('死亡掉落载荷', () => {
  it('keepInventory 关闭：死亡事件携带掉落栈，背包清空', () => {
    const ev = new EventBus();
    const s = new SurvivalState(ev, registry);
    s.keepInventory = false;
    s.addDrop('apple', 2);
    s.addDrop('dirt', 5);
    let payload: { lost?: { key: string; count: number }[]; itemsLost?: number } = {};
    ev.on('survival:death', (p: { lost?: { key: string; count: number }[]; itemsLost?: number }) => {
      payload = p;
    });
    s.damage(999, '测试');
    expect(s.dead).toBe(true);
    expect(payload.itemsLost).toBe(2);
    expect(payload.lost).toEqual([
      { key: 'i:apple', count: 2 },
      { key: 'b:5', count: 5 },
    ]);
    expect([...s.inventory.keys()]).toHaveLength(0);
  });

  it('keepInventory 开启：不产生掉落栈，背包保留', () => {
    const ev = new EventBus();
    const s = new SurvivalState(ev, registry);
    s.keepInventory = true;
    s.addDrop('apple', 3);
    let payload: { lost?: unknown[]; keepInventory?: boolean } = {};
    ev.on('survival:death', (p: { lost?: unknown[]; keepInventory?: boolean }) => {
      payload = p;
    });
    s.damage(999, '测试');
    expect(payload.lost).toEqual([]);
    expect(payload.keepInventory).toBe(true);
    expect(s.countKey('i:apple')).toBe(3);
  });
});
