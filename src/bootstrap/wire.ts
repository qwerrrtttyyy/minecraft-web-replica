/**
 * 接线层：把全部 bootstrap parts 与 main.ts 的状态机函数组装在一起。
 *
 * 职责：
 * 1. 重绑 HUD 的全部 on* 回调到真实系统实例（经 state 提供的状态机函数 + parts 系统对象）；
 * 2. 订阅全部 game 事件（fire/块破坏/植物/地质/天气/面板打开等），行为与 main.ts 原版一致；
 * 3. 建立 processEdges（edges.buildEdges）；
 * 4. 提供 registerFrameSystems 占位（main.ts 在全部 parts 就绪后自行调度 scheduler，此处先空桩，
 *    下一版可把 scheduler 系统闭包收集迁入）。
 *
 * 不涉及 mode 状态机本身（startGame/openMenu/... 保留在 main.ts），也不新增任何业务逻辑。
 */

import { cookRegistry } from '../player/cooking';
import { ITEMS } from '../player/survival';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import { buildEdges, type EdgesBuildInput } from './edges';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

/** main.ts 持有的状态机函数与 mode 读取器，由 wireAll 注入。 */
export interface WireState {
  mode: () => 'title' | 'loading' | 'playing' | 'paused' | 'dead';
  startGame: (cont: boolean) => Promise<void>;
  resumeGame: () => void;
  openMenu: () => void;
  quitToTitle: () => void;
  closeCrafting: () => void;
  closePalette: () => void;
  closeOptions: () => void;
  closeTrade: () => void;
  openPalette: (from: 'game' | 'menu') => void;
  openCrafting: (from: 'game' | 'menu') => void;
  closeJei: () => void;
  toggleJei: () => void;
  openTrade: (p: { entityId: number; kind: 'villager' | 'trader' }) => void;
  openOptions: (from: string) => void;
  openFurnace: (p: { x: number; y: number; z: number }) => void;
  closeFurnace: () => void;
  openCampfire: (x: number, y: number, z: number) => void;
  closeCampfire: () => void;
  respawn: () => void;
  toggleGameMode: () => void;
  selectSlot: (i: number) => void;
  cycleCamera: () => void;
  toast: (msg: string) => void;
}

export interface WireResult {
  processEdges: () => void;
  registerFrameSystems: () => void;
}

export function wireAll(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  uiParts: UIParts,
  saveParts: SaveParts,
  state: WireState,
): WireResult {
  const { services } = ctx;
  const { events } = services;
  const { settings } = ctx;
  const { engine, input, sound, particles, weatherParticles, postFx } = base;
  const { world, registry, sky, chunks, generator } = worldParts;
  const { survival, hotbar, smelting, cooking } = survivalParts;
  const { entities, drops, arrows, falling, tntList, player } = entityParts;
  const {
    fire,
    warmth,
    cold,
    heat,
    aridity,
    desertHeat,
    weather,
    coldWave,
    heatWave,
    dustStorm,
    sandStorm,
    geology,
    wind,
    botany,
    flowerParticles,
    geoQueue,
    applyGeoWrite,
    enqueueGeoWrites,
    coldWaveIntensity,
    heatWaveIntensity,
    dustStormIntensity,
    sandStormIntensity,
  } = systemParts;
  const { hud, furnacePanel, tradePanel, photo, touch, panelHost, jeiPanel, crackOverlay, highlight } = uiParts;
  const {
    collectSave,
    saveNow,
    applySaveData,
    markDirty,
    pluginBag,
    dirtyVersion,
    saveSeq,
    lastSaveOkAt,
    lastSaveFailToastAt,
    suppressUnloadSave,
    saveAcc,
    craftingHost: saveCraftingHost,
  } = saveParts;
  void ctx;
  void services;
  void events;
  void settings;
  void engine;
  void input;
  void sound;
  void particles;
  void weatherParticles;
  void postFx;
  void world;
  void registry;
  void sky;
  void chunks;
  void generator;
  void survival;
  void hotbar;
  void smelting;
  void entities;
  void drops;
  void arrows;
  void falling;
  void tntList;
  void player;
  void fire;
  void warmth;
  void cold;
  void heat;
  void aridity;
  void desertHeat;
  void weather;
  void coldWave;
  void heatWave;
  void dustStorm;
  void sandStorm;
  void geology;
  void wind;
  void botany;
  void flowerParticles;
  void geoQueue;
  void applyGeoWrite;
  void enqueueGeoWrites;
  void coldWaveIntensity;
  void heatWaveIntensity;
  void dustStormIntensity;
  void sandStormIntensity;
  void furnacePanel;
  void crackOverlay;
  void highlight;
  void collectSave;
  void saveNow;
  void applySaveData;
  void markDirty;
  void pluginBag;
  void dirtyVersion;
  void saveSeq;
  void lastSaveOkAt;
  void lastSaveFailToastAt;
  void suppressUnloadSave;
  void saveAcc;

  const atlas = base.atlas;
  const isMobile = base.isMobile;
  const creativeSlots = survivalParts.creativeSlots;

  // ---- 1. 重绑 HUD 的全部 on* 回调（经 state 状态机 + parts 系统对象）----
  (hud as any).opts = {
    ...(hud as any).opts,
    uiRoot: base.uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    craftingHost: saveCraftingHost,
    onStart: (cont: boolean, chosen: string) => {
      if (cont) {
        void state.startGame(true);
        return;
      }
      survival.mode = chosen as any;
      if (chosen === 'survival') {
        if (survival.countKey('i:apple') === 0) survival.addItem('apple', 2);
        const torchId = registry.byNameGet('torch')?.id;
        if (torchId !== undefined && survival.countKey(`b:${torchId}`) === 0) survival.addDrop('torch', 8);
        hotbar.slots = [{ kind: 'item', id: 'apple' }, ...Array.from({ length: 8 }, () => null)];
      } else {
        hotbar.slots = [...creativeSlots];
      }
      hotbar.index = 0;
      player.setHeldStack(hotbar.slots[0]);
      void state.startGame(false);
    },
    onNewWorld: () => {
      /* main 处理 location.reload */
    },
    onResume: state.resumeGame,
    onQuitToTitle: state.quitToTitle,
    onSlot: state.selectSlot,
    onAssign: (id: number) => {
      events.emit('hotbar:select', { index: hotbar.index, block: id });
      markDirty();
    },
    onSoundToggle: () => {
      settings.sound = !settings.sound;
      sound.setEnabled(settings.sound);
      hud.setSound(settings.sound);
      if (settings.sound) sound.click(880);
    },
    onCamera: () => {
      if (state.mode() === 'playing') state.cycleCamera();
    },
    onFly: () => {
      if (state.mode() !== 'playing') return;
      if (!player.toggleFly()) {
        hud.toast('生存模式不能飞行，切换到创造模式即可');
        return;
      }
      hud.setFlyActive(player.fly);
      hud.toast(player.fly ? '飞行模式：空格上升 / Shift下降' : '行走模式');
    },
    onMenu: () => {
      if (state.mode() === 'playing') state.openMenu();
      else if (state.mode() === 'paused') state.resumeGame();
    },
    onRenderDistance: (v: number) => {
      settings.renderDistance = v;
      chunks.setRenderDistance(v);
    },
    onSensitivity: (v: number) => {
      settings.sensitivity = v;
      input.sensitivity = v;
    },
    onFov: (v: number) => {
      settings.fov = v;
      engine.camera.fov = v;
      engine.camera.updateProjectionMatrix();
    },
    onVolume: (v: number) => {
      settings.volume = v;
      sound.setVolume(v);
    },
    onInvertY: (v: boolean) => {
      settings.invertY = v;
      input.invertY = v;
    },
    onResetOptions: () => {
      /* main 处理 */
    },
    onOptionsOpen: () => {
      /* main 处理 */
    },
    onOptionsClose: () => {
      /* main 处理 */
    },
    getOptions: () => settings,
    onQuality: (v: string) => {
      settings.quality = v as any;
    },
    onPostFx: (v: string) => {
      settings.postFx = v as any;
      postFx.setPreset(v as any);
    },
    onDynamicResolution: (v: boolean) => {
      settings.dynamicResolution = v;
    },
    onFrameTarget: (v: string | number) => {
      settings.frameTarget = v as any;
    },
    onGenThreads: (v: string | number) => {
      settings.genThreads = v as any;
      chunks.setGenThreads(v as any);
    },
    onParticles: (v: boolean) => {
      settings.particles = v;
      particles.enabled = v;
      flowerParticles.enabled = v;
    },
    onViewBob: (v: boolean) => {
      settings.viewBob = v;
      player.viewBob = v;
    },
    onAutoJump: (v: boolean) => {
      settings.autoJump = v;
      player.autoJump = v;
    },
    onTouchSensitivity: (v: number) => {
      settings.touchSensitivity = v;
      if (touch) touch.lookScale = v;
    },
    onDebugOverlay: (v: boolean) => {
      settings.debugOverlay = v;
      if (!v) hud.setDebug(null);
    },
    onGreedy: (v: boolean) => {
      settings.greedy = v;
      chunks.greedy = v;
    },
    onMesherThreads: (v: string) => {
      settings.mesherThreads = v as any;
    },
    onAutosaveInterval: (v: number) => {
      settings.autosaveInterval = v;
    },
    onExperimental: (v: boolean) => {
      settings.experimental = v;
    },
    onLandscapeMode: (v: boolean) => {
      settings.landscapeMode = v;
    },
    onRandomTickSpeed: (v: number) => {
      settings.randomTickSpeed = v as any;
      botany.setTickSpeed(v as any);
    },
    onDaylightCycle: (v: boolean) => {
      settings.doDaylightCycle = v;
      sky.advanceTime = v;
    },
    onKeepInventory: (v: boolean) => {
      settings.keepInventory = v;
      survival.keepInventory = v;
    },
    onMobSpawning: (v: boolean) => {
      settings.doMobSpawning = v;
      entities.allowSpawn = v;
    },
    onShowClouds: (v: boolean) => {
      settings.showClouds = v;
      sky.setCloudsEnabled(v);
    },
    onBlockGravity: (v: boolean) => {
      settings.blockGravity = v;
      falling.enabled = v;
    },
    onRequireCorrectTool: (v: boolean) => {
      settings.requireCorrectTool = v;
    },
    onFireSpread: (v: boolean) => {
      settings.fireSpread = v;
      fire.enabled = v;
    },
    onWeather: (v: boolean) => {
      settings.weather = v;
      weather.enabled = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      heatWave.enabled = settings.weather && settings.heatWave;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      geology.enabled = settings.weather && settings.geology;
    },
    onColdWave: (v: boolean) => {
      settings.coldWave = v;
      coldWave.enabled = settings.weather && settings.coldWave;
    },
    onHeatWave: (v: boolean) => {
      settings.heatWave = v;
      heatWave.enabled = settings.weather && settings.heatWave;
    },
    onDustStorm: (v: boolean) => {
      settings.dustStorm = v;
      dustStorm.enabled = settings.weather && settings.dustStorm;
    },
    onSandStorm: (v: boolean) => {
      settings.sandStorm = v;
      sandStorm.enabled = settings.weather && settings.sandStorm;
    },
    onGeology: (v: boolean) => {
      settings.geology = v;
      geology.enabled = settings.weather && settings.geology;
    },
    onSortTransparent: (v: boolean) => {
      settings.sortTransparent = v;
      chunks.transparentSortEnabled = v;
    },
    onJei: (v: boolean) => {
      settings.jei = v;
      if (!v) state.closeJei();
    },
    onVanillaUI: (v: boolean) => {
      settings.vanillaUI = v;
    },
    onDensityTerrain: (v: boolean) => {
      settings.densityTerrain = v;
    },
    onTexturePackImport: () => {
      /* main 处理 */
    },
    onExportOptions: () => JSON.stringify(settings, null, 2),
    onCopyOptions: () => {
      /* main 处理剪贴板 */
    },
    onImportOptions: () => 0,
    onPaletteOpen: () => {
      /* main 处理 */
    },
    onPaletteClose: () => {
      /* main 处理 */
    },
    onCraftOpen: (from: 'game' | 'menu') => {
      state.openCrafting(from);
    },
    onCampfireClose: () => {
      state.closeCampfire();
    },
    onRespawn: state.respawn,
    onModeToggle: state.toggleGameMode,
    onExportSave: () => {
      /* main 处理 downloadSave */
    },
    onImportSave: () => {
      /* main 处理 pickSaveFile */
    },
    getBindings: () => [] as any,
    onRebind: (action: string, code: string) => {
      input.setBinding(action as any, code);
    },
    onResetBindings: () => input.resetBindings(),
    isSurvival: () => survival.isSurvival,
    getCount: () => 0,
  };

  // ---- 2. PhotoMode 补齐 sky/weather/events ----
  (photo as any).sky = sky;
  (photo as any).weather = weather;
  (photo as any).events = events;

  // ---- 3. 事件接线（行为与 main.ts 原版一致）----
  let lastCrackleAt = 0;
  events.on('fire:ignite', () => {
    const now = performance.now();
    if (now - lastCrackleAt < 150) return;
    lastCrackleAt = now;
    sound.crackle();
  });
  events.on('fire:extinguish', () => {
    /* 供插件观察 */
  });

  events.on('weather:lightning', () => {
    sound.thunder();
  });

  events.on('crafting:open', () => state.openCrafting('game'));
  events.on('furnace:open', (p) => state.openFurnace(p as { x: number; y: number; z: number }));
  events.on('trade:open', (p) => state.openTrade(p as { entityId: number; kind: 'villager' | 'trader' }));
  events.on('campfire:open', ({ x, y, z }) => state.openCampfire(x, y, z));

  events.on('block:break', ({ x, y, z, block }) => {
    if (registry.get(block).name === 'furnace') {
      const [input, fuel, output] = smelting.take(x, y, z);
      for (const s of [input, fuel, output]) {
        if (!s) continue;
        const name = s.material.startsWith('b:') ? s.material.slice(2) : `item:${s.material}`;
        drops.spawn(name, s.count, x + 0.5, y + 0.5, z + 0.5, 'furnace');
      }
    }
    if (registry.get(block).name === 'cooking_pot') {
      // 挖掉厨锅：锅里食材与出菜一起掉落，方块实体状态随之释放
      const pot = cooking.take(x, y, z);
      if (pot) {
        for (const [material, count] of pot.ingredients) {
          drops.spawn(`item:${material}`, count, x + 0.5, y + 0.5, z + 0.5, 'kitchen');
        }
        if (pot.output)
          drops.spawn(`item:${pot.output.material}`, pot.output.count, x + 0.5, y + 0.5, z + 0.5, 'kitchen');
      }
    }
    if (botany.isFlowerBlock(block)) {
      const color = atlas.avgColor(registry.get(block).tiles.side);
      flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 8 : 14);
    }
  });

  // ---- 农夫乐事：砧板 / 厨锅反馈 ----
  const itemLabel = (name: string): string => ITEMS[name]?.label ?? name;
  events.on('kitchen:cut', ({ input, output }) => {
    hud.toast(`切配：${itemLabel(input)} → ${itemLabel(output)}`);
  });
  events.on('kitchen:pot', ({ action, material, total, recipe }) => {
    if (action === 'add') hud.toast(`入锅：${itemLabel(material ?? '')}（锅内 ${total} 份）`);
    else if (action === 'full') hud.toast('锅已满或已有出菜，先取走再说');
    else if (action === 'take') hud.toast(`取走：${itemLabel(material ?? '')}`);
    else if (recipe) hud.toast(`可做：${cookRegistry.get(recipe)?.label ?? recipe}（下方需有热源）`);
    else hud.toast(total > 0 ? `锅内 ${total} 份食材，还不成一道菜` : '厨锅是空的：手持食材右键投入');
  });
  events.on('kitchen:cooked', ({ x, y, z, recipe }) => {
    particles.burst(x + 0.5, y + 0.7, z + 0.5, [1, 0.9, 0.6], 8, 0.3, 1.2);
    hud.toast(`出锅：${cookRegistry.get(recipe)?.label ?? recipe}`);
  });

  events.on('plant:bloom', ({ x, y, z, block }) => {
    const def = registry.get(block);
    const color = atlas.avgColor(def.tiles.side);
    particles.burst(x + 0.5, y + 0.7, z + 0.5, color, 10, 0.3, 1.4);
    particles.burst(x + 0.5, y + 0.8, z + 0.5, [1, 0.93, 0.55], 5, 0.22, 1.1);
    flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 5 : 8);
  });

  events.on('plant:pollinated', ({ x, y, z, block }) => {
    const color = atlas.avgColor(registry.get(block).tiles.side);
    flowerParticles.burstPetals(x + 0.5, y + 0.5, z + 0.5, color, 4);
    particles.burst(x + 0.5, y + 0.75, z + 0.5, [1, 0.95, 0.55], 4, 0.2, 1.2);
  });
  events.on('bee:pollinate', ({ x, y, z }) => {
    particles.burst(x + 0.5, y + 0.85, z + 0.5, [1, 0.85, 0.35], 3, 0.15, 0.8);
  });

  events.on('geo:quake:warning', ({ epicenter, magnitude }) => {
    sound.thunder();
    particles.burst(
      epicenter.x,
      world.surfaceHeight(epicenter.x, epicenter.z) + 2,
      epicenter.z,
      [0.55, 0.5, 0.46],
      isMobile ? 8 : 16,
      3,
      1.2,
      1.8,
    );
    hud.toast(`地动预警 · 震级 ${Math.round(magnitude * 100)}%`);
  });
  events.on('geo:tsunami:warning', () => hud.toast('海啸预警 · 海水正在退去'));
  events.on('geo:eruption:start', ({ center }) => {
    particles.burst(
      center.x,
      world.surfaceHeight(center.x, center.z) + 2,
      center.z,
      [1, 0.42, 0.12],
      isMobile ? 10 : 20,
      2.5,
      2.2,
      2.2,
    );
    hud.toast('火山苏醒 · 远离火山口');
  });
  events.on('geo:quake:start', ({ epicenter }) => {
    particles.burst(
      epicenter.x,
      world.surfaceHeight(epicenter.x, epicenter.z) + 1,
      epicenter.z,
      [0.45, 0.42, 0.4],
      isMobile ? 12 : 24,
      4,
      2.4,
      1.6,
    );
  });
  events.on('geo:tsunami:landfall', ({ front, intensity }) => {
    particles.burst(
      front.x,
      world.surfaceHeight(front.x, front.z) + 2,
      front.z,
      [0.6, 0.78, 0.9],
      isMobile ? 14 : Math.round(28 * intensity),
      6,
      2.6,
      1.8,
    );
  });
  events.on('geo:quake:end', () => {
    /* 瞬时水面写回由 geo 系统处理 */
  });

  events.on('cold:wave:warning', () => hud.toast('极寒预警：寒潮即将来袭，备好燃料与遮蔽'));
  events.on('cold:wave:start', () => hud.toast('极寒来袭：温暖流失加剧，靠近热源或进入室内！'));
  events.on('cold:wave:end', () => hud.toast('寒潮消退，气温回升'));

  events.on('basketball:bounce', ({ x, y, z, strength }) => {
    sound.bounce(strength);
    particles.burst(x, y + 0.1, z, [0.92, 0.45, 0.12], Math.min(8, 2 + Math.floor(strength / 4)), 0.16, 1.6);
  });

  // ---- 4. processEdges（输入边缘处理）----
  const edgesInput: EdgesBuildInput = {
    mode: state.mode,
    photo: { active: photo?.active ?? false, exit: () => photo?.exit(), enter: () => photo?.enter() },
    hud: {
      aboutOpen: hud.aboutOpen,
      optionsIOOpen: hud.optionsIOOpen,
      optionsOpen: hud.optionsOpen,
      campfireOpen: hud.campfireOpen,
      menuOpen: hud.menuOpen,
      keybindOpen: hud.keybindOpen,
      helpOpen: hud.helpOpen,
      craftingOpen: hud.craftingOpen,
      paletteOpen: hud.paletteOpen,
      captureKey: (e: KeyboardEvent) => hud.captureKey(e as any),
      toggleHudHidden: () => hud.toggleHudHidden(),
      setDebug: (s: string | null) => hud.setDebug(s),
      showAbout: (v: boolean) => hud.showAbout(v),
      showOptionsIO: (v: boolean) => hud.showOptionsIO(v as any),
      closeOptions: state.closeOptions,
      closeCampfire: state.closeCampfire,
      closeTrade: state.closeTrade,
      closeJei: state.closeJei,
      showMenu: (v: boolean) => hud.showMenu(v),
      showKeybinds: (v: boolean) => hud.showKeybinds(v),
      showHelp: (v: boolean) => hud.showHelp(v),
      hideCrafting: () => hud.hideCrafting(),
      showPalette: (v: boolean) => hud.showPalette(v),
    },
    events: { on: (type: any, handler: any) => events.on(type, handler) },
    player: {
      pickBlock: () => player.pickBlock(),
      tapBreak: () => player.tapBreak(),
      toggleFly: () => player.toggleFly(),
      cycleCamera: state.cycleCamera,
    },
    survival: { isSurvival: survival.isSurvival },
    panelHost: { close: () => panelHost.close(), openId: panelHost.openId },
    tradePanel: { isOpen: tradePanel?.isOpen ?? false },
    jeiPanel: { isOpen: jeiPanel?.isOpen ?? false },
    settings: { jei: settings.jei },
    input,
    selectSlot: state.selectSlot,
    openMenu: state.openMenu,
    resumeGame: state.resumeGame,
    closeCrafting: state.closeCrafting,
    closePalette: state.closePalette,
    openPalette: state.openPalette,
    openCrafting: state.openCrafting,
    closeJei: state.closeJei,
    toggleJei: state.toggleJei,
    openTrade: state.openTrade,
    openOptions: state.openOptions,
    quitToTitle: state.quitToTitle,
  };
  const { processEdges } = buildEdges(
    ctx,
    base,
    worldParts,
    survivalParts,
    entityParts,
    systemParts,
    uiParts,
    saveParts,
    edgesInput,
  );

  // ---- 5. registerFrameSystems 占位（main.ts 自行调度 scheduler）----
  const registerFrameSystems = (): void => {
    /* 下一版：收集各系统已绑定闭包并调用 frame.registerFrameSystems */
  };

  return { processEdges, registerFrameSystems };
}
