import {
  type EnchantMap,
  type EnchantmentId,
  enchantMapKeyOf,
  enchantmentDef,
  unbreakingRoll,
  unbreakingSkips,
} from '../../player/enchanting';
import { equipmentDef } from '../../player/equipment';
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
 *  - player:attack（priority -10，晚于 core:tools）：锋利每级 +1 起、每级再 +0.5；
 *  - player:mining（-10，晚于 core:tools）：效率 L 级把耗时除以 (1 + L)；
 *  - combat:damage-incoming（-10，晚于 core:armor）：保护按已穿甲每点 4% 减伤，80% 封顶；
 *  - player:used-tool（+10，早于 core:tools 扣耐久）：耐久豁免用持久化的确定性计数掷点，
 *    命中则在载荷上置 skipDurability，core:tools 据此跳过本次耐久扣除。
 *
 * 玩家 key：当前版本没有全局联机玩家 id，统一取 'local'（维度仍完整保留在哈希里，
 * 将来接入链路 selfId 时只需替换这一个常量）。
 *
 * 状态随世界存档（SaveData.plugins 袋）；装备损坏（耐久耗尽）时清掉对应记录，
 * 避免同 id 新装备继承旧附魔。
 */
const BAG_KEY = 'core:enchanting';
const PLAYER_KEY = 'local';
/** 锋利每级额外伤害：1 级 +1，之后每级 +0.5（wiki 口径的简化线性式） */
const SHARPNESS_BASE = 1;
const SHARPNESS_STEP = 0.5;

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

    // ---- 锋利：近战加伤（在工具档位基础值之上叠加） ----
    ctx.extensions.register<AttackPayload>(
      EXTENSION_POINTS.PLAYER_ATTACK,
      'core:enchanting',
      (payload) => {
        const level = payload.toolId ? (ench.enchantMap(keyOf(payload.toolId)).sharpness ?? 0) : 0;
        if (level <= 0) return undefined;
        return { amount: payload.amount + (SHARPNESS_BASE + SHARPNESS_STEP * (level - 1)) };
      },
      -10,
    );

    // ---- 效率：采集提速（在工具倍率之上再除，乘法叠加） ----
    ctx.extensions.register<MiningPayload>(
      EXTENSION_POINTS.PLAYER_MINING,
      'core:enchanting',
      (payload) => {
        const level = payload.toolId ? (ench.enchantMap(keyOf(payload.toolId)).efficiency ?? 0) : 0;
        if (level <= 0 || !(payload.time > 0)) return undefined;
        return { time: payload.time / (1 + level) };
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
        let points = 0;
        for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
          const eq = armor.slots[slot];
          if (!eq) continue;
          points += ench.enchantMap(keyOf(eq.id)).protection ?? 0;
        }
        if (points <= 0) return undefined;
        return { amount: payload.amount * (1 - Math.min(0.8, points * 0.04)) };
      },
      -10,
    );

    // ---- 耐久：先于 core:tools 结算，命中豁免则置标记让其跳过扣耐久 ----
    ctx.extensions.register<UsedToolPayload>(
      EXTENSION_POINTS.PLAYER_USED_TOOL,
      'core:enchanting',
      (payload) => {
        const map = ench.enchantMap(payload.key);
        const level = map.unbreaking ?? 0;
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
