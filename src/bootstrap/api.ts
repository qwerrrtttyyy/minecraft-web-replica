/**
 * CraftAPI 门面层（组装根负责注入容器并挂 window.CraftAPI）。
 *
 * 本模块只做「依赖装配」：把各 bootstrap parts 与组装根持有的状态机入口
 * （模式切换 / 复活 / TNT / 存档 provider / 诊断 / 摄影 / 设置应用）拼成
 * `createCraftAPI` 需要的 APIDeps，真实门面实现仍在 `src/api/CraftAPI.ts`。
 *
 * 插件拿到的 API 经 `scopeAPI` 按 manifest.permissions 裁剪；这里挂到 window 的是完整门面。
 */

import { type APIDeps, type CraftAPI, createCraftAPI, type PhotoAPI } from '../api/CraftAPI';
import { type MesherThreads, persistOptions, type QualityMode } from '../core/options';
import { clamp, type GameMode } from '../core/types';
import type { DiagnosticReport } from '../diagnostics/RuntimeDiagnostics';
import { parseKey } from '../player/survival';
import type { ISaveProvider } from '../save/save';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

/** 组装根（main.ts）持有、无法从 parts 推导的门面依赖 */
export interface ApiHost {
  respawn(): void;
  applyMode(m: GameMode): void;
  igniteTnt(x: number, y: number, z: number): void;
  getSaveProvider(): ISaveProvider;
  setSaveProvider(p: ISaveProvider): void;
  photo: PhotoAPI;
  diagnostics: {
    run(): DiagnosticReport;
    last(): DiagnosticReport | null;
  };
  /** 与设置页共用同一套应用逻辑（wire 层提供） */
  applyQuality(mode: QualityMode): void;
  applyMesherThreads(v: MesherThreads): void;
  importOptions(json: string): number;
  setDebugOverlay(v: boolean): void;
  /** 新方块 / 纹理注册后重建消费方（方块库 + Worker 配置） */
  onBlockRegistered(): void;
  /** 数据表（配方 / 熔炼 / 燃料 / 食物）注册后重建消费方索引（JEI + 合成面板） */
  rebuildContentIndex(): void;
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
  host: ApiHost,
): CraftAPI {
  const { services, settings } = ctx;
  const { events, plugins, extensions } = services;
  const { engine, input, sound, wasm, atlas } = base;
  const { registry, world, sky, chunks } = worldParts;
  const { survival } = survivalParts;
  const { entities, player } = entityParts;
  const { botany } = systemParts;
  const { touch } = uiParts;

  const deps: APIDeps = {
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
    respawn: host.respawn,
    setMode: host.applyMode,
    parseStack: parseKey,
    getSaveProvider: host.getSaveProvider,
    setSaveProvider: host.setSaveProvider,
    collectSave: saveParts.collectSave,
    applySave: saveParts.applySaveData,
    igniteTnt: host.igniteTnt,
    onBlockRegistered: host.onBlockRegistered,
    rebuildContentIndex: host.rebuildContentIndex,
    setRenderDistance: (v) => {
      settings.renderDistance = clamp(v, 2, 8);
      chunks.setRenderDistance(settings.renderDistance);
    },
    input: {
      getBinding: (a) => input.getBinding(a as Parameters<typeof input.getBinding>[0]),
      setBinding: (a, code) => input.setBinding(a as Parameters<typeof input.setBinding>[0], code),
      resetBindings: () => input.resetBindings(),
      get gamepadConnected() {
        return input.gamepadConnected;
      },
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
      uiParts.hud.setSound(v);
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
      host.applyQuality(v);
      persistOptions(settings);
    },
    setParticles: (v) => {
      settings.particles = v;
      base.particles.enabled = v;
      systemParts.flowerParticles.enabled = v;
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
      host.setDebugOverlay(v);
      persistOptions(settings);
    },
    setGreedy: (v) => {
      settings.greedy = v;
      chunks.greedy = v;
      persistOptions(settings);
    },
    setMesherThreads: (v) => {
      settings.mesherThreads = v;
      host.applyMesherThreads(v);
      persistOptions(settings);
    },
    setAutosaveInterval: (v) => {
      settings.autosaveInterval = clamp(v, 0, 120);
      persistOptions(settings);
    },
    exportOptions: () => JSON.stringify(settings, null, 2),
    importOptions: (json) => host.importOptions(json),
    botany,
    wasm,
    extensions,
    diagnostics: host.diagnostics,
    photo: host.photo,
  };

  return createCraftAPI(deps);
}
