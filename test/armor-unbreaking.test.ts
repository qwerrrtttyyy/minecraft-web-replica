/**
 * 护甲耐久 × 耐久魔咒（P5-9，Vitest 纯逻辑）。
 *
 * 覆盖 armor 受击损耗路径接入 Unbreaking 后的边界：
 *  - 无附魔 = 原损耗（每槽 max(1, floor(原伤害 / 4))）；
 *  - L 级豁免逐次与确定性序列一致（rolls 计数、L/(L+1) 阈值）；
 *  - 同种子同附魔的两次宿主结果完全一致（确定性）；
 *  - rolls 随存档持久化，往返后接着同一序列继续；
 *  - 耐久耗尽 / 坏甲离槽语义不变（豁免只推迟，不消除）。
 *
 * 宿主与生产同口径：core:tools / core:armor / core:enchanting 三插件共用同一
 * EnchantState / EquipmentState / seed（见 src/bootstrap/entities.ts）。
 */
import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import { EnchantState, unbreakingRoll, unbreakingSkipChance } from '../src/player/enchanting';
import { equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { SurvivalState } from '../src/player/survival';
import { armorPlugin } from '../src/plugins/builtin/armor';
import { enchantingPlugin } from '../src/plugins/builtin/enchanting';
import { toolsPlugin } from '../src/plugins/builtin/tools';
import type { PluginContext } from '../src/services/plugins';
import { EXTENSION_POINTS, ExtensionRegistry } from '../src/services/plugins/extensions';
import { createPluginStorage, MemoryPluginStorageProvider, type PluginStorage } from '../src/services/plugins/storage';

interface Host {
  events: EventBus;
  ext: ExtensionRegistry;
  survival: SurvivalState;
  ench: EnchantState;
  armorEq: EquipmentState;
}

function makeHost(seed: number): Host {
  const events = new EventBus();
  const registry = { get: (id: number) => ({ id, name: 'air' }) } as never;
  const ext = new ExtensionRegistry();
  const survival = new SurvivalState(events, registry, ext);
  survival.mode = 'survival';
  const ench = new EnchantState();
  const armorEq = new EquipmentState(events);
  const storage: PluginStorage = createPluginStorage(new MemoryPluginStorageProvider(), 'test:armor-unbreaking');
  const deps = { seed, enchanting: ench, toolEquipment: new EquipmentState(events), armorEquipment: armorEq, survival };
  const ctx = {
    events,
    extensions: ext,
    storage,
    services: { require: () => deps },
    onDispose: () => {},
  } as unknown as PluginContext;
  toolsPlugin.setup?.(ctx);
  armorPlugin.setup?.(ctx);
  enchantingPlugin.setup?.(ctx);
  return { events, ext, survival, ench, armorEq };
}

const IRON_SLOT_KIND = {
  head: 'iron_helmet',
  chest: 'iron_chestplate',
  legs: 'iron_leggings',
  feet: 'iron_boots',
} as const;

function equipIronArmor(h: Host): void {
  for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
    const id = IRON_SLOT_KIND[slot];
    h.armorEq.equip(slot, id, equipmentDef(id)!.durability);
  }
}

/** 模拟一次 attack 受击；高血量避免死亡中断测试序列 */
function hit(h: Host, amount = 10): void {
  h.survival.health = 100000;
  h.survival.damage(amount, '测试', false, 'attack');
}

const durOf = (h: Host, kind: keyof typeof IRON_SLOT_KIND): number | null => {
  const eq = h.armorEq.slots[kind];
  return eq ? eq.durability : null;
};

describe('护甲耐久接入耐久魔咒（P5-9）', () => {
  it('无附魔 = 原损耗：每槽扣 max(1, floor(10 / 4)) = 2，且不消耗 roll', () => {
    const h = makeHost(2024);
    equipIronArmor(h);
    hit(h);
    for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
      const id = IRON_SLOT_KIND[slot];
      expect(durOf(h, slot)).toBe(equipmentDef(id)!.durability - 2);
      expect(h.ench.record(`i:${id}`)).toBeUndefined(); // 无附魔不产生豁免计数
    }
  });

  it('耐久 III 胸甲：逐次结果与确定性序列一致，其余甲片照常扣除', () => {
    const seed = 987654;
    const h = makeHost(seed);
    equipIronArmor(h);
    const key = 'i:iron_chestplate';
    h.ench.applyEnchant(key, 'unbreaking', 3);

    let expectedChest = equipmentDef('iron_chestplate')!.durability;
    let expectedSkips = 0;
    const hits = 40;
    for (let roll = 1; roll <= hits; roll += 1) {
      const skip = unbreakingRoll(seed, 'local', key, roll) < unbreakingSkipChance(3);
      if (skip) {
        expectedSkips += 1;
        continue;
      }
      expectedChest -= 2;
    }
    expect(expectedSkips).toBeGreaterThan(0); // 固定种子下 40 次里确实有豁免

    for (let i = 0; i < hits; i += 1) hit(h);

    expect(durOf(h, 'chest')).toBe(expectedChest);
    for (const slot of ['head', 'legs', 'feet'] as const) {
      const id = IRON_SLOT_KIND[slot];
      expect(durOf(h, slot)).toBe(equipmentDef(id)!.durability - 2 * hits);
    }
    expect(h.ench.record(key)!.rolls).toBe(hits);
  });

  it('同种子确定性：两个宿主同附同序列，结果逐槽一致', () => {
    const seed = 31337;
    const a = makeHost(seed);
    const b = makeHost(seed);
    equipIronArmor(a);
    equipIronArmor(b);
    a.ench.applyEnchant('i:iron_helmet', 'unbreaking', 2);
    a.ench.applyEnchant('i:iron_chestplate', 'unbreaking', 3);
    b.ench.applyEnchant('i:iron_helmet', 'unbreaking', 2);
    b.ench.applyEnchant('i:iron_chestplate', 'unbreaking', 3);
    for (let i = 0; i < 25; i += 1) {
      hit(a);
      hit(b);
    }
    for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
      expect(durOf(a, slot)).toBe(durOf(b, slot));
    }
  });

  it('rolls 随存档持久化：往返后接着同一序列继续判定', () => {
    const seed = 555;
    const a = makeHost(seed);
    equipIronArmor(a);
    a.ench.applyEnchant('i:iron_boots', 'unbreaking', 3);
    for (let i = 0; i < 7; i += 1) hit(a);

    const save = { data: {} as Record<string, unknown> };
    a.ext.emit(EXTENSION_POINTS.SAVE_COLLECT, save);

    const b = makeHost(seed);
    equipIronArmor(b);
    b.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, save);
    expect(b.ench.record('i:iron_boots')!.rolls).toBe(7);

    // 再各打 5 次：两端剩余耐久应一致（同 seed / 同 rolls 起点）
    for (let i = 0; i < 5; i += 1) {
      hit(a);
      hit(b);
    }
    expect(durOf(a, 'feet')).toBe(durOf(b, 'feet'));
  });

  it('耐久耗尽处理不变：无附魔一击超限即坏甲离槽并清背包条目', () => {
    const h = makeHost(1);
    h.armorEq.equip('head', 'iron_helmet', 1);
    const broken: Array<{ id?: string; source?: string }> = [];
    h.events.on('equipment:broken', (p) => broken.push(p));
    hit(h);
    expect(h.armorEq.slots.head).toBeNull();
    expect(broken.some((p) => p.id === 'iron_helmet' && p.source === 'armor')).toBe(true);
    expect(h.armorEq.durabilityOf('i:iron_helmet')).toBeNull();
  });

  it('豁免只推迟耗尽：耐久 1 的盔在第 1 次豁免后存活，下一次未豁免即破损', () => {
    // 选一个首投即豁免的种子（确定性选择，不引入运行时随机）
    let seed = 1;
    const key = 'i:iron_helmet';
    while (unbreakingRoll(seed, 'local', key, 1) >= unbreakingSkipChance(3)) seed += 1;
    const h = makeHost(seed);
    h.armorEq.equip('head', 'iron_helmet', 1);
    h.ench.applyEnchant(key, 'unbreaking', 3);

    hit(h); // 第 1 投豁免 → 不扣
    expect(h.armorEq.slots.head?.durability).toBe(1);
    hit(h); // 第 2 投（该种子下不排除豁免，这里按实际序列断言最终语义）
    const secondSkipped = unbreakingRoll(seed, 'local', key, 2) < unbreakingSkipChance(3);
    if (secondSkipped) {
      expect(h.armorEq.slots.head?.durability).toBe(1);
    } else {
      expect(h.armorEq.slots.head).toBeNull(); // 耗尽即坏甲，语义与无附魔一致
    }
  });
});
