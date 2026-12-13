/**
 * 基础层：Engine、服务容器、后处理、帧预算、粒子、WASM。
 *
 * 独立于设置与存档（settings 在 provider/saved 之后才确定），
 * 因此本模块不依赖 settings；downstream 通过 BootstrapCtx.settings 获取。
 */

import { SoundEngine } from '../audio/sound';
import { Engine } from '../core/engine';
import { TextureAtlas } from '../gfx/atlas';
import { Particles } from '../gfx/particles';
import { PostFX } from '../gfx/postFx';
import { QualityGovernor } from '../gfx/qualityGovernor';
import { WeatherParticles } from '../gfx/weatherParticles';
import { Input } from '../input/input';
import { createServices, TOKENS } from '../services';
import { createOrientationGate } from '../ui/orientationGate';
import { WasmRuntime } from '../wasm/runtime';

export interface BaseParts {
  engine: Engine;
  services: ReturnType<typeof createServices>;
  atlas: TextureAtlas;
  input: Input;
  sound: SoundEngine;
  postFx: PostFX;
  qualityGovernor: QualityGovernor;
  particles: Particles;
  weatherParticles: WeatherParticles;
  wasm: WasmRuntime;
  uiRoot: HTMLDivElement;
  isMobile: boolean;
  perfProfile: 'on' | 'off';
  benchMode: boolean;
  aaParam: string | null;
}

/** 原始帧耗时，由 engine.onRawFrame 逐帧写入，供 quality scheduler 读取。 */
export const rawFrameMs = { value: 16.7 };

export function buildBase(app: HTMLElement): BaseParts {
  const uiRoot = document.createElement('div');
  uiRoot.id = 'ui';
  document.body.appendChild(uiRoot);
  createOrientationGate(document.body);

  const qs = new URLSearchParams(location.search);
  const perfProfile = qs.get('perf') === 'off' ? 'off' : 'on';
  const benchMode = qs.get('bench') === '1';
  const aaParam = qs.get('aa');

  let engine: Engine;
  try {
    engine = new Engine(app, {
      aa: aaParam === 'msaa' || aaParam === 'ssaa' ? aaParam : 'off',
      maxPixelRatio: perfProfile === 'off' ? 1.5 : undefined,
    });
  } catch {
    uiRoot.innerHTML =
      '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#e8e8e8;font-size:15px;background:#1a1a22;padding:24px;text-align:center">当前浏览器不支持 WebGL，无法运行本演示。请更换现代浏览器（Chrome / Edge / Safari / Firefox）。</div>';
    throw new Error('WebGL 不可用');
  }

  const { container, events, plugins, extensions, perf, scheduler } = createServices();
  const atlas = new TextureAtlas();
  const sound = new SoundEngine();
  const postFx = new PostFX(engine.renderer, engine.scene, engine.camera, engine.aaMode === 'msaa' ? 4 : 0);
  engine.setPostFx(postFx);

  const schedParam = qs.get('sched');
  scheduler.setBudget(schedParam === null ? 12 : Math.max(0, Math.min(60, Number(schedParam) || 0)));

  const isMobile = engine.isMobile;
  const input = new Input(engine.renderer.domElement, isMobile);
  const qualityGovernor = new QualityGovernor({
    targetFps: 120,
    maxTargetFps: isMobile ? 60 : 240,
    minScale: isMobile ? 0.4 : 0.5,
    maxScale: 1,
    stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
  });

  engine.onRawFrame = (dtSeconds) => {
    rawFrameMs.value = dtSeconds * 1000;
    perf.endFrame(rawFrameMs.value);
  };

  const particles = new Particles(engine.scene, isMobile ? 380 : 800);
  const weatherParticles = new WeatherParticles(engine.scene, engine.camera, isMobile);

  const wasm = new WasmRuntime({
    enabled: false, // 由 settings.experimental 后续覆盖
    wasmParam: qs.get('wasm'),
    onReady: (e) => events.emit('wasm:ready', e),
    onFallback: (e) => events.emit('wasm:fallback', e),
  });
  container.provide(TOKENS.Wasm, wasm);
  wasm.init();

  return {
    engine,
    services: { container, events, plugins, extensions, perf, scheduler },
    atlas,
    input,
    sound,
    postFx,
    qualityGovernor,
    particles,
    weatherParticles,
    wasm,
    uiRoot,
    isMobile,
    perfProfile,
    benchMode,
    aaParam,
  };
}
