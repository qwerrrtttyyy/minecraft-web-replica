import { stashGearDurability } from '../../player/deathDrops';
import { enchantMapKeyOf, unbreakingSkip } from '../../player/enchanting';
import { equipmentDef } from '../../player/equipment';
import { EquipmentState } from '../../player/equipmentState';
import { TOKENS } from '../../services';
import type { PluginContext, PluginDefinition } from '../../services/plugins';
import {
  type DamageIncomingPayload,
  EXTENSION_POINTS,
  type PlayerStatePayload,
  type PluginSavePayload,
  type UseItemPayload,
} from '../../services/plugins/extensions';
import { createArmorBar, createArmorPanel } from './armorPanel';

/**
 * 内置插件：护甲（armor，A2-6 穿戴闭环）。
 *
 * v2.0 路线图「护甲以插件形式实现，不新增 main.ts 事件接线」的完整落地：
 *  - 右键手持盔甲穿戴（player:use-item 管道）：同槽互换、旧甲带耐久退回背包；
 *  - 甲槽面板经 PanelHost 挂载（armorPanel.ts），点击卸下；HUD 锚点画护甲条；
 *  - 减伤只作用于攻击 / 爆炸（combat:damage-incoming 管道，每点 4%、20 点封顶 80%）；
 *    冻伤 / 摔落 / 溺水 / 饥饿等环境伤害一律不参与（旧口径的 freeze 单一特例收紧为白名单）；
 *  - 受击后每个甲槽扣 max(1, floor(原伤害 / 4)) 点耐久（原伤害取管道入参），坏甲自动离槽；
 *    每槽独立走 P5-9 的耐久豁免（`unbreakingSkip`，与 used-tool 共用 roll 序列）；
 *  - keepInventory=false 死亡清空甲槽（与背包清空同口径）；
 *  - 持久化改走 SaveData.plugins 袋（save:collect / save:restore）：装备随世界走，
 *    旧 ctx.storage('equipment') 一次性迁移后删除，核心存档仍不含装备字段。
 *
 * permissions 的 api:emit：EquipmentState 的 equipment:change / equipment:broken
 * 从本插件命名空间通道派发（插件通道默认拒绝 emit，见 PluginService.runEnable）。
 * 卸载本插件后伤害路径与未安装时完全一致（核心不注册任何 combat 处理器）。
 */
const BAG_KEY = 'core:armor';
const LEGACY_STORAGE_KEY = 'equipment';

export const armorPlugin: PluginDefinition = {
  manifest: {
    id: 'core:armor',
    version: '1.1.0',
    description: '护甲系统：右键穿戴 / 甲槽面板 / 护甲条 / 按点减伤 / 受击扣耐久 / 按世界存档',
    permissions: ['api:emit'],
  },
  setup(ctx: PluginContext) {
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    // P5-3：与保护附魔共用同一实例，否则读不到已穿甲的附魔；旧测试未注入时自建兜底
    const equipment = d.armorEquipment ?? new EquipmentState(ctx.events);
    // P5-9：耐久豁免读同一 EnchantState（附魔记录按 i:<id> 存，穿戴前后同键）
    const ench = d.enchanting ?? null;

    // ---- 背包变动：盔甲类物品进背包时初始化耐久（幂等，已有则不覆盖） ----
    ctx.events.on('inventory:change', ({ key, count }) => {
      if (count <= 0 || !key.startsWith('i:')) return;
      const id = key.slice(2);
      if (equipmentDef(id)?.slot) equipment.initDurability(key, id);
    });

    // ---- 持久化：随世界走（SaveData.plugins 袋）+ 一次性迁移旧全局存储 ----
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_RESTORE, 'core:armor', (payload) => {
      const fromBag = payload.data[BAG_KEY];
      if (fromBag !== undefined) {
        equipment.restore(fromBag as Parameters<EquipmentState['restore']>[0]);
        return;
      }
      // 旧档：装备存在插件私有 storage（跨世界共享），一次性搬进世界袋后删除
      const legacy = ctx.storage.get(LEGACY_STORAGE_KEY) as Parameters<EquipmentState['restore']>[0] | undefined;
      equipment.restore(legacy);
      if (legacy) ctx.storage.remove(LEGACY_STORAGE_KEY);
    });
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_COLLECT, 'core:armor', (payload) => {
      payload.data[BAG_KEY] = equipment.serialize();
    });

    // ---- 右键穿戴（player:use-item 管道；返回 handled 截断默认放置 / 进食流程） ----
    ctx.extensions.register<UseItemPayload>(EXTENSION_POINTS.PLAYER_USE_ITEM, 'core:armor', (payload) => {
      if (payload.stack.kind !== 'item' || !d.survival.isSurvival) return undefined;
      const def = equipmentDef(String(payload.stack.id));
      if (!def?.slot) return undefined;
      const stack = { kind: 'item' as const, id: def.id };
      if (!d.survival.has(stack, 1) || !d.survival.consume(stack, 1)) return undefined;
      const durability = equipment.initDurability(payload.key, def.id);
      const previous = equipment.unequip(def.slot); // 同槽互换：先取旧甲再穿新甲
      equipment.equip(def.slot, def.id, durability);
      if (previous) {
        d.survival.addItem(previous.id, 1); // 旧甲带当前耐久退回背包
        equipment.setDurability(`i:${previous.id}`, previous.durability);
      }
      return { handled: true };
    });

    // ---- 减伤：只对攻击 / 爆炸生效（管道语义，读当前护甲点数改写 amount） ----
    let lastIncoming = 0; // 减伤前的原始伤害，供受击扣耐久口径使用
    ctx.extensions.register<DamageIncomingPayload>(EXTENSION_POINTS.COMBAT_DAMAGE_INCOMING, 'core:armor', (payload) => {
      if (payload.kind !== 'attack' && payload.kind !== 'explosion') return undefined;
      const points = Math.min(20, equipment.armorPoints);
      if (points <= 0) return undefined;
      lastIncoming = payload.amount;
      return { amount: payload.amount * (1 - 0.04 * points) };
    });

    // ---- 联机状态贡献（v5）：把护甲点数交给玩家状态帧（无此插件时 armor 为 0） ----
    ctx.extensions.register<PlayerStatePayload>(EXTENSION_POINTS.PLAYER_STATE_SNAPSHOT, 'core:armor', (payload) => ({
      ...payload,
      armor: Math.min(20, equipment.armorPoints),
    }));

    // ---- 受击扣甲耐久：每槽 max(1, floor(原伤害 / 4))；原伤害取管道入参 ----
    ctx.events.on('survival:damage', ({ amount, kind }) => {
      if (kind !== 'attack' && kind !== 'explosion') return;
      const original = lastIncoming > 0 ? lastIncoming : amount;
      lastIncoming = 0;
      const perSlot = Math.max(1, Math.floor(original / 4));
      // P5-9：每个甲槽独立判定「耐久」豁免；无附魔时不消耗 roll，行为与此前完全一致
      equipment.damageArmor(
        perSlot,
        ench ? (_slot, id) => unbreakingSkip(ench, d.seed, enchantMapKeyOf(id)) : undefined,
      );
    });

    // 坏甲离槽时销毁对应背包耐久条目：同 id 的新甲不得继承旧耐久
    ctx.events.on('equipment:broken', ({ id, source }) => {
      if (source === 'armor') equipment.setDurability(`i:${id}`, 0);
    });

    // ---- keepInventory=false 死亡：甲槽装备带耐久实体化掉落，再清空（S5 死亡掉落闭环） ----
    ctx.events.on('survival:death', ({ keepInventory }) => {
      if (keepInventory || !d.survival.isSurvival) return;
      // 无实体层（纯逻辑单测 / 无掉落管理器）时只暂存与清槽，不抛错
      const p = d.player?.pos;
      for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
        const eq = equipment.slots[slot];
        if (!eq) continue;
        stashGearDurability(eq.id, eq.durability);
        if (p) d.drops.spawn(`item:${eq.id}`, 1, p.x, p.y + 0.4, p.z, 'death');
      }
      equipment.clear();
    });

    // ---- UI：甲槽面板 + HUD 护甲条（Node 无 DOM 时跳过，纯逻辑仍可单测） ----
    if (typeof document !== 'undefined') {
      const panel = createArmorPanel({
        equipment,
        onUnequip: (slot) => {
          const eq = equipment.unequip(slot);
          if (!eq) return;
          d.survival.addItem(eq.id, 1);
          equipment.setDurability(`i:${eq.id}`, eq.durability);
          panel.refresh();
        },
      });
      const unregisterPanel = d.panelHost.register({
        id: 'armor',
        label: '护甲',
        root: panel.root,
        survivalOnly: true,
        onShow: () => panel.refresh(),
      });
      const bar = createArmorBar(d.panelHost.anchor('above-hotbar-left'));
      const offBar = ctx.events.on('equipment:change', () => bar.update(Math.min(20, equipment.armorPoints)));
      bar.update(Math.min(20, equipment.armorPoints));
      ctx.onDispose(() => {
        unregisterPanel();
        offBar();
        bar.dispose();
      });
    }
  },
};
