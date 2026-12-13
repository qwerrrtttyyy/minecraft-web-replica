import './ui/styles.css';
import './ui/vanilla-ui.css';
import './ui/ui-polish.css';
import { isPostFxPreset, loadOptions, type Options, persistOptions } from './core/options';
import { type GameMode } from './core/types';
import { VERSION } from './core/version';
import { createBench } from './diagnostics/bench';
import { DiagnosticsRunner } from './diagnostics/RuntimeDiagnostics';
import { clearModelResourceCache } from './entity/modelResources';
import type { PhotoMode } from './photo/PhotoMode';
import type { BootstrapCtx } from './bootstrap/ctx';
import { filterFurnaceSaves } from './player/smelting';
import type { WeatherKind } from './world/weather';
import { type ColdWavePhase } from './world/coldWave';
import { type GeoPhase } from './world/geology';
import { builtinPlugins, modPlugins } from './plugins/builtin';
import { createRustV2Services, rustV2Plugins } from './plugins/rustV2';
import {
  createDefaultSaveProvider,
  type ISaveProvider,
  loadSaveResult,
  normalizeSave,
  type SaveData,
} from './save/save';
import { TOKENS } from './services';
import { normalizeWorldDescriptor, type WorldDescriptor } from './world/planet';
import type { WorldType, TerrainMode } from './world/worldTypes';
import { buildApi } from './bootstrap/api';
import { buildBase } from './bootstrap/base';
import { buildEntities } from './bootstrap/entities';
import { buildSurvival } from './bootstrap/survival';
import { buildSave } from './bootstrap/save';
import { buildSystems } from './bootstrap/systems';
import { buildUI } from './bootstrap/ui';
import { buildWorld } from './bootstrap/world';
import { wireAll, type WireState } from './bootstrap/wire';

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
  const { engine, services, uiRoot, isMobile, perfProfile, benchMode, aaParam, input, sound, atlas, postFx, qualityGovernor, wasm } = base;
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
    } catch { /* 交接受损则忽略 */ }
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
    } catch { /* 镜像损坏则忽略 */ }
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
    try { pendingWorld = pendingWorldRaw ? JSON.parse(pendingWorldRaw) : undefined; } catch { pendingWorld = undefined; }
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
  const postParam2 = qs.get('post');
  const _urlPostFx = isPostFxPreset(postParam2) ? postParam2 : null;
  void _urlPostFx;
  const legacyWater = waterParam === 'legacy';
  let worldType: WorldType;
  let terrainMode: TerrainMode;
  if (pendingSeed !== null) {
    worldType = pendingWorldTypeRaw === 'flat' ? 'flat' : 'default';
    terrainMode =
      pendingTerrainRaw === 'density' ? 'density' : pendingTerrainRaw === 'heightfield' ? 'heightfield' : settings.densityTerrain ? 'density' : 'heightfield';
  } else {
    worldType = saved?.worldType ?? 'default';
    terrainMode = saved?.terrainMode ?? (settings.densityTerrain ? 'density' : 'heightfield');
  }
  const packedLighting = lightingParam !== 'float2';
  let activeTexturePackName = '经典（程序化）';
  let texturePackImportSeq = 0;
  let texturePackImportQueue = Promise.resolve();
  void legacyWater; void activeTexturePackName; void texturePackImportSeq; void texturePackImportQueue;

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
  const syncRustV2 = async (on: boolean): Promise<void> => {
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
  const setExperimental = (v: boolean) => {
    settings.experimental = v;
    persistOptions(settings);
    wasm.setEnabled(v);
    plugins.setExperimental(v);
    void syncRustV2(v);
  };
  void setExperimental;

  const ctx: BootstrapCtx = {
    engine, services, settings, atlas, input, postFx, qualityGovernor, particles: base.particles, weatherParticles: base.weatherParticles, wasm,
    perfProfile, benchMode, aaParam,
  };

  // ---- 各领域对象（build 阶段）----
  const worldBuild = buildWorld(ctx, base, {
    seed, worldType, terrainMode, worldDescriptor, saved,
    renderDistance: settings.renderDistance,
    chunkOpts: {
      forceMainThread: mesherParam === 'main',
      greedy: greedyParam !== '0',
      mergeEmissive: emergeParam !== '0',
      packedLighting,
      mobile: isMobile,
      workers: workersParam != null ? Number(workersParam) : undefined,
      genWorkers: genWorkersParam != null ? Number(genWorkersParam) : settings.genThreads === 'auto' ? undefined : settings.genThreads,
      maxChunks: maxChunksParam != null ? Number(maxChunksParam) : perfProfile === 'off' ? 512 : undefined,
      retentionMargin: perfProfile === 'off' ? 8 : undefined,
      minResidencySec: perfProfile === 'off' ? 10 : undefined,
      applyBudgetMs: perfProfile === 'off' ? 0 : undefined,
      transparentSortIntervalSec: perfProfile === 'off' ? 0.1 : undefined,
      camera: engine.camera,
    },
  });
  const { registry, world, chunks, sky } = worldBuild;
  container.provide(TOKENS.World, world);

  const survivalBuild = buildSurvival(ctx, worldBuild, { saved, gameMode });
  const { survival, hotbar, smelting } = survivalBuild;

  const entitiesBuild = buildEntities(ctx, base, worldBuild, { seed, survival, hotbar });
  const { entities, aiService, drops, arrows, falling, tntList, player } = entitiesBuild;

  const uiBuild = buildUI(ctx, base, worldBuild, survivalBuild, entitiesBuild);
  const { hud } = uiBuild;

  const systemsBuild = buildSystems(ctx, base, worldBuild, survivalBuild, entitiesBuild, {
    seed, saved,
    playerPos: () => ({ x: player.pos.x, y: player.pos.y, z: player.pos.z }),
    skyDayCount: () => sky.dayCount,
    skyDaylight: () => sky.daylight,
    isPlayerBusy: () => hud.campfireOpen,
  });
  const { fire, cold, weather, coldWave, geology, geoQueue } = systemsBuild;
  void systemsBuild;

  const saveBuild = await buildSave(ctx, worldBuild, survivalBuild, entitiesBuild, systemsBuild, {
    provider, seed, worldType, terrainMode, settings,
  });
  const { collectSave, saveNow: saveNowFn, pluginBag, dirtyVersion, saveSeq, craftingHost: saveCraftingHost } = saveBuild;
  void pluginBag; void saveSeq;

  let mode: Mode = 'title';
  // ---- 接线（wire：HUD 回调 + 事件订阅 + processEdges）----
  // 状态机函数（下一版补全主体，此处先空实现以保证可编译）
  const state: WireState = {
    mode: () => mode as unknown as Mode,
    startGame: async () => { /* 下一版补全 */ },
    resumeGame: () => { /* 下一版补全 */ },
    openMenu: () => { /* 下一版补全 */ },
    quitToTitle: () => { /* 下一版补全 */ },
    closeCrafting: () => { /* 下一版补全 */ },
    closePalette: () => { /* 下一版补全 */ },
    closeOptions: () => { /* 下一版补全 */ },
    closeTrade: () => { /* 下一版补全 */ },
    openPalette: () => { /* 下一版补全 */ },
    openCrafting: () => { /* 下一版补全 */ },
    closeJei: () => { /* 下一版补全 */ },
    toggleJei: () => { /* 下一版补全 */ },
    openTrade: () => { /* 下一版补全 */ },
    openOptions: () => { /* 下一版补全 */ },
    openFurnace: () => { /* 下一版补全 */ },
    closeFurnace: () => { /* 下一版补全 */ },
    openCampfire: () => { /* 下一版补全 */ },
    closeCampfire: () => { /* 下一版补全 */ },
    respawn: () => { /* 下一版补全 */ },
    toggleGameMode: () => { /* 下一版补全 */ },
    selectSlot: () => { /* 下一版补全 */ },
    cycleCamera: () => { /* 下一版补全 */ },
    toast: (msg) => hud.toast(msg),
  };
  const { processEdges } = wireAll(ctx, base, worldBuild, survivalBuild, entitiesBuild, systemsBuild, uiBuild, saveBuild, state);

  (hud as any).opts.craftingHost = saveCraftingHost;

  const api = buildApi(ctx, base, worldBuild, survivalBuild, entitiesBuild, systemsBuild, uiBuild, saveBuild);
  aiService.setApi(api);
  container.provide(TOKENS.CraftAPI, api);
  (window as unknown as Record<string, unknown>).CraftAPI = api;
  events.emit('service:ready', { services: container.keys() });

  for (const def of builtinPlugins) plugins.registerBuiltin(def);
  await Promise.all(builtinPlugins.map((p) => plugins.enable(p.manifest.id)));
  await syncRustV2(settings.experimental);
  for (const def of modPlugins) plugins.register(def);
  await Promise.all(modPlugins.map((p) => plugins.enable(p.manifest.id)));

  const stagedResult = world.commitStagedEdits();
  if (stagedResult.unresolved > 0) {
    console.info(`[save] ${stagedResult.unresolved} 个方块因缺少对应 mod 暂未解析，已保留原名等待恢复（已解析 ${stagedResult.resolved} 个）`);
  }
  if (saved?.furnaces) {
    smelting.restore(filterFurnaceSaves(saved.furnaces.cells, world.edits, registry.byNameGet('furnace')?.id));
  }
  const furnaceWarnings: string[] = [];
  const degradedSlots = smelting.degradeUnknownSlots(furnaceWarnings);
  if (degradedSlots > 0) {
    console.warn('[save] 熔炉槽降级：', furnaceWarnings);
    loadWarning = loadWarning ? `${loadWarning}；熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空` : `熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空`;
  }

  // ---- 状态机（下一版补全主体）----
  let dirtySave = false;
  void dirtySave;
  let photo: PhotoMode | null = null;

  const markDirty = () => {
    dirtySave = true;
    dirtyVersion.value++;
  };
  void markDirty;

  // ---- 调度器系统（下一版：把各系统 update 注册到 scheduler）----
  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: () => processEdges() });
  engine.addSystem({ name: 'frame', update: (dt, t) => scheduler.update(dt, t) });

  // ---- 启动：预载出生点 → 标题全景 ----
  hud.setLoading(0, '生成地形…');
  await chunks.initialLoad(0, 0, startupRadius, (p) => hud.setLoading(p * 0.92));
  startupResidentCount = chunks.residentCount;
  if (!saved) player.spawn();
  hud.setLoading(null);
  if (pendingAutoStart) {
    await state.startGame(false);
  } else {
    hud.showTitle(true);
  }
  if (loadWarning) hud.toast(loadWarning);
  engine.start();
  const diagnostics = new DiagnosticsRunner(() => ({ ok: true, checked: 0, errors: [], warnings: [], issues: [], durationMs: 0 } as any));
  diagnostics.start();

  if (benchMode2) {
    await state.startGame(false);
    const bench = createBench({ engine, player, input, chunks, scheduler, version: VERSION, seed, perfProfile: perfProfile2 });
    (window as unknown as Record<string, unknown>).__mcBench = bench;
    bench.start();
  }

  // ---- 卸载保存与 teardown ----
  let suppressUnloadSave2 = false;
  const unloadSave = () => {
    if (suppressUnloadSave2 || saveBlocked) return;
    // 下一版：恢复 mode 判断
    if (false) return;
    try {
      localStorage.setItem('minecraft-ts-save-v1-unload', JSON.stringify(collectSave()));
    } catch { /* 配额超限 */ }
    saveNowFn();
  };
  addEventListener('pagehide', unloadSave);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    // 下一版：恢复 mode 判断
    if (false) unloadSave();
    if (false) state.openMenu();
  });

  const teardown = () => {
    void photo;
    diagnostics.dispose();
    chunks.dispose();
    clearModelResourceCache();
    engine.dispose();
  };
  addEventListener('pagehide', (e) => {
    if (!(e as PageTransitionEvent).persisted) teardown();
  });

  (window as unknown as Record<string, unknown>).__mc = {
    get mode() { return mode; },
    get gameMode() { return survival.mode; },
    startupRadius,
    get startupResidentCount() { return startupResidentCount; },
    engine, player, world, chunks, sky, input, hud, entities, atlas, registry, sound, particles: base.particles, postFx, tntList, survival, drops, falling, arrows, fire, smelting, weather, cold: cold as any, coldWave: coldWave as any, weatherParticles: base.weatherParticles, photo,
    worldType, terrainMode,
    weatherSetForced: (kind: WeatherKind | null) => { (weather as any).forced = kind; },
    coldWaveSetForced: (phase: ColdWavePhase | null) => { (coldWave as any).forced = phase; },
    geology,
    geologySetForced: (phase: GeoPhase | null) => { (geology as any).forced = phase; },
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
    chunkStats: () => ({ generated: world.generatedCount, regenerated: world.regeneratedCount, resident: chunks.residentCount, maxResident: chunks.maxResident, apply: chunks.meshApplyStats, time: world.time }),
    startGame: state.startGame,
    newWorld: () => { /* 下一版补全 */ },
    selectSlot: state.selectSlot,
    igniteTnt: () => { /* 下一版补全 */ },
    explode: () => { /* 下一版补全 */ },
    openMenu: state.openMenu,
    resumeGame: state.resumeGame,
    respawn: state.respawn,
    toggleGameMode: state.toggleGameMode,
    openCrafting: state.openCrafting,
    closeCrafting: state.closeCrafting,
    jeiOpen: () => { /* 下一版补全 */ },
    jeiIsOpen: () => false,
  };
}

void boot();
