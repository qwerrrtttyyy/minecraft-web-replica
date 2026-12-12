// v1.6.0：插件载体（js / wasm:module / wasm:host）

// v3（PR-1）：第三方插件可申请的宿主能力门面与权限映射
export type { UiCapabilities } from './capabilities';
export { UI_CAPABILITIES_TOKEN, UI_CAPABILITY_PERMISSIONS } from './capabilities';
export type {
  CarrierActivation,
  CarrierHost,
  CarrierInfo,
  PluginCarrier,
  WasmBytes,
  WasmHostCarrier,
  WasmModuleCarrier,
} from './carriers/types';
export type { EmitResult, ExtensionHandler, ExtensionInfo, ExtensionStats, WorldgenColumnPayload } from './extensions';
// v1.6.0：扩展点注册表
export { EXTENSION_POINTS, ExtensionRegistry } from './extensions';
export type { PluginSourceOptions } from './loader';
export { loadPluginDefinition, PluginLoadError } from './loader';
export type { NetCapabilities } from './netCapabilities';
export { NET_CAPABILITIES_TOKEN, NET_CAPABILITY_PERMISSIONS } from './netCapabilities';
export type {
  PluginContext,
  PluginDefinition,
  PluginManifest,
  PluginPermission,
  PluginRecord,
  PluginState,
  PluginStats,
} from './PluginContext';
export type { PluginServiceOptions } from './PluginService';
export { PluginService, scopeAPI } from './PluginService';
export type { Comparator, ComparatorOp, DependencySpec, Version, VersionRange } from './semver';
export { compareVersions, parseDependency, parseRange, parseVersion, satisfies } from './semver';
export type { PluginStorage, PluginStorageProvider } from './storage';
export {
  createPluginStorage,
  defaultPluginStorageProvider,
  LocalStoragePluginStorageProvider,
  MemoryPluginStorageProvider,
} from './storage';
