/**
 * CraftAPI 门面层：组装根把各 parts 装配成 `createCraftAPI` 需要的 APIDeps。
 *
 * 这里不再有任何占位实现——门面的全部能力都落到真实系统实例上，
 * 插件经 `ctx.api`（PluginService.scopeAPI 按权限裁剪后的副本）与
 * `window.CraftAPI`（宿主完整视图）拿到的都是同一份真实门面。
 */

import { type CraftAPI, createCraftAPI, type PhotoAPI } from '../api/CraftAPI';
import type { DiagnosticReport } from '../diagnostics/RuntimeDiagnostics';
import type { GameAction } from '../input/keybindings';
import { parseKey } from '../player/survival';
import type { ISaveProvider } from '../save/save';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { SettingsApi, WireState } from './wire';
import type { WorldParts } from './world';

/** 组装根在 wire 之后才能确定的依赖（状态机函数 / 诊断 / 摄影 / 注册刷新回调） */
export interface ApiBuildInput {
  state: WireState;
  settingsApi: SettingsApi;
  diagnostics: { run(): DiagnosticReport; last(): DiagnosticReport | null };
  photo: PhotoAPI;
  /** 方块 / 纹理注册后重建 Worker 网格配置并重排已有网格 */
  onBlockRegistered(): void;
  /** 内容注册表变更后重建消费方索引（JEI 倒排表等） */
  rebuildContentIndex(): void;
  getSaveProvider(): ISaveProvider;
  setSaveProvider(p: ISaveProvider): void;
}

export function buildApi(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  uiParts: UIParts,
  saveParts: SaveParts,
  input: ApiBuildInput,
): CraftAPI {
  const { services } = ctx;
  const { registry, world, sky, chunks } = worldParts;
  const { survival } = survivalParts;
  const { entities, player } = entityParts;
  const { botany } = systemParts;
  const { state, settingsApi } = input;
  void uiParts;

  return createCraftAPI({
    engine: base.engine,
    events: services.events,
    plugins: services.plugins,
    registry,
    atlas: base.atlas,
    world,
    player,
    entities,
    sky,
    chunks,
    sound: base.sound,
    survival,
    respawn: state.respawn,
    setMode: state.applyMode,
    parseStack: (key) => parseKey(key),
    getSaveProvider: input.getSaveProvider,
    setSaveProvider: input.setSaveProvider,
    collectSave: saveParts.collectSave,
    applySave: saveParts.applySaveData,
    igniteTnt: state.igniteTnt,
    onBlockRegistered: input.onBlockRegistered,
    rebuildContentIndex: input.rebuildContentIndex,
    setRenderDistance: settingsApi.renderDistance,
    input: {
      getBinding: (a) => base.input.getBinding(a as GameAction),
      setBinding: (a, code) => base.input.setBinding(a as GameAction, code),
      resetBindings: () => base.input.resetBindings(),
      get gamepadConnected() {
        return base.input.gamepadConnected;
      },
    },
    setSensitivity: settingsApi.sensitivity,
    setFov: settingsApi.fov,
    setSound: settingsApi.sound,
    setVolume: settingsApi.volume,
    setInvertY: settingsApi.invertY,
    setQuality: settingsApi.quality,
    setParticles: settingsApi.particles,
    setViewBob: settingsApi.viewBob,
    setAutoJump: settingsApi.autoJump,
    setTouchSensitivity: settingsApi.touchSensitivity,
    setDebugOverlay: settingsApi.debugOverlay,
    setGreedy: settingsApi.greedy,
    setMesherThreads: settingsApi.mesherThreads,
    setAutosaveInterval: settingsApi.autosaveInterval,
    exportOptions: settingsApi.exportOptions,
    importOptions: settingsApi.importOptions,
    botany,
    wasm: base.wasm,
    extensions: services.extensions,
    diagnostics: input.diagnostics,
    photo: input.photo,
  });
}
