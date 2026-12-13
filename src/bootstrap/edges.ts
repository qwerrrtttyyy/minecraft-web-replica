/**
 * 输入边缘处理层：processEdges。
 *
 * 逻辑与 main.ts 原版逐字一致：消费 input.consumeEdges()，按 mode/面板/摄影模式
 * 优先级分发 pause/palette/jei/slot/camera/fly/pick/debug/hud/photo/tapBreak。
 * mode 与各 open/close 回调经 `EdgesBuildInput` 注入（由 wire.ts 在 ui 真实建好后
 * 绑定），因此本模块不依赖 main.ts 闭包，也不与 ui 模块循环依赖。
 */

import type { Input } from '../input/input';
import { isLockPauseEdge } from '../photo/photoFrames';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

export interface EdgesBuildInput {
  mode: () => 'title' | 'loading' | 'playing' | 'paused' | 'dead';
  photo: {
    active: boolean;
    exit: () => void;
    enter: () => void;
  } | null;
  hud: {
    aboutOpen: boolean;
    optionsIOOpen: boolean;
    optionsOpen: boolean;
    campfireOpen: boolean;
    menuOpen: boolean;
    keybindOpen: boolean;
    helpOpen: boolean;
    craftingOpen: boolean;
    paletteOpen: boolean;
    captureKey: (e: KeyboardEvent) => boolean;
    toggleHudHidden: () => void;
    setDebug: (s: string | null) => void;
    showAbout: (v: boolean) => void;
    showOptionsIO: (v: boolean) => void;
    closeOptions: () => void;
    closeCampfire: () => void;
    closeTrade: () => void;
    closeJei?: () => void;
    showMenu: (v: boolean) => void;
    showKeybinds: (v: boolean) => void;
    showHelp: (v: boolean) => void;
    hideCrafting: () => void;
    showPalette: (v: boolean) => void;
  };
  events: {
    on: (type: string, handler: (e: any) => void) => void;
  };
  player: {
    pickBlock: () => void;
    tapBreak: () => void;
  };
  /** 飞行键：切换飞行并同步 HUD 指示 / 提示（由 wire 注入） */
  onFly: () => void;
  /** 视角键：切换相机并提示（由 wire 注入） */
  cycleCamera: () => void;
  /** F3：开关调试面板（由 wire 注入） */
  toggleDebug: () => void;
  /** 当前快捷栏选中格（滚轮换格用） */
  hotbarIndex: () => number;
  survival: { isSurvival: boolean };
  panelHost: { close: () => void; openId: string | null } | null;
  tradePanel: { isOpen: boolean } | null;
  jeiPanel: { isOpen: boolean } | null;
  settings: { jei: boolean };
  input: Input;
  selectSlot: (i: number) => void;
  openMenu: () => void;
  resumeGame: () => void;
  closeCrafting: () => void;
  closePalette: () => void;
  openPalette: (from: 'game' | 'menu') => void;
  openCrafting: (from: 'game' | 'menu') => void;
  closeJei: () => void;
  toggleJei: () => void;
  openTrade: (p: { entityId: number; kind: 'villager' | 'trader' }) => void;
  openOptions: (from: string) => void;
  quitToTitle: () => void;
}

export interface EdgesParts {
  processEdges: () => void;
}

export function buildEdges(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  uiParts: UIParts,
  saveParts: SaveParts,
  input: EdgesBuildInput,
): EdgesParts {
  void ctx;
  void base;
  void worldParts;
  void survivalParts;
  void entityParts;
  void systemParts;
  void uiParts;
  void saveParts;

  const {
    mode,
    photo,
    hud,
    player,
    panelHost,
    tradePanel,
    jeiPanel,
    settings,
    input: inputObj,
    selectSlot,
    openMenu,
    resumeGame,
    closeCrafting,
    closePalette,
    openPalette,
    closeJei,
    toggleJei,
    onFly,
    cycleCamera,
    toggleDebug,
    hotbarIndex,
  } = input;

  let pauseHandled = false;

  const processEdges = (): void => {
    const edges = inputObj.consumeEdges();
    pauseHandled = false;
    for (const e of edges) {
      if (photo?.active && e.type !== 'photo' && e.type !== 'pause' && e.type !== 'debug') continue;
      if (e.type === 'pause') {
        if (pauseHandled) continue;
        pauseHandled = true;
      }
      switch (e.type) {
        case 'pause':
          if (photo?.active) {
            if (isLockPauseEdge(e)) break;
            photo.exit();
            break;
          }
          if (hud.aboutOpen) {
            hud.showAbout(false);
          } else if (hud.optionsIOOpen) {
            hud.showOptionsIO(false);
          } else if (hud.optionsOpen) {
            hud.closeOptions();
          } else if (hud.campfireOpen) {
            hud.closeCampfire();
          } else if (tradePanel?.isOpen) {
            hud.closeTrade();
          } else if (mode() === 'playing') {
            openMenu();
          } else if (mode() === 'paused') {
            if (hud.keybindOpen) hud.showKeybinds(false);
            else if (hud.helpOpen) hud.showHelp(false);
            else if (hud.craftingOpen) closeCrafting();
            else if (jeiPanel?.isOpen) closeJei();
            else if (panelHost?.openId) panelHost.close();
            else if (hud.paletteOpen) closePalette();
            else if (hud.menuOpen) resumeGame();
          }
          break;
        case 'palette':
          if (mode() === 'playing') openPalette('game');
          else if (mode() === 'paused' && hud.paletteOpen) closePalette();
          break;
        case 'jei':
          if (mode() === 'playing' && settings.jei) toggleJei();
          else if (jeiPanel?.isOpen) closeJei();
          break;
        case 'slot':
          if (mode() === 'playing') {
            const se = e as { absolute?: boolean; value?: number };
            selectSlot(se.absolute ? (se.value ?? 0) : hotbarIndex() + (se.value ?? 0));
          }
          break;
        case 'camera':
          if (mode() === 'playing') cycleCamera();
          break;
        case 'fly':
          if (mode() === 'playing') onFly();
          break;
        case 'pick':
          if (mode() === 'playing') player.pickBlock();
          break;
        case 'debug':
          toggleDebug();
          break;
        case 'hud':
          if (mode() === 'playing') hud.toggleHudHidden();
          break;
        case 'photo':
          if (photo?.active) photo.exit();
          else photo?.enter();
          break;
        case 'tapBreak':
          if (mode() === 'playing') player.tapBreak();
          break;
      }
    }
  };

  return { processEdges };
}
