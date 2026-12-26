/**
 * A2-7 core:tools 工具档位回归：规则表覆盖 / 挖掘门槛 / 剑伤 / 手持耐久 / 袋存档 / 停用零残留。
 */

import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import type { EquipmentSave } from '../src/player/equipmentState';
import { SurvivalState } from '../src/player/survival';
import { BLOCK_HARVEST_TIERS, blockToolRule, toolTierOf } from '../src/player/toolRules';
import { toolsPlugin } from '../src/plugins/builtin/tools';
import type { PluginContext } from '../src/services/plugins';
import {
  type AttackPayload,
  EXTENSION_POINTS,
  ExtensionRegistry,
  type MiningPayload,
} from '../src/services/plugins/extensions';
import { createPluginStorage, MemoryPluginStorageProvider, type PluginStorage } from '../src/services/plugins/storage';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

describe('tools（A2-7 core:tools）', () => {
  interface World {
    events: EventBus;
    ext: ExtensionRegistry;
    survival: SurvivalState;
    storage: PluginStorage;
    ctx: PluginContext;
  }

  /** 构造真实的 tools 插件 + 最小化宿主（EventBus / 扩展注册表 / 生存状态 / 内存存储） */
  function makeWorld(): World {
    const events = new EventBus();
    const registry = { get: (id: number) => ({ id, name: id === 5 ? 'dirt' : 'air' }) } as never;
    const ext = new ExtensionRegistry();
    const survival = new SurvivalState(events, registry, ext);
    survival.mode = 'survival';
    const storage = createPluginStorage(new MemoryPluginStorageProvider(), 'test:core:tools');
    const deps = { survival };
    const ctx = {
      events,
      extensions: ext,
      storage,
      services: { require: () => deps },
      onDispose: () => {},
    } as unknown as PluginContext;
    toolsPlugin.setup?.(ctx);
    return { events, ext, survival, storage, ctx };
  }

  /** 模拟一次挖掘结算（player.ts resolveMining 同语义；徒手基准 hardness × 1.1） */
  const mine = (w: World, block: string, sound: string, toolId: string | null, hardness = 3): MiningPayload =>
    w.ext.reduce<MiningPayload>(EXTENSION_POINTS.PLAYER_MINING, {
      block,
      hardness,
      sound,
      toolId,
      time: hardness * 1.1,
      harvest: true,
    }).payload;

  /** 模拟一次近战结算（player.ts resolveAttack 同语义；徒手基准 3） */
  const attack = (w: World, toolId: string | null): AttackPayload =>
    w.ext.reduce<AttackPayload>(EXTENSION_POINTS.PLAYER_ATTACK, { amount: 3, toolId, target: 'zombie' }).payload;

  /** 模拟存档袋收账：返回本插件写入袋的手持耐久数据 */
  const collectBag = (w: World): EquipmentSave => {
    const payload = { data: {} as Record<string, unknown> };
    w.ext.emit(EXTENSION_POINTS.SAVE_COLLECT, payload);
    return payload.data['core:tools'] as EquipmentSave;
  };

  it('规则表：全部内置方块都有工具归属（材质推断），矿石 / 黑曜石带采集等级', () => {
    const registry = new BlockRegistry();
    registerBuiltinBlocks(registry);
    const blocks = registry.all();
    expect(blocks.length).toBeGreaterThan(170);
    for (const def of blocks) {
      if (def.id === 0) continue;
      const rule = blockToolRule(def.name, def.sound);
      expect(rule).toBeTruthy();
      expect(rule.harvestTier).toBe(BLOCK_HARVEST_TIERS[def.name] ?? 0);
    }
    expect(blockToolRule('stone', 'stone').tool).toBe('pickaxe');
    expect(blockToolRule('dirt', 'dirt').tool).toBe('shovel');
    expect(blockToolRule('sand', 'sand').tool).toBe('shovel');
    expect(blockToolRule('oak_log', 'wood').tool).toBe('axe');
    expect(blockToolRule('tall_grass', 'plant').tool).toBeNull();
    expect(BLOCK_HARVEST_TIERS.coal_ore).toBe(1);
    expect(BLOCK_HARVEST_TIERS.iron_ore).toBe(2);
    expect(BLOCK_HARVEST_TIERS.diamond_ore).toBe(3);
    expect(BLOCK_HARVEST_TIERS.obsidian).toBe(4);
    expect(toolTierOf('wooden_pickaxe')).toBe(1);
    expect(toolTierOf('stone_pickaxe')).toBe(2);
    expect(toolTierOf('copper_pickaxe')).toBe(2);
    expect(toolTierOf('iron_pickaxe')).toBe(3);
    expect(toolTierOf('diamond_pickaxe')).toBe(4);
    expect(toolTierOf('iron_sword')).toBe(0); // 剑不参与采集档位
    expect(toolTierOf(null)).toBe(0);
  });

  it('采集等级门槛（默认开）：徒手 / 低档无掉落且耗时 ×3.3，达标镐加速掉落；无档位方块不受限', () => {
    const w = makeWorld();
    const bare = mine(w, 'iron_ore', 'stone', null);
    expect(bare.harvest).toBe(false);
    expect(bare.time).toBeCloseTo(3.3 * 3.3, 6);
    const wooden = mine(w, 'iron_ore', 'stone', 'wooden_pickaxe');
    expect(wooden.harvest).toBe(false); // 木镐（档 1）低于铁矿石需求（档 2）
    const wrongKind = mine(w, 'iron_ore', 'stone', 'iron_axe');
    expect(wrongKind.harvest).toBe(false); // 档位够（铁 3）但工具不对口：仍无掉落
    expect(wrongKind.time).toBeCloseTo(3.3 * 3.3, 6);
    const stone = mine(w, 'iron_ore', 'stone', 'stone_pickaxe');
    expect(stone.harvest).toBe(true);
    expect(stone.time).toBeCloseTo(3.3 / 4, 6); // 徒手 3.3 / 石镐倍率 4
    expect(mine(w, 'obsidian', 'stone', 'iron_pickaxe').harvest).toBe(false);
    expect(mine(w, 'obsidian', 'stone', 'diamond_pickaxe').harvest).toBe(true);
    const dirt = mine(w, 'dirt', 'dirt', null, 0.6);
    expect(dirt.harvest).toBe(true);
    expect(dirt.time).toBeCloseTo(0.6 * 1.1, 6); // 无档位方块徒手不受限（徒手基准 hardness × 1.1）
    const wrongTool = mine(w, 'dirt', 'dirt', 'stone_pickaxe');
    expect(wrongTool.harvest).toBe(true);
    expect(wrongTool.time).toBeCloseTo(3.3, 6); // 错工具不加速，也不惩罚
  });

  it('requireCorrectTool 关闭：未达标也可掉落，只保留对口加速', () => {
    const global = globalThis as Record<string, unknown>;
    const previous = global.localStorage;
    global.localStorage = {
      getItem: () => JSON.stringify({ requireCorrectTool: false }),
      setItem: () => {},
      removeItem: () => {},
    };
    try {
      const w = makeWorld();
      const bare = mine(w, 'iron_ore', 'stone', null);
      expect(bare.harvest).toBe(true); // 门槛关闭：徒手也掉落
      expect(bare.time).toBeCloseTo(3.3, 6);
      const stone = mine(w, 'iron_ore', 'stone', 'stone_pickaxe');
      expect(stone.harvest).toBe(true);
      expect(stone.time).toBeCloseTo(3.3 / 4, 6); // 加速仍在
    } finally {
      if (previous === undefined) delete global.localStorage;
      else global.localStorage = previous;
    }
  });

  it('攻击：剑按档位加伤，工具与徒手保持基础 3', () => {
    const w = makeWorld();
    expect(attack(w, 'iron_sword').amount).toBe(6);
    expect(attack(w, 'wooden_sword').amount).toBe(4);
    expect(attack(w, 'iron_pickaxe').amount).toBe(3); // 非武器不加伤
    expect(attack(w, null).amount).toBe(3);
  });

  it('挖掘 / 攻击完成扣手持耐久；坏损自动从背包移除', () => {
    const w = makeWorld();
    w.survival.addItem('wooden_pickaxe'); // 耐久 59
    w.ext.emit(EXTENSION_POINTS.PLAYER_USED_TOOL, {
      toolId: 'wooden_pickaxe',
      key: 'i:wooden_pickaxe',
      action: 'mine',
    });
    expect(collectBag(w).durability).toContainEqual(['i:wooden_pickaxe', 58]);

    // 坏损路径：袋里恢复到 1 点耐久 → 再用一次 → 破碎并从背包移除
    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, {
      data: { 'core:tools': { slots: {}, durability: [['i:wooden_pickaxe', 1]] } },
    });
    w.ext.emit(EXTENSION_POINTS.PLAYER_USED_TOOL, {
      toolId: 'wooden_pickaxe',
      key: 'i:wooden_pickaxe',
      action: 'mine',
    });
    expect(w.survival.countKey('i:wooden_pickaxe')).toBe(0);
    expect(collectBag(w).durability).toEqual([]); // 坏损条目销毁
  });

  it('手持耐久随世界存档：袋往返对称；keepInventory=false 死亡清空', () => {
    const w = makeWorld();
    w.survival.addItem('iron_pickaxe'); // 耐久 250
    w.ext.emit(EXTENSION_POINTS.PLAYER_USED_TOOL, {
      toolId: 'iron_pickaxe',
      key: 'i:iron_pickaxe',
      action: 'attack',
    });
    const save = collectBag(w);
    expect(save.durability).toContainEqual(['i:iron_pickaxe', 249]);

    w.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, { data: { 'core:tools': save } });
    expect(collectBag(w).durability).toContainEqual(['i:iron_pickaxe', 249]);

    w.survival.keepInventory = false;
    w.survival.damage(40, '怪物', false, 'attack');
    expect(collectBag(w).durability).toEqual([]);
  });

  it('停用（unregisterOwner）后挖掘 / 攻击路径与未安装完全一致', () => {
    const w = makeWorld();
    w.ext.unregisterOwner('core:tools');
    const bare = mine(w, 'iron_ore', 'stone', null);
    expect(bare.harvest).toBe(true);
    expect(bare.time).toBeCloseTo(3.3, 6);
    expect(attack(w, 'iron_sword').amount).toBe(3);
    w.ext.dispose();
  });
});
