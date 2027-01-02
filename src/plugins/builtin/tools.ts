import { loadOptions } from '../../core/options';
import { stashGearDurability } from '../../player/deathDrops';
import { equipmentDef, toolKindOf } from '../../player/equipment';
import { EquipmentState } from '../../player/equipmentState';
import { blockToolRule, toolTierOf } from '../../player/toolRules';
import { TOKENS } from '../../services';
import type { PluginContext, PluginDefinition } from '../../services/plugins';
import {
  type AttackPayload,
  EXTENSION_POINTS,
  type MiningPayload,
  type PluginSavePayload,
  type UsedToolPayload,
} from '../../services/plugins/extensions';

/**
 * 内置插件：工具档位（core:tools，A2-7）。
 *
 * 与 core:armor 同一纪律：全部玩法经扩展点接线，不新增 main.ts 事件接线、
 * 不触碰 src/ui/** 与方块定义表（规则集中在 src/player/toolRules.ts）。
 *  - player:mining：对口工具按 miningSpeed 加速；未达标（错工具 / 低档 / 徒手）挖
 *    有采集等级的方块时耗时 ×3.3 且无掉落，受实验性开关 requireCorrectTool 控制（默认开，
 *    关闭后只保留加速）；
 *  - player:attack：剑按 def.attack 加伤；
 *  - player:used-tool：挖掘 / 攻击完成扣手持耐久，坏损从背包移除（HUD 经 inventory:change 清格）；
 *  - 快捷栏耐久条：经 PanelHost.decorateSlot 绘制（只画工具 / 武器，盔甲耐久归护甲侧）；
 *  - 手持耐久随世界存档（SaveData.plugins 袋），keepInventory=false 死亡清空。
 *
 * permissions 的 api:emit：EquipmentState 的 equipment:change / equipment:broken
 * 从本插件命名空间通道派发（插件通道默认拒绝 emit，见 PluginService.runEnable）。
 */
const BAG_KEY = 'core:tools';

/** 读取采集等级门槛开关；设置损坏 / 存储缺失时按默认（开）兜底 */
function requireCorrectToolEnabled(): boolean {
  try {
    return loadOptions().requireCorrectTool;
  } catch {
    return true;
  }
}

export const toolsPlugin: PluginDefinition = {
  manifest: {
    id: 'core:tools',
    version: '1.0.0',
    description: '工具档位：对口加速 / 采集等级门槛 / 剑加伤 / 手持耐久与快捷栏耐久条',
    permissions: ['api:emit'],
  },
  setup(ctx: PluginContext) {
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    // P5-3：与铁砧执行器共用同一实例，否则铁砧改不了耐久；旧测试未注入时自建兜底
    const equipment = d.toolEquipment ?? new EquipmentState(ctx.events);

    // ---- 背包变动：工具 / 武器进背包时初始化耐久（幂等；盔甲归 core:armor 管） ----
    ctx.events.on('inventory:change', ({ key, count }) => {
      if (count <= 0 || !key.startsWith('i:')) return;
      const id = key.slice(2);
      const def = equipmentDef(id);
      if (def && !def.slot) equipment.initDurability(key, id);
    });

    // ---- 手持耐久随世界存档（SaveData.plugins 袋） ----
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_RESTORE, 'core:tools', (payload) => {
      equipment.restore(payload.data[BAG_KEY] as Parameters<EquipmentState['restore']>[0] | undefined);
    });
    ctx.extensions.register<PluginSavePayload>(EXTENSION_POINTS.SAVE_COLLECT, 'core:tools', (payload) => {
      payload.data[BAG_KEY] = equipment.serialize();
    });

    // ---- 挖掘：对口加速；采集等级门槛（requireCorrectTool 默认开） ----
    ctx.extensions.register<MiningPayload>(EXTENSION_POINTS.PLAYER_MINING, 'core:tools', (payload) => {
      const rule = blockToolRule(payload.block, payload.sound);
      const def = payload.toolId ? equipmentDef(payload.toolId) : undefined;
      const kind = def ? toolKindOf(def.kind) : null;
      const correctTool = rule.tool !== null && kind === rule.tool;
      const speed = correctTool && def?.miningSpeed && def.miningSpeed > 1 ? def.miningSpeed : 1;
      // 未达标 = 错工具 / 徒手 / 低一档镐；门槛关闭时只保留加速（决策 2）。
      // 必须同时要求对口工具：否则高 Tier 的错工具（铁斧挖铁矿）会绕过门槛拿到掉落。
      const underTier = rule.harvestTier > 0 && (!correctTool || toolTierOf(payload.toolId) < rule.harvestTier);
      if (underTier && requireCorrectToolEnabled()) {
        return { time: payload.time * 3.3, harvest: false };
      }
      if (speed > 1) return { time: payload.time / speed, harvest: true };
      return undefined;
    });

    // ---- 攻击：剑按档位加伤（其余工具保持徒手基础值） ----
    ctx.extensions.register<AttackPayload>(EXTENSION_POINTS.PLAYER_ATTACK, 'core:tools', (payload) => {
      const def = payload.toolId ? equipmentDef(payload.toolId) : undefined;
      if (!def?.attack) return undefined;
      return { amount: def.attack };
    });

    // ---- 手持耐久：挖掘 / 攻击完成扣 1 点，坏损从背包移除 ----
    ctx.extensions.register<UsedToolPayload>(EXTENSION_POINTS.PLAYER_USED_TOOL, 'core:tools', (payload) => {
      const def = equipmentDef(payload.toolId);
      if (!def) return;
      // P5-3：耐久附魔（core:enchanting，更高优先级）可置位跳过本次扣除
      if (payload.skipDurability) return;
      if (equipment.damageHeld(payload.key, 1)) {
        d.survival.consume({ kind: 'item', id: payload.toolId }, 1);
      }
    });

    // ---- keepInventory=false 死亡：先把工具 / 武器耐久入暂存，再清空（S5 死亡掉落闭环） ----
    // 手持工具本身在背包里，已由生存状态死亡事件变成掉落物；这里只负责把它的当前耐久
    // 挂到死亡暂存队列，拾取时由组装根写回装备耐久表。
    ctx.events.on('survival:death', ({ keepInventory }) => {
      if (keepInventory || !d.survival.isSurvival) return;
      for (const [key, value] of equipment.durability) {
        const id = key.startsWith('i:') ? key.slice(2) : '';
        const def = id ? equipmentDef(id) : undefined;
        if (def && !def.slot) stashGearDurability(id, value);
      }
      equipment.clear();
    });

    // ---- 快捷栏耐久条（Node 无 DOM 时跳过，纯逻辑可单测） ----
    if (typeof document !== 'undefined') {
      const offDecorator = d.panelHost.decorateSlot((slotEl, stack) => {
        for (const el of slotEl.querySelectorAll('.tool-durability')) el.remove();
        if (!stack || stack.kind !== 'item') return;
        const def = equipmentDef(String(stack.id));
        if (!def || def.slot) return; // 只画工具 / 武器；盔甲耐久归护甲侧
        const cur = equipment.durabilityOf(`i:${def.id}`);
        if (cur === null || cur >= def.durability) return;
        if (getComputedStyle(slotEl).position === 'static') slotEl.style.position = 'relative';
        const bar = document.createElement('div');
        bar.className = 'tool-durability';
        bar.style.cssText = 'position:absolute;left:3px;right:3px;bottom:2px;height:3px;background:rgba(0,0,0,.5);';
        const ratio = Math.max(0, cur / def.durability);
        const fill = document.createElement('div');
        fill.style.cssText = `height:100%;width:${(ratio * 100).toFixed(1)}%;background:${
          ratio > 0.4 ? '#7ec46a' : ratio > 0.15 ? '#d8b74a' : '#c8564a'
        };`;
        bar.appendChild(fill);
        slotEl.appendChild(bar);
      });
      // 装饰器只在 updateHotbar 时被调用：耐久变动后主动触发一次重画
      const offRefresh = ctx.events.on('equipment:change', ({ slot }) => {
        if (slot === null) d.hud.updateHotbar();
      });
      ctx.onDispose(() => {
        offDecorator();
        offRefresh();
      });
    }
  },
};
