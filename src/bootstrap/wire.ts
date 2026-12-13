/**
 * 接线层：把全部 bootstrap parts 与 main.ts 的状态机函数组装在一起。
 *
 * 职责：
 * 1. 重绑 HUD 的全部 on* 回调到真实系统实例（经 state 提供的状态机函数 + parts 系统对象）；
 * 2. 订阅全部 game 事件（fire/块破坏/植物/地质/天气/面板打开等），行为与 main.ts 原版一致；
 * 3. 建立 processEdges（edges.buildEdges）；
 * 4. 提供设置应用入口（applyAllSettings / applyQuality / applyMesherThreads / importOptions），
 *    供启动、重置、导入与 CraftAPI 共用同一套「设置 → 子系统」推送逻辑。
 *
 * 不涉及 mode 状态机本身（startGame/openMenu/... 保留在 main.ts），也不新增任何业务逻辑。
 */

import {
  type FrameTarget,
  type GenThreads,
  type MesherThreads,
  normalizeOptions,
  type Options,
  type PostFxPreset,
  persistOptions,
  type QualityMode,
  qualityScale,
  type RandomTickSpeed,
} from '../core/options';
import { GEO } from '../core/tuning';
import type { GameMode } from '../core/types';
import { loadTexturePackInto } from '../gfx/texturePack';
import { ACTION_KEYS, ACTION_LABELS, codeLabel } from '../input/keybindings';
import type { PhotoMode } from '../photo/PhotoMode';
import { useCookingPot, useCuttingBoard } from '../player/cooking';
import { ITEMS } from '../player/survival';
import { downloadSave, pickSaveFile } from '../save/save';
import type { PanelHost } from '../services/ui/PanelHost';
import type { CraftingHost } from '../ui/crafting';
import type { JeiPanel } from '../ui/jei';
import type { TradePanel } from '../ui/trade';
import { clearTransientWrites, eruptionWrites, quakeWrites, tsunamiWrites } from '../world/geoHazards';
import type { WorldDescriptor } from '../world/planet';
import type { TerrainMode, WorldType } from '../world/worldTypes';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import { buildEdges, type EdgesBuildInput } from './edges';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

/** main.ts 持有的状态机函数、运行时对象与 mode 读取器，由 wireAll 注入。 */
export interface WireState {
  mode: () => 'title' | 'loading' | 'playing' | 'paused' | 'dead';
  seed: number;
  /** URL ?post= 覆盖（优先于持久化设置，但本身不写入设置） */
  urlPostFxOverride: PostFxPreset | null;
  /** URL 是否显式指定了 ?mesher= / ?greedy=：指定时启动期设置应用不得覆盖调试参数 */
  urlMesherOverride: boolean;
  urlGreedyOverride: boolean;
  /** 移动端默认值（首次进入与「重置全部设置」共用，防默认值漂移） */
  mobileDefaults: () => { renderDistance: number; autoJump: boolean; landscapeMode: boolean };
  startGame: (cont: boolean) => Promise<void>;
  resumeGame: () => void;
  openMenu: () => void;
  quitToTitle: () => void;
  newWorld: (
    s: number | undefined,
    m: GameMode | undefined,
    world: WorldType | WorldDescriptor,
    terrainMode?: TerrainMode,
  ) => void;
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
  /** 摄影模式运行时（组装根在 HUD 建好后实例化） */
  photo: PhotoMode | null;
  /** 插件面板宿主（组装根提供并注册进容器） */
  panelHost: PanelHost;
  /** 交易面板（组装根构建；JEI 面板惰性创建，故用读取器） */
  tradePanel: TradePanel | null;
  jeiPanel: () => JeiPanel | null;
  /** F3：开关调试面板常显（debugOn 由组装根持有） */
  toggleDebug: () => void;
  setDebugOn: (v: boolean) => void;
  /** 实验开关：写设置 + 推 WASM / 插件载体 / Rust V2 插件 */
  setExperimental: (v: boolean) => void;
  /** 原版 UI 皮肤开关（组装根持有 uiRoot） */
  applyVanillaUI: (v: boolean) => void;
}

export interface WireResult {
  processEdges: () => void;
  /** 把当前 settings 一次性推到各子系统（启动 / 重置 / 导入共用） */
  applyAllSettings: () => void;
  applyQuality: (mode: QualityMode) => void;
  applyMesherThreads: (v: MesherThreads) => void;
  /** 导入面板 / CraftAPI 共用：只接受已知键，逐字段钳制后整体生效；返回生效字段数 */
  importOptions: (json: string) => number;
  /** 当前材质包显示名（F3 面板用） */
  texturePackName: () => string;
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
  const { engine, input, sound, particles, postFx } = base;
  const { world, registry, sky, chunks } = worldParts;
  const { survival, hotbar, smelting, cooking, creativeSlots } = survivalParts;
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
    geoQueue,
    geoTransient,
    geoDamageAcc,
    enqueueGeoWrites,
  } = systemParts;
  const { hud, touch } = uiParts;
  const { collectSave, applySaveData, markDirty, saveAcc, craftingHost: saveCraftingHost } = saveParts;

  const atlas = base.atlas;
  const isMobile = base.isMobile;
  const perfProfile = base.perfProfile;
  const qualityGovernor = ctx.qualityGovernor;

  // ---- 设置应用入口（启动 / 重置 / 导入 / CraftAPI 共用）----

  /**
   * 画质档位应用：
   * - high/balanced/power：固定倍率，governor 不参与；
   * - auto + 开启动态分辨率：回到上限，由 governor 按帧耗时逐帧调；
   * - auto + 关闭动态分辨率：固定在 100%。
   */
  const applyQuality = (mode: QualityMode): void => {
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

  /** 开发者设置：网格化线程（auto = 按核数推断，main = 主线程同步） */
  const applyMesherThreads = (v: MesherThreads): void => {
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

  /** 导出面板用：写进剪贴板，失败时提示手动复制 */
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      hud.toast('设置 JSON 已复制到剪贴板');
    } catch {
      hud.toast('复制失败：请手动全选文本框内容复制');
    }
  };

  /** 把设置一次性推到各子系统（启动与「重置全部设置」共用） */
  const applyAllSettings = (): void => {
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
    postFx.setPreset(state.urlPostFxOverride ?? settings.postFx);
    state.setDebugOn(settings.debugOverlay);
    if (!settings.debugOverlay) hud.setDebug(null);
    // URL 调试参数（?mesher=main / ?greedy=0）优先于持久化设置：对照基准与降级路径靠它强制生效
    if (!state.urlGreedyOverride) chunks.greedy = settings.greedy;
    if (!state.urlMesherOverride) applyMesherThreads(settings.mesherThreads);
    // 地形生成池同理：重置 / 导入后必须重新下发，否则要手动再改一次才生效
    chunks.setGenThreads(settings.genThreads);
    // 实验性内容：导入 / 重置也必须推到 WASM 内核与插件载体（优先级由运行时解析）
    state.setExperimental(settings.experimental);
    applyLandscapeMode(settings.landscapeMode, false);
    // 实验性玩法：启动 / 重置 / 导入时统一推送到各子系统
    botany.setTickSpeed(settings.randomTickSpeed);
    sky.advanceTime = settings.doDaylightCycle;
    survival.keepInventory = settings.keepInventory;
    entities.allowSpawn = settings.doMobSpawning;
    sky.setCloudsEnabled(settings.showClouds);
    entities.villageEnabled = settings.villageContent;
    fire.enabled = settings.fireSpread;
    weather.enabled = settings.weather;
    coldWave.enabled = settings.weather && settings.coldWave;
    heatWave.enabled = settings.weather && settings.heatWave;
    dustStorm.enabled = settings.weather && settings.dustStorm;
    sandStorm.enabled = settings.weather && settings.sandStorm;
    geology.enabled = settings.weather && settings.geology;
    chunks.transparentSortEnabled = settings.sortTransparent;
    state.applyVanillaUI(settings.vanillaUI);
    hud.setTexturePackStatus(`当前材质包：${activeTexturePackName}`);
  };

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

  // ---- 材质包导入（只覆盖已有纹理名，不新增图集格位）----
  let activeTexturePackName = '经典（程序化）';
  let texturePackImportSeq = 0;
  let texturePackImportQueue: Promise<void> = Promise.resolve();

  // ---- 合成背包宿主：背包键 ↔ 材料标识的转换来自 save 层，这里只补 UI 反馈回调 ----
  const craftingHost: CraftingHost = {
    ...saveCraftingHost,
    onCrafted(recipe, result) {
      events.emit('crafting:crafted', { recipe: recipe.id, result: result.material, count: result.count });
      sound.click(880);
      hud.toast(`合成成功：${recipe.label} ×${result.count}`);
    },
    onClose() {
      state.closeCrafting();
    },
    sortMaterials() {
      survival.sortInventory();
    },
  };
  // HUD 构造时拿到的是占位宿主（背包转换依赖存档层与状态机回调，构造期不可得）
  hud.setCraftingHost(craftingHost);

  // ---- 1. 重绑 HUD 的全部 on* 回调（经 state 状态机 + parts 系统对象）----
  (hud as any).opts = {
    ...(hud as any).opts,
    uiRoot: base.uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    onStart: (cont: boolean, chosen: GameMode, descriptor?: WorldDescriptor) => {
      if (cont) {
        void state.startGame(true);
        return;
      }
      if (
        descriptor &&
        (descriptor.type !== world.planet.kind ||
          (descriptor.type === 'planet' && descriptor.size !== world.planet.sizeBlocks))
      ) {
        state.newWorld(state.seed, chosen, descriptor);
        return;
      }
      // 标题页选的模式必须真正写回状态机，否则选「创造」仍会进入生存
      survival.mode = chosen;
      if (chosen === 'survival') {
        // boot 已发过补给，避免重复进入标题再开局时叠加成 4 个苹果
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
    onNewWorld: (
      s: number | undefined,
      m: GameMode,
      worldType: WorldType | WorldDescriptor,
      terrainMode?: TerrainMode,
    ) => state.newWorld(s, m, worldType, terrainMode),
    onResume: state.resumeGame,
    onQuitToTitle: state.quitToTitle,
    onSlot: (i: number) => {
      if (state.mode() === 'playing') state.selectSlot(i);
    },
    onAssign: (id: number) => {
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
      if (state.mode() === 'playing') state.cycleCamera();
    },
    onFly: () => toggleFly(),
    onMenu: () => {
      if (state.mode() === 'playing') state.openMenu();
      else if (state.mode() === 'paused') state.resumeGame();
    },
    onRenderDistance: (v: number) => {
      settings.renderDistance = v;
      chunks.setRenderDistance(v);
      persistOptions(settings);
      markDirty();
    },
    onSensitivity: (v: number) => {
      settings.sensitivity = v;
      input.sensitivity = v;
      persistOptions(settings);
      markDirty();
    },
    onFov: (v: number) => {
      settings.fov = v;
      engine.camera.fov = v;
      engine.camera.updateProjectionMatrix();
      persistOptions(settings);
      markDirty();
    },
    onVolume: (v: number) => {
      settings.volume = v;
      sound.setVolume(v);
      persistOptions(settings);
      markDirty();
    },
    onInvertY: (v: boolean) => {
      settings.invertY = v;
      input.invertY = v;
      persistOptions(settings);
      markDirty();
    },
    onResetOptions: () => {
      // 重置必须与首次进入的默认值一致：移动端渲染距离更近、默认开自动跳跃、默认横屏
      Object.assign(settings, normalizeOptions({}, state.mobileDefaults()));
      applyAllSettings();
      persistOptions(settings);
      hud.syncOptions(settings);
      markDirty();
    },
    onOptionsOpen: (from: string) => state.openOptions(from),
    onOptionsClose: () => state.closeOptions(),
    getOptions: () => settings,
    onQuality: (v: QualityMode) => {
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
    onDynamicResolution: (v: boolean) => {
      settings.dynamicResolution = v;
      applyQuality(settings.quality);
      persistOptions(settings);
      markDirty();
    },
    onFrameTarget: (v: FrameTarget) => {
      settings.frameTarget = v;
      qualityGovernor.configure({
        targetFps: v === 'auto' ? 120 : v,
        maxTargetFps: isMobile && v === 'auto' ? 60 : 240,
      });
      persistOptions(settings);
      markDirty();
    },
    onGenThreads: (v: GenThreads) => {
      settings.genThreads = v;
      chunks.setGenThreads(v);
      persistOptions(settings);
      markDirty();
    },
    onParticles: (v: boolean) => {
      settings.particles = v;
      particles.enabled = v;
      flowerParticles.enabled = v;
      persistOptions(settings);
      markDirty();
    },
    onViewBob: (v: boolean) => {
      settings.viewBob = v;
      player.viewBob = v;
      persistOptions(settings);
      markDirty();
    },
    onAutoJump: (v: boolean) => {
      settings.autoJump = v;
      player.autoJump = v;
      persistOptions(settings);
      markDirty();
    },
    onTouchSensitivity: (v: number) => {
      settings.touchSensitivity = v;
      if (touch) touch.lookScale = v;
      persistOptions(settings);
      markDirty();
    },
    onDebugOverlay: (v: boolean) => {
      settings.debugOverlay = v;
      state.setDebugOn(v);
      if (!v) hud.setDebug(null);
      persistOptions(settings);
      markDirty();
    },
    onGreedy: (v: boolean) => {
      settings.greedy = v;
      chunks.greedy = v;
      persistOptions(settings);
      markDirty();
    },
    onMesherThreads: (v: MesherThreads) => {
      settings.mesherThreads = v;
      applyMesherThreads(v);
      hud.toast(v === 'main' ? '网格化已切到主线程（对照基准会变慢）' : '网格化线程已调整');
      persistOptions(settings);
      markDirty();
    },
    onAutosaveInterval: (v: number) => {
      settings.autosaveInterval = v;
      saveAcc.value = 0;
      persistOptions(settings);
      markDirty();
    },
    onExperimental: (v: boolean) => {
      state.setExperimental(v);
      markDirty();
    },
    onLandscapeMode: (v: boolean) => {
      settings.landscapeMode = v;
      applyLandscapeMode(v, true);
      persistOptions(settings);
      hud.toast(v ? '横屏模式：已开启（将尝试锁定横向）' : '横屏模式：已关闭');
      markDirty();
    },
    onRandomTickSpeed: (v: RandomTickSpeed) => {
      settings.randomTickSpeed = v;
      botany.setTickSpeed(v);
      hud.toast(`随机刻速度：${['暂停生长', '慢', '标准', '快'][v]}`);
      persistOptions(settings);
      markDirty();
    },
    onDaylightCycle: (v: boolean) => {
      settings.doDaylightCycle = v;
      sky.advanceTime = v;
      hud.toast(v ? '昼夜循环已开启：时间继续流动' : '昼夜循环已冻结：太阳定格当前时刻');
      persistOptions(settings);
      markDirty();
    },
    onKeepInventory: (v: boolean) => {
      settings.keepInventory = v;
      survival.keepInventory = v;
      hud.toast(v ? '死亡保留物品：开启' : '死亡保留物品：关闭（死亡将清空背包）');
      persistOptions(settings);
      markDirty();
    },
    onMobSpawning: (v: boolean) => {
      settings.doMobSpawning = v;
      entities.allowSpawn = v;
      hud.toast(v ? '生物生成：开启' : '生物生成：关闭（现有生物将逐渐消散）');
      persistOptions(settings);
      markDirty();
    },
    onShowClouds: (v: boolean) => {
      settings.showClouds = v;
      sky.setCloudsEnabled(v);
      hud.toast(v ? '体素云层：开启' : '体素云层：关闭（省电）');
      persistOptions(settings);
      markDirty();
    },
    onBlockGravity: (v: boolean) => {
      settings.blockGravity = v;
      entityParts.falling.enabled = v;
      hud.toast(v ? '方块重力：开启' : '方块重力：关闭（悬空方块保持原位）');
      persistOptions(settings);
      markDirty();
    },
    onRequireCorrectTool: (v: boolean) => {
      // 工具插件每次挖掘实时读 loadOptions()，无需再往子系统推送
      settings.requireCorrectTool = v;
      hud.toast(v ? '工具要求：必须用正确工具才掉落' : '工具要求：任意工具均可掉落');
      persistOptions(settings);
      markDirty();
    },
    onFireSpread: (v: boolean) => {
      settings.fireSpread = v;
      fire.enabled = v;
      hud.toast(v ? '火焰蔓延：开启' : '火焰蔓延：关闭（已有火焰将自然燃尽）');
      persistOptions(settings);
      markDirty();
    },
    onWeather: (v: boolean) => {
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
    onColdWave: (v: boolean) => {
      settings.coldWave = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      hud.toast(v ? '极寒寒潮：开启' : '极寒寒潮：关闭（寒潮将平息）');
      persistOptions(settings);
      markDirty();
    },
    onVillageContent: (v: boolean) => {
      settings.villageContent = v;
      entities.villageEnabled = v;
      hud.toast(v ? '村庄与村民：开启' : '村庄与村民：关闭（村民与商人将不再出现）');
      persistOptions(settings);
      markDirty();
    },
    onHeatWave: (v: boolean) => {
      settings.heatWave = v;
      heatWave.enabled = settings.weather && settings.heatWave;
      hud.toast(v ? '热浪：开启' : '热浪：关闭（热浪将平息）');
      persistOptions(settings);
      markDirty();
    },
    onDustStorm: (v: boolean) => {
      settings.dustStorm = v;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      hud.toast(v ? '沙尘暴：开启' : '沙尘暴：关闭（沙尘将平息）');
      persistOptions(settings);
      markDirty();
    },
    onSandStorm: (v: boolean) => {
      settings.sandStorm = v;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      hud.toast(v ? '沙暴：开启' : '沙暴：关闭（沙暴将平息）');
      persistOptions(settings);
      markDirty();
    },
    onGeology: (v: boolean) => {
      settings.geology = v;
      geology.enabled = settings.weather && settings.geology;
      hud.toast(v ? '地质活动：开启' : '地质活动：关闭（已落盘地形不回滚）');
      persistOptions(settings);
      markDirty();
    },
    onSortTransparent: (v: boolean) => {
      settings.sortTransparent = v;
      chunks.transparentSortEnabled = v;
      hud.toast(v ? '透明排序：开启' : '透明排序：关闭（玻璃/水可能穿帮）');
      persistOptions(settings);
      markDirty();
    },
    onJei: (v: boolean) => {
      settings.jei = v;
      if (!v) state.closeJei();
      hud.toast(v ? 'JEI 物品管理器：开启（按 J 打开）' : 'JEI 物品管理器：关闭');
      persistOptions(settings);
      markDirty();
    },
    onVanillaUI: (v: boolean) => {
      settings.vanillaUI = v;
      state.applyVanillaUI(v);
      persistOptions(settings);
      hud.toast(v ? '我的世界 UI 还原：已切换为原版 Java 版风格' : '我的世界 UI 还原：已关闭，恢复默认界面');
      markDirty();
    },
    onDensityTerrain: (v: boolean) => {
      settings.densityTerrain = v;
      persistOptions(settings);
      hud.toast(v ? '3D 密度场地形：之后生成的区块将带岩檐与悬挑' : '3D 密度场地形：之后生成的区块恢复高度场地形');
      markDirty();
    },
    onTexturePackImport: (files: File[]) => {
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
    onExportOptions: () => JSON.stringify(settings, null, 2),
    onCopyOptions: (json: string) => {
      void copyText(json);
    },
    onImportOptions: (json: string) => {
      importOptions(json);
    },
    onPaletteOpen: (from: 'game' | 'menu') => state.openPalette(from),
    onPaletteClose: () => state.closePalette(),
    onCraftOpen: (from: 'game' | 'menu') => {
      state.openCrafting(from);
    },
    onCampfireClose: () => {
      state.closeCampfire();
    },
    onRespawn: state.respawn,
    onModeToggle: state.toggleGameMode,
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
    onRebind: (action: string, code: string) => {
      input.setBinding(action as Parameters<typeof input.setBinding>[0], code);
    },
    onResetBindings: () => input.resetBindings(),
    isSurvival: () => survival.isSurvival,
    getCount: (s: any) => survival.countStack(s),
  };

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

  /** 飞行键：HUD 按钮与键盘边沿共用（切换 + HUD 指示 + 提示） */
  const toggleFly = (): void => {
    if (state.mode() !== 'playing') return;
    if (!player.toggleFly()) {
      hud.toast('生存模式不能飞行，切换到创造模式即可');
      return;
    }
    hud.setFlyActive(player.fly);
    hud.toast(player.fly ? '飞行模式：空格上升 / Shift下降' : '行走模式');
  };

  // ---- 2. 事件接线（行为与 main.ts 原版一致）----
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

  // ---- 农夫乐事：砧板 / 汤锅交互宿主（纯逻辑在 player/cooking.ts，这里只补表现与事件）----
  const itemLabel = (name: string) => ITEMS[name]?.label ?? name;
  player.kitchen = {
    use: (kind, x, y, z, stack) => {
      if (!survival.isSurvival) {
        hud.toast('创造模式不需要下厨');
        return true;
      }
      if (kind === 'board') {
        const r = useCuttingBoard(survival, stack);
        if (r.ok) {
          events.emit('kitchen:cut', { x, y, z, input: r.input, output: r.output });
          hud.toast(`切好了：${itemLabel(r.output)}`);
          sound.click(700);
        } else if (r.reason === 'empty') hud.toast('手里拿一颗食材再切');
        else if (r.reason === 'not-cuttable') hud.toast('这个切不了');
        else hud.toast('背包满了');
        markDirty();
        return true;
      }
      const r = useCookingPot(survival, cooking, x, y, z, stack);
      if (r.ok && r.action === 'add') {
        events.emit('kitchen:pot', { x, y, z, material: r.material, count: r.count });
        hud.toast(`下锅：${itemLabel(r.material)} ×${r.count}`);
        sound.click(520);
      } else if (r.ok && r.action === 'return') {
        hud.toast(`取回：${itemLabel(r.material)} ×${r.count}`);
        sound.click(640);
      } else if (r.ok) {
        hud.toast(`出锅：${itemLabel(r.material)} ×${r.count}`);
        sound.click(880);
      } else if (r.reason === 'not-ingredient') hud.toast('这个不能下锅');
      else if (r.reason === 'full') hud.toast('放不下了');
      else hud.toast('锅里还是空的——先放食材');
      markDirty();
      return true;
    },
  };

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
      // 汤锅被挖掉：食材与做好的菜全部掉出来，锅本身由方块掉落表处理
      for (const s of cooking.take(x, y, z)) {
        drops.spawn(`item:${s.material}`, s.count, x + 0.5, y + 0.5, z + 0.5, 'cooking_pot');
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
    const quake = quakeWrites(state.seed ^ 0x51f3, epicenter, intensity, geoSurfaceAt);
    if (kind === 'eruption') {
      const eruption = eruptionWrites(state.seed ^ 0x7a2c, epicenter, intensity, geoSurfaceAt);
      enqueueGeoWrites(quake, eruption);
    } else if (kind === 'tsunami') {
      const { persistent, transient } = tsunamiWrites(state.seed ^ 0x3d91, epicenter, 1, intensity, geoSurfaceAt);
      enqueueGeoWrites(quake, persistent, transient);
      // 只记录真正入队的波前条目，消退时精确写回 air
      geoTransient.value = transient.slice(0, Math.max(0, GEO.maxWritesPerEvent - quake.length - persistent.length));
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
    if (geoTransient.value.length > 0) {
      geoQueue.enqueue(clearTransientWrites(geoTransient.value));
      geoTransient.value = [];
    }
    geoDamageAcc.value = 0;
  });

  events.on('cold:wave:warning', () => hud.toast('极寒预警：寒潮即将来袭，备好燃料与遮蔽'));
  events.on('cold:wave:start', () => hud.toast('极寒来袭：温暖流失加剧，靠近热源或进入室内！'));
  events.on('cold:wave:end', () => hud.toast('寒潮消退，气温回升'));

  events.on('basketball:bounce', ({ x, y, z, strength }) => {
    sound.bounce(strength);
    particles.burst(x, y + 0.1, z, [0.92, 0.45, 0.12], Math.min(8, 2 + Math.floor(strength / 4)), 0.16, 1.6);
  });

  // ---- 3. processEdges（输入边缘处理）----
  const panelHost = state.panelHost;
  const edgesInput: EdgesBuildInput = {
    mode: state.mode,
    photo: {
      // active 必须实时读：摄影模式进出都发生在运行期，构造期快照会让退出边沿失效
      get active() {
        return state.photo?.active ?? false;
      },
      exit: () => state.photo?.exit(),
      enter: () => state.photo?.enter(),
    },
    hud: {
      // 面板开关必须实时读：构造期快照会让 Esc / J 等关闭边沿永远读到「未打开」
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
    },
    onFly: toggleFly,
    cycleCamera: state.cycleCamera,
    toggleDebug: state.toggleDebug,
    hotbarIndex: () => hotbar.index,
    survival: {
      get isSurvival() {
        return survival.isSurvival;
      },
    },
    panelHost: {
      close: () => panelHost.close(),
      get openId() {
        return panelHost.openId;
      },
    },
    tradePanel: {
      get isOpen() {
        return state.tradePanel?.isOpen ?? false;
      },
    },
    jeiPanel: {
      get isOpen() {
        return state.jeiPanel()?.isOpen ?? false;
      },
    },
    settings: {
      get jei() {
        return settings.jei;
      },
    },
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

  return {
    processEdges,
    applyAllSettings,
    applyQuality,
    applyMesherThreads,
    importOptions,
    texturePackName: () => activeTexturePackName,
  };
}
