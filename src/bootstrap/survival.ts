/**
 * 生存层：生存状态、快捷栏、熔炉。
 */

import type { GameMode } from '../core/types';
import { CookingPots } from '../player/cooking';
import type { HotbarState } from '../player/player';
import { Smelting } from '../player/smelting';
import type { Stack } from '../player/survival';
import { SurvivalState } from '../player/survival';
import type { SaveData } from '../save/save';
import type { BootstrapCtx } from './ctx';
import type { WorldParts } from './world';

export interface SurvivalParts {
  survival: SurvivalState;
  hotbar: HotbarState;
  smelting: Smelting;
  /** 农夫乐事：厨锅方块实体表（坐标 → 食材 / 出菜 / 进度） */
  cooking: CookingPots;
  creativeSlots: Stack[];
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

  const smelting = new Smelting();
  const cooking = new CookingPots();

  return { survival, hotbar, smelting, cooking, creativeSlots };
}
