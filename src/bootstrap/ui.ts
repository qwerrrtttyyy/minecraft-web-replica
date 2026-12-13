/**
 * 界面层：HUD、触控、裂纹 / 高亮覆盖层。
 *
 * buildUI 只建立不依赖状态机的界面对象；熔炉 / 交易 / JEI 面板、摄影模式与面板宿主
 * 都需要状态机回调（关闭 / 暂停 / 恢复），统一由 `wire.ts` 在状态机就绪后构建，
 * 从而避免 build 阶段的循环依赖。HUD 的全部 `on*` 回调先用占位，由 `wire.ts`
 * 经 `hud.opts` 逐字段重绑到真实系统实例。
 */

import { CrackOverlay } from '../gfx/crackOverlay';
import { BlockHighlight } from '../gfx/highlight';
import { TouchControls } from '../input/touch';
import type { CraftingHost } from '../ui/crafting';
import { HUD } from '../ui/hud';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { SurvivalParts } from './survival';
import type { WorldParts } from './world';

export interface UIParts {
  hud: HUD;
  /** 构造期占位；wire 阶段用真实背包转换覆盖 */
  craftingHost: CraftingHost;
  touch: TouchControls | null;
  crackOverlay: CrackOverlay;
  highlight: BlockHighlight;
}

const noop = (..._a: any[]): void => {
  /* 占位，由 wire.ts 重绑 */
};
const noopBool = (): boolean => false;
const noopString = (): string => '';

export function buildUI(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
): UIParts {
  const { settings } = ctx;
  const { registry } = worldParts;
  const { survival, hotbar } = survivalParts;
  const { engine, uiRoot, atlas, input } = base;
  const isMobile = base.isMobile;

  const craftingHost: CraftingHost = {
    getMaterials(): { material: string; count: number }[] {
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

  const hud = new HUD({
    uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    craftingHost,
    onStart: noopBool,
    onNewWorld: noop,
    onResume: noop,
    onQuitToTitle: noop,
    onSlot: noop,
    onAssign: noop,
    onSoundToggle: noop,
    onCamera: noop,
    onFly: noop,
    onMenu: noop,
    onRenderDistance: noop,
    onSensitivity: noop,
    onFov: noop,
    onVolume: noop,
    onInvertY: noop,
    onResetOptions: noop,
    onOptionsOpen: noop,
    onOptionsClose: noop,
    getOptions: () => settings,
    onQuality: noop,
    onPostFx: noop,
    onDynamicResolution: noop,
    onFrameTarget: noop,
    onGenThreads: noop,
    onParticles: noop,
    onViewBob: noop,
    onAutoJump: noop,
    onTouchSensitivity: noop,
    onDebugOverlay: noop,
    onGreedy: noop,
    onMesherThreads: noop,
    onAutosaveInterval: noop,
    onExperimental: noop,
    onLandscapeMode: noop,
    onRandomTickSpeed: noop,
    onDaylightCycle: noop,
    onKeepInventory: noop,
    onMobSpawning: noop,
    onShowClouds: noop,
    onBlockGravity: noop,
    onRequireCorrectTool: noop,
    onFireSpread: noop,
    onWeather: noop,
    onColdWave: noop,
    onHeatWave: noop,
    onDustStorm: noop,
    onSandStorm: noop,
    onGeology: noop,
    onVillageContent: noop,
    onSortTransparent: noop,
    onJei: noop,
    onVanillaUI: noop,
    onDensityTerrain: noop,
    onTexturePackImport: () => [],
    onExportOptions: noopString,
    onCopyOptions: noop,
    onImportOptions: () => 0,
    onPaletteOpen: noop,
    onPaletteClose: noop,
    onCraftOpen: noop,
    onCampfireClose: noop,
    onRespawn: noop,
    onModeToggle: noop,
    onExportSave: noop,
    onImportSave: noop,
    getBindings: () => [],
    onRebind: noop,
    onResetBindings: noop,
    isSurvival: () => survival.isSurvival,
    getCount: () => 0,
  });

  const touch = isMobile ? new TouchControls(input, uiRoot, engine.renderer.domElement) : null;
  touch?.setVisible(false);

  const crackOverlay = new CrackOverlay(engine.scene);
  const highlight = new BlockHighlight(engine.scene);

  return {
    hud,
    craftingHost,
    touch,
    crackOverlay,
    highlight,
  };
}
