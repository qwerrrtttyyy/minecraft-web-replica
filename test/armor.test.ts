/**
 * 迁移自 test/armor-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import type { EquipmentSave } from '../src/player/equipmentState';
import { SurvivalState } from '../src/player/survival';
import { armorPlugin } from '../src/plugins/builtin/armor';
import type { PluginContext } from '../src/services/plugins';
import { EXTENSION_POINTS, ExtensionRegistry, type UseItemPayload } from '../src/services/plugins/extensions';
import { createPluginStorage, MemoryPluginStorageProvider, type PluginStorage } from '../src/services/plugins/storage';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('armor', () => {
  it('全部断言', async () => {
    /**
     * 护甲插件回归（纯逻辑）：
     *  - EquipmentState：4 甲槽 / 耐久 / 序列化对称 / 旧档清空
     *  - combat:damage-incoming 管道扩展点：减伤曲线 0/10/20 点、上限截断
     *  - 卸载（unregisterOwner）后伤害路径零行为变化
     */
    const assert = await import('node:assert');
    const {
      ExtensionRegistry,
      EXTENSION_POINTS: { COMBAT_DAMAGE_INCOMING },
    } = await import('../src/services/plugins/extensions');
    const { EquipmentState } = await import('../src/player/equipmentState');
    const { equipmentDef } = await import('../src/player/equipment');
    const { SurvivalState } = await import('../src/player/survival');
    const { EventBus } = await import('../src/core/events');

    let passed = 0;
    const ok = (name, cond, detail = '') => {
      assert.ok(cond, `${name}${detail ? ' — ' + detail : ''}`);
      passed++;
    };

    // ---------- 定义表 ----------
    ok('装备定义表非空且可查询', equipmentDef('iron_chestplate')?.slot === 'chest');
    ok(
      '盔甲定义带护甲点数与耐久',
      equipmentDef('iron_chestplate').armor > 0 && equipmentDef('iron_chestplate').durability > 0,
    );

    // ---------- EquipmentState ----------
    const ev = new EventBus();
    const eq = new EquipmentState(ev);
    let changes = 0;
    ev.on('equipment:change', () => changes++);
    const def = equipmentDef('iron_chestplate');
    ok('穿戴成功且派发 change', eq.equip('chest', 'iron_chestplate', def.durability) && changes === 1);
    ok('护甲点数汇总', eq.armorPoints === def.armor);
    const broken = eq.damageArmor(1);
    ok('受击扣甲耐久且未损坏', broken.length === 0 && eq.slots.chest.durability === def.durability - 1);
    const saved = eq.serialize();
    const eq2 = new EquipmentState(new EventBus());
    eq2.restore(saved);
    ok(
      '序列化往返对称',
      eq2.slots.chest?.id === 'iron_chestplate' && eq2.slots.chest?.durability === def.durability - 1,
    );
    eq2.restore(undefined);
    ok('旧档（无字段）恢复后清空不残留', eq2.slots.chest === null && eq2.armorPoints === 0);

    // ---------- 减伤管道 ----------
    const registry = { get: (id) => ({ id, name: id === 5 ? 'dirt' : 'air' }) };
    const events = new EventBus();

    /** 构造一个 SurvivalState + 仿 armor 插件注册的减伤处理器 */
    function makeSurvivalWithArmor() {
      const ext = new ExtensionRegistry();
      const s = new SurvivalState(events, registry, ext);
      s.mode = 'survival';
      const armor = { points: 0 };
      ext.register(COMBAT_DAMAGE_INCOMING, 'core:armor', (payload) => {
        const p = Math.min(20, armor.points);
        if (p <= 0) return undefined;
        return { amount: payload.amount * (1 - 0.04 * p) };
      });
      return { s, armor, ext };
    }

    // 0 点：零行为变化
    {
      const { s, ext } = makeSurvivalWithArmor();
      s.damage(10, '测试');
      ok('0 护甲点：伤害不变', s.health === 10);
      ext.dispose();
    }
    // 10 点 → 60% 伤害；20 点 → 80% 减伤
    {
      const { s, armor, ext } = makeSurvivalWithArmor();
      armor.points = 10;
      s.damage(10, '测试');
      ok('10 护甲点：伤害打 6 折', s.health === 20 - 6, `health=${s.health}`);
      armor.points = 20;
      s.damage(10, '测试', false);
      ok('20 护甲点：减伤 80%（截断生效）', s.health === 20 - 6 - 2, `health=${s.health}`);
      ext.dispose();
    }
    // 卸载后零残留
    {
      const { s, armor, ext } = makeSurvivalWithArmor();
      armor.points = 20;
      ext.unregisterOwner('core:armor');
      s.damage(10, '测试');
      ok('插件卸载后伤害路径与未安装完全一致', s.health === 10);
      ext.dispose();
    }
    // reduce 错误隔离：抛错处理器被跳过，其余照常
    {
      const ext = new ExtensionRegistry();
      ext.register(COMBAT_DAMAGE_INCOMING, 'bad:plugin', () => {
        throw new Error('boom');
      });
      ext.register(COMBAT_DAMAGE_INCOMING, 'good:plugin', (p) => ({ amount: p.amount / 2 }));
      const s = new SurvivalState(events, registry, ext);
      s.mode = 'survival';
      s.damage(10, '测试');
      ok('抛错处理器被隔离，其余处理器照常改写', s.health === 15, `health=${s.health}`);
      ext.dispose();
    }

    console.log(`PASS 护甲插件回归：${passed} 组断言全部通过`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});

// ==================== A2-6 穿戴闭环（真插件接入，非内联模拟） ====================

describe('armor closure（A2-6）', () => {
  interface World {
    events: EventBus;
    ext: ExtensionRegistry;
    survival: SurvivalState;
    storage: PluginStorage;
    ctx: PluginContext;
  }

  /** 构造真实的 armor 插件 + 最小化宿主（EventBus / 扩展注册表 / 生存状态 / 内存存储） */
  function makeWorld(): World {
    const events = new EventBus();
    const registry = { get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }) } as never;
    const ext = new ExtensionRegistry();
    const survival = new SurvivalState(events, registry, ext);
    survival.mode = 'survival';
    const storage = createPluginStorage(new MemoryPluginStorageProvider(), 'test:core:armor');
    const deps = { survival };
    const ctx = {
      events,
      extensions: ext,
      storage,
      services: { require: () => deps },
      onDispose: () => {},
    } as unknown as PluginContext;
    armorPlugin.setup?.(ctx);
    return { events, ext, survival, storage, ctx };
  }

  /** 模拟右键：经 player:use-item 管道分发（与 player.ts resolveUseItem 同语义） */
  const useItem = (w: World, id: string): UseItemPayload =>
    w.ext.reduce<UseItemPayload>(EXTENSION_POINTS.PLAYER_USE_ITEM, {
      stack: { kind: 'item', id },
      key: `i:${id}`,
      handled: false,
    }).payload;

  /** 模拟存档袋收账：返回本插件写入袋的装备数据 */
  const collectBag = (w: World): EquipmentSave => {
    const payload = { data: {} as Record<string, unknown> };
    w.ext.emit(EXTENSION_POINTS.SAVE_COLLECT, payload);
    return payload.data['core:armor'] as EquipmentSave;
  };

  it('右键穿戴：扣背包、填甲槽、截断默认流程；同槽互换旧甲退回背包；非盔甲不接管', () => {
    const w = makeWorld();
    const changes: Array<{ slot: string | null; id: string | null; durability: number }> = [];
    w.events.on('equipment:change', (p) => changes.push({ ...p }));

    w.survival.addItem('iron_chestplate');
    const first = useItem(w, 'iron_chestplate');
    expect(first.handled).toBe(true);
    expect(w.survival.countKey('i:iron_chestplate')).toBe(0);

    w.survival.addItem('diamond_chestplate');
    const second = useItem(w, 'diamond_chestplate');
    expect(second.handled).toBe(true);
    expect(w.survival.countKey('i:iron_chestplate')).toBe(1); // 旧铁甲退回背包
    expect(w.survival.countKey('i:diamond_chestplate')).toBe(0);

    // 非盔甲物品（剑）不接管，handled 保持 false，交还默认放置 / 进食流程
    w.survival.addItem('iron_sword');
    expect(useItem(w, 'iron_sword').handled).toBe(false);

    // 同槽互换会先发一条 id: null 的 change（unequip 既有语义），再发新甲入槽
    const chestEquips = changes.filter((c) => c.slot === 'chest');
    expect(chestEquips.map((c) => c.id)).toEqual(['iron_chestplate', null, 'diamond_chestplate']);
  });

  it('减伤只作用攻击 / 爆炸：摔落、冻伤等环境伤害原值落账', () => {
    const w = makeWorld();
    w.survival.addItem('diamond_chestplate'); // 8 点护甲
    useItem(w, 'diamond_chestplate');
    w.survival.damage(10, '怪物', false, 'attack');
    expect(w.survival.health).toBeCloseTo(20 - 10 * 0.68, 5); // 8 点 × 4% = 32% 减伤

    const w2 = makeWorld();
    w2.survival.addItem('diamond_chestplate');
    useItem(w2, 'diamond_chestplate');
    w2.survival.damage(10, '摔落', false, 'fall');
    expect(w2.survival.health).toBe(10);
    w2.survival.damage(2, '冻伤', false, 'freeze');
    expect(w2.survival.health).toBe(8);
  });

  it('受击每槽扣 max(1, floor(原伤害/4))：20 点攻击扣 5 耐久（按减伤前口径）', () => {
    const w = makeWorld();
    const changes: Array<{ slot: string | null; durability: number }> = [];
    w.events.on('equipment:change', (p) => changes.push({ slot: p.slot, id: p.id, durability: p.durability }));
    w.survival.addItem('iron_chestplate'); // 耐久 240
    useItem(w, 'iron_chestplate');
    w.survival.damage(20, '怪物', false, 'attack');
    const chest = changes.filter((c) => c.slot === 'chest');
    expect(chest.at(-1)?.durability).toBe(240 - 5);
    // 减伤后落账口径：6 点护甲 → 20 × 0.76
    expect(w.survival.health).toBeCloseTo(20 - 20 * 0.76, 5);
  });

  it('坏甲离槽且同 id 新甲不继承旧耐久（背包条目销毁）', async () => {
    const w = makeWorld();
    const broken: Array<{ id: string; source: string }> = [];
    w.events.on('equipment:broken', (p) => broken.push({ ...p }));
    // 旧全局存储里只剩余 1 点耐久的铁胸甲，迁移后穿上
    w.storage.set('equipment', { slots: { chest: ['iron_chestplate', 1] }, durability: [] });
    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, { data: {} });
    // 10 点攻击：耐久 1 - max(1, floor(10/4)) = -1 → 坏甲离槽
    w.survival.damage(10, '怪物', false, 'attack');
    expect(broken).toEqual([{ id: 'iron_chestplate', source: 'armor' }]);
    const save = collectBag(w);
    expect(save.slots.chest).toBeUndefined();
    // 重新拾取同 id：新甲从满耐久起计，不继承坏甲的 1 点残留
    w.survival.addItem('iron_chestplate');
    const p = useItem(w, 'iron_chestplate');
    expect(p.handled).toBe(true);
    const save2 = collectBag(w);
    expect(save2.slots.chest?.[1]).toBe(240);
  });

  it('keepInventory=false 死亡清空甲槽；true 时保留（用不碎甲的致死伤害区分）', () => {
    const drop = () => {
      const w = makeWorld();
      w.survival.addItem('iron_chestplate');
      useItem(w, 'iron_chestplate');
      return w;
    };
    // 40 点攻击：减伤后 30.4 点足以致死，但每槽仅扣 floor(40/4)=10 耐久，甲未碎
    const lost = drop();
    lost.survival.keepInventory = false;
    lost.survival.damage(40, '怪物', false, 'attack');
    expect(lost.survival.dead).toBe(true);
    expect(collectBag(lost).slots).toEqual({});

    const kept = drop();
    kept.survival.keepInventory = true;
    kept.survival.damage(40, '怪物', false, 'attack');
    expect(kept.survival.dead).toBe(true);
    expect(collectBag(kept).slots.chest?.[0]).toBe('iron_chestplate');
    expect(collectBag(kept).slots.chest?.[1]).toBe(240 - 10);
  });

  it('袋存档往返对称；换到无装备的新世界时甲槽清空不残留（串档修复）', () => {
    const w = makeWorld();
    w.survival.addItem('iron_chestplate');
    useItem(w, 'iron_chestplate');
    w.survival.damage(20, '怪物', false, 'attack'); // 240 → 235
    const save = collectBag(w);
    expect(save.slots.chest?.[0]).toBe('iron_chestplate');
    expect(save.slots.chest?.[1]).toBe(235);

    // 同袋恢复 → 再收账，状态一致
    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, { data: { 'core:armor': save } });
    expect(collectBag(w).slots.chest?.[1]).toBe(235);

    // 新世界（袋里无本插件键）→ 清空，不残留上个世界的装备
    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, { data: {} });
    expect(collectBag(w).slots).toEqual({});
  });

  it('旧 ctx.storage 一次性迁移进世界袋并删除源键', () => {
    const w = makeWorld();
    w.storage.set('equipment', { slots: { chest: ['iron_chestplate', 100] }, durability: [] });
    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, { data: {} });
    expect(w.storage.get('equipment')).toBeUndefined(); // 迁移后源键删除
    const save = collectBag(w);
    expect(save.slots.chest).toEqual(['iron_chestplate', 100]);
  });

  it('停用（unregisterOwner）后伤害路径与未安装完全一致', () => {
    const w = makeWorld();
    w.survival.addItem('diamond_chestplate');
    useItem(w, 'diamond_chestplate');
    w.ext.unregisterOwner('core:armor');
    w.survival.damage(10, '怪物', false, 'attack');
    expect(w.survival.health).toBe(10);
    w.ext.dispose();
  });
});
