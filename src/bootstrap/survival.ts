/**
 * 生存层：生存状态、快捷栏、熔炉方块实体。
 *
 * 快捷栏的解析分两次：这里先用「内置方块」注册表解析一遍（title 屏要显示），
 * 插件启用后由 `resolveSavedHotbar` 以完整注册表复解析一次——否则插件方块
 * 会在早期被判未知并清空（与熔炉槽位降级同理）。
 */

import { clamp } from '../core/types';
import { ChestStore } from '../player/chest';
import { CookingPots } from '../player/cooking';
import { EnchantState } from '../player/enchanting';
import { EquipmentState } from '../player/equipmentState';
import type { HotbarState } from '../player/player';
import { Smelting } from '../player/smelting';
import { itemDef, type Stack, SurvivalState } from '../player/survival';
import type { BootstrapCtx } from './ctx';
import type { LaunchState } from './launch';
import type { WorldParts } from './world';

export interface SurvivalParts {
  survival: SurvivalState;
  hotbar: HotbarState;
  smelting: Smelting;
  /** 农夫乐事：汤锅方块实体 */
  cooking: CookingPots;
  /** 基础体验还原工程 第二轮：箱子方块实体 */
  chests: ChestStore;
  /** P5-3：附魔台与铁砧共用的附魔状态（面板、插件同一实例） */
  enchanting: EnchantState;
  /** P5-3：工具 / 武器耐久状态（core:tools 与铁砧执行器共用） */
  toolEquipment: EquipmentState;
  /** P5-3：盔甲耐久状态（core:armor 与保护附魔共用） */
  armorEquipment: EquipmentState;
  creativeSlots: Stack[];
  /** 存档里的原始快捷栏（插件启用后需复解析） */
  loadedHotbar: (unknown[] | null)[] | null;
  loadedHotbarSlot: number;
  /** 按当前注册表解析原始快捷栏；未知方块 / 物品降级为 null */
  resolveSavedHotbar: (raw: (unknown[] | null)[]) => (Stack | null)[];
}

export function buildSurvival(ctx: BootstrapCtx, worldParts: WorldParts, launch: LaunchState): SurvivalParts {
  const { registry, idOf, world } = worldParts;
  const { saved, gameMode } = launch;

  // 创造栏固定 9 格（HUD 只渲染 9 格）：8 个常用方块 + 篮球物品
  const creativeSlots: Stack[] = [
    ...['grass', 'dirt', 'stone', 'cobblestone', 'oak_planks', 'oak_log', 'glass', 'torch'].map((n) => ({
      kind: 'block' as const,
      id: idOf(n),
    })),
    { kind: 'item', id: 'basketball' },
  ];
  const hotbar: HotbarState = { slots: [...creativeSlots], index: 0 };

  // 插件方块要到 plugins.enable 之后才进 registry：先解析一次，载入完成后再复解析。
  const resolveSavedHotbar = (raw: (unknown[] | null)[]): (Stack | null)[] =>
    raw.map((s) => {
      if (!s || typeof s !== 'object') return null;
      const slot = s as { kind?: string; id?: unknown };
      if (slot.kind === 'block' && typeof slot.id === 'number' && slot.id > 0 && registry.get(slot.id).id === slot.id) {
        return { kind: 'block' as const, id: slot.id };
      }
      if (slot.kind === 'item' && typeof slot.id === 'string' && itemDef(slot.id)) {
        return { kind: 'item' as const, id: slot.id };
      }
      return null;
    });

  const loadedHotbar = launch.rawHotbar;
  const loadedHotbarSlot = launch.rawHotbarSlot;
  if (loadedHotbar) {
    hotbar.slots = resolveSavedHotbar(loadedHotbar);
    hotbar.index = clamp(loadedHotbarSlot, 0, 8);
  }

  const survival = new SurvivalState(ctx.services.events, registry, ctx.services.extensions);
  survival.mode = gameMode;
  if (saved?.survival) {
    survival.restore(saved.survival);
    // 行星坐标环绕：旧档可能存了未规范化的大坐标
    survival.spawn = {
      ...survival.spawn,
      x: world.planet.wrapCoord(survival.spawn.x),
      z: world.planet.wrapCoord(survival.spawn.z),
    };
  }
  if (!saved) {
    if (gameMode === 'survival') {
      // 新手补给：2 个苹果垫饥饿，8 支火把用于洞穴照明
      survival.addItem('apple', 2);
      survival.addDrop('torch', 8);
      hotbar.slots = [{ kind: 'item', id: 'apple' }, ...Array.from({ length: 8 }, () => null)];
      hotbar.index = 0;
    } else {
      hotbar.slots = [...creativeSlots];
      hotbar.index = 0;
    }
  }

  // 熔炉方块实体：实例在这里建，内容恢复推迟到 commitStagedEdits 之后
  const smelting = new Smelting((x, y, z) => world.canonicalBlockKey(x, y, z));
  // 汤锅方块实体：与熔炉同一口径（恢复推迟到插件注册 + 阶段二提交之后）
  const cooking = new CookingPots((x, y, z) => world.canonicalBlockKey(x, y, z));
  // 箱子方块实体：与熔炉 / 汤锅同一口径（恢复推迟到插件注册 + 阶段二提交之后）
  const chests = new ChestStore((x, y, z) => world.canonicalBlockKey(x, y, z));
  // P5-3：附魔 / 铁砧状态与两套装备耐久实例。工具与护甲两个插件必须共用同一实例，
  // 否则铁砧改不了耐久、保护附魔读不到已穿甲。
  const enchanting = new EnchantState();
  const toolEquipment = new EquipmentState(ctx.services.events);
  const armorEquipment = new EquipmentState(ctx.services.events);

  return {
    survival,
    hotbar,
    smelting,
    cooking,
    chests,
    enchanting,
    toolEquipment,
    armorEquipment,
    creativeSlots,
    loadedHotbar,
    loadedHotbarSlot,
    resolveSavedHotbar,
  };
}
