/**
 * 界面层：HUD、熔炉/交易/营火面板、摄影模式、触控、面板宿主、JEI、裂纹/高亮。
 *
 * 本版：buildUI 接收 base/world/survival/entities/systems parts，建立 HUD（全部
 * on* 回调先用占位，由 wire.ts 统一经 hud.opts 重绑到真实系统实例），其余
 * 面板占位 null，下一版补全真实实例与回调。不依赖 save 层（craftingHost 的
 * 真实背包转换由 save.ts 补全后，经 wire 注入）。
 */

import type { CraftingHost } from '../ui/crafting';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { WorldParts } from './world';

export interface UIParts {
  hud: unknown;
  craftingHost: CraftingHost | null;
  furnacePanel: unknown;
  tradePanel: unknown;
  photo: unknown;
  touch: unknown;
  panelHost: unknown;
  jeiPanel: unknown;
  crackOverlay: unknown;
  highlight: unknown;
}

const noop = (..._a: any[]): void => {
  /* 占位，由 wire.ts 重绑 */
};

export function buildUI(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
): UIParts {
  // 占位：全部界面对象下一版补全真实实例；on* 回调由 wire.ts 经 hud.opts 重绑。
  void ctx;
  void base;
  void worldParts;
  void survivalParts;
  void entityParts;
  void systemParts;
  const craftingHost: CraftingHost = {
    getMaterials(): never[] {
      return [];
    },
    take(): boolean {
      return false;
    },
    giveBack(): void {
      /* 占位 */
    },
    produce(): boolean {
      return false;
    },
    onCrafted: noop,
    onClose: noop,
    sortMaterials: noop,
  };

  return {
    hud: null,
    craftingHost,
    furnacePanel: null,
    tradePanel: null,
    photo: null,
    touch: null,
    panelHost: null,
    jeiPanel: null,
    crackOverlay: null,
    highlight: null,
  };
}
