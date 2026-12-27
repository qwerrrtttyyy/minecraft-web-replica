import type { CraftAPI } from '../api/CraftAPI';
import type { BuiltinDeps } from '../plugins/builtin/deps';
import type { WasmRuntime } from '../wasm/runtime';
import type { World } from '../world/world';
import { EventService } from './events';
import { ErrorReporter } from './logging/ErrorReporter';
import { LOG_TOKEN, LogService } from './logging/LogService';
import { registerBuiltinTransports } from './net/builtinTransports';
import { NET_REGISTRY_TOKEN, NetRegistry } from './net/NetRegistry';
import { FrameScheduler, PerfService } from './perf';
import { NET_CAPABILITIES_TOKEN, PluginService, type PluginServiceOptions, UI_CAPABILITIES_TOKEN } from './plugins';
import type { WasmBytes } from './plugins/carriers/types';
import { ExtensionRegistry } from './plugins/extensions';
import type { PluginSaveBag } from './plugins/saveBag';
import { ServiceContainer, token } from './ServiceContainer';
import type { PanelHost } from './ui/PanelHost';

/** 全局服务令牌：组装根 provide，插件与门面 require */
export const TOKENS = {
  Events: token<EventService>('events'),
  Plugins: token<PluginService>('plugins'),
  Extensions: token<ExtensionRegistry>('extensions'),
  CraftAPI: token<CraftAPI>('api'),
  BuiltinDeps: token<BuiltinDeps>('builtin-deps'),
  /** v1.5.0：WASM 运行时（由组装根在世界生成前创建并注入） */
  Wasm: token<WasmRuntime>('wasm'),
  /** A2-5：按世界存档的插件数据袋（SaveData.plugins） */
  PluginSaveBag: token<PluginSaveBag>('plugin-save-bag'),
  /** A2-5：插件 UI 宿主（暂停菜单面板 / HUD 锚点 / 快捷栏装饰） */
  PanelHost: token<PanelHost>('panel-host'),
  /** v3（PR-1）：第三方插件按权限取用的宿主能力（面板 / HUD / 逐帧系统），scopeServices 负责裁剪 */
  UiCapabilities: UI_CAPABILITIES_TOKEN,
  /** v3（PR-2）：网络扩展点注册表（仅可信内置插件可取；第三方经 NetCapabilities 裁剪视图） */
  NetRegistry: NET_REGISTRY_TOKEN,
  /** v3（PR-2）：第三方插件按权限取用的网络能力（传输工厂 / 自定义消息），scopeServices 负责裁剪 */
  NetCapabilities: NET_CAPABILITIES_TOKEN,
  /** v3：统一日志服务（所有插件与内置模块可取用） */
  Log: LOG_TOKEN,
  /** 观测层：错误归一化 / 去重记录 / 错误报告数据源 */
  Errors: token<ErrorReporter>('errors'),
  /** v1.6.0-beta.3：世界实例。联机插件经此挂载编辑外发钩子（editHook），不碰引擎内部 */
  World: token<World>('world'),
  /**
   * Rust 插件 V2 的编译层 WASM 服务门面（v1.6.3 实验性）。
   * 服务集合由 native/rust-plugin-v2/services/manifest.json 在构建期静态声明，
   * 组装根按清单 provide；运行时不开放动态注册。结构类型避免与插件模块循环依赖。
   */
  RustV2Services:
    token<Readonly<Record<string, Readonly<Record<string, (...args: number[]) => number>>>>>('rust-v2-services'),
  /** 性能监控服务（逐系统耗时采样） */
  Perf: token<PerfService>('perf'),
  /** 帧预算调度器（分阶段 / 优先级 / 软帧预算） */
  Scheduler: token<FrameScheduler>('scheduler'),
};

export interface Services {
  container: ServiceContainer;
  events: EventService;
  plugins: PluginService;
  extensions: ExtensionRegistry;
  perf: PerfService;
  scheduler: FrameScheduler;
  /** v3（PR-2）：网络扩展点注册表（已含内置 rtc 传输） */
  net: NetRegistry;
  /** v3：统一日志服务 */
  log: LogService;
  /** 观测层：错误库（全局捕获 / 调度器 / 事件总线 / 控制台错误统一汇聚） */
  errors: ErrorReporter;
}

/**
 * 创建服务层。组装根（main.ts）只负责调用它、注入业务依赖、启动插件；
 * 业务模块不再自行 new EventBus，也不再互相传裸闭包。
 *
 * v1.6.0：扩展注册表在此时创建并与 PluginService 共享；WASM 载体桥接用「延迟代理」，
 * 因为 WasmRuntime 由组装根稍后（世界生成前）才注入容器，而 enable() 更晚才调用。
 */
export function createServices(options?: PluginServiceOptions): Services {
  const container = new ServiceContainer();
  const events = container.provide(TOKENS.Events, new EventService());
  const extensions = container.provide(TOKENS.Extensions, new ExtensionRegistry());
  // 网络扩展点：注册表先建，随后注册内置 'rtc' 传输（真实 WebRTC + 手工信令）
  const net = container.provide(TOKENS.NetRegistry, new NetRegistry());
  registerBuiltinTransports(net);
  // 统一日志服务（环形缓冲 + 订阅 / 出口）；console sink 由装配根按需挂上
  const log = container.provide(TOKENS.Log, new LogService({ capacity: 500 }));
  // 错误库：调度器 / 事件总线 / 全局捕获 / 控制台错误都汇聚到这里
  const errors = container.provide(TOKENS.Errors, new ErrorReporter({ capacity: 200 }));
  events.setErrorHandler((info) => {
    log.captureError('events', info.error, { type: info.type, subscriber: info.label });
    errors.report(info.error, 'event', `${info.type}:${info.label}`);
  });
  // 性能监控服务先行创建，供调度器逐系统喂入耗时
  const perf = container.provide(TOKENS.Perf, new PerfService());
  // 调度器隔离的系统异常必须进入日志与错误库，而不是只打一行 console.error
  const scheduler = container.provide(
    TOKENS.Scheduler,
    new FrameScheduler({
      perf,
      onError: (name, error) => {
        log.captureError('scheduler', error, { system: name });
        errors.report(error, 'scheduler', name);
      },
    }),
  );
  const wasmHost = {
    registerModule: (id: string, bytes: WasmBytes) => container.require(TOKENS.Wasm).registerModule(id, bytes),
    unregisterModule: (id: string) => container.require(TOKENS.Wasm).unregisterModule(id),
    callKernel: (name: string, args: number[]) => container.require(TOKENS.Wasm).callKernel(name, args),
  };
  // api getter 延迟到 CraftAPI 注入容器之后才被 enable() 调用
  const plugins = container.provide(
    TOKENS.Plugins,
    new PluginService(events, container, () => container.require(TOKENS.CraftAPI), {
      ...options,
      extensions,
      wasmHost,
    }),
  );
  return {
    container,
    events,
    plugins,
    extensions,
    perf,
    scheduler,
    net,
    log,
    errors,
  };
}

export type { EditSource } from '../core/types';
export { EventService, EventService as EventBus } from './events';
export type {
  ConsoleCaptureDeps,
  ConsoleCaptureLevel,
  ErrorEventLike,
  ErrorEventTargetLike,
  ErrorLocation,
  ErrorRecord,
  ErrorReportBundle,
  ErrorReporterOptions,
  ErrorReportInput,
  ErrorSource,
  ErrorSummary,
  GlobalCaptureDeps,
  RejectionEventLike,
} from './logging/ErrorReporter';
export {
  buildErrorReport,
  ErrorReporter,
  formatErrorReportText,
  installConsoleCapture,
  installGlobalErrorCapture,
} from './logging/ErrorReporter';
export type {
  LogChild,
  LogEntry,
  LogLevel,
  LogQuery,
  LogSink,
  LogStats,
  SerializedError,
} from './logging/LogService';
export {
  consoleSink,
  formatLogArgs,
  formatLogEntry,
  LOG_LEVEL_WEIGHT,
  LOG_TOKEN,
  LogService,
  safeJson,
  serializeError,
} from './logging/LogService';
export { registerBuiltinTransports } from './net/builtinTransports';
export type {
  CustomMessageEvent,
  CustomMessageHandler,
  NetMessageCodec,
  NetTransportFactory,
  NetTransportRequest,
} from './net/NetRegistry';
export {
  DEFAULT_TRANSPORT_ID,
  encodeCustomMessage,
  jsonCodec,
  NET_CUSTOM_TYPE_MIN,
  NET_REGISTRY_TOKEN,
  NetRegistry,
} from './net/NetRegistry';
export type {
  PerfReport,
  PerfStats,
  SchedulerSlotStats,
  SchedulerStats,
  SystemPerf,
  SystemPhase,
  SystemSpec,
  SystemTier,
} from './perf';
export { FrameScheduler, PerfService, SYSTEM_PHASES } from './perf';
export type {
  EmitResult,
  ExtensionInfo,
  ExtensionStats,
  NetCapabilities,
  PluginCarrier,
  PluginContext,
  PluginDefinition,
  PluginManifest,
  PluginPermission,
  PluginRecord,
  PluginServiceOptions,
  PluginState,
  PluginStats,
  UiCapabilities,
  WasmBytes,
  WasmHostCarrier,
  WasmModuleCarrier,
  WorldgenColumnPayload,
} from './plugins';
export { EXTENSION_POINTS, ExtensionRegistry, PluginService, scopeAPI } from './plugins';
export { NET_CAPABILITIES_TOKEN, NET_CAPABILITY_PERMISSIONS } from './plugins/netCapabilities';
export { CHUNK_SIZE, createReassembler, needsChunking, splitFrame } from './replay/chunking';
export type { NetEdit, RemoteWorld } from './replay/editLog';
/** v1.6.0-beta.3 联机基础：序号化编辑日志、传输抽象、协议与会话状态机 */
export { EditLog } from './replay/editLog';
export type {
  BroadcasterSources,
  DropLike,
  EntityDespawnEvent,
  EntityNetEvent,
  EntityPos,
  EntitySpawnEvent,
  MobLike,
} from './replay/entitySync';
export {
  decodeEntityDespawnBatch,
  decodeEntityMove,
  decodeEntitySpawnBatch,
  encodeEntityDespawnBatch,
  encodeEntityMove,
  encodeEntitySpawnBatch,
  HostEntityBroadcaster,
} from './replay/entitySync';
export type { LinkStatus, LinkWorld, PlayerStateSample, TransportFactory } from './replay/linkup';
export { MultiplayerLink, trimSignalsWhenConnected } from './replay/linkup';
export type { WorldSimulationPolicy } from './replay/policy';
export { acquireWorldSimulation, worldSimulationPolicy } from './replay/policy';
export type {
  AttackIntentBody,
  DamageBody,
  EntityHurtBody,
  KickBody,
  PendingEdit,
  PingBody,
  PlayerDeathBody,
  PlayerStateBody,
} from './replay/protocol';
export {
  decodeAttackIntent,
  decodeControl,
  decodeDamage,
  decodeEditsMessage,
  decodeEntityHurt,
  decodeKick,
  decodeMessage,
  decodePing,
  decodePlayerDeath,
  decodePlayerState,
  encodeAttackIntentMessage,
  encodeControl,
  encodeDamageMessage,
  encodeEditsMessage,
  encodeEntityHurtMessage,
  encodeKickMessage,
  encodeMessage,
  encodePendingEditsMessage,
  encodePingMessage,
  encodePlayerDeathMessage,
  encodePlayerStateMessage,
  MESSAGE_TYPE,
  PROGRESS_BODY,
  PROTOCOL_VERSION,
} from './replay/protocol';
export type { RtcState, SignalMessage } from './replay/rtcTransport';
export {
  decodeSignals,
  encodeSignals,
  ManualSignaling,
  RtcTransport,
} from './replay/rtcTransport';
export type { SessionWorld } from './replay/session';
export { GuestSession, HostSession } from './replay/session';
export type { MessageHandler, NetTransport, TransportState } from './replay/transport';
export { LoopbackBus } from './replay/transport';
export type { Disposable, ServiceToken } from './ServiceContainer';
export { ServiceContainer, token } from './ServiceContainer';
