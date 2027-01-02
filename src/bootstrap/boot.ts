/**
 * 装配根（composition root）。
 *
 * 只负责「按顺序建对象、把 parts 串起来、注册帧系统、启动」——所有领域逻辑都在
 * 各自的模块里。这里的每一行都是构造 / 装配，不含业务分支（除启动时的失败兜底）。
 *
 * 顺序约束（改动前必读）：
 * 1. Engine 必须最先建（渲染器参数只能在上下文创建时决定）；
 * 2. launch 决定设置 / 种子 / 世界类型，必须在 World 之前；
 * 3. WASM 自检必须在 DefaultGenerator 之前完成；
 * 4. 运行系统（systems）不依赖 HUD，先于 HUD 构造，避免 HUD 回调里的系统引用悬空；
 * 5. 插件必须在 commitStagedEdits 与熔炉降级之前注册 / 启用（否则 mod 方块被判未知）；
 * 6. 帧系统必须在 initialLoad 之前注册（标题屏全景就要跑天气 / 风 / 生物）。
 */

import { loadOptions } from '../core/options';
import { createBench } from '../diagnostics/bench';
import { clearModelResourceCache } from '../entity/modelResources';
import { probeRendererCapability } from '../gfx/rendererFactory';
import { TouchControls } from '../input/touch';
import { inventoryKeyToMaterial, type MaterialId, materialToStack } from '../player/crafting';
import type { CraftingHost, CraftingMaterial } from '../ui/crafting';
import { buildBase, buildWasm } from './base';
import type { BootstrapCtx } from './ctx';
import { buildDevtools } from './devtools';
import { buildEntities } from './entities';
import { registerFrameSystems } from './frame';
import { buildHud, createLandscapeController, type HudCommands, type UiMutableState } from './hud';
import { resolveLaunch } from './launch';
import { buildPanels, type PanelHooks } from './panels';
import { GameSession } from './session';
import { buildSurvival } from './survival';
import { buildSystems } from './systems';
import { buildWorld } from './world';

export async function boot(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('缺少 #app 挂载点');

  // 后端决策发生在 Engine 构造期，早于 resolveLaunch；实验开关只来自 localStorage，
  // 用 loadOptions() 预读与 launch 的 settings.experimental 同源，不会引入第二份真源。
  const opts = loadOptions();
  // 真实适配器探测在 Engine 构造之前完成；boot 本就是 async，不引入第二份真源
  const probedCapability = await probeRendererCapability();
  const base = buildBase(app, opts.experimental, opts.webgpuRollout, probedCapability);
  if (!base) return; // WebGL 不可用，降级文案已写入 uiRoot

  const query = new URLSearchParams(location.search);
  const launch = await resolveLaunch({
    isMobile: base.isMobile,
    perfProfile: base.perfProfile,
    benchMode: base.benchMode,
    query,
  });
  const { settings } = launch;
  // 插件服务在 launch 之后即存在：实验开关要在建塔前同步，闭包 / WASM 载体据此门控
  base.services.plugins.setExperimental(settings.experimental);

  const wasm = buildWasm(base, settings);

  const ctx: BootstrapCtx = {
    engine: base.engine,
    services: base.services,
    settings,
    atlas: base.atlas,
    input: base.input,
    particles: base.particles,
    weatherParticles: base.weatherParticles,
    wasm,
    perfProfile: base.perfProfile,
    benchMode: base.benchMode,
    aaParam: base.aaParam,
  };

  const worldParts = buildWorld(ctx, base, launch);
  const survivalParts = buildSurvival(ctx, worldParts, launch);
  const entityParts = buildEntities(ctx, base, worldParts, survivalParts, launch);

  // 触控层先于 HUD：HUD 的设置回调需要写 touch.lookScale
  const touch = base.isMobile ? new TouchControls(base.input, base.uiRoot, base.engine.renderer.domElement) : null;
  touch?.setVisible(false);

  // HUD 命令表：先留空，由 GameSession 构造时填充（回调只在运行期被调用）
  const cmd = {} as HudCommands;

  // 合成宿主：UI 只认材料标识，生存状态只认背包键，转换全部收在这里
  const craftingHost = createCraftingHost({
    survival: survivalParts.survival,
    getRegistry: () => worldParts.registry,
    toast: (m) => cmd.toast(m),
    closeCrafting: () => cmd.closeCrafting(),
    event: (type, payload) => base.services.events.emit(type as never, payload as never),
    click: (hz) => base.sound.click(hz),
  });

  const state: UiMutableState = {
    debugOn: settings.debugOverlay,
    texturePackName: '经典（程序化）',
    texturePackImportSeq: 0,
    texturePackImportQueue: Promise.resolve(),
  };

  let session!: GameSession;

  // 运行系统不依赖 HUD：`isPlayerBusy` 走 session 延迟取值（营火面板打开时豁免火焰灼伤）
  const systemParts = buildSystems(ctx, base, worldParts, survivalParts, entityParts, launch, {
    isPlayerBusy: () => session?.panels.isCampfireOpen() ?? false,
  });

  const landscape = createLandscapeController({ hud: () => hudBundle.hud, isMobile: base.isMobile });

  const hudBundle = buildHud({
    uiRoot: base.uiRoot,
    atlas: base.atlas,
    registry: worldParts.registry,
    hotbar: survivalParts.hotbar,
    isMobile: base.isMobile,
    generatorVersionText: launch.generatorVersionText,
    settings,
    mobileDefaults: launch.mobileDefaults,
    engine: base.engine,
    input: base.input,
    sound: base.sound,
    particles: base.particles,
    flowerParticles: systemParts.flowerParticles,
    leafParticles: systemParts.leafParticles,
    paintingIcons: systemParts.paintingIcons,
    chunks: worldParts.chunks,
    sky: worldParts.sky,
    player: entityParts.player,
    survival: survivalParts.survival,
    entities: entityParts.entities,
    aiService: entityParts.aiService,
    falling: entityParts.falling,
    fire: systemParts.fire,
    lava: systemParts.lava,
    weather: systemParts.weather,
    coldWave: systemParts.coldWave,
    heatWave: systemParts.heatWave,
    dustStorm: systemParts.dustStorm,
    sandStorm: systemParts.sandStorm,
    geology: systemParts.geology,
    botany: systemParts.botany,
    touch,
    state,
    cmd,
    craftingHost,
    onLandscape: (v, fromGesture) => landscape.apply(v, fromGesture),
  });

  const panelHooks: PanelHooks = {
    pauseForPanel: () => session.pauseForPanel(),
    resume: () => session.resumeGame(),
    showMenu: (v) => session.hud.showMenu(v),
    markDirty: () => session.markDirty(),
    toast: (m) => session.hud.toast(m),
    canEnterPhoto: () => session.canEnterPhoto(),
    isSurvival: () => survivalParts.survival.isSurvival,
    isPlaying: () => session.isPlaying(),
  };

  const panels = buildPanels({
    uiRoot: base.uiRoot,
    engine: base.engine,
    input: base.input,
    atlas: base.atlas,
    registry: worldParts.registry,
    world: worldParts.world,
    chunks: worldParts.chunks,
    sky: worldParts.sky,
    weather: systemParts.weather,
    player: entityParts.player,
    survival: survivalParts.survival,
    smelting: survivalParts.smelting,
    cooking: survivalParts.cooking,
    chests: survivalParts.chests,
    enchanting: survivalParts.enchanting,
    toolEquipment: survivalParts.toolEquipment,
    armorEquipment: survivalParts.armorEquipment,
    drops: entityParts.drops,
    entities: entityParts.entities,
    paintings: entityParts.paintings,
    paintingRenderer: systemParts.paintingRenderer,
    itemFrames: entityParts.itemFrames,
    itemFrameRenderer: systemParts.itemFrameRenderer,
    armorStands: entityParts.armorStands,
    armorStandRenderer: systemParts.armorStandRenderer,
    beacons: entityParts.beacons,
    sound: base.sound,
    events: base.services.events,
    hud: hudBundle.hud,
    craftingHost,
    settings,
    isMobile: base.isMobile,
    seed: launch.seed,
    touch,
    hooks: panelHooks,
  });

  session = new GameSession({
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
    paintings: entityParts.paintings,
    itemFrames: entityParts.itemFrames,
    armorStands: entityParts.armorStands,
    beacons: entityParts.beacons,
  });
  session.applyLandscape = landscape.apply;

  // 经验反馈（基础体验还原工程 第二轮）：绿色粒子 + 升级提示
  base.services.events.on('experience:change', (p) => {
    if (!p || p.gained <= 0) return;
    const pp = entityParts.player.pos;
    base.particles.burst(pp.x, pp.y + 1.0, pp.z, [0.55, 0.95, 0.35], Math.min(12, 3 + Math.floor(p.gained)), 0.25, 1.4);
    if (p.leveledUp) {
      base.sound.ding();
      hudBundle.hud.toast(`等级提升！Lv.${p.level}`);
    }
  });

  // 开发者工具面板：只读观测，不暂停游戏，由 settings.devTools / F3 控制显隐
  const devtools = buildDevtools({
    settings,
    services: {
      log: base.services.log,
      errors: base.services.errors,
      perf: base.services.perf,
      plugins: base.services.plugins,
      events: base.services.events,
      scheduler: base.services.scheduler,
    },
    diagnostics: {
      runner: session.diagnostics.runner,
      snapshot: session.diagnostics.snapshot,
    },
    errorReport: () => session.errorReport(),
  });
  base.uiRoot.appendChild(devtools.root);
  session.devTools = devtools;

  // 宿主能力必须先 provide：内置插件的 setup 通过 TOKENS.BuiltinDeps 取 HUD / 存档钩子
  session.provideServices();
  // CraftAPI 也要在插件之前提供：插件 setup 通过 TOKENS.CraftAPI 取门面
  session.buildApi();
  // 插件先启用：mod 方块进注册表后，才能安全地解析暂存差分与熔炉槽位
  await session.enablePlugins();

  // HUD 首屏状态（标题按钮的「继续游戏」依赖存档存在与否）
  hudBundle.hud.setFlyActive(entityParts.player.fly);
  hudBundle.hud.refreshTitleButtons(!!session.saved, session.saved?.mode);
  landscape.apply(settings.landscapeMode, false);
  // 启动推送：不含网格化线程 / 贪心 / 横屏（这几项由 URL 或 launch 已决定）
  session.applyStartupSettings();

  registerFrameSystems({
    base,
    launch,
    worldParts,
    survivalParts,
    entityParts,
    systemParts,
    panels,
    session,
    state,
  });

  await session.startup();
  base.engine.start();
  session.diagnostics.runner.start();

  // D5 真机基准：进入世界后启动 35 秒采样环，结果挂到 __mcBench 与覆盖层
  if (base.benchMode) {
    await session.startGame(false);
    const bench = createBench({
      engine: base.engine,
      player: entityParts.player,
      input: base.input,
      chunks: worldParts.chunks,
      scheduler: base.services.scheduler,
      version: (await import('../core/version')).VERSION,
      seed: launch.seed,
      perfProfile: base.perfProfile,
    });
    (window as unknown as Record<string, unknown>).__mcBench = bench;
    bench.start();
  }

  // H02：beforeunload 阶段浏览器不等待异步 IndexedDB 事务提交，大概率丢档。
  // 改为 pagehide + visibilitychange 双触发，并同步双写 localStorage 镜像兜底。
  const unloadSave = () => {
    if (session.suppressUnload || launch.saveBlocked) return;
    if (session.mode !== 'playing' && session.mode !== 'paused') return;
    try {
      localStorage.setItem('minecraft-ts-save-v1-unload', JSON.stringify(session.collectSave()));
    } catch {
      /* 配额超限：IndexedDB 路径仍在尝试 */
    }
    session.saveNow();
  };
  addEventListener('pagehide', unloadSave);
  document.addEventListener('visibilitychange', () => {
    const hidden = document.hidden;
    base.sound.setBackgrounded(hidden);
    if (!hidden) return;
    if (session.mode === 'playing' || session.mode === 'paused') unloadSave();
    if (session.mode === 'playing') session.openMenu();
  });

  // M05：顶层资源释放（Worker / 网格几何 / 材质 / 渲染器）。
  // bfcache 恢复的页面仍需要这些资源，因此 persisted=true 的 pagehide 不释放。
  const teardown = () => {
    session.teardown();
    base.disposeObservability();
    // 实体共享模型资源（geometry / material / texture）由 modelResources 缓存，
    // 页面卸载时统一释放，避免每个实例离场重复 dispose 共享引用。
    clearModelResourceCache();
  };
  addEventListener('pagehide', (e) => {
    if (!(e as PageTransitionEvent).persisted) teardown();
  });

  // ---- 内部调试钩子（自动化测试 / 控制台把玩用）----
  const hooks = session.debugHooks();
  hooks.dispose = teardown;
  (window as unknown as Record<string, unknown>).__mc = hooks;
}

/**
 * 合成宿主：把 SurvivalState 的背包键与合成核心的材料标识互相转换。
 * UI 只认材料标识（方块名 / 'item:xxx'），生存状态只认 'b:<id>' / 'i:<name>'。
 */
function createCraftingHost(deps: {
  survival: import('../player/survival').SurvivalState;
  getRegistry: () => import('../world/blocks').BlockRegistry;
  toast: (m: string) => void;
  closeCrafting: () => void;
  event: (type: string, payload: unknown) => void;
  click: (hz: number) => void;
}): CraftingHost {
  const { survival } = deps;
  return {
    getMaterials(): CraftingMaterial[] {
      const registry = deps.getRegistry();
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
      const stack = materialToStack(material, deps.getRegistry());
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      if (survival.countKey(key) <= 0) return false;
      survival.consume(stack, 1);
      return true;
    },
    giveBack(material: MaterialId): void {
      const stack = materialToStack(material, deps.getRegistry());
      if (!stack) return;
      if (stack.kind === 'block') survival.addBlock(stack.id, 1);
      else survival.addItem(stack.id, 1);
    },
    produce(material: MaterialId, count: number): boolean {
      const stack = materialToStack(material, deps.getRegistry());
      if (!stack) return false;
      const key = stack.kind === 'block' ? `b:${stack.id}` : `i:${stack.id}`;
      // 与 SurvivalState.addKey 的堆叠上限（999）一致：超限会导致部分产物被截断
      if (survival.countKey(key) + count > 999) return false;
      if (stack.kind === 'block') survival.addBlock(stack.id, count);
      else survival.addItem(stack.id, count);
      return true;
    },
    onCrafted(recipe, result) {
      deps.event('crafting:crafted', { recipe: recipe.id, result: result.material, count: result.count });
      deps.click(880);
      deps.toast(`合成成功：${recipe.label} ×${result.count}`);
    },
    onClose() {
      deps.closeCrafting();
    },
    sortMaterials(): void {
      survival.sortInventory();
    },
  };
}
