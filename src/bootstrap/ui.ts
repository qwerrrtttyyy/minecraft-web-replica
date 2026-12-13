/**
 * 界面层：HUD、熔炉/交易/营火面板、摄影模式、触控、面板宿主、JEI、裂纹/高亮。
 *
 * buildUI 建立全部界面对象；全部 `on*` 回调先用占位，由 `wire.ts` 在对象就绪后
 * 经 `hud.opts` 逐字段重绑到真实系统实例，从而避免 build 阶段的循环依赖。
 */

import { HUD } from '../ui/hud';
import { FurnacePanel } from '../ui/furnace';
import { TradePanel } from '../ui/trade';
import { PhotoMode } from '../photo/PhotoMode';
import { TouchControls } from '../input/touch';
import { PanelHost } from '../services/ui/PanelHost';
import { JeiPanel } from '../ui/jei';
import { BlockHighlight } from '../gfx/highlight';
import { CrackOverlay } from '../gfx/crackOverlay';
import type { BootstrapCtx } from './ctx';
import type { BaseParts } from './base';
import type { WorldParts } from './world';
import type { SurvivalParts } from './survival';
import type { EntityParts } from './entities';
import type { SystemParts } from './systems';
import type { CraftingHost } from '../ui/crafting';

export interface UIParts {
  hud: HUD;
  craftingHost: CraftingHost;
  furnacePanel: FurnacePanel | null;
  tradePanel: TradePanel | null;
  photo: PhotoMode | null;
  touch: TouchControls | null;
  panelHost: PanelHost;
  jeiPanel: JeiPanel | null;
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
  entityParts: EntityParts,
  systemParts: SystemParts,
): UIParts {
  const { settings } = ctx;
  const { registry } = worldParts;
  const { survival, hotbar } = survivalParts;
  const { player } = entityParts;
  const { engine, uiRoot, atlas, input } = base;
  void systemParts;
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

  const furnacePanel = new FurnacePanel(
    {
      cell: () => ({ input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }),
      getMaterials: () => [],
      put: () => false,
      returnSlot: noop,
      collect: noop,
      onClose: noop,
    },
    atlas,
    registry,
  );
  uiRoot.appendChild(furnacePanel.root);

  const tradePanel = new TradePanel(craftingHost, atlas, registry, noop, () => noop());
  uiRoot.appendChild(tradePanel.root);

  const photo = new PhotoMode({
    engine,
    input,
    player,
    sky: null as any,
    weather: null as any,
    hud,
    uiRoot,
    canEnter: () => false,
    biomeAt: () => 'unknown',
    getRenderDistance: () => 0,
    events: null as any,
  });

  const touch = isMobile ? new TouchControls(input, uiRoot, engine.renderer.domElement) : null;
  touch?.setVisible(false);

  const panelHost = new PanelHost({
    addMenuButton: () => noop,
    showPanel: noop,
    hidePanel: noop,
    anchor: () => document.createElement('div'),
    addSlotDecorator: () => noop,
    enter: noop,
    leave: noop,
    isSurvival: () => survival.isSurvival,
    toast: noop,
  });

  const jeiPanel: JeiPanel | null = null;
  const crackOverlay = new CrackOverlay(engine.scene);
  const highlight = new BlockHighlight(engine.scene);

  return {
    hud,
    craftingHost,
    furnacePanel,
    tradePanel,
    photo,
    touch,
    panelHost,
    jeiPanel,
    crackOverlay,
    highlight,
  };
}
