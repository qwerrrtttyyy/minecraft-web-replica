/**
 * HUD 装配层：构造 HUD 并完成全部设置 / 玩法开关回调的接线。
 *
 * 这里集中了「设置变更 → 子系统」的全部映射（约 60 条）。它们曾经散落在
 * 3700 行的装配根里，靠闭包访问局部变量；现在改为显式依赖 `HudDeps`，
 * 每条回调的语义与顺序与原实现逐字一致，便于逐项对照审查。
 *
 * 需要状态机配合的动作（开局 / 菜单 / 面板 / 存档）通过 `HudCommands` 注入，
 * 由 `session.ts` 在 HUD 构造后填充——这样 HUD 不必知道 Session 的类型。
 */

import type { AIService } from '../ai/AIService';
import type { SoundEngine } from '../audio/sound';
import type { Engine } from '../core/engine';
import type { MesherThreads } from '../core/options';
import {
  difficultyLabel,
  hostileCapOf,
  normalizeOptions,
  type Options,
  type PostFxPreset,
  persistOptions,
  type QualityMode,
  qualityScale,
  type RandomTickSpeed,
} from '../core/options';
import type { BlockId, GameMode } from '../core/types';
import type { EntityManager } from '../entity/entity';
import type { FallingSystem } from '../entity/falling';
import type { TextureAtlas } from '../gfx/atlas';
import type { FlowerParticles } from '../gfx/flowerParticles';
import type { LeafParticles } from '../gfx/leafParticles';
import type { PaintingIcons } from '../gfx/paintingIcons';
import type { Particles } from '../gfx/particles';
import type { PostFX } from '../gfx/postFx';
import type { QualityGovernor } from '../gfx/qualityGovernor';
import type { Sky } from '../gfx/sky';
import { loadTexturePackInto } from '../gfx/texturePack';
import type { Input } from '../input/input';
import { ACTION_KEYS, ACTION_LABELS, codeLabel } from '../input/keybindings';
import type { TouchControls } from '../input/touch';
import type { HotbarState, Player } from '../player/player';
import type { SurvivalState } from '../player/survival';
import type { SaveData } from '../save/save';
import { downloadSave, pickSaveFile } from '../save/save';
import type { CraftingHost } from '../ui/crafting';
import { HUD, type SaveSummary } from '../ui/hud';
import type { WasmRuntime } from '../wasm/runtime';
import type { BlockRegistry } from '../world/blocks';
import type { Botany } from '../world/botany';
import type { ChunkManager } from '../world/chunkManager';
import type { ColdWaveSystem } from '../world/coldWave';
import type { DustStormSystem } from '../world/dustStorm';
import type { FireSystem } from '../world/fire';
import type { GeneratorVersionId } from '../world/generatorVersion';
import type { GeologySystem } from '../world/geology';
import type { HeatWaveSystem } from '../world/heatWave';
import type { WorldDescriptor } from '../world/planet';
import type { SandStormSystem } from '../world/sandStorm';
import type { WeatherSystem } from '../world/weatherSystem';
import type { TerrainMode, WorldType } from '../world/worldTypes';

/** HUD 需要状态机执行的命令（由 session 填充） */
export interface HudCommands {
  start: (cont: boolean, chosen: GameMode, descriptor?: WorldDescriptor | null) => void;
  newWorld: (
    seed: number | undefined,
    mode: GameMode | undefined,
    nextWorldTypeOrDescriptor: WorldType | WorldDescriptor,
    nextTerrainMode?: TerrainMode,
    nextGeneratorVersion?: GeneratorVersionId,
  ) => void;
  resume: () => void;
  quitToTitle: () => void;
  openMenu: () => void;
  selectSlot: (i: number) => void;
  cycleCamera: () => void;
  toggleFly: () => void;
  assignSlot: (id: BlockId) => void;
  openPalette: (from: 'game' | 'menu') => void;
  closePalette: () => void;
  openCrafting: (from: 'game' | 'menu') => void;
  closeCrafting: () => void;
  openOptions: (from: 'game' | 'menu' | 'title') => void;
  closeOptions: () => void;
  closeCampfire: () => void;
  respawn: () => void;
  toggleGameMode: () => void;
  collectSave: () => SaveData;
  applySaveData: (data: SaveData) => Promise<void>;
  closeJei: () => void;
  /** 实验性开关：同步 WASM / 插件载体 */
  setExperimental: (v: boolean) => void;
  /** 设置整体生效（重置 / 导入 / 启动共用） */
  applyAllSettings: () => void;
  syncUseMode: () => void;
  markDirty: () => void;
  setDebugOn: (v: boolean) => void;
  toast: (msg: string) => void;
  /** 标题屏「世界档案卡」：当前存档摘要，无存档时返回 null */
  saveSummary: () => SaveSummary | null;
  /** 本次世界的上下文文案（模式 · 种子 · 形态）：加载页副标题用 */
  worldContext: () => string;
}

export interface UiMutableState {
  debugOn: boolean;
  texturePackName: string;
  texturePackImportSeq: number;
  texturePackImportQueue: Promise<void>;
}

export interface HudDeps {
  uiRoot: HTMLDivElement;
  atlas: TextureAtlas;
  registry: BlockRegistry;
  hotbar: HotbarState;
  isMobile: boolean;
  generatorVersionText: string;
  settings: Options;
  mobileDefaults: () => Pick<Options, 'renderDistance' | 'autoJump' | 'landscapeMode'>;
  perfProfile: 'on' | 'off';
  engine: Engine;
  input: Input;
  sound: SoundEngine;
  postFx: PostFX;
  qualityGovernor: QualityGovernor;
  particles: Particles;
  flowerParticles: FlowerParticles;
  leafParticles: LeafParticles;
  paintingIcons: PaintingIcons;
  chunks: ChunkManager;
  sky: Sky;
  player: Player;
  survival: SurvivalState;
  entities: EntityManager;
  /** AI 服务：难度档即时生效（感知 / 伤害 / 敌对上限） */
  aiService: AIService;
  falling: FallingSystem;
  fire: FireSystem;
  weather: WeatherSystem;
  coldWave: ColdWaveSystem;
  heatWave: HeatWaveSystem;
  dustStorm: DustStormSystem;
  sandStorm: SandStormSystem;
  geology: GeologySystem;
  botany: Botany;
  touch: TouchControls | null;
  state: UiMutableState;
  cmd: HudCommands;
  craftingHost: CraftingHost;
  /** 横屏模式应用（由本模块提供实现，session 复用） */
  onLandscape: (v: boolean, fromGesture?: boolean) => void;
}

/** 画质档位应用：固定倍率 vs dynamic governor */
export function createApplyQuality(deps: {
  engine: Engine;
  settings: Options;
  qualityGovernor: QualityGovernor;
  isMobile: boolean;
  perfProfile: 'on' | 'off';
}): (mode: QualityMode) => void {
  const { engine, settings, qualityGovernor, isMobile, perfProfile } = deps;
  return (mode: QualityMode) => {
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
}

/** 网格化线程：auto = 按核数推断，main = 主线程同步 */
export function createApplyMesherThreads(chunks: ChunkManager): (v: MesherThreads) => void {
  return (v: MesherThreads) => {
    if (v === 'auto') chunks.setWorkerPoolSize(chunks.recommendedPoolSize());
    else if (v === 'main') chunks.setWorkerPoolSize(0);
    else chunks.setWorkerPoolSize(v);
  };
}

/**
 * 横屏模式：尝试锁定 + 旋转提示兜底。桌面浏览器 / iOS 常拒绝 lock，
 * 此时靠「旋转设备」遮罩引导；是否提示只由开关与设备类型决定。
 */
export function createLandscapeController(deps: { hud: () => HUD; isMobile: boolean }): {
  apply: (v: boolean, fromGesture?: boolean) => void;
  active: () => boolean;
} {
  const { hud, isMobile } = deps;
  let landscapeActive = false;

  /** 尝试锁定横屏；成功返回 true */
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
  const needRotateHint = () => landscapeActive && isMobile;

  const apply = (v: boolean, fromGesture = false): void => {
    landscapeActive = v;
    // body 供全局，hud-root 驱动 HUD 内部宽屏布局重排
    document.body.classList.toggle('landscape-mode', v);
    hud().setLandscape(v, needRotateHint());
    if (v) {
      if (fromGesture) {
        void lockLandscape().then(() => hud().refreshRotateHint(landscapeActive, needRotateHint()));
      } else {
        // 启动 / 导入 / 重置：非用户手势，锁定几乎必失败，直接进入提示兜底
        hud().refreshRotateHint(landscapeActive, needRotateHint());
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
    window.setTimeout(() => hud().refreshRotateHint(landscapeActive, needRotateHint()), 160),
  );
  addEventListener('resize', () => hud().refreshRotateHint(landscapeActive, needRotateHint()));

  return { apply, active: () => landscapeActive };
}

export interface HudBundle {
  hud: HUD;
  importOptions: (json: string) => number;
  applyQuality: (mode: QualityMode) => void;
}

export function buildHud(deps: HudDeps): HudBundle {
  const {
    uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    generatorVersionText,
    settings,
    mobileDefaults,
    engine,
    input,
    sound,
    postFx,
    qualityGovernor,
    particles,
    flowerParticles,
    leafParticles,
    paintingIcons,
    chunks,
    sky,
    player,
    survival,
    entities,
    aiService,
    falling,
    fire,
    weather,
    coldWave,
    heatWave,
    dustStorm,
    sandStorm,
    geology,
    botany,
    touch,
    state,
    cmd,
    craftingHost,
  } = deps;

  // HUD 在构造期会读取 getOptions / isSurvival / getCount，但不会调用会用到 hud 自身的回调；
  // 因此这里用「已赋值」断言，回调体内的 hud.xxx 在运行期一定已就绪。
  let hud!: HUD;

  const applyQuality = createApplyQuality({
    engine,
    settings,
    qualityGovernor,
    isMobile,
    perfProfile: deps.perfProfile,
  });
  const applyMesherThreads = createApplyMesherThreads(chunks);

  /** 导出面板用：写进剪贴板，失败时提示手动复制 */
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      cmd.toast('设置 JSON 已复制到剪贴板');
    } catch {
      cmd.toast('复制失败：请手动全选文本框内容复制');
    }
  };

  /** 导入面板用：只接受设置里已知的键，逐字段钳制后整体生效；返回生效字段数 */
  const importOptions = (json: string): number => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      cmd.toast('导入失败：不是有效的 JSON');
      return 0;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      cmd.toast('导入失败：设置 JSON 应该是对象');
      return 0;
    }
    const src = parsed as Record<string, unknown>;
    const filtered: Record<string, unknown> = {};
    for (const key of Object.keys(settings)) {
      if (key in src) filtered[key] = src[key];
    }
    const keys = Object.keys(filtered);
    if (keys.length === 0) {
      cmd.toast('导入失败：JSON 里没有可识别的设置项');
      return 0;
    }
    Object.assign(settings, normalizeOptions(filtered as Partial<Options>, settings));
    cmd.applyAllSettings();
    persistOptions(settings);
    hud.syncOptions(settings);
    hud.showOptionsIO(false);
    cmd.toast(`已导入 ${keys.length} 项设置`);
    cmd.markDirty();
    return keys.length;
  };
  // 暴露给 session 的 importOptions / applyQuality（HUD 面板与设置页共用同一实现）
  const hudBundle: HudBundle = { hud: null as unknown as HUD, importOptions, applyQuality };

  hud = new HUD({
    uiRoot,
    atlas,
    registry,
    hotbar,
    isMobile,
    generatorVersionText,
    craftingHost,
    getSaveSummary: () => cmd.saveSummary(),
    getWorldContext: () => cmd.worldContext(),
    onCampfireClose: () => cmd.closeCampfire(),
    onStart: (cont, chosen, descriptor) => {
      if (cont) {
        cmd.start(true, chosen);
        return;
      }
      cmd.start(false, chosen, descriptor ?? undefined);
    },
    onNewWorld: (s, m, wt, tm, gv) => cmd.newWorld(s, m, wt, tm, gv),
    onResume: () => cmd.resume(),
    onQuitToTitle: () => cmd.quitToTitle(),
    onSlot: (i) => cmd.selectSlot(i),
    onAssign: (id) => cmd.assignSlot(id),
    onSoundToggle: () => {
      settings.sound = !settings.sound;
      sound.setEnabled(settings.sound);
      hud.setSound(settings.sound);
      if (settings.sound) sound.click(880);
      persistOptions(settings);
      cmd.markDirty();
    },
    onCamera: () => cmd.cycleCamera(),
    onFly: () => cmd.toggleFly(),
    onMenu: () => cmd.openMenu(),
    onRenderDistance: (v) => {
      settings.renderDistance = v;
      chunks.setRenderDistance(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onSensitivity: (v) => {
      settings.sensitivity = v;
      input.sensitivity = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onFov: (v) => {
      settings.fov = v;
      engine.camera.fov = v;
      engine.camera.updateProjectionMatrix();
      persistOptions(settings);
      cmd.markDirty();
    },
    onVolume: (v) => {
      settings.volume = v;
      sound.setVolume(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onMusicToggle: () => {
      settings.music = !settings.music;
      sound.setMusicEnabled(settings.music);
      persistOptions(settings);
      cmd.markDirty();
    },
    onMusicVolume: (v) => {
      settings.musicVolume = v;
      sound.setMusicVolume(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onInvertY: (v) => {
      settings.invertY = v;
      input.invertY = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onQuality: (v) => {
      settings.quality = v;
      applyQuality(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onPostFx: (v: PostFxPreset) => {
      settings.postFx = v;
      postFx.setPreset(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onDynamicResolution: (v) => {
      settings.dynamicResolution = v;
      applyQuality(settings.quality);
      persistOptions(settings);
      cmd.markDirty();
    },
    onFrameTarget: (v) => {
      settings.frameTarget = v;
      qualityGovernor.configure({
        targetFps: v === 'auto' ? 120 : v,
        maxTargetFps: isMobile && v === 'auto' ? 60 : 240,
      });
      persistOptions(settings);
      cmd.markDirty();
    },
    onGenThreads: (v) => {
      settings.genThreads = v;
      chunks.setGenThreads(v);
      persistOptions(settings);
      cmd.markDirty();
    },
    onParticles: (v) => {
      settings.particles = v;
      particles.enabled = v;
      flowerParticles.enabled = v;
      leafParticles.enabled = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onViewBob: (v) => {
      settings.viewBob = v;
      player.viewBob = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onAutoJump: (v) => {
      settings.autoJump = v;
      player.autoJump = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onTouchSensitivity: (v) => {
      settings.touchSensitivity = v;
      if (touch) touch.lookScale = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onDebugOverlay: (v) => {
      settings.debugOverlay = v;
      cmd.setDebugOn(v);
      if (!v) hud.setDebug(null);
      persistOptions(settings);
      cmd.markDirty();
    },
    onDevTools: (v) => {
      settings.devTools = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onRefinedShading: (v) => {
      settings.refinedShading = v;
      chunks.refinedUniforms.uRefined.value = v ? 1 : 0;
      persistOptions(settings);
      cmd.markDirty();
    },
    onGreedy: (v) => {
      settings.greedy = v;
      chunks.greedy = v;
      persistOptions(settings);
      cmd.markDirty();
    },
    onMesherThreads: (v) => {
      settings.mesherThreads = v;
      applyMesherThreads(v);
      cmd.toast(v === 'main' ? '网格化已切到主线程（对照基准会变慢）' : '网格化线程已调整');
      persistOptions(settings);
      cmd.markDirty();
    },
    onAutosaveInterval: (v) => {
      settings.autosaveInterval = v;
      cmd.markDirty();
      persistOptions(settings);
    },
    onExperimental: (v) => cmd.setExperimental(v),
    onDensityTerrain: (v) => {
      settings.densityTerrain = v;
      persistOptions(settings);
      cmd.toast(v ? '3D 密度场地形：之后生成的区块将带岩檐与悬挑' : '3D 密度场地形：之后生成的区块恢复高度场地形');
      cmd.markDirty();
    },
    onTexturePackImport: (files) => {
      const seq = ++state.texturePackImportSeq;
      const run = async () => {
        if (seq !== state.texturePackImportSeq) return;
        const res = await loadTexturePackInto(atlas, files, {
          concurrency: isMobile ? 2 : 4,
          shouldApply: () => seq === state.texturePackImportSeq,
        });
        if (seq !== state.texturePackImportSeq || res.superseded) return;
        if (res.applied.length > 0) {
          state.texturePackName = `导入：${res.source}`;
          hud.setTexturePackStatus(`当前材质包：${res.source}（${res.applied.length} 张纹理）`);
          hud.rebuildPalette();
          cmd.toast(
            `材质包已导入：${res.applied.length} 张${res.missed.length ? `，${res.missed.length} 项未匹配` : ''}`,
          );
        } else {
          cmd.toast(`材质包未应用任何纹理${res.missed.length ? `（${res.missed.length} 项未匹配）` : ''}`);
        }
        if (res.errors.length > 0) hud.setTexturePackStatus(`材质包错误：${res.errors[0]}`);
      };
      state.texturePackImportQueue = state.texturePackImportQueue.then(run, run);
    },
    // ---- 实验性玩法：即时生效 + 反馈 + 持久化 ----
    onRandomTickSpeed: (v: RandomTickSpeed) => {
      settings.randomTickSpeed = v;
      botany.setTickSpeed(v);
      cmd.toast(`随机刻速度：${['暂停生长', '慢', '标准', '快'][v]}`);
      persistOptions(settings);
      cmd.markDirty();
    },
    onDaylightCycle: (v) => {
      settings.doDaylightCycle = v;
      sky.advanceTime = v;
      cmd.toast(v ? '昼夜循环已开启：时间继续流动' : '昼夜循环已冻结：太阳定格当前时刻');
      persistOptions(settings);
      cmd.markDirty();
    },
    onKeepInventory: (v) => {
      settings.keepInventory = v;
      survival.keepInventory = v;
      cmd.toast(v ? '死亡保留物品：开启' : '死亡保留物品：关闭（死亡将清空背包）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onMobSpawning: (v) => {
      settings.doMobSpawning = v;
      entities.allowSpawn = v;
      cmd.toast(v ? '生物生成：开启' : '生物生成：关闭（现有生物将逐渐消散）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onDifficulty: (v) => {
      settings.difficulty = v;
      aiService.setDifficulty(v);
      entities.hostileCap = hostileCapOf(v);
      cmd.toast(`难度：${difficultyLabel(v)}`);
      persistOptions(settings);
      cmd.markDirty();
    },
    onShowClouds: (v) => {
      settings.showClouds = v;
      sky.setCloudsEnabled(v);
      cmd.toast(v ? '体素云层：开启' : '体素云层：关闭（省电）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onBlockGravity: (v) => {
      settings.blockGravity = v;
      falling.enabled = v;
      cmd.toast(v ? '方块重力：开启' : '方块重力：关闭（悬空方块保持原位）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onRequireCorrectTool: (v) => {
      // 工具插件每次挖掘实时读 loadOptions()，无需再往子系统推送
      settings.requireCorrectTool = v;
      cmd.toast(v ? '工具要求：必须用正确工具才掉落' : '工具要求：任意工具均可掉落');
      persistOptions(settings);
      cmd.markDirty();
    },
    onFireSpread: (v) => {
      settings.fireSpread = v;
      fire.enabled = v;
      cmd.toast(v ? '火焰蔓延：开启' : '火焰蔓延：关闭（已有火焰将自然燃尽）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onWeather: (v) => {
      settings.weather = v;
      weather.enabled = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      heatWave.enabled = settings.weather && settings.heatWave;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      geology.enabled = settings.weather && settings.geology;
      cmd.toast(v ? '天气与季节：开启' : '天气与季节：关闭（天气将转晴，寒潮一并停止）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onColdWave: (v) => {
      settings.coldWave = v;
      coldWave.enabled = settings.weather && settings.coldWave;
      cmd.toast(v ? '极寒寒潮：开启' : '极寒寒潮：关闭（寒潮将平息）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onVillageContent: (v) => {
      settings.villageContent = v;
      entities.villageEnabled = v;
      cmd.toast(v ? '村庄与村民：开启' : '村庄与村民：关闭（村民与商人将不再出现）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onHeatWave: (v) => {
      settings.heatWave = v;
      heatWave.enabled = settings.weather && settings.heatWave;
      cmd.toast(v ? '热浪：开启' : '热浪：关闭（热浪将平息）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onDustStorm: (v) => {
      settings.dustStorm = v;
      dustStorm.enabled = settings.weather && settings.dustStorm;
      cmd.toast(v ? '沙尘暴：开启' : '沙尘暴：关闭（沙尘将平息）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onSandStorm: (v) => {
      settings.sandStorm = v;
      sandStorm.enabled = settings.weather && settings.sandStorm;
      cmd.toast(v ? '沙暴：开启' : '沙暴：关闭（沙暴将平息）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onGeology: (v) => {
      settings.geology = v;
      geology.enabled = settings.weather && settings.geology;
      cmd.toast(v ? '地质活动：开启' : '地质活动：关闭（已落盘地形不回滚）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onSortTransparent: (v) => {
      settings.sortTransparent = v;
      chunks.transparentSortEnabled = v;
      cmd.toast(v ? '透明排序：开启' : '透明排序：关闭（玻璃/水可能穿帮）');
      persistOptions(settings);
      cmd.markDirty();
    },
    onJei: (v) => {
      settings.jei = v;
      if (!v) cmd.closeJei();
      cmd.toast(v ? 'JEI 物品管理器：开启（按 J 打开）' : 'JEI 物品管理器：关闭');
      persistOptions(settings);
      cmd.markDirty();
    },
    onVanillaUI: (v) => {
      settings.vanillaUI = v;
      uiRoot.classList.toggle('vanilla-ui', v);
      persistOptions(settings);
      cmd.toast(v ? '我的世界 UI 还原：已切换为原版 Java 版风格' : '我的世界 UI 还原：已关闭，恢复默认界面');
      cmd.markDirty();
    },
    onLandscapeMode: (v) => {
      settings.landscapeMode = v;
      deps.onLandscape(v, true);
      persistOptions(settings);
      cmd.toast(v ? '横屏模式：已开启（将尝试锁定横向）' : '横屏模式：已关闭');
      cmd.markDirty();
    },
    onExportOptions: () => JSON.stringify(settings, null, 2),
    onCopyOptions: (json) => {
      void copyText(json);
    },
    onImportOptions: (json) => importOptions(json),
    onResetOptions: () => {
      // 重置必须与首次进入的默认值一致：移动端渲染距离更近、默认开自动跳跃、默认横屏
      Object.assign(settings, normalizeOptions({}, mobileDefaults()));
      cmd.applyAllSettings();
      persistOptions(settings);
      hud.syncOptions(settings);
      cmd.markDirty();
    },
    onOptionsOpen: (from) => cmd.openOptions(from as 'game' | 'menu' | 'title'),
    onOptionsClose: () => cmd.closeOptions(),
    getOptions: () => settings,
    onPaletteOpen: (from) => cmd.openPalette(from),
    onPaletteClose: () => cmd.closePalette(),
    onCraftOpen: (from) => cmd.openCrafting(from),
    onRespawn: () => cmd.respawn(),
    onModeToggle: () => cmd.toggleGameMode(),
    onExportSave: () => {
      downloadSave(cmd.collectSave() as never);
      cmd.toast('存档已导出为 .json 文件');
    },
    onImportSave: () => {
      void pickSaveFile().then(
        (data) => {
          if (!data) return;
          void cmd.applySaveData(data);
        },
        (e) => {
          cmd.toast(`导入失败：${e instanceof Error ? e.message : '文件无法读取'}`);
        },
      );
    },
    getBindings: () => {
      const b = input.getBindings();
      return ACTION_KEYS.map((a) => ({ action: a, label: ACTION_LABELS[a], keyLabel: codeLabel(b[a]) }));
    },
    onRebind: (action, code) => {
      input.setBinding(action as Parameters<Input['setBinding']>[0], code);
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

  hud.setSound(settings.sound);
  hud.setTexturePackStatus(`当前材质包：${state.texturePackName}`);
  hud.setFlyActive(player.fly);
  hudBundle.hud = hud;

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

  return hudBundle;
}

/** 把设置一次性推到各子系统（启动与「重置全部设置」共用） */
export function createApplyAllSettings(deps: {
  settings: Options;
  sound: SoundEngine;
  input: Input;
  chunks: ChunkManager;
  engine: Engine;
  hud: () => HUD;
  particles: Particles;
  flowerParticles: FlowerParticles;
  leafParticles: LeafParticles;
  player: Player;
  touch: () => TouchControls | null;
  qualityGovernor: QualityGovernor;
  isMobile: boolean;
  perfProfile: 'on' | 'off';
  postFx: PostFX;
  urlPostFxOverride: PostFxPreset | null;
  state: UiMutableState;
  applyMesherThreads: (v: MesherThreads) => void;
  wasm: WasmRuntime;
  plugins: { setExperimental: (v: boolean) => void };
  syncRustV2: (on: boolean) => void;
  landscape: (v: boolean, fromGesture?: boolean) => void;
  botany: Botany;
  sky: Sky;
  survival: SurvivalState;
  entities: EntityManager;
  falling: FallingSystem;
  fire: FireSystem;
  weather: WeatherSystem;
  coldWave: ColdWaveSystem;
  heatWave: HeatWaveSystem;
  dustStorm: DustStormSystem;
  sandStorm: SandStormSystem;
  geology: GeologySystem;
}): () => void {
  const d = deps;
  const applyQuality = createApplyQuality({
    engine: d.engine,
    settings: d.settings,
    qualityGovernor: d.qualityGovernor,
    isMobile: d.isMobile,
    perfProfile: d.perfProfile,
  });
  return () => {
    const { settings } = d;
    d.sound.setEnabled(settings.sound);
    d.sound.setVolume(settings.volume);
    d.sound.setMusicEnabled(settings.music);
    d.sound.setMusicVolume(settings.musicVolume);
    d.input.sensitivity = settings.sensitivity;
    d.input.invertY = settings.invertY;
    d.chunks.setRenderDistance(settings.renderDistance);
    d.engine.camera.fov = settings.fov;
    d.engine.camera.updateProjectionMatrix();
    d.hud().setSound(settings.sound);
    d.particles.enabled = settings.particles;
    d.flowerParticles.enabled = settings.particles;
    d.leafParticles.enabled = settings.particles;
    d.player.viewBob = settings.viewBob;
    d.player.autoJump = settings.autoJump;
    const touch = d.touch();
    if (touch) touch.lookScale = settings.touchSensitivity;
    applyQuality(settings.quality);
    d.postFx.setPreset(d.urlPostFxOverride ?? settings.postFx);
    d.state.debugOn = settings.debugOverlay;
    if (!d.state.debugOn) d.hud().setDebug(null);
    d.chunks.greedy = settings.greedy;
    d.chunks.refinedUniforms.uRefined.value = settings.refinedShading ? 1 : 0;
    d.applyMesherThreads(settings.mesherThreads);
    // 地形生成池同理：重置 / 导入后必须重新下发，否则要手动再改一次才生效
    d.chunks.setGenThreads(settings.genThreads);
    // 实验性内容：导入 / 重置也必须推到 WASM 内核与插件载体（优先级由运行时解析）
    d.wasm.setEnabled(settings.experimental);
    d.plugins.setExperimental(settings.experimental);
    d.syncRustV2(settings.experimental);
    d.landscape(settings.landscapeMode, false);
    // 实验性玩法：启动 / 重置 / 导入时统一推送到各子系统
    d.botany.setTickSpeed(settings.randomTickSpeed);
    d.sky.advanceTime = settings.doDaylightCycle;
    d.survival.keepInventory = settings.keepInventory;
    d.entities.allowSpawn = settings.doMobSpawning;
    d.entities.villageEnabled = settings.villageContent;
    d.sky.setCloudsEnabled(settings.showClouds);
    d.falling.enabled = settings.blockGravity;
    d.fire.enabled = settings.fireSpread;
    d.weather.enabled = settings.weather;
    d.coldWave.enabled = settings.weather && settings.coldWave;
    d.heatWave.enabled = settings.weather && settings.heatWave;
    d.dustStorm.enabled = settings.weather && settings.dustStorm;
    d.sandStorm.enabled = settings.weather && settings.sandStorm;
    d.geology.enabled = settings.weather && settings.geology;
    d.chunks.transparentSortEnabled = settings.sortTransparent;
    // 原版 UI 主题：纯 CSS 切换，导入 / 重置后重新应用
    document.getElementById('ui')?.classList.toggle('vanilla-ui', settings.vanillaUI);
  };
}
