/**
 * 「生存模式更新」（v1.6.14）S5 死亡掉落闭环回归。
 *
 * 覆盖：keepInventory=false 时甲槽装备带耐久实体化掉落（core:armor）、
 * 手持 / 背包工具武器的当前耐久入暂存（core:tools），以及拾取时按 id 取回耐久写回装备表；
 * keepInventory=true 与创造模式不产生任何装备掉落。
 */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events';
import { clearDeathDrops, stashGearDurability, takeStashedDurability } from '../src/player/deathDrops';
import { equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { SurvivalState } from '../src/player/survival';
import { armorPlugin } from '../src/plugins/builtin/armor';
import { toolsPlugin } from '../src/plugins/builtin/tools';
import type { PluginContext } from '../src/services/plugins';
import { ExtensionRegistry } from '../src/services/plugins/extensions';
import { createPluginStorage, MemoryPluginStorageProvider, type PluginStorage } from '../src/services/plugins/storage';

interface Host {
  events: EventBus;
  survival: SurvivalState;
  toolEq: EquipmentState;
  armorEq: EquipmentState;
  spawned: { name: string; count: number; x: number; y: number; z: number; source?: string }[];
}

function makeHost(): Host {
  const events = new EventBus();
  const registry = { get: (id: number) => ({ id, name: 'air' }) } as never;
  const ext = new ExtensionRegistry();
  const survival = new SurvivalState(events, registry, ext);
  survival.mode = 'survival';
  const toolEq = new EquipmentState(events);
  const armorEq = new EquipmentState(events);
  const storage: PluginStorage = createPluginStorage(new MemoryPluginStorageProvider(), 'test:death-drops');
  const spawned: Host['spawned'] = [];
  const deps = {
    seed: 2026,
    enchanting: new EquipmentState(events) as never,
    toolEquipment: toolEq,
    armorEquipment: armorEq,
    survival,
    player: { pos: { x: 3.5, y: 64, z: -2.5 } },
    drops: {
      spawn: (name: string, count: number, x: number, y: number, z: number, source?: string) => {
        spawned.push({ name, count, x, y, z, source });
      },
    },
  };
  const ctx = {
    events,
    extensions: ext,
    storage,
    services: { require: () => deps },
    onDispose: () => {},
  } as unknown as PluginContext;
  toolsPlugin.setup?.(ctx);
  armorPlugin.setup?.(ctx);
  return { events, survival, toolEq, armorEq, spawned };
}

const ARMOR_IDS = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'] as const;

describe('死亡装备耐久暂存', () => {
  it('同 id 先进先出，未知 id 返回 undefined，clear 全清', () => {
    clearDeathDrops();
    stashGearDurability('iron_sword', 50);
    stashGearDurability('iron_sword', 40);
    expect(takeStashedDurability('iron_sword')).toBe(50);
    expect(takeStashedDurability('iron_sword')).toBe(40);
    expect(takeStashedDurability('iron_sword')).toBeUndefined();
    expect(takeStashedDurability('diamond_pickaxe')).toBeUndefined();

    stashGearDurability('iron_sword', 10);
    clearDeathDrops();
    expect(takeStashedDurability('iron_sword')).toBeUndefined();
  });

  it('非正数耐久不入队', () => {
    clearDeathDrops();
    stashGearDurability('iron_sword', 0);
    stashGearDurability('iron_sword', -3);
    expect(takeStashedDurability('iron_sword')).toBeUndefined();
  });
});

describe('死亡掉落闭环', () => {
  it('keepInventory=false：四件甲带当前耐久掉落，甲槽清空，耐久可按 id 取回', () => {
    clearDeathDrops();
    const h = makeHost();
    ARMOR_IDS.forEach((id, i) => {
      const def = equipmentDef(id)!;
      h.armorEq.equip((['head', 'chest', 'legs', 'feet'] as const)[i], id, def.durability - (i + 1));
    });

    h.survival.damage(9999, '测试', false, 'other');

    expect(h.survival.dead).toBe(true);
    const names = h.spawned.map((s) => s.name).sort();
    expect(names).toEqual(ARMOR_IDS.map((id) => `item:${id}`).sort());
    // 掉落点统一在死亡位置上方，来源标记 death
    for (const s of h.spawned) {
      expect(s.count).toBe(1);
      expect(s.y).toBe(64.4);
      expect(s.source).toBe('death');
    }
    const slots = ['head', 'chest', 'legs', 'feet'] as const;
    expect(slots.every((slot) => h.armorEq.slots[slot] === null)).toBe(true);

    // 模拟组装根拾取路径：取回耐久并写回对应装备表
    const chest = takeStashedDurability('iron_chestplate');
    expect(chest).toBe(equipmentDef('iron_chestplate')!.durability - 2);
    h.armorEq.setDurability('i:iron_chestplate', chest!);
    expect(h.armorEq.durabilityOf('i:iron_chestplate')).toBe(chest);
  });

  it('手持工具的当前耐久随背包掉落物一起保留（暂存按 id 取回）', () => {
    clearDeathDrops();
    const h = makeHost();
    h.survival.addItem('iron_sword', 1);
    h.toolEq.initDurability('i:iron_sword', 'iron_sword');
    h.toolEq.setDurability('i:iron_sword', 123);

    h.survival.damage(9999, '测试', false, 'other');

    expect([...h.survival.inventory.keys()]).toHaveLength(0);
    expect(h.toolEq.durabilityOf('i:iron_sword')).toBeNull();
    expect(takeStashedDurability('iron_sword')).toBe(123);
  });

  it('keepInventory=true：甲槽与工具耐久都不掉、不清', () => {
    clearDeathDrops();
    const h = makeHost();
    h.survival.keepInventory = true;
    h.armorEq.equip('head', 'iron_helmet', 7);
    h.survival.addItem('iron_sword', 1);
    h.toolEq.setDurability('i:iron_sword', 88);

    h.survival.damage(9999, '测试', false, 'other');

    expect(h.spawned).toHaveLength(0);
    expect(h.armorEq.slots.head?.id).toBe('iron_helmet');
    expect(h.toolEq.durabilityOf('i:iron_sword')).toBe(88);
    expect(takeStashedDurability('iron_helmet')).toBeUndefined();
  });
});
