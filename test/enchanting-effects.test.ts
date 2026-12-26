/**
 * 附魔效果结算接线回归（P5-6）。
 *
 * 覆盖四条实际生效路径与「无附魔 = 原值」边界：
 *  - 锋利：仅剑，额外伤害 0.5×(L+1)（wiki Sharpness，Java 式）；
 *  - 效率：仅对口工具，有效速度 = 基础倍率 + (1+L²)（wiki Efficiency）；
 *  - 保护：四甲片 EPF 求和，每点 4%、总 EPF 上限 20（80%）（wiki Protection）；
 *  - 耐久：工具 / 武器 L/(L+1) 豁免，确定性掷点计数随状态持久化（wiki Unbreaking）。
 *
 * 管道宿主同时装载 core:tools / core:armor / core:enchanting，
 * 走的是与 Player / SurvivalState 相同的扩展点语义（见 playerHooks.ts）。
 */

import { describe, expect, it } from 'vitest';

import { EventBus } from '../src/core/events';
import {
  EnchantState,
  effectLevel,
  effectTierOf,
  efficiencyAddedSpeed,
  protectionReduction,
  sharpnessBonus,
  unbreakingRoll,
  unbreakingSkipChance,
} from '../src/player/enchanting';
import { equipmentDef } from '../src/player/equipment';
import { EquipmentState } from '../src/player/equipmentState';
import { SurvivalState } from '../src/player/survival';
import { armorPlugin } from '../src/plugins/builtin/armor';
import { enchantingPlugin } from '../src/plugins/builtin/enchanting';
import { toolsPlugin } from '../src/plugins/builtin/tools';
import type { PluginContext } from '../src/services/plugins';
import { EXTENSION_POINTS, ExtensionRegistry, type MiningPayload } from '../src/services/plugins/extensions';
import { createPluginStorage, MemoryPluginStorageProvider, type PluginStorage } from '../src/services/plugins/storage';

interface Host {
  events: EventBus;
  ext: ExtensionRegistry;
  survival: SurvivalState;
  ench: EnchantState;
  toolEq: EquipmentState;
  armorEq: EquipmentState;
}

/** 同时装载三个内置插件的最小宿主；返回与生产同口径的扩展注册表与状态实例 */
function makeHost(seed = 123456): Host {
  const events = new EventBus();
  const registry = { get: (id: number) => ({ id, name: 'air' }) } as never;
  const ext = new ExtensionRegistry();
  const survival = new SurvivalState(events, registry, ext);
  survival.mode = 'survival';
  const ench = new EnchantState();
  const toolEq = new EquipmentState(events);
  const armorEq = new EquipmentState(events);
  const storage: PluginStorage = createPluginStorage(new MemoryPluginStorageProvider(), 'test:enchanting-effects');
  const deps = {
    seed,
    enchanting: ench,
    toolEquipment: toolEq,
    armorEquipment: armorEq,
    survival,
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
  enchantingPlugin.setup?.(ctx);
  return { events, ext, survival, ench, toolEq, armorEq };
}

/** 模拟一次挖掘结算（player.ts resolveMining 同语义；徒手基准 hardness × 1.1） */
const mine = (h: Host, block: string, sound: string, toolId: string | null, hardness = 3): MiningPayload =>
  h.ext.reduce<MiningPayload>(EXTENSION_POINTS.PLAYER_MINING, {
    block,
    hardness,
    sound,
    toolId,
    time: Math.max(0.06, hardness * 1.1),
    harvest: true,
  }).payload;

/** 模拟一次近战结算（player.ts resolveAttack 同语义；徒手基准 3） */
const attack = (h: Host, toolId: string | null) =>
  h.ext.reduce(EXTENSION_POINTS.PLAYER_ATTACK, { amount: 3, toolId, target: 'zombie' }).payload;

describe('附魔效果数值公式（wiki 锚点）', () => {
  it('锋利 0.5×(L+1)：0 级为 0，I~V = 1 / 1.5 / 2 / 2.5 / 3', () => {
    expect([0, 1, 2, 3, 4, 5].map(sharpnessBonus)).toEqual([0, 1, 1.5, 2, 2.5, 3]);
    expect(sharpnessBonus(-3)).toBe(0);
    expect(sharpnessBonus(2.9)).toBe(sharpnessBonus(2)); // 取整后再代入
  });

  it('效率附加挖掘效率 1+L²：I~V = 2 / 5 / 10 / 17 / 26', () => {
    expect([0, 1, 2, 3, 4, 5].map(efficiencyAddedSpeed)).toEqual([0, 2, 5, 10, 17, 26]);
    expect(efficiencyAddedSpeed(-1)).toBe(0);
  });

  it('保护 4%/EPF、总 EPF 上限 20（80%）：0 → 0，20 → 0.8，超出截断', () => {
    expect(protectionReduction(0)).toBe(0);
    expect(protectionReduction(1)).toBeCloseTo(0.04, 10);
    expect(protectionReduction(16)).toBeCloseTo(0.64, 10);
    expect(protectionReduction(20)).toBeCloseTo(0.8, 10);
    expect(protectionReduction(25)).toBeCloseTo(0.8, 10);
  });

  it('耐久豁免概率 L/(L+1)：I~III = 0.5 / 0.666… / 0.75，0 级永不豁免', () => {
    expect(unbreakingSkipChance(0)).toBe(0);
    expect(unbreakingSkipChance(1)).toBeCloseTo(0.5, 10);
    expect(unbreakingSkipChance(2)).toBeCloseTo(2 / 3, 10);
    expect(unbreakingSkipChance(3)).toBeCloseTo(0.75, 10);
  });
});

describe('效果读取接口（供 P5-5 等调用方）', () => {
  it('effectLevel / effectTierOf：缺失、非法、小数一律归一化；字段名即附魔 id', () => {
    const state = new EnchantState();
    state.applyEnchant('i:iron_sword', 'sharpness', 2);
    expect(effectLevel(state.enchantMap('i:iron_sword'), 'sharpness')).toBe(2);
    expect(effectTierOf(state, 'i:iron_sword', 'sharpness')).toBe(2);
    expect(effectLevel(undefined, 'sharpness')).toBe(0);
    expect(effectLevel({}, 'sharpness')).toBe(0);
    expect(effectLevel({ sharpness: -1 }, 'sharpness')).toBe(0);
    expect(effectLevel({ sharpness: 2.9 }, 'sharpness')).toBe(2);
    expect(effectLevel({ sharpness: 2 }, 'efficiency')).toBe(0); // 只读声明的那一项
    // 未来新增附魔（如 P5-5 的 sweeping_edge）沿用同一读取口径
    const future = { enchantMap: () => ({ sweeping_edge: 3 }) } as unknown as EnchantState;
    expect(effectTierOf(future, 'i:iron_sword', 'sweeping_edge')).toBe(3);
  });
});

describe('锋利接入近战结算', () => {
  it('无附魔 = 原值（铁剑 6 / 徒手 3 / 非剑工具不加伤）', () => {
    const h = makeHost();
    expect(attack(h, 'iron_sword').amount).toBe(6);
    expect(attack(h, null).amount).toBe(3);
    expect(attack(h, 'iron_pickaxe').amount).toBe(3);
  });

  it('剑按 0.5×(L+1) 加伤：I~V = 7 / 7.5 / 8 / 8.5 / 9（铁剑 6 起）', () => {
    const h = makeHost();
    for (const [level, expected] of [
      [1, 7],
      [2, 7.5],
      [3, 8],
      [4, 8.5],
      [5, 9],
    ] as const) {
      h.ench.applyEnchant('i:iron_sword', 'sharpness', level);
      expect(attack(h, 'iron_sword').amount).toBe(expected);
    }
  });

  it('仅剑生效：斧 / 镐即便被塞了锋利也不加伤（资格由附魔台把关，此处防御性校验）', () => {
    const h = makeHost();
    h.ench.applyEnchant('i:iron_axe', 'sharpness', 5);
    h.ench.applyEnchant('i:iron_pickaxe', 'sharpness', 5);
    expect(attack(h, 'iron_axe').amount).toBe(3);
    expect(attack(h, 'iron_pickaxe').amount).toBe(3);
  });
});

describe('效率接入采集结算（仅对口工具）', () => {
  const RAW_STONE = 3 * 1.1;
  const IRON_PICK = 6; // equipmentDef('iron_pickaxe').miningSpeed

  it('无附魔 = 原值：铁镐挖石头 = 徒手 3.3 / 6', () => {
    const h = makeHost();
    expect(mine(h, 'stone', 'stone', 'iron_pickaxe').time).toBeCloseTo(RAW_STONE / IRON_PICK, 10);
  });

  it('铁镐 I~V：有效速度 6+(1+L²)，耗时 = 3.3 / 有效速度', () => {
    const h = makeHost();
    for (const level of [1, 2, 3, 4, 5]) {
      h.ench.applyEnchant('i:iron_pickaxe', 'efficiency', level);
      expect(mine(h, 'stone', 'stone', 'iron_pickaxe').time).toBeCloseTo(
        RAW_STONE / (IRON_PICK + efficiencyAddedSpeed(level)),
        10,
      );
    }
  });

  it('错工具 / 徒手方块不加速：镐挖土、斧挖石一律保持原耗时', () => {
    const h = makeHost();
    h.ench.applyEnchant('i:iron_pickaxe', 'efficiency', 5);
    h.ench.applyEnchant('i:iron_axe', 'efficiency', 5);
    expect(mine(h, 'dirt', 'dirt', 'iron_pickaxe', 0.6).time).toBeCloseTo(0.6 * 1.1, 10);
    expect(mine(h, 'stone', 'stone', 'iron_axe').time).toBeCloseTo(RAW_STONE, 10);
  });

  it('其他工具类别各自对口生效（铁斧挖原木 III = 2.2 / (6+10)）', () => {
    const h = makeHost();
    h.ench.applyEnchant('i:iron_axe', 'efficiency', 3);
    expect(mine(h, 'oak_log', 'wood', 'iron_axe', 2).time).toBeCloseTo(2.2 / 16, 10);
  });
});

describe('保护接入减伤（与 core:armor 叠加）', () => {
  /** 穿满四件铁甲；返回受击后的实际落账伤害（survival:damage 事件口径） */
  const equipIronArmor = (h: Host) => {
    for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
      const kind =
        slot === 'head'
          ? 'iron_helmet'
          : slot === 'chest'
            ? 'iron_chestplate'
            : slot === 'legs'
              ? 'iron_leggings'
              : 'iron_boots';
      const def = equipmentDef(kind)!;
      h.armorEq.equip(slot, kind, def.durability);
    }
  };

  const damageWith = (h: Host, amount: number): number => {
    let dealt = -1;
    h.events.on('survival:damage', (p) => {
      dealt = p.amount;
    });
    h.survival.damage(amount, '测试', false, 'attack');
    return dealt;
  };

  it('无附魔 = 原值：15 护甲点 → 伤害打 4 折（10 → 4）', () => {
    const h = makeHost();
    equipIronArmor(h);
    expect(damageWith(h, 10)).toBeCloseTo(4, 10);
  });

  it('四件保护 IV：EPF 16 → 在护甲减伤后再乘 (1-0.64)（4 → 1.44）', () => {
    const h = makeHost();
    equipIronArmor(h);
    for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
      const id = h.armorEq.slots[slot]!.id;
      h.ench.applyEnchant(`i:${id}`, 'protection', 4);
    }
    expect(damageWith(h, 10)).toBeCloseTo(4 * (1 - protectionReduction(16)), 10);
  });

  it('只单件保护也生效：胸甲 IV → 4 × (1-0.16) = 3.36', () => {
    const h = makeHost();
    equipIronArmor(h);
    h.ench.applyEnchant('i:iron_chestplate', 'protection', 4);
    expect(damageWith(h, 10)).toBeCloseTo(4 * 0.84, 10);
  });
});

describe('耐久豁免接入 used-tool 结算', () => {
  const KEY = 'i:wooden_pickaxe';
  const MAX = 59;

  /** 触发一次使用；返回本次是否跳过了扣耐久（经载荷标记与耐久变化双重核对） */
  const useOnce = (h: Host, probe: { skip?: boolean }): boolean => {
    h.ext.emit(EXTENSION_POINTS.PLAYER_USED_TOOL, {
      toolId: 'wooden_pickaxe',
      key: KEY,
      action: 'mine',
      skipDurability: false,
    });
    return probe.skip === true;
  };

  it('无附魔 = 原值：每次使用稳定扣 1 点', () => {
    const h = makeHost();
    h.survival.addItem('wooden_pickaxe');
    expect(h.toolEq.durabilityOf(KEY)).toBe(MAX);
    useOnce(h, {});
    useOnce(h, {});
    expect(h.toolEq.durabilityOf(KEY)).toBe(MAX - 2);
  });

  it('耐久 III：逐次判定与确定性哈希一致，core:tools 按标记跳过扣除', () => {
    const seed = 424242;
    const h = makeHost(seed);
    h.survival.addItem('wooden_pickaxe');
    h.ench.applyEnchant(KEY, 'unbreaking', 3);

    // 在附魔处理器（priority 10）之后、core:tools（0）之前放探针，核对 skipDurability 标记
    const probe: { skip?: boolean } = {};
    const off = h.ext.register(
      EXTENSION_POINTS.PLAYER_USED_TOOL,
      'test:probe',
      (payload) => {
        probe.skip = payload.skipDurability === true;
      },
      5,
    );

    let durability = MAX;
    let expectedSkips = 0;
    for (let roll = 1; roll <= 30; roll++) {
      const skip = unbreakingRoll(seed, 'local', KEY, roll) < unbreakingSkipChance(3);
      if (skip) expectedSkips++;
      useOnce(h, probe);
      if (!skip) durability -= 1;
      expect(probe.skip).toBe(skip);
      expect(h.toolEq.durabilityOf(KEY)).toBe(durability);
    }
    off();
    expect(expectedSkips).toBeGreaterThan(0); // 30 次里应有豁免发生
    expect(h.toolEq.durabilityOf(KEY)).toBe(MAX - (30 - expectedSkips));
  });

  it('豁免计数随状态持久化：存档往返后接着同一序列继续判定', () => {
    const seed = 777;
    const a = makeHost(seed);
    a.survival.addItem('wooden_pickaxe');
    a.ench.applyEnchant(KEY, 'unbreaking', 2);
    useOnce(a, {});
    useOnce(a, {});

    const b = makeHost(seed);
    b.survival.addItem('wooden_pickaxe');
    // 模拟 save:collect / save:restore 回写附魔袋
    const save = { data: {} as Record<string, unknown> };
    a.ext.emit(EXTENSION_POINTS.SAVE_COLLECT, save);
    b.ext.emit(EXTENSION_POINTS.SAVE_RESTORE, save);

    const rollsBefore = a.ench.record(KEY)!.rolls;
    expect(rollsBefore).toBe(2);
    expect(b.ench.record(KEY)!.rolls).toBe(2);
    // 两端下一次掷点序号相同 → 结果必然一致
    expect(unbreakingRoll(seed, 'local', KEY, rollsBefore + 1)).toBe(unbreakingRoll(seed, 'local', KEY, 3));
  });
});
