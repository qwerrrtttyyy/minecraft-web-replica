/**
 * 组装根拆分后的共享上下文。
 *
 * `BootstrapCtx` 只持有最早建立、被多个领域模块依赖的基础对象；
 * 各 `buildXxx(ctx, ...parts)` 只读 ctx，不互相 import 实现，跨模块引用
 * 统一在 `wire.ts` 的 `wireAll` 阶段通过 `*Parts` 对象完成。
 *
 * 尚未可确定的值（worldType/terrainMode/legacyWater/packedLighting/startupRadius）
 * 不放入 ctx，改由需要它们的 build 函数以参数形式传入，保持单向数据流。
 */

import type { Engine } from '../core/engine';
import type { Options } from '../core/options';
import type { TextureAtlas } from '../gfx/atlas';
import type { Particles } from '../gfx/particles';
import type { PostFX } from '../gfx/postFx';
import type { QualityGovernor } from '../gfx/qualityGovernor';
import type { WeatherParticles } from '../gfx/weatherParticles';
import type { Input } from '../input/input';
import type { Services } from '../services';
import type { WasmRuntime } from '../wasm/runtime';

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
}
