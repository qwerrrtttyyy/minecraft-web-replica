/**
 * 基础层：Engine、服务容器、后处理、帧预算、粒子。
 *
 * 独立于设置与存档（settings 在 launch 阶段才确定），因此本模块不依赖 settings；
 * downstream 通过 BootstrapCtx.settings 获取。WASM 内核依赖 settings.experimental
 * 且必须在生成器构造前完成自检，故单独由 `buildWasm` 在 launch 之后调用。
 */

import { SoundEngine } from '../audio/sound';
import { Engine } from '../core/engine';
import type { Options } from '../core/options';
import { TextureAtlas } from '../gfx/atlas';
import { Particles } from '../gfx/particles';
import { PostFX } from '../gfx/postFx';
import { QualityGovernor } from '../gfx/qualityGovernor';
import { installWebGPUMaterialBackend, selectRenderer } from '../gfx/rendererFactory';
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
  uiRoot: HTMLDivElement;
  isMobile: boolean;
  perfProfile: 'on' | 'off';
  benchMode: boolean;
  aaParam: string | null;
  /** 引擎每帧原始耗时（ms），quality scheduler 读取 */
  rawFrame: { value: number };
}

/**
 * 构造渲染与基础服务。返回 null 表示 WebGL 不可用（已在 uiRoot 内渲染降级文案）。
 */
export function buildBase(app: HTMLElement, experimental = false): BaseParts | null {
  const uiRoot = document.createElement('div');
  uiRoot.id = 'ui';
  document.body.appendChild(uiRoot);
  // N1：PWA 靠 manifest 锁横屏；普通浏览器竖屏用遮罩引导 + 「仍要游玩」兜底
  createOrientationGate(document.body);

  // 调试 / 基准参数必须在创建渲染器之前解析：MSAA 只能在上下文创建时决定
  const qs = new URLSearchParams(location.search);
  /** 性能对照开关：?perf=off 在同一构建内恢复 D1–D4 的旧行为（真机 A/B 用） */
  const perfProfile = qs.get('perf') === 'off' ? 'off' : 'on';
  /** D5 真机基准：?bench=1 运行 35 秒固定场景并输出 JSON */
  const benchMode = qs.get('bench') === '1';
  const aaParam = qs.get('aa');

  // WebGPU 技术更新 · 阶段 0：后端决策的真源在 gfx/rendererFactory。
  // experimental 由 boot 在 resolveLaunch 之前用 loadOptions() 预读（该字段只来自
  // localStorage，与 launch 的 settings.experimental 同源）；材料门控未解除前恒为 WebGL，
  // Engine 路径与改造前逐位一致，阶段 1 解除门控后这根接线即刻生效。
  const selection = selectRenderer(location.search, experimental);
  // 阶段 1：只有真的选中 WebGPU 才装 TSL 材质工厂；必须在 ChunkManager / Sky 构造之前
  if (selection.resolution.kind === 'webgpu') installWebGPUMaterialBackend();

  /** 同步构造失败与异步 init 失败共用同一块降级文案 */
  const showRendererFallback = (detail: string) => {
    uiRoot.innerHTML = `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#e8e8e8;font-size:15px;background:#1a1a22;padding:24px;text-align:center">${detail}</div>`;
  };
  const webglFallback =
    '当前浏览器不支持 WebGL，无法运行本演示。请更换现代浏览器（Chrome / Edge / Safari / Firefox）。';

  let engine: Engine;
  try {
    engine = new Engine(app, {
      aa: aaParam === 'msaa' || aaParam === 'ssaa' ? aaParam : 'off',
      // ?perf=off 恢复移动端旧的 DPR 1.5 上限做真机 A/B
      maxPixelRatio: perfProfile === 'off' ? 1.5 : undefined,
      backendKind: selection.resolution.kind,
      rendererResolution: selection.resolution,
      createRenderer: selection.createRenderer ?? undefined,
      initRenderer: selection.initRenderer ?? undefined,
      onRendererError: () => showRendererFallback('渲染器初始化失败，请刷新重试或用 ?renderer=webgl 回退。'),
    });
  } catch {
    showRendererFallback(webglFallback);
    return null;
  }

  const services = createServices();
  const { perf, scheduler } = services;
  const atlas = new TextureAtlas();
  const sound = new SoundEngine();
  // ---- 后处理链：默认 off，引擎直出；启用后接管渲染 ----
  // 惰性初始化：preset=off 时不分配任何渲染目标，切档才构建 composer。
  // 阶段 2：WebGPU 后端没有 WebGLRenderer，但已注册 TSL 节点后处理工厂，
  // 把 engine.renderer 作为第五参数传入，PostFX 会构造节点管线接管渲染；
  // 默认 WebGL 构建下注册处为空，第五参数为 null，构造与逐帧行为逐位不变。
  const postFx = new PostFX(
    engine.webglRenderer,
    engine.scene,
    engine.camera,
    engine.aaMode === 'msaa' ? 4 : 0,
    engine.webglRenderer ? null : engine.renderer,
  );
  engine.setPostFx(postFx);

  // ---- 高性能服务体系：软帧预算调度（?sched=ms 覆盖，0 = 关闭裁剪，回到逐帧等价）----
  const schedParam = qs.get('sched');
  scheduler.setBudget(schedParam === null ? 12 : Math.max(0, Math.min(60, Number(schedParam) || 0)));

  const isMobile = engine.isMobile;
  const input = new Input(engine.renderer.domElement, isMobile);

  // ---- 帧预算 governor：跨端动态分辨率的大脑（桌面 / 移动同一套，仅起点与下限不同）----
  const qualityGovernor = new QualityGovernor({
    // targetFps 为「设置档」；effective 取 min(它, 屏幕实测刷新率, maxTargetFps)
    targetFps: 120,
    maxTargetFps: isMobile ? 60 : 240,
    minScale: isMobile ? 0.4 : 0.5,
    maxScale: 1,
    stepMode: perfProfile === 'off' ? 'fine' : 'coarse',
  });

  const rawFrame = { value: 16.7 };
  engine.onRawFrame = (dtSeconds) => {
    rawFrame.value = dtSeconds * 1000;
    perf.endFrame(rawFrame.value);
  };

  const particles = new Particles(engine.scene, isMobile ? 380 : 800);
  const weatherParticles = new WeatherParticles(engine.scene, engine.camera, isMobile);

  return {
    engine,
    services,
    atlas,
    input,
    sound,
    postFx,
    qualityGovernor,
    particles,
    weatherParticles,
    uiRoot,
    isMobile,
    perfProfile,
    benchMode,
    aaParam,
    rawFrame,
  };
}

/**
 * 实验性 WASM 内核（默认关闭；?wasm=0 强制关闭，?wasm=force 强制安装）。
 * 必须在 DefaultGenerator 构造前完成自检与基准决策；失败自动回退纯 JS。
 * 参数优先级由 WasmRuntime 统一解析（0 > force > 实验性设置 > 自适应）。
 */
export function buildWasm(base: BaseParts, settings: Options): WasmRuntime {
  const { services } = base;
  const wasm = new WasmRuntime({
    enabled: settings.experimental,
    wasmParam: new URLSearchParams(location.search).get('wasm'),
    onReady: (e) => services.events.emit('wasm:ready', e),
    onFallback: (e) => services.events.emit('wasm:fallback', e),
  });
  services.container.provide(TOKENS.Wasm, wasm);
  wasm.init();
  return wasm;
}
