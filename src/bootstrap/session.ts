/**
 * 会话层：状态机（title / loading / playing / paused / dead）、存档、爆炸、合成宿主、
 * 面板开合流程、CraftAPI 门面与插件启动。
 *
 * 这是原 `boot()` 里唯一「有状态」的部分：先前它靠一个巨大的闭包持有状态，
 * 现在收敛为类字段。所有对外动作都是方法，HUD / 面板 / 输入边沿通过 `cmd`
 * 与 `hooks` 调用它们，因此不存在「先构造再打补丁」的重绑阶段。
 */

import * as THREE from 'three';
import { type CraftAPI, createCraftAPI } from '../api';
import type { MesherThreads } from '../core/options';
import { persistOptions } from '../core/options';
import { BREED, GEO } from '../core/tuning';
import { type BlockId, blockKey, clamp, type GameMode } from '../core/types';
import { disposeModel } from '../entity/entity';
import { PrimedTnt } from '../entity/tnt';
import { quantizeCrackStage } from '../gfx/crackOverlay';
import { isLockPauseEdge } from '../photo/photoFrames';
import { filterChestSaves } from '../player/chest';
import { filterPotSaves } from '../player/cooking';
import { filterFurnaceSaves } from '../player/smelting';
import { itemDef, MAX_HEALTH, parseKey, type Stack } from '../player/survival';
import { builtinPlugins, modPlugins } from '../plugins/builtin';
import type { BuiltinDeps } from '../plugins/builtin/deps';
import { createRustV2Services, rustV2Plugins } from '../plugins/rustV2';
import { normalizeSave, type SaveData, sanitizeFurnaceSlots, sanitizePotSlots } from '../save/save';
import { consoleSink, type NetCapabilities, TOKENS, type UiCapabilities } from '../services';
import { type ErrorReportBundle, formatErrorReportText } from '../services/logging/ErrorReporter';
import { PluginSaveBag } from '../services/plugins/saveBag';
import { ENTITY_KIND } from '../services/replay/entitySync';
import type { HUD, SaveSummary } from '../ui/hud';
import { type ArmorStandStore, isArmorStandsSave } from '../world/armorStands';
import { type BeaconStore, isBeaconsSave } from '../world/beacon';
import type { ColdWavePhase } from '../world/coldWave';
import type { GeneratorVersionId } from '../world/generatorVersion';
import { clearTransientWrites, eruptionWrites, type GeoWrite, quakeWrites, tsunamiWrites } from '../world/geoHazards';
import type { GeoPhase } from '../world/geology';
import { type ItemFrameStore, isItemFramesSave } from '../world/itemFrames';
import { KARST_FLOW_PERIOD_DAYS, karstFlowAt } from '../world/karstflow';
import { LAVA_PERIOD_DAYS, lavaEruptionAt } from '../world/lavaEruption';
import { isPaintingsSave, type PaintingStore } from '../world/paintings';
import { normalizeWorldDescriptor, type WorldDescriptor } from '../world/planet';
import { auroraIntensityAt, meteorShowerAt, STARFALL_PERIOD_DAYS } from '../world/starfall';
import { sunShadowStrength } from '../world/sunShadows';
import type { WeatherKind } from '../world/weather';
import type { BaseParts } from './base';
import type { DevToolsPanel } from './devtools';
import { createDiagnostics, type DiagnosticsBundle } from './diagnostics';
import type { EntityParts } from './entities';
import { createApplyAllSettings, type HudBundle, type HudCommands, type UiMutableState } from './hud';
import type { LaunchState } from './launch';
import { buildSessionErrorReport, collectEnvironment } from './observability';
import type { PanelParts } from './panels';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { WorldParts } from './world';

export type Mode = 'title' | 'loading' | 'playing' | 'paused' | 'dead';

export interface SessionDeps {
  base: BaseParts;
  launch: LaunchState;
  worldParts: WorldParts;
  survivalParts: SurvivalParts;
  entityParts: EntityParts;
  systemParts: SystemParts;
  hudBundle: HudBundle;
  panels: PanelParts;
  state: UiMutableState;
  cmd: HudCommands;
  wasm: import('../wasm/runtime').WasmRuntime;
  paintings: PaintingStore;
  itemFrames: ItemFrameStore;
  armorStands: ArmorStandStore;
  /** P8-B 信标仓库：选择持久化（坐标 → 效果选择） */
  beacons: BeaconStore;
}

export class GameSession {
  readonly base: BaseParts;
  readonly launch: LaunchState;
  readonly worldParts: WorldParts;
  readonly survivalParts: SurvivalParts;
  readonly entityParts: EntityParts;
  readonly systemParts: SystemParts;
  readonly hud: HUD;
  readonly hudBundle: HudBundle;
  readonly panels: PanelParts;
  readonly cmd: HudCommands;
  readonly state: UiMutableState;
  readonly wasm: SessionDeps['wasm'];
  readonly paintings: PaintingStore;
  readonly itemFrames: ItemFrameStore;
  readonly armorStands: ArmorStandStore;
  readonly beacons: BeaconStore;
  readonly diagnostics: DiagnosticsBundle;
  /** 开发者工具面板（由 boot.ts 在会话创建后附加，可能为 null） */
  devTools: DevToolsPanel | null = null;

  mode: Mode = 'title';
  saved: SaveData | null;
  gameMode: GameMode;

  /** 脏标记：有未落盘的编辑 */
  dirtySave = false;
  /** 脏标记版本：保存期间产生的编辑不能被旧保存的回调清掉（异步 provider 竞态） */
  private dirtyVersion = 0;
  /** 保存序号：只允许最新一次保存清脏标记 */
  private saveSeq = 0;
  lastSaveOkAt = 0;
  private lastSaveFailToastAt = 0;
  private saveAcc = 0;
  private debugAcc = 0;
  private journeyAcc = 0;
  /** 已 toast 过的流星雨周期序号（每场流星雨只提示一次；-1 = 从未提示） */
  private starfallAnnouncedShower = -1;
  /** 已 toast 过的溶洞滴水周期序号（每轮只提示一次；-1 = 从未提示） */
  private karstAnnouncedFlow = -1;
  /** 已 toast 过的全球喷涌周期序号（-1 = 从未提示） */
  private lavaAnnouncedEruption = -1;
  private wasUnderwater = false;
  private hudStatsAcc = 0;
  /** 太阳阴影高度场的重建节流：累计秒数与上次重建时的玩家位置 */
  private shadowAcc = 0;
  private shadowCenterX = Number.POSITIVE_INFINITY;
  private shadowCenterZ = Number.POSITIVE_INFINITY;
  private lastCrackKey = '';
  private paletteReturn: 'game' | 'menu' = 'game';
  private craftingReturn: 'game' | 'menu' = 'game';
  private optionsReturn: 'game' | 'menu' | 'title' = 'game';
  private suppressUnloadSave = false;
  private startupResidentCount = 0;
  private pluginBag: PluginSaveBag;
  private diagnosticsRunner: DiagnosticsBundle;
  applyAllSettings: () => void;
  /** 经验证的插件 / 容器装配结果 */
  api!: CraftAPI;
  builtinDeps!: BuiltinDeps;
  rustV2Registered = false;

  private readonly hudStatsInterval: number;

  constructor(deps: SessionDeps) {
    const {
      base,
      launch,
      worldParts,
      survivalParts,
      entityParts,
      systemParts,
      hudBundle,
      panels,
      state,
      cmd,
      wasm,
      paintings,
      itemFrames,
      armorStands,
      beacons,
    } = deps;

    this.base = base;
    this.launch = launch;
    this.worldParts = worldParts;
    this.survivalParts = survivalParts;
    this.entityParts = entityParts;
    this.systemParts = systemParts;
    this.hud = hudBundle.hud;
    this.hudBundle = hudBundle;
    this.panels = panels;
    this.cmd = cmd;
    this.state = state;
    this.wasm = wasm;
    this.paintings = paintings;
    this.itemFrames = itemFrames;
    this.armorStands = armorStands;
    this.beacons = beacons;
    this.saved = launch.saved;
    this.gameMode = launch.gameMode;
    this.loadWarning = launch.loadWarning;
    this.hudStatsInterval = base.perfProfile === 'off' ? 0 : 1 / 15;

    const { services } = base;
    services.log.addSink(consoleSink('debug'));
    services.log.info('boot', '启动', { mobile: base.isMobile });

    // 插件数据袋：核心不认识其中字段，只负责随世界存档读写
    this.pluginBag = new PluginSaveBag(services.extensions);
    services.container.provide(TOKENS.PluginSaveBag, this.pluginBag);

    this.diagnosticsRunner = createDiagnostics({
      engine: base.engine,
      input: base.input,
      registry: worldParts.registry,
      world: worldParts.world,
      chunks: worldParts.chunks,
      sky: worldParts.sky,
      player: entityParts.player,
      survival: survivalParts.survival,
      entities: entityParts.entities,
      fire: systemParts.fire,
      weather: systemParts.weather,
      coldWave: systemParts.coldWave,
      geology: systemParts.geology,
      wind: systemParts.wind,
      botany: systemParts.botany,
      wasm,
      systems: systemParts,
      services,
      seed: launch.seed,
      generatorVersionText: launch.generatorVersionText,
      generatorVersionId: launch.generatorVersion.id,
      generatorVersionStable: launch.generatorVersion.stable,
      generatorVersionFamily: launch.generatorVersion.family,
      worldType: launch.worldType,
      terrainMode: launch.terrainMode,
      texturePackName: () => state.texturePackName,
      getMode: () => this.mode,
      isMobile: base.isMobile,
      getGameMode: () => this.survivalParts.survival.mode,
      photo: () => this.panels.photo,
      saveState: () => ({ dirty: this.dirtySave, lastOkAt: this.lastSaveOkAt }),
    });
    this.diagnostics = this.diagnosticsRunner;

    this.applyAllSettings = createApplyAllSettings({
      settings: launch.settings,
      sound: base.sound,
      input: base.input,
      chunks: worldParts.chunks,
      engine: base.engine,
      hud: () => this.hud,
      particles: base.particles,
      flowerParticles: systemParts.flowerParticles,
      leafParticles: systemParts.leafParticles,
      player: entityParts.player,
      touch: () => this.panels.touch,
      state,
      applyMesherThreads: (v: MesherThreads) => {
        if (v === 'auto') worldParts.chunks.setWorkerPoolSize(worldParts.chunks.recommendedPoolSize());
        else if (v === 'main') worldParts.chunks.setWorkerPoolSize(0);
        else worldParts.chunks.setWorkerPoolSize(v);
      },
      wasm,
      plugins: services.plugins,
      syncRustV2: (on) => void this.syncRustV2(on),
      landscape: (v, fromGesture) => this.panels && this.applyLandscape(v, fromGesture),
      botany: systemParts.botany,
      sky: worldParts.sky,
      survival: survivalParts.survival,
      entities: entityParts.entities,
      falling: entityParts.falling,
      fire: systemParts.fire,
      lava: systemParts.lava,
      weather: systemParts.weather,
      coldWave: systemParts.coldWave,
      heatWave: systemParts.heatWave,
      dustStorm: systemParts.dustStorm,
      sandStorm: systemParts.sandStorm,
      geology: systemParts.geology,
    });

    // ---- HUD 命令接线：这是唯一「回填」动作，之前是 60 个 noop 重绑 ----
    Object.assign(cmd, {
      start: (cont: boolean, chosen: GameMode, descriptor?: WorldDescriptor | null) =>
        this.startFromTitle(cont, chosen, descriptor ?? null),
      newWorld: (s, m, wt, tm, gv) => void this.newWorld(s, m, wt as never, tm, gv),
      resume: () => this.resumeGame(),
      quitToTitle: () => this.quitToTitle(),
      openMenu: () => this.openMenu(),
      selectSlot: (i: number) => this.selectSlot(i),
      cycleCamera: () => this.cycleCamera(),
      toggleFly: () => this.toggleFly(),
      assignSlot: (id: BlockId) => {
        services.events.emit('hotbar:select', { index: this.survivalParts.hotbar.index, block: id });
        this.markDirty();
      },
      openPalette: (from) => this.openPalette(from),
      closePalette: () => this.closePalette(),
      openCrafting: (from) => this.openCrafting(from),
      closeCrafting: () => this.closeCrafting(),
      openOptions: (from) => this.openOptions(from),
      closeOptions: () => this.closeOptions(),
      closeCampfire: () => panels.closeCampfire(),
      respawn: () => this.respawn(),
      toggleGameMode: () => this.toggleGameMode(),
      collectSave: () => this.collectSave(),
      applySaveData: (data) => this.applySaveData(data),
      closeJei: () => panels.closeJei(),
      setExperimental: (v) => this.setExperimental(v),
      applyAllSettings: () => this.applyAllSettings(),
      syncUseMode: () => this.syncUseMode(),
      markDirty: () => this.markDirty(),
      setDebugOn: (v) => {
        state.debugOn = v;
      },
      toast: (msg) => this.hud.toast(msg),
      saveSummary: () => this.saveSummary(),
      worldContext: () => this.worldContext(),
    } satisfies HudCommands);

    // ---- 事件接线（原 boot 中散落的横切订阅）----
    this.wireEvents();
  }

  /**
   * 标题屏「世界档案卡」的数据源：没有存档时返回 null。
   * 只读当前存档，不触发任何写入。
   */
  private saveSummary = (): SaveSummary | null => {
    const saved = this.saved;
    if (!saved) return null;
    return {
      mode: saved.mode,
      seed: saved.seed,
      playTime: saved.playTime ?? 0,
      worldLabel: saved.world?.type === 'planet' ? '行星式世界' : '经典无限',
    };
  };

  /** 本次世界的上下文文案：加载页副标题（「生存模式 · 种子 2026 · 经典无限」） */
  private worldContext = (): string => {
    const mode = this.survivalParts.survival.mode === 'creative' ? '创造模式' : '生存模式';
    const shape =
      this.launch.worldDescriptor.type === 'planet'
        ? '行星式世界'
        : this.launch.worldType === 'flat'
          ? '超平坦'
          : '经典无限';
    return `${mode} · 种子 ${this.launch.seed} · ${shape}`;
  };

  // ---------------------------------------------------------------- 状态机

  isPlaying(): boolean {
    return this.mode === 'playing';
  }

  get photoActive(): boolean {
    return this.panels.photo.active;
  }

  markDirty = (): void => {
    this.dirtySave = true;
    this.dirtyVersion++;
  };

  private setMode(m: Mode): void {
    this.mode = m;
  }

  /** 标题页/菜单入口：按选择的模式与描述符决定「继续 / 新世界 / 直接开局」 */
  private startFromTitle(cont: boolean, chosen: GameMode, descriptor: WorldDescriptor | null): void {
    const { survival, hotbar, creativeSlots } = this.survivalParts;
    const { world } = this.worldParts;
    const { player } = this.entityParts;
    if (cont) {
      void this.startGame(true);
      return;
    }
    if (
      descriptor &&
      (descriptor.type !== world.planet.kind ||
        (descriptor.type === 'planet' && descriptor.size !== world.planet.sizeBlocks))
    ) {
      void this.newWorld(
        this.launch.seed,
        chosen,
        descriptor,
        this.launch.terrainMode,
        this.launch.generatorVersion.id,
      );
      return;
    }
    // 标题页选的模式必须真正写回状态机，否则选「创造」仍会进入生存
    survival.mode = chosen;
    this.gameMode = chosen;
    if (chosen === 'survival') {
      // boot 已发过补给，避免重复进入标题再开局时叠加成 4 个苹果
      if (survival.countKey('i:apple') === 0) survival.addItem('apple', 2);
      if (survival.countKey(`b:${this.worldParts.idOf('torch')}`) === 0) survival.addDrop('torch', 8);
      hotbar.slots = [{ kind: 'item', id: 'apple' }, ...Array.from({ length: 8 }, () => null)];
    } else {
      hotbar.slots = [...creativeSlots];
    }
    hotbar.index = 0;
    player.setHeldStack(hotbar.slots[0] as Stack | null);
    this.syncUseMode();
    void this.startGame(false);
  }

  async startGame(cont: boolean): Promise<void> {
    if (this.mode !== 'title') return;
    const { chunks, world } = this.worldParts;
    const { player, drops } = this.entityParts;
    const { survival, hotbar } = this.survivalParts;
    const { botany } = this.systemParts;
    const { input, sound } = this.base;
    const launchSettings = this.launch.settings;

    drops.clear(); // 掉落物不进存档，开局一律从空开始
    sound.unlock();
    // 指针锁定必须发生在用户手势的同步调用栈里，不能等 await 之后再请求
    input.requestLock();
    this.setMode('loading');
    this.hud.showTitle(false);
    this.hud.setLoading(0, '扩展世界…');

    const saved = this.saved;
    if (cont && saved) {
      player.teleport(world.planet.wrapCoord(saved.player.x), saved.player.y, world.planet.wrapCoord(saved.player.z));
      player.yaw = saved.player.yaw;
      player.pitch = saved.player.pitch;
      player.fly = saved.player.fly && survival.mode === 'creative';
      this.worldParts.sky.setTime(saved.dayTime, saved.dayCount ?? 0);
      // 游玩时钟跨会话延续：流浪商人窗口等派生依赖它，旧档缺省从 0 起步
      world.playTime = saved.playTime ?? 0;
    } else {
      player.spawn();
      survival.spawn = { x: player.pos.x, y: player.pos.y, z: player.pos.z };
    }

    await chunks.initialLoad(
      player.pos.x,
      player.pos.z,
      Math.min(launchSettings.renderDistance, this.worldParts.startupRadius),
      (p) => this.hud.setLoading(p),
    );
    this.startupResidentCount = chunks.residentCount;

    // 生态状态在区块就绪后恢复：恢复函数会逐条校验当前方块是否仍是该植物
    if (cont && saved?.botany) botany.restoreEcology(saved.botany);
    this.pluginBag.load(cont ? saved?.plugins : undefined);
    // 死亡存档继续游戏时必须复活，否则 player.update 会永久冻结
    this.ensureAlive();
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
    this.hud.setLoading(null);
    this.hud.setPlaying(true);
    this.panels.touch?.setVisible(true);
    this.setMode('playing');
    input.enabled = true;
    input.reset();
    // 丢弃加载期间累积的视角增量，避免进入世界瞬间镜头跳动
    input.consumeLook();
    this.hud.setFlyActive(player.fly);
    this.hud.setSurvival(survival);
    this.hud.updateHotbar();
    this.syncUseMode();
    this.base.services.events.emit('game:start', { seed: this.launch.seed });
    for (let i = 0; i < 5; i++) this.entityParts.entities.trySpawnNear(player.pos);
    if (survival.isSurvival) {
      this.hud.toast(
        this.base.isMobile
          ? '生存模式：挖方块、吃苹果、躲僵尸'
          : '生存模式：按住左键挖掘 · 右键放置/进食 · 夜晚小心僵尸',
      );
    } else {
      this.hud.toast(
        this.base.isMobile
          ? '左侧摇杆移动 · 右侧拖动视角 · 轻点破坏'
          : 'WASD 移动 · 左键破坏 · 右键放置 · E 打开方块库',
      );
    }
    window.setTimeout(() => this.hud.fadeHint(), 12000);
    this.markDirty();
    void hotbar;
  }

  async newWorld(
    s?: number,
    m?: GameMode,
    nextWorldTypeOrDescriptor: WorldTypeOrDescriptor = 'default',
    nextTerrainMode: 'heightfield' | 'density' = 'heightfield',
    nextGeneratorVersion?: GeneratorVersionId,
  ): Promise<void> {
    const { provider } = this.launch;
    this.entityParts.drops.clear();
    this.base.sound.unlock();
    await provider.clear();
    // 清空成功后再禁止卸载保存，避免 beforeunload 把旧状态写回去
    this.suppressUnloadSave = true;
    sessionStorage.setItem('mc-ts-new-seed', String(s ?? (Math.random() * 0x7fffffff) | 0));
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
    if (nextGeneratorVersion !== undefined) {
      sessionStorage.setItem('mc-ts-new-generator-version', nextGeneratorVersion);
    } else {
      sessionStorage.removeItem('mc-ts-new-generator-version');
    }
    sessionStorage.setItem('mc-ts-new-autostart', '1');
    location.reload();
  }

  /** 统一「面板暂停」仪式：只在 playing 时执行；返回是否真的从游玩态切到暂停态 */
  pauseForPanel = (): boolean => {
    if (this.mode !== 'playing') return false;
    this.setMode('paused');
    const { input } = this.base;
    input.enabled = false;
    input.reset();
    input.exitLock();
    this.base.services.events.emit('game:pause', { paused: true });
    return true;
  };

  openMenu = (): void => {
    if (!this.pauseForPanel()) return;
    // 营火 overlay 后挂载、层级高于暂停菜单：先关掉再开菜单
    if (this.panels.isCampfireOpen()) this.panels.closeCampfire();
    if (this.panels.isChestOpen()) this.panels.closeChest();
    const { survival } = this.survivalParts;
    this.hud.setMenuMode(survival.mode, survival.health, survival.hunger);
    this.hud.showMenu(true);
    this.saveNow();
  };

  resumeGame = (): void => {
    if (this.mode !== 'paused') return;
    this.hud.showMenu(false);
    this.hud.showPalette(false);
    this.hud.showHelp(false);
    this.hud.showOptions(false);
    this.setMode('playing');
    const { input } = this.base;
    input.enabled = true;
    input.requestLock();
    this.base.services.events.emit('game:pause', { paused: false });
  };

  private openPalette(from: 'game' | 'menu'): void {
    this.paletteReturn = from;
    // 方块库与菜单一样属于暂停态，必须发事件（插件依赖此钩子）
    this.pauseForPanel();
    this.hud.showMenu(false);
    this.hud.showPalette(true);
  }

  private closePalette(): void {
    this.hud.showPalette(false);
    if (this.paletteReturn === 'menu') this.hud.showMenu(true);
    else this.resumeGame();
  }

  private openOptions(from: 'game' | 'menu' | 'title'): void {
    this.optionsReturn = from;
    // 与方块库一致：属于暂停态，插件依赖此钩子
    this.pauseForPanel();
    this.hud.showMenu(false);
    this.hud.showOptions(true);
  }

  private closeOptions(): void {
    this.hud.showOptions(false);
    if (this.optionsReturn === 'menu') this.hud.showMenu(true);
    else if (this.optionsReturn === 'game') this.resumeGame();
    // 标题屏：直接盖回标题，无需额外操作
  }

  private openCrafting(from: 'game' | 'menu'): void {
    if (!this.survivalParts.survival.isSurvival) {
      this.hud.toast('创造模式不需要合成');
      return;
    }
    this.craftingReturn = from;
    this.pauseForPanel();
    this.hud.showMenu(false);
    this.hud.showCrafting('工作台');
  }

  private closeCrafting(): void {
    this.hud.hideCrafting();
    if (this.craftingReturn === 'menu') this.hud.showMenu(true);
    else this.resumeGame();
  }

  quitToTitle = (): void => {
    const { entities, tntList, falling, drops, arrows } = this.entityParts;
    this.panels.photo.exit(false); // 先还原取景预览，再让 collectSave 写回原始时刻
    this.saveNow();
    this.saved = this.collectSave();
    this.setMode('title');
    // 退出标题：清理现存实体与 TNT / 下落沙的网格——标题界面不残留游走的实体
    for (const e of [...entities.entities]) entities.despawn(e);
    for (const t of [...tntList]) {
      tntList.splice(tntList.indexOf(t), 1);
      t.remove();
    }
    falling.clear();
    drops.clear();
    arrows.clear();
    const { input } = this.base;
    input.enabled = false;
    input.reset();
    input.exitLock();
    this.hud.setPlaying(false);
    this.hud.hideDeath();
    this.panels.touch?.setVisible(false);
    this.hud.showMenu(false);
    this.hud.showPalette(false);
    this.hud.showHelp(false);
    this.hud.showOptions(false);
    this.hud.showTitle(true);
    this.hud.refreshTitleButtons(true, this.survivalParts.survival.mode);
  };

  /** 回到游戏前的兜底：死亡存档继续游戏时必须复活 */
  private ensureAlive(): void {
    const { survival } = this.survivalParts;
    if (survival.health > 0 && !survival.dead) return;
    survival.health = MAX_HEALTH;
    survival.hunger = Math.max(survival.hunger, 10);
    survival.dead = false;
    this.hud.hideDeath();
  }

  /** 死亡 → 重生（物品去留由 keepInventory 决定） */
  private respawn(): void {
    const { survival } = this.survivalParts;
    const { player } = this.entityParts;
    const { world, chunks } = this.worldParts;
    const sp = {
      ...survival.spawn,
      x: world.planet.wrapCoord(survival.spawn.x),
      z: world.planet.wrapCoord(survival.spawn.z),
    };
    survival.spawn = sp;
    // 不再清场：keepInventory=false 的死亡掉落是真实掉落物，由自身生命周期管理（与原版一致）
    survival.respawn(sp);
    // 状态效果是场景来源授予的瞬态值：死亡重生后清空，避免死亡界面期间时钟推进 / 冻结带来的残留
    player.buffs?.clear();
    player.teleport(sp.x, sp.y + 0.2, sp.z);
    player.vel.set(0, 0, 0);
    this.hud.hideDeath();
    this.hud.setPlaying(true);
    this.panels.touch?.setVisible(true);
    this.setMode('playing');
    this.base.input.enabled = true;
    this.base.input.requestLock();
    chunks.setCenter(player.pos.x, player.pos.z);
    this.markDirty();
  }

  /** 模式切换后按背包重建快捷栏，避免创造模式的无限方块格变成 count=0 的幽灵格 */
  private rebuildHotbar(): void {
    const { survival, hotbar, creativeSlots } = this.survivalParts;
    const { player } = this.entityParts;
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
    player.setHeldStack(hotbar.slots[hotbar.index] as Stack | null);
    this.syncUseMode();
  }

  /** 统一的模式切换：菜单按钮与 CraftAPI 共用，保证死亡态 / 飞行状态一致 */
  applyMode = (m: GameMode): void => {
    const { survival, hotbar } = this.survivalParts;
    const { player } = this.entityParts;
    void hotbar;
    const wasDead = survival.dead || survival.health <= 0;
    survival.mode = m;
    this.gameMode = m;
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
      this.hud.hideDeath();
    }
    this.rebuildHotbar();
    this.hud.setFlyActive(player.fly);
    this.hud.setMenuMode(survival.mode, survival.health, survival.hunger);
    this.hud.setSurvival(survival);
    this.hud.updateHotbar();
    this.syncUseMode();
    this.markDirty();
  };

  private toggleGameMode(): void {
    const { survival } = this.survivalParts;
    this.applyMode(survival.mode === 'survival' ? 'creative' : 'survival');
    this.hud.toast(
      survival.mode === 'survival'
        ? '已切换到生存模式：注意生命、饥饿与夜晚的僵尸'
        : '已切换到创造模式：无限方块、可飞行',
    );
  }

  /** 移动端「放置」键的语义跟随手持物；格挡键仅在持盾时可用（P5-5） */
  syncUseMode = (): void => {
    const { player } = this.entityParts;
    const s = player.selectedStack();
    this.panels.touch?.setUseMode(
      !s ? 'none' : s.kind === 'item' && s.id === 'basketball' ? 'throw' : s.kind === 'item' ? 'item' : 'block',
    );
    this.panels.touch?.setBlockEnabled(player.hasHeldShield());
  };

  private cycleCamera = (): void => {
    const { player } = this.entityParts;
    player.cycleCamera();
    this.hud.toast(['第一人称视角', '第三人称（背面）', '第三人称（正面）'][player.cameraMode]);
  };

  private toggleFly = (): void => {
    if (this.mode !== 'playing') return;
    const { player } = this.entityParts;
    if (!player.toggleFly()) {
      this.hud.toast('生存模式不能飞行，切换到创造模式即可');
      return;
    }
    this.hud.setFlyActive(player.fly);
    this.hud.toast(player.fly ? '飞行模式：空格上升 / Shift下降' : '行走模式');
  };

  private selectSlot = (i: number): void => {
    const { hotbar } = this.survivalParts;
    const { sound } = this.base;
    hotbar.index = ((i % 9) + 9) % 9;
    this.base.services.events.emit('hotbar:select', {
      index: hotbar.index,
      block: this.stackBlock(hotbar.slots[hotbar.index] as Stack | null),
    });
    sound.click(700);
    this.markDirty();
  };

  private stackBlock(s: Stack | null): BlockId {
    return s && s.kind === 'block' ? (s.id as BlockId) : 0;
  }

  // ---------------------------------------------------------------- 存档

  collectSave = (): SaveData => {
    const { world, journey } = this.worldParts;
    const { player } = this.entityParts;
    const { survival, hotbar, smelting } = this.survivalParts;
    const { sky } = this.worldParts;
    const { botany } = this.systemParts;
    const { settings } = this.launch;
    const photo = this.panels.photo;

    // 差分按方块名序列化（palette + 索引）；未解析的 mod 方块按原名一并写回，装回 mod 即恢复
    const { palette, entries } = world.serializeEdits();
    return {
      version: 3,
      seed: this.launch.seed,
      mode: survival.mode,
      worldType: this.launch.worldType,
      terrainMode: this.launch.terrainMode,
      generatorVersion: this.launch.generatorVersion.id,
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
      dayTime: photo.active && photo.savedDayTime !== null ? photo.savedDayTime : sky.dayTime,
      hotbar: [...hotbar.slots],
      slot: hotbar.index,
      settings: { ...settings },
      // sky.update 即使冻结 dayTime 也会推进 localTime；跨日时存档天数同样取进入前快照
      dayCount: photo.active && photo.savedDayCount !== null ? photo.savedDayCount : sky.dayCount,
      playTime: world.playTime,
      world: world.planet.descriptor,
      journey: journey.serialize(),
      botany: botany.serializeEcology(),
      furnaces: { v: 1, cells: smelting.serialize() },
      cookingPots: { v: 1, cells: this.survivalParts.cooking.serialize() },
      chests: { v: 1, cells: this.survivalParts.chests.serialize() },
      paintings: this.paintings.serialize(),
      // P6 展示框：位置 + 框内物品键 + 旋转，与画同口径随档持久
      itemFrames: this.itemFrames.serialize(),
      armorStands: this.armorStands.serialize(),
      // P8-B 信标选择（只存与默认值不同的条目；增益本身瞬态不入档）
      beacons: this.beacons.serialize(),
      // 标题界面尚未进入世界，数据袋未 load：沿用已读入存档的插件数据，避免导出丢失
      plugins: this.mode === 'title' ? this.saved?.plugins : this.collectPluginData(),
      savedAt: Date.now(),
    } as SaveData;
  };

  private collectPluginData(): Record<string, unknown> | undefined {
    const data = this.pluginBag.collect();
    return Object.keys(data).length > 0 ? data : undefined;
  }

  saveNow = (): void => {
    if (this.launch.saveBlocked) return; // H01：旧档状态未知，写入即覆盖清档
    const data = this.collectSave();
    const seq = ++this.saveSeq;
    const version = this.dirtyVersion;
    this.launch.provider
      .save(data)
      .then((bytes) => {
        // 仅当没有更新的保存、且快照之后没有新编辑时才清脏；
        // 否则异步 provider 的旧回调会吞掉新编辑的脏标记。
        if (seq !== this.saveSeq) return;
        if (version === this.dirtyVersion) this.dirtySave = false;
        this.lastSaveOkAt = Date.now();
        // H04：bytes 现在是 provider 返回的轻量度量（edits 条数），不再 stringify 全档
        this.base.services.events.emit('save:done', { bytes: typeof bytes === 'number' ? bytes : 0 });
      })
      .catch((e) => {
        // 保存失败时保留 dirty 标记，8 秒后重试；旧保存的失败不覆盖新保存结果
        if (seq === this.saveSeq) this.dirtySave = true;
        console.warn('存档失败', e);
        // H03：失败不能只打 console——玩家要有感知（30 秒节流）
        if (Date.now() - this.lastSaveFailToastAt > 30000) {
          this.lastSaveFailToastAt = Date.now();
          this.hud.toast('存档保存失败：可能是存储空间不足，建议先导出存档备份');
        }
      });
    this.saveAcc = 0;
  };

  /** 导入存档（文件 / CraftAPI 同路径）：校验 → 降级未注册熔炉材料 → 落盘 → 重载世界 */
  applySaveData = async (data: SaveData): Promise<void> => {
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
    if (normalized.cookingPots) {
      const warnings: string[] = [];
      sanitizePotSlots(normalized.cookingPots, warnings);
      if (warnings.length > 0) {
        console.warn('[save] 导入降级：', warnings);
        sessionStorage.setItem('mc-ts-save-warnings', JSON.stringify(warnings));
      }
    }
    if (normalized.paintings) {
      // 画仓库字段为可选（绘画台与画，1.6.9），旧档缺省仍通过；条目非法即整份存档判坏
      if (!isPaintingsSave(normalized.paintings)) {
        console.warn('[save] 导入降级：无效的画仓库快照');
      }
    }
    if (normalized.itemFrames) {
      // 展示框字段为可选（P6），旧档缺省仍通过；条目非法即整份存档判坏
      if (!isItemFramesSave(normalized.itemFrames)) {
        console.warn('[save] 导入降级：无效的展示框快照');
      }
    }
    if (normalized.armorStands) {
      // 盔甲架字段为可选（P6），旧档缺省仍通过；条目非法即整份存档判坏
      if (!isArmorStandsSave(normalized.armorStands)) {
        console.warn('[save] 导入降级：无效的盔甲架快照');
      }
    }
    if (normalized.beacons) {
      // P8-B 信标选择：可选字段，旧档缺省即无选择（按等级推导默认值）
      if (!isBeaconsSave(normalized.beacons)) {
        console.warn('[save] 导入降级：无效的信标选择快照');
      }
    }
    await this.launch.provider.save(normalized);
    // 导入成功后禁止卸载保存，否则 reload 会把当前状态覆盖到刚导入的存档上
    this.suppressUnloadSave = true;
    location.reload();
  };

  // ---------------------------------------------------------------- 爆炸

  igniteTnt = (x: number, y: number, z: number, playSound: boolean): void => {
    const { world, registry } = this.worldParts;
    const { sound, atlas, engine } = this.base;
    const def = registry.get(world.getBlock(x, y, z));
    if (def.name !== 'tnt') return;
    world.setBlock(x, y, z, 0);
    if (playSound) sound.fuse();
    this.base.services.events.emit('block:ignite', { x, y, z });
    void atlas;
    void engine;
    this.markDirty();
  };

  explode = (cx: number, cy: number, cz: number, r: number): void => {
    const { world, registry } = this.worldParts;
    const { entities, player } = this.entityParts;
    const { survival } = this.survivalParts;
    const { particles, sound, isMobile } = this.base;
    const { falling } = this.entityParts;
    const events = this.base.services.events;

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
          if (id === 0 || def.liquid || !Number.isFinite(def.hardness)) continue;
          destroyed.push([x, y, z, id]);
        }
      }
    }
    // M04：批量写入爆炸破坏的方块，光照在末尾统一排空（deferred flush）
    world.setBlocks(destroyed.map(([x, y, z]) => [x, y, z, 0] as [number, number, number, BlockId]));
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
    this.hud.flash();
    const blastCenter = new THREE.Vector3(cx, cy, cz);

    // M13: 视线检查——从爆炸中心向目标发射射线，若被实体方块阻挡则返回 false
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
    this.markDirty();
  };

  // ---------------------------------------------------------------- 输入边沿

  processEdges = (): void => {
    const { input } = this.base;
    const { hud, panels } = this;
    const { player, survival } = { ...this.entityParts, survival: this.survivalParts.survival };
    const photo = panels.photo;
    // 摄影模式期间只保留进出与调试边沿：滚轮的 slot 边沿不能改玩家快捷栏
    const edges = input.consumeEdges();
    // Esc 与 pointerlockchange 可能同帧产生两个 pause 边沿，去重避免菜单闪开又自动关闭
    let pauseHandled = false;
    for (const e of edges) {
      if (photo.active && e.type !== 'photo' && e.type !== 'pause' && e.type !== 'debug') continue;
      if (e.type === 'pause') {
        if (pauseHandled) continue;
        pauseHandled = true;
      }
      switch (e.type) {
        case 'pause':
          // 摄影模式吞掉暂停：Esc 只退出摄影模式，不开菜单
          if (photo.active) {
            if (isLockPauseEdge(e)) break;
            photo.exit();
            break;
          }
          if (hud.createOpen) {
            // 创建页是盖在标题或游戏之上的模态：Esc 先关它，
            // 否则玩家会带着一层关不掉的遮罩回到游戏里
            hud.hideCreateWorld();
          } else if (hud.aboutOpen) {
            hud.showAbout(false);
          } else if (hud.optionsIOOpen) {
            hud.showOptionsIO(false);
          } else if (hud.optionsOpen) {
            this.closeOptions();
          } else if (hud.keybindOpen) {
            // 按键设置与帮助页在标题屏也能打开，Esc 必须收得住：
            // 之前它们只挂在「暂停中」分支里，标题屏上按 Esc 毫无反应，
            // 玩家会被一层关不掉的面板卡在标题屏。
            hud.showKeybinds(false);
          } else if (hud.helpOpen) {
            hud.showHelp(false);
          } else if (this.panels.isCampfireOpen()) this.panels.closeCampfire();
          else if (this.panels.isBeaconOpen()) this.panels.closeBeacon();
          else if (this.panels.isChestOpen()) this.panels.closeChest();
          else if (this.panels.tradePanel.isOpen) this.panels.closeTrade();
          else if (this.mode === 'playing') this.openMenu();
          else if (this.mode === 'paused') {
            if (hud.craftingOpen) this.closeCrafting();
            else if (this.panels.isJeiOpen()) this.panels.closeJei();
            else if (this.panels.panelHost.openId) this.panels.panelHost.close();
            else if (hud.paletteOpen) this.closePalette();
            else if (hud.menuOpen) this.resumeGame();
          }
          break;
        case 'palette':
          if (this.mode === 'playing') this.openPalette('game');
          else if (this.mode === 'paused' && hud.paletteOpen) this.closePalette();
          break;
        case 'jei':
          if (this.mode === 'playing' && this.launch.settings.jei) this.panels.toggleJei();
          else if (this.panels.isJeiOpen()) this.panels.closeJei();
          break;
        case 'slot':
          if (this.mode === 'playing') {
            const se = e as { absolute?: boolean; value?: number };
            this.selectSlot(se.absolute ? (se.value ?? 0) : this.survivalParts.hotbar.index + (se.value ?? 0));
          }
          break;
        case 'camera':
          if (this.mode === 'playing') this.cycleCamera();
          break;
        case 'fly':
          if (this.mode === 'playing') this.toggleFly();
          break;
        case 'pick':
          if (this.mode === 'playing') player.pickBlock();
          break;
        case 'debug':
          if (this.devTools) this.devTools.toggle();
          else {
            this.state.debugOn = !this.state.debugOn;
            if (!this.state.debugOn) hud.setDebug(null);
          }
          break;
        case 'hud':
          if (this.mode === 'playing') hud.toggleHudHidden();
          break;
        case 'photo':
          if (photo.active) photo.exit();
          else photo.enter();
          break;
        case 'tapBreak':
          if (this.mode === 'playing') player.tapBreak();
          break;
      }
    }
    void survival;
  };

  /** 摄影模式进入条件：任何面板打开时都不应叠层 */
  canEnterPhoto = (): boolean => {
    const { hud } = this;
    return (
      this.mode === 'playing' &&
      !this.survivalParts.survival.dead &&
      !hud.menuOpen &&
      !hud.craftingOpen &&
      !this.panels.isCampfireOpen() &&
      !hud.paletteOpen &&
      !hud.optionsOpen &&
      !hud.optionsIOOpen &&
      !hud.aboutOpen &&
      !hud.keybindOpen &&
      !hud.helpOpen &&
      // JEI 不是 PanelHost 面板（独立挂在 body 上），漏判会让摄影层叠在 JEI 下面
      !this.panels.isJeiOpen() &&
      !this.panels.panelHost.openId
    );
  };

  // ---------------------------------------------------------------- 事件接线

  private wireEvents(): void {
    const { registry, world, journey } = this.worldParts;
    const { player, entities, drops, tntList } = this.entityParts;
    const { survival } = this.survivalParts;
    const { botany, geology, geoQueue, wind, warmth } = this.systemParts;
    const { earth } = { earth: undefined };
    void earth;
    const { particles, sound, isMobile, atlas } = this.base;
    const { coldWave } = this.systemParts;
    const events = this.base.services.events;

    // 火焰引燃播噼啪声，0.15s 节流避免大面积蔓延时刷屏
    let lastCrackleAt = 0;
    events.on('fire:ignite', () => {
      const now = performance.now();
      if (now - lastCrackleAt < 150) return;
      lastCrackleAt = now;
      sound.crackle();
    });
    // 雷暴闪光：低频轰鸣复用爆炸音色
    events.on('weather:lightning', () => {
      sound.thunder();
    });
    // 植物蓄能开花：以粒子反馈「这不是纯装饰」
    events.on('plant:bloom', ({ x, y, z, block }) => {
      const def = registry.get(block);
      const color = atlas.avgColor(def.tiles.side);
      particles.burst(x + 0.5, y + 0.7, z + 0.5, color, 10, 0.3, 1.4);
      particles.burst(x + 0.5, y + 0.8, z + 0.5, [1, 0.93, 0.55], 5, 0.22, 1.1);
      this.systemParts.flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 5 : 8);
    });
    // 破坏花卉：花瓣按花色爆开；非花卉（草丛 / 树苗）不触发
    events.on('block:break', ({ x, y, z, block }) => {
      if (!botany.isFlowerBlock(block)) return;
      const color = atlas.avgColor(registry.get(block).tiles.side);
      this.systemParts.flowerParticles.burstPetals(x + 0.5, y, z + 0.5, color, isMobile ? 8 : 14);
    });
    // 授粉反馈：花朵处一小撮同色花粉 + 蜜蜂身边一点金色微光
    events.on('plant:pollinated', ({ x, y, z, block }) => {
      const color = atlas.avgColor(registry.get(block).tiles.side);
      this.systemParts.flowerParticles.burstPetals(x + 0.5, y + 0.5, z + 0.5, color, 4);
      particles.burst(x + 0.5, y + 0.75, z + 0.5, [1, 0.95, 0.55], 4, 0.2, 1.2);
    });
    events.on('bee:pollinate', ({ x, y, z }) => {
      particles.burst(x + 0.5, y + 0.85, z + 0.5, [1, 0.85, 0.35], 3, 0.15, 0.8);
    });

    // TNT：引燃 → 生成实体；实体倒计时结束 → explode
    events.on('block:ignite', ({ x, y, z }) => {
      tntList.push(new PrimedTnt(world, atlas, registry, this.base.engine.scene, x, y, z, this.explode));
    });

    // 篮球落地反馈由事件解耦：实体层只发事件，音效与粒子在这里订阅
    events.on('basketball:bounce', ({ x, y, z, strength }) => {
      sound.bounce(strength);
      particles.burst(x, y + 0.1, z, [0.92, 0.45, 0.12], Math.min(8, 2 + Math.floor(strength / 4)), 0.16, 1.6);
    });

    // 空手右键工作台 → 打开合成界面
    events.on('crafting:open', () => this.openCrafting('game'));

    // ---- 地质活动：事件 → 分帧改写队列 / 表现 ----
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
      this.hud.toast(`地动预警 · 震级 ${Math.round(magnitude * 100)}%`);
    });
    events.on('geo:tsunami:warning', () => this.hud.toast('海啸预警 · 海水正在退去'));
    events.on('lava:vent:eruption', ({ intensity }) => {
      // 粒子由 LavaSystem 直接发射；事件层只保留高强度提示，避免双倍粒子。
      if (intensity >= 0.85) this.hud.toast('熔岩喷涌！');
    });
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
      this.hud.toast('火山苏醒 · 远离火山口');
    });
    events.on('geo:quake:start', ({ epicenter, intensity, kind }) => {
      const quake = quakeWrites(this.launch.seed ^ 0x51f3, epicenter, intensity, geoSurfaceAt);
      if (kind === 'eruption') {
        const eruption = eruptionWrites(this.launch.seed ^ 0x7a2c, epicenter, intensity, geoSurfaceAt);
        this.enqueueGeoWrites(quake, eruption);
      } else if (kind === 'tsunami') {
        const { persistent, transient } = tsunamiWrites(
          this.launch.seed ^ 0x3d91,
          epicenter,
          1,
          intensity,
          geoSurfaceAt,
        );
        this.enqueueGeoWrites(quake, persistent, transient);
        // 只记录真正入队的波前条目，消退时精确写回 air
        const keep = Math.max(0, GEO.maxWritesPerEvent - quake.length - persistent.length);
        this.systemParts.geoTransient.length = 0;
        this.systemParts.geoTransient.push(...transient.slice(0, keep));
      } else {
        this.enqueueGeoWrites(quake);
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
      if (this.systemParts.geoTransient.length > 0) {
        geoQueue.enqueue(clearTransientWrites(this.systemParts.geoTransient));
        this.systemParts.geoTransient.length = 0;
      }
      this.systemParts.geoDamageAcc.value = 0;
    });

    // 极寒寒潮：预警 / 来袭 / 消退给明确文字反馈
    events.on('cold:wave:warning', () => this.hud.toast('极寒预警：寒潮即将来袭，备好燃料与遮蔽'));
    events.on('cold:wave:start', () => this.hud.toast('极寒来袭：温暖流失加剧，靠近热源或进入室内！'));
    events.on('cold:wave:end', () => this.hud.toast('寒潮消退，气温回升'));

    void player;
    void entities;
    void drops;
    void survival;
    void journey;
    void warmth;
    void wind;
    void coldWave;
    void geology;
  }

  private enqueueGeoWrites(...groups: readonly GeoWrite[][]): void {
    this.systemParts.enqueueGeoWrites(...groups);
  }

  // ---------------------------------------------------------------- 服务装配

  /**
   * 先提供插件依赖的服务（BuiltinDeps / PanelHost / UI / 网络能力）。
   * 必须早于 plugins.enable：内置插件的 setup 通过 TOKENS.BuiltinDeps 取宿主能力，
   * 缺了就会整组 enable 失败（core:autosave / core:hud-feedback 等）。
   */
  provideServices(): void {
    const { services } = this.base;
    const { container } = services;
    const { registry, world } = this.worldParts;
    const { player, entities, drops } = this.entityParts;
    const { survival } = this.survivalParts;
    const { engine, sound, input } = this.base;
    const scheduler = services.scheduler;

    const builtinDeps: BuiltinDeps = {
      hud: this.hud,
      sound,
      player,
      survival,
      registry,
      scene: engine.scene,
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
      // 插件自有的逐帧能力经此复用主调度器；返回注销函数
      addFrameSystem: (spec) => {
        scheduler.add(spec);
        return () => {
          scheduler.remove(spec.name);
        };
      },
      panelHost: this.panels.panelHost,
      get world() {
        return world;
      },
      hotbar: this.survivalParts.hotbar,
      // P5-3：附魔 / 铁砧插件与面板共用同一组实例（种子 + 附魔状态 + 两套装备耐久）
      seed: this.launch.seed,
      enchanting: this.survivalParts.enchanting,
      toolEquipment: this.survivalParts.toolEquipment,
      armorEquipment: this.survivalParts.armorEquipment,
      buzz: this.panels.buzz,
      parseKey,
      syncUseMode: this.syncUseMode,
      markDirty: this.markDirty,
      saveNow: this.saveNow,
      onDeath: () => {
        // 状态机属于会话层，UI / 音效 / 触感由插件负责
        this.panels.photo.exit(false); // 死亡流程接管输入，摄影模式不能在这里恢复指针锁
        this.setMode('dead');
        input.enabled = false;
        input.reset();
        input.exitLock();
        this.panels.touch?.setVisible(false);
        // 死亡时若营火面板还开着，先关掉（不恢复输入，死亡流程已接管）
        if (this.panels.isCampfireOpen()) this.panels.closeCampfire();
        // P8-B：死亡时若信标面板开着，先关掉（暂停态，不恢复输入）
        if (this.panels.isBeaconOpen()) this.panels.closeBeacon();
        if (this.panels.isChestOpen()) this.panels.closeChest();
        // P5-3：死亡时若附魔台 / 铁砧开着，先关掉（内部会把台面物品退回背包）
        if (this.panels.isEnchantingOpen()) this.panels.closeEnchanting();
        if (this.panels.isAnvilOpen()) this.panels.closeAnvil();
        this.saveNow();
      },
    };
    container.provide(TOKENS.BuiltinDeps, builtinDeps);
    this.builtinDeps = builtinDeps;

    container.provide(TOKENS.PanelHost, this.panels.panelHost);

    // v3（PR-1）第三方插件的公开宿主能力：经 scopeServices 按 manifest.permissions 裁剪
    const uiCapabilities: UiCapabilities = {
      registerPanel: (panel) => this.panels.panelHost.register(panel),
      anchor: (name) => this.panels.panelHost.anchor(name),
      decorateSlot: (fn) => this.panels.panelHost.decorateSlot(fn),
      addFrameSystem: (spec) => {
        scheduler.add(spec);
        return () => {
          scheduler.remove(spec.name);
        };
      },
    };
    container.provide(TOKENS.UiCapabilities, uiCapabilities);

    // v3（PR-2）第三方插件的公开网络能力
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
  }

  /** 建 CraftAPI 门面并挂 window（必须在插件启用之后：插件 setup 会注册方块 / 配方） */
  buildApi(): CraftAPI {
    const { services } = this.base;
    const { container, events, plugins, extensions } = services;
    const { registry, world, chunks, sky } = this.worldParts;
    const { player, entities } = this.entityParts;
    const { survival } = this.survivalParts;
    const { botany } = this.systemParts;
    const { engine, input, sound, particles, atlas } = this.base;
    const { settings } = this.launch;
    const hudBundle = this.hudBundle;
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
      wasm: this.wasm,
      extensions,
      photo: this.panels.photo,
      getSaveProvider: () => this.launch.provider,
      setSaveProvider: (p) => {
        this.launch.provider = p;
      },
      input: {
        getBinding: (a) => input.getBinding(a as Parameters<typeof input.getBinding>[0]),
        setBinding: (a, code) => input.setBinding(a as Parameters<typeof input.setBinding>[0], code),
        resetBindings: () => input.resetBindings(),
        get gamepadConnected() {
          return input.gamepadConnected;
        },
      },
      collectSave: this.collectSave,
      applySave: this.applySaveData,
      igniteTnt: (x, y, z) => this.igniteTnt(x, y, z, true),
      onBlockRegistered: () => {
        this.hud.rebuildPalette();
        // 新方块/新纹理会改变网格化的元数据，必须让 Worker 重新加载 config
        chunks.invalidateConfig();
      },
      // 数据表注册（配方 / 熔炼 / 燃料）后重建消费方：JEI 倒排表 + 合成面板配方列表
      rebuildContentIndex: () => {
        this.panels.rebuildJeiIndex();
        this.hud.refreshCrafting();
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
        this.hud.setSound(v);
        persistOptions(settings);
      },
      setVolume: (v) => {
        settings.volume = clamp(v, 0, 100);
        sound.setVolume(settings.volume);
        persistOptions(settings);
      },
      setMusic: (v) => {
        settings.music = v;
        sound.setMusicEnabled(v);
        persistOptions(settings);
      },
      setMusicVolume: (v) => {
        settings.musicVolume = clamp(v, 0, 100);
        sound.setMusicVolume(settings.musicVolume);
        persistOptions(settings);
      },
      getAtmosphere: () => {
        const s = this.systemParts.atmosphere.current;
        return { ...s, seasonMix: { ...s.seasonMix }, wind: { ...s.wind } };
      },
      setInvertY: (v) => {
        settings.invertY = v;
        input.invertY = v;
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
        if (this.panels.touch) this.panels.touch.lookScale = settings.touchSensitivity;
        persistOptions(settings);
      },
      setDebugOverlay: (v) => {
        settings.debugOverlay = v;
        this.state.debugOn = v;
        if (!v) this.hud.setDebug(null);
        persistOptions(settings);
      },
      setGreedy: (v) => {
        settings.greedy = v;
        chunks.greedy = v;
        persistOptions(settings);
      },
      setMesherThreads: (v) => {
        settings.mesherThreads = v;
        if (v === 'auto') chunks.setWorkerPoolSize(chunks.recommendedPoolSize());
        else if (v === 'main') chunks.setWorkerPoolSize(0);
        else chunks.setWorkerPoolSize(v);
        persistOptions(settings);
      },
      setAutosaveInterval: (v) => {
        settings.autosaveInterval = clamp(v, 0, 120);
        persistOptions(settings);
      },
      exportOptions: () => JSON.stringify(settings, null, 2),
      importOptions: (json) => hudBundle.importOptions(json),
      setMode: (m) => this.applyMode(m),
      respawn: () => this.respawn(),
      parseStack: parseKey,
      diagnostics: this.diagnostics.api,
    });

    this.api = api;
    const { aiService } = this.entityParts;
    aiService.setApi(api);
    container.provide(TOKENS.CraftAPI, api);
    (window as unknown as Record<string, unknown>).CraftAPI = api;
    events.emit('service:ready', { services: container.keys() });
    return api;
  }

  /** 注册并启用内置 / mod / Rust 插件，提交暂存差分，恢复熔炉 */
  async enablePlugins(): Promise<void> {
    const { services } = this.base;
    const { plugins } = services;
    const { world, registry } = this.worldParts;
    const { hotbar } = this.survivalParts;
    const { smelting } = this.survivalParts;

    // 内置插件由组装根注册为可信插件：它们需要 BuiltinDeps，而第三方插件即使伪造
    // core: 前缀也无法通过 register() 获得该能力。
    for (const def of builtinPlugins) plugins.registerBuiltin(def);
    await Promise.all(builtinPlugins.map((p) => plugins.enable(p.manifest.id)));

    // Rust 插件 V2（实验性）：与内置插件同批、在首个区块生成前完成注册/启用
    await this.syncRustV2(this.launch.settings.experimental);

    // 构建期合入的数据 mod：走公开 register()，不打 trusted，权限按 manifest 裁剪。
    // 注册位置必须在 commitStagedEdits 与熔炉 degradeUnknownSlots 之前。
    for (const def of modPlugins) plugins.register(def);
    await Promise.all(modPlugins.map((p) => plugins.enable(p.manifest.id)));

    // 插件方块此时已注册：热键栏按完整注册表复解析一次
    if (this.survivalParts.loadedHotbar) {
      hotbar.slots = this.survivalParts.resolveSavedHotbar(this.survivalParts.loadedHotbar);
      hotbar.index = clamp(this.survivalParts.loadedHotbarSlot, 0, 8);
    }

    // 存档 v3 两阶段解析 · 阶段二：插件方块已注册，把暂存的 palette 解析成数字 id
    const stagedResult = world.commitStagedEdits();
    if (stagedResult.unresolved > 0) {
      console.info(
        `[save] ${stagedResult.unresolved} 个方块因缺少对应 mod 暂未解析，已保留原名等待恢复（已解析 ${stagedResult.resolved} 个）`,
      );
    }

    // 熔炉方块实体：恢复各炉的槽位与燃烧 / 进度（判据读存档差分，必须等阶段二提交完）
    const saved = this.saved;
    if (saved?.furnaces) {
      smelting.restore(
        filterFurnaceSaves(
          saved.furnaces.cells,
          world.edits,
          registry.byNameGet('furnace')?.id,
          (x: number, y: number, z: number) => world.canonicalBlockKey(x, y, z),
        ),
      );
    }

    // 熔炉槽的材料合法性校验同样必须推迟到这里：载档时 registry 里还没有 mod 条目
    const furnaceWarnings: string[] = [];
    const degradedSlots = smelting.degradeUnknownSlots(furnaceWarnings);
    if (degradedSlots > 0) {
      console.warn('[save] 熔炉槽降级：', furnaceWarnings);
      const msg = `熔炉里有 ${degradedSlots} 个槽位的材料未注册，已清空`;
      this.loadWarning = this.loadWarning ? `${this.loadWarning}；${msg}` : msg;
    }

    // 汤锅方块实体（农夫乐事）：与熔炉同口径——判据读存档差分、合法性校验推迟到注册完成后
    const { cooking } = this.survivalParts;
    if (saved?.cookingPots) {
      cooking.restore(
        filterPotSaves(
          saved.cookingPots.cells,
          world.edits,
          registry.byNameGet('cooking_pot')?.id,
          (x: number, y: number, z: number) => world.canonicalBlockKey(x, y, z),
        ),
      );
    }
    const potWarnings: string[] = [];
    const degradedPots = cooking.degradeUnknown(potWarnings);
    if (degradedPots > 0) {
      console.warn('[save] 汤锅降级：', potWarnings);
      const msg = `汤锅里有 ${degradedPots} 项材料未注册，已清空`;
      this.loadWarning = this.loadWarning ? `${this.loadWarning}；${msg}` : msg;
    }
    // 箱子方块实体（基础体验还原工程 第二轮）：与熔炉 / 汤锅同口径
    const { chests } = this.survivalParts;
    if (saved?.chests) {
      chests.restore(
        filterChestSaves(
          saved.chests.cells,
          world.edits,
          registry.byNameGet('chest')?.id,
          (x: number, y: number, z: number) => world.canonicalBlockKey(x, y, z),
        ),
      );
    }
    const chestWarnings: string[] = [];
    const degradedChests = chests.degradeUnknown(
      (material) => itemDef(material) !== undefined || registry.byNameGet(material) !== undefined,
      chestWarnings,
    );
    if (degradedChests > 0) {
      console.warn('[save] 箱子降级：', chestWarnings);
      const msg = `箱子里有 ${degradedChests} 格物品未注册，已清空`;
      this.loadWarning = this.loadWarning ? `${this.loadWarning}；${msg}` : msg;
    }
    // 画仓库（绘画台与画，1.6.9）：与熔炉 / 汤锅同口径，旧档缺省即无画
    if (saved?.paintings) {
      this.paintings.restore(saved.paintings);
    }
    // P6 展示框：与画同口径，旧档缺省即无框
    if (saved?.itemFrames) {
      this.itemFrames.restore(saved.itemFrames);
    }
    if (saved?.armorStands) {
      this.armorStands.restore(saved.armorStands);
    }
    // P8-B 信标选择：先于区块扫描恢复，信标被发现后即按选择生效
    if (saved?.beacons) {
      this.beacons.restore(saved.beacons);
    }
  }

  /** 载入告警（存档过旧 / 损坏 / 熔炉降级），启动末尾以 toast 展示 */
  loadWarning: string | null;

  private async syncRustV2(on: boolean): Promise<void> {
    const { container, plugins } = this.base.services;
    try {
      if (on && !this.rustV2Registered) {
        if (!container.has(TOKENS.RustV2Services)) {
          container.provide(
            TOKENS.RustV2Services,
            createRustV2Services((id: string, fn: string, args: readonly number[]) =>
              this.wasm.callModule(id, fn, args),
            ),
          );
        }
        for (const def of rustV2Plugins) plugins.registerBuiltin(def);
        this.rustV2Registered = true;
        await Promise.all(rustV2Plugins.map((p) => plugins.enable(p.manifest.id)));
      } else if (!on && this.rustV2Registered) {
        for (const def of [...rustV2Plugins].reverse()) {
          if (plugins.get(def.manifest.id)) plugins.unload(def.manifest.id, true);
        }
        this.rustV2Registered = false;
      }
    } catch (e) {
      // 实验性特性：启用失败只告警、回滚注册，不阻断主程序，也不产生 unhandled rejection
      console.warn('[rust-v2] 实验插件同步失败，已回滚', e);
      if (this.rustV2Registered) {
        for (const def of [...rustV2Plugins].reverse()) {
          if (plugins.get(def.manifest.id)) plugins.unload(def.manifest.id, true);
        }
        this.rustV2Registered = false;
      }
    }
  }

  setExperimental = (v: boolean): void => {
    const { settings } = this.launch;
    settings.experimental = v;
    persistOptions(settings);
    // off/force 优先级由运行时结合 wasmParam 统一解析，其余走自适应
    this.wasm.setEnabled(v);
    this.base.services.plugins.setExperimental(v);
    void this.syncRustV2(v);
    this.hud.toast(v ? '已进入实验性内容：WASM 内核已启用' : '实验性内容已关闭：回到纯 JS 内核');
  };

  /** 横屏模式（由 hud.ts 的 controller 实现，session 只需转发） */
  applyLandscape: (v: boolean, fromGesture?: boolean) => void = () => {};

  /** 启动末尾：预载出生点 → 标题全景 / 直接进世界 */
  async startup(): Promise<void> {
    const { chunks } = this.worldParts;
    const { player, entities } = this.entityParts;
    const { hud } = this;
    // 启动期先收起标题屏：加载页独占画面，生成结束后标题再淡入，
    // 避免「标题被半透明加载层压着 → 加载层消失 → 标题又淡入一次」的两段式抖动。
    hud.showTitle(false);
    hud.setLoading(0, '生成地形…');
    await chunks.initialLoad(0, 0, this.worldParts.startupRadius, (p) => hud.setLoading(p * 0.92));
    this.startupResidentCount = chunks.residentCount;
    if (!this.saved) player.spawn();
    for (let i = 0; i < 5; i++) entities.trySpawnNear(player.pos);
    hud.setLoading(null);
    if (this.launch.pendingAutoStart) {
      // 「创建新的世界」→ 清档 → reload：直接进入刚创建的世界
      await this.startGame(false);
    } else {
      hud.showTitle(true);
    }
    if (this.loadWarning) hud.toast(this.loadWarning);
  }

  /** 组装当前会话的完整错误报告（环境 + 错误库 + 诊断 + 性能 + 日志） */
  errorReport(): ErrorReportBundle {
    return buildSessionErrorReport({
      services: this.base.services,
      diagnostics: this.diagnostics,
      environment: () => this.reportEnvironment(),
    });
  }

  /** 错误报告附带的世界 / 启动上下文（复现问题所需） */
  private reportEnvironment(): Record<string, unknown> {
    const { launch } = this;
    return {
      ...collectEnvironment(),
      seed: launch.seed,
      gameMode: this.gameMode,
      worldType: launch.worldType,
      terrainMode: launch.terrainMode,
      generatorVersion: launch.generatorVersionText,
      generatorVersionId: launch.generatorVersion.id,
      generatorVersionFamily: launch.generatorVersion.family,
      generatorVersionStable: launch.generatorVersion.stable,
      renderDistance: launch.settings.renderDistance,
      devTools: launch.settings.devTools,
    };
  }

  /** 完整错误报告的纯文本形式（便于贴进 Issue / 日志） */
  errorReportText(): string {
    return formatErrorReportText(this.errorReport());
  }

  debugHooks(): Record<string, unknown> {
    const { world, chunks, sky, registry, journey } = this.worldParts;
    const { player, entities, drops, arrows, falling, tntList, paintings, itemFrames, armorStands, beacons } =
      this.entityParts;
    const { survival, smelting, cooking } = this.survivalParts;
    const { chests } = this.survivalParts;
    const {
      weather,
      cold,
      coldWave,
      geology,
      geoQueue,
      botany,
      fire,
      fluids,
      paintingRenderer,
      itemFrameRenderer,
      armorStandRenderer,
      beaconBeamRenderer,
    } = this.systemParts;
    const { engine, input, atlas, sound, particles, services, weatherParticles } = this.base;
    const { hud } = this;
    const self = this;
    return {
      get mode() {
        return self.mode;
      },
      get gameMode() {
        return self.survivalParts.survival.mode;
      },
      get startupRadius() {
        return self.worldParts.startupRadius;
      },
      get startupResidentCount() {
        return self.startupResidentCount;
      },
      engine,
      player,
      world,
      chunks,
      sky,
      input,
      hud,
      entities,
      /** P6 装饰实体：仓库 / 渲染器直出，供冒烟脚本断言摆放、渲染产物与存档快照 */
      paintings,
      itemFrames,
      armorStands,
      /** P8-A 信标：仓库 / 光束渲染器直出，供冒烟脚本断言激活与光柱产物 */
      beacons,
      paintingRenderer,
      itemFrameRenderer,
      armorStandRenderer,
      beaconBeamRenderer,
      saveSnapshot: () => self.collectSave(),
      atlas,
      registry,
      sound,
      particles,
      tntList,
      survival,
      drops,
      botany,
      falling,
      arrows,
      fire,
      fluids,
      smelting,
      cooking,
      chests,
      weather,
      cold,
      coldWave,
      weatherParticles,
      photo: this.panels.photo,
      worldType: this.launch.worldType,
      terrainMode: this.launch.terrainMode,
      /** 测试钩子：强制天气（null 恢复历法推导） */
      weatherSetForced: (kind: WeatherKind | null) => {
        weather.forced = kind;
      },
      /** 测试钩子：强制寒潮阶段（null 恢复按 seed + 天数推导） */
      coldWaveSetForced: (phase: ColdWavePhase | null) => {
        coldWave.forced = phase;
      },
      geology,
      /** 测试钩子：强制地质阶段（null 恢复按 seed + 天数推导） */
      geologySetForced: (phase: GeoPhase | null) => {
        geology.forced = phase;
      },
      /** 测试钩子：当前分帧写入队列剩余条目 */
      geoQueueLength: () => geoQueue.length,
      services: services.container,
      events: services.events,
      plugins: services.plugins,
      api: this.api,
      wasm: this.wasm,
      perf: services.perf,
      scheduler: services.scheduler,
      log: services.log,
      errors: services.errors,
      errorReport: () => self.errorReport(),
      errorReportText: () => self.errorReportText(),
      perfReport: () => services.perf.report(),
      schedulerStats: () => services.scheduler.stats(),
      diagnostics: this.diagnosticsRunner.runner,
      diagnosticsReport: () => this.diagnosticsRunner.runner.run(),
      dispose: () => undefined,
      chunkStats: () => ({
        generated: world.generatedCount,
        regenerated: world.regeneratedCount,
        resident: chunks.residentCount,
        maxResident: chunks.maxResident,
        apply: chunks.meshApplyStats,
        time: world.time,
      }),
      startGame: (cont: boolean) => this.startGame(cont),
      newWorld: (
        s?: number,
        m?: GameMode,
        wt?: WorldTypeOrDescriptor,
        tm?: 'heightfield' | 'density',
        gv?: GeneratorVersionId,
      ) => this.newWorld(s, m, wt, tm, gv),
      selectSlot: (i: number) => this.selectSlot(i),
      igniteTnt: (x: number, y: number, z: number) => this.igniteTnt(x, y, z, true),
      explode: this.explode,
      openMenu: () => this.openMenu(),
      resumeGame: () => this.resumeGame(),
      respawn: () => this.respawn(),
      toggleGameMode: () => this.toggleGameMode(),
      openCrafting: (from: 'game' | 'menu') => this.openCrafting(from),
      closeCrafting: () => this.closeCrafting(),
      /** 测试钩子：JEI 面板（实验设置默认关，这里直接开启以覆盖禁用输入下的关闭键） */
      jeiOpen: () => {
        this.launch.settings.jei = true;
        this.panels.openJei();
      },
      jeiIsOpen: () => this.panels.isJeiOpen(),
      /** 测试钩子：剩余区块收敛状态 */
      refreshTitle: () => hud.refreshTitleButtons(!!this.saved, this.survivalParts.survival.mode),
      journey,
    };
  }

  /** 帧循环需要的只读访问器（避免 frame 模块依赖 session 内部字段） */
  get debugOn(): boolean {
    return this.state.debugOn;
  }

  /** beforeunload / pagehide 是否禁止反写存档（新世界 / 导入后 reload 期间） */
  get suppressUnload(): boolean {
    return this.suppressUnloadSave;
  }

  /** 每帧 UI 后段逻辑：光照 uniform / 高亮 / 裂纹 / 生存条 / 行星旅程 / 自动保存 / F3 */
  updateUiFrame(dt: number): void {
    const { chunks, world, journey, sky, registry } = this.worldParts;
    const { player, entities } = this.entityParts;
    const { survival } = this.survivalParts;
    const { weather, coldWave } = this.systemParts;
    const { sound } = this.base;
    const hud = this.hud;
    const { highlight, crack } = this.panels;

    // 昼夜强度写进区块 shader；基值由 Sky 按太阳高度给出，天气变暗因子与实体光共用同一函数
    // 区块光与实体光必须乘同一个天气因子（sky.ts 的契约）：
    // 天气快照每帧写入，但 Sky.update 读的是上一帧那份，两边各取一份会在天气切换帧差出一大截。
    const daylight = sky.lightBase * sky.weatherFactorUsed;
    chunks.lightUniform.value = daylight;
    chunks.sunTint.value.copy(sky.sunTint);
    // 高度场光线追踪太阳阴影：方向与强度每帧跟随太阳，高度场本身按 1s / 移动 8 格重建。
    // 太阳贴近地平线时高度场误差会被放大成长条纹，强度按高度角淡入（见 sunShadows.ts）。
    const shadowUniforms = chunks.sunShadowUniforms;
    if (shadowUniforms) {
      sky.sunDirection(shadowUniforms.uShadowSunDir.value);
      shadowUniforms.uShadowStrength.value = sunShadowStrength(shadowUniforms.uShadowSunDir.value.y, daylight);
      const shadowX = player.pos.x;
      const shadowZ = player.pos.z;
      this.shadowAcc += dt;
      const moved = Math.hypot(shadowX - this.shadowCenterX, shadowZ - this.shadowCenterZ);
      const shadowActive = this.mode === 'playing' || this.mode === 'paused' || this.mode === 'dead';
      if (shadowActive && (this.shadowAcc >= 1 || moved >= 8)) {
        this.shadowAcc = 0;
        this.shadowCenterX = shadowX;
        this.shadowCenterZ = shadowZ;
        chunks.updateSunShadows(shadowX, shadowZ);
      }
    }
    const eyeX = Math.floor(player.pos.x);
    const eyeY = Math.floor(player.pos.y + 1.62);
    const eyeZ = Math.floor(player.pos.z);
    const skyL = world.getSkyLight(eyeX, eyeY, eyeZ) / 15;
    const blockL = world.getBlockLight(eyeX, eyeY, eyeZ) / 15;
    player.heldMaterial.color.setScalar(0.12 + 0.88 * Math.max(skyL * daylight, blockL)).multiply(sky.sunTint);
    const hlShape = player.target ? registry.get(player.target.block).shape : '';
    const hlTarget =
      this.mode === 'playing' &&
      !this.panels.photo.active &&
      player.target &&
      hlShape !== 'cross' &&
      hlShape !== 'slab' &&
      hlShape !== 'candle' &&
      hlShape !== 'layer'
        ? player.target
        : null;

    highlight.set(hlTarget);
    const uw = this.mode === 'playing' && player.eyeInWater;
    if (uw && !this.wasUnderwater) sound.splash();
    this.wasUnderwater = uw;
    hud.setUnderwater(uw);
    // 天空的水下大气：暂停时保持入水状态（sky.update 暂停期间不推进），回档后不闪烁
    sky.setUnderwater(player.eyeInWater && (this.mode === 'playing' || this.mode === 'paused'));
    if (this.mode === 'playing' || this.mode === 'paused' || this.mode === 'dead') {
      // HUD 生存条：数值变化慢，15Hz 足够；?perf=off 每帧更新
      this.hudStatsAcc += dt;
      if (this.hudStatsInterval === 0 || this.hudStatsAcc >= this.hudStatsInterval) {
        this.hudStatsAcc = 0;
        this.hud.setSurvival({
          ...survival,
          weather: weather.current.kind,
          wave: { phase: coldWave.current.phase, intensity: this.systemParts.coldWaveIntensity() },
        } as never);
        // 经验条：与生存条同一刷新节拍（等级 / 进度由总经验实时推导）
        this.hud.setExperience(
          survival.mode === 'survival' ? survival.level : 0,
          survival.mode === 'survival' ? survival.levelProgress : 0,
        );
      }
      const mining =
        this.mode === 'playing' && player.miningProgress !== null && player.miningBlock
          ? {
              progress: player.miningProgress,
              block: player.miningBlock,
              stage: quantizeCrackStage(player.miningProgress),
              targetKey: blockKey(hlTarget?.x ?? 0, hlTarget?.y ?? 0, hlTarget?.z ?? 0),
            }
          : null;
      // 挖掘反馈：HUD 辅助绿条已移除（P4-C），只保留 3D 裂痕贴片的阶段/目标更新
      const crackKey = mining && hlTarget ? `${mining.targetKey}:${mining.stage}` : '';
      if (crackKey !== this.lastCrackKey) {
        this.lastCrackKey = crackKey;
        crack.set(mining && hlTarget ? hlTarget : null, mining?.stage ?? 0);
      }
    } else {
      this.lastCrackKey = '';
      crack.set(null, 0);
    }
    if (this.mode === 'playing') {
      // 行星式内容更新：流星雨之夜——窗口首日 toast 一次并广播（含当前极光强度，无限世界恒 0）
      const shower = meteorShowerAt(this.worldParts.generator.seed, sky.dayCount);
      const showerId = Math.floor(sky.dayCount / STARFALL_PERIOD_DAYS);
      if (shower.active && this.starfallAnnouncedShower !== showerId) {
        this.starfallAnnouncedShower = showerId;
        const aurora = auroraIntensityAt(
          world.planet.enabled ? world.planet.latitude(player.pos.z) : null,
          1 - sky.daylight,
        );
        this.base.services.events.emit('sky:starfall', { day: sky.dayCount, intensity: shower.intensity, aurora });
        hud.toast(shower.intensity >= 0.8 ? '流星雨今夜降临！星空格外明亮' : '流星雨今夜降临');
        this.markDirty();
      }
      // 岩浆喷涌：全球窗口首日 toast 一次并广播（单口喷涌由 LavaSystem 按口相位触发）
      const lavaEruption = lavaEruptionAt(this.worldParts.generator.seed, sky.dayCount);
      const lavaEruptionId = Math.floor(sky.dayCount / LAVA_PERIOD_DAYS);
      if (this.launch.settings.weather && lavaEruption.active && this.lavaAnnouncedEruption !== lavaEruptionId) {
        this.lavaAnnouncedEruption = lavaEruptionId;
        this.base.services.events.emit('lava:eruption', {
          day: sky.dayCount,
          intensity: lavaEruption.intensity,
        });
        hud.toast(
          lavaEruption.intensity >= 0.85 ? '熔岩喷涌来袭！岩浆湖 / 喷涌口活跃' : '熔岩喷涌季开始，地下岩浆活跃',
        );
        this.markDirty();
      }
      // 溶洞更新：溶洞滴水季——窗口首日 toast 一次并广播（地下河水位随强度抬升）
      const flow = karstFlowAt(this.worldParts.generator.seed, sky.dayCount);
      const flowId = Math.floor(sky.dayCount / KARST_FLOW_PERIOD_DAYS);
      if (flow.active && this.karstAnnouncedFlow !== flowId) {
        this.karstAnnouncedFlow = flowId;
        this.base.services.events.emit('cave:karstflow', {
          day: sky.dayCount,
          intensity: flow.intensity,
          riverLevel: flow.riverLevel,
        });
        hud.toast(flow.intensity >= 0.8 ? '溶洞滴水渐密，地下河水位上涨' : '溶洞滴水季来临，石乳渐长');
        this.markDirty();
      }
      if (world.planet.enabled) {
        this.journeyAcc += dt;
        if (this.journeyAcc >= 0.25) {
          this.journeyAcc = 0;
          const result = journey.update(player.pos.x, player.pos.z);
          if (result.entered !== null) {
            this.base.services.events.emit('planet:sector', { index: result.entered, visited: journey.visitedSectors });
            this.markDirty();
          }
          for (const line of result.completed) {
            this.base.services.events.emit('planet:journey', { line, completed: journey.completedLines });
            hud.toast(line.startsWith('lat:') ? '纬线环游完成！你已绕行星一周' : '经线环游完成！你已跨越所有经度扇区');
            sound.ding();
            this.markDirty();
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
      this.tickSave(dt);
      this.debugAcc += dt;
      if (this.state.debugOn && this.debugAcc > 0.2) {
        this.debugAcc = 0;
        hud.setDebug(this.diagnostics.debugText());
      }
    }
    void entities;
  }

  /**
   * 启动时的设置推送（原装配根 924-952 的精确内容）。
   *
   * 与 `applyAllSettings` 的区别：这里**不碰**网格化线程 / 贪心合并 / 横屏 / 实验开关——
   * 这几项在构造期已由 URL 参数（?mesher / ?greedy / ?workers）或 launch 阶段决定，
   * 启动时再推一遍会把调试覆盖项冲掉（`?mesher=main` 会退回 Worker 池）。
   * 重置 / 导入设置才走完整的 `applyAllSettings`。
   */
  applyStartupSettings(): void {
    const { settings } = this.launch;
    const { engine, input, sound, particles } = this.base;
    const { chunks, sky } = this.worldParts;
    const { player } = this.entityParts;
    const { survival } = this.survivalParts;
    const { entities, falling } = this.entityParts;
    const {
      botany,
      fire,
      lava,
      weather,
      coldWave,
      heatWave,
      dustStorm,
      sandStorm,
      geology,
      flowerParticles,
      leafParticles,
    } = this.systemParts;

    engine.camera.fov = settings.fov;
    engine.camera.updateProjectionMatrix();
    input.sensitivity = settings.sensitivity;
    input.invertY = settings.invertY;
    sound.setEnabled(settings.sound);
    sound.setVolume(settings.volume);
    sound.setMusicEnabled(settings.music);
    sound.setMusicVolume(settings.musicVolume);
    chunks.setRenderDistance(settings.renderDistance);
    particles.enabled = settings.particles;
    flowerParticles.enabled = settings.particles;
    leafParticles.enabled = settings.particles;
    player.viewBob = settings.viewBob;
    player.autoJump = settings.autoJump;
    chunks.setGenThreads(settings.genThreads);
    // 实验性玩法初始值（从 localStorage / 存档还原后立即推送到子系统）
    botany.setTickSpeed(settings.randomTickSpeed);
    sky.advanceTime = settings.doDaylightCycle;
    survival.keepInventory = settings.keepInventory;
    entities.allowSpawn = settings.doMobSpawning;
    entities.villageEnabled = settings.villageContent;
    sky.setCloudsEnabled(settings.showClouds);
    falling.enabled = settings.blockGravity;
    fire.enabled = settings.fireSpread;
    lava.enabled = settings.weather;
    weather.enabled = settings.weather;
    coldWave.enabled = settings.weather && settings.coldWave;
    heatWave.enabled = settings.weather && settings.heatWave;
    dustStorm.enabled = settings.weather && settings.dustStorm;
    sandStorm.enabled = settings.weather && settings.sandStorm;
    geology.enabled = settings.weather && settings.geology;
    chunks.transparentSortEnabled = settings.sortTransparent;
    // 原版 UI 主题：纯 CSS 切换，启动时必须应用（默认开启），否则开关初态与持久化不一致
    document.getElementById('ui')?.classList.toggle('vanilla-ui', settings.vanillaUI);
  }

  /** 自动保存计量 */
  tickSave(dt: number): void {
    this.saveAcc += dt;
    if (
      this.launch.settings.autosaveInterval > 0 &&
      this.saveAcc > this.launch.settings.autosaveInterval &&
      this.dirtySave
    ) {
      this.saveNow();
    }
  }

  /** 清理：页面卸载 */
  teardown(): void {
    this.panels.photo.dispose();
    this.diagnosticsRunner.runner.dispose();
    this.worldParts.chunks.dispose();
    this.base.engine.dispose();
  }
}

type WorldTypeOrDescriptor = import('../world/worldTypes').WorldType | WorldDescriptor;
