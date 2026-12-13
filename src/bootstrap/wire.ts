/**
 * 接线层：把全部 bootstrap parts 与 main.ts 的状态机函数组装在一起。
 *
 * 职责：
 * 1. 建立「设置项 → 写入 + 即时生效」的唯一入口表（applyOption）：HUD 回调、设置重置、
 *    设置导入、CraftAPI.settings 与启动时的全量应用全部走这一份，避免各写各的副作用；
 * 2. 重绑 HUD / 合成 / 营火 / 熔炉 / 交易 / JEI 的全部回调与宿主到真实系统实例；
 * 3. 订阅全部 game 事件（fire/块破坏/植物/地质/天气/面板打开等），行为与 main.ts 原版一致；
 * 4. 建立 processEdges（edges.buildEdges，全部状态经 getter 实时读取）；
 * 5. 提供 registerFrameSystems：把 main.ts 的系统闭包交给 frame.ts 统一注册（时序契约集中一处）。
 *
 * 不涉及 mode 状态机本身（startGame/openMenu/... 保留在 main.ts），也不新增任何业务逻辑。
 */

import { mobileDefaultOptions, normalizeOptions, type Options, persistOptions, qualityScale } from '../core/options';
import type { GameMode } from '../core/types';
import { loadTexturePackInto } from '../gfx/texturePack';
import { ACTION_LABELS, codeLabel, type GameAction } from '../input/keybindings';
import { materialToStack } from '../player/crafting';
import { type FurnaceCell, fuelUnitsOf, smeltOutputOf } from '../player/smelting';
import type { Stack } from '../player/survival';
import { downloadSave, pickSaveFile } from '../save/save';
import type { CraftingHost } from '../ui/crafting';
import type { FurnaceHost } from '../ui/furnace';
import type { WorldDescriptor } from '../world/planet';
import type { TerrainMode, WorldType } from '../world/worldTypes';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import { buildEdges, type EdgesBuildInput } from './edges';
import type { EntityParts } from './entities';
import { type FrameBuildInput, registerFrameSystems as registerFrame } from './frame';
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
  /** 创建新世界（清档 → 写 sessionStorage → reload） */
  newWorld: (
    seed: number | undefined,
    mode: GameMode,
    world: WorldType | WorldDescriptor,
    terrainMode?: TerrainMode,
  ) => void;
  /** 切换游戏模式（重建快捷栏 / 同步 HUD） */
  applyMode: (m: GameMode) => void;
  /** 点燃 TNT */
  igniteTnt: (x: number, y: number, z: number) => void;
  /** 原版界面风格开关的 DOM 副作用 */
  applyVanillaUI: (v: boolean) => void;
  /** 实验性内容开关（WASM / 插件载体 / Rust V2 同步） */
  setExperimental: (v: boolean) => void;
  /** 当前打开的熔炉坐标（熔炉面板宿主用） */
  furnaceTarget: () => { x: number; y: number; z: number } | null;
  /** URL 调试参数已强制接管的项目：设置页再改也只写设置值，不覆盖运行态 */
  forced: { greedy: boolean; mesher: boolean; genWorkers: boolean };
}

/** CraftAPI.settings 的真实实现（与 CraftAPI['settings'] 同形） */
export interface SettingsApi {
  renderDistance(v: number): void;
  sensitivity(v: number): void;
  fov(v: number): void;
  sound(v: boolean): void;
  volume(v: number): void;
  invertY(v: boolean): void;
  quality(v: Options['quality']): void;
  particles(v: boolean): void;
  viewBob(v: boolean): void;
  autoJump(v: boolean): void;
  touchSensitivity(v: number): void;
  debugOverlay(v: boolean): void;
  greedy(v: boolean): void;
  mesherThreads(v: Options['mesherThreads']): void;
  autosaveInterval(v: number): void;
  exportOptions(): string;
  importOptions(json: string): number;
}

export interface WireResult {
  processEdges: () => void;
  /** 注册帧系统：main 提供各系统已绑定闭包，阶段 / 优先级 / 档位契约集中在 frame.ts */
  registerFrameSystems: (systems: FrameBuildInput['systems']) => void;
  /** 完整的背包宿主（合成 / 营火 / 交易 / 熔炉共用） */
  craftingHost: CraftingHost;
  settingsApi: SettingsApi;
}

const EMPTY_FURNACE_CELL: FurnaceCell = { input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 };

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
  const { engine, input, sound, particles, weatherParticles, postFx, qualityGovernor, atlas, uiRoot } = base;
  const isMobile = base.isMobile;
  const { world, registry, sky, chunks } = worldParts;
  const { survival, hotbar, smelting, creativeSlots } = survivalParts;
  const { entities, drops, player } = entityParts;
  const {
    fire,
    weather,
    coldWave,
    heatWave,
    dustStorm,
    sandStorm,
    geology,
    botany,
    flowerParticles,
    coldWaveIntensity,
  } = systemParts;
  const { hud, furnacePanel, tradePanel, photo, touch, panelHost, jeiPanel } = uiParts;
  const { collectSave, applySaveData, markDirty, craftingHost: bagHost } = saveParts;
  void services;
  void weatherParticles;
  void world;
  void drops;
  void creativeSlots;
  void coldWaveIntensity;

  // ---- 1. 设置项的唯一「写入 + 即时生效」入口 ----
  const applyOption: { [K in keyof Options]: (v: Options[K]) => void } = {
    sound: (v) => {
      settings.sound = v;
      sound.setEnabled(v);
      hud.setSound(v);
    },
    volume: (v) => {
      settings.volume = v;
      sound.setVolume(v);
    },
    renderDistance: (v) => {
      settings.renderDistance = v;
      chunks.setRenderDistance(v);
    },
    sensitivity: (v) => {
      settings.sensitivity = v;
      input.sensitivity = v;
    },
    fov: (v) => {
      settings.fov = v;
      engine.camera.fov = v;
      engine.camera.updateProjectionMatrix();
    },
    invertY: (v) => {
      settings.invertY = v;
      input.invertY = v;
    },
    quality: (v) => {
      settings.quality = v;
      // 固定档位直接锁定渲染分辨率；auto 交回 governor（复位到上限并立刻同步到引擎，
      // 否则标题 / 暂停等非 playing 状态下会一直停在上一档的倍率）
      const scale = qualityScale(v);
      if (scale !== null) {
        engine.setQualityScale(scale);
        return;
      }
      qualityGovernor.reset();
      engine.setQualityScale(qualityGovernor.stats().scale);
    },
    particles: (v) => {
      settings.particles = v;
      particles.enabled = v;
      flowerParticles.enabled = v;
    },
    viewBob: (v) => {
      settings.viewBob = v;
      player.viewBob = v;
    },
    autoJump: (v) => {
      settings.autoJump = v;
      player.autoJump = v;
    },
    touchSensitivity: (v) => {
      settings.touchSensitivity = v;
      if (touch) touch.lookScale = v;
    },
    debugOverlay: (v) => {
      settings.debugOverlay = v;
      if (!v) hud.setDebug(null);
    },
    greedy: (v) => {
      settings.greedy = v;
      if (!state.forced.greedy) chunks.greedy = v;
    },
    mesherThreads: (v) => {
      settings.mesherThreads = v;
      if (state.forced.mesher) return;
      chunks.setWorkerPoolSize(v === 'auto' ? chunks.recommendedPoolSize() : v === 'main' ? 0 : v);
    },
    autosaveInterval: (v) => {
      settings.autosaveInterval = v;
    },
    experimental: (v) => {
      // 值未变时不重复同步（启动时组装根已按设置初始化 WASM / 插件载体）
      if (settings.experimental === v) return;
      state.setExperimental(v);
    },
    landscapeMode: (v) => {
      settings.landscapeMode = v;
      // body 上的 class 供全局样式（宽屏重排 / 旋转提示遮罩）使用，HUD 根节点同步一份
      document.body.classList.toggle('landscape-mode', v);
      hud.setLandscape(v, isMobile);
    },
    randomTickSpeed: (v) => {
      settings.randomTickSpeed = v;
      botany.setTickSpeed(v);
    },
    doDaylightCycle: (v) => {
      settings.doDaylightCycle = v;
      sky.advanceTime = v;
    },
    keepInventory: (v) => {
      settings.keepInventory = v;
      survival.keepInventory = v;
    },
    doMobSpawning: (v) => {
      settings.doMobSpawning = v;
      entities.allowSpawn = v;
    },
    showClouds: (v) => {
      settings.showClouds = v;
      sky.setCloudsEnabled(v);
    },
    blockGravity: (v) => {
      settings.blockGravity = v;
      entityParts.falling.enabled = v;
    },
    fireSpread: (v) => {
      settings.fireSpread = v;
      fire.enabled = v;
    },
    requireCorrectTool: (v) => {
      settings.requireCorrectTool = v;
    },
    weather: (v) => {
      settings.weather = v;
      weather.enabled = v;
      coldWave.enabled = v && settings.coldWave;
      heatWave.enabled = v && settings.heatWave;
      dustStorm.enabled = v && settings.dustStorm;
      sandStorm.enabled = v && settings.sandStorm;
      geology.enabled = v && settings.geology;
    },
    coldWave: (v) => {
      settings.coldWave = v;
      coldWave.enabled = settings.weather && v;
    },
    villageContent: (v) => {
      settings.villageContent = v;
      entities.villageEnabled = v;
    },
    heatWave: (v) => {
      settings.heatWave = v;
      heatWave.enabled = settings.weather && v;
    },
    dustStorm: (v) => {
      settings.dustStorm = v;
      dustStorm.enabled = settings.weather && v;
    },
    sandStorm: (v) => {
      settings.sandStorm = v;
      sandStorm.enabled = settings.weather && v;
    },
    geology: (v) => {
      settings.geology = v;
      geology.enabled = settings.weather && v;
    },
    sortTransparent: (v) => {
      settings.sortTransparent = v;
      chunks.transparentSortEnabled = v;
    },
    jei: (v) => {
      settings.jei = v;
      if (!v) state.closeJei();
    },
    dynamicResolution: (v) => {
      settings.dynamicResolution = v;
    },
    postFx: (v) => {
      settings.postFx = v;
      postFx.setPreset(v);
    },
    frameTarget: (v) => {
      settings.frameTarget = v;
      // auto = 跟随屏幕实测刷新率（governor 默认目标 120，由 effectiveTargetFps 取最小值）
      qualityGovernor.configure({ targetFps: v === 'auto' ? 120 : v });
    },
    genThreads: (v) => {
      settings.genThreads = v;
      if (!state.forced.genWorkers) chunks.setGenThreads(v);
    },
    vanillaUI: (v) => {
      settings.vanillaUI = v;
      state.applyVanillaUI(v);
    },
    densityTerrain: (v) => {
      settings.densityTerrain = v;
    },
  };

  /** 写入单个设置项并持久化；编辑标记让下一次自动保存把新设置带进存档 */
  const setOption = <K extends keyof Options>(key: K, v: Options[K]): void => {
    applyOption[key](v);
    persistOptions(settings);
    markDirty();
  };

  /** 把当前 settings 全量应用到运行态（启动 / 重置 / 导入共用） */
  const applyAllOptions = (): void => {
    for (const key of Object.keys(applyOption) as (keyof Options)[]) {
      (applyOption[key] as (v: unknown) => void)(settings[key]);
    }
    persistOptions(settings);
  };

  const importOptions = (json: string): number => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      hud.toast('设置导入失败：不是合法的 JSON');
      return 0;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      hud.toast('设置导入失败：顶层必须是对象');
      return 0;
    }
    const raw = parsed as Partial<Options>;
    const applied = (Object.keys(raw) as (keyof Options)[]).filter((k) => k in applyOption).length;
    Object.assign(settings, normalizeOptions(raw, mobileDefaultOptions(isMobile)));
    applyAllOptions();
    markDirty();
    hud.toast(`已应用 ${applied} 项设置`);
    return applied;
  };

  const settingsApi: SettingsApi = {
    renderDistance: (v) => setOption('renderDistance', v),
    sensitivity: (v) => setOption('sensitivity', v),
    fov: (v) => setOption('fov', v),
    sound: (v) => setOption('sound', v),
    volume: (v) => setOption('volume', v),
    invertY: (v) => setOption('invertY', v),
    quality: (v) => setOption('quality', v),
    particles: (v) => setOption('particles', v),
    viewBob: (v) => setOption('viewBob', v),
    autoJump: (v) => setOption('autoJump', v),
    touchSensitivity: (v) => setOption('touchSensitivity', v),
    debugOverlay: (v) => setOption('debugOverlay', v),
    greedy: (v) => setOption('greedy', v),
    mesherThreads: (v) => setOption('mesherThreads', v),
    autosaveInterval: (v) => setOption('autosaveInterval', v),
    exportOptions: () => JSON.stringify(settings, null, 2),
    importOptions,
  };

  // ---- 2. 背包宿主（合成 / 营火 / 交易 / 熔炉共用）与各面板重绑 ----
  const craftingHost: CraftingHost = {
    ...bagHost,
    onCrafted: (recipe, result) => {
      events.emit('crafting:crafted', { recipe: recipe.id, result: result.material, count: result.count });
      sound.click(520);
      markDirty();
    },
    onClose: state.closeCrafting,
    sortMaterials: () => {
      survival.sortInventory();
      markDirty();
    },
  };
  hud.setCraftingHost(craftingHost);

  const furnaceHost: FurnaceHost = {
    cell: () => {
      const t = state.furnaceTarget();
      return t ? smelting.cell(t.x, t.y, t.z) : EMPTY_FURNACE_CELL;
    },
    getMaterials: () => bagHost.getMaterials(),
    put: (material) => {
      const t = state.furnaceTarget();
      if (!t) return false;
      const stack = materialToStack(material, registry);
      if (!stack) return false;
      // 槽位材料用裸名（物品名或方块名），与熔炼 / 燃料注册表的键一致
      const name = material.startsWith('item:') ? material.slice(5) : material;
      const moved = smeltOutputOf(name)
        ? smelting.putInput(survival, t.x, t.y, t.z, name, 1, stack)
        : fuelUnitsOf(name) > 0
          ? smelting.putFuelFrom(survival, t.x, t.y, t.z, name, 1, stack)
          : 0;
      if (moved > 0) markDirty();
      return moved > 0;
    },
    returnSlot: (slot) => {
      const t = state.furnaceTarget();
      if (!t) return;
      const cell = smelting.cell(t.x, t.y, t.z);
      const held = cell[slot];
      if (!held) return;
      // 背包放不下时原样留在槽里，绝不吞玩家物品
      if (!survival.addDrop(held.material, held.count)) {
        hud.toast('背包已满，材料留在熔炉里');
        return;
      }
      cell[slot] = null;
      if (slot === 'input') cell.progress = 0;
      markDirty();
    },
    collect: () => {
      const t = state.furnaceTarget();
      if (!t) return;
      if (smelting.takeOutput(survival, t.x, t.y, t.z)) {
        sound.pickup();
        markDirty();
      }
    },
    onClose: state.closeFurnace,
  };
  furnacePanel?.setHost(furnaceHost);

  tradePanel?.bind(craftingHost, state.closeTrade, (payload) => {
    events.emit('trade:deal', payload);
    sound.click(880);
    markDirty();
  });

  jeiPanel?.setHost({ onClose: state.closeJei });

  // ---- 3. 材质包导入（串行队列：后一次导入作废前一次未落地的解码结果） ----
  let texturePackSeq = 0;
  let activeTexturePackName = '经典（程序化）';
  const importTexturePack = (files: File[]): void => {
    const seq = ++texturePackSeq;
    hud.setTexturePackStatus(`正在导入材质包（${files.length} 个文件）…`);
    void loadTexturePackInto(atlas, files, {
      shouldApply: () => seq === texturePackSeq,
      concurrency: isMobile ? 2 : 4,
    })
      .then((res) => {
        if (res.superseded) return;
        if (res.applied.length > 0) {
          activeTexturePackName = res.source;
          hud.setTexturePackStatus(`当前材质包：${activeTexturePackName}（${res.applied.length} 张纹理）`);
          hud.toast(`材质包已导入：${res.applied.length} 张纹理生效`);
        } else {
          hud.setTexturePackStatus(`当前材质包：${activeTexturePackName}`);
          hud.toast('材质包里没有可用的纹理');
        }
        if (res.errors.length > 0) hud.toast(`材质包有 ${res.errors.length} 个文件解码失败`);
      })
      .catch((e) => {
        hud.setTexturePackStatus(`当前材质包：${activeTexturePackName}`);
        hud.toast(`材质包导入失败：${e instanceof Error ? e.message : String(e)}`);
      });
  };

  const copyText = (text: string): void => {
    const fallback = (): void => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand?.('copy') ?? false;
      ta.remove();
      hud.toast(ok ? '设置已复制到剪贴板' : '复制失败，请手动全选文本框内容');
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => hud.toast('设置已复制到剪贴板'),
        () => fallback(),
      );
      return;
    }
    fallback();
  };

  // ---- 4. 重绑 HUD 的全部 on* 回调 ----
  const hudOptions = {
    uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    craftingHost,
    onStart: (cont: boolean, chosen: string) => {
      if (cont) {
        void state.startGame(true);
        return;
      }
      survival.mode = chosen as GameMode;
      if (chosen === 'survival') {
        if (survival.countKey('i:apple') === 0) survival.addItem('apple', 2);
        const torchId = registry.byNameGet('torch')?.id;
        if (torchId !== undefined && survival.countKey(`b:${torchId}`) === 0) survival.addDrop('torch', 8);
        hotbar.slots = [{ kind: 'item' as const, id: 'apple' }, ...Array.from({ length: 8 }, () => null)];
      } else {
        hotbar.slots = [...creativeSlots];
      }
      hotbar.index = 0;
      player.setHeldStack(hotbar.slots[0]);
      void state.startGame(false);
    },
    onNewWorld: state.newWorld,
    onResume: state.resumeGame,
    onQuitToTitle: state.quitToTitle,
    onSlot: state.selectSlot,
    onAssign: (id: number) => {
      events.emit('hotbar:select', { index: hotbar.index, block: id });
      markDirty();
    },
    onSoundToggle: () => {
      setOption('sound', !settings.sound);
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
    onRenderDistance: (v: number) => setOption('renderDistance', v),
    onSensitivity: (v: number) => setOption('sensitivity', v),
    onFov: (v: number) => setOption('fov', v),
    onVolume: (v: number) => setOption('volume', v),
    onInvertY: (v: boolean) => setOption('invertY', v),
    onResetOptions: () => {
      Object.assign(settings, normalizeOptions({}, mobileDefaultOptions(isMobile)));
      applyAllOptions();
      markDirty();
      hud.toast('已重置全部设置');
    },
    onOptionsOpen: (from: 'game' | 'menu' | 'title') => state.openOptions(from),
    onOptionsClose: state.closeOptions,
    getOptions: () => settings,
    onQuality: (v: Options['quality']) => setOption('quality', v),
    onPostFx: (v: Options['postFx']) => setOption('postFx', v),
    onDynamicResolution: (v: boolean) => setOption('dynamicResolution', v),
    onFrameTarget: (v: Options['frameTarget']) => setOption('frameTarget', v),
    onGenThreads: (v: Options['genThreads']) => setOption('genThreads', v),
    onParticles: (v: boolean) => setOption('particles', v),
    onViewBob: (v: boolean) => setOption('viewBob', v),
    onAutoJump: (v: boolean) => setOption('autoJump', v),
    onTouchSensitivity: (v: number) => setOption('touchSensitivity', v),
    onDebugOverlay: (v: boolean) => setOption('debugOverlay', v),
    onGreedy: (v: boolean) => setOption('greedy', v),
    onMesherThreads: (v: Options['mesherThreads']) => setOption('mesherThreads', v),
    onAutosaveInterval: (v: number) => setOption('autosaveInterval', v),
    onExperimental: (v: boolean) => setOption('experimental', v),
    onLandscapeMode: (v: boolean) => setOption('landscapeMode', v),
    onRandomTickSpeed: (v: Options['randomTickSpeed']) => setOption('randomTickSpeed', v),
    onDaylightCycle: (v: boolean) => setOption('doDaylightCycle', v),
    onKeepInventory: (v: boolean) => setOption('keepInventory', v),
    onMobSpawning: (v: boolean) => setOption('doMobSpawning', v),
    onShowClouds: (v: boolean) => setOption('showClouds', v),
    onBlockGravity: (v: boolean) => setOption('blockGravity', v),
    onRequireCorrectTool: (v: boolean) => setOption('requireCorrectTool', v),
    onFireSpread: (v: boolean) => setOption('fireSpread', v),
    onWeather: (v: boolean) => setOption('weather', v),
    onColdWave: (v: boolean) => setOption('coldWave', v),
    onHeatWave: (v: boolean) => setOption('heatWave', v),
    onDustStorm: (v: boolean) => setOption('dustStorm', v),
    onSandStorm: (v: boolean) => setOption('sandStorm', v),
    onGeology: (v: boolean) => setOption('geology', v),
    onVillageContent: (v: boolean) => setOption('villageContent', v),
    onSortTransparent: (v: boolean) => setOption('sortTransparent', v),
    onJei: (v: boolean) => setOption('jei', v),
    onVanillaUI: (v: boolean) => setOption('vanillaUI', v),
    onDensityTerrain: (v: boolean) => setOption('densityTerrain', v),
    onTexturePackImport: importTexturePack,
    onExportOptions: () => settingsApi.exportOptions(),
    onCopyOptions: copyText,
    onImportOptions: (json: string) => {
      // 生效才收起面板：解析失败时保留文本，方便玩家改完再试
      if (importOptions(json) > 0) hud.showOptionsIO(false);
    },
    onPaletteOpen: (from: 'game' | 'menu') => state.openPalette(from),
    onPaletteClose: state.closePalette,
    onCraftOpen: (from: 'game' | 'menu') => state.openCrafting(from),
    onCampfireClose: state.closeCampfire,
    onRespawn: state.respawn,
    onModeToggle: state.toggleGameMode,
    onExportSave: () => downloadSave(collectSave()),
    onImportSave: () => {
      void pickSaveFile()
        .then((data) => {
          if (!data) return undefined;
          return applySaveData(data).catch((e: unknown) => {
            hud.toast(`存档导入失败：${e instanceof Error ? e.message : String(e)}`);
          });
        })
        .catch((e: unknown) => {
          hud.toast(`存档导入失败：${e instanceof Error ? e.message : String(e)}`);
        });
    },
    getBindings: () => {
      const bindings = input.getBindings();
      return (Object.keys(ACTION_LABELS) as GameAction[]).map((action) => ({
        action,
        label: ACTION_LABELS[action],
        keyLabel: codeLabel(bindings[action]),
      }));
    },
    onRebind: (action: string, code: string) => {
      input.setBinding(action as GameAction, code);
    },
    onResetBindings: () => input.resetBindings(),
    isSurvival: () => survival.isSurvival,
    getCount: (s: Stack) => survival.countStack(s),
  };
  hud.setOptions(hudOptions);

  // 横屏模式：方向变化时刷新旋转提示（唯一的提示显隐更新路径）
  if (typeof matchMedia === 'function') {
    matchMedia('(orientation: portrait)').addEventListener?.('change', () => {
      hud.refreshRotateHint(settings.landscapeMode, isMobile);
    });
  }

  // ---- 5. 事件接线（行为与 main.ts 原版一致）----
  let lastCrackleAt = 0;
  events.on('fire:ignite', () => {
    const now = performance.now();
    if (now - lastCrackleAt < 150) return;
    lastCrackleAt = now;
    sound.crackle();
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
    if (botany.isFlowerBlock(block)) {
      const color = atlas.avgColor(registry.get(block).tiles.side);
      flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 8 : 14);
    }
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

  events.on('cold:wave:warning', () => hud.toast('极寒预警：寒潮即将来袭，备好燃料与遮蔽'));
  events.on('cold:wave:start', () => hud.toast('极寒来袭：温暖流失加剧，靠近热源或进入室内！'));
  events.on('cold:wave:end', () => hud.toast('寒潮消退，气温回升'));

  events.on('basketball:bounce', ({ x, y, z, strength }) => {
    sound.bounce(strength);
    particles.burst(x, y + 0.1, z, [0.92, 0.45, 0.12], Math.min(8, 2 + Math.floor(strength / 4)), 0.16, 1.6);
  });

  // ---- 6. processEdges（输入边缘处理；全部状态经 getter 实时读取）----
  const edgesInput: EdgesBuildInput = {
    mode: state.mode,
    photo: photo
      ? {
          get active() {
            return photo.active;
          },
          exit: () => photo.exit(),
          enter: () => photo.enter(),
        }
      : null,
    hud: {
      get aboutOpen() {
        return hud.aboutOpen;
      },
      get optionsIOOpen() {
        return hud.optionsIOOpen;
      },
      get optionsOpen() {
        return hud.optionsOpen;
      },
      get campfireOpen() {
        return hud.campfireOpen;
      },
      get menuOpen() {
        return hud.menuOpen;
      },
      get keybindOpen() {
        return hud.keybindOpen;
      },
      get helpOpen() {
        return hud.helpOpen;
      },
      get craftingOpen() {
        return hud.craftingOpen;
      },
      get paletteOpen() {
        return hud.paletteOpen;
      },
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
      toggleFly: hudOptions.onFly,
      cycleCamera: state.cycleCamera,
    },
    get survival() {
      return { isSurvival: survival.isSurvival };
    },
    panelHost: panelHost
      ? {
          close: () => panelHost.close(),
          get openId() {
            return panelHost.openId;
          },
        }
      : null,
    tradePanel: tradePanel
      ? {
          get isOpen() {
            return tradePanel.isOpen;
          },
        }
      : null,
    jeiPanel: jeiPanel
      ? {
          get isOpen() {
            return jeiPanel.isOpen;
          },
        }
      : null,
    get settings() {
      return { jei: settings.jei };
    },
    input,
    selectSlot: (i: number, relative: boolean) => state.selectSlot(relative ? hotbar.index + i : i),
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

  // ---- 7. 帧系统注册（时序契约在 frame.ts）----
  const registerFrameSystems = (systems: FrameBuildInput['systems']): void => {
    registerFrame(ctx, base, {
      scheduler: services.scheduler,
      systems,
      frame: (dt, t) => services.scheduler.update(dt, t),
    });
  };

  // ---- 8. 启动时把已保存的设置全量应用到运行态（否则关掉重开就有一批选项不生效）----
  applyAllOptions();

  return { processEdges, registerFrameSystems, craftingHost, settingsApi };
}
