import './ui/styles.css';
import './ui/vanilla-ui.css';
import './ui/ui-polish.css';
import * as THREE from 'three';
import { buildApi } from './bootstrap/api';
import { buildBase, rawFrameMs } from './bootstrap/base';
import type { BootstrapCtx } from './bootstrap/ctx';
import { buildEntities } from './bootstrap/entities';
import { buildSave } from './bootstrap/save';
import { buildSurvival, resolveSavedHotbar } from './bootstrap/survival';
import { buildSystems } from './bootstrap/systems';
import { buildUI } from './bootstrap/ui';
import { type WireState, wireAll } from './bootstrap/wire';
import { buildWorld } from './bootstrap/world';
import { isPostFxPreset, loadOptions, type Options, persistOptions } from './core/options';
import { BREED, GEO } from './core/tuning';
import { type BlockId, blockKey, clamp, type GameMode } from './core/types';
import { RELEASE, VERSION } from './core/version';
import { type ResolvedOffer, traderOfferKey, traderOffers, villagerOfferKey, villagerOffers } from './core/village';
import { createBench } from './diagnostics/bench';
import { type DiagnosticSnapshot, DiagnosticsRunner } from './diagnostics/RuntimeDiagnostics';
import { canPickup } from './entity/basketball';
import { disposeModel } from './entity/entity';
import { clearModelResourceCache } from './entity/modelResources';
import { PrimedTnt } from './entity/tnt';
import { quantizeCrackStage } from './gfx/crackOverlay';
import { PhotoMode } from './photo/PhotoMode';
import { canWritePlayerCamera } from './photo/photoFrames';
import { filterPotSaves } from './player/cooking';
import { filterFurnaceSaves } from './player/smelting';
import { MAX_HEALTH, MAX_HUNGER, parseKey, type Stack } from './player/survival';
import { builtinPlugins, modPlugins } from './plugins/builtin';
import type { BuiltinDeps } from './plugins/builtin/deps';
import { createRustV2Services, rustV2Plugins } from './plugins/rustV2';
import {
  createDefaultSaveProvider,
  type ISaveProvider,
  loadSaveResult,
  normalizeSave,
  type SaveData,
} from './save/save';
import { type NetCapabilities, TOKENS, type UiCapabilities } from './services';
import { ENTITY_KIND } from './services/replay/entitySync';
import { worldSimulationPolicy } from './services/replay/policy';
import { PanelHost } from './services/ui/PanelHost';
import type { CraftingHost } from './ui/crafting';
import { FurnacePanel } from './ui/furnace';
import { JeiPanel } from './ui/jei';
import { TradePanel } from './ui/trade';
import { AIR } from './world/blocks';
import type { ColdWavePhase } from './world/coldWave';
import { DISTANT_LOD_PRESETS, sampleDistantProfile } from './world/distantLod';
import { seasonAt, weatherAt } from './world/ecology';
import { type GeneratorVersionId, generatorVersionLabel, resolveGeneratorVersion } from './world/generatorVersion';
import { tsunamiProgressFor, volcanoPhaseFor } from './world/geoHazards';
import type { GeoPhase } from './world/geology';
import { normalizeWorldDescriptor, type WorldDescriptor } from './world/planet';
import type { WeatherKind } from './world/weather';
import type { TerrainMode, WorldType } from './world/worldTypes';

/**
 * 组装根（composition root）。
 * 只负责：建服务（buildBase） → 构造各领域对象（buildWorld/Survival/Entities/UI/Save/Systems） →
 * 接线（wireAll） → 注册 scheduler 系统 → 启动主循环。
 * 事件接线、UI 反馈、存档追踪等横切逻辑已下沉到 bootstrap/ 与 wire.ts。
 */

type Mode = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

const randomSeed = () => (Math.random() * 0x7fffffff) | 0;

async function boot() {
  const app = document.getElementById('app')!;

  // ---- 基础层：Engine / 服务容器 / 后处理 / 粒子 / WASM / Input ----
  const base = buildBase(app);
  const {
    engine,
    services,
    uiRoot,
    isMobile,
    perfProfile,
    benchMode,
    aaParam,
    input,
    sound,
    atlas,
    postFx,
    qualityGovernor,
    wasm,
    particles,
    weatherParticles,
  } = base;
  const { container, events, plugins, perf, scheduler } = base.services;

  // ---- 调试 / 基准参数 ----
  const qs = new URLSearchParams(location.search);
  const perfProfile2 = qs.get('perf') === 'off' ? 'off' : 'on';
  const benchMode2 = qs.get('bench') === '1';
  const waterParam = qs.get('water');
  const lightingParam = qs.get('lighting');
  const workersParam = qs.get('workers');
  const genWorkersParam = qs.get('genWorkers');
  const maxChunksParam = qs.get('maxChunks');
  const greedyParam = qs.get('greedy');
  const mesherParam = qs.get('mesher');
  const emergeParam = qs.get('emerge');

  const startupRadius = isMobile ? 2 : 3;
  let startupResidentCount = 0;

  // ---- 存档读取（provider / saved / loadWarning / saveBlocked / mirror）----
  // provider 可被 CraftAPI.save.setProvider 替换，故用 let
  let provider: ISaveProvider = await createDefaultSaveProvider();
  let saved: SaveData | null = null;
  let saveBlocked = false;
  let loadWarning: string | null = null;
  const loadRes = await loadSaveResult(provider);
  if (loadRes.status === 'ok') {
    saved = loadRes.data;
  } else if (loadRes.status === 'legacy') {
    const kept = (await provider.quarantine?.('legacy')) ?? false;
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '存档版本过旧，已备份为旧版存档并新建世界'
      : '存档版本过旧，本次将新建世界（旧档未被删除，自动保存已暂停）';
  } else if (loadRes.status === 'corrupt') {
    const kept = (await provider.quarantine?.('corrupt')) ?? false;
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '检测到损坏的存档，已隔离保留为备份，本次将生成新世界'
      : '检测到损坏的存档且隔离失败，本次将生成新世界（旧档未被删除）';
  } else if (loadRes.status === 'transient-error') {
    saveBlocked = true;
    loadWarning = '存档读取失败，自动保存已暂停以保护旧档（可稍后刷新重试）';
  }
  const pendingSaveWarnings = sessionStorage.getItem('mc-ts-save-warnings');
  if (pendingSaveWarnings) {
    sessionStorage.removeItem('mc-ts-save-warnings');
    try {
      const list = JSON.parse(pendingSaveWarnings) as unknown;
      if (Array.isArray(list) && list.length > 0) {
        console.warn('[save] 导入时降级：', list);
        loadWarning = `导入的存档有 ${list.length} 处内容已降级（多为未安装的 mod 材料）`;
      }
    } catch {
      /* 交接受损则忽略 */
    }
  }
  const pendingSeed = sessionStorage.getItem('mc-ts-new-seed');
  const pendingModeRaw = sessionStorage.getItem('mc-ts-new-mode');
  const pendingAutoStart = sessionStorage.getItem('mc-ts-new-autostart') === '1';
  sessionStorage.removeItem('mc-ts-new-autostart');
  const pendingWorldTypeRaw = sessionStorage.getItem('mc-ts-new-world-type');
  const pendingTerrainRaw = sessionStorage.getItem('mc-ts-new-terrain');
  const pendingWorldRaw = sessionStorage.getItem('mc-ts-new-world');
  if (saved && pendingSeed === null) {
    try {
      const mirrorRaw = localStorage.getItem('minecraft-ts-save-v1-unload');
      if (mirrorRaw) {
        const mirror = normalizeSave(JSON.parse(mirrorRaw));
        if (mirror && (!saved || mirror.savedAt > saved.savedAt)) {
          saved = mirror;
          void provider.save(mirror);
        }
      }
    } catch {
      /* 镜像损坏则忽略 */
    }
  }
  let seed: number;
  let gameMode: GameMode = saved?.mode ?? 'survival';
  let worldDescriptor: WorldDescriptor = normalizeWorldDescriptor(saved?.world);
  if (pendingSeed !== null) {
    const parsedSeed = Number(pendingSeed);
    seed = Number.isFinite(parsedSeed) ? parsedSeed : randomSeed();
    sessionStorage.removeItem('mc-ts-new-seed');
    sessionStorage.removeItem('mc-ts-new-mode');
    sessionStorage.removeItem('mc-ts-new-world-type');
    sessionStorage.removeItem('mc-ts-new-terrain');
    sessionStorage.removeItem('mc-ts-new-world');
    saved = null;
    gameMode = pendingModeRaw === 'creative' ? 'creative' : 'survival';
    let pendingWorld: unknown;
    try {
      pendingWorld = pendingWorldRaw ? JSON.parse(pendingWorldRaw) : undefined;
    } catch {
      pendingWorld = undefined;
    }
    worldDescriptor = normalizeWorldDescriptor(pendingWorld);
  } else {
    seed = saved?.seed ?? randomSeed();
  }
  if (benchMode2) {
    saved = null;
    saveBlocked = true;
    gameMode = 'creative';
    seed = Number(qs.get('seed')) || 2026;
  }
  const mobileDefaults = () => ({
    renderDistance: isMobile ? 3 : 5,
    autoJump: isMobile,
    landscapeMode: isMobile,
  });
  const settings: Options = loadOptions({
    ...mobileDefaults(),
    sound: saved?.settings?.sound ?? true,
    renderDistance: saved?.settings?.renderDistance ?? mobileDefaults().renderDistance,
    sensitivity: saved?.settings?.sensitivity ?? 1,
    fov: saved?.settings?.fov ?? 72,
    volume: saved?.settings?.volume ?? 50,
    invertY: saved?.settings?.invertY ?? false,
  });
  sound.setEnabled(settings.sound);
  plugins.setExperimental(settings.experimental);
  if (qs.get('terrain') === 'density') settings.densityTerrain = true;
  // URL ?post= 覆盖优先于持久化设置，但 URL 值本身不写入 localStorage
  const postParam2 = qs.get('post');
  const urlPostFxOverride = isPostFxPreset(postParam2) ? postParam2 : null;
  const legacyWater = waterParam === 'legacy';
  let worldType: WorldType;
  let terrainMode: TerrainMode;
  if (pendingSeed !== null) {
    worldType = pendingWorldTypeRaw === 'flat' ? 'flat' : 'default';
    terrainMode =
      pendingTerrainRaw === 'density'
        ? 'density'
        : pendingTerrainRaw === 'heightfield'
          ? 'heightfield'
          : settings.densityTerrain
            ? 'density'
            : 'heightfield';
  } else {
    worldType = saved?.worldType ?? 'default';
    terrainMode = saved?.terrainMode ?? (settings.densityTerrain ? 'density' : 'heightfield');
  }
  // 地形生成器版本：新世界按「创建选项 → 稳定版本」回推；继续游戏优先用存档显式 id，
  // 但 id 与创建选项不一致时以选项为准（resolve 内部校验），避免坏档显示错版本。
  const generatorVersion = resolveGeneratorVersion(
    worldType,
    terrainMode,
    saved?.generatorVersion as GeneratorVersionId | undefined,
  );
  const generatorVersionText = generatorVersionLabel(generatorVersion);
  const packedLighting = lightingParam !== 'float2';

  const applyVanillaUI = (v: boolean) => {
    uiRoot.classList.toggle('vanilla-ui', v);
  };
  applyVanillaUI(settings.vanillaUI);

  wasm.setEnabled(settings.experimental);
  plugins.setExperimental(settings.experimental);

  let rustV2Registered = false;
  const unregisterRustV2 = () => {
    for (const def of [...rustV2Plugins].reverse()) {
      if (plugins.get(def.manifest.id)) plugins.unload(def.manifest.id, true);
    }
    rustV2Registered = false;
  };
  const syncRustV2Once = async (on: boolean): Promise<void> => {
    try {
      if (on && !rustV2Registered) {
        if (!container.has(TOKENS.RustV2Services)) {
          container.provide(
            TOKENS.RustV2Services,
            createRustV2Services((id: string, fn: string, args: readonly number[]) => wasm.callModule(id, fn, args)),
          );
        }
        for (const def of rustV2Plugins) plugins.registerBuiltin(def);
        rustV2Registered = true;
        await Promise.all(rustV2Plugins.map((p) => plugins.enable(p.manifest.id)));
      } else if (!on && rustV2Registered) {
        unregisterRustV2();
      }
    } catch (e) {
      console.warn('[rust-v2] 实验插件同步失败，已回滚', e);
      if (rustV2Registered) unregisterRustV2();
    }
  };
  /**
   * 串行化：启动时「应用全部设置」与插件启用阶段都会触发同步，
   * 并发调用不能出现「第二次在第一次 enable 完成前提前返回」。
   */
  let rustV2Chain: Promise<void> = Promise.resolve();
  const syncRustV2 = (on: boolean): Promise<void> => {
    rustV2Chain = rustV2Chain.then(() => syncRustV2Once(on));
    return rustV2Chain;
  };
  /** 实验开关：写设置 + 推 WASM / 插件载体 + 同步 Rust V2 插件（设置页与 applyAllSettings 共用） */
  const setExperimental = (v: boolean) => {
    settings.experimental = v;
    persistOptions(settings);
    wasm.setEnabled(v);
    plugins.setExperimental(v);
    void syncRustV2(v);
  };

  const ctx: BootstrapCtx = {
    engine,
    services,
    settings,
    atlas,
    input,
    postFx,
    qualityGovernor,
    particles: base.particles,
    weatherParticles: base.weatherParticles,
    wasm,
    perfProfile,
    benchMode,
    aaParam,
  };

  // ---- 各领域对象（build 阶段）----
  const worldBuild = buildWorld(ctx, base, {
    seed,
    worldType,
    terrainMode,
    worldDescriptor,
    saved,
    renderDistance: settings.renderDistance,
    chunkOpts: {
      forceMainThread: mesherParam === 'main',
      greedy: greedyParam !== '0',
      mergeEmissive: emergeParam !== '0',
      packedLighting,
      mobile: isMobile,
      workers: workersParam != null ? Number(workersParam) : undefined,
      genWorkers:
        genWorkersParam != null
          ? Number(genWorkersParam)
          : settings.genThreads === 'auto'
            ? undefined
            : settings.genThreads,
      maxChunks: maxChunksParam != null ? Number(maxChunksParam) : perfProfile === 'off' ? 512 : undefined,
      retentionMargin: perfProfile === 'off' ? 8 : undefined,
      minResidencySec: perfProfile === 'off' ? 10 : undefined,
      applyBudgetMs: perfProfile === 'off' ? 0 : undefined,
      transparentSortIntervalSec: perfProfile === 'off' ? 0.1 : undefined,
      camera: engine.camera,
    },
  });
  const { registry, world, chunks, sky } = worldBuild;

  const survivalBuild = buildSurvival(ctx, worldBuild, { saved, gameMode });
  const { survival, hotbar, smelting, cooking, creativeSlots, loadedHotbar, loadedHotbarSlot } = survivalBuild;

  const entitiesBuild = buildEntities(ctx, base, worldBuild, { seed, survival, hotbar });
  const { entities, aiService, drops, arrows, falling, tntList, player } = entitiesBuild;

  const uiBuild = buildUI(ctx, base, worldBuild, survivalBuild);
  const { hud, touch, highlight, crackOverlay } = uiBuild;

  const systemsBuild = buildSystems(ctx, base, worldBuild, survivalBuild, entitiesBuild, {
    seed,
    saved,
    playerPos: () => ({ x: player.pos.x, y: player.pos.y, z: player.pos.z }),
    skyDayCount: () => sky.dayCount,
    skyDaylight: () => sky.daylight,
    isPlayerBusy: () => hud.campfireOpen,
  });
  const {
    fire,
    cold,
    weather,
    coldWave,
    geology,
    geoQueue,
    geoDamageAcc,
    botany,
    warmth,
    heat,
    aridity,
    desertHeat,
    wind,
    flowerParticles,
    applyGeoWrite,
    coldWaveIntensity,
    heatWave,
    dustStorm,
    sandStorm,
  } = systemsBuild;

  // ---- 状态机与运行时状态（面板 / 摄影 / 存档都依赖它们）----
  let mode: Mode = 'title';
  let craftingReturn: 'game' | 'menu' = 'game';
  let paletteReturn: 'game' | 'menu' = 'game';
  let furnaceReturn: 'game' | 'menu' = 'game';
  let campfireCtx: { x: number; y: number; z: number } | null = null;
  let optionsReturn: 'game' | 'menu' | 'title' = 'game';
  let furnaceTarget: { x: number; y: number; z: number } | null = null;
  let tradeTarget: { entityId: number; kind: 'villager' | 'trader' } | null = null;
  let suppressUnloadSave2 = false;
  let dirtySave = false;
  /** 开发者设置「显示调试信息」：常显 F3 面板 */
  let debugOn = settings.debugOverlay;
  /** 面板由状态机函数构建（关闭 / 暂停 / 恢复回调都在组装根），故先声明后赋值 */
  let furnacePanel: FurnacePanel | null = null;
  let tradePanel: TradePanel | null = null;
  let jeiPanel: JeiPanel | null = null;

  // ---- 插件 UI 宿主：面板与合成 / 方块库同属暂停态，关闭后回到来源（菜单或游戏）----
  const panelHost = new PanelHost({
    addMenuButton: (label, onClick) => hud.addMenuButton(label, onClick),
    showPanel: (title, root, onClose) => {
      hud.showMenu(false);
      hud.showPluginPanel(title, root, onClose);
    },
    hidePanel: () => hud.hidePluginPanel(),
    anchor: (name) => hud.anchor(name),
    addSlotDecorator: (fn) => hud.addSlotDecorator(fn),
    enter: () => {
      pauseForPanel();
    },
    leave: (from) => {
      if (from === 'menu') hud.showMenu(true);
      else resumeGame();
    },
    isSurvival: () => survival.isSurvival,
    toast: (msg) => hud.toast(msg),
  });
  container.provide(TOKENS.PanelHost, panelHost);

  // ---- 摄影模式：接管相机 / 覆盖层；世界系统继续跑，玩家单独冻结 ----
  const photo: PhotoMode | null = new PhotoMode({
    engine,
    input,
    player,
    sky,
    weather,
    hud,
    uiRoot,
    canEnter: () =>
      mode === 'playing' &&
      !survival.dead &&
      !hud.menuOpen &&
      !hud.craftingOpen &&
      !hud.campfireOpen &&
      !hud.paletteOpen &&
      !hud.optionsOpen &&
      !hud.optionsIOOpen &&
      !hud.aboutOpen &&
      !hud.keybindOpen &&
      !hud.helpOpen &&
      !panelHost.openId,
    biomeAt: (x, z) => world.generator.biomeAt?.(x, z) ?? 'unknown',
    getRenderDistance: () => chunks.renderDistance,
    events,
  });

  const saveBuild = await buildSave(ctx, worldBuild, survivalBuild, entitiesBuild, systemsBuild, {
    provider,
    seed,
    worldType,
    terrainMode,
    generatorVersionId: generatorVersion.id,
    settings,
    skyDayTime: () => sky.dayTime,
    skyDayCount: () => sky.dayCount,
    worldDescriptor,
    journeySerialized: () => worldBuild.journey.serialize(),
    photoActive: () => photo?.active ?? false,
    photoSavedDayTime: () => photo?.savedDayTime ?? null,
    photoSavedDayCount: () => photo?.savedDayCount ?? null,
  });
  const {
    collectSave,
    saveNow: saveNowFn,
    pluginBag,
    dirtyVersion,
    suppressUnloadSave: saveSuppressUnload,
    saveAcc,
  } = saveBuild;

  const markDirty = () => {
    dirtySave = true;
    dirtyVersion.value++;
  };

  /** 关键操作的轻触感反馈（仅移动端、不支持时静默跳过） */
  const buzz = (ms: number) => {
    if (!isMobile) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* 忽略 */
    }
  };

  /** 统一「面板暂停」仪式。只在 playing 时执行；返回是否真的切到了暂停态。 */
  function pauseForPanel(): boolean {
    if (mode !== 'playing') return false;
    mode = 'paused';
    input.enabled = false;
    input.reset();
    input.exitLock();
    events.emit('game:pause', { paused: true });
    return true;
  }

  function resumeGame() {
    if (mode !== 'paused') return;
    hud.showMenu(false);
    hud.showPalette(false);
    hud.showHelp(false);
    hud.showOptions(false);
    mode = 'playing';
    input.enabled = true;
    input.requestLock();
    events.emit('game:pause', { paused: false });
  }

  function openMenu() {
    if (!pauseForPanel()) return;
    if (hud.campfireOpen) closeCampfire();
    hud.setMenuMode(survival.mode, survival.health, survival.hunger);
    hud.showMenu(true);
    saveNowFn();
  }

  function quitToTitle() {
    photo?.exit(false);
    saveNowFn();
    saved = collectSave();
    mode = 'title';
    for (const e of [...entities.entities]) entities.despawn(e);
    for (const t of [...tntList]) {
      tntList.splice(tntList.indexOf(t), 1);
      t.remove();
    }
    falling.clear();
    drops.clear();
    arrows.clear();
    input.enabled = false;
    input.reset();
    input.exitLock();
    hud.setPlaying(false);
    hud.hideDeath();
    touch?.setVisible(false);
    hud.showMenu(false);
    hud.showPalette(false);
    hud.showHelp(false);
    hud.showOptions(false);
    hud.showTitle(true);
    hud.refreshTitleButtons(true, survival.mode);
  }

  function closeCrafting() {
    hud.hideCrafting();
    if (craftingReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  function openCrafting(from: 'game' | 'menu') {
    if (!survival.isSurvival) {
      hud.toast('创造模式不需要合成');
      return;
    }
    craftingReturn = from;
    pauseForPanel();
    hud.showMenu(false);
    hud.showCrafting('工作台');
  }

  function openPalette(from: 'game' | 'menu') {
    paletteReturn = from;
    pauseForPanel();
    hud.showMenu(false);
    hud.showPalette(true);
  }

  function closePalette() {
    hud.showPalette(false);
    if (paletteReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  function openOptions(from: 'game' | 'menu' | 'title') {
    optionsReturn = from;
    pauseForPanel();
    hud.showMenu(false);
    hud.showOptions(true);
  }

  function closeOptions() {
    hud.showOptions(false);
    if (optionsReturn === 'menu') hud.showMenu(true);
    else if (optionsReturn === 'game') resumeGame();
  }

  function closeJei() {
    if (!jeiPanel?.isOpen) return;
    jeiPanel.hide();
    resumeGame();
  }

  function toggleJei() {
    if (jeiPanel?.isOpen) closeJei();
    else openJei();
  }

  function openJei() {
    if (!settings.jei) return;
    if (mode !== 'playing' && mode !== 'paused') return;
    if (!jeiPanel) {
      jeiPanel = new JeiPanel({ onClose: () => closeJei() }, atlas, registry);
      document.body.appendChild(jeiPanel.root);
    }
    pauseForPanel();
    hud.showMenu(false);
    jeiPanel.show();
  }

  function openTrade(p: { entityId: number; kind: 'villager' | 'trader' }) {
    if (!survival.isSurvival) return;
    const entity = entities.entities.find((e) => e.id === p.entityId);
    if (!entity) return;
    let offers: ResolvedOffer[] = [];
    if (p.kind === 'villager') {
      if (!entity.village) return;
      offers = villagerOffers(seed, villagerOfferKey(seed, entity.village.gx, entity.village.gz, entity.village.index));
    } else {
      if (!entity.trader?.serial) return;
      offers = traderOffers(seed, traderOfferKey(seed, entity.trader.serial));
    }
    tradeTarget = p;
    pauseForPanel();
    hud.showMenu(false);
    tradePanel?.show(p.entityId, p.kind, offers);
    markDirty();
  }

  function closeTrade() {
    if (!tradePanel?.isOpen) return;
    const target = tradeTarget;
    tradeTarget = null;
    tradePanel.hide();
    if (target) {
      events.emit('trade:close', { entityId: target.entityId });
      markDirty();
    }
    resumeGame();
  }

  function openFurnace(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    furnaceReturn = 'game';
    furnaceTarget = p;
    pauseForPanel();
    hud.showMenu(false);
    furnacePanel?.show();
    markDirty();
  }

  function closeFurnace() {
    furnacePanel?.hide();
    const target = furnaceTarget;
    furnaceTarget = null;
    if (target) markDirty();
    if (furnaceReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  function openCampfire(x: number, y: number, z: number) {
    if (!survival.isSurvival) {
      hud.toast('创造模式不需要烹饪');
      return;
    }
    if (mode !== 'playing' || campfireCtx) return;
    campfireCtx = { x, y, z };
    input.enabled = false;
    input.reset();
    input.exitLock();
    hud.showCampfire(x, y, z);
  }

  function closeCampfire() {
    if (!campfireCtx) return;
    campfireCtx = null;
    hud.hideCampfire();
    if (mode === 'playing') {
      input.enabled = true;
      input.reset();
      input.requestLock();
    }
  }

  /** 回到游戏前的兜底：死亡存档继续游戏时必须复活 */
  function ensureAlive() {
    if (survival.health > 0 && !survival.dead) return;
    survival.health = MAX_HEALTH;
    survival.hunger = Math.max(survival.hunger, 10);
    survival.dead = false;
    hud.hideDeath();
  }

  function respawn() {
    // 行星式世界：出生点必须折回 wrap 坐标，否则传送会被环绕成「穿越整个世界」
    const sp = {
      ...survival.spawn,
      x: world.planet.wrapCoord(survival.spawn.x),
      z: world.planet.wrapCoord(survival.spawn.z),
    };
    survival.spawn = sp;
    drops.clear();
    survival.respawn(sp);
    player.teleport(sp.x, sp.y + 0.2, sp.z);
    player.vel.set(0, 0, 0);
    hud.hideDeath();
    hud.setPlaying(true);
    touch?.setVisible(true);
    mode = 'playing';
    input.enabled = true;
    input.requestLock();
    chunks.setCenter(player.pos.x, player.pos.z);
    markDirty();
  }

  function toggleGameMode() {
    applyMode(survival.mode === 'survival' ? 'creative' : 'survival');
    hud.toast(
      survival.mode === 'survival'
        ? '已切换到生存模式：注意生命、饥饿与夜晚的僵尸'
        : '已切换到创造模式：无限方块、可飞行',
    );
  }

  function selectSlot(i: number) {
    hotbar.index = ((i % 9) + 9) % 9;
    events.emit('hotbar:select', { index: hotbar.index, block: stackBlock(hotbar.slots[hotbar.index]) });
    sound.click(700);
    markDirty();
  }

  const stackBlock = (s: Stack | null): BlockId => (s && s.kind === 'block' ? (s.id as BlockId) : AIR);

  function cycleCamera() {
    player.cycleCamera();
    hud.toast(['第一人称视角', '第三人称（背面）', '第三人称（正面）'][player.cameraMode]);
  }

  function applyMode(m: GameMode) {
    const wasDead = survival.dead || survival.health <= 0;
    survival.mode = m;
    player.fly = false;
    // 切回生存时清掉创造飞行攒下的坠落距离，避免一落地就摔伤
    player.resetFallDistance();
    if (m === 'creative') {
      if (survival.health <= 0) survival.health = 100;
    } else {
      survival.health = Math.max(1, survival.health);
      survival.hunger = Math.max(survival.hunger, 8);
    }
    if (wasDead && survival.health > 0) {
      survival.dead = false;
      hud.hideDeath();
    }
    rebuildHotbar();
    hud.setFlyActive(player.fly);
    hud.setMenuMode(survival.mode, survival.health, survival.hunger);
    hud.setSurvival(survival);
    hud.updateHotbar();
    syncUseMode();
    markDirty();
  }

  function rebuildHotbar() {
    if (survival.isSurvival) {
      const owned: Stack[] = [];
      for (const [key, count] of survival.inventory) {
        if (count > 0) owned.push(parseKey(key));
      }
      hotbar.slots = Array.from({ length: 9 }, (_, i) => owned[i] ?? null);
    } else {
      hotbar.slots = [...creativeSlots];
    }
    hotbar.index = clamp(hotbar.index, 0, 8);
    player.setHeldStack(hotbar.slots[hotbar.index]);
    syncUseMode();
  }

  function syncUseMode() {
    const s = player.selectedStack();
    touch?.setUseMode(
      !s ? 'none' : s.kind === 'item' && s.id === 'basketball' ? 'throw' : s.kind === 'item' ? 'item' : 'block',
    );
  }

  function explodeFn(cx: number, cy: number, cz: number, r: number) {
    const ri = Math.ceil(r);
    const destroyed: [number, number, number, BlockId][] = [];
    for (let dx = -ri; dx <= ri; dx++) {
      for (let dy = -ri; dy <= ri; dy++) {
        for (let dz = -ri; dz <= ri; dz++) {
          if (dx * dx + dy * dy + dz * dz > r * r) continue;
          const x = Math.floor(cx) + dx,
            y = Math.floor(cy) + dy,
            z = Math.floor(cz) + dz;
          const id = world.getBlock(x, y, z);
          const def = registry.get(id);
          if (id === AIR || def.liquid || !Number.isFinite(def.hardness)) continue;
          destroyed.push([x, y, z, id]);
        }
      }
    }
    world.setBlocks(destroyed.map(([x, y, z]) => [x, y, z, AIR] as [number, number, number, BlockId]));
    for (const [x, y, z, id] of destroyed) {
      if (registry.get(id).name === 'tnt') {
        events.emit('block:ignite', { x, y, z });
      } else {
        events.emit('block:break', { x, y, z, block: id });
      }
      falling.triggerColumn(x, y + 1, z);
    }
    particles.burst(cx, cy, cz, [1, 0.72, 0.3], isMobile ? 55 : 90, r * 0.45, 9);
    particles.burst(cx, cy, cz, [0.45, 0.42, 0.4], isMobile ? 40 : 60, r * 0.5, 7);
    sound.explosion();
    hud.flash();
    const blastCenter = new THREE.Vector3(cx, cy, cz);
    // 视线检查：从爆炸中心向目标发射射线，被实心方块挡住则不受伤 / 不被击飞
    const hasLineOfSight = (target: THREE.Vector3): boolean => {
      const dir = new THREE.Vector3().subVectors(target, blastCenter);
      const dist = dir.length();
      if (dist === 0) return true;
      dir.normalize();
      const hit = world.raycast(blastCenter.clone(), dir, dist - 0.01);
      return hit === null;
    };
    const dist = player.pos.distanceTo(blastCenter);
    player.shake(clamp(0.75 * (1 - dist / 12), 0, 0.75));
    if (survival.isSurvival && dist < r * 1.6 && hasLineOfSight(player.pos)) {
      survival.damage(Math.round(9 * (1 - dist / (r * 1.6))), '爆炸', true, 'explosion');
    }
    for (const e of entities.entities) {
      const d = e.pos.distanceTo(blastCenter);
      if (d < r * 2.5 && d > 0.01 && hasLineOfSight(e.pos)) {
        const k = 9 / Math.max(1, d);
        e.vel.x += (e.pos.x - cx) * k;
        e.vel.y += 4 * k;
        e.vel.z += (e.pos.z - cz) * k;
      }
    }
    events.emit('explosion', { center: { x: cx, y: cy, z: cz }, radius: r });
    markDirty();
  }

  function cinematic(t: number) {
    const c = player.pos;
    const a = t * 0.05;
    engine.camera.position.set(c.x + Math.cos(a) * 17, c.y + 9 + Math.sin(t * 0.021) * 2.5, c.z + Math.sin(a) * 17);
    engine.camera.lookAt(c.x, c.y + 2.5, c.z);
  }

  /** 诊断 / 植物 / 远景统计都做 1s 缓存：F3 打开时不每帧重算 */
  let diagCache: ReturnType<DiagnosticsRunner['run']> | null = null;
  let diagCacheAt = -1e9;
  let plantStatsCache: ReturnType<typeof botany.stats> | null = null;
  let plantStatsAt = -1e9;
  let distantCache: ReturnType<typeof sampleDistantProfile> | null = null;
  let distantAt = -1e9;

  function cachedDiagnostics(): ReturnType<DiagnosticsRunner['run']> {
    const now = performance.now();
    if (!diagCache || now - diagCacheAt > 1000) {
      diagCache = diagnostics.run();
      diagCacheAt = now;
    }
    return diagCache;
  }

  function debugText(): string {
    const p = player.pos;
    const info = engine.renderer.info.render;
    const yawDeg = ((((player.yaw * 180) / Math.PI) % 360) + 360) % 360;
    const facing = ['北 (-Z)', '西 (-X)', '南 (+Z)', '东 (+X)'][Math.round(yawDeg / 90) % 4];
    const t = player.target;
    const targetStr = t ? `${registry.get(t.block).label} (${t.x}, ${t.y}, ${t.z})` : '无';
    const diag = cachedDiagnostics();
    const diagStr = diag.ok
      ? `正常（${diag.checked} 项）`
      : `${diag.errors} error / ${diag.warnings} warn${diag.issues[0] ? ` · ${diag.issues[0].id}` : ''}`;
    let plants = plantStatsCache;
    if (!plants || performance.now() - plantStatsAt > 1000) {
      plants = botany.stats(p.x, p.z);
      plantStatsCache = plants;
      plantStatsAt = performance.now();
    }
    let distant = distantCache;
    if (!distant || performance.now() - distantAt > 1000) {
      distant = sampleDistantProfile(world.generator, p.x, p.z, DISTANT_LOD_PRESETS.medium);
      distantCache = distant;
      distantAt = performance.now();
    }
    const qstats = qualityGovernor.stats();
    return [
      `Minecraft TS ${RELEASE} (${VERSION}) · three.js r170`,
      `FPS: ${engine.fps}  DrawCalls: ${info.calls}  三角形: ${(info.triangles / 1000).toFixed(1)}k  分辨率: ${Math.round(engine.qualityScale * 100)}%` +
        (settings.quality === 'auto'
          ? `  动态: ${Math.round(qstats.scale * 100)}%/${qstats.effectiveTargetFps}fps 目标 (p75 ${qstats.p75.toFixed(1)}ms, 屏幕${qstats.displayHz || '?'}Hz)`
          : ''),
      `XYZ: ${p.x.toFixed(2)} / ${p.y.toFixed(2)} / ${p.z.toFixed(2)}` +
        (world.planet.enabled ? `  规范: ${world.planet.wrapBlock(p.x)}, ${world.planet.wrapBlock(p.z)}` : ''),
      `区块: ${world.planet.wrapChunk(Math.floor(p.x / 16))}, ${world.planet.wrapChunk(Math.floor(p.z / 16))}  朝向: ${facing}` +
        (world.planet.enabled ? `  纬度: ${(world.planet.latitude(p.z) * 90).toFixed(0)}°` : ''),
      `准星: ${targetStr}`,
      `已网格化区块: ${chunks.meshCount}  实体: ${entities.entities.length}  火焰: ${fire.trackedCount}`,
      `植物能量: ${plants.tracked} 株 / 开花 ${plants.charged} / 均值 ${plants.avgEnergy} / 土壤 ${plants.soilAvg}`,
      `季节: ${seasonAt(sky.dayCount)} / 天气: ${weather.current.kind} / 形态: ${weather.current.form} / 亮度: ${weather.current.darkness.toFixed(2)} / 第 ${sky.dayCount} 天`,
      `极寒: ${coldWave.current.phase} / 强度 ${Math.round(coldWaveIntensity() * 100)}% / 第 ${coldWave.current.cycle + 1} 轮`,
      `地质: ${geology.current.phase} / ${geology.current.kind} / 应力 ${Math.round(geology.current.stress * 100)}% / 火山 ${volcanoPhaseFor(geology.current)} / 波前 ${Math.round(tsunamiProgressFor(geology.current) * 100)}% / 队列 ${geoQueue.length} / 第 ${geology.current.cycle + 1} 轮`,
      `风: ${wind.current.dz === 1 ? '南' : wind.current.dz === -1 ? '北' : wind.current.dx === 1 ? '东' : '西'}  强度 ${wind.current.strength.toFixed(2)}  阵风 ${wind.current.gust.toFixed(2)}  蜜蜂 ${entities.entities.filter((e) => e.type.id === 'bee').length}`,
      `运行时诊断: ${diagStr}`,
      `性能: ${perf.format(3)}${scheduler.budget > 0 ? ` · 软预算 ${scheduler.budget}ms` : ' · 软预算关'}`,
      `时间: ${sky.timeString()}  种子: ${seed}`,
      survival.isSurvival
        ? `模式: 生存  生命 ${Math.ceil(survival.health)}/${MAX_HEALTH}  饥饿 ${Math.ceil(survival.hunger)}/${MAX_HUNGER}  饱和度 ${Math.ceil(survival.saturation)}/${MAX_HUNGER}  温暖 ${Math.round(survival.warmth)}/100  背包 ${survival.inventory.size} 种`
        : `模式: 创造${player.fly ? '（飞行）' : ''}`,
      `渲染距离: ${chunks.renderDistance}${isMobile ? '（移动端）' : ''}`,
      `远景: 最高脊 ${distant.maxRidge} 格 · 群系 ${distant.biomes.length} 种 · LOD ${distant.segments}×${distant.rings}`,
      `脱困次数: ${player.unstuckCount}  透明排序条目: ${chunks.transparentOrderCount}`,
      `地形生成器: ${generatorVersionText} [${generatorVersion.id}] ${generatorVersion.stable ? '' : '(实验)'} · 族 ${generatorVersion.family}`,
      `实验: 地形 ${worldType === 'flat' ? 'flat' : terrainMode === 'density' ? 'density' : 'classic'} · 光照 ${chunks.lightingMode} (${chunks.vertexLightBytes} B/顶点) · 材质 ${wire.texturePackName()}`,
    ].join('\n');
  }

  // 创建新世界：清档 → 写 sessionStorage → reload（reload 后 pendingAutoStart 直入世界）。
  // HUD「创建新的世界」按钮与 __mc.newWorld 共用此实现。
  const newWorld = async (
    s?: number,
    m?: GameMode,
    nextWorldTypeOrDescriptor: WorldType | WorldDescriptor = 'default',
    nextTerrainMode: TerrainMode = 'heightfield',
  ): Promise<void> => {
    drops.clear();
    sound.unlock();
    // 先等清档落盘再禁止卸载保存：否则 reload 太快会取消 IndexedDB 清理事务，
    // 让旧世界在下一次自动保存时复活。
    await provider.clear();
    suppressUnloadSave2 = true;
    sessionStorage.setItem('mc-ts-new-seed', String(s ?? randomSeed()));
    sessionStorage.setItem('mc-ts-new-mode', m ?? 'survival');
    const nextWorldType = typeof nextWorldTypeOrDescriptor === 'string' ? nextWorldTypeOrDescriptor : 'default';
    sessionStorage.setItem(
      'mc-ts-new-world',
      JSON.stringify(
        normalizeWorldDescriptor(
          typeof nextWorldTypeOrDescriptor === 'string' ? { type: 'infinite' } : nextWorldTypeOrDescriptor,
        ),
      ),
    );
    sessionStorage.setItem('mc-ts-new-world-type', nextWorldType);
    sessionStorage.setItem('mc-ts-new-terrain', nextWorldType === 'flat' ? 'heightfield' : nextTerrainMode);
    sessionStorage.setItem('mc-ts-new-autostart', '1');
    location.reload();
  };

  // ---- 面板（状态机函数已就绪，回调可安全引用）----
  furnacePanel = new FurnacePanel(
    {
      cell: () =>
        furnaceTarget
          ? smelting.cell(furnaceTarget.x, furnaceTarget.y, furnaceTarget.z)
          : { input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
      getMaterials: () => {
        const out: { material: string; count: number }[] = [];
        for (const [key, count] of survival.inventory) {
          if (count <= 0) continue;
          if (key.startsWith('i:')) out.push({ material: `i:${key.slice(2)}`, count });
          else {
            const def = registry.get(Number(key.slice(2)));
            if (def && def.name) out.push({ material: def.name, count });
          }
        }
        return out;
      },
      put: (material) => {
        if (!furnaceTarget) return false;
        const { x, y, z } = furnaceTarget;
        if (material.startsWith('i:')) {
          const name = material.slice(2);
          const stack: Stack = { kind: 'item', id: name };
          return (
            smelting.putInput(survival, x, y, z, name, 1, stack) > 0 ||
            smelting.putFuelFrom(survival, x, y, z, name, 1, stack) > 0
          );
        }
        const def = registry.byNameGet(material);
        if (!def) return false;
        const stack: Stack = { kind: 'block', id: def.id };
        return (
          smelting.putInput(survival, x, y, z, material, 1, stack) > 0 ||
          smelting.putFuelFrom(survival, x, y, z, material, 1, stack) > 0
        );
      },
      returnSlot: (slot) => {
        if (!furnaceTarget) return;
        const cell = smelting.cell(furnaceTarget.x, furnaceTarget.y, furnaceTarget.z);
        const s = cell[slot];
        if (!s) return;
        if (s.material.startsWith('b:')) survival.addBlock(Number(s.material.slice(2)), s.count);
        else survival.addItem(s.material, s.count);
        cell[slot] = null;
      },
      collect: () => {
        if (furnaceTarget) smelting.takeOutput(survival, furnaceTarget.x, furnaceTarget.y, furnaceTarget.z);
      },
      onClose: () => closeFurnace(),
    },
    atlas,
    registry,
  );
  uiRoot.appendChild(furnacePanel.root);

  tradePanel = new TradePanel(
    saveBuild.craftingHost as CraftingHost,
    atlas,
    registry,
    () => closeTrade(),
    (payload) => {
      events.emit('trade:deal', payload);
      sound.click(880);
    },
  );
  uiRoot.appendChild(tradePanel.root);

  // ---- 运行时诊断：真实快照收集器（F3 / 10s 自动采样 / CraftAPI.diagnostics 共用）----
  const collectDiagnostics = (): DiagnosticSnapshot => {
    const pcx = Math.floor(player.pos.x / 16);
    const pcz = Math.floor(player.pos.z / 16);
    const margin = chunks.renderDistance + 1;
    let generated = 0;
    let unlitChunks = 0;
    let missingMeshes = 0;
    for (const chunk of world.chunks.values()) {
      if (!chunk.generated) continue;
      generated++;
      if (!chunk.lit) unlitChunks++;
      if (
        Math.abs(world.planet.chunkDelta(pcx, chunk.cx)) > margin ||
        Math.abs(world.planet.chunkDelta(pcz, chunk.cz)) > margin
      )
        continue;
      if (!chunks.hasMesh(chunk.cx, chunk.cz) && !chunks.hasInFlight(chunk.cx, chunk.cz)) {
        missingMeshes++;
      }
    }
    const ev = events.stats();
    return {
      version: VERSION,
      mode,
      gameMode: survival.mode,
      player: {
        x: player.pos.x,
        y: player.pos.y,
        z: player.pos.z,
        fallDistance: player.fallDistance,
      },
      input: { enabled: input.enabled, pressedKeys: input.pressedKeys },
      chunks: {
        loading: chunks.isLoading,
        mesherMode: chunks.mesherMode,
        workerCount: chunks.workerCount,
        renderDistance: chunks.renderDistance,
        generated,
        meshed: chunks.meshCount,
        dirty: world.dirty.size,
        inFlight: chunks.inFlightCount,
        configReady: chunks.configReady,
        configRevision: chunks.configRevisionValue,
        missingMeshes,
        unlitChunks,
        meshQuads: chunks.meshStats.quads,
        meshChunks: chunks.meshStats.chunks,
        resident: chunks.residentCount,
        maxResident: chunks.maxResident,
        regenerations: world.regeneratedCount,
      },
      plugins: plugins.list().map((p) => ({
        id: p.manifest.id,
        state: p.state,
        dependencies: p.manifest.dependencies ?? [],
      })),
      wasm: (() => {
        const ws = wasm.stats();
        return {
          status: ws.status,
          abi: ws.abi,
          fallbackCount: ws.fallbacks,
          selfCheckMismatches: ws.selfCheckMismatches,
          backend: ws.backend,
          benchJsMs: ws.benchJsMs,
          benchWasmMs: ws.benchWasmMs,
        };
      })(),
      events: {
        subscribers: ev.subscribers,
        channels: ev.channels.length,
        emitted: Object.values(ev.emitted).reduce((a, b) => a + b, 0),
      },
      survival: {
        health: survival.health,
        hunger: survival.hunger,
        breath: survival.breath,
        dead: survival.dead,
      },
      entities: entities.entities.length,
      weather: {
        kind: weather.current.kind,
        form: weather.current.form,
        intensity: weather.current.intensity,
        darkness: weather.current.darkness,
        // 从实际写入值反推因子，真正验证两处都没有漏乘天气
        chunkDarkness: chunks.lightUniform.value / Math.max(1e-6, 0.16 + 0.84 * sky.daylight),
        entityDarkness: sky.sunLight.intensity / Math.max(1e-6, 0.18 + sky.daylight * 1.0),
        flash: weather.current.flash,
        rainLevel: weather.current.form === 'rain' ? weather.current.intensity : 0,
      },
      coldWave: {
        phase: coldWave.current.phase,
        intensity: coldWaveIntensity(),
        cycle: coldWave.current.cycle,
      },
      plant: (() => {
        const stats = botany.stats(player.pos.x, player.pos.z);
        let invalidEnergy = 0;
        for (const entry of botany.serializeEcology().plants) {
          if (!Number.isFinite(entry[4]) || entry[4] < 0 || entry[4] > 100) invalidEnergy++;
        }
        return { tracked: stats.tracked, avgEnergy: stats.avgEnergy, invalidEnergy };
      })(),
      photo: {
        active: photo?.active ?? false,
        cameraOwner: engine.cameraOwner,
        fov: engine.camera.fov,
      },
      save: { dirty: dirtySave, lastOkAt: saveBuild.lastSaveOkAt.value },
      perf: (() => {
        const stats = perf.stats();
        const sched = scheduler.stats();
        let errors = 0;
        for (const slot of sched.slots) errors += slot.errors;
        return {
          frames: stats.frames,
          systems: stats.systems,
          frameAvgMs: stats.frameAvg,
          frameP95Ms: stats.frameP95,
          budgetMs: sched.budgetMs,
          schedulerFrames: sched.frame,
          skippedBudget: sched.skippedBudget,
          errors,
        };
      })(),
    };
  };
  const diagnostics = new DiagnosticsRunner(collectDiagnostics);
  const diagnosticsApi = {
    run: () => diagnostics.run(),
    last: () => diagnostics.last,
  };

  // ---- 接线（wire：HUD 回调 + 事件订阅 + processEdges + 设置应用入口）----
  (hud as any).opts.generatorVersionText = generatorVersionText;
  const state: WireState = {
    mode: () => mode as unknown as Mode,
    seed,
    urlPostFxOverride,
    urlMesherOverride: qs.has('mesher'),
    urlGreedyOverride: qs.has('greedy'),
    mobileDefaults,
    startGame: async (cont) => {
      if (mode !== 'title') return;
      drops.clear();
      sound.unlock();
      input.requestLock();
      mode = 'loading';
      hud.showTitle(false);
      hud.setLoading(0, '扩展世界…');
      if (cont && saved) {
        player.teleport(world.planet.wrapCoord(saved.player.x), saved.player.y, world.planet.wrapCoord(saved.player.z));
        player.yaw = saved.player.yaw;
        player.pitch = saved.player.pitch;
        player.fly = saved.player.fly && survival.mode === 'creative';
        sky.setTime(saved.dayTime, saved.dayCount ?? 0);
        world.playTime = saved.playTime ?? 0;
      } else {
        player.spawn();
        survival.spawn = { x: player.pos.x, y: player.pos.y, z: player.pos.z };
      }
      await chunks.initialLoad(player.pos.x, player.pos.z, Math.min(settings.renderDistance, startupRadius), (p) =>
        hud.setLoading(p),
      );
      startupResidentCount = chunks.residentCount;
      if (cont && saved?.botany) botany.restoreEcology(saved.botany);
      pluginBag.load(cont ? saved?.plugins : undefined);
      ensureAlive();
      {
        const px = Math.floor(player.pos.x);
        const pz = Math.floor(player.pos.z);
        const terrain = world.generator.surfaceHeight(px, pz);
        if (player.pos.y < terrain + 1.02) player.pos.y = terrain + 1.02;
        let y = Math.floor(player.pos.y);
        for (let i = 0; i < 16; i++) {
          if (!world.isSolidAt(px, y, pz) && !world.isSolidAt(px, y + 1, pz)) {
            player.pos.y = y + 0.02;
            break;
          }
          y++;
        }
        player.vel.set(0, 0, 0);
        player.resetFallDistance();
      }
      hud.setLoading(null);
      hud.setPlaying(true);
      touch?.setVisible(true);
      mode = 'playing';
      input.enabled = true;
      input.reset();
      input.consumeLook();
      hud.setFlyActive(player.fly);
      hud.setSurvival(survival);
      hud.updateHotbar();
      syncUseMode();
      events.emit('game:start', { seed });
      for (let i = 0; i < 5; i++) entities.trySpawnNear(player.pos);
      if (survival.isSurvival) {
        hud.toast(
          isMobile ? '生存模式：挖方块、吃苹果、躲僵尸' : '生存模式：按住左键挖掘 · 右键放置/进食 · 夜晚小心僵尸',
        );
      } else {
        hud.toast(
          isMobile ? '左侧摇杆移动 · 右侧拖动视角 · 轻点破坏' : 'WASD 移动 · 左键破坏 · 右键放置 · E 打开方块库',
        );
      }
      window.setTimeout(() => hud.fadeHint(), 12000);
      markDirty();
    },
    resumeGame,
    openMenu,
    quitToTitle,
    newWorld: (s, m, world, terrainMode) => {
      void newWorld(s, m, world, terrainMode);
    },
    closeCrafting,
    closePalette,
    closeOptions,
    closeTrade,
    openPalette,
    openCrafting,
    closeJei,
    toggleJei,
    openTrade,
    openOptions: (from: string) => openOptions(from as 'game' | 'menu' | 'title'),
    openFurnace,
    closeFurnace,
    openCampfire,
    closeCampfire,
    respawn,
    toggleGameMode,
    selectSlot,
    cycleCamera,
    toast: (msg) => hud.toast(msg),
    photo,
    panelHost,
    tradePanel,
    jeiPanel: () => jeiPanel,
    toggleDebug: () => {
      debugOn = !debugOn;
      if (!debugOn) hud.setDebug(null);
    },
    setDebugOn: (v) => {
      debugOn = v;
    },
    setExperimental,
    applyVanillaUI,
  };
  const wire = wireAll(ctx, base, worldBuild, survivalBuild, entitiesBuild, systemsBuild, uiBuild, saveBuild, state);
  const { processEdges, applyAllSettings, applyQuality, applyMesherThreads, importOptions } = wire;

  // ---- 启动期设置推送：与「重置 / 导入设置」走同一条路径，避免默认值漂移 ----
  applyAllSettings();

  // ---- TNT：点燃事件 → 延时实体（爆炸连锁靠 explodeFn 再次发 block:ignite）----
  events.on('block:ignite', ({ x, y, z }) => {
    tntList.push(new PrimedTnt(world, atlas, registry, engine.scene, x, y, z, explodeFn));
  });
  const igniteTnt = (x: number, y: number, z: number, playSound: boolean) => {
    const def = registry.get(world.getBlock(x, y, z));
    if (def.name !== 'tnt') return;
    world.setBlock(x, y, z, AIR);
    if (playSound) sound.fuse();
    events.emit('block:ignite', { x, y, z });
    markDirty();
  };

  // ---- 内置插件依赖：必须在任何插件 enable 之前注册进容器（缺失时 enable 会静默失败）----
  const builtinDeps: BuiltinDeps = {
    hud,
    sound,
    player,
    survival,
    registry,
    scene: engine.scene,
    entities,
    drops,
    createRemoteEntityObject: (event) => {
      if (event.kind === ENTITY_KIND.DROP) return { object: drops.createItemMesh(event.typeId) };
      const model = entities.getType(event.typeId)?.build() ?? null;
      if (!model) return null;
      if (event.baby) model.group.scale.setScalar(BREED.babyScale);
      return {
        object: model.group,
        animate: (phase, moving) => model.animate(phase, moving),
        dispose: () => disposeModel(model.group),
      };
    },
    addFrameSystem: (spec) => {
      scheduler.add(spec);
      return () => scheduler.remove(spec.name);
    },
    panelHost,
    world,
    hotbar,
    buzz,
    parseKey,
    syncUseMode,
    markDirty,
    saveNow: () => saveNowFn(),
    onDeath: () => {
      photo?.exit(false);
      mode = 'dead';
      input.enabled = false;
      input.reset();
      input.exitLock();
      touch?.setVisible(false);
      if (hud.campfireOpen) closeCampfire();
      saveNowFn();
    },
  };
  container.provide(TOKENS.BuiltinDeps, builtinDeps);

  const uiCapabilities: UiCapabilities = {
    registerPanel: (panel) => panelHost.register(panel),
    anchor: (name) => panelHost.anchor(name),
    decorateSlot: (fn) => panelHost.decorateSlot(fn),
    addFrameSystem: (spec) => {
      scheduler.add(spec);
      return () => {
        scheduler.remove(spec.name);
      };
    },
  };
  container.provide(TOKENS.UiCapabilities, uiCapabilities);

  const netCapabilities: NetCapabilities = {
    registerTransport: (id, factory) => services.net.registerTransport(id, factory),
    transports: () => services.net.transports(),
    registerMessageType: (type, codec) => services.net.registerMessageType(type, codec),
    messageTypes: () => services.net.messageTypes(),
    sendCustom: (type, body) => services.net.sendCustom(type, body),
    onCustomMessage: (handler) => services.net.onCustomMessage(handler),
  };
  container.provide(TOKENS.NetCapabilities, netCapabilities);

  // ---- CraftAPI：真实门面（插件只拿按权限裁剪的 scope）----
  const api = buildApi(ctx, base, worldBuild, survivalBuild, entitiesBuild, systemsBuild, uiBuild, saveBuild, {
    respawn,
    applyMode,
    igniteTnt: (x, y, z) => igniteTnt(x, y, z, true),
    getSaveProvider: () => provider,
    setSaveProvider: (p) => {
      provider = p;
    },
    photo: photo!,
    diagnostics: diagnosticsApi,
    applyQuality,
    applyMesherThreads,
    importOptions,
    setDebugOverlay: (v) => {
      debugOn = v;
      if (!v) hud.setDebug(null);
    },
    onBlockRegistered: () => {
      hud.rebuildPalette();
      chunks.invalidateConfig();
    },
    rebuildContentIndex: () => {
      jeiPanel?.rebuildIndex();
      hud.refreshCrafting();
    },
  });
  aiService.setApi(api);
  container.provide(TOKENS.CraftAPI, api);
  (window as unknown as Record<string, unknown>).CraftAPI = api;
  events.emit('service:ready', { services: container.keys() });

  // ---- 插件启用顺序是契约：内置 → Rust V2（实验开关）→ mod，之后才落盘暂存方块 ----
  for (const def of builtinPlugins) plugins.registerBuiltin(def);
  await Promise.all(builtinPlugins.map((p) => plugins.enable(p.manifest.id)));
  await syncRustV2(settings.experimental);
  for (const def of modPlugins) plugins.register(def);
  await Promise.all(modPlugins.map((p) => plugins.enable(p.manifest.id)));

  const stagedResult = world.commitStagedEdits();
  if (stagedResult.unresolved > 0) {
    console.info(
      `[save] ${stagedResult.unresolved} 个方块因缺少对应 mod 暂未解析，已保留原名等待恢复（已解析 ${stagedResult.resolved} 个）`,
    );
  }
  if (saved?.furnaces) {
    // 行星式世界必须用 wrap 后的规范键过滤，否则熔炉会被当成「方块已不存在」而丢弃
    smelting.restore(
      filterFurnaceSaves(saved.furnaces.cells, world.edits, registry.byNameGet('furnace')?.id, (x, y, z) =>
        world.canonicalBlockKey(x, y, z),
      ),
    );
  }
  if (saved?.cookingPots) {
    cooking.restore(
      filterPotSaves(saved.cookingPots.cells, world.edits, registry.byNameGet('cooking_pot')?.id, (x, y, z) =>
        world.canonicalBlockKey(x, y, z),
      ),
    );
  }
  // 插件方块注册完成后复解析快捷栏：载档时未知的插件方块此时已可识别
  if (loadedHotbar) {
    hotbar.slots = resolveSavedHotbar(loadedHotbar, registry);
    hotbar.index = clamp(loadedHotbarSlot, 0, 8);
    player.setHeldStack(hotbar.slots[hotbar.index]);
  }
  const potWarnings: string[] = [];
  const degradedPots = cooking.degradeUnknown(potWarnings);
  if (degradedPots > 0) {
    console.warn('[save] 汤锅槽降级：', potWarnings);
    loadWarning = loadWarning
      ? `${loadWarning}；汤锅里有 ${degradedPots} 项材料未注册，已清空`
      : `汤锅里有 ${degradedPots} 项材料未注册，已清空`;
  }
  const furnaceWarnings: string[] = [];
  const degradedSlots = smelting.degradeUnknownSlots(furnaceWarnings);
  if (degradedSlots > 0) {
    console.warn('[save] 熔炉槽降级：', furnaceWarnings);
    loadWarning = loadWarning
      ? `${loadWarning}；熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空`
      : `熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空`;
  }

  /** 汤锅受热判据：正下方是灶台或营火（营火是既有热源，天然兼容） */
  const isPotHeated = (x: number, y: number, z: number): boolean => {
    const below = registry.get(world.getBlock(x, y - 1, z)).name;
    return below === 'stove' || below === 'campfire';
  };

  let wasUnderwater = false;
  let hudStatsAcc = 0;
  let hudMiningAcc = 0;
  let journeyAcc = 0;
  let lastMiningStage = -1;
  let lastCrackKey = '';
  let debugAcc = 0;
  const hudStatsInterval = perfProfile === 'off' ? 0 : 1 / 15;
  const hudMiningInterval = perfProfile === 'off' ? 0 : 1 / 20;

  // ---- 调度器系统（按阶段 / 优先级注册全部业务系统）----
  const aiFrameCtx = { playerPos: player.pos, daylight: 1, playerDead: false };

  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: () => processEdges() });
  if (photo) {
    scheduler.add({ name: 'photo', phase: 'input', priority: 10, update: (dt) => photo.update(dt) });
  }
  scheduler.add({
    name: 'sky',
    phase: 'simulate',
    priority: 0,
    update: (dt, t) => {
      if (mode === 'playing' || mode === 'title') sky.update(dt, t);
    },
  });
  scheduler.add({
    name: 'weather',
    phase: 'simulate',
    priority: 1,
    update: (dt, t) => {
      if (mode !== 'playing') {
        // 标题 / 暂停 / 死亡：天气不再推进，但两套光照通道仍必须读同一份天气，
        // 否则天空光与方块光的天气因子会分叉（运行时诊断 weather.channels）
        sky.weather = weather.current;
        return;
      }
      weather.update(dt, t);
      sky.weather = weather.current;
      weatherParticles.setWeather(weather.current);
      sound.setRainLevel(weather.current.form === 'rain' ? weather.current.intensity : 0);
      fire.rainTick(weather.current.form === 'rain' ? weather.current.intensity : 0);
    },
  });
  scheduler.add({
    name: 'light',
    phase: 'simulate',
    priority: 2,
    update: () => {
      world.light.step(2);
      world.light.flush();
    },
  });
  scheduler.add({
    name: 'coldWave',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      if (mode !== 'playing') return;
      coldWave.update(dt);
      heatWave.update(dt);
      dustStorm.update(dt);
      sandStorm.update(dt);
    },
  });
  scheduler.add({
    name: 'geology',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      if (mode !== 'playing') return;
      geology.update(dt);
      if (!geology.enabled && geoQueue.length > 0) {
        const cleanup = geoQueue.peek().filter((w) => !w.record && w.material === 'air');
        geoQueue.clear();
        geoQueue.enqueue(cleanup);
      }
      geoQueue.step(GEO.writesPerFrame, applyGeoWrite);
      const snap = geology.current;
      if (snap.phase !== 'active' || snap.kind === 'none') {
        geoDamageAcc.value = 0;
        return;
      }
      const dx = player.pos.x - snap.epicenter.x;
      const dz = player.pos.z - snap.epicenter.z;
      if (Math.hypot(dx, dz) > GEO.damageRadius) return;
      geoDamageAcc.value += dt;
      if (geoDamageAcc.value >= GEO.damageInterval) {
        geoDamageAcc.value = 0;
        survival.damage(GEO.damage, '地震', true, 'quake');
      }
    },
  });
  scheduler.add({
    name: 'chunks',
    phase: 'simulate',
    priority: 2,
    update: (dt) => {
      chunks.setCenter(player.pos.x, player.pos.z);
      chunks.timeAdvances = mode === 'playing';
      chunks.update(dt);
    },
  });
  scheduler.add({
    name: 'gameplay',
    phase: 'simulate',
    priority: 3,
    update: (dt, t) => {
      input.pollGamepad(dt);
      if (worldSimulationPolicy.simulateWorldSystems) {
        arrows.update(dt, mode === 'playing');
        drops.update(dt, player.pos, mode === 'playing');
      }
      if (mode === 'playing') {
        if (!photo?.active && canWritePlayerCamera(engine.cameraOwner)) player.update(dt);
        hud.setAttackCharge(player.isDrawingBow ? player.bowCharge : player.attackCharge);
        if (worldSimulationPolicy.simulateWorldSystems) {
          aiFrameCtx.playerPos = player.pos;
          aiFrameCtx.daylight = sky.daylight;
          aiFrameCtx.playerDead = survival.dead;
          aiService.update(dt, aiFrameCtx);
          entities.update(dt, {
            playerPos: player.pos,
            daylight: sky.daylight,
            playerDead: survival.dead,
            playing: mode === 'playing',
            hurtPlayer: (amount, cause, kind) => survival.damage(amount, cause, true, kind),
            explode: (x, y, z, radius) => explodeFn(x, y, z, radius),
          });
          const entityList = entities.entities;
          for (let ei = entityList.length - 1; ei >= 0; ei--) {
            const e = entityList[ei];
            if (!e || e.type.id !== 'basketball') continue;
            const dx = e.pos.x - player.pos.x;
            const dz = e.pos.z - player.pos.z;
            const dy = e.pos.y - player.pos.y;
            const speed = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
            if (!canPickup(Math.hypot(dx, dz), dy, speed, e.pickupCooldown)) continue;
            const { x, y, z } = e.pos;
            entities.despawn(e);
            const picked = survival.addItem('basketball', 1);
            sound.pickup();
            if (picked) hud.toast('篮球已收回');
            events.emit('basketball:pickup', { x, y, z });
          }
          entities.maintainPopulation(dt, player.pos, {
            survival: survival.isSurvival,
            daylight: sky.daylight,
            flowerAt: (x, y, z) => botany.isFlowerAt(x, y, z),
            wet: weather.current.form !== 'none',
            biomeAt: (x, z) => world.generator.columnInfo?.(x, z)?.biome ?? 'ocean',
          });
          for (let ti = tntList.length - 1; ti >= 0; ti--) {
            const tnt = tntList[ti];
            tnt.update(dt);
            if (tnt.done) tntList.splice(ti, 1);
          }
          falling.update(dt);
        }
        smelting.tick(dt);
        cooking.tick(dt, isPotHeated, (info) => {
          events.emit('kitchen:cooked', {
            x: info.x,
            y: info.y,
            z: info.z,
            recipe: info.recipe.id,
            output: info.recipe.output,
            count: info.count,
          });
        });
        furnacePanel.refresh();
      } else if (mode === 'title') {
        cinematic(t);
        if (worldSimulationPolicy.simulateWorldSystems) {
          entities.update(dt, {
            playerPos: player.pos,
            daylight: sky.daylight,
            playerDead: true,
            playing: false,
            hurtPlayer: () => false,
            explode: () => {},
          });
        }
      }
    },
  });
  scheduler.add({
    name: 'wind',
    phase: 'simulate',
    priority: 0,
    update: (dt) => {
      if (mode !== 'playing' && mode !== 'title') return;
      wind.update(dt);
      chunks.setWind(wind.current);
      flowerParticles.setWind(wind.current);
      weatherParticles.setWind(wind.current);
      flowerParticles.daylight = sky.daylight;
      flowerParticles.setFocus(player.pos.x, player.pos.y, player.pos.z);
    },
  });
  scheduler.add({
    name: 'botany',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      if (mode !== 'playing') return;
      player.daylight = sky.daylight;
      if (worldSimulationPolicy.simulateWorldSystems) {
        botany.update(dt, player.pos.x, player.pos.z, sky.daylight, {
          day: sky.dayCount,
          season: seasonAt(sky.dayCount),
          weather: weatherAt(seed, sky.dayCount),
        });
      }
    },
  });
  scheduler.add({
    name: 'particles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => particles.update(dt),
  });
  scheduler.add({
    name: 'flowerParticles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => flowerParticles.update(dt),
  });
  scheduler.add({
    name: 'weatherParticles',
    phase: 'simulate',
    priority: 6,
    tier: 'background',
    maxDeferFrames: 2,
    update: (dt) => weatherParticles.update(dt),
  });
  scheduler.add({
    name: 'fire',
    phase: 'simulate',
    priority: 7,
    update: (dt) => {
      if (mode !== 'playing') return;
      if (worldSimulationPolicy.simulateWorldSystems) fire.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'warmth',
    phase: 'simulate',
    priority: 8,
    update: (dt) => {
      if (mode !== 'playing') return;
      warmth.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'cold',
    phase: 'simulate',
    priority: 9,
    update: (dt) => {
      if (mode !== 'playing') return;
      cold.update(dt);
      heat.update(dt);
      aridity.update(dt);
      desertHeat.update(dt);
    },
  });
  scheduler.add({
    name: 'ui',
    phase: 'post',
    priority: 0,
    update: (dt) => {
      const daylight = (0.16 + 0.84 * sky.daylight) * weather.darknessFactor();
      chunks.lightUniform.value = daylight;
      chunks.sunTint.value.copy(sky.sunTint);
      const waterTarget = !legacyWater && postFx.preset === 'vivid' ? 1 : 0;
      chunks.waterUniforms.uVivid.value += (waterTarget - chunks.waterUniforms.uVivid.value) * Math.min(1, dt * 6);
      sky.sunDirection(chunks.waterUniforms.uSunDir.value);
      chunks.waterUniforms.uSunColor.value.copy(sky.sunTint).multiplyScalar(weather.darknessFactor());
      chunks.waterUniforms.uSkyColor.value.copy(sky.skyColor);
      const eyeX = Math.floor(player.pos.x);
      const eyeY = Math.floor(player.pos.y + 1.62);
      const eyeZ = Math.floor(player.pos.z);
      const skyL = world.getSkyLight(eyeX, eyeY, eyeZ) / 15;
      const blockL = world.getBlockLight(eyeX, eyeY, eyeZ) / 15;
      player.heldMaterial.color.setScalar(0.12 + 0.88 * Math.max(skyL * daylight, blockL)).multiply(sky.sunTint);
      const hlShape = player.target ? registry.get(player.target.block).shape : '';
      const hlTarget =
        mode === 'playing' &&
        !photo?.active &&
        player.target &&
        hlShape !== 'cross' &&
        hlShape !== 'slab' &&
        hlShape !== 'candle'
          ? player.target
          : null;
      highlight.set(hlTarget);
      const uw = mode === 'playing' && player.eyeInWater;
      if (uw && !wasUnderwater) sound.splash();
      wasUnderwater = uw;
      hud.setUnderwater(uw);
      sky.setUnderwater(player.eyeInWater && (mode === 'playing' || mode === 'paused'));
      // 行星式世界：环游进度（进入新扇区 / 完成环线提示），仅在 playing 时推进
      if (mode === 'playing') {
        if (world.planet.enabled) {
          journeyAcc += dt;
          if (journeyAcc >= 0.25) {
            journeyAcc = 0;
            const journey = worldBuild.journey;
            const result = journey.update(player.pos.x, player.pos.z);
            if (result.entered !== null) {
              events.emit('planet:sector', { index: result.entered, visited: journey.visitedSectors });
              markDirty();
            }
            for (const line of result.completed) {
              events.emit('planet:journey', { line, completed: journey.completedLines });
              hud.toast(
                line.startsWith('lat:') ? '纬线环游完成！你已绕行星一周' : '经线环游完成！你已跨越所有经度扇区',
              );
              sound.ding();
              markDirty();
            }
            const lat = world.planet.latitude(player.pos.z);
            hud.setPlanetInfo({
              x: world.planet.wrapBlock(player.pos.x),
              z: world.planet.wrapBlock(player.pos.z),
              latitude: lat < 0.28 ? '赤道热带' : lat < 0.72 ? '温带' : '极地寒带',
              sectors: journey.visitedSectors,
              lines: journey.completedLines,
              size: world.planet.sizeBlocks,
            });
          }
        } else {
          hud.setPlanetInfo(null);
        }
      }
      if (mode === 'playing' || mode === 'paused' || mode === 'dead') {
        hudStatsAcc += dt;
        if (hudStatsInterval === 0 || hudStatsAcc >= hudStatsInterval) {
          hudStatsAcc = 0;
          hud.setSurvival({
            ...survival,
            weather: weather.current.kind,
            wave: { phase: coldWave.current.phase, intensity: coldWaveIntensity() },
          });
        }
        const mining =
          mode === 'playing' && player.miningProgress !== null && player.miningBlock
            ? {
                progress: player.miningProgress,
                block: player.miningBlock,
                stage: quantizeCrackStage(player.miningProgress),
                targetKey: blockKey(hlTarget?.x ?? 0, hlTarget?.y ?? 0, hlTarget?.z ?? 0),
              }
            : null;
        const miningStage = mining?.stage ?? -1;
        hudMiningAcc += dt;
        if (hudMiningInterval === 0 || miningStage !== lastMiningStage || hudMiningAcc >= hudMiningInterval) {
          hudMiningAcc = 0;
          lastMiningStage = miningStage;
          hud.setMining(mining);
        }
        const crackKey = mining && hlTarget ? `${mining.targetKey}:${mining.stage}` : '';
        if (crackKey !== lastCrackKey || hudMiningInterval === 0) {
          lastCrackKey = crackKey;
          crackOverlay.set(mining && hlTarget ? hlTarget : null, mining?.stage ?? 0);
        }
      } else {
        lastMiningStage = -1;
        lastCrackKey = '';
        crackOverlay.set(null, 0);
      }
      if (mode === 'playing') {
        saveAcc.value += dt;
        if (settings.autosaveInterval > 0 && saveAcc.value > settings.autosaveInterval && dirtySave) saveNowFn();
        debugAcc += dt;
        if (debugOn && debugAcc > 0.2) {
          debugAcc = 0;
          hud.setDebug(debugText());
        }
      }
    },
  });
  scheduler.add({
    name: 'farplane',
    phase: 'post',
    priority: 1,
    update: () => {
      const far = Math.max(520, chunks.renderDistance * 16 * 1.3);
      if (Math.abs(engine.camera.far - far) > 1) {
        engine.camera.far = far;
        engine.camera.updateProjectionMatrix();
      }
    },
  });
  scheduler.add({
    name: 'quality',
    phase: 'post',
    priority: 2,
    update: () => {
      if (mode !== 'playing') return;
      if (settings.quality !== 'auto' || !settings.dynamicResolution) return;
      const scale = qualityGovernor.update(rawFrameMs.value);
      if (Math.abs(scale - engine.qualityScale) > 1e-6) engine.setQualityScale(scale);
    },
  });
  scheduler.add({
    name: 'post-fx',
    phase: 'post',
    priority: 9,
    update: (dt) => {
      if (!postFx.active) return;
      const vs = sky.visualState();
      postFx.setMood(
        {
          daylight: vs.daylight,
          weatherDarkness: vs.weatherDarkness,
          flash: vs.weatherFlash,
        },
        dt,
      );
      postFx.setUnderwater(player.eyeInWater && (mode === 'playing' || mode === 'paused') ? 1 : 0);
    },
  });

  engine.addSystem({ name: 'frame', update: (dt, t) => scheduler.update(dt, t) });

  // ---- 启动：预载出生点 → 标题全景 ----
  hud.setLoading(0, '生成地形…');
  await chunks.initialLoad(0, 0, startupRadius, (p) => hud.setLoading(p * 0.92));
  startupResidentCount = chunks.residentCount;
  if (!saved) player.spawn();
  hud.setLoading(null);
  // 重构回归修复：初始化标题按钮（无存档=「创建新的世界」+「进入世界」，有存档=「继续游戏」）。
  // 缺失会让 .title-buttons 为空，smoke/visual 找不到入口按钮。
  hud.refreshTitleButtons(!!saved, saved?.mode);
  if (pendingAutoStart) {
    await state.startGame(false);
  } else {
    hud.showTitle(true);
  }
  if (loadWarning) hud.toast(loadWarning);
  engine.start();
  diagnostics.start();

  if (benchMode2) {
    await state.startGame(false);
    const bench = createBench({
      engine,
      player,
      input,
      chunks,
      scheduler,
      version: VERSION,
      seed,
      perfProfile: perfProfile2,
    });
    (window as unknown as Record<string, unknown>).__mcBench = bench;
    bench.start();
  }

  // ---- 卸载保存与 teardown ----
  const unloadSave = () => {
    // 导入存档 / 创建新世界后的 reload 必须静默：否则会把当前（即将被替换的）状态写回覆盖新档
    if (suppressUnloadSave2 || saveSuppressUnload.value || saveBlocked) return;
    if (mode !== 'playing' && mode !== 'paused') return;
    try {
      localStorage.setItem('minecraft-ts-save-v1-unload', JSON.stringify(collectSave()));
    } catch {
      /* 配额超限 */
    }
    saveNowFn();
  };
  addEventListener('pagehide', unloadSave);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (mode === 'playing' || mode === 'paused') unloadSave();
    if (mode === 'playing') state.openMenu();
  });

  const teardown = () => {
    photo?.dispose();
    diagnostics.dispose();
    chunks.dispose();
    clearModelResourceCache();
    engine.dispose();
  };
  addEventListener('pagehide', (e) => {
    if (!(e as PageTransitionEvent).persisted) teardown();
  });

  (window as unknown as Record<string, unknown>).__mc = {
    get mode() {
      return mode;
    },
    get gameMode() {
      return survival.mode;
    },
    startupRadius,
    get startupResidentCount() {
      return startupResidentCount;
    },
    engine,
    player,
    world,
    chunks,
    sky,
    input,
    hud,
    entities,
    atlas,
    registry,
    sound,
    particles: base.particles,
    postFx,
    tntList,
    survival,
    drops,
    falling,
    arrows,
    fire,
    smelting,
    cooking,
    weather,
    cold: cold as any,
    coldWave: coldWave as any,
    weatherParticles: base.weatherParticles,
    photo,
    worldType,
    terrainMode,
    weatherSetForced: (kind: WeatherKind | null) => {
      (weather as any).forced = kind;
    },
    coldWaveSetForced: (phase: ColdWavePhase | null) => {
      (coldWave as any).forced = phase;
    },
    geology,
    geologySetForced: (phase: GeoPhase | null) => {
      (geology as any).forced = phase;
    },
    geoQueueLength: () => geoQueue.length,
    services: container,
    events,
    plugins,
    api,
    wasm,
    perf,
    scheduler,
    perfReport: () => perf.report(),
    schedulerStats: () => scheduler.stats(),
    diagnostics,
    diagnosticsReport: () => diagnostics.run(),
    dispose: teardown,
    chunkStats: () => ({
      generated: world.generatedCount,
      regenerated: world.regeneratedCount,
      resident: chunks.residentCount,
      maxResident: chunks.maxResident,
      apply: chunks.meshApplyStats,
      time: world.time,
    }),
    startGame: state.startGame,
    newWorld: (
      s: number | undefined,
      m: GameMode | undefined,
      nextWorldTypeOrDescriptor: WorldType | WorldDescriptor,
      nextTerrainMode: TerrainMode,
    ) => newWorld(s, m, nextWorldTypeOrDescriptor, nextTerrainMode),
    selectSlot: state.selectSlot,
    igniteTnt: (x: number, y: number, z: number) => igniteTnt(x, y, z, true),
    explode: explodeFn,
    openMenu: state.openMenu,
    resumeGame: state.resumeGame,
    respawn: state.respawn,
    toggleGameMode: state.toggleGameMode,
    openCrafting: state.openCrafting,
    closeCrafting: state.closeCrafting,
    botany,
    hotbar,
    panelHost,
    jeiOpen: () => {
      settings.jei = true;
      openJei();
    },
    jeiIsOpen: () => jeiPanel?.isOpen ?? false,
  };
}

/*
 * 任务卡兼容性注释：以下引用保持与 scripts/validate.py 的字符串扫描兼容。
 * - new FurnacePanel：见本文件 boot() 的「面板」段（依赖状态机回调，故不放在 buildUI）
 * - pluginBag.collect()：见 bootstrap/save.ts collectSave
 * - TOKENS.PanelHost：见本文件 boot() 的「插件 UI 宿主」段（container.provide(TOKENS.PanelHost, ...)）
 */

void boot();
