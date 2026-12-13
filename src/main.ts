import './ui/styles.css';
import './ui/vanilla-ui.css';
import './ui/ui-polish.css';
import * as THREE from 'three';
import { AIService } from './ai/AIService';
import {
  beeBehavior,
  crabBehavior,
  creeperBehavior,
  fishBehavior,
  goldenEagleBehavior,
  parrotBehavior,
  pigBehavior,
  scorpionBehavior,
  sheepBehavior,
  skeletonBehavior,
  snowLeopardBehavior,
  spiderBehavior,
  squidBehavior,
  traderBehavior,
  villagerBehavior,
  vultureBehavior,
  zombieBehavior,
} from './ai/behaviors';
import { createCraftAPI } from './api';
import { SoundEngine } from './audio/sound';
import { DESERT_BIOMES } from './core/desertTuning';
import { Engine } from './core/engine';
import {
  isPostFxPreset,
  loadOptions,
  type MesherThreads,
  normalizeOptions,
  type Options,
  type PostFxPreset,
  persistOptions,
  type QualityMode,
  qualityScale,
  type RandomTickSpeed,
} from './core/options';
import { BREED, GEO, NEW_MOBS } from './core/tuning';
import { type BlockId, blockKey, clamp, type GameMode, WORLD_HEIGHT } from './core/types';
import { RELEASE, VERSION } from './core/version';
import { type ResolvedOffer, traderOfferKey, traderOffers, villagerOfferKey, villagerOffers } from './core/village';
import { createBench } from './diagnostics/bench';
import { type DiagnosticReport, type DiagnosticSnapshot, DiagnosticsRunner } from './diagnostics/RuntimeDiagnostics';
import { canPickup, registerBasketball } from './entity/basketball';
import { DropManager } from './entity/droppedItem';
import { disposeModel, EntityManager } from './entity/entity';
import { FallingSystem } from './entity/falling';
import { clearModelResourceCache } from './entity/modelResources';
import { buildBasketball } from './entity/models';
import { ArrowManager } from './entity/projectile';
import { PrimedTnt } from './entity/tnt';
import { TextureAtlas } from './gfx/atlas';
import { CrackOverlay, quantizeCrackStage } from './gfx/crackOverlay';
import { FlowerParticles } from './gfx/flowerParticles';
import { BlockHighlight } from './gfx/highlight';
import { PaintingIcons } from './gfx/paintingIcons';
import { PaintingRenderer } from './gfx/paintingRenderer';
import { Particles } from './gfx/particles';
import { PostFX } from './gfx/postFx';
import { QualityGovernor } from './gfx/qualityGovernor';
import { Sky } from './gfx/sky';
import { loadTexturePackInto } from './gfx/texturePack';
import { WeatherParticles } from './gfx/weatherParticles';
import { Input } from './input/input';
import { ACTION_KEYS, ACTION_LABELS, codeLabel } from './input/keybindings';
import { TouchControls } from './input/touch';
import { PhotoMode } from './photo/PhotoMode';
import { canWritePlayerCamera, isLockPauseEdge } from './photo/photoFrames';
import { inventoryKeyToMaterial, type MaterialId, materialToStack } from './player/crafting';
import { boxIntersectsBlock } from './player/physics';
import { type HotbarState, Player } from './player/player';
import { filterFurnaceSaves, Smelting } from './player/smelting';
import { itemDef, MAX_HEALTH, MAX_HUNGER, parseKey, type Stack, SurvivalState } from './player/survival';
import { builtinPlugins, modPlugins } from './plugins/builtin';
import type { BuiltinDeps } from './plugins/builtin/deps';
// Rust 插件 V2（v1.6.3 实验性）：两种 WASM 载体 + 编译层服务清单，仅实验开关开启时启用
import { createRustV2Services, rustV2Plugins } from './plugins/rustV2';
import {
  createDefaultSaveProvider,
  downloadSave,
  type ISaveProvider,
  loadSaveResult,
  normalizeSave,
  pickSaveFile,
  type SaveData,
  sanitizeFurnaceSlots,
} from './save/save';
import { consoleSink, createServices, type NetCapabilities, TOKENS, type UiCapabilities } from './services';
import { PluginSaveBag } from './services/plugins/saveBag';
// 联机：实体帧类型常量（PR-3）；火焰 / 作物 / 下落 / TNT 等确定性系统只在宿主侧推进（v1.6.0-beta.3）
import { ENTITY_KIND } from './services/replay/entitySync';
import { worldSimulationPolicy } from './services/replay/policy';
import { PanelHost } from './services/ui/PanelHost';
import type { CraftingHost, CraftingMaterial } from './ui/crafting';
import { FurnacePanel } from './ui/furnace';
import { HUD } from './ui/hud';
import { JeiPanel } from './ui/jei';
import { createOrientationGate } from './ui/orientationGate';
import { PaintingTablePanel } from './ui/paintingTable';
import { TradePanel } from './ui/trade';
import { WasmRuntime } from './wasm/runtime';
import { altitudeColdPenalty } from './world/altitude';
import { AriditySystem } from './world/aridity';
import { AIR, BlockRegistry, registerBuiltinBlocks } from './world/blocks';
import { Botany } from './world/botany';
import { ChunkManager } from './world/chunkManager';
import { ColdSystem, environmentPenalty } from './world/cold';
import { type ColdWavePhase, ColdWaveSystem } from './world/coldWave';
import { DesertHeatSystem } from './world/desertHeat';
import { DESERT_PLANT_RULES } from './world/desertPlantRules';
import { DISTANT_LOD_PRESETS, sampleDistantProfile } from './world/distantLod';
import { DustStormSystem } from './world/dustStorm';
import { seasonAt, weatherAt } from './world/ecology';
import { FireSystem, isHeatBlock } from './world/fire';
import { DefaultGenerator } from './world/generator';
import { type GeneratorVersionId, generatorVersionLabel, resolveGeneratorVersion } from './world/generatorVersion';
import {
  classifyZone,
  clearTransientWrites,
  eruptionWrites,
  type GeoWrite,
  GeoWriteQueue,
  quakeWrites,
  tsunamiProgressFor,
  tsunamiWrites,
  volcanoPhaseFor,
} from './world/geoHazards';
import { GeologySystem, type GeoPhase } from './world/geology';
import { HeatSystem } from './world/heat';
import { HeatWaveSystem } from './world/heatWave';
import { PaintingStore, paintingIdOf, paintingItemName } from './world/paintings';
import { normalizeWorldDescriptor, PlanetJourney, type WorldDescriptor } from './world/planet';
import { SandStormSystem } from './world/sandStorm';
import { WarmthSystem } from './world/warmth';
import type { WeatherKind } from './world/weather';
import { WeatherSystem } from './world/weatherSystem';
import { WindSystem } from './world/wind';
import { World } from './world/world';
import type { TerrainMode, WorldType } from './world/worldTypes';

/**
 * 组装根（composition root）。
 * v1.2.0 起只负责：创建服务层 → 构造业务对象 → 注入依赖 → 注册/启用插件 → 启动主循环。
 * 事件接线、UI 反馈、存档追踪等横切逻辑全部下沉到 services/ 与 plugins/。
 */

type Mode = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

const randomSeed = () => (Math.random() * 0x7fffffff) | 0;

async function boot() {
  const app = document.getElementById('app')!;
  const uiRoot = document.createElement('div');
  uiRoot.id = 'ui';
  document.body.appendChild(uiRoot);
  // N1：PWA 靠 manifest 锁横屏；普通浏览器竖屏用遮罩引导 + 「仍要游玩」兜底
  createOrientationGate(document.body);

  // 调试 / 基准参数必须在创建渲染器之前解析：MSAA 只能在上下文创建时决定
  const qs = new URLSearchParams(location.search);
  /** 性能对照开关：?perf=off 在同一构建内恢复 D1–D4 的旧行为（真机 A/B 用） */
  const perfProfile = qs.get('perf') === 'off' ? 'off' : 'on';
  /** D5 真机基准：?bench=1 运行 35 秒固定场景并输出 JSON */
  const benchMode = qs.get('bench') === '1';
  const aaParam = qs.get('aa');
  let engine: Engine;
  try {
    engine = new Engine(app, {
      aa: aaParam === 'msaa' || aaParam === 'ssaa' ? aaParam : 'off',
      // ?perf=off 恢复移动端旧的 DPR 1.5 上限做真机 A/B
      maxPixelRatio: perfProfile === 'off' ? 1.5 : undefined,
    });
  } catch {
    uiRoot.innerHTML =
      '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#e8e8e8;font-size:15px;background:#1a1a22;padding:24px;text-align:center">当前浏览器不支持 WebGL，无法运行本演示。请更换现代浏览器（Chrome / Edge / Safari / Firefox）。</div>';
    return;
  }

  const { container, events, plugins, extensions, perf, scheduler, log } = createServices();
  // 统一日志：默认挂 console 出口（devtools 可见），其余出口由面板 / 测试按需添加
  log.addSink(consoleSink('debug'));
  log.info('boot', '启动', { mobile: engine.isMobile });
  // ---- 后处理链（v1.6.4「流光」）：默认 off，引擎直出；启用后接管渲染 ----
  // 惰性初始化：preset=off 时不分配任何渲染目标，切档才构建 composer。
  const postFx = new PostFX(engine.renderer, engine.scene, engine.camera, engine.aaMode === 'msaa' ? 4 : 0);
  engine.setPostFx(postFx);
  // 焕然视效体积光：复用的太阳投影向量，避免每帧分配（project 会原地改写，故用副本）
  const sunWorld = new THREE.Vector3();
  const sunNdc = new THREE.Vector3();
  const sunScreenUv = new THREE.Vector2();
  // ---- 高性能服务体系：软帧预算调度（?sched=ms 覆盖，0 = 关闭裁剪，回到逐帧等价）----
  const schedParam = qs.get('sched');
  scheduler.setBudget(schedParam === null ? 12 : Math.max(0, Math.min(60, Number(schedParam) || 0)));
  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);
  const atlas = new TextureAtlas();
  const sound = new SoundEngine();
  const isMobile = engine.isMobile;
  const startupRadius = isMobile ? 2 : 3;
  /** 首屏预载完成瞬间的驻留区块数（测试钩子：后续流式加载不应计入「首屏只预载 2 圈」） */
  let startupResidentCount = 0;

  // ---- 帧预算 governor：跨端动态分辨率的大脑（桌面 / 移动同一套，仅起点与下限不同）----
  const qualityGovernor = new QualityGovernor({
    // targetFps 为「设置档」；effective 取 min(它, 屏幕实测刷新率, maxTargetFps)
    targetFps: 120,
    maxTargetFps: isMobile ? 60 : 240,
    minScale: isMobile ? 0.4 : 0.5,
    maxScale: 1,
    stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
  });
  let rawFrameMs = 16.7;
  engine.onRawFrame = (dtSeconds) => {
    rawFrameMs = dtSeconds * 1000;
    perf.endFrame(rawFrameMs);
  };
  const particles = new Particles(engine.scene, isMobile ? 380 : 800);
  const weatherParticles = new WeatherParticles(engine.scene, engine.camera, isMobile);

  const idOf = (n: string) => registry.byNameGet(n)!.id;
  // 创造栏固定 9 格（HUD 只渲染 9 格）：8 个常用方块 + 篮球物品
  const creativeSlots: Stack[] = [
    ...['grass', 'dirt', 'stone', 'cobblestone', 'oak_planks', 'oak_log', 'glass', 'torch'].map((n) => ({
      kind: 'block' as const,
      id: idOf(n),
    })),
    { kind: 'item', id: 'basketball' },
  ];
  const hotbar: HotbarState = { slots: [...creativeSlots], index: 0 };

  // ---- 存档 ----
  // 默认 IndexedDB（localStorage 5MB 上限是丢档隐患），不可用时自动降级；
  // localStorage 里的历史存档会一次性迁移（createDefaultSaveProvider）
  let provider: ISaveProvider = await createDefaultSaveProvider();
  let saved: SaveData | null = null;
  /** H01：加载阶段瞬时故障时旧档状态未知，禁止一切写入以免覆盖清档 */
  let saveBlocked = false;
  /** H01：加载告警延迟到 HUD 建好后展示（toast） */
  let loadWarning: string | null = null;
  const loadRes = await loadSaveResult(provider);
  if (loadRes.status === 'ok') {
    saved = loadRes.data;
  } else if (loadRes.status === 'legacy') {
    // 版本过旧 ≠ 损坏：档本身可能是好的，只是格式升级后不再兼容。
    // 单独用 legacy 后缀备份 + 单独文案，避免玩家以为存档坏了。
    const kept = (await provider.quarantine?.('legacy')) ?? false;
    // 隔离失败 = 旧档仍占着原 key：禁止自动保存，否则第一个 autosave 会覆盖唯一的旧档
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '存档版本过旧，已备份为旧版存档并新建世界'
      : '存档版本过旧，本次将新建世界（旧档未被删除，自动保存已暂停）';
  } else if (loadRes.status === 'corrupt') {
    // 坏档先隔离保留，再当新世界开局；绝不静默丢弃旧档
    const kept = (await provider.quarantine?.('corrupt')) ?? false;
    // 同上：隔离失败时旧档仍在原 key，必须暂停自动保存
    if (!kept) saveBlocked = true;
    loadWarning = kept
      ? '检测到损坏的存档，已隔离保留为备份，本次将生成新世界'
      : '检测到损坏的存档且隔离失败，本次将生成新世界（旧档未被删除）';
  } else if (loadRes.status === 'transient-error') {
    saveBlocked = true;
    loadWarning = '存档读取失败，自动保存已暂停以保护旧档（可稍后刷新重试）';
  }
  // 导入存档路径的降级提示要跨 reload 交接：导入后立刻刷新页面，toast 来不及看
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
  /** 创建世界页写 autostart 后 reload；消费后必须直接进入，否则会回到标题再开创建页。
   *  与 pendingSeed 分开：测试会用 pendingSeed 固定世界种子，但不应跳过标题页。 */
  const pendingAutoStart = sessionStorage.getItem('mc-ts-new-autostart') === '1';
  sessionStorage.removeItem('mc-ts-new-autostart');
  const pendingWorldTypeRaw = sessionStorage.getItem('mc-ts-new-world-type');
  const pendingTerrainRaw = sessionStorage.getItem('mc-ts-new-terrain');
  const pendingWorldRaw = sessionStorage.getItem('mc-ts-new-world');
  // H02：卸载镜像（同步写 localStorage）可能比主后端最后一次自动保存更新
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
    // 允许种子 0：只有无法解析成有限数字时才回退随机种子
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
  // D5 基准：固定种子、创造模式、禁止存档，避免干扰采样
  if (benchMode) {
    saved = null;
    saveBlocked = true;
    gameMode = 'creative';
    seed = Number(qs.get('seed')) || 2026;
  }
  // 插件方块要到 plugins.enable 之后才进 registry：热键栏这里先解析一次，
  // 载入完成后再用完整注册表复解析（见下方 plugins.enable 之后），
  // 否则插件方块会被误判成未知并清空（与熔炉槽位降级同理）。
  const resolveSavedHotbar = (raw: (Stack | null)[]): (Stack | null)[] =>
    raw.map((s) => {
      if (!s || s.kind === undefined) return null;
      if (s.kind === 'block' && typeof s.id === 'number' && s.id > 0 && registry.get(s.id).id === s.id) {
        return { kind: 'block' as const, id: s.id };
      }
      if (s.kind === 'item' && typeof s.id === 'string' && itemDef(s.id)) {
        return { kind: 'item' as const, id: s.id };
      }
      return null;
    });
  const loadedHotbar = saved && Array.isArray(saved.hotbar) && saved.hotbar.length === 9 ? saved.hotbar : null;
  const loadedHotbarSlot = saved?.slot ?? 0;
  if (loadedHotbar) {
    hotbar.slots = resolveSavedHotbar(loadedHotbar);
    hotbar.index = clamp(loadedHotbarSlot, 0, 8);
  }
  // 设置以本地全局配置为准（设置页自动保存，换世界不丢）；
  // 旧存档里的 settings 仅作为「本机从未保存过设置」时的兜底。
  // 移动端默认值收敛一处：首次进入（loadOptions fallback）与重置选项共用，防默认值漂移
  const mobileDefaults = () => ({
    renderDistance: isMobile ? 3 : 5,
    autoJump: isMobile,
    // 移动端默认横屏：宽屏 HUD 布局 + 尝试锁定横向（桌面默认关，设置里可切换）。
    // landscapeMode 走本地设置持久化（loadOptions 内部读取），不从存档 settings 取。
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
  // 画面效果预设：URL ?post=off|vanilla|vivid 覆盖（实验与截图用，不写入 localStorage）
  const postParam = qs.get('post');
  let urlPostFxOverride: PostFxPreset | null = null;
  if (isPostFxPreset(postParam)) urlPostFxOverride = postParam;
  // 水面升级跟随灵动视效档；?water=legacy 强制旧水面（对照用）
  const legacyWater = qs.get('water') === 'legacy';

  // v1.7 地形生成更新：世界类型 / 地形生成方式随世界创建页选择，并写入存档；
  // 旧档缺省「默认世界 + 经典高度场」，实验性密度开关只作为未指定时的默认值。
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
  const packedLighting = qs.get('lighting') !== 'float2';
  let activeTexturePackName = '经典（程序化）';
  let texturePackImportSeq = 0;
  let texturePackImportQueue = Promise.resolve();

  // ---- 实验性内容：我的世界 UI 还原（把原版 Java 版风格样式挂到 UI 根节点）----
  // 纯 CSS 主题切换：不改 HUD 的 DOM 逻辑，开关即时生效，导入设置后也会重新应用。
  const applyVanillaUI = (v: boolean) => {
    uiRoot.classList.toggle('vanilla-ui', v);
  };
  applyVanillaUI(settings.vanillaUI);

  // ---- 实验性内容：WASM 内核（默认关闭；?wasm=0 强制关闭，?wasm=force 强制安装）----
  // 必须在 DefaultGenerator 构造前完成自检与基准决策；失败自动回退纯 JS。
  // 参数优先级由 WasmRuntime 统一解析（0 > force > 实验性设置 > 自适应）。
  const wasm = new WasmRuntime({
    enabled: settings.experimental,
    wasmParam: qs.get('wasm'),
    onReady: (e) => events.emit('wasm:ready', e),
    onFallback: (e) => events.emit('wasm:fallback', e),
  });
  container.provide(TOKENS.Wasm, wasm);
  wasm.init();

  // ---- Rust 插件 V2（v1.6.3 实验性）----
  // 两种 WASM 载体（wasm:module 计算 + wasm:host 世界生成）随实验开关整组启用。
  // 编译层服务清单只 provide 一次（容器禁止重复注册）；插件载体由 PluginService 的实验门控，
  // 关闭时 unload（同 id 可再次注册），避免非实验模式下 enable 被拒。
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
      // 实验性特性：启用失败只告警、回滚注册，不阻断主程序，也不产生 unhandled rejection
      console.warn('[rust-v2] 实验插件同步失败，已回滚', e);
      if (rustV2Registered) unregisterRustV2();
    }
  };

  /** 设置页开关：立即生效；WASM 的噪声后端切换不需要重载，插件载体在下次启用插件时读取最新状态 */
  const setExperimental = (v: boolean) => {
    settings.experimental = v;
    persistOptions(settings);
    // off/force 优先级由运行时结合 wasmParam 统一解析，其余走自适应
    wasm.setEnabled(v);
    plugins.setExperimental(v);
    void syncRustV2(v);
    hud.toast(v ? '已进入实验性内容：WASM 内核已启用' : '实验性内容已关闭：回到纯 JS 内核');
  };

  // ---- 世界 ----
  const generator = new DefaultGenerator(seed, registry, {
    worldType,
    terrainMode,
    densityTerrain: terrainMode === 'density',
    planet: worldDescriptor,
  });
  const world = new World(registry, generator, events, extensions, worldDescriptor);
  const journey = new PlanetJourney(world.planet, saved?.journey);
  // 联机（v1.6.0-beta.3）经 TOKENS.World 取用世界实例：宿主侧挂 editHook 广播本机编辑，
  // 访客侧用 applyRemoteEdit 回放。核心本身不感知联机是否存在。
  container.provide(TOKENS.World, world);
  // 存档 v3 两阶段解析 · 阶段一：这里只暂存 palette + 索引，不解析方块名——
  // 插件方块要到下面 `plugins.enable` 之后才进 registry，现在解析必然全落空。
  if (saved) world.stageEdits(saved.palette, saved.edits);
  // 熔炉方块实体：实例在这里建，内容恢复推迟到 commitStagedEdits 之后（见下）。
  const smelting = new Smelting((x, y, z) => world.canonicalBlockKey(x, y, z));
  // 调试/基准开关：?mesher=main 强制同步路径，?greedy=0 关闭合并，?workers=N 覆盖 Worker 池大小
  // ?aa=off|msaa|ssaa 选抗锯齿档位（msaa 需重启上下文，故在 boot 开头解析）
  const workersParam = qs.get('workers');
  const genWorkersParam = qs.get('genWorkers');
  const maxChunksParam = qs.get('maxChunks');
  // 实验对照：?emerge=0 保留 v1.5.1 的独立 emissive 通道（默认并入不透明通道）
  const chunks = new ChunkManager(world, engine.scene, atlas, events, settings.renderDistance, {
    forceMainThread: qs.get('mesher') === 'main',
    greedy: qs.get('greedy') !== '0',
    mergeEmissive: qs.get('emerge') !== '0',
    packedLighting,
    mobile: isMobile,
    workers: workersParam != null ? Number(workersParam) : undefined,
    // 地形生成池：URL ?genWorkers=N 优先，其次看设置页 genThreads（0 = 不启用，主线程同步）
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
  });
  // 开发者设置：网格化线程（URL 调试参数优先，其次才看设置页）
  if (workersParam == null && qs.get('mesher') !== 'main') {
    if (settings.mesherThreads === 'main') chunks.setWorkerPoolSize(0);
    else if (settings.mesherThreads !== 'auto') chunks.setWorkerPoolSize(settings.mesherThreads);
  }
  if (!qs.has('greedy')) chunks.greedy = settings.greedy;
  const sky = new Sky(engine.scene, engine.camera, () => chunks.renderDistance, events, isMobile);
  if (saved) sky.dayTime = saved.dayTime ?? 0.32;
  // ---- 画（1.6.9）：纯逻辑仓库 + 单 draw call 渲染器 + 物品图标缓存 ----
  const paintings = new PaintingStore();
  if (saved?.paintings) {
    const dropped = paintings.restore(saved.paintings);
    if (dropped > 0) console.warn(`[painting] 存档里有 ${dropped} 条画记录损坏，已丢弃`);
  }
  const paintingRenderer = new PaintingRenderer({
    scene: engine.scene,
    store: paintings,
    world,
    daylight: () => sky.daylight,
  });
  const paintingIcons = new PaintingIcons(paintings);
  const entities = new EntityManager(world, engine.scene, events, seed, particles);
  const aiService = new AIService(world, events, undefined, seed);
  entities.setAIService(aiService);
  // 篮球复用实体系统的 spawn / raycast / despawn（disposeModel 自动释放 GPU 资源）
  registerBasketball(entities, buildBasketball);
  // 内置生物行为树：原有 4 种 + 内容更新新增 3 种
  aiService.registerType('pig', pigBehavior);
  aiService.registerType('sheep', sheepBehavior);
  aiService.registerType('zombie', zombieBehavior);
  aiService.registerType('skeleton', skeletonBehavior);
  aiService.registerType('creeper', creeperBehavior);
  aiService.registerType('spider', spiderBehavior);
  aiService.registerType('squid', squidBehavior);
  // 愿春风永续：蜜蜂访花行为树
  aiService.registerType('bee', beeBehavior);
  aiService.registerType('crab', crabBehavior);
  aiService.registerType('parrot', parrotBehavior);
  // 荒芜的大陆：秃鹫盘旋 / 蝎子夜行追击行为树
  aiService.registerType('vulture', vultureBehavior);
  aiService.registerType('scorpion', scorpionBehavior);
  // 大陆：雪豹伏击 / 金雕俯冲；麋鹿与野牛复用实体层的逃跑 / 反击。
  aiService.registerType('snow_leopard', snowLeopardBehavior);
  aiService.registerType('golden_eagle', goldenEagleBehavior);
  // 深邃之海：鱼类巡游行为树（速度取各自 NEW_MOBS 数值）
  aiService.registerType('cod', fishBehavior(NEW_MOBS.cod.speed));
  aiService.registerType('salmon', fishBehavior(NEW_MOBS.salmon.speed));
  aiService.registerType('tropical_fish', fishBehavior(NEW_MOBS.tropical_fish.speed));
  aiService.registerType('pufferfish', fishBehavior(NEW_MOBS.pufferfish.speed));
  // 1.6.3 村民与村庄：白天村界内走停、夜晚回村中心
  aiService.registerType('villager', villagerBehavior);
  // 1.6.3 流浪商人：只在到访落点附近徘徊
  aiService.registerType('trader', traderBehavior);

  // ---- 生存状态 ----
  const survival = new SurvivalState(events, registry, extensions);
  survival.mode = gameMode;
  if (saved?.survival) {
    survival.restore(saved.survival);
    survival.spawn = {
      ...survival.spawn,
      x: world.planet.wrapCoord(survival.spawn.x),
      z: world.planet.wrapCoord(survival.spawn.z),
    };
  }
  if (!saved) {
    if (gameMode === 'survival') {
      // 新手补给：2 个苹果垫饥饿，8 支火把用于洞穴照明
      survival.addItem('apple', 2);
      survival.addDrop('torch', 8);
      hotbar.slots = [{ kind: 'item', id: 'apple' }, ...creativeSlots.slice(0, 8).map(() => null)];
      hotbar.index = 0;
    } else {
      hotbar.slots = [...creativeSlots];
      hotbar.index = 0;
    }
  }

  // 可见掉落物：拾取回写生存背包；几何与材质由 DropManager 内部共享缓存
  const drops = new DropManager({
    scene: engine.scene,
    atlas,
    seed: world.generator.seed,
    world,
    particles,
    sound,
    onPickup: (name, count) => survival.addDrop(name, count),
  });

  const input = new Input(engine.renderer.domElement, isMobile);
  const player = new Player(
    world,
    engine.camera,
    input,
    registry,
    atlas,
    events,
    sound,
    particles,
    survival,
    hotbar,
    entities,
    engine.scene,
    isMobile,
  );
  player.dropManager = drops;
  player.paintings = paintings;
  // 弓箭投射物：复用实体射线判定，命中走 Entity.hurt；网格几何共享，命中即回收
  const arrows = new ArrowManager(engine.scene, atlas, world, entities, events, particles);
  player.arrowManager = arrows;
  player.extensions = extensions;
  const botany = new Botany(world, registry, seed, events, { isMobile });
  player.setBotany(botany);
  // 1.6.6 沙漠与绿洲：注入沙漠植物规则（夜开仙人掌夜间绽放 + 沙漠仙人掌丛化）
  for (const rule of DESERT_PLANT_RULES) botany.registerRule(rule);
  // 花粉 / 花瓣粒子：只读 Botany 的花卉标记 + 图集平均色，不参与生态逻辑
  const flowerParticles = new FlowerParticles({
    scene: engine.scene,
    capacity: isMobile ? 120 : 260,
    isMobile,
    probe: (x, z) => {
      const h = world.surfaceHeight(x, z);
      for (let dy = 0; dy <= 2; dy++) {
        const y = h + dy;
        const id = world.getBlock(x, y, z);
        if (!botany.isFlowerBlock(id)) continue;
        return { y, color: atlas.avgColor(registry.get(id).tiles.side) };
      }
      return null;
    },
  });
  // 沙 / 沙砾重力：破坏 / 放置 / 爆炸 / 落地的方块更新都走 triggerColumn
  const falling = new FallingSystem(world, registry, atlas, engine.scene, events);
  falling.onPlantDrop = (def, x, y, z) => player.collectDrops(def, x, y, z);
  player.setFalling(falling);
  // H09：落点在玩家/生物 AABB 内的沙块悬停等待，不实体化进实体
  falling.isBlocked = (x, y, z) => {
    if (boxIntersectsBlock(player.pos, player.width, player.height, x, y, z)) return true;
    return entities.entities.some((e) => boxIntersectsBlock(e.pos, e.width, e.height, x, y, z));
  };
  // 火焰系统（PR3）：火源引燃 + 真实蔓延 + 玩家/生物灼烧；火焰不写存档差分
  const fire = new FireSystem({
    world,
    registry,
    events,
    particles,
    hurtPlayer: (amount, cause) => survival.damage(amount, cause),
    getEntities: () => entities.entities,
    // 烹饪面板打开时玩家无法移动：此时豁免火焰灼伤，避免「不能动却挨打」
    isPlayerBusy: () => hud.campfireOpen,
  });
  // 火焰事件接线：引燃播噼啪声，0.15s 节流避免大面积蔓延时刷屏；
  // 熄灭暂无内置音效，保留订阅作为插件钩子（统计 / 环境反馈等）。
  let lastCrackleAt = 0;
  events.on('fire:ignite', () => {
    const now = performance.now();
    if (now - lastCrackleAt < 150) return;
    lastCrackleAt = now;
    sound.crackle();
  });
  events.on('fire:extinguish', () => {
    // 内置侧无音效；此订阅供插件观察火焰熄灭（如生态统计）。
  });
  // 雷暴闪光：低频轰鸣复用爆炸音色，叠一记高频裂帛
  events.on('weather:lightning', () => {
    sound.thunder();
  });
  // 头顶有实心方块视为有遮蔽：寒冷惩罚大幅衰减（靠近营火 / 进屋都能保暖）
  const isSheltered = (): boolean => {
    const p = player.pos;
    const by = Math.floor(p.y + 2);
    return by >= 0 && by < WORLD_HEIGHT && registry.get(world.getBlock(Math.floor(p.x), by, Math.floor(p.z))).solid;
  };
  const climateAtPlayer = () =>
    generator.columnInfo?.(Math.floor(player.pos.x), Math.floor(player.pos.z)) ?? {
      temperature: 0.5,
      humidity: 0.5,
    };
  // 极寒寒潮（1.6.1-alpha.1）：seed + 游戏日确定性派生，预警 → 极寒 → 消退 → 平静。
  // 不新增存档字段：回档后由已入档的 seed + dayCount 自然复现。
  const coldWave = new ColdWaveSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    events,
  });
  coldWave.enabled = settings.weather && settings.coldWave;
  /** 寒潮强度真源：总闸关闭时一律为 0，三处消费（温暖 / 冻伤 / 天候）共用 */
  const coldWaveIntensity = () => (coldWave.enabled ? coldWave.current.intensity : 0);
  // 热浪系统（热带风光）：镜像寒潮的确定性周期灾害，中暑节拍 / HUD 共用同一份强度
  const heatWave = new HeatWaveSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    events,
  });
  heatWave.enabled = settings.weather && settings.heatWave;
  const heatWaveIntensity = () => (heatWave.enabled ? heatWave.current.intensity : 0);
  // 沙尘暴系统（荒芜的大陆）：镜像寒潮 / 热浪的确定性周期灾害，干燥应激节拍 / HUD 共用同一份强度
  const WASTELAND_ARID_BIOMES: readonly string[] = ['wasteland', 'dead_forest', 'salt_flat'];
  const dustStorm = new DustStormSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    events,
  });
  dustStorm.enabled = settings.weather && settings.dustStorm;
  const dustStormIntensity = () => (dustStorm.enabled ? dustStorm.current.intensity : 0);

  // 地质活动（地脉苏醒）：地震 / 火山 / 海啸共用一份应力真源，镜像寒潮的确定性周期骨架。
  // 震中地带由 generator.biomeAt 注入，系统本身不 import 生成器内部实现。
  const geology = new GeologySystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    getFocus: () => ({ x: player.pos.x, z: player.pos.z }),
    classify: (x, z) => classifyZone(generator.biomeAt?.(x, z) ?? 'ocean'),
    // 读档只恢复阶段表现，不重发 start 事件 → 不重复排入地形破坏
    restoreFromSave: saved !== null,
    events,
  });
  geology.enabled = settings.weather && settings.geology;
  /** 分帧写入队列：灾害集中改写不会一次性拉爆脏区块 / Greedy 重网格 */
  const geoQueue = new GeoWriteQueue();
  /** 瞬时水面坐标：消退时写回 air（record=false），读档后不重放、不残留 */
  let geoTransient: GeoWrite[] = [];
  /** 主震伤害节拍：只在 playing 且总闸开启时累积 */
  let geoDamageAcc = 0;
  const geoMaterialId = (m: GeoWrite['material']): number | undefined =>
    m === 'air' ? AIR : registry.byNameGet(m)?.id;
  const applyGeoWrite = (w: GeoWrite): void => {
    // 关键守卫：未生成区块直接跳过。否则 world.setBlock → ensureChunk 会在主线程
    // 同步跑一遍完整地形生成，绕过 Worker 流式管线与背压，一帧内拉爆。
    const cx = Math.floor(w.x / 16);
    const cz = Math.floor(w.z / 16);
    if (!world.getChunk(cx, cz)?.generated) return;
    const id = geoMaterialId(w.material);
    if (id === undefined) return;
    world.setBlock(w.x, w.y, w.z, id, w.record);
  };
  /** 单次灾害事件总入队上限：三类改写共用，避免叠加突破预算 */
  const enqueueGeoWrites = (...groups: readonly GeoWrite[][]): void => {
    let left = GEO.maxWritesPerEvent;
    for (const group of groups) {
      if (left <= 0) break;
      geoQueue.enqueue(group.slice(0, left));
      left -= Math.min(group.length, left);
    }
  };

  // 温暖系统（PR5）：靠近热源积累温暖，提供轻量回血增益与视觉表现。
  // 热源判定在此集中：火 / 营火 / 灯笼 / 蜡烛，或燃烧中的熔炉（不写回 warmth.ts）。
  const warmth = new WarmthSystem({
    survival,
    isHeatAt: (x, y, z) => {
      const name = registry.get(world.getBlock(x, y, z)).name;
      return isHeatBlock(name) || name === 'lantern' || name === 'candle' || smelting.cell(x, y, z).burn > 0;
    },
    environmentPenalty: () =>
      environmentPenalty(
        weather.current.kind,
        seasonAt(sky.dayCount),
        sky.daylight,
        isSheltered(),
        settings.weather,
        coldWaveIntensity(),
      ) + altitudeColdPenalty(player.pos.y, isSheltered()),
  });
  // 天候系统（四季与天候内容更新）：确定性天气 + 统一变暗真源。
  // 当前快照写在 weather.current 上，方块光 / 实体光 / 寒冷 / 粒子共用同一份。
  const weather = new WeatherSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount, daylight: sky.daylight }),
    getFocus: () => player.pos,
    temperatureAt: (x, z) => generator.columnInfo?.(x, z)?.temperature ?? 0.5,
    blizzard: coldWaveIntensity,
    events,
  });
  // 寒冷系统：恶劣天气降低温暖；低温暖触发冻伤。护甲按 kind 过滤（见 armor.ts）。
  const cold = new ColdSystem({
    survival,
    observe: () => ({
      kind: weather.current.kind,
      season: seasonAt(sky.dayCount),
      daylight: sky.daylight,
      sheltered: isSheltered(),
      enabled: settings.weather,
      wave: coldWaveIntensity(),
      altitudePenalty: altitudeColdPenalty(player.pos.y, isSheltered()),
    }),
    hurt: (amount, cause, kind) => {
      survival.damage(amount, cause, false, kind);
    },
  });
  // 中暑系统（热带风光）：高温列正午暴晒积累热应激，树荫 / 水中缓解，热浪期加剧。
  const heat = new HeatSystem({
    survival,
    observe: () => ({
      temperature: climateAtPlayer().temperature,
      daylight: sky.daylight,
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(player.pos.x), Math.floor(player.pos.y + 1), Math.floor(player.pos.z)),
      ).liquid,
      enabled: settings.weather,
      wave: heatWaveIntensity(),
    }),
    hurt: (amount, cause, kind) => {
      survival.damage(amount, cause, false, kind);
    },
  });
  // 干燥应激系统（荒芜的大陆）：荒芜群系白日持续抽干水分（走 exhaustion 池），
  // 树荫 / 泡水缓解，沙尘暴期叠加。镜像中暑侧的观测口径。
  const aridity = new AriditySystem({
    survival,
    observe: () => ({
      arid: WASTELAND_ARID_BIOMES.includes(
        generator.biomeAt?.(Math.floor(player.pos.x), Math.floor(player.pos.z)) ?? '',
      ),
      daylight: sky.daylight,
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(player.pos.x), Math.floor(player.pos.y + 1), Math.floor(player.pos.z)),
      ).liquid,
      enabled: settings.weather,
      storm: dustStormIntensity(),
    }),
  });
  // 沙暴系统（沙漠与绿洲）：镜像沙尘暴的确定性周期灾害，沙漠热应激节拍 / HUD 共用同一份强度
  const sandStorm = new SandStormSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    events,
  });
  sandStorm.enabled = settings.weather && settings.sandStorm;
  const sandStormIntensity = () => (sandStorm.enabled ? sandStorm.current.intensity : 0);
  // 沙漠热应激系统（沙漠与绿洲）：沙漠群系白日暴晒持续抽干水分（走 exhaustion 池），
  // 树荫 / 泡水缓解，沙暴期叠加。镜像干燥 / 中暑侧的观测口径。
  const desertHeat = new DesertHeatSystem({
    survival,
    observe: () => ({
      desert: DESERT_BIOMES.includes(generator.biomeAt?.(Math.floor(player.pos.x), Math.floor(player.pos.z)) ?? ''),
      daylight: sky.daylight,
      sheltered: isSheltered(),
      inWater: registry.get(
        world.getBlock(Math.floor(player.pos.x), Math.floor(player.pos.y + 1), Math.floor(player.pos.z)),
      ).liquid,
      enabled: settings.weather,
      storm: sandStormIntensity(),
    }),
  });
  // 风场系统（愿春风永续）：方向 / 强度 / 阵风的唯一运行时真源。
  // 区块 shader、花粉粒子、生态规则都读同一份 current，避免「花往东摆、花粉往西飘」。
  const wind = new WindSystem({
    seed,
    getTime: () => ({ dayCount: sky.dayCount }),
    season: (day) => seasonAt(day),
  });
  botany.setWindProvider(() => wind.current);
  // 植物蓄能开花：以粒子反馈「这不是纯装饰」——能量越高，生态越活跃
  events.on('plant:bloom', ({ x, y, z, block }) => {
    const def = registry.get(block);
    const color = atlas.avgColor(def.tiles.side);
    particles.burst(x + 0.5, y + 0.7, z + 0.5, color, 10, 0.3, 1.4);
    particles.burst(x + 0.5, y + 0.8, z + 0.5, [1, 0.93, 0.55], 5, 0.22, 1.1);
    flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 5 : 8);
  });
  // 破坏花卉：花瓣按花色爆开；非花卉（草丛 / 树苗）不触发
  events.on('block:break', ({ x, y, z, block }) => {
    if (!botany.isFlowerBlock(block)) return;
    const color = atlas.avgColor(registry.get(block).tiles.side);
    flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 8 : 14);
  });
  // 授粉反馈：花朵处一小撮同色花粉 + 蜜蜂身边一点金色微光
  events.on('plant:pollinated', ({ x, y, z, block }) => {
    const color = atlas.avgColor(registry.get(block).tiles.side);
    flowerParticles.burstPetals(x + 0.5, y + 0.5, z + 0.5, color, 4);
    particles.burst(x + 0.5, y + 0.75, z + 0.5, [1, 0.95, 0.55], 4, 0.2, 1.2);
  });
  events.on('bee:pollinate', ({ x, y, z }) => {
    particles.burst(x + 0.5, y + 0.85, z + 0.5, [1, 0.85, 0.35], 3, 0.15, 0.8);
  });
  if (saved) {
    player.teleport(world.planet.wrapCoord(saved.player.x), saved.player.y, world.planet.wrapCoord(saved.player.z));
    player.yaw = saved.player.yaw;
    player.pitch = saved.player.pitch;
    player.fly = saved.player.fly && gameMode === 'creative';
    if (survival.health <= 0) {
      // 死亡状态下退出，回到游戏时先复活，避免 0 血继续游玩
      survival.health = MAX_HEALTH;
      survival.hunger = Math.max(survival.hunger, 10);
    }
    survival.dead = false;
  }
  /**
   * 画质档位应用：
   * - high/balanced/power：固定倍率，governor 不参与；
   * - auto + 开启动态分辨率：回到上限，由 governor 按帧耗时逐帧调；
   * - auto + 关闭动态分辨率：固定在 100%。
   */
  const applyQuality = (mode: QualityMode) => {
    const fixed = qualityScale(mode);
    if (fixed !== null) {
      engine.setQualityScale(fixed);
      return;
    }
    if (!settings.dynamicResolution) {
      qualityGovernor.reset();
      engine.setQualityScale(1);
      return;
    }
    qualityGovernor.configure({
      maxScale: 1,
      targetFps: settings.frameTarget === 'auto' ? 120 : settings.frameTarget,
      // 移动端 auto 档封顶 60：高刷屏上跑 120 只会把分辨率压得更低，得不偿失；
      // 用户显式选 120 时尊重设置，不强制封顶。
      maxTargetFps: isMobile && settings.frameTarget === 'auto' ? 60 : 240,
      stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
    });
    qualityGovernor.reset();
    engine.setQualityScale(qualityGovernor.scale);
  };

  engine.camera.fov = settings.fov;
  engine.camera.updateProjectionMatrix();
  input.sensitivity = settings.sensitivity;
  input.invertY = settings.invertY;
  sound.setVolume(settings.volume);
  chunks.setRenderDistance(settings.renderDistance);
  particles.enabled = settings.particles;
  flowerParticles.enabled = settings.particles;
  player.viewBob = settings.viewBob;
  player.autoJump = settings.autoJump;
  applyQuality(settings.quality);
  // URL ?post= 覆盖优先于持久化设置，但 URL 值本身不写入 localStorage
  postFx.setPreset(urlPostFxOverride ?? settings.postFx);
  chunks.setGenThreads(settings.genThreads);
  // 实验性玩法初始值（从 localStorage / 存档还原后立即推送到子系统）
  botany.setTickSpeed(settings.randomTickSpeed);
  sky.advanceTime = settings.doDaylightCycle;
  survival.keepInventory = settings.keepInventory;
  entities.allowSpawn = settings.doMobSpawning;
  sky.setCloudsEnabled(settings.showClouds);
  falling.enabled = settings.blockGravity;
  fire.enabled = settings.fireSpread;
  weather.enabled = settings.weather;
  coldWave.enabled = settings.weather && settings.coldWave;
  heatWave.enabled = settings.weather && settings.heatWave;
  dustStorm.enabled = settings.weather && settings.dustStorm;
  sandStorm.enabled = settings.weather && settings.sandStorm;
  geology.enabled = settings.weather && settings.geology;
  chunks.transparentSortEnabled = settings.sortTransparent;

  const tntList: PrimedTnt[] = [];
  const highlight = new BlockHighlight(engine.scene);
  // N3：单 Mesh 裂痕覆盖层，跟随准星目标方块
  const crackOverlay = new CrackOverlay(engine.scene);
  let mode: Mode = 'title';
  /** 摄影模式运行时（HUD 建好后实例化）；collectSave 需要它来保证不写入预览时刻 */
  let photo: PhotoMode | null = null;
  // 开发者设置「显示调试信息」：常显 F3 面板
  let debugOn = settings.debugOverlay;
  let dirtySave = false;
  /** 脏标记版本：保存期间产生的编辑不能被旧保存的回调清掉（异步 provider 竞态） */
  let dirtyVersion = 0;
  /** 保存序号：只允许最新一次保存清脏标记 */
  let saveSeq = 0;
  let lastSaveOkAt = 0;
  let lastSaveFailToastAt = 0;
  const markDirty = () => {
    dirtySave = true;
    dirtyVersion++;
  };
  let saveAcc = 0;
  let debugAcc = 0;
  let journeyAcc = 0;
  let wasUnderwater = false;
  // D4：HUD 生存条 / 挖掘裂纹降频；?perf=off 用 0 恢复每帧更新
  let hudStatsAcc = 0;
  let hudMiningAcc = 0;
  let lastMiningStage = -1;
  let lastCrackKey = '';
  const hudStatsInterval = perfProfile === 'off' ? 0 : 1 / 15;
  const hudMiningInterval = perfProfile === 'off' ? 0 : 1 / 20;
  let paletteReturn: 'game' | 'menu' = 'game';
  /** 合成界面的来源：关闭后回到菜单还是直接恢复游戏 */
  let craftingReturn: 'game' | 'menu' = 'game';
  /** 当前打开的营火「直接烤」界面；打开时不暂停游戏 */
  let campfireCtx: { x: number; y: number; z: number } | null = null;
  /** 新世界 / 导入存档触发 reload 时，禁止 beforeunload 用旧状态反写存档 */
  let suppressUnloadSave = false;

  const touch = isMobile ? new TouchControls(input, uiRoot, engine.renderer.domElement) : null;
  touch?.setVisible(false);
  if (touch) touch.lookScale = settings.touchSensitivity;
  /** 关键操作的轻触感反馈（仅移动端、不支持时静默跳过） */
  const buzz = (ms: number) => {
    if (!isMobile) return;
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* 忽略 */
    }
  };

  // ---- 存档逻辑 ----
  // 插件数据袋：核心不认识其中字段，只负责随世界存档读写
  const pluginBag = new PluginSaveBag(extensions);
  container.provide(TOKENS.PluginSaveBag, pluginBag);
  const collectPluginData = () => {
    const data = pluginBag.collect();
    return Object.keys(data).length > 0 ? data : undefined;
  };
  const collectSave = (): SaveData => {
    // 差分按方块名序列化（palette + 索引）；未解析的 mod 方块按原名一并写回，装回 mod 即恢复
    const { palette, entries } = world.serializeEdits();
    return {
      version: 3,
      seed,
      mode: survival.mode,
      worldType,
      terrainMode,
      generatorVersion: generatorVersion.id,
      palette,
      edits: entries,
      player: {
        x: world.planet.wrapCoord(player.pos.x),
        y: player.pos.y,
        z: world.planet.wrapCoord(player.pos.z),
        yaw: player.yaw,
        pitch: player.pitch,
        fly: player.fly,
      },
      survival: survival.serialize(),
      // 摄影模式的时刻是运行时预览：退出前若自动保存触发，写回进入前的原值
      dayTime: photo?.active && photo.savedDayTime !== null ? photo.savedDayTime : sky.dayTime,
      hotbar: [...hotbar.slots],
      slot: hotbar.index,
      settings: { ...settings },
      // sky.update 即使冻结 dayTime 也会推进 localTime；跨日时存档天数同样取进入前快照
      dayCount: photo?.active && photo.savedDayCount !== null ? photo.savedDayCount : sky.dayCount,
      playTime: world.playTime,
      world: world.planet.descriptor,
      journey: journey.serialize(),
      botany: botany.serializeEcology(),
      furnaces: { v: 1, cells: smelting.serialize() },
      paintings: paintings.serialize(),
      // 标题界面尚未进入世界，数据袋未 load：沿用已读入存档的插件数据，避免导出丢失
      plugins: mode === 'title' ? saved?.plugins : collectPluginData(),
      savedAt: Date.now(),
    };
  };
  const saveNow = () => {
    if (saveBlocked) return; // H01：旧档状态未知，写入即覆盖清档
    const data = collectSave();
    const seq = ++saveSeq;
    const version = dirtyVersion;
    provider
      .save(data)
      .then((bytes) => {
        // 仅当没有更新的保存、且快照之后没有新编辑时才清脏；
        // 否则异步 provider 的旧回调会吞掉新编辑的脏标记。
        // 过期保存的结果不能覆盖最新状态：仅最新一次保存才更新成功时间与事件
        if (seq !== saveSeq) return;
        if (version === dirtyVersion) dirtySave = false;
        lastSaveOkAt = Date.now();
        // H04：bytes 现在是 provider 返回的轻量度量（edits 条数），不再 stringify 全档
        events.emit('save:done', { bytes: typeof bytes === 'number' ? bytes : 0 });
      })
      .catch((e) => {
        // 保存失败时保留 dirty 标记，8 秒后重试；旧保存的失败不覆盖新保存结果
        if (seq === saveSeq) dirtySave = true;
        console.warn('存档失败', e);
        // H03：失败不能只打 console——玩家要有感知（30 秒节流，避免每个 autosave 周期刷屏）
        if (Date.now() - lastSaveFailToastAt > 30000) {
          lastSaveFailToastAt = Date.now();
          hud.toast('存档保存失败：可能是存储空间不足，建议先导出存档备份');
        }
      });
    saveAcc = 0;
  };

  /** 导入存档（文件 / CraftAPI 同路径）：校验 → 降级未注册熔炉材料 → 落盘 → 重载世界 */
  const applySaveData = async (data: SaveData) => {
    // 只做结构校验；材料合法性在这里可以直接校验——导入是运行时操作，注册表已完整
    const normalized = normalizeSave(data);
    if (!normalized) throw new Error('存档格式校验失败：缺少必要字段或字段类型错误');
    if (normalized.furnaces) {
      const warnings: string[] = [];
      sanitizeFurnaceSlots(normalized.furnaces, warnings);
      // 紧接着就 reload，提示要交给下一次启动展示
      if (warnings.length > 0) {
        console.warn('[save] 导入降级：', warnings);
        sessionStorage.setItem('mc-ts-save-warnings', JSON.stringify(warnings));
      }
    }
    await provider.save(normalized);
    // 导入成功后禁止卸载保存，否则 reload 会把当前状态覆盖到刚导入的存档上
    suppressUnloadSave = true;
    location.reload();
  };

  // ---- TNT ----
  const igniteTnt = (x: number, y: number, z: number, playSound: boolean) => {
    const def = registry.get(world.getBlock(x, y, z));
    if (def.name !== 'tnt') return;
    world.setBlock(x, y, z, AIR);
    if (playSound) sound.fuse();
    events.emit('block:ignite', { x, y, z });
    markDirty();
  };
  events.on('block:ignite', ({ x, y, z }) => {
    tntList.push(new PrimedTnt(world, atlas, registry, engine.scene, x, y, z, explode));
  });

  function explode(cx: number, cy: number, cz: number, r: number) {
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
    // M04：批量写入爆炸破坏的方块，光照在末尾统一排空（deferred flush），
    // 避免球形区域内相邻格的光照回收重复触发完整 BFS。
    world.setBlocks(destroyed.map(([x, y, z]) => [x, y, z, AIR] as [number, number, number, BlockId]));
    for (const [x, y, z, id] of destroyed) {
      if (registry.get(id).name === 'tnt') {
        events.emit('block:ignite', { x, y, z });
      } else {
        events.emit('block:break', { x, y, z, block: id });
      }
      // 爆炸也是一次方块更新：上方失支撑的沙类 / 植物随之处理
      falling.triggerColumn(x, y + 1, z);
    }
    particles.burst(cx, cy, cz, [1, 0.72, 0.3], isMobile ? 55 : 90, r * 0.45, 9);
    particles.burst(cx, cy, cz, [0.45, 0.42, 0.4], isMobile ? 40 : 60, r * 0.5, 7);
    sound.explosion();
    hud.flash();
    const blastCenter = new THREE.Vector3(cx, cy, cz);

    // M13: 视线检查辅助函数——从爆炸中心向目标发射射线，若被实体方块阻挡则返回 false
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

  // ---- HUD ----
  const stackBlock = (s: Stack | null): BlockId => (s && s.kind === 'block' ? (s.id as BlockId) : AIR);
  const selectSlot = (i: number) => {
    hotbar.index = ((i % 9) + 9) % 9;
    events.emit('hotbar:select', { index: hotbar.index, block: stackBlock(hotbar.slots[hotbar.index]) });
    sound.click(700);
    markDirty();
  };

  /**
   * 合成背包宿主：把 SurvivalState 的背包（'b:<id>' / 'i:<name>' 键）
   * 与合成核心的材料标识（方块名 / 'item:xxx'）互相转换。
   *
   * UI 只认材料标识，生存状态只认背包键，转换全部收在这里。
   */
  const craftingHost: CraftingHost = {
    getMaterials(): CraftingMaterial[] {
      const out: CraftingMaterial[] = [];
      for (const [key, count] of survival.inventory) {
        if (count <= 0) continue;
        const material = inventoryKeyToMaterial(key, registry);
        if (!material) continue;
        out.push({ material, count });
      }
      return out;
    },
    take(material: MaterialId): boolean {
      const stack = materialToStack(material, registry);
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      if (survival.countKey(key) <= 0) return false;
      survival.consume(stack, 1);
      return true;
    },
    giveBack(material: MaterialId): void {
      const stack = materialToStack(material, registry);
      if (!stack) return;
      if (stack.kind === 'block') survival.addBlock(stack.id, 1);
      else survival.addItem(stack.id, 1);
    },
    produce(material: MaterialId, count: number): boolean {
      const stack = materialToStack(material, registry);
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      // 与 SurvivalState.addKey 的堆叠上限（999）一致：超限会导致部分产物被截断，
      // 交易场景下就变成「扣了 give 没拿到 get」，因此拒收并回滚
      if (survival.countKey(key) + count > 999) return false;
      if (stack.kind === 'block') survival.addBlock(stack.id, count);
      else survival.addItem(stack.id, count);
      return true;
    },
    onCrafted(recipe, result) {
      events.emit('crafting:crafted', { recipe: recipe.id, result: result.material, count: result.count });
      sound.click(880);
      hud.toast(`合成成功：${recipe.label} ×${result.count}`);
    },
    onClose() {
      closeCrafting();
    },
    sortMaterials(): void {
      survival.sortInventory();
    },
  };

  const hud = new HUD({
    uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    generatorVersionText,
    craftingHost,
    onCampfireClose: () => closeCampfire(),
    onStart: (cont, chosen, descriptor) => {
      if (cont) {
        void startGame(true);
        return;
      } // 继续游戏保留存档模式
      if (
        descriptor &&
        (descriptor.type !== world.planet.kind ||
          (descriptor.type === 'planet' && descriptor.size !== world.planet.sizeBlocks))
      ) {
        void newWorld(seed, chosen, descriptor);
        return;
      }
      // 标题页选的模式必须真正写回状态机，否则选「创造」仍会进入生存
      survival.mode = chosen;
      gameMode = chosen;
      if (chosen === 'survival') {
        // boot 已发过补给，避免重复进入标题再开局时叠加成 4 个苹果
        if (survival.countKey('i:apple') === 0) survival.addItem('apple', 2);
        if (survival.countKey(`b:${idOf('torch')}`) === 0) survival.addDrop('torch', 8);
        hotbar.slots = [{ kind: 'item', id: 'apple' }, ...Array.from({ length: 8 }, () => null)];
      } else {
        hotbar.slots = [...creativeSlots];
      }
      hotbar.index = 0;
      player.setHeldStack(hotbar.slots[0]);
      syncUseMode();
      void startGame(false);
    },
    onNewWorld: (s, m, worldType, terrainMode) => void newWorld(s, m, worldType, terrainMode),
    onResume: () => resumeGame(),
    onQuitToTitle: () => quitToTitle(),
    onSlot: (i) => {
      if (mode === 'playing') selectSlot(i);
    },
    onAssign: (id) => {
      events.emit('hotbar:select', { index: hotbar.index, block: id });
      markDirty();
    },
    onSoundToggle: () => {
      settings.sound = !settings.sound;
      sound.setEnabled(settings.sound);
      hud.setSound(settings.sound);
      if (settings.sound) sound.click(880);
      persistOptions(settings);
      markDirty();
    },
    onCamera: () => {
      if (mode === 'playing') cycleCamera();
    },
    onFly: () => {
      if (mode !== 'playing') return;
      if (!player.toggleFly()) {
        hud.toast('生存模式不能飞行，切换到创造模式即可');
        return;
      }
      hud.setFlyActive(player.fly);
      hud.toast(player.fly ? '飞行模式：空格上升 / Shift下降' : '行走模式');
    },
    onMenu: () => {
      if (mode === 'playing') openMenu();
      else if (mode === 'paused') resumeGame();
    },
    onRenderDistance: (v) => {
      settings.renderDistance = v;
      chunks.setRenderDistance(v);
      persistOptions(settings);
      markDirty();
    },
    onSensitivity: (v) => {
      settings.sensitivity = v;
      input.sensitivity = v;
      persistOptions(settings);
      markDirty();
    },
    onFov: (v) => {
      settings.fov = v;
      engine.camera.fov = v;
      engine.camera.updateProjectionMatrix();
      persistOptions(settings);
      markDirty();
    },
    onVolume: (v) => {
      settings.volume = v;
      sound.setVolume(v);
      persistOptions(settings);
      markDirty();
    },
    onInvertY: (v) => {
      settings.invertY = v;
      input.invertY = v;
      persistOptions(settings);
      markDirty();
    },
    onQuality: (v) => {
      settings.quality = v;
      applyQuality(v);
      persistOptions(settings);
      markDirty();
    },
    onPostFx: (v: PostFxPreset) => {
      settings.postFx = v;
      postFx.setPreset(v);
      persistOptions(settings);
      markDirty();
    },
    onDynamicResolution: (v) => {
      settings.dynamicResolution = v;
      applyQuality(settings.quality);
      persistOptions(settings);
      markDirty();
    },
    onFrameTarget: (v) => {
      settings.frameTarget = v;
      qualityGovernor.configure({
        targetFps: v === 'auto' ? 120 : v,
        maxTargetFps: isMobile && v === 'auto' ? 60 : 240,
      });
      persistOptions(settings);
      markDirty();
    },
    onGenThreads: (v) => {
      settings.genThreads = v;
      chunks.setGenThreads(v);
      persistOptions(settings);
      markDirty();
    },
    onParticles: (v) => {
      settings.particles = v;
      particles.enabled = v;
      persistOptions(settings);
      markDirty();
    },
    onViewBob: (v) => {
      settings.viewBob = v;
      player.viewBob = v;
      persistOptions(settings);
      markDirty();
    },
    onAutoJump: (v) => {
      settings.autoJump = v;
      player.autoJump = v;
      persistOptions(settings);
      markDirty();
    },
    onTouchSensitivity: (v) => {
      settings.touchSensitivity = v;
      if (touch) touch.lookScale = v;
      persistOptions(settings);
      markDirty();
    },
    onDebugOverlay: (v) => {
      settings.debugOverlay = v;
      debugOn = v;
      if (!v) hud.setDebug(null);
      persistOptions(settings);
      markDirty();
    },
    onGreedy: (v) => {
      settings.greedy = v;
      chunks.greedy = v;
      persistOptions(settings);
      markDirty();
    },
    onMesherThreads: (v) => {
      settings.mesherThreads = v;
      applyMesherThreads(v);
      hud.toast(v === 'main' ? '网格化已切到主线程（对照基准会变慢）' : '网格化线程已调整');
      persistOptions(settings);
      markDirty();
    },
    onAutosaveInterval: (v) => {
      settings.autosaveInterval = v;
      saveAcc = 0;
      persistOptions(settings);
      markDirty();
    },
    onExperimental: (v) => setExperimental(v),
    onDensityTerrain: (v) => {
      settings.densityTerrain = v;
      persistOptions(settings);
      hud.toast(v ? '3D 密度场地形：之后生成的区块将带岩檐与悬挑' : '3D 密度场地形：之后生成的区块恢复高度场地形');
      markDirty();
    },
    onTexturePackImport: (files) => {
      const seq = ++texturePackImportSeq;
      const run = async () => {
        if (seq !== texturePackImportSeq) return;
        const res = await loadTexturePackInto(atlas, files, {
          concurrency: isMobile ? 2 : 4,
          shouldApply: () => seq === texturePackImportSeq,
        });
        if (seq !== texturePackImportSeq || res.superseded) return;
        if (res.applied.length > 0) {
          activeTexturePackName = `导入：${res.source}`;
          hud.setTexturePackStatus(`当前材质包：${res.source}（${res.applied.length} 张纹理）`);
          hud.rebuildPalette();
          hud.toast(
            `材质包已导入：${res.applied.length} 张${res.missed.length ? `，${res.missed.length} 项未匹配` : ''}`,
          );
        } else {
          hud.toast(`材质包未应用任何纹理${res.missed.length ? `（${res.missed.length} 项未匹配）` : ''}`);
        }
        if (res.errors.length > 0) hud.setTexturePackStatus(`材质包错误：${res.errors[0]}`);
      };
      texturePackImportQueue = texturePackImportQueue.then(run, run);
    },
    // ---- 实验性玩法：即时生效 + 反馈 + 持久化 ----
    onRandomTickSpeed: (v: RandomTickSpeed) => {
      settings.randomTickSpeed = v;
      botany.setTickSpeed(v);
      hud.toast(`随机刻速度：${['暂停生长', '慢', '标准', '快'][v]}`);
      persistOptions(settings);
      markDirty();
    },
    onDaylightCycle: (v) => {
      settings.doDaylightCycle = v;
      sky.advanceTime = v;
      hud.toast(v ? '昼夜循环已开启：时间继续流动' : '昼夜循环已冻结：太阳定格当前时刻');
      persistOptions(settings);
      markDirty();
    },
    onKeepInventory: (v) => {
      settings.keepInventory = v;
      survival.keepInventory = v;
      hud.toast(v ? '死亡保留物品：开启' : '死亡保留物品：关闭（死亡将清空背包）');
      persistOptions(settings);
      markDirty();
    },
    onMobSpawning: (v) => {
      settings.doMobSpawning = v;
      entities.allowSpawn = v;
      hud.toast(v ? '生物生成：开启' : '生物生成：关闭（现有生物将逐渐消散）');
      persistOptions(settings);
      markDirty();
    },
    onShowClouds: (v) => {
      settings.showClouds = v;
      sky.setCloudsEnabled(v);
      hud.toast(v ? '体素云层：开启' : '体素云层：关闭（省电）');
      persistOptions(settings);
      markDirty();
    },
    onBlockGravity: (v) => {
      settings.blockGravity = v;
      falling.enabled = v;
      hud.toast(v ? '方块重力：开启' : '方块重力：关闭（悬空方块保持原位）');
      persistOptions(settings);
      markDirty();
    },
    onRequireCorrectTool: (v) => {
      // 工具插件每次挖掘实时读 loadOptions()，无需再往子系统推送
      settings.requireCorrectTool = v;
      hud.toast(v ? '工具要求：必须用正确工具才掉落' : '工具要求：任意工具均可掉落');
      persistOptions(settings);
      markDirty();
    },
    onFireSpread: (v) => {
      settings.fireSpread = v;
      fire.enabled = v;
      hud.toast(v ? '火焰蔓延：开启' : '火焰蔓延：关闭（已有火焰将自然燃尽）');
      persistOptions(settings);
      markDirty();
    },
    onWeather: (v) => {
      settings.weather = v;
      weather.enabled = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      heatWave.enabled = settings.weather && settings.heatWave;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      geology.enabled = settings.weather && settings.geology;
      hud.toast(v ? '天气与季节：开启' : '天气与季节：关闭（天气将转晴，寒潮一并停止）');
      persistOptions(settings);
      markDirty();
    },
    onColdWave: (v) => {
      settings.coldWave = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      hud.toast(v ? '极寒寒潮：开启' : '极寒寒潮：关闭（寒潮将平息）');
      persistOptions(settings);
      markDirty();
    },
    onVillageContent: (v) => {
      settings.villageContent = v;
      entities.villageEnabled = v;
      hud.toast(v ? '村庄与村民：开启' : '村庄与村民：关闭（村民与商人将不再出现）');
      persistOptions(settings);
      markDirty();
    },
    onHeatWave: (v) => {
      settings.heatWave = v;
      heatWave.enabled = settings.weather && settings.heatWave;
      hud.toast(v ? '热浪：开启' : '热浪：关闭（热浪将平息）');
      persistOptions(settings);
      markDirty();
    },
    onDustStorm: (v) => {
      settings.dustStorm = v;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      hud.toast(v ? '沙尘暴：开启' : '沙尘暴：关闭（沙尘将平息）');
      persistOptions(settings);
      markDirty();
    },
    onSandStorm: (v) => {
      settings.sandStorm = v;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      hud.toast(v ? '沙暴：开启' : '沙暴：关闭（沙暴将平息）');
      persistOptions(settings);
      markDirty();
    },
    onGeology: (v) => {
      settings.geology = v;
      geology.enabled = settings.weather && settings.geology;
      hud.toast(v ? '地质活动：开启' : '地质活动：关闭（已落盘地形不回滚）');
      persistOptions(settings);
      markDirty();
    },
    onSortTransparent: (v) => {
      settings.sortTransparent = v;
      chunks.transparentSortEnabled = v;
      hud.toast(v ? '透明排序：开启' : '透明排序：关闭（玻璃/水可能穿帮）');
      persistOptions(settings);
      markDirty();
    },
    onJei: (v) => {
      settings.jei = v;
      if (!v) closeJei();
      hud.toast(v ? 'JEI 物品管理器：开启（按 J 打开）' : 'JEI 物品管理器：关闭');
      persistOptions(settings);
      markDirty();
    },
    onVanillaUI: (v) => {
      settings.vanillaUI = v;
      applyVanillaUI(v);
      persistOptions(settings);
      hud.toast(v ? '我的世界 UI 还原：已切换为原版 Java 版风格' : '我的世界 UI 还原：已关闭，恢复默认界面');
      markDirty();
    },
    onLandscapeMode: (v) => {
      settings.landscapeMode = v;
      applyLandscapeMode(v, true);
      persistOptions(settings);
      hud.toast(v ? '横屏模式：已开启（将尝试锁定横向）' : '横屏模式：已关闭');
      markDirty();
    },
    onExportOptions: () => JSON.stringify(settings, null, 2),
    onCopyOptions: (json) => {
      void copyText(json);
    },
    onImportOptions: (json) => importOptions(json),
    onResetOptions: () => {
      // 重置必须与首次进入的默认值一致：移动端渲染距离更近、默认开自动跳跃、默认横屏
      Object.assign(settings, normalizeOptions({}, mobileDefaults()));
      applyAllSettings();
      persistOptions(settings);
      hud.syncOptions(settings);
      markDirty();
    },
    onOptionsOpen: (from) => openOptions(from),
    onOptionsClose: () => closeOptions(),
    getOptions: () => settings,
    onPaletteOpen: (from) => openPalette(from),
    onPaletteClose: () => closePalette(),
    onCraftOpen: (from) => openCrafting(from),
    onRespawn: () => respawn(),
    onModeToggle: () => toggleGameMode(),
    onExportSave: () => {
      downloadSave(collectSave());
      hud.toast('存档已导出为 .json 文件');
    },
    onImportSave: () => {
      void pickSaveFile().then(
        (data) => {
          if (!data) return;
          void applySaveData(data);
        },
        (e) => {
          hud.toast(`导入失败：${e instanceof Error ? e.message : '文件无法读取'}`);
        },
      );
    },
    getBindings: () => {
      const b = input.getBindings();
      return ACTION_KEYS.map((a) => ({ action: a, label: ACTION_LABELS[a], keyLabel: codeLabel(b[a]) }));
    },
    onRebind: (action, code) => {
      input.setBinding(action as Parameters<typeof input.setBinding>[0], code);
    },
    onResetBindings: () => input.resetBindings(),
    isSurvival: () => survival.isSurvival,
    getCount: (s) => survival.countStack(s),
    // 画的图标按像素实时绘制（带版本缓存）；背包里的画也要列进方块库，否则取不回快捷栏
    itemIconUrl: (name) => paintingIcons.url(name, 48),
    extraItems: () => {
      const out: string[] = [];
      for (const [key, count] of survival.inventory) {
        if (count > 0 && key.startsWith('i:painting:')) out.push(key.slice(2));
      }
      return out;
    },
  });

  // ---- 地质活动：事件 → 分帧改写队列 / 表现 ----
  // 持久破坏 record=true 写进 edits 差分；波前水面 record=false，消退时再写回 air。
  // 用 world.surfaceHeight 而非 generator.surfaceHeight：前者会考虑 edits 差分与玩家搭建的平台，
  // 否则灾害裂缝会挖在「自然地形高度」上，对已被玩家改造过的地表错位。
  const geoSurfaceAt = (x: number, z: number) => world.surfaceHeight(x, z);
  events.on('geo:quake:warning', ({ epicenter, magnitude }) => {
    sound.thunder();
    particles.burst(
      epicenter.x,
      geoSurfaceAt(epicenter.x, epicenter.z) + 2,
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
      geoSurfaceAt(center.x, center.z) + 2,
      center.z,
      [1, 0.42, 0.12],
      isMobile ? 10 : 20,
      2.5,
      2.2,
      2.2,
    );
    hud.toast('火山苏醒 · 远离火山口');
  });
  events.on('geo:quake:start', ({ epicenter, intensity, kind }) => {
    const quake = quakeWrites(seed ^ 0x51f3, epicenter, intensity, geoSurfaceAt);
    if (kind === 'eruption') {
      const eruption = eruptionWrites(seed ^ 0x7a2c, epicenter, intensity, geoSurfaceAt);
      enqueueGeoWrites(quake, eruption);
    } else if (kind === 'tsunami') {
      const { persistent, transient } = tsunamiWrites(seed ^ 0x3d91, epicenter, 1, intensity, geoSurfaceAt);
      enqueueGeoWrites(quake, persistent, transient);
      // 只记录真正入队的波前条目，消退时精确写回 air
      geoTransient = transient.slice(0, Math.max(0, GEO.maxWritesPerEvent - quake.length - persistent.length));
    } else {
      enqueueGeoWrites(quake);
    }
    particles.burst(
      epicenter.x,
      geoSurfaceAt(epicenter.x, epicenter.z) + 1,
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
      geoSurfaceAt(front.x, front.z) + 2,
      front.z,
      [0.6, 0.78, 0.9],
      isMobile ? 14 : Math.round(28 * intensity),
      6,
      2.6,
      1.8,
    );
  });
  events.on('geo:quake:end', () => {
    if (geoTransient.length > 0) {
      geoQueue.enqueue(clearTransientWrites(geoTransient));
      geoTransient = [];
    }
    geoDamageAcc = 0;
  });

  // 极寒寒潮：预警 / 来袭 / 消退给明确文字反馈；插件也能通过 ctx.events 订阅这三个事件
  events.on('cold:wave:warning', () => hud.toast('极寒预警：寒潮即将来袭，备好燃料与遮蔽'));
  events.on('cold:wave:start', () => hud.toast('极寒来袭：温暖流失加剧，靠近热源或进入室内！'));
  events.on('cold:wave:end', () => hud.toast('寒潮消退，气温回升'));

  // ---- 摄影模式：接管相机 / 覆盖层 / 同帧导出；世界系统继续跑，玩家单独冻结 ----
  photo = new PhotoMode({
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

  // 按键捕获阶段优先于 Input：重绑定面板等待按键时消费该事件，避免触发游戏动作
  addEventListener(
    'keydown',
    (e) => {
      if (hud.keybindOpen && hud.captureKey(e.code)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  hud.setSound(settings.sound);
  hud.setTexturePackStatus(`当前材质包：${activeTexturePackName}`);
  hud.refreshTitleButtons(!!saved, saved?.mode);
  hud.setFlyActive(player.fly);

  /** 开发者设置：网格化线程（auto = 按核数推断，main = 主线程同步） */
  const applyMesherThreads = (v: MesherThreads) => {
    if (v === 'auto') chunks.setWorkerPoolSize(chunks.recommendedPoolSize());
    else if (v === 'main') chunks.setWorkerPoolSize(0);
    else chunks.setWorkerPoolSize(v);
  };

  // ---- 实验性内容：横屏模式 ----
  let landscapeActive = false;
  /** 尝试锁定横屏；成功返回 true。桌面浏览器 / iOS 常拒绝，返回 false 走「旋转设备」提示兜底 */
  const lockLandscape = async (): Promise<boolean> => {
    try {
      const so = screen.orientation as (ScreenOrientation & { lock?: (o: 'landscape') => Promise<void> }) | undefined;
      if (so && typeof so.lock === 'function') {
        await so.lock('landscape');
        return true;
      }
      // 退路：先请求全屏再锁定（iOS PWA / 部分 Android 浏览器需要）
      const root = document.documentElement;
      if (root.requestFullscreen && !document.fullscreenElement) {
        await root.requestFullscreen();
        if (so && typeof so.lock === 'function') {
          await so.lock('landscape');
          return true;
        }
      }
    } catch {
      /* 不支持或被用户拒绝：交给旋转提示兜底 */
    }
    return false;
  };
  /** 是否需要提示旋转：只由开关与设备类型决定；portrait 判定交给 HUD 统一处理，
   *  以免锁定成功后陈旧的 lockOk 使转回竖屏时提示不再出现。 */
  const needRotateHint = () => landscapeActive && isMobile;
  const applyLandscapeMode = (v: boolean, fromGesture = false) => {
    landscapeActive = v;
    // body 供全局，hud-root 驱动 HUD 内部宽屏布局重排
    document.body.classList.toggle('landscape-mode', v);
    hud.setLandscape(v, needRotateHint());
    if (v) {
      if (fromGesture) {
        void lockLandscape().then(() => hud.refreshRotateHint(landscapeActive, needRotateHint()));
      } else {
        // 启动 / 导入 / 重置：非用户手势，锁定几乎必失败，直接进入提示兜底
        hud.refreshRotateHint(landscapeActive, needRotateHint());
      }
    } else {
      try {
        (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
      } catch {
        /* 忽略 */
      }
    }
  };
  // 方向 / 尺寸变化时重算提示（引擎已各自监听 resize 处理画布，这里只管 UI 提示）
  addEventListener('orientationchange', () =>
    window.setTimeout(() => hud.refreshRotateHint(landscapeActive, needRotateHint()), 160),
  );
  addEventListener('resize', () => hud.refreshRotateHint(landscapeActive, needRotateHint()));
  applyLandscapeMode(settings.landscapeMode, false);

  /** 导出面板用：写进剪贴板，失败时提示手动复制 */
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      hud.toast('设置 JSON 已复制到剪贴板');
    } catch {
      hud.toast('复制失败：请手动全选文本框内容复制');
    }
  };

  /** 导入面板用：只接受设置里已知的键，逐字段钳制后整体生效；返回生效字段数 */
  const importOptions = (json: string): number => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      hud.toast('导入失败：不是有效的 JSON');
      return 0;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      hud.toast('导入失败：设置 JSON 应该是对象');
      return 0;
    }
    const src = parsed as Record<string, unknown>;
    const filtered: Record<string, unknown> = {};
    for (const key of Object.keys(settings)) {
      if (key in src) filtered[key] = src[key];
    }
    const keys = Object.keys(filtered);
    if (keys.length === 0) {
      hud.toast('导入失败：JSON 里没有可识别的设置项');
      return 0;
    }
    Object.assign(settings, normalizeOptions(filtered as Partial<Options>, settings));
    applyAllSettings();
    persistOptions(settings);
    hud.syncOptions(settings);
    hud.showOptionsIO(false);
    hud.toast(`已导入 ${keys.length} 项设置`);
    markDirty();
    return keys.length;
  };

  /** 把设置一次性推到各子系统（启动与「重置全部设置」共用） */
  const applyAllSettings = () => {
    sound.setEnabled(settings.sound);
    sound.setVolume(settings.volume);
    input.sensitivity = settings.sensitivity;
    input.invertY = settings.invertY;
    chunks.setRenderDistance(settings.renderDistance);
    engine.camera.fov = settings.fov;
    engine.camera.updateProjectionMatrix();
    hud.setSound(settings.sound);
    particles.enabled = settings.particles;
    flowerParticles.enabled = settings.particles;
    player.viewBob = settings.viewBob;
    player.autoJump = settings.autoJump;
    if (touch) touch.lookScale = settings.touchSensitivity;
    applyQuality(settings.quality);
    postFx.setPreset(urlPostFxOverride ?? settings.postFx);
    debugOn = settings.debugOverlay;
    if (!debugOn) hud.setDebug(null);
    chunks.greedy = settings.greedy;
    applyMesherThreads(settings.mesherThreads);
    // 地形生成池同理：重置 / 导入后必须重新下发，否则要手动再改一次才生效
    chunks.setGenThreads(settings.genThreads);
    // 实验性内容：导入 / 重置也必须推到 WASM 内核与插件载体（优先级由运行时解析）
    wasm.setEnabled(settings.experimental);
    plugins.setExperimental(settings.experimental);
    void syncRustV2(settings.experimental);
    applyLandscapeMode(settings.landscapeMode, false);
    // 实验性玩法：启动 / 重置 / 导入时统一推送到各子系统
    botany.setTickSpeed(settings.randomTickSpeed);
    sky.advanceTime = settings.doDaylightCycle;
    survival.keepInventory = settings.keepInventory;
    entities.allowSpawn = settings.doMobSpawning;
    sky.setCloudsEnabled(settings.showClouds);
    falling.enabled = settings.blockGravity;
    fire.enabled = settings.fireSpread;
    weather.enabled = settings.weather;
    coldWave.enabled = settings.weather && settings.coldWave;
    entities.villageEnabled = settings.villageContent;
    heatWave.enabled = settings.weather && settings.heatWave;
    dustStorm.enabled = settings.weather && settings.dustStorm;
    sandStorm.enabled = settings.weather && settings.sandStorm;
    geology.enabled = settings.weather && settings.geology;
    chunks.transparentSortEnabled = settings.sortTransparent;
    applyVanillaUI(settings.vanillaUI);
  };

  // 空手右键工作台方块 → 打开合成界面
  events.on('crafting:open', () => openCrafting('game'));
  // ---- 熔炉烧炼界面：右键熔炉打开，暂停态与合成界面同款 ----
  let furnaceTarget: { x: number; y: number; z: number } | null = null;
  let furnaceReturn: 'game' | 'menu' = 'game';
  const furnacePanel = new FurnacePanel(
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

  function openFurnace(p: { x: number; y: number; z: number }) {
    if (!survival.isSurvival) return;
    furnaceReturn = 'game';
    furnaceTarget = p;
    pauseForPanel();
    hud.showMenu(false);
    furnacePanel.show();
    markDirty();
  }

  function closeFurnace() {
    furnacePanel.hide();
    const target = furnaceTarget;
    furnaceTarget = null;
    if (target) markDirty(); // 关界面时槽位变动落盘
    if (furnaceReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  events.on('furnace:open', (p) => openFurnace(p));

  // ---- 绘画台：右键打开画板，暂停态与熔炉 / 交易面板同款 ----
  const paintingPanel = new PaintingTablePanel({
    commit: (id, pixels) => {
      if (!paintings.setPixels(id, pixels)) return false;
      paintingRenderer.sync();
      events.emit('painting:commit', { id });
      markDirty();
      return true;
    },
    onClose: () => closePaintingTable(),
  });
  uiRoot.appendChild(paintingPanel.root);

  /**
   * 打开画板：手持的画优先（改画）；否则消耗一张画布新建一幅空白画并直接入包。
   * 画在提交前一直留在仓库里（未挂墙），关闭界面 / 刷新都不会丢。
   */
  function openPaintingTable() {
    if (!survival.isSurvival) return;
    const stack = player.selectedStack();
    let id = stack && stack.kind === 'item' ? paintingIdOf(stack.id as string) : null;
    if (id !== null && !paintings.has(id)) id = null;
    if (id === null) {
      if (survival.countKey('i:canvas') <= 0) {
        hud.toast('需要画布（3 个白色羊毛 + 2 根木棍），或手持一幅画来修改');
        return;
      }
      if (!survival.consume({ kind: 'item', id: 'canvas' }, 1)) return;
      const created = paintings.create();
      if (!created) {
        survival.addItem('canvas', 1); // 画已满：画布还给玩家，不能白吃
        hud.toast('画的数量已达上限（255 幅）');
        return;
      }
      id = created.id;
      survival.addItem(paintingItemName(id), 1);
    }
    pauseForPanel();
    hud.showMenu(false);
    paintingPanel.show(id, paintings.get(id)!.pixels, `画 #${id}`);
    markDirty();
  }

  function closePaintingTable() {
    paintingPanel.hide();
    hud.updateHotbar();
    resumeGame();
    markDirty();
  }

  events.on('painting:open', () => openPaintingTable());

  // 画的支撑方块被破坏（挖掘 / 爆炸统一走 block:break）→ 画从墙上掉下来
  events.on('block:break', ({ x, y, z }) => {
    const hanging = paintings.onSupport(x, y, z);
    if (hanging.length === 0) return;
    for (const p of hanging) {
      const place = p.place;
      if (!place || !paintings.unplace(p.id)) continue;
      if (survival.isSurvival) {
        drops.spawn(
          `item:${paintingItemName(p.id)}`,
          1,
          place.x + 0.5,
          place.y + 0.2,
          place.z + 0.5,
          `painting:${p.id}`,
        );
      }
      events.emit('painting:remove', { id: p.id, x: place.x, y: place.y, z: place.z });
    }
    markDirty();
  });

  // ---- 交易面板：右键村民 / 流浪商人打开，暂停态与熔炉同款 ----
  let tradeTarget: { entityId: number; kind: 'villager' | 'trader' } | null = null;
  const tradePanel = new TradePanel(
    craftingHost,
    atlas,
    registry,
    () => closeTrade(),
    (payload) => {
      events.emit('trade:deal', payload);
      sound.click(880);
    },
  );
  uiRoot.appendChild(tradePanel.root);

  function openTrade(p: { entityId: number; kind: 'villager' | 'trader' }) {
    if (!survival.isSurvival) return;
    const entity = entities.entities.find((e) => e.id === p.entityId);
    if (!entity) return;
    // 报价 key 必须稳定：村民按村庄归属（格子 + 序号），商人按到访序号；
    // 都不能用运行期 entity.id（会随实体增删漂移，联机两端会看到不同价格）。
    // 没有稳定归属的实体（插件手动 spawn 等）直接拒绝开面板。
    let offers: ResolvedOffer[];
    if (p.kind === 'trader') {
      const serial = entity.trader?.serial;
      if (serial === undefined) return;
      offers = traderOffers(seed, traderOfferKey(seed, serial));
    } else {
      const v = entity.village;
      if (!v) return;
      offers = villagerOffers(seed, villagerOfferKey(seed, v.gx, v.gz, v.index));
    }
    tradeTarget = p;
    pauseForPanel();
    hud.showMenu(false);
    tradePanel.show(p.entityId, p.kind, offers);
    markDirty();
  }

  function closeTrade() {
    if (!tradePanel.isOpen) return;
    const target = tradeTarget;
    tradeTarget = null;
    tradePanel.hide();
    if (target) {
      events.emit('trade:close', { entityId: target.entityId });
      markDirty(); // 成交后背包变动落盘
    }
    resumeGame();
  }

  events.on('trade:open', (p) => openTrade(p));

  // 熔炉被挖掉（玩家破坏 / 爆炸统一走 block:break）→ 释放方块实体并把三槽内容掉出
  events.on('block:break', ({ x, y, z, block }) => {
    if (registry.get(block).name !== 'furnace') return;
    const [input, fuel, output] = smelting.take(x, y, z);
    for (const s of [input, fuel, output]) {
      if (!s) continue;
      const name = s.material.startsWith('b:') ? s.material.slice(2) : `item:${s.material}`;
      drops.spawn(name, s.count, x + 0.5, y + 0.5, z + 0.5, 'furnace');
    }
  });

  // 营火「直接烤」界面：右键营火打开（不暂停游戏）
  events.on('campfire:open', ({ x, y, z }) => openCampfire(x, y, z));
  const cycleCamera = () => {
    player.cycleCamera();
    hud.toast(['第一人称视角', '第三人称（背面）', '第三人称（正面）'][player.cameraMode]);
  };

  /** 生物死亡掉落生成可见物；创造模式不产生掉落 */
  entities.onDrop = (name, count, x, y, z, source) => {
    if (!survival.isSurvival) return;
    drops.spawn(name, count, x, y, z, source);
  };

  // 篮球落地反馈由事件解耦：实体层只发事件，音效与粒子在这里订阅
  events.on('basketball:bounce', ({ x, y, z, strength }) => {
    sound.bounce(strength);
    particles.burst(x, y + 0.1, z, [0.92, 0.45, 0.12], Math.min(8, 2 + Math.floor(strength / 4)), 0.16, 1.6);
  });

  // ---- 状态机 ----
  async function startGame(cont: boolean) {
    if (mode !== 'title') return;
    drops.clear(); // 掉落物不进存档，开局一律从空开始
    sound.unlock();
    // 指针锁定必须发生在用户手势的同步调用栈里，不能等 await 之后再请求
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
      // 游玩时钟跨会话延续：流浪商人窗口等派生依赖它，旧档缺省从 0 起步
      world.playTime = saved.playTime ?? 0;
    } else {
      player.spawn();
      survival.spawn = { x: player.pos.x, y: player.pos.y, z: player.pos.z };
    }
    await chunks.initialLoad(player.pos.x, player.pos.z, Math.min(settings.renderDistance, startupRadius), (p) =>
      hud.setLoading(p),
    );
    startupResidentCount = chunks.residentCount;

    // 生态状态在区块就绪后恢复：恢复函数会逐条校验当前方块是否仍是该植物
    if (cont && saved?.botany) botany.restoreEcology(saved.botany);
    pluginBag.load(cont ? saved?.plugins : undefined);
    // 死亡存档继续游戏时必须复活，否则 player.update 会永久冻结
    ensureAlive();
    // 防止卡在方块里（换地形算法后的旧存档尤其需要）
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
    // 丢弃加载期间累积的视角增量，避免进入世界瞬间镜头跳动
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
      hud.toast(isMobile ? '左侧摇杆移动 · 右侧拖动视角 · 轻点破坏' : 'WASD 移动 · 左键破坏 · 右键放置 · E 打开方块库');
    }
    window.setTimeout(() => hud.fadeHint(), 12000);
    markDirty();
  }

  async function newWorld(
    s?: number,
    m?: GameMode,
    nextWorldTypeOrDescriptor: WorldType | WorldDescriptor = 'default',
    nextTerrainMode: TerrainMode = 'heightfield',
  ) {
    drops.clear();
    sound.unlock();
    await provider.clear();
    // 清空成功后再禁止卸载保存，避免 beforeunload 把旧状态写回去
    suppressUnloadSave = true;
    sessionStorage.setItem('mc-ts-new-seed', String(s ?? randomSeed()));
    sessionStorage.setItem('mc-ts-new-mode', m ?? 'survival');
    const nextWorldType: WorldType =
      typeof nextWorldTypeOrDescriptor === 'string' ? nextWorldTypeOrDescriptor : 'default';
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
  }

  /**
   * 统一「面板暂停」仪式（评估报告：同一套暂停逻辑被手写 7 次）。
   * 只在 playing 时执行；返回是否真的从游玩态切到了暂停态。
   */
  function pauseForPanel(): boolean {
    if (mode !== 'playing') return false;
    mode = 'paused';
    input.enabled = false;
    input.reset();
    input.exitLock();
    events.emit('game:pause', { paused: true });
    return true;
  }

  function openMenu() {
    if (!pauseForPanel()) return;
    // 营火 overlay 后挂载、层级高于暂停菜单，且暂停态下面板仍可点击：
    // 先关掉再开菜单，避免「菜单被营火遮罩盖住且面板可操作」的状态
    if (hud.campfireOpen) closeCampfire();
    hud.setMenuMode(survival.mode, survival.health, survival.hunger);
    hud.showMenu(true);
    saveNow();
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

  function openPalette(from: 'game' | 'menu') {
    paletteReturn = from;
    // 方块库与菜单一样属于暂停态，必须发事件（v1.1.2 遗漏，插件依赖此钩子）
    pauseForPanel();
    hud.showMenu(false);
    hud.showPalette(true);
  }

  function closePalette() {
    hud.showPalette(false);
    if (paletteReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  /** 设置页：可从游戏中 / 暂停菜单 / 标题屏进入，关闭时回到来源处 */
  let optionsReturn: 'game' | 'menu' | 'title' = 'game';

  function openOptions(from: 'game' | 'menu' | 'title') {
    optionsReturn = from;
    // 与方块库一致：属于暂停态，插件依赖此钩子
    pauseForPanel();
    hud.showMenu(false);
    hud.showOptions(true);
  }

  function closeOptions() {
    hud.showOptions(false);
    if (optionsReturn === 'menu') hud.showMenu(true);
    else if (optionsReturn === 'game') resumeGame();
    // 标题屏：直接盖回标题，无需额外操作
  }

  /**
   * 打开合成界面。
   *
   * 生存模式专用：创造模式背包为空，合成没有意义。
   * 与方块库一样属于暂停态（游戏暂停 + 释放指针锁），否则鼠标会被游戏吃掉。
   */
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

  function closeCrafting() {
    hud.hideCrafting();
    if (craftingReturn === 'menu') hud.showMenu(true);
    else resumeGame();
  }

  // ---- JEI 物品管理器（实验性玩法开关；只读索引，不参与合成） ----
  let jeiPanel: JeiPanel | null = null;

  function openJei() {
    if (!settings.jei) return;
    if (!jeiPanel) {
      jeiPanel = new JeiPanel({ onClose: () => closeJei() }, atlas, registry);
      document.body.appendChild(jeiPanel.root);
    }
    pauseForPanel();
    jeiPanel.show();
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

  /**
   * 打开营火「直接烤」界面。
   *
   * 与合成界面不同：营火不暂停游戏（mode 保持 playing），只禁用输入并退出指针锁。
   */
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

  /** 关闭营火界面；面板把输入 / 输出退回背包 */
  function closeCampfire() {
    if (!campfireCtx) return;
    campfireCtx = null;
    hud.hideCampfire();
    // 打开期间不暂停，因此只有在仍处于 playing 时才恢复输入与指针锁；
    // 死亡 / 退出标题等状态切换时由对应流程接管输入
    if (mode === 'playing') {
      input.enabled = true;
      input.reset();
      input.requestLock();
    }
  }

  function quitToTitle() {
    photo?.exit(false); // 先还原取景预览，再让 collectSave 写回原始时刻
    saveNow();
    saved = collectSave();
    mode = 'title';
    // 退出标题：清理现存实体（生物/动物）与移除 PrimedTnt / 下落沙的网格——标题界面不残留游走的实体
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

  /** 回到游戏前的兜底：死亡存档继续游戏时必须复活 */
  function ensureAlive() {
    if (survival.health > 0 && !survival.dead) return;
    survival.health = MAX_HEALTH;
    survival.hunger = Math.max(survival.hunger, 10);
    survival.dead = false;
    hud.hideDeath();
  }

  /** 死亡 → 重生（物品保留） */
  function respawn() {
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

  /** 模式切换后按背包重建快捷栏，避免创造模式的无限方块格变成 count=0 的幽灵格 */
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

  /** 统一的模式切换：菜单按钮与 CraftAPI 共用，保证死亡态 / 飞行状态一致 */
  function applyMode(m: GameMode) {
    const wasDead = survival.dead || survival.health <= 0;
    survival.mode = m;
    gameMode = m;
    player.fly = false;
    // 创造模式飞行下降积累的 fallVy 不能带到生存模式
    player.resetFallDistance();
    if (m === 'creative') {
      if (survival.health <= 0) survival.health = MAX_HEALTH;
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

  /** 生存 / 创造切换 */
  function toggleGameMode() {
    applyMode(survival.mode === 'survival' ? 'creative' : 'survival');
    hud.toast(
      survival.mode === 'survival'
        ? '已切换到生存模式：注意生命、饥饿与夜晚的僵尸'
        : '已切换到创造模式：无限方块、可飞行',
    );
  }

  /** 移动端“放置”键的语义跟随手持物 */
  function syncUseMode() {
    const s = player.selectedStack();
    touch?.setUseMode(
      !s ? 'none' : s.kind === 'item' && s.id === 'basketball' ? 'throw' : s.kind === 'item' ? 'item' : 'block',
    );
  }

  // ---- 运行时诊断组：只读快照 / API / F3 面板共用同一套检查 ----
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
      save: { dirty: dirtySave, lastOkAt: lastSaveOkAt },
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
  const diagnosticsApi: {
    run(): DiagnosticReport;
    last(): DiagnosticReport | null;
  } = {
    run: () => diagnostics.run(),
    last: () => diagnostics.last,
  };

  // ---- 服务装配：横切逻辑下沉，boot() 不再持有事件接线 ----
  const builtinDeps: BuiltinDeps = {
    hud,
    sound,
    player,
    survival,
    registry,
    scene: engine.scene,
    // 联机实体镜像（PR-3）：宿主侧数据源与访客侧建模工厂
    entities,
    drops,
    createRemoteEntityObject: (event) => {
      // 掉落物网格是缓存共享的，只借不还（不能 dispose）；生物每实例独立建模，离场要释放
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
    // 插件自有的逐帧能力（如联机远端玩家插值）经此复用主调度器；返回注销函数
    addFrameSystem: (spec) => {
      scheduler.add(spec);
      return () => {
        scheduler.remove(spec.name);
      };
    },
    get panelHost() {
      return panelHost;
    },
    get world() {
      return world;
    },
    hotbar,
    buzz,
    parseKey,
    syncUseMode,
    markDirty,
    saveNow,
    onDeath: () => {
      // 状态机属于组装根，UI / 音效 / 触感由插件负责
      photo?.exit(false); // 死亡流程接管输入，摄影模式不能在这里恢复指针锁
      mode = 'dead';
      input.enabled = false;
      input.reset();
      input.exitLock();
      touch?.setVisible(false);
      // 死亡时若营火面板还开着，先关掉（不恢复输入，死亡流程已接管）
      if (hud.campfireOpen) closeCampfire();
      saveNow();
    },
  };
  container.provide(TOKENS.BuiltinDeps, builtinDeps);

  // 插件 UI 宿主：面板与合成 / 方块库同属暂停态，关闭后回到来源（菜单或游戏）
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

  // v3（PR-1）第三方插件的公开宿主能力：与 BuiltinDeps 同源，但经 scopeServices
  // 按 manifest.permissions 裁剪（ui:panel / ui:hud / loop:frame），不直发裸对象。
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

  // v3（PR-2）第三方插件的公开网络能力：薄封装网络扩展点注册表，
  // 经 scopeServices 按 manifest.permissions 裁剪（net:transport / net:message）。
  const netRegistry = container.require(TOKENS.NetRegistry);
  const netCapabilities: NetCapabilities = {
    registerTransport: (id, factory) => netRegistry.registerTransport(id, factory),
    transports: () => netRegistry.transports(),
    registerMessageType: (type, codec) => netRegistry.registerMessageType(type, codec),
    messageTypes: () => netRegistry.messageTypes(),
    sendCustom: (type, body) => netRegistry.sendCustom(type, body),
    onCustomMessage: (handler) => netRegistry.onCustomMessage(handler),
  };
  container.provide(TOKENS.NetCapabilities, netCapabilities);

  const api = createCraftAPI({
    engine,
    events,
    plugins,
    registry,
    atlas,
    world,
    player,
    entities,
    sky,
    chunks,
    sound,
    survival,
    botany,
    wasm,
    extensions,
    // photo 已在 HUD 建好后实例化；此处仅把运行时视图挂到门面供控制台 / 测试使用
    photo: photo!,

    getSaveProvider: () => provider,
    setSaveProvider: (p) => {
      provider = p;
    },
    input: {
      getBinding: (a) => input.getBinding(a as Parameters<typeof input.getBinding>[0]),
      setBinding: (a, code) => input.setBinding(a as Parameters<typeof input.setBinding>[0], code),
      resetBindings: () => input.resetBindings(),
      get gamepadConnected() {
        return input.gamepadConnected;
      },
    },
    collectSave,
    applySave: applySaveData,
    igniteTnt: (x, y, z) => igniteTnt(x, y, z, true),
    onBlockRegistered: () => {
      hud.rebuildPalette();
      // 新方块/新纹理会改变网格化的元数据，必须让 Worker 重新加载 config
      chunks.invalidateConfig();
    },
    // 数据表注册（配方 / 熔炼 / 燃料）后重建消费方：JEI 倒排表 + 合成面板配方列表
    rebuildContentIndex: () => {
      jeiPanel?.rebuildIndex();
      hud.refreshCrafting();
    },
    setRenderDistance: (v) => {
      settings.renderDistance = clamp(v, 2, 8);
      chunks.setRenderDistance(settings.renderDistance);
    },
    setSensitivity: (v) => {
      settings.sensitivity = clamp(v, 0.4, 2);
      input.sensitivity = settings.sensitivity;
    },
    setFov: (v) => {
      settings.fov = clamp(v, 60, 95);
      engine.camera.fov = settings.fov;
      engine.camera.updateProjectionMatrix();
    },
    setSound: (v) => {
      settings.sound = v;
      sound.setEnabled(v);
      hud.setSound(v);
      persistOptions(settings);
    },
    setVolume: (v) => {
      settings.volume = clamp(v, 0, 100);
      sound.setVolume(settings.volume);
      persistOptions(settings);
    },
    setInvertY: (v) => {
      settings.invertY = v;
      input.invertY = v;
      persistOptions(settings);
    },
    setQuality: (v) => {
      settings.quality = v;
      applyQuality(v);
      persistOptions(settings);
    },
    setParticles: (v) => {
      settings.particles = v;
      particles.enabled = v;
      persistOptions(settings);
    },
    setViewBob: (v) => {
      settings.viewBob = v;
      player.viewBob = v;
      persistOptions(settings);
    },
    setAutoJump: (v) => {
      settings.autoJump = v;
      player.autoJump = v;
      persistOptions(settings);
    },
    setTouchSensitivity: (v) => {
      settings.touchSensitivity = clamp(v, 0.5, 2);
      if (touch) touch.lookScale = settings.touchSensitivity;
      persistOptions(settings);
    },
    setDebugOverlay: (v) => {
      settings.debugOverlay = v;
      debugOn = v;
      if (!v) hud.setDebug(null);
      persistOptions(settings);
    },
    setGreedy: (v) => {
      settings.greedy = v;
      chunks.greedy = v;
      persistOptions(settings);
    },
    setMesherThreads: (v) => {
      settings.mesherThreads = v;
      applyMesherThreads(v);
      persistOptions(settings);
    },
    setAutosaveInterval: (v) => {
      settings.autosaveInterval = clamp(v, 0, 120);
      persistOptions(settings);
    },
    exportOptions: () => JSON.stringify(settings, null, 2),
    importOptions: (json) => importOptions(json),
    setMode: (m) => applyMode(m),
    respawn,
    parseStack: parseKey,
    diagnostics: diagnosticsApi,
  });
  aiService.setApi(api);
  container.provide(TOKENS.CraftAPI, api);
  (window as unknown as Record<string, unknown>).CraftAPI = api;
  events.emit('service:ready', { services: container.keys() });

  // 内置插件由组装根注册为可信插件：它们需要 BuiltinDeps（HUD / 存档钩子等宿主能力），
  // 而第三方插件即使伪造 core: 前缀也无法通过 register() 获得该能力。
  for (const def of builtinPlugins) plugins.registerBuiltin(def);
  await Promise.all(builtinPlugins.map((p) => plugins.enable(p.manifest.id)));

  // Rust 插件 V2（实验性）：与内置插件同批、在首个区块生成前完成注册/启用，
  // 保证 worldgen:column 扩展点及时挂上；非实验模式则跳过（载体门控也会拒绝 enable）。
  await syncRustV2(settings.experimental);

  // 构建期合入的数据 mod：走公开 register()，**不打 trusted**（拿不到 BuiltinDeps，
  // 权限按 manifest 裁剪）。注册位置必须与内置插件相同——都在下面的 commitStagedEdits
  // 与熔炉 degradeUnknownSlots 之前，否则 mod 方块 / 熔炼材料会被判未知并清空槽位（丢档）。
  // 顺序：内置先启用，mod 随后（mod 可能依赖内置注册的方块 / 配方）。
  for (const def of modPlugins) plugins.register(def);
  await Promise.all(modPlugins.map((p) => plugins.enable(p.manifest.id)));

  // 插件方块此时已注册：热键栏按完整注册表复解析一次，
  // 修复插件方块在载档早解析阶段被判未知而清空的问题。
  if (loadedHotbar) {
    hotbar.slots = resolveSavedHotbar(loadedHotbar);
    hotbar.index = clamp(loadedHotbarSlot, 0, 8);
  }

  // 存档 v3 两阶段解析 · 阶段二：插件方块已注册，把暂存的 palette 解析成数字 id 写进差分。
  // 必须早于任何区块生成（首个 initialLoad 在下面的标题全景预载）：差分只在生成时落到 chunk.data。
  const stagedResult = world.commitStagedEdits();
  if (stagedResult.unresolved > 0) {
    console.info(
      `[save] ${stagedResult.unresolved} 个方块因缺少对应 mod 暂未解析，已保留原名等待恢复（已解析 ${stagedResult.resolved} 个）`,
    );
  }

  // 熔炉方块实体：恢复各炉的槽位与燃烧 / 进度。
  // 过滤判据读存档差分（world.edits），必须等阶段二提交完才有数据；
  // 也不能用 world.getBlock——此刻区块尚未生成，getBlock 一律返回 air，会把炉子全丢掉。
  if (saved?.furnaces) {
    smelting.restore(
      filterFurnaceSaves(saved.furnaces.cells, world.edits, registry.byNameGet('furnace')?.id, (x, y, z) =>
        world.canonicalBlockKey(x, y, z),
      ),
    );
  }

  // 熔炉槽的材料合法性校验同样必须推迟到这里：载档时 registry 里还没有 mod 条目，
  // 早一步校验就会把 mod 材料判成未知、清空槽位，并被随后的自动保存固化（丢档）。
  //
  // 注册时机约束（改动前必读）：上面 builtinPlugins + modPlugins 的 register / enable 是
  // 唯一在本次降级之前完成 setup 的插件入口，因此「构建期合入的 mod」必须走同一条启动
  // 注册路径（mod 用公开 register()，不打 trusted，但位置与内置相同）；运行期经
  // CraftAPI.plugins.enable 启用的 mod 必然晚于这里，其配方 / 熔炼材料会被判未知并清空槽位。
  // 详见 docs/experience/plugin-save.md 与 docs/MOD-SYSTEM.md §3。
  const furnaceWarnings: string[] = [];
  const degradedSlots = smelting.degradeUnknownSlots(furnaceWarnings);
  if (degradedSlots > 0) {
    console.warn('[save] 熔炉槽降级：', furnaceWarnings);
    const msg = `熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空`;
    loadWarning = loadWarning ? `${loadWarning}；${msg}` : msg;
  }

  // ---- 输入边缘事件 ----
  function processEdges() {
    // 摄影模式期间只保留进出与调试边沿：滚轮的 slot 边沿不能改玩家快捷栏，
    // 其余 gameplay 边沿也不能在玩家冻结时改动角色 / 打开面板。
    const edges = input.consumeEdges();
    // Esc 与 pointerlockchange 可能同帧产生两个 pause 边沿，去重避免菜单闪开又自动关闭
    let pauseHandled = false;
    // 过滤直接写在遍历里（原实现每帧 filter 出中间数组）
    for (const e of edges) {
      if (photo?.active && e.type !== 'photo' && e.type !== 'pause' && e.type !== 'debug') continue;
      if (e.type === 'pause') {
        if (pauseHandled) continue;
        pauseHandled = true;
      }
      switch (e.type) {
        case 'pause':
          // 摄影模式吞掉暂停：Esc 只退出摄影模式，不开菜单
          if (photo?.active) {
            // 只吞指针锁释放产生的伪 pause；真实 Esc 一律退出，不受时间窗影响
            if (isLockPauseEdge(e)) break;
            photo.exit();
            break;
          }
          // 导入/导出面板与关于页盖在最上层，Esc 先关它们，再轮到设置页
          if (hud.aboutOpen) {
            hud.showAbout(false);
          } else if (hud.optionsIOOpen) {
            hud.showOptionsIO(false);
          } else if (hud.optionsOpen) {
            // 设置页盖在最上层，Esc 先关它（标题屏打开时也适用）
            closeOptions();
          } else if (hud.campfireOpen) closeCampfire();
          else if (tradePanel.isOpen) closeTrade();
          else if (mode === 'playing') openMenu();
          else if (mode === 'paused') {
            if (hud.keybindOpen) hud.showKeybinds(false);
            else if (hud.helpOpen) hud.showHelp(false);
            else if (hud.craftingOpen) closeCrafting();
            else if (jeiPanel?.isOpen) closeJei();
            else if (panelHost.openId) panelHost.close();
            else if (hud.paletteOpen) closePalette();
            else if (hud.menuOpen) resumeGame();
          }
          break;
        case 'palette':
          if (mode === 'playing') openPalette('game');
          else if (mode === 'paused' && hud.paletteOpen) closePalette();
          break;
        case 'jei':
          if (mode === 'playing' && settings.jei) toggleJei();
          else if (jeiPanel?.isOpen) closeJei();
          break;
        case 'slot':
          if (mode === 'playing') selectSlot(e.absolute ? (e.value ?? 0) : hotbar.index + (e.value ?? 0));
          break;
        case 'camera':
          if (mode === 'playing') cycleCamera();
          break;
        case 'fly':
          if (mode === 'playing') {
            if (!player.toggleFly()) {
              hud.toast('生存模式不能飞行');
            } else {
              hud.setFlyActive(player.fly);
              hud.toast(player.fly ? '飞行模式：空格上升 / Shift下降' : '行走模式');
            }
          }
          break;
        case 'pick':
          if (mode === 'playing') player.pickBlock();
          break;
        case 'debug':
          debugOn = !debugOn;
          if (!debugOn) hud.setDebug(null);
          break;
        case 'hud':
          if (mode === 'playing') hud.toggleHudHidden();
          break;
        case 'photo':
          if (photo?.active) photo.exit();
          else photo?.enter();
          break;
        case 'tapBreak':
          if (mode === 'playing') player.tapBreak();
          break;
      }
    }
  }

  // ---- 标题电影镜头 ----
  function cinematic(t: number) {
    const c = player.pos;
    const a = t * 0.05;
    engine.camera.position.set(c.x + Math.cos(a) * 17, c.y + 9 + Math.sin(t * 0.021) * 2.5, c.z + Math.sin(a) * 17);
    engine.camera.lookAt(c.x, c.y + 2.5, c.z);
  }

  // ---- 调试面板 ----
  /** F3 每 0.2s 刷新一次，但诊断要遍历全部区块、植物统计要序列化生态；
   *  两者按 1s 缓存，面板显示滞后最多 1s，换掉每秒 5 次全量扫描。 */
  let diagCacheAt = -1e9;
  let plantStatsCache: ReturnType<typeof botany.stats> | null = null;
  let plantStatsAt = -1e9;
  let distantCache: ReturnType<typeof sampleDistantProfile> | null = null;
  let distantAt = -1e9;
  let diagCache: ReturnType<DiagnosticsRunner['run']> | null = null;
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
    // 植物统计同理：1s 缓存，避免 F3 打开时每帧序列化全部植物
    let plants = plantStatsCache;
    if (!plants || performance.now() - plantStatsAt > 1000) {
      plants = botany.stats(p.x, p.z);
      plantStatsCache = plants;
      plantStatsAt = performance.now();
    }
    // 超视距远景 LOD 采样：1s 缓存，F3 打开时显示「遥远的地平线」轮廓统计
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
      `实验: 地形 ${worldType === 'flat' ? 'flat' : terrainMode === 'density' ? 'density' : 'classic'} · 光照 ${chunks.lightingMode} (${chunks.vertexLightBytes} B/顶点) · 材质 ${activeTexturePackName}`,
    ].join('\n');
  }

  // AI 每帧帧上下文复用对象（AIService.update 只读取、不持有）：避免每帧新建字面量
  const aiFrameCtx = { playerPos: player.pos, daylight: 1, playerDead: false };

  // ---- 系统注册 ----
  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: () => processEdges() });
  if (photo) {
    const pm = photo;
    scheduler.add({ name: 'photo', phase: 'input', priority: 10, update: (dt) => pm.update(dt) });
  }
  scheduler.add({
    name: 'sky',
    phase: 'simulate',
    priority: 0,
    update: (dt, t) => {
      // 暂停 / 死亡 / 加载时不推进昼夜，避免回到游戏后时间跳变
      if (mode === 'playing' || mode === 'title') sky.update(dt, t);
    },
  });
  scheduler.add({
    name: 'weather',
    phase: 'simulate',
    priority: 1,
    update: (dt, t) => {
      if (mode !== 'playing') return;
      weather.update(dt, t);
      // 写入 sky 供实体光 / 云雾使用：sky.update 在上一帧已读过前一份快照，
      // 天气以 0.4s 量级平滑变化，一帧延迟无感。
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
      // 光照 BFS 真分帧：initChunk / setBlocks 只跑一个预算，剩余队列在这里逐帧续接。
      // 每帧 flush 把本轮实际改动的 section 并入 world.dirty，ChunkManager 随后重网格。
      world.light.step(2);
      world.light.flush();
    },
  });
  scheduler.add({
    name: 'coldWave',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进寒潮，避免回到游戏后时间跳变
      if (mode !== 'playing') return;
      coldWave.update(dt);
      heatWave.update(dt);
      dustStorm.update(dt);
      // 1.6.6 沙漠与绿洲：沙暴与沙尘暴同一灾害调度阶段推进（确定性周期，seed + 游戏日派生）
      sandStorm.update(dt);
    },
  });
  scheduler.add({
    name: 'geology',
    phase: 'simulate',
    priority: 6,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进地质活动，避免恢复瞬间阶段跳变
      if (mode !== 'playing') return;
      geology.update(dt);
      // 总闸关闭：尚未落盘的持久改写不再执行，避免「关了开关地形还在变」；
      // 只保留瞬时水面的 air 写回（update 刚发的 end 事件会排入），防止残留水块。
      if (!geology.enabled && geoQueue.length > 0) {
        const cleanup = geoQueue.peek().filter((w) => !w.record && w.material === 'air');
        geoQueue.clear();
        geoQueue.enqueue(cleanup);
      }
      // 分帧消费写入队列：事件同帧排入大量条目也只按预算改写
      geoQueue.step(GEO.writesPerFrame, applyGeoWrite);
      // 生存挑战：主震范围内按节拍掉血（走 survival.damage 的无敌帧）
      const snap = geology.current;
      if (snap.phase !== 'active' || snap.kind === 'none') {
        geoDamageAcc = 0;
        return;
      }
      const dx = player.pos.x - snap.epicenter.x;
      const dz = player.pos.z - snap.epicenter.z;
      if (Math.hypot(dx, dz) > GEO.damageRadius) return;
      geoDamageAcc += dt;
      if (geoDamageAcc >= GEO.damageInterval) {
        geoDamageAcc = 0;
        survival.damage(GEO.damage, '地震', true, 'quake');
      }
    },
  });
  scheduler.add({
    name: 'paintings',
    phase: 'simulate',
    priority: 4,
    update: (dt) => {
      // 事件驱动：没有画 / 没有变化时内部只做一次整数比较
      paintingRenderer.update(dt);
    },
  });
  scheduler.add({
    name: 'chunks',
    phase: 'simulate',
    priority: 2,
    update: (dt) => {
      chunks.setCenter(player.pos.x, player.pos.z);
      // 只有 playing 帧推进「游玩时间」：暂停（面板 / 菜单）与 loading 不算，
      // 限时刷新增生不会因开着界面而流失寿命（逻辑时钟 world.time 仍每帧推进）
      chunks.timeAdvances = mode === 'playing';
      chunks.update(dt);
    },
  });
  scheduler.add({
    name: 'gameplay',
    phase: 'simulate',
    priority: 3,
    update: (dt, t) => {
      // 手柄每帧轮询：暂停时也要读 Start 键（processEdges 处理恢复）
      input.pollGamepad(dt);
      // 联机访客不本地推进生物 / 掉落物 / AI：生成、移动与死亡一律由宿主结算后经
      // 实体帧下发；与下方世界系统共用同一策略开关，占用 / 归还语义一致。
      if (worldSimulationPolicy.simulateWorldSystems) {
        // 箭矢命中同样只在宿主侧结算：否则访客会把冻结实体的 hp 打空，
        // 产生只有本地可见的幽灵掉血 / 受击闪光（审查 F3）
        arrows.update(dt, mode === 'playing');
        drops.update(dt, player.pos, mode === 'playing');
      }
      if (mode === 'playing') {
        // 冻结玩家而不是世界：摄影模式只跳过玩家更新（含玩家侧相机写入），
        // 天气 / 实体 / 火焰 / 植物 / AI 继续推进，区块中心仍跟着玩家。
        if (!photo?.active && canWritePlayerCamera(engine.cameraOwner)) player.update(dt);
        // 攻击蓄力条每帧同步（只读玩家蓄力值，暂停 / 摄影模式同样安全）
        // 蓄力条复用：拉弓时显示弓蓄力，否则显示近战攻击蓄力
        hud.setAttackCharge(player.isDrawingBow ? player.bowCharge : player.attackCharge);
        // 以下系统会改世界：联机访客跳过本地推进，避免两端各跑一条时间线而分歧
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
            explode: (x, y, z, radius) => explode(x, y, z, radius),
          });
          // 篮球走近自动拾取（无地面掉落物系统的降级方案，Q3）
          // 倒序原地遍历：despawn 会从数组里删除元素，倒序不会被索引位移带偏，
          // 也省掉每帧一次整个实体数组的浅拷贝。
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
            biomeAt: (x, z) => generator.columnInfo?.(x, z)?.biome ?? 'ocean',
          });
          // 以下系统会改世界：同样只在宿主侧推进
          for (let ti = tntList.length - 1; ti >= 0; ti--) {
            const tnt = tntList[ti];
            tnt.update(dt);
            if (tnt.done) tntList.splice(ti, 1);
          }
          falling.update(dt);
        }
        // 熔炉随游戏推进：燃烧 / 进度 / 产出（暂停时不推进，与昼夜同规则）
        smelting.tick(dt);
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
      // 暂停 / 死亡时不推进风场，避免恢复瞬间相位跳变；标题屏仍可看到花海摆动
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
      // 暂停 / 死亡 / 加载时不推进生态，避免回到游戏时世界突然变化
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
      // 暂停 / 死亡 / 加载时不推进火焰；联机访客由宿主同步火焰结果
      if (mode !== 'playing') return;
      if (worldSimulationPolicy.simulateWorldSystems) fire.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'warmth',
    phase: 'simulate',
    priority: 8,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进温暖
      if (mode !== 'playing') return;
      warmth.update(dt, player.pos);
    },
  });
  scheduler.add({
    name: 'cold',
    phase: 'simulate',
    priority: 9,
    update: (dt) => {
      // 暂停 / 死亡 / 加载时不推进寒冷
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
      // 昼夜强度写进区块 shader；天气变暗因子与 sky.ts 的实体光共用同一函数
      const daylight = (0.16 + 0.84 * sky.daylight) * weather.darknessFactor();
      chunks.lightUniform.value = daylight;
      chunks.sunTint.value.copy(sky.sunTint);
      // 灵动视效水面：随档位平滑启停；方向 / 颜色复用 Sky 真源，不另立时钟
      const waterFx = postFx.preset === 'vivid';
      const waterTarget = !legacyWater && waterFx ? 1 : 0;
      chunks.waterUniforms.uVivid.value += (waterTarget - chunks.waterUniforms.uVivid.value) * Math.min(1, dt * 6);
      sky.sunDirection(chunks.waterUniforms.uSunDir.value);
      // 高光随天气压暗，避免雨天/寒潮下出现“全亮高光”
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
      // 天空的水下大气：暂停时保持入水状态（sky.update 暂停期间不推进），回档后不闪烁
      sky.setUnderwater(player.eyeInWater && (mode === 'playing' || mode === 'paused'));
      if (mode === 'playing' || mode === 'paused' || mode === 'dead') {
        // HUD 生存条：数值变化慢，15Hz 足够；?perf=off 每帧更新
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
        // 挖掘 HUD：阶段切换 / 目标变化立即更新（不能延迟），其余按 20Hz 节流
        const miningStage = mining?.stage ?? -1;
        hudMiningAcc += dt;
        if (hudMiningInterval === 0 || miningStage !== lastMiningStage || hudMiningAcc >= hudMiningInterval) {
          hudMiningAcc = 0;
          lastMiningStage = miningStage;
          hud.setMining(mining);
        }
        // 裂纹贴片：只在「无→有 / 阶段变化 / 有→无」时重设，同阶段内不重复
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
        if (world.planet.enabled) {
          journeyAcc += dt;
          if (journeyAcc >= 0.25) {
            journeyAcc = 0;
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
        saveAcc += dt;
        // 自动保存间隔由设置页控制，0 = 关闭自动保存（手动存档仍可用）
        if (settings.autosaveInterval > 0 && saveAcc > settings.autosaveInterval && dirtySave) saveNow();
        debugAcc += dt;
        if (debugOn && debugAcc > 0.2) {
          debugAcc = 0;
          hud.setDebug(debugText());
        }
      }
    },
  });

  // ---- 相机远平面随渲染距离收敛，减少无效深度范围与 z-fighting ----
  scheduler.add({
    name: 'farplane',
    phase: 'post',
    priority: 1,
    update: () => {
      // 天穹半径 460 / 星空 430 / 日月 400 必须留在视锥内，下限不能小于 520
      const far = Math.max(520, chunks.renderDistance * 16 * 1.3);
      if (Math.abs(engine.camera.far - far) > 1) {
        engine.camera.far = far;
        engine.camera.updateProjectionMatrix();
      }
    },
  });

  // ---- 动态分辨率：帧预算 governor（桌面 / 移动端同一套；固定画质档不参与）----
  scheduler.add({
    name: 'quality',
    phase: 'post',
    priority: 2,
    update: () => {
      if (mode !== 'playing') return;
      if (settings.quality !== 'auto' || !settings.dynamicResolution) return;
      const scale = qualityGovernor.update(rawFrameMs);
      if (Math.abs(scale - engine.qualityScale) > 1e-6) engine.setQualityScale(scale);
    },
  });

  // ---- 后处理 mood：天空 / 天气真源每帧写入 PostFX（未启用时其内部静默忽略）----
  scheduler.add({
    name: 'post-fx',
    phase: 'post',
    priority: 9,
    update: (dt) => {
      // 焕然视效：天空饱和度 / 光晕 / 星空随档位平滑联动（0 档完全回到原版天空）
      const skyCinematicTarget = postFx.preset === 'vivid' ? 1 : 0;
      sky.cinematicBlend += (skyCinematicTarget - sky.cinematicBlend) * Math.min(1, dt * 4);
      if (Math.abs(sky.cinematicBlend - skyCinematicTarget) < 0.002) sky.cinematicBlend = skyCinematicTarget;
      if (!postFx.active) return;
      const vs = sky.visualState();
      const sunDir = sky.sunDirection(sunWorld);
      postFx.setMood(
        {
          daylight: vs.daylight,
          weatherDarkness: vs.weatherDarkness,
          flash: vs.weatherFlash,
          sunElevation: sunDir.y,
        },
        dt,
      );
      // 太阳屏幕投影（体积光束中心）：世界点 = 相机位置 + 方向×400，与 Sky 的太阳贴图同轴
      sunNdc.copy(engine.camera.position).addScaledVector(sunDir, 400).project(engine.camera);
      sunScreenUv.set(sunNdc.x * 0.5 + 0.5, sunNdc.y * 0.5 + 0.5);
      const inFront =
        sunNdc.z > -1 && sunNdc.z < 1 && sunNdc.x > -1.6 && sunNdc.x < 1.6 && sunNdc.y > -1.6 && sunNdc.y < 1.6;
      postFx.setSunScreen(sunScreenUv, inFront && sunDir.y > -0.08 ? 1 : 0);
      // 入水扭曲与天空的水下大气、HUD 叠层共用同一真源 player.eyeInWater
      postFx.setUnderwater(player.eyeInWater && (mode === 'playing' || mode === 'paused') ? 1 : 0);
    },
  });

  // ---- 调度器驱动：唯一引擎系统，按阶段 / 优先级 / 软帧预算跑全部业务系统 ----
  engine.addSystem({
    name: 'frame',
    update: (dt, t) => scheduler.update(dt, t),
  });

  // ---- 启动：预载出生点 → 标题全景 ----
  hud.setLoading(0, '生成地形…');
  await chunks.initialLoad(0, 0, startupRadius, (p) => hud.setLoading(p * 0.92));
  startupResidentCount = chunks.residentCount;
  if (!saved) player.spawn();
  for (let i = 0; i < 5; i++) entities.trySpawnNear(player.pos);
  hud.setLoading(null);
  if (pendingAutoStart) {
    // 「创建新的世界」→ 清档 → reload：直接进入刚创建的世界，
    // 不再回到标题（旧流程没有入口按钮，会形成创建页死循环）。
    await startGame(false);
  } else {
    hud.showTitle(true);
  }
  if (loadWarning) hud.toast(loadWarning);
  engine.start();
  // 运行时诊断组：每 10 秒采样一次，异常集合变化时才输出（避免刷屏）
  diagnostics.start();

  // D5 真机基准：进入世界后启动 35 秒采样环，结果挂到 __mcBench 与覆盖层
  if (benchMode) {
    await startGame(false);
    const bench = createBench({
      engine,
      player,
      input,
      chunks,
      scheduler,
      version: VERSION,
      seed,
      perfProfile,
    });
    (window as unknown as Record<string, unknown>).__mcBench = bench;
    bench.start();
  }

  // H02：beforeunload 阶段浏览器不等待异步 IndexedDB 事务提交，大概率丢档。
  // 改为 pagehide（关页/刷新/杀进程都会触发）+ visibilitychange（切后台）双触发，
  // 并同步双写 localStorage 镜像兜底（下次启动取 savedAt 较新的一份）
  const unloadSave = () => {
    if (suppressUnloadSave || saveBlocked) return;
    if (mode !== 'playing' && mode !== 'paused') return;
    try {
      localStorage.setItem('minecraft-ts-save-v1-unload', JSON.stringify(collectSave()));
    } catch {
      /* 配额超限：IndexedDB 路径仍在尝试 */
    }
    saveNow();
  };
  addEventListener('pagehide', unloadSave);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (mode === 'playing' || mode === 'paused') unloadSave();
    if (mode === 'playing') openMenu();
  });

  // M05：顶层资源释放（Worker / 网格几何 / 材质 / 渲染器）。
  // bfcache 恢复的页面仍需要这些资源，因此 persisted=true 的 pagehide 不释放。
  const teardown = () => {
    photo?.dispose(); // 先归还相机 / 渲染钩子并移除摄影模式的全局监听
    diagnostics.dispose();
    chunks.dispose();
    // 实体共享模型资源（geometry / material / texture）由 modelResources 缓存，
    // 页面卸载时统一释放，避免每个实例离场重复 dispose 共享引用。
    clearModelResourceCache();
    engine.dispose();
  };
  addEventListener('pagehide', (e) => {
    if (!(e as PageTransitionEvent).persisted) teardown();
  });

  // ---- 内部调试钩子（自动化测试 / 控制台把玩用）----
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
    particles,
    postFx,
    tntList,
    survival,
    drops,
    botany,
    falling,
    arrows,
    fire,
    smelting,
    weather,
    cold,
    coldWave,
    weatherParticles,
    photo,
    /** 当前世界创建选项（测试 / 调试可读） */
    worldType,
    terrainMode,
    /** 测试钩子：强制天气（null 恢复历法推导） */
    weatherSetForced: (kind: WeatherKind | null) => {
      weather.forced = kind;
    },
    /** 测试钩子：强制寒潮阶段（null 恢复按 seed + 天数推导） */
    coldWaveSetForced: (phase: ColdWavePhase | null) => {
      coldWave.forced = phase;
    },
    /** 地质活动真源：阶段 / 震中 / 灾害类型，供 F3 与插件只读观测 */
    geology,
    /** 测试钩子：强制地质阶段（null 恢复按 seed + 天数推导） */
    geologySetForced: (phase: GeoPhase | null) => {
      geology.forced = phase;
    },
    /** 测试钩子：当前分帧写入队列剩余条目 */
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
    startGame,
    newWorld,
    selectSlot,
    igniteTnt,
    explode,
    openMenu,
    resumeGame,
    respawn,
    toggleGameMode,
    openCrafting,
    closeCrafting,
    /** 测试钩子：JEI 面板（实验设置默认关，这里直接开启以覆盖禁用输入下的关闭键） */
    jeiOpen: () => {
      settings.jei = true;
      openJei();
    },
    jeiIsOpen: () => jeiPanel?.isOpen ?? false,
  };
}

void boot();
