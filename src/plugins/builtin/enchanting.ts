import {
  type EnchantMap,
  type EnchantmentId,
  effectLevel,
  efficiencyAddedSpeed,
  enchantMapKeyOf,
  enchantmentDef,
  protectionReduction,
  sharpnessBonus,
  unbreakingRoll,
  unbreakingSkips,
} from '../../player/enchanting';
import { equipmentDef, toolKindOf } from '../../player/equipment';
import { blockToolRule } from '../../player/toolRules';
import { TOKENS } from '../../services';
import type { PluginContext, PluginDefinition } from '../../services/plugins';
import {
  type AttackPayload,
  type DamageIncomingPayload,
  EXTENSION_POINTS,
  type MiningPayload,
  type PluginSavePayload,
  type UsedToolPayload,
} from '../../services/plugins/extensions';

/**
 * 内置插件：附魔与铁砧（core:enchanting，P5-3）。
 *
 * 效果接线全部走扩展点，数值与抽取规则集中在 src/player/enchanting.ts：
 *  - player:attack（priority -10，晚于 core:tools）：锋利只对剑生效，额外伤害 0.5×(L+1)
 *    （wiki「Sharpness」Java 式：I~V = 1 / 1.5 / 2 / 2.5 / 3）；
 *  - player:mining（-10，晚于 core:tools）：效率只对「工具类别与方块匹配」的场合生效，
 *    有效挖掘速度 = 工具基础倍率 + (1+L²)（wiki「Efficiency」：I~V 附加 2/5/10/17/26）；
 *  - combat:damage-incoming（-10，晚于 core:armor）：保护 EPF 取四甲片等级之和，每点 4%，
 *    总 EPF 上限 20（80%）（wiki「Protection」）；
 *  - player:used-tool（+10，早于 core:tools 扣耐久）：耐久豁免 L/(L+1)（wiki「Unbreaking」），
 *    用持久化的确定性计数掷点，命中则在载荷上置 skipDurability，core:tools 据此跳过本次扣除。
 *
 * 玩家 key：当前版本没有全局联机玩家 id，统一取 'local'（维度仍完整保留在哈希里，
 * 将来接入链路 selfId 时只需替换这一个常量）。
 *
 * 状态随世界存档（SaveData.plugins 袋）；装备损坏（耐久耗尽）时清掉对应记录，
 * 避免同 id 新装备继承旧附魔。
 */
const BAG_KEY = 'core:enchanting';
const PLAYER_KEY = 'local';

export const enchantingPlugin: PluginDefinition = {
  manifest: {
    id: 'core:enchanting',
    version: '1.0.0',
    description: '附魔台与铁砧：锋利加伤 / 效率采集 / 保护减伤 / 耐久豁免，附魔随世界存档',
    permissions: [],
  },
  setup(ctx: PluginContext) {
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    const ench = d.enchanting;
    const armor = d.armorEquipment ?? null;
    const keyOf = enchantMapKeyOf;

    // ---- 锋利：近战加伤（仅剑；在 core:tools 的档位基础值之上叠加） ----
    ctx.extensions.register<AttackPayload>(
      EXTENSION_POINTS.PLAYER_ATTACK,
      'core:enchanting',
      (payload) => {
        const def = payload.toolId ? equipmentDef(payload.toolId) : undefined;
        if (def?.kind !== 'sword') return undefined;
        const level = effectLevel(ench.enchantMap(keyOf(def.id)), 'sharpness');
        if (level <= 0) return undefined;
        return { amount: payload.amount + sharpnessBonus(level) };
      },
      -10,
    );

    // ---- 效率：仅对口工具提速（wiki：错工具 / 徒手无加速） ----
    ctx.extensions.register<MiningPayload>(
      EXTENSION_POINTS.PLAYER_MINING,
      'core:enchanting',
      (payload) => {
        const level = payload.toolId ? effectLevel(ench.enchantMap(keyOf(payload.toolId)), 'efficiency') : 0;
        if (level <= 0 || !(payload.time > 0)) return undefined;
        const def = payload.toolId ? equipmentDef(payload.toolId) : undefined;
        const kind = def ? toolKindOf(def.kind) : null;
        // 工具类别必须与方块材质匹配（blockToolRule）；不匹配时一律保持原耗时
        if (!def || !kind || blockToolRule(payload.block, payload.sound).tool !== kind) return undefined;
        // core:tools 已把时间除以工具基础倍率；乘回基础倍率再除以 wiki 有效速度，
        // 保证本处理器单独存在时也得到同一结果（不依赖注册顺序）。
        const base = def.miningSpeed ?? 1;
        return { time: (payload.time * base) / (base + efficiencyAddedSpeed(level)) };
      },
      -10,
    );

    // ---- 保护：对攻击 / 爆炸生效，与 core:armor 的点数为乘法叠加 ----
    ctx.extensions.register<DamageIncomingPayload>(
      EXTENSION_POINTS.COMBAT_DAMAGE_INCOMING,
      'core:enchanting',
      (payload) => {
        if (payload.kind !== 'attack' && payload.kind !== 'explosion') return undefined;
        if (!armor) return undefined;
        let epf = 0;
        for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
          const eq = armor.slots[slot];
          if (!eq) continue;
          epf += effectLevel(ench.enchantMap(keyOf(eq.id)), 'protection');
        }
        if (epf <= 0) return undefined;
        return { amount: payload.amount * (1 - protectionReduction(epf)) };
      },
      -10,
    );

    // ---- 耐久：先于 core:tools 结算，命中豁免则置标记让其跳过扣耐久 ----
    ctx.extensions.register<UsedToolPayload>(
      EXTENSION_POINTS.PLAYER_USED_TOOL,
      'core:enchanting',
      (payload) => {
        const level = effectLevel(ench.enchantMap(payload.key), 'unbreaking');
        if (level <= 0) return;
        const rolls = ench.bumpRolls(payload.key);
        if (unbreakingSkips(level, unbreakingRoll(d.seed, PLAYER_KEY, payload.key, rolls))) {
          payload.skipDurability = true;
        }
      },
      10,
    );

    // ---- 持久化：随世界走（SaveData.plugins 袋；含每座台的换一批计数） ----
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_RESTORE, 'core:enchanting', (payload) => {
      const raw = payload.data[BAG_KEY] as { records?: unknown; attempts?: unknown } | undefined;
      ench.restore(raw?.records as Parameters<typeof ench.restore>[0]);
      ench.restoreAttempts(raw?.attempts as Parameters<typeof ench.restoreAttempts>[0]);
    });
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_COLLECT, 'core:enchanting', (payload) => {
      payload.data[BAG_KEY] = { records: ench.serialize(), attempts: ench.serializeAttempts() };
    });

    // ---- 装备损坏：清掉同 id 的附魔记录（坏掉的剑不该把附魔传给重做的新剑） ----
    ctx.events.on('equipment:broken', ({ id }) => {
      ench.removeId(`i:${id}`);
    });
  },
};

/** 供 UI / 其他插件读取的只读视图类型（避免反向 import 内部结构） */
export interface EnchantingView {
  itemId: string;
  label: string;
  enchants: { id: EnchantmentId; label: string; level: number; maxLevel: number }[];
}

export function describeEnchants(itemId: string, map: EnchantMap): EnchantingView | null {
  const def = equipmentDef(itemId);
  if (!def) return null;
  const enchants = (Object.entries(map) as [EnchantmentId, number][])
    .filter(([, lvl]) => lvl > 0)
    .map(([id, lvl]) => {
      const e = enchantmentDef(id);
      return { id, label: e?.label ?? id, level: lvl, maxLevel: e?.maxLevel ?? lvl };
    });
  return { itemId, label: def.label, enchants };
}
