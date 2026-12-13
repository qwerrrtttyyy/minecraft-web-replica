/**
 * 组装根拆分后的共享上下文。
 *
 * `BootstrapCtx` 只持有最早建立、被多个领域模块依赖的基础对象；
 * 各 `buildXxx(ctx, ...parts)` 只读 ctx，不互相 import 实现，跨模块引用
 * 统一在 `wire.ts` 的 `wireAll` 阶段通过 `*Parts` 对象完成。
 */

import type { Engine } from '../core/engine';
import type { Services } from '../services';
import type { Options } from '../core/options';
import type { TextureAtlas } from '../gfx/atlas';
import type { Input } from '../input/input';
import type { PostFX } from '../gfx/postFx';
import type { QualityGovernor } from '../gfx/qualityGovernor';
import type { Particles } from '../gfx/particles';
import type { WeatherParticles } from '../gfx/weatherParticles';
import type { WasmRuntime } from '../wasm/runtime';
import type { WorldType, TerrainMode } from '../world/worldTypes';

export interface BootstrapCtx {
  engine: Engine;
  services: Services;
  settings: Options;
  atlas: TextureAtlas;
  input: Input;
  postFx: PostFX;
  qualityGovernor: QualityGovernor;
  particles: Particles;
  weatherParticles: WeatherParticles;
  wasm: WasmRuntime;
  /** 'on' | 'off'，由 ?perf=off 决定 */
  perfProfile: 'on' | 'off';
  benchMode: boolean;
  aaParam: string | null;
  legacyWater: boolean;
  packedLighting: boolean;
  worldType: WorldType;
  terrainMode: TerrainMode;
  /** 标题全景 / 首屏预载的启动半径（格） */
  startupRadius: number;
}
