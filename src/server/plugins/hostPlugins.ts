/**
 * Headless 插件宿主装配（Node CLI 的「组装根插件段」，对应浏览器 boot.ts 的
 * provideServices + enablePlugins 两步）。
 *
 * 目标：服务端能加载并启用现有插件体系（PluginService + manifest 权限），
 * 但**不放宽任何权限语义**——权限裁剪完全复用 PluginService.scopeServices /
 * scopeAPI 的既有实现，本文件只负责：
 *  1. provide 插件 setup 必需的宿主令牌（BuiltinDeps / PanelHost /
 *     UiCapabilities / NetCapabilities / CraftAPI）；
 *  2. 按「可信内置（registerBuiltin）」与「公开 mod（register）」两级注册；
 *  3. 按名单启用（缺省名单 = 内置集合减去 UI 类），幂等且返回启用结果。
 *
 * 不提供 UI 面板：UiCapabilities / PanelHost 的 headless 实现在
 * ./headlessCapabilities.ts，锚点与快捷栏装饰一律空操作。
 *
 * 插件私有存储无需显式注入：storage.ts 的 defaultPluginStorageProvider()
 * 在 Node（无 localStorage）下自动降级为 MemoryPluginStorageProvider，
 * 卸载不丢数据、进程退出即失效，符合服务端语义。
 */
import { type APIDeps, type CraftAPI, createCraftAPI, type PhotoAPI } from '../../api/CraftAPI';
import type { SoundEngine } from '../../audio/sound';
import type { Engine } from '../../core/engine';
import type { GameMode } from '../../core/types';
import type { DiagnosticReport } from '../../diagnostics/RuntimeDiagnostics';
import type { TextureAtlas } from '../../gfx/atlas';
import type { Sky } from '../../gfx/sky';
import { parseKey } from '../../player/survival';
import { builtinPlugins, modPlugins } from '../../plugins/builtin';
import type { BuiltinDeps } from '../../plugins/builtin/deps';
import type { ISaveProvider, SaveData } from '../../save/save';
import { TOKENS } from '../../services';
import type { PluginService } from '../../services/plugins';
import type { NetCapabilities } from '../../services/plugins/netCapabilities';
import type { HUD } from '../../ui/hud';
import type { WasmRuntime, WasmStatus } from '../../wasm/runtime';
import type { ChunkManager } from '../../world/chunkManager';
import type { GameHost } from '../host';
import type { SoundLike } from '../view/sound';
import { HeadlessCapabilities, HeadlessPanelHost } from './headlessCapabilities';

const noop = (): void => {};

/**
 * UI 类内置插件：默认不随 headless 启用（显式传 id 仍可启用）。
 *
 * 判定依据（对着 src/plugins/builtin 源码逐条核对）：
 * - core:hud-feedback：唯一职责是把事件映射为 HUD / 音效 / 触感反馈，
 *   headless 没有 HUD 可更新，启用纯属空转；
 * - core:armor：含甲槽面板 + HUD 护甲条（armorPanel.ts），UI 分支虽是
 *   `typeof document` 守卫、逻辑可用，但按「UI 类默认关闭」一并排除；
 * - core:tools：含快捷栏耐久条（PanelHost.decorateSlot）；
 * - core:logs：整个插件就是暂停菜单「运行日志」面板；
 * - core:multiplayer：无条件构造 MultiplayerPanel / RemotePlayerRenderer，
 *   依赖 DOM 与渲染场景，且需要联机传输编排，超出 headless 范围。
 *
 * 其余内置（autosave / enchanting / botany-expansion / sway-plants /
 * wasm-monitor）都是纯逻辑或扩展点注册，安全默认启用。
 */
export const UI_CLASS_BUILTIN_IDS: readonly string[] = [
  'core:hud-feedback',
  'core:armor',
  'core:tools',
  'core:logs',
  'core:multiplayer',
];

/** headless 缺省启用集合 = 内置清单减去 UI 类（顺序沿用 builtinPlugins） */
export const HEADLESS_DEFAULT_PLUGIN_IDS: readonly string[] = builtinPlugins
  .map((p) => p.manifest.id)
  .filter((id) => !UI_CLASS_BUILTIN_IDS.includes(id));

export interface EnablePluginsResult {
  /** 调用结束后处于 enabled 的 id（含调用前已启用者） */
  enabled: string[];
  /** 未知 id / 启用失败（含权限不足被隔离成 failed）的 id */
  skipped: string[];
}

// ---------------------------------------------------------------------------
// 结构替身：CraftAPI 的 APIDeps 里有一批只有浏览器才有的重型依赖（Engine /
// Sky / ChunkManager / WASM / 摄影模式），这里按「运行期不会调到的路径提供
// 最小结构体」，并在注释里标明每个替身的影响面。
// ---------------------------------------------------------------------------

/** HUD：所有方法 no-op（仅 hudFeedback / armor / tools 会碰，且默认不启用） */
function createHeadlessHud(): HUD {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined;
        return noop;
      },
    },
  ) as unknown as HUD;
}

/** 音效：委托给 NullSound 已有成员，其余（setEnabled / hurt / 音量等）no-op */
function createHeadlessSound(base: SoundLike): SoundEngine {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (typeof prop === 'symbol') return undefined;
      return noop;
    },
  }) as unknown as SoundEngine;
}

/**
 * 图集：headless 无像素绘制，但插件注册方块前会经 CraftAPI.registerTile /
 * registerBlock 检查 `atlas.hasTile`。这里维护一张 tile 名集合，让
 * blocks:register 类插件（demo:welcome / botany / sway / mod）能正常注册。
 */
function createPluginAtlas(): TextureAtlas {
  const tiles = new Set<string>();
  return {
    hasTile: (name: string) => tiles.has(name),
    registerTile: (name: string) => {
      tiles.add(name);
    },
  } as unknown as TextureAtlas;
}

/** 历法Facade：CraftAPI.time 只读 / 写 dayTime / dayLength 并取时间字符串 */
function createSkyFacade(host: GameHost): Sky {
  const cal = host.calendar;
  return {
    get dayTime() {
      return cal.dayTime;
    },
    set dayTime(v: number) {
      cal.dayTime = ((v % 1) + 1) % 1;
    },
    get dayLength() {
      return cal.dayLength;
    },
    set dayLength(v: number) {
      cal.dayLength = Math.max(10, v);
    },
    timeString() {
      const totalMinutes = Math.floor(cal.dayTime * 24 * 60);
      const hh = Math.floor(totalMinutes / 60);
      const mm = totalMinutes % 60;
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    },
  } as unknown as Sky;
}

/** Engine 只读诊断视图：只提供 ENGINE_VIEW_KEYS 五个字段，句柄不外泄 */
function createEngineView(host: GameHost): Engine {
  return {
    get isMobile() {
      return false;
    },
    get fps() {
      return 0;
    },
    get elapsed() {
      return host.elapsed.value;
    },
    get basePixelRatio() {
      return 1;
    },
    get aaMode() {
      return 'none' as const;
    },
  } as unknown as Engine;
}

/**
 * WASM 运行时替身：headless 没有内核，固定 disabled。
 * 影响面：api.wasm.* 的读接口可用（status/stats），写接口（call/registerModule）
 * 需要真实 WasmRuntime adapter 才能用——wasm:use 插件在服务端暂不可用。
 */
function createWasmStub(): WasmRuntime {
  const disabled = 'disabled' as WasmStatus;
  return {
    getState: () => disabled,
    stats: () =>
      ({
        status: disabled,
        enabled: false,
        abi: 0,
        bytes: 0,
        sha256: '',
        loadMs: 0,
        selfCheckSamples: 0,
        selfCheckMismatches: 0,
        selfCheckSeeds: [],
        backend: 'js',
      }) as never,
    benchmark: () => Promise.reject(new Error('[headless] 无 WASM 运行时')),
    setEnabled: noop,
    listModules: () => [],
    callKernel: () => {
      throw new Error('[headless] 无 WASM 运行时');
    },
    callModule: () => {
      throw new Error('[headless] 无 WASM 运行时');
    },
    registerModule: () => {
      throw new Error('[headless] 无 WASM 运行时');
    },
    unregisterModule: noop,
  } as unknown as WasmRuntime;
}

/** 摄影模式替身：全部 no-op；没有官方 adapter 前不提供截图 / 时间预览 */
function createPhotoStub(): PhotoAPI {
  return {
    active: false,
    savedDayTime: null,
    savedDayCount: null,
    lastDataUrl: '',
    enter: () => false,
    exit: noop,
    update: noop,
    requestCapture: noop,
    setTimePreset: noop,
    cycleWeather: noop,
    toggleStamp: noop,
  } as unknown as PhotoAPI;
}

function createDiagnosticsStub(): APIDeps['diagnostics'] {
  return {
    run: () => ({}) as DiagnosticReport,
    last: () => null,
  };
}

/** 宿主内置依赖（TOKENS.BuiltinDeps）： trusted 内置插件经此取宿主能力 */
function createBuiltinDeps(host: GameHost, panelHost: HeadlessPanelHost): BuiltinDeps {
  const scheduler = host.services.scheduler;
  return {
    hud: createHeadlessHud(),
    sound: createHeadlessSound(host.sound),
    player: host.player,
    survival: host.survival,
    registry: host.registry,
    scene: host.scene,
    entities: host.entities,
    drops: host.drops,
    // headless 不建镜像模型：远端实体对象一律不提供（multiplayer 默认不启用）
    createRemoteEntityObject: () => null,
    addFrameSystem: (spec) => {
      scheduler.add(spec);
      return () => {
        scheduler.remove(spec.name);
      };
    },
    panelHost,
    world: host.world,
    hotbar: host.hotbar,
    seed: host.seed,
    enchanting: host.enchanting,
    toolEquipment: host.toolEquipment,
    armorEquipment: host.armorEquipment,
    buzz: noop,
    parseKey,
    syncUseMode: noop,
    markDirty: () => {
      host.dirty.value = true;
    },
    // headless 没有存档 provider：脏标记由会话层管理，saveNow 仅保持契约存在
    saveNow: noop,
    onDeath: noop,
  };
}

/**
 * 最小可用的 CraftAPI 门面（TOKENS.CraftAPI）。
 *
 * 真实部分：registry / world / player / entities / survival / events /
 * plugins / extensions / botany / input / 历法与设置读写，足以支撑
 * blocks:register、botany:register、api:emit、事件订阅这类纯逻辑插件。
 *
 * 替身部分（需官方 adapter 才能完整）：engine 只读视图、sky 读写、chunks
 * （未使用）、wasm（disabled）、photo、diagnostics、save provider（空实现）。
 */
function createHeadlessCraftAPI(host: GameHost): CraftAPI {
  const { services, settings } = host;
  let saveProvider: ISaveProvider | undefined;
  return createCraftAPI({
    engine: createEngineView(host),
    events: services.events,
    plugins: services.plugins,
    registry: host.registry,
    atlas: createPluginAtlas(),
    world: host.world,
    player: host.player,
    entities: host.entities,
    sky: createSkyFacade(host),
    chunks: {} as unknown as ChunkManager,
    sound: createHeadlessSound(host.sound),
    survival: host.survival,
    respawn: () => {
      host.survival.respawn(host.player.pos);
    },
    setMode: (m: GameMode) => {
      host.survival.mode = m;
    },
    parseStack: (key: string) => parseKey(key),
    getSaveProvider: () => saveProvider as ISaveProvider,
    setSaveProvider: (p: ISaveProvider) => {
      saveProvider = p;
    },
    collectSave: () => ({ version: 1 }) as unknown as SaveData,
    applySave: () => Promise.resolve(),
    igniteTnt: (x: number, y: number, z: number) => {
      host.services.events.emit('block:ignite', { x, y, z });
    },
    onBlockRegistered: noop,
    rebuildContentIndex: noop,
    setRenderDistance: (v: number) => {
      settings.renderDistance = Math.min(8, Math.max(2, v));
    },
    input: host.input as unknown as APIDeps['input'],
    setSensitivity: (v: number) => {
      settings.sensitivity = Math.min(2, Math.max(0.4, v));
    },
    setFov: (v: number) => {
      settings.fov = Math.min(95, Math.max(60, v));
    },
    setSound: (v: boolean) => {
      settings.sound = v;
    },
    setVolume: (v: number) => {
      settings.volume = Math.min(100, Math.max(0, v));
    },
    setInvertY: (v: boolean) => {
      settings.invertY = v;
    },
    setParticles: (v: boolean) => {
      settings.particles = v;
    },
    setViewBob: (v: boolean) => {
      settings.viewBob = v;
    },
    setAutoJump: (v: boolean) => {
      settings.autoJump = v;
    },
    setTouchSensitivity: (v: number) => {
      settings.touchSensitivity = Math.min(2, Math.max(0.5, v));
    },
    setDebugOverlay: (v: boolean) => {
      settings.debugOverlay = v;
    },
    setGreedy: (v: boolean) => {
      settings.greedy = v;
    },
    setMesherThreads: (v) => {
      settings.mesherThreads = v;
    },
    setAutosaveInterval: (v: number) => {
      settings.autosaveInterval = Math.min(120, Math.max(0, v));
    },
    exportOptions: () => JSON.stringify(settings, null, 2),
    importOptions: (json: string) => {
      try {
        const parsed = JSON.parse(json) as Record<string, unknown>;
        let n = 0;
        for (const [k, v] of Object.entries(parsed)) {
          if (k in settings) {
            (settings as unknown as Record<string, unknown>)[k] = v;
            n++;
          }
        }
        return n;
      } catch {
        return 0;
      }
    },
    getAtmosphere: () => {
      const s = host.systems.atmosphere.current;
      return { ...s, seasonMix: { ...s.seasonMix }, wind: { ...s.wind } };
    },
    botany: host.systems.botany,
    wasm: createWasmStub(),
    extensions: services.extensions,
    diagnostics: createDiagnosticsStub(),
    photo: createPhotoStub(),
  });
}

const providedContainers = new WeakSet<object>();

/**
 * provide 插件宿主令牌（幂等）。必须在任何 plugins.enable 之前调用。
 *
 * 提供的令牌：
 * - TOKENS.PanelHost / UiCapabilities：headless 空实现（见 headlessCapabilities.ts）；
 * - TOKENS.NetCapabilities：直接复用 createServices 已建的 NetRegistry（只转发）；
 * - TOKENS.BuiltinDeps：headless 版宿主依赖（无 HUD / 无存档 / 无远端建模）；
 * - TOKENS.CraftAPI：最小可用门面（见 createHeadlessCraftAPI 的代注）。
 */
export function provideHeadlessPluginServices(host: GameHost): void {
  const { container, net } = host.services;
  if (providedContainers.has(container)) return;

  const panelHost = new HeadlessPanelHost();
  container.provide(TOKENS.PanelHost, panelHost);
  container.provide(TOKENS.UiCapabilities, new HeadlessCapabilities({ panelHost, scheduler: host.services.scheduler }));

  const netCapabilities: NetCapabilities = {
    registerTransport: (id, factory) => net.registerTransport(id, factory),
    transports: () => net.transports(),
    registerMessageType: (type, codec) => net.registerMessageType(type, codec),
    messageTypes: () => net.messageTypes(),
    sendCustom: (type, body) => net.sendCustom(type, body),
    onCustomMessage: (handler) => net.onCustomMessage(handler),
  };
  container.provide(TOKENS.NetCapabilities, netCapabilities);

  container.provide(TOKENS.BuiltinDeps, createBuiltinDeps(host, panelHost));
  container.provide(TOKENS.CraftAPI, createHeadlessCraftAPI(host));

  providedContainers.add(container);
}

const registeredServices = new WeakSet<PluginService>();

/**
 * 两级注册：内置走 registerBuiltin（可信，可取 BuiltinDeps / NetRegistry），
 * 构建期生成的数据 mod 走公开 register（不打 trusted，权限按 manifest 裁剪）。
 * 与浏览器装配的分层一致；mod 注册后默认不启用，可按 id 显式启用。
 */
function ensureRegistered(plugins: PluginService): void {
  if (registeredServices.has(plugins)) return;
  for (const def of builtinPlugins) plugins.registerBuiltin(def);
  for (const def of modPlugins) plugins.register(def);
  registeredServices.add(plugins);
}

/**
 * 启用插件（幂等）。
 *
 * @param ids 省略时用 HEADLESS_DEFAULT_PLUGIN_IDS（内置非 UI 集合）；
 *            传空数组表示「一个也不启用」。
 * @returns enabled = 结束时处于 enabled 的 id；skipped = 未知 id 或启用失败
 *          （失败含权限不足：PluginService 会把 setup 抛错隔离成 failed 并发
 *          plugin:error，不拖垮其它插件，因此本函数不抛错）。
 */
export async function enableHostPlugins(host: GameHost, ids?: string[]): Promise<EnablePluginsResult> {
  provideHeadlessPluginServices(host);
  const plugins = host.services.plugins;
  ensureRegistered(plugins);

  const requested = ids ?? [...HEADLESS_DEFAULT_PLUGIN_IDS];
  const enabled: string[] = [];
  const skipped: string[] = [];
  for (const id of requested) {
    const before = plugins.get(id);
    if (!before) {
      skipped.push(id);
      continue;
    }
    // 幂等：已启用直接计入，不重复 setup
    if (before.state !== 'enabled') await plugins.enable(id);
    const after = plugins.get(id);
    if (after?.state === 'enabled') enabled.push(id);
    else skipped.push(id);
  }
  return { enabled, skipped };
}
