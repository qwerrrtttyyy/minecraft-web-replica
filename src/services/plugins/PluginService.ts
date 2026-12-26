import type { CraftAPI } from '../../api/CraftAPI';
import { PLUGIN_API_VERSION, UNSPECIFIED_PLUGIN_VERSION } from '../../core/version';
import type { EventChannel, EventChannelOptions } from '../events/EventChannel';
import type { AnyEventHandler, EventService } from '../events/EventService';
import type { GameEvents } from '../events/GameEvents';
import { LOG_TOKEN } from '../logging/LogService';
import { NET_REGISTRY_TOKEN } from '../net/NetRegistry';
import type { Disposable, ServiceContainer } from '../ServiceContainer';
import { UI_CAPABILITIES_TOKEN, UI_CAPABILITY_PERMISSIONS, type UiCapabilities } from './capabilities';
import { activateHostCarrier, activateModuleCarrier } from './carriers';
import type { CarrierHost, CarrierInfo, WasmBytes } from './carriers/types';
import { EXTENSION_POINTS, type ExtensionHandler, ExtensionRegistry } from './extensions';
import { loadPluginDefinition } from './loader';
import { NET_CAPABILITIES_TOKEN, NET_CAPABILITY_PERMISSIONS, type NetCapabilities } from './netCapabilities';
import type {
  PluginContext,
  PluginDefinition,
  PluginManifest,
  PluginPermission,
  PluginRecord,
  PluginState,
  PluginStats,
} from './PluginContext';
import { PLUGIN_PERMISSIONS } from './PluginContext';
import { parseDependency, satisfies } from './semver';
import { createPluginStorage, defaultPluginStorageProvider, type PluginStorageProvider } from './storage';

interface InternalRecord {
  def: PluginDefinition;
  state: PluginState;
  error?: string;
  channel?: EventChannel;
  teardown: (() => void)[];
  /** v1.6.0：本次激活的载体信息 */
  carrier?: CarrierInfo;
  /** 每次 enable / disable 自增：异步 setup 返回时据此判断是否已被取消 */
  epoch: number;
  /** v1.5.0：可选依赖缺失 / 失败等非致命问题 */
  warnings: string[];
  durationMs?: number;
  /** v1.5.0：插件私有服务注册表，停用即清空 */
  registry: Map<string, unknown>;
}

const deny = (p: PluginPermission): never => {
  throw new Error(`[plugins] 缺少权限 ${p}（在 manifest.permissions 中声明后重试）`);
};

/** 会写世界的扩展点：JS 侧注册时要求对应权限（WASM 侧由 mc_world_set 门控） */
const EXTENSION_WRITE_PERMISSIONS: Partial<Record<string, PluginPermission>> = {
  [EXTENSION_POINTS.WORLDGEN_COLUMN]: 'world:write',
};

/** 宿主保留的扩展点：插件只能注册处理器，不能自行派发（防止伪造载荷触发他人写世界） */
const HOST_EXTENSION_POINTS: ReadonlySet<string> = new Set([
  EXTENSION_POINTS.WORLDGEN_COLUMN,
  EXTENSION_POINTS.GAMEPLAY_TICK,
]);

/** 按权限裁剪公开 API：未授权的写能力换成抛错桩，读能力全部保留。
 *
 * 表面以 src/api/CraftAPI.ts 的 interface 为准（H14）——由
 * test/permission-table-check.cjs 机械校验，改名/新增写入口不同步会直接失败。
 */
// Partial：并非每个权限都门控 CraftAPI 路径（如 v3 的 ui:panel / ui:hud / loop:frame
// 由 scopeServices 在服务层裁剪），未列出的权限即「不涉及 API 写入口」。
const WRITE_CAPABILITIES: Partial<Record<PluginPermission, readonly string[][]>> = {
  'world:write': [
    ['world', 'setBlock'],
    ['world', 'decorate'],
    ['tnt', 'ignite'],
    ['entities', 'spawn'],
  ],
  'player:write': [
    ['player', 'teleport'],
    ['player', 'setFly'],
    ['player', 'setCamera'],
    ['player', 'break'],
    ['player', 'place'],
    ['survival', 'setMode'],
    ['survival', 'respawn'],
    ['survival', 'give'],
    ['survival', 'damage'],
    ['survival', 'heal'],
  ],
  // H14：export / exportFile 可全量读出并存档外带，与 import 同属 save:write 约束
  'save:write': [
    ['save', 'export'],
    ['save', 'import'],
    ['save', 'exportFile'],
    ['save', 'importFile'],
    ['save', 'setProvider'],
  ],
  'blocks:register': [['registerBlock'], ['registerTile'], ['registerEntity'], ['setGenerator']],
  // 数据表注册口：配方 / 熔炼 / 燃料属于「配方」类，食物 / 可燃表属于「数值」类
  'recipes:register': [['registerRecipe'], ['registerSmelt'], ['registerFuel']],
  'tuning:register': [['registerFood'], ['registerFlammable']],
  'time:write': [
    ['time', 'set'],
    ['time', 'setDayLength'],
  ],
  // H14：settings 实际 17 个写入口此前只拦 4 个（可改线程数 / 关自动保存 /
  // importOptions 一键改全部设置）；input.setBinding 可改键位，一并列入。
  'settings:write': [
    ['settings', 'renderDistance'],
    ['settings', 'sensitivity'],
    ['settings', 'fov'],
    ['settings', 'sound'],
    ['settings', 'volume'],
    ['settings', 'music'],
    ['settings', 'musicVolume'],
    ['settings', 'invertY'],
    ['settings', 'quality'],
    ['settings', 'particles'],
    ['settings', 'viewBob'],
    ['settings', 'autoJump'],
    ['settings', 'touchSensitivity'],
    ['settings', 'debugOverlay'],
    ['settings', 'greedy'],
    ['settings', 'mesherThreads'],
    ['settings', 'autosaveInterval'],
    ['settings', 'importOptions'],
    ['input', 'setBinding'],
    ['input', 'resetBindings'],
  ],
  // 含 reload / enableAll / install：三者都能加载或重跑第三方代码，与 register 同级；
  // 由 test/permission-table-check.cjs 的 plugins 命名空间全量校验机械保证不漏项。
  'plugins:manage': [
    ['plugins', 'register'],
    ['plugins', 'enable'],
    ['plugins', 'disable'],
    ['plugins', 'unload'],
    ['plugins', 'reload'],
    ['plugins', 'enableAll'],
    ['plugins', 'install'],
  ],
  'botany:register': [
    ['botany', 'registerPlant'],
    ['botany', 'unregisterPlant'],
    ['botany', 'registerRule'],
    ['botany', 'unregisterRules'],
    // 授粉会改植物能量（进而改变开花 / 传播），按写能力约束
    ['botany', 'pollinate'],
  ],
  'api:emit': [['emit']],
  'wasm:use': [
    ['wasm', 'call'],
    ['wasm', 'callModule'],
    ['wasm', 'registerModule'],
    ['wasm', 'unregisterModule'],
    ['wasm', 'setEnabled'],
  ],
  'events:subscribe': [['on'], ['off']],
};

/**
 * 顶层白名单中无副作用 / 纯读的方法（v1.6.6）：不受 WRITE_CAPABILITIES 约束是
 * *显式决定*——version/release 是版本号，batch/batchAsync 只是刷新合并机制，
 * 自身不写任何状态。新增顶层方法必须二选一：挂进 WRITE_CAPABILITIES，或加入本
 * 清单并写明理由；由 test/permission-table-check.cjs 机械固化，防止「顶层漏权」。
 */
export const SAFE_TOP_LEVEL = ['version', 'release', 'batch', 'batchAsync'] as const;

/**
 * engine 只读诊断视图字段（v1.6.6 治理收口）：旧实现把整个 Engine 句柄整段复制给
 * 插件（零权限即可 dispose()/start()、注入 onRawFrame、拿 scene/renderer/camera/
 * systems、改 paused/cameraOwner）。现只转发这几个只读标量，其余一律不可见。
 */
export const ENGINE_VIEW_KEYS = ['isMobile', 'fps', 'elapsed', 'basePixelRatio', 'aaMode'] as const;

/** 在白名单副本上打 deny 桩（副本原型是 Object.prototype，桩之外爬不到原对象） */
const denyPath = (root: Record<string, unknown>, path: readonly string[], permission: PluginPermission): void => {
  let obj = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i];
    const next = (obj[key] ?? {}) as Record<string, unknown>;
    obj[key] = next;
    obj = next;
  }
  obj[path[path.length - 1]] = () => deny(permission);
};

/**
 * H13：把 src（含原型链）的全部成员拷成全新普通对象——函数 bind 回 src
 * （私有字段仍有效），getter/setter 转发到 src。产出对象的原型是
 * Object.prototype，插件无法再经 Object.getPrototypeOf 摸到未裁剪的真方法。
 */
function copyObject(src: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let o: object | null = src; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Object.getOwnPropertyNames(o)) {
      if (key === 'constructor' || key in out) continue;
      const d = Object.getOwnPropertyDescriptor(o, key)!;
      if (d.get || d.set) {
        Object.defineProperty(out, key, {
          get() {
            return d.get!.call(src);
          },
          set(v) {
            d.set?.call(src, v);
          },
          enumerable: true,
        });
      } else if (typeof d.value === 'function') {
        out[key] = (d.value as (...a: unknown[]) => unknown).bind(src);
      } else {
        out[key] = d.value;
      }
    }
  }
  return out;
}

/**
 * 公开 API 的命名空间级白名单：只暴露 CraftAPI interface 声明的成员。
 * 白名单决定「可见性」，WRITE_CAPABILITIES 决定「可写性」，二者不混用。
 * 原型链隔离由 copyObject 负责（产出对象的原型是 Object.prototype），
 * 不再依赖 Proxy 或 Object.freeze——冻结 Proxy 的 target 会触发 Node 24
 * 的不变式校验，把 deny 桩换成真方法时抛 TypeError。
 */
const API_TOP_LEVEL = [
  'version',
  'release',
  'registerBlock',
  'registerTile',
  'registerEntity',
  'registerRecipe',
  'registerSmelt',
  'registerFuel',
  'registerFood',
  'registerFlammable',
  'setGenerator',
  'batch',
  'batchAsync',
  'on',
  'off',
  'emit',
] as const;

const API_NAMESPACES: Readonly<Record<string, readonly string[]>> = {
  events: ['scope', 'stats', 'onAny', 'waitFor'],
  plugins: [
    'register',
    'enable',
    'disable',
    'unload',
    'list',
    'get',
    'reload',
    'enableAll',
    'stats',
    'install',
    'findByCapability',
  ],
  wasm: [
    'status',
    'stats',
    'benchmark',
    'setEnabled',
    'listModules',
    'call',
    'callModule',
    'registerModule',
    'unregisterModule',
  ],
  extensions: ['points', 'stats', 'has', 'list'],
  botany: [
    'registerPlant',
    'unregisterPlant',
    'registerRule',
    'unregisterRules',
    'listRules',
    'stats',
    'nearestFlower',
    'isFlower',
    'pollinate',
  ],
  diagnostics: ['run', 'last'],
  world: [
    'seed',
    'getBlock',
    'setBlock',
    'decorate',
    'getGenPayload',
    'surfaceHeight',
    'biomeAt',
    'terrain',
    'raycast',
  ],
  player: ['position', 'teleport', 'setFly', 'setCamera', 'break', 'place', 'selectedBlock'],
  time: ['get', 'set', 'setDayLength', 'text'],
  entities: ['spawn', 'list'],
  tnt: ['ignite'],
  save: ['export', 'import', 'setProvider', 'exportFile', 'importFile'],
  settings: [
    'renderDistance',
    'sensitivity',
    'fov',
    'sound',
    'volume',
    'music',
    'musicVolume',
    'invertY',
    'quality',
    'particles',
    'viewBob',
    'autoJump',
    'touchSensitivity',
    'debugOverlay',
    'greedy',
    'mesherThreads',
    'autosaveInterval',
    'exportOptions',
    'importOptions',
  ],
  input: ['getBinding', 'setBinding', 'resetBindings', 'gamepadConnected'],
  survival: [
    'mode',
    'setMode',
    'health',
    'hunger',
    'breath',
    'damage',
    'heal',
    'give',
    'count',
    'inventory',
    'respawn',
  ],
  // 不透明门面：整段复制（见 OPAQUE_NAMESPACES）
  blocks: [],
  // 引擎只读诊断视图（v1.6.6）：句柄与写入口不开放，字段清单见 ENGINE_VIEW_KEYS
  engine: [...ENGINE_VIEW_KEYS],
};

/** 不透明门面（方块注册表）：整段复制，register 单独门禁（见 scopeAPI）。 */
const OPAQUE_NAMESPACES = new Set(['blocks']);

/** 只挑白名单成员，保留 getter/setter 描述符与 bind 后的函数。 */
function pickAllowed(src: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(src, key);
    if (d) Object.defineProperty(out, key, d);
  }
  return out;
}

/**
 * 按权限裁剪公开 API：只暴露命名空间白名单内的成员，未授权的写能力换成抛错桩。
 *
 * `channel` 是插件的命名空间通道（PluginService 启用时注入）：
 * - `api.on / off` 路由进通道，停用时自动撤销，杜绝「api.on 订阅泄漏」；
 * - `api.events.scope(ns)` 返回通道的子通道，同样随插件销毁；
 * - `api.events.waitFor / onAny` 也归属通道，避免绕过通道作用域。
 */
export function scopeAPI(base: CraftAPI, permissions: PluginPermission[] = [], channel?: EventChannel): CraftAPI {
  const perms = new Set(permissions);
  const baseCopy = copyObject(base) as Record<string, unknown>;
  const rec: Record<string, unknown> = pickAllowed(baseCopy, API_TOP_LEVEL);

  for (const [ns, keys] of Object.entries(API_NAMESPACES)) {
    const value = baseCopy[ns];
    if (!value || typeof value !== 'object') continue;
    const copied = copyObject(value as object);
    rec[ns] = OPAQUE_NAMESPACES.has(ns) ? copied : pickAllowed(copied, keys);
  }

  for (const [permission, paths] of Object.entries(WRITE_CAPABILITIES) as [PluginPermission, readonly string[][]][]) {
    if (perms.has(permission)) continue;
    for (const path of paths) denyPath(rec, path, permission);
  }
  const api = rec as unknown as CraftAPI;

  // 旧 22 项里直接暴露了 BlockRegistry：register 必须走权限与
  // CraftAPI.registerBlock 门面（否则不会触发 onBlockRegistered / Worker 配置刷新），
  // 同时保留 get / isSolid / all 等读能力（方法 bind 回原对象，私有字段才有效）。
  const canRegisterBlocks = perms.has('blocks:register');
  if (base.blocks) {
    const registerThroughFacade = base.registerBlock;
    const blocksView = rec.blocks as Record<string, unknown>;
    blocksView.register = canRegisterBlocks
      ? (input: Parameters<CraftAPI['registerBlock']>[0]) => registerThroughFacade(input)
      : () => deny('blocks:register');
  }

  // engine 视图：ENGINE_VIEW_KEYS 的活值转发（Engine 字段是普通实例属性，
  // 走 copyObject/pickAllowed 只会拿到调用时刻的快照，诊断读数就失去意义）。
  // 引擎句柄（scene/renderer/camera/systems）与写入口（dispose/start/setQualityScale/
  // onRawFrame/onAfterRender/paused/cameraOwner/qualityScale）不在清单内，一律不可见。
  if (base.engine) {
    const engineSrc = base.engine as unknown as Record<string, unknown>;
    const engineView: Record<string, unknown> = {};
    for (const key of ENGINE_VIEW_KEYS) {
      Object.defineProperty(engineView, key, { get: () => engineSrc[key], enumerable: true });
    }
    rec.engine = engineView;
  }

  // 事件视图：api:emit 必须同时约束 ctx.events.emit 与 api.events.scope(...).emit，
  // 否则插件可以绕开权限直接派发事件（例如触发 core:autosave 误标脏）。
  // M24：canEmit 只来自权限表，忽略调用方传入的 options——未授权插件
  // 不能借 scope(ns, { canEmit: true }) 自我提权。
  const canEmit = perms.has('api:emit');
  const baseEvents = base.events;
  api.events = {
    scope: (ns: string, options?: EventChannelOptions): EventChannel =>
      channel ? channel.fork(ns) : baseEvents.scope(ns, { ...options, canEmit }),
    stats: () => baseEvents.stats(),
    onAny: (fn: AnyEventHandler) => (channel ? channel.onAny(fn) : baseEvents.onAny(fn)),
    waitFor: (type, timeoutMs) => (channel ? channel.waitFor(type, timeoutMs) : baseEvents.waitFor(type, timeoutMs)),
  };
  if (channel) {
    api.on = (<K extends keyof GameEvents>(type: K, fn: (p: GameEvents[K]) => void) =>
      channel.on(type, fn)) as CraftAPI['on'];
    api.off = (<K extends keyof GameEvents>(type: K, fn: (p: GameEvents[K]) => void) =>
      base.off(type, fn)) as CraftAPI['off'];
  }
  // 插件管理面的写入口统一由 WRITE_CAPABILITIES['plugins:manage'] 拦截
  // （含 reload / enableAll / install），不再另留手写兜底——单一事实来源，
  // 漏项由 test/permission-table-check.cjs 的 plugins 全量校验报出。
  return api;
}

const CAPABILITY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 注册期的 manifest 静态校验：错误在组装阶段暴露，不拖到 enable */
/** 注册时拷贝 manifest 的可变字段，避免调用方事后改写权限 / 配置 */
function cloneManifest(m: PluginManifest): PluginManifest {
  // 只拷贝「合法形状」的值；非法值保持原样，交给 validateManifest 正常报错
  const out: PluginManifest = { ...m };
  if (Array.isArray(m.permissions)) out.permissions = [...m.permissions];
  if (Array.isArray(m.dependencies)) out.dependencies = [...m.dependencies];
  if (Array.isArray(m.optionalDependencies)) out.optionalDependencies = [...m.optionalDependencies];
  if (Array.isArray(m.capabilities)) out.capabilities = [...m.capabilities];
  if (m.config && isPlainObject(m.config)) out.config = { ...m.config };
  return out;
}

function validateManifest(manifest: PluginManifest, apiVersion: string): void {
  if (manifest.apiVersion !== undefined && !satisfies(apiVersion, manifest.apiVersion)) {
    throw new Error(`[plugins] ${manifest.id} 要求插件 API ${manifest.apiVersion}，当前引擎为 ${apiVersion}`);
  }
  if (manifest.priority !== undefined && !Number.isFinite(manifest.priority)) {
    throw new Error(`[plugins] ${manifest.id} priority 必须是有限数值`);
  }
  if (
    manifest.timeoutMs !== undefined &&
    (!Number.isInteger(manifest.timeoutMs) || manifest.timeoutMs < 50 || manifest.timeoutMs > 120_000)
  ) {
    throw new Error(`[plugins] ${manifest.id} timeoutMs 必须是 50~120000 的整数`);
  }
  if (manifest.config !== undefined && !isPlainObject(manifest.config)) {
    throw new Error(`[plugins] ${manifest.id} config 必须是普通对象`);
  }
  if (manifest.capabilities !== undefined) {
    if (
      !Array.isArray(manifest.capabilities) ||
      manifest.capabilities.some((c) => typeof c !== 'string' || !CAPABILITY_PATTERN.test(c))
    ) {
      throw new Error(`[plugins] ${manifest.id} capabilities 必须是合法标识符数组`);
    }
  }
  for (const key of ['dependencies', 'optionalDependencies'] as const) {
    const list = manifest[key];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`[plugins] ${manifest.id} ${key} 必须是数组`);
    for (const spec of list) {
      if (typeof spec !== 'string' || parseDependency(spec) === null) {
        throw new Error(`[plugins] ${manifest.id} 非法依赖声明: ${String(spec)}`);
      }
    }
  }
}

class PluginTimeoutError extends Error {
  constructor(id: string, ms: number) {
    super(`[plugins] ${id} setup 超时（${ms}ms）`);
    this.name = 'PluginTimeoutError';
  }
}

/** setup 超时保护；迟到的 teardown 仍会执行，避免插件资源泄漏 */
function withSetupTimeout<T>(work: T | Promise<T>, ms: number, id: string): Promise<T> {
  const promise = Promise.resolve(work) as Promise<T>;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      void promise.then(
        (r) => {
          if (typeof r === 'function') {
            try {
              (r as () => void)();
            } catch {
              /* 迟到 teardown 失败不影响主流程 */
            }
          }
        },
        () => {
          /* setup 自身失败，无需额外清理 */
        },
      );
      reject(new PluginTimeoutError(id, ms));
    }, ms);
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export interface PluginServiceOptions {
  /** 引擎插件 API 版本，默认 core/version.ts 的 PLUGIN_API_VERSION */
  apiVersion?: string;
  /** 插件私有存储 provider，默认按环境选择 localStorage / 内存 */
  storage?: PluginStorageProvider;
  /** setup 默认超时，默认 5000ms */
  defaultTimeoutMs?: number;
  /** v1.6.0：扩展点注册表；缺省时自建一个（测试 / 独立使用仍可用） */
  extensions?: ExtensionRegistry;
  /**
   * v1.6.0：WASM 载体的宿主桥接。缺省时 wasm 载体会因「未接线」被隔离为 failed，
   * 组装根必须注入真实实现；这样保证 Node 单测不依赖 WASM 运行时也能跑。
   */
  wasmHost?: Omit<CarrierHost, 'extensions'>;
  /** v1.5.0：实验性内容开关；关闭时拒绝 wasm:module / wasm:host 载体插件 */
  experimental?: boolean;
}

/**
 * 插件服务（v1.2.0 引入，v1.5.0 扩展为 v2）。
 *
 * 生命周期：注册 → manifest 校验 → 依赖（含 semver 约束）解析 → 权限裁剪 →
 * setup(注入上下文，带超时) → 启用 → 停用/卸载（自动清理）→ 热重载。
 * 任何插件初始化失败都会被隔离成 `failed` 状态并发出 plugin:error，不拖垮启动。
 */
export class PluginService implements Disposable {
  private records = new Map<string, InternalRecord>();
  /** 进行中的 enable 任务：同一个插件并发启用时复用同一次初始化 */
  private pending = new Map<string, Promise<void>>();
  private disposed = false;
  private readonly apiVersion: string;
  private readonly storage: PluginStorageProvider;
  private readonly defaultTimeoutMs: number;
  private readonly extensions: ExtensionRegistry;
  private readonly wasmHost?: Omit<CarrierHost, 'extensions'>;
  /** 实验性内容：WASM 载体总开关（运行期可切换） */
  private experimental: boolean;
  /** 由组装根显式标记的可信内置插件；只有这些插件能取 BuiltinDeps 等宿主能力 */
  private readonly trusted = new Set<string>();

  constructor(
    private readonly events: EventService,
    private readonly services: ServiceContainer,
    /** 延迟取值：CraftAPI 在组装根稍后才注入容器 */
    private readonly api: () => CraftAPI,
    options: PluginServiceOptions = {},
  ) {
    this.apiVersion = options.apiVersion ?? PLUGIN_API_VERSION;
    this.storage = options.storage ?? defaultPluginStorageProvider();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5000;
    // 组装根显式注入并与 TOKENS.Extensions 共享同一实例；单测缺省时自建私有实例
    this.extensions = options.extensions ?? new ExtensionRegistry();
    this.wasmHost = options.wasmHost;
    this.experimental = options.experimental ?? true;
  }

  /** 供组装根 / 测试取得本服务使用的扩展注册表（与容器令牌同实例） */
  getExtensions(): ExtensionRegistry {
    return this.extensions;
  }

  /**
   * 给插件一个受权限约束的扩展点视图：worldgen:column 这类会写世界的点要求 world:write。
   * 其余方法 bind 回宿主注册表，保证内部状态一致；插件不得 dispose 全局注册表。
   */
  private scopeExtensions(id: string, permissions: readonly PluginPermission[]): ExtensionRegistry {
    const perms = new Set(permissions);
    const base = this.extensions;
    const guardedRegister = <P>(point: string, owner: string, handler: ExtensionHandler<P>, priority = 0) => {
      // owner 必须是本插件 id：否则停用时 unregisterOwner(id) 清不掉这条注册。
      if (owner !== id) {
        throw new Error(`[plugins] ${id} 注册扩展点时 owner 必须是插件 id（实际 ${owner}）`);
      }
      const required = EXTENSION_WRITE_PERMISSIONS[point];
      if (required && !perms.has(required)) {
        throw new Error(`[plugins] ${id} 注册 ${point} 需要 ${required} 权限`);
      }
      return base.register(point, id, handler, priority);
    };
    return new Proxy(base, {
      get(target, prop) {
        if (prop === 'register') return guardedRegister;
        if (prop === 'unregisterOwner') {
          // 只能撤销自己的注册，避免插件互相拆台。
          return (owner: string) => (owner === id ? target.unregisterOwner(owner) : 0);
        }
        if (prop === 'emit') {
          // 宿主保留点（worldgen / tick / event:*）只能由引擎派发；插件自定义点仍可 emit。
          return <P>(point: string, payload: P) => {
            if (HOST_EXTENSION_POINTS.has(point) || point.startsWith('event:')) {
              throw new Error(`[plugins] ${id} 不得派发宿主扩展点 ${point}`);
            }
            return target.emit(point, payload);
          };
        }
        if (prop === 'dispose')
          return () => {
            /* 插件不得销毁宿主注册表 */
          };
        // reduce 与 list/has/stats 同为只读数据面：它按优先级执行处理器并回收
        // 载荷，不涉及宿主写入面，无需守卫，必须与 `has` 白名单保持一致——
        // 否则 `has()` 为真而 `reduce()` 是 undefined，联机插件的玩家状态管道会
        // 在运行时抛 TypeError（真机双页冒烟实测每 500ms 一次）。
        if (typeof prop === 'string' && ['list', 'has', 'stats', 'reduce'].includes(prop)) {
          const fn = (target as unknown as Record<string, (...args: unknown[]) => unknown>)[prop];
          return (...args: unknown[]) => fn.apply(target, args);
        }
        // 只暴露公开方法；私有字段（points / disposed / seq）一律不可见，
        // 否则插件可直接 points.get(...).push(...) 绕过全部门禁。
        return undefined;
      },
      has(_target, prop) {
        return (
          typeof prop === 'string' &&
          ['register', 'unregisterOwner', 'emit', 'reduce', 'list', 'has', 'stats'].includes(prop)
        );
      },
      ownKeys() {
        return [];
      },
      getOwnPropertyDescriptor() {
        return undefined;
      },
    }) as unknown as ExtensionRegistry;
  }

  /**
   * 插件可见的服务容器：默认拒绝，只显式放行三类能力。
   *
   * - `extensions`：返回按 permissions 裁剪过的扩展点视图（与 ctx.extensions 同实例）。
   * - `builtin-deps`：仅组装根用 registerBuiltin() 标记的可信内置插件可取。
   * - `ui-capabilities`（v3 PR-1）：第三方插件声明 `ui:panel` / `ui:hud` / `loop:frame`
   *   后取用宿主 UI 与逐帧能力；返回值是按权限裁剪的视图，未授权方法为 deny 桩。
   * - `net-registry`（v3 PR-2）：同上，仅可信内置插件可取（编排层按 id 解析传输）。
   * - `net-capabilities`（v3 PR-2）：第三方插件声明 `net:transport` / `net:message` 后
   *   注册传输工厂、注册自定义消息类型并收发；返回值同样按权限逐方法裁剪。
   *
   * 其余令牌（尤其是 CraftAPI / Events / Plugins / Wasm）一律拒绝：公开 API 已经通过
   * `ctx.api` 按权限裁剪，事件走 `ctx.events` 命名空间通道。若把原始容器交给插件，
   * `ctx.services.require(TOKENS.CraftAPI)` 就能绕过 scopeAPI，权限裁剪会形同虚设。
   */
  private scopeServices(id: string, extensions: ExtensionRegistry): ServiceContainer {
    const base = this.services;
    const perms = new Set(this.records.get(id)?.def.manifest.permissions ?? []);
    const trusted = this.trusted.has(id);
    const hasUiCapability = Object.values(UI_CAPABILITY_PERMISSIONS).some((p) => perms.has(p));
    const hasNetCapability = Object.values(NET_CAPABILITY_PERMISSIONS).some((p) => perms.has(p));
    const allow = (key: string): boolean => {
      if (key === 'extensions') return true;
      // 日志是良性设施：所有插件都可写 / 读（不进 BuiltinDeps）
      if (key === LOG_TOKEN.key) return true;
      if (key === 'builtin-deps') return trusted;
      if (key === NET_REGISTRY_TOKEN.key) return trusted;
      if (key === UI_CAPABILITIES_TOKEN.key) return hasUiCapability;
      if (key === NET_CAPABILITIES_TOKEN.key) return hasNetCapability;
      return false;
    };
    const deny = (key: string): never => {
      throw new Error(`[plugins] ${id} 无权访问服务 ${key}（公开能力请用 ctx.api / ctx.events / ctx.extensions）`);
    };
    return {
      require: <T>(t: { readonly key: string }): T => {
        if (t.key === 'extensions') return extensions as T;
        if (!allow(t.key)) deny(t.key);
        // 能力型令牌需按权限现场裁剪，不能把裸对象直接交给插件
        if (t.key === UI_CAPABILITIES_TOKEN.key) return this.scopedUiCapabilities(perms) as T;
        if (t.key === NET_CAPABILITIES_TOKEN.key) return this.scopedNetCapabilities(perms) as T;
        return base.require(t as Parameters<ServiceContainer['require']>[0]) as T;
      },
      optional: <T>(t: { readonly key: string }): T | undefined => {
        if (t.key === 'extensions') return extensions as T;
        if (!allow(t.key)) return undefined;
        if (t.key === UI_CAPABILITIES_TOKEN.key) return this.scopedUiCapabilities(perms) as T;
        if (t.key === NET_CAPABILITIES_TOKEN.key) return this.scopedNetCapabilities(perms) as T;
        return base.optional(t as Parameters<ServiceContainer['optional']>[0]) as T | undefined;
      },
      has: (t: { readonly key: string }): boolean =>
        t.key === 'extensions' || (allow(t.key) && base.has(t as Parameters<ServiceContainer['has']>[0])),
      keys: () => [
        'extensions',
        LOG_TOKEN.key,
        ...(trusted ? ['builtin-deps', NET_REGISTRY_TOKEN.key] : []),
        ...(hasUiCapability ? [UI_CAPABILITIES_TOKEN.key] : []),
        ...(hasNetCapability ? [NET_CAPABILITIES_TOKEN.key] : []),
      ],
    } as unknown as ServiceContainer;
  }

  /**
   * 按权限裁剪宿主能力：授权的方法 bind 回原始实现（私有字段仍有效），
   * 未授权的换成 deny 桩——第三方插件不声明权限既调不动，也摸不到裸对象。
   */
  private scopedUiCapabilities(perms: ReadonlySet<PluginPermission>): UiCapabilities {
    const raw = this.services.optional(UI_CAPABILITIES_TOKEN);
    if (!raw) throw new Error(`[services] 服务未注册: ${UI_CAPABILITIES_TOKEN.key}`);
    const view: Record<string, unknown> = {};
    for (const [method, perm] of Object.entries(UI_CAPABILITY_PERMISSIONS)) {
      view[method] = perms.has(perm)
        ? (raw[method as keyof UiCapabilities] as (...args: unknown[]) => unknown).bind(raw)
        : () => deny(perm);
    }
    return view as unknown as UiCapabilities;
  }

  /**
   * 按权限裁剪网络能力（v3 PR-2）：读方法始终可用，写方法按 net:transport / net:message
   * 逐个判定；未授权的换成 deny 桩，未注册的权限名不会漏进视图。
   */
  private scopedNetCapabilities(perms: ReadonlySet<PluginPermission>): NetCapabilities {
    const raw = this.services.optional(NET_CAPABILITIES_TOKEN);
    if (!raw) throw new Error(`[services] 服务未注册: ${NET_CAPABILITIES_TOKEN.key}`);
    const gated = new Set(Object.keys(NET_CAPABILITY_PERMISSIONS));
    const view: Record<string, unknown> = {};
    for (const method of Object.keys(raw) as (keyof NetCapabilities)[]) {
      if (!gated.has(method)) {
        view[method] = (raw[method] as (...args: unknown[]) => unknown).bind(raw);
        continue;
      }
      const perm = NET_CAPABILITY_PERMISSIONS[method];
      view[method] = perms.has(perm) ? (raw[method] as (...args: unknown[]) => unknown).bind(raw) : () => deny(perm);
    }
    return view as unknown as NetCapabilities;
  }

  /** 实验性内容开关：关闭后新启用的 WASM 载体插件会被隔离为 failed；已启用的不受影响 */
  setExperimental(v: boolean): void {
    this.experimental = v;
  }
  getExperimental(): boolean {
    return this.experimental;
  }

  private snapshot(r: InternalRecord): PluginRecord {
    return {
      manifest: {
        ...r.def.manifest,
        permissions: r.def.manifest.permissions ? [...r.def.manifest.permissions] : undefined,
        dependencies: r.def.manifest.dependencies ? [...r.def.manifest.dependencies] : undefined,
        optionalDependencies: r.def.manifest.optionalDependencies
          ? [...r.def.manifest.optionalDependencies]
          : undefined,
        capabilities: r.def.manifest.capabilities ? [...r.def.manifest.capabilities] : undefined,
        config: r.def.manifest.config ? { ...r.def.manifest.config } : undefined,
      },
      state: r.state,
      error: r.error,
      warnings: r.warnings.length > 0 ? [...r.warnings] : undefined,
      durationMs: r.durationMs,
      carrier: r.carrier,
    };
  }

  register(source: PluginDefinition): PluginRecord {
    if (this.disposed) throw new Error('[plugins] 服务已销毁');
    // manifest 可变字段（数组 / config）必须在入库时拷贝：否则调用方事后改写
    // permissions 就能绕过注册期校验，多个插件也会共享同一份 config 默认值。
    const def: PluginDefinition = {
      ...source,
      manifest: source.manifest ? cloneManifest(source.manifest) : source.manifest,
    };
    const id = def.manifest?.id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._:-]{1,63}$/i.test(id)) {
      throw new Error(`[plugins] 非法插件 id: ${String(id)}`);
    }
    if (this.records.has(id)) throw new Error(`[plugins] 插件重复注册: ${id}`);
    if (typeof def.setup !== 'function' && !def.carrier) {
      throw new Error(`[plugins] ${id} 缺少 setup(ctx) 或 carrier（JS / WASM 载体二选一）`);
    }
    if (def.carrier) {
      const k = def.carrier.kind;
      if (k !== 'wasm:module' && k !== 'wasm:host') {
        throw new Error(`[plugins] ${id} 未知载体类型: ${String(k)}`);
      }
      if (!this.wasmHost) {
        throw new Error(`[plugins] ${id} 使用 WASM 载体，但宿主桥接未接线（组装根需注入 wasmHost）`);
      }
    }
    validateManifest(def.manifest, this.apiVersion);
    if ((def.manifest.dependencies ?? []).some((s: string) => parseDependency(s)?.id === id)) {
      throw new Error(`[plugins] 插件 ${id} 不能依赖自己`);
    }
    const perms = def.manifest.permissions ?? [];
    if (!Array.isArray(perms)) throw new Error(`[plugins] ${id} 的 permissions 必须是数组`);
    const unknown = perms.filter((p: string) => !(PLUGIN_PERMISSIONS as readonly string[]).includes(p));
    if (unknown.length > 0) throw new Error(`[plugins] ${id} 声明了未知权限：${unknown.join(', ')}`);
    const rec: InternalRecord = {
      def,
      state: 'registered',
      teardown: [],
      epoch: 0,
      warnings: [],
      registry: new Map<string, unknown>(),
    };
    this.records.set(id, rec);
    this.events.emit('plugin:registered', { id });
    return this.snapshot(rec);
  }

  /** v1.5.0：从可信源码加载插件定义并注册（等价于 eval，仅用于已审计源码） */
  install(source: string): PluginRecord {
    return this.register(loadPluginDefinition(source));
  }

  /**
   * 注册由组装根维护的内置插件。与公开 register() 的唯一差别是会把 id 记入可信集合：
   * 内置插件（autosave / hudFeedback 等）需要 BuiltinDeps 这类宿主能力，而第三方插件
   * 即使伪造 `core:` 前缀也拿不到——可信标记只存在于进程内，无法通过 manifest 声明。
   */
  registerBuiltin(source: PluginDefinition): PluginRecord {
    const rec = this.register(source);
    this.trusted.add(rec.manifest.id);
    return rec;
  }

  async enable(id: string): Promise<void> {
    await this.enableInternal(id, new Set());
  }

  /** v1.5.0：按 priority 降序启用全部已注册插件（顺序启用，依赖会自行先启用） */
  async enableAll(): Promise<void> {
    const ids = [...this.records.values()]
      .sort((a, b) => (b.def.manifest.priority ?? 0) - (a.def.manifest.priority ?? 0))
      .map((r) => r.def.manifest.id);
    for (const id of ids) await this.enable(id);
  }

  /**
   * 代次（epoch）+ pending 任务表解决两个生命周期问题：
   * 1. 并发 enable 不再被误判为循环依赖（复用同一个 Promise）；
   * 2. setup 尚未完成时 disable，回调返回后只清理、不回写 enabled。
   */
  private async enableInternal(id: string, stack: Set<string>): Promise<void> {
    // 每次等待结束后都回到循环顶部重新读取 pending / state。
    // 旧实现只在 await 前捕获一次 pending：当在途 setup 被 disable 取消时，
    // 多个等待者会同时判定「可以重新初始化」，各自调用 runEnable，导致重复
    // setup、重复订阅，且互相 drain 掉对方注册的 teardown。
    for (;;) {
      if (this.disposed) throw new Error('[plugins] 服务已销毁');
      const rec = this.records.get(id);
      if (!rec) throw new Error(`[plugins] 插件未注册: ${id}`);
      if (rec.state === 'enabled') return;
      // 只沿当前递归链判断循环；跨调用并发启用是合法的
      if (stack.has(id)) throw new Error(`[plugins] 循环依赖: ${id}`);

      const running = this.pending.get(id);
      if (running) {
        await running;
        // 另一个等待者可能已安装新的初始化任务；回到顶部重新检查
        continue;
      }

      const task = this.runEnable(rec, stack);
      this.pending.set(id, task);
      try {
        await task;
      } finally {
        if (this.pending.get(id) === task) this.pending.delete(id);
      }
      return;
    }
  }

  private async runEnable(rec: InternalRecord, stack: Set<string>): Promise<void> {
    const id = rec.def.manifest.id;
    const epoch = ++rec.epoch;
    const channel = this.events.scope(id, { canEmit: (rec.def.manifest.permissions ?? []).includes('api:emit') });
    rec.channel = channel;
    rec.warnings = [];
    rec.registry.clear();
    const startedAt = Date.now();
    try {
      const chain = new Set(stack);
      chain.add(id);
      for (const spec of rec.def.manifest.dependencies ?? []) {
        const parsed = parseDependency(spec);
        if (!parsed) throw new Error(`非法依赖声明: ${spec}`);
        const depRec = this.records.get(parsed.id);
        if (!depRec) throw new Error(`依赖未注册: ${parsed.id}`);
        if (parsed.range !== '*') {
          const depVersion = depRec.def.manifest.version ?? UNSPECIFIED_PLUGIN_VERSION;
          if (!satisfies(depVersion, parsed.range)) {
            throw new Error(`依赖 ${parsed.id} 版本 ${depVersion} 不满足约束 ${parsed.range}`);
          }
        }
        await this.enableInternal(parsed.id, chain);
        // enable 内部会隔离失败为 failed 状态，这里必须显式复查
        const after = this.records.get(parsed.id);
        if (!after || after.state !== 'enabled') {
          throw new Error(`依赖 ${parsed.id} 未成功启用（${after?.state ?? 'missing'} ${after?.error ?? ''}）`);
        }
        if (rec.epoch !== epoch || this.disposed) throw new Error('初始化期间被停用');
      }
      for (const spec of rec.def.manifest.optionalDependencies ?? []) {
        const parsed = parseDependency(spec);
        if (!parsed) continue;
        if (!this.records.has(parsed.id)) {
          rec.warnings.push(`可选依赖未注册: ${parsed.id}`);
          continue;
        }
        try {
          await this.enableInternal(parsed.id, chain);
        } catch (e) {
          rec.warnings.push(`可选依赖 ${parsed.id} 启用异常：${e instanceof Error ? e.message : String(e)}`);
        }
        const after = this.records.get(parsed.id);
        if (!after || after.state !== 'enabled') {
          rec.warnings.push(`可选依赖 ${parsed.id} 未成功启用（${after?.state ?? 'missing'}）`);
        }
        if (rec.epoch !== epoch || this.disposed) throw new Error('初始化期间被停用');
      }

      const base = this.api();
      const scoped = scopeAPI(base, rec.def.manifest.permissions, channel);
      const storage = createPluginStorage(this.storage, id);
      const saved = storage.get<unknown>('config', {});
      const config = Object.freeze({
        ...(rec.def.manifest.config ?? {}),
        ...(isPlainObject(saved) ? saved : {}),
      });
      const scopedExtensions = this.scopeExtensions(id, rec.def.manifest.permissions ?? []);
      const scopedServices = this.scopeServices(id, scopedExtensions);
      const ctx: PluginContext = {
        id,
        events: channel,
        api: scoped,
        manifest: Object.freeze({ ...rec.def.manifest }),
        apiVersion: this.apiVersion,
        config,
        storage,
        log: (...args: unknown[]) => {
          // 统一进 LogService（内存环形缓冲 + 面板）；装配未注入时退回 console
          const logger = this.services.optional(LOG_TOKEN);
          if (logger) logger.info(`plugin:${id}`, ...args);
          else console.log(`[plugin:${id}]`, ...args);
        },
        onDispose: (fn) => rec.teardown.push(fn),
        provide: <T>(name: string, value: T): T => {
          rec.registry.set(name, value);
          return value;
        },
        require: <T>(name: string): T => {
          if (!rec.registry.has(name)) throw new Error(`[plugin:${id}] 插件私有服务未注册: ${name}`);
          return rec.registry.get(name) as T;
        },
        tryRequire: <T>(name: string): T | undefined => rec.registry.get(name) as T | undefined,
        extensions: scopedExtensions,
        services: scopedServices,
      };
      const timeoutMs = rec.def.manifest.timeoutMs ?? this.defaultTimeoutMs;

      // v1.6.0：载体分派。JS 走 setup；WASM 走适配器（统一返回 teardown + carrier 信息）。
      // 两条路径共用上面的 ctx / 权限裁剪 / 依赖解析，因此行为一致。
      let result: void | (() => void) | undefined;
      const def = rec.def;
      if (def.carrier) {
        const bridge: CarrierHost = {
          extensions: this.extensions,
          registerModule: (mid: string, bytes: WasmBytes) => this.wasmHost!.registerModule(mid, bytes),
          unregisterModule: (mid: string) => this.wasmHost!.unregisterModule(mid),
          callKernel: (name: string, args: number[]) => this.wasmHost!.callKernel(name, args),
        };
        if (def.carrier.kind.startsWith('wasm:') && !this.experimental) {
          throw new Error(`[plugins] ${id} 使用实验性 WASM 载体，请在设置页开启「实验性内容」`);
        }
        // 自带 WASM 模块等价于「注册自定义模块」，必须声明 wasm:use；
        // 否则零权限插件可以绕过 scopeAPI 的 wasm 裁剪直接注册并实例化模块。
        if (def.carrier.kind === 'wasm:module' && !(rec.def.manifest.permissions ?? []).includes('wasm:use')) {
          throw new Error(`[plugins] ${id} 使用 wasm:module 载体需声明 wasm:use 权限`);
        }
        const activation =
          def.carrier.kind === 'wasm:module'
            ? activateModuleCarrier(def.carrier, ctx, bridge)
            : activateHostCarrier(def.carrier as import('./carriers/types').WasmHostCarrier, ctx, bridge);
        rec.teardown.push(activation.teardown);
        rec.carrier = activation.info;
      } else {
        // 插件启用即一次注册事务：setup 内的连续 register* 只在结束时刷新一次，
        // 避免批量 mod 内容把「全量配置重建 + 面板重建」乘以注册条数。
        // 注册表写入仍逐条同步生效；抛错也会刷新已执行部分（batch 的 finally）。
        // batchAsync：异步 setup 在 await 之后继续注册时批次依然有效（batch 的
        // finally 会在 Promise 返回时就退出，覆盖不到 await 之后的注册）。
        const setupResult = await withSetupTimeout(
          // batchAsync 由 CraftAPI 提供（SAFE_TOP_LEVEL）；若组装根/测试替身未暴露 batchAsync，
          // 退回直接调用 setup，保证插件初始化一定会执行。
          (base.batchAsync ?? ((fn: () => Promise<unknown>) => fn()))(() => Promise.resolve(def.setup!(ctx))),
          timeoutMs,
          id,
        );
        result = setupResult as void | (() => void);
      }
      if (rec.epoch !== epoch || this.disposed) {
        // 初始化期间被 disable / unload：清理，但不要覆盖 disabled 状态
        if (typeof result === 'function') rec.teardown.push(result);
        this.runTeardown(rec);
        channel.dispose();
        if (rec.channel === channel) rec.channel = undefined;
        return;
      }
      if (typeof result === 'function') rec.teardown.push(result);
      // 扩展点归属清理：任何载体停用都撤销本插件注册的全部扩展点
      rec.teardown.push(() => {
        this.extensions.unregisterOwner(id);
      });
      rec.state = 'enabled';
      rec.error = undefined;
      rec.durationMs = Date.now() - startedAt;
      this.events.emit('plugin:enabled', { id });
    } catch (e) {
      if (rec.epoch !== epoch || this.disposed) {
        // 取消路径：不标 failed，也不污染 plugin:error
        this.runTeardown(rec);
        channel.dispose();
        if (rec.channel === channel) rec.channel = undefined;
        return;
      }
      rec.state = 'failed';
      rec.error = e instanceof Error ? e.message : String(e);
      // 初始化中途失败也要清理已注册的订阅与钩子
      this.runTeardown(rec);
      rec.registry.clear();
      channel.dispose();
      if (rec.channel === channel) rec.channel = undefined;
      this.events.emit('plugin:error', { id, error: rec.error });
    }
  }

  private runTeardown(rec: InternalRecord): void {
    for (const fn of rec.teardown.splice(0).reverse()) {
      try {
        fn();
      } catch (e) {
        console.error(`[plugins] ${rec.def.manifest.id} teardown 失败`, e);
      }
    }
  }

  /** 已启用、且把 id 声明为必需依赖的插件 */
  private enabledDependents(id: string): string[] {
    const out: string[] = [];
    for (const r of this.records.values()) {
      if (r.def.manifest.id === id || r.state !== 'enabled') continue;
      for (const spec of r.def.manifest.dependencies ?? []) {
        if (parseDependency(spec)?.id === id) {
          out.push(r.def.manifest.id);
          break;
        }
      }
    }
    return out;
  }

  /**
   * 停用 / 卸载共用的内部实现。operation 只用于错误信息，让调用方看到与自身操作一致的提示
   * （unload 抛错时不应说“无法停用”），行为、事件与代次处理两者完全相同。
   * force=true 时跳过反向依赖保护（dispose / reload / 显式强制使用）。
   */
  private stopWithGuard(id: string, force: boolean, operation: string): void {
    const rec = this.records.get(id);
    if (!rec || rec.state === 'disabled') return;
    const dependents = this.enabledDependents(id);
    if (!force) {
      if (dependents.length > 0) {
        throw new Error(
          `[plugins] 无法${operation} ${id}：${dependents.join(', ')} 仍依赖它（先停用依赖方，或传 force=true 级联）`,
        );
      }
    } else {
      // 显式级联：依赖方先 teardown，再停用目标本身（保留 v1.4.9 的级联语义）
      for (const dep of dependents) this.stopWithGuard(dep, true, operation);
    }
    // 使进行中的 setup 失效：它返回后只做清理，不会再写回 enabled
    rec.epoch++;
    this.runTeardown(rec);
    rec.registry.clear();
    rec.channel?.dispose();
    rec.channel = undefined;
    rec.state = 'disabled';
    this.events.emit('plugin:disabled', { id });
  }

  /** force=true 时跳过反向依赖保护（dispose / 显式强制停用使用） */
  disable(id: string, force = false): void {
    this.stopWithGuard(id, force, '停用');
  }

  /**
   * 卸载：停用后从注册表移除，可再次注册同 id。
   * 与 disable 一样受反向依赖保护——若仍有启用中的插件依赖它，会抛错且**不会**移除记录；
   * 确实需要强制卸载时传 force=true（会连带依赖方失去依赖，调用方自行负责一致性）。
   */
  unload(id: string, force = false): void {
    this.stopWithGuard(id, force, '卸载');
    this.records.delete(id);
    // 可信标记跟随注册记录生命周期：卸载后同 id 的公开 register() 不得继承内置权限。
    this.trusted.delete(id);
  }

  /** v1.5.0：热重载 = 强制卸载 → 重新注册 → 重新启用 */
  async reload(id: string): Promise<void> {
    const rec = this.records.get(id);
    if (!rec) throw new Error(`[plugins] 插件未注册: ${id}`);
    const def = rec.def;
    const wasTrusted = this.trusted.has(id);
    this.unload(id, true);
    if (wasTrusted) this.registerBuiltin(def);
    else this.register(def);
    await this.enable(id);
    // enable 会把 setup 失败隔离为 failed 而不抛出；重载失败时不能谎报成功。
    const after = this.records.get(id);
    if (!after || after.state !== 'enabled') {
      throw new Error(`[plugins] 插件 ${id} 重载失败（${after?.state ?? 'missing'} ${after?.error ?? ''}）`);
    }
    this.events.emit('plugin:reloaded', { id });
  }

  list(): PluginRecord[] {
    return [...this.records.values()].map((r) => this.snapshot(r));
  }

  get(id: string): PluginRecord | undefined {
    const r = this.records.get(id);
    return r ? this.snapshot(r) : undefined;
  }

  /** v1.5.0：能力发现 */
  findByCapability(capability: string): string[] {
    return [...this.records.values()]
      .filter((r) => r.def.manifest.capabilities?.includes(capability))
      .map((r) => r.def.manifest.id);
  }

  stats(): PluginStats {
    const list = [...this.records.values()];
    const capabilities = new Set<string>();
    let totalEnableMs = 0;
    let warnings = 0;
    for (const r of list) {
      for (const c of r.def.manifest.capabilities ?? []) capabilities.add(c);
      totalEnableMs += r.durationMs ?? 0;
      warnings += r.warnings.length;
    }
    return {
      total: list.length,
      registered: list.filter((r) => r.state === 'registered').length,
      enabled: list.filter((r) => r.state === 'enabled').length,
      disabled: list.filter((r) => r.state === 'disabled').length,
      failed: list.filter((r) => r.state === 'failed').length,
      capabilities: [...capabilities].sort(),
      totalEnableMs,
      warnings,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // 强制路径：跳过反向依赖保护，确保全部插件落到 disabled 终态
    for (const id of [...this.records.keys()]) this.disable(id, true);
    // 保留注册表以便 service:ready / 调试面板在销毁后仍能查看最终状态
  }
}
