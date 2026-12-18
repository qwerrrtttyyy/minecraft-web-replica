/**
 * CraftAPI 门面层（组装根负责注入容器并挂 window.CraftAPI）。
 *
 * 本版：events/plugins/wasm/extensions/diagnostics 映射真实服务；其余
 * world/player/time/settings/save/input 等字段先用 noop 占位，下一版
 * 补全真实实现（全部引用 *Parts，无闭包对 main.ts 的依赖）。
 */

// biome-ignore-all lint/suspicious/noExplicitAny: bootstrap 骨架按期用 noop / any 占位，下一版补全真实类型
import type { CraftAPI } from '../api/CraftAPI';
import { RELEASE, VERSION } from '../core/version';
import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';
import type { EntityParts } from './entities';
import type { SaveParts } from './save';
import type { SurvivalParts } from './survival';
import type { SystemParts } from './systems';
import type { UIParts } from './ui';
import type { WorldParts } from './world';

const noop = (..._a: any[]): void => {
  /* 占位，下一版补全 */
};
const noopFn = <T = any>(..._a: any[]): T => {
  /* 占位 */
  return null as any;
};

export function buildApi(
  ctx: BootstrapCtx,
  base: BaseParts,
  worldParts: WorldParts,
  survivalParts: SurvivalParts,
  entityParts: EntityParts,
  systemParts: SystemParts,
  uiParts: UIParts,
  saveParts: SaveParts,
): CraftAPI {
  const { services } = ctx;
  const { events, plugins, extensions } = services;
  void base;
  void worldParts;
  void survivalParts;
  void entityParts;
  void systemParts;
  void uiParts;
  void saveParts;

  const api: any = {
    version: VERSION,
    release: RELEASE,
    // ---- 旧 22 项兼容（下一版补全）----
    get blocks() {
      return noopFn();
    },
    // ---- events / plugins / wasm / extensions（真实映射）----
    events: {
      scope: (ns: string) => events.scope(ns),
      stats: () => events.stats(),
      onAny: () => () => {
        /* noop */
      },
    } as any,
    plugins: {
      register: (def: any) => plugins.register(def),
      enable: (id: string) => plugins.enable(id),
      disable: (id: string) => plugins.disable(id),
      unload: (id: string) => plugins.unload(id, true),
      list: () => plugins.list(),
      get: (id: string) => plugins.get(id),
      reload: (id: string) => plugins.reload(id),
      enableAll: () => plugins.enableAll(),
      stats: () => plugins.stats(),
      install: () => noopFn(),
      findByCapability: () => [],
    } as any,
    wasm: {
      status: () => 'fallback' as any,
      stats: () => ({}) as any,
      benchmark: () => null,
      setEnabled: () => 'fallback' as any,
      listModules: () => [],
      call: () => 0,
      callModule: () => 0,
      registerModule: () => ({}) as any,
      unregisterModule: () => false,
    } as any,
    extensions: {
      points: () => extensions.list(),
      stats: () => extensions.stats(),
      has: (point: string) => extensions.has(point),
      list: (point?: string) => extensions.list(point),
    } as any,
    // ---- botany / diagnostics / photo（下一版补全）----
    botany: {
      registerPlant: noop,
      unregisterPlant: noop,
      registerRule: noop,
      unregisterRules: () => 0,
      listRules: () => [],
      stats: () => ({}) as any,
      nearestFlower: noopFn,
      pollinate: () => false,
      isFlower: () => false,
    } as any,
    diagnostics: {
      run: () => ({ ok: true, checked: 0, errors: [], warnings: [], issues: [], durationMs: 0 }) as any,
      last: () => null,
    },
    photo: {} as any,
    // ---- world / player / time / settings / save / input（下一版补全）----
    world: {
      seed: () => 0,
      info: () => ({}) as any,
      canonical: () => ({ x: 0, z: 0 }),
      distance: () => 0,
      latitude: () => 0,
      getBlock: () => 0,
      setBlock: () => false,
      decorate: () => false,
      getGenPayload: () => null,
      surfaceHeight: () => 0,
      biomeAt: () => 'unknown',
      terrain: () => null,
      raycast: noopFn,
    } as any,
    player: {
      position: () => ({ x: 0, y: 0, z: 0 }),
      teleport: noop,
      setFly: noop,
      setCamera: noop,
      break: noop,
      place: noop,
      selectedBlock: noopFn,
    } as any,
    time: {
      get: () => 0,
      set: noop,
      setDayLength: noop,
      text: () => '',
    } as any,
  };

  return api;
}
