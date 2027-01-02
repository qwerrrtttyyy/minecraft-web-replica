/**
 * 基础层：Engine、服务容器、软帧预算调度、粒子。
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
import type { RendererCapability } from '../gfx/renderBackend';
import { setWebGPURollback } from '../gfx/renderBackend';
import { installWebGPUMaterialBackend, selectRenderer } from '../gfx/rendererFactory';
import { WeatherParticles } from '../gfx/weatherParticles';
import { Input } from '../input/input';
import {
  createServices,
  type ErrorEventTargetLike,
  installConsoleCapture,
  installGlobalErrorCapture,
  TOKENS,
} from '../services';
import { createOrientationGate } from '../ui/orientationGate';
import { WasmRuntime } from '../wasm/runtime';

export interface BaseParts {
  engine: Engine;
  services: ReturnType<typeof createServices>;
  atlas: TextureAtlas;
  input: Input;
  sound: SoundEngine;
  particles: Particles;
  weatherParticles: WeatherParticles;
  uiRoot: HTMLDivElement;
  isMobile: boolean;
  perfProfile: 'on' | 'off';
  benchMode: boolean;
  aaParam: string | null;
  /** 引擎每帧原始耗时（ms），PerfService 读取 */
  rawFrame: { value: number };
  /** 卸载全局错误 / 控制台捕获桥（teardown 时调用） */
  disposeObservability: () => void;
}

/**
 * 构造渲染与基础服务。返回 null 表示 WebGL 不可用（已在 uiRoot 内渲染降级文案）。
 */
export function buildBase(
  app: HTMLElement,
  experimental = false,
  rollout: 'off' | 'canary' | 'full' = 'off',
  probedCapability: RendererCapability | null = null,
): BaseParts | null {
  const uiRoot = document.createElement('div');
  uiRoot.id = 'ui';
  document.body.appendChild(uiRoot);
  // N1：PWA 靠 manifest 锁横屏；普通浏览器竖屏用遮罩引导 + 「仍要游玩」兜底
  createOrientationGate(document.body);

  // 调试 / 基准参数必须在创建渲染器之前解析：MSAA 只能在上下文创建时决定
  const qs = new URLSearchParams(location.search);
  /** 运维通道：?resetRollback=1 清除一键回滚标记（不改变默认后端决策） */
  if (qs.get('resetRollback') === '1') {
    try {
      localStorage.removeItem('mc-ts-webgpu-rollback');
    } catch {
      /* 存储不可用时忽略 */
    }
  }
  /** 性能对照开关：?perf=off 在同一构建内恢复 D1–D4 的旧行为（真机 A/B 用） */
  const perfProfile = qs.get('perf') === 'off' ? 'off' : 'on';
  /** D5 真机基准：?bench=1 运行 35 秒固定场景并输出 JSON */
  const benchMode = qs.get('bench') === '1';
  const aaParam = qs.get('aa');

  // WebGPU 实验轨道：后端决策的真源在 gfx/rendererFactory。
  // experimental 由 boot 用 loadOptions() 预读（与 launch 的 settings.experimental 同源）。
  const selection = selectRenderer(location.search, experimental, undefined, rollout, undefined, probedCapability);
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
      aa: aaParam === 'msaa' ? 'msaa' : 'off',
      backendKind: selection.resolution.kind,
      rendererResolution: selection.resolution,
      createRenderer: selection.createRenderer ?? undefined,
      initRenderer: selection.initRenderer ?? undefined,
      watchDeviceLost: selection.watchDeviceLost ?? undefined,
      onRendererError: () => showRendererFallback('渲染器初始化失败，请刷新重试或用 ?renderer=webgl 回退。'),
      onRendererRollback: () => {
        setWebGPURollback(localStorage);
        showRendererFallback(
          'WebGPU 后端已回滚：刷新页面将以 WebGL 默认模式启动（本标记可用 ?resetRollback=1 清除）。',
        );
      },
    });
  } catch {
    showRendererFallback(webglFallback);
    return null;
  }

  const services = createServices();
  const { perf, scheduler } = services;
  // 运行时日志级别：?log=info|warn|error 降噪（默认 debug 全收，调试时可用 ?log=debug）
  const logParam = qs.get('log');
  if (logParam === 'debug' || logParam === 'info' || logParam === 'warn' || logParam === 'error') {
    services.log.setMinLevel(logParam);
  }
  // 观测层：全局未捕获异常 / Promise 拒绝 / console.warn|error 汇入日志与错误库。
  // 必须在创建业务对象前安装，才能覆盖启动阶段的异常。
  const disposeObservability = (() => {
    const disposers: (() => void)[] = [];
    if (typeof window !== 'undefined') {
      disposers.push(
        installGlobalErrorCapture({
          log: services.log,
          errors: services.errors,
          target: window as unknown as ErrorEventTargetLike,
        }),
      );
    }
    disposers.push(installConsoleCapture({ log: services.log, errors: services.errors }));
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers.reverse()) dispose();
    };
  })();
  const atlas = new TextureAtlas();
  const sound = new SoundEngine();

  // ---- 高性能服务体系：软帧预算调度（?sched=ms 覆盖，0 = 关闭裁剪，回到逐帧等价）----
  const schedParam = qs.get('sched');
  scheduler.setBudget(schedParam === null ? 12 : Math.max(0, Math.min(60, Number(schedParam) || 0)));

  const isMobile = engine.isMobile;
  const input = new Input(engine.renderer.domElement, isMobile);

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
    particles,
    weatherParticles,
    uiRoot,
    isMobile,
    perfProfile,
    benchMode,
    aaParam,
    rawFrame,
    disposeObservability,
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
