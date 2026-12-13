/**
 * 生存层：生存状态、快捷栏、熔炉、汤锅。
 */

import type { GameMode } from '../core/types';
import { clamp } from '../core/types';
import type { HotbarState } from '../player/player';
import { CookingPots } from '../player/cooking';
import { Smelting } from '../player/smelting';
import { ITEMS, type Stack, SurvivalState } from '../player/survival';
import type { SaveData } from '../save/save';
import type { BootstrapCtx } from './ctx';
import type { WorldParts } from './world';

export interface SurvivalParts {
  survival: SurvivalState;
  hotbar: HotbarState;
  smelting: Smelting;
  /** 汤锅方块实体（农夫乐事）：按坐标存食材 / 产出 / 烹煮进度 */
  cooking: CookingPots;
  creativeSlots: Stack[];
  /** 存档里的快捷栏（插件方块注册前先解析一次，全部插件启用后由组装根复解析） */
  loadedHotbar: (Stack | null)[] | null;
  loadedHotbarSlot: number;
}

/**
 * 解析存档里的快捷栏：方块 id 必须在注册表里存在、物品名必须在 ITEMS 里，
 * 否则置空（未知条目不能变成幽灵格）。
 *
 * 插件方块要到 plugins.enable 之后才进 registry：载档时先解析一次，
 * 全部插件启用后由组装根用完整注册表复解析一次，否则插件方块会被误判成未知而清空。
 */
export function resolveSavedHotbar(raw: readonly (Stack | null)[], registry: WorldParts['registry']): (Stack | null)[] {
  return raw.map((s) => {
    if (!s || s.kind === undefined) return null;
    if (s.kind === 'block' && typeof s.id === 'number' && s.id > 0 && registry.get(s.id).id === s.id) {
      return { kind: 'block' as const, id: s.id };
    }
    if (s.kind === 'item' && typeof s.id === 'string' && ITEMS[s.id]) {
      return { kind: 'item' as const, id: s.id };
    }
    return null;
  });
}

export interface SurvivalBuildInput {
  saved: SaveData | null;
  gameMode: GameMode;
}

export function buildSurvival(ctx: BootstrapCtx, worldParts: WorldParts, input: SurvivalBuildInput): SurvivalParts {
  const { registry, idOf } = worldParts;
  const { saved, gameMode } = input;

  const survival = new SurvivalState(ctx.services.events, registry, ctx.services.extensions);
  survival.mode = gameMode;
  if (saved?.survival) survival.restore(saved.survival);

  // 创造栏固定 9 格（HUD 只渲染 9 格）：8 个常用方块 + 篮球物品
  const creativeSlots: Stack[] = [
    ...['grass', 'dirt', 'stone', 'cobblestone', 'oak_planks', 'oak_log', 'glass', 'torch'].map((n) => ({
      kind: 'block' as const,
      id: idOf(n),
    })),
    { kind: 'item', id: 'basketball' },
  ];

  const hotbar: HotbarState = { slots: [...creativeSlots], index: 0 };

  const loadedHotbar = saved && Array.isArray(saved.hotbar) && saved.hotbar.length === 9 ? saved.hotbar : null;
  const loadedHotbarSlot = saved?.slot ?? 0;

  if (loadedHotbar) {
    hotbar.slots = resolveSavedHotbar(loadedHotbar, registry);
    hotbar.index = clamp(loadedHotbarSlot, 0, 8);
  } else if (!saved) {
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

  const smelting = new Smelting();
  const cooking = new CookingPots();

  return { survival, hotbar, smelting, cooking, creativeSlots, loadedHotbar, loadedHotbarSlot };
}
