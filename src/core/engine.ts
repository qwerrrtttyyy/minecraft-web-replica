import * as THREE from 'three';
import type { RendererKind, RendererResolution } from '../gfx/renderBackend';
import { detectHost, type HostInfo } from '../platform/host';
import { clamp, type System } from './types';

/**
 * 相机默认远平面。与 main.ts 的 farplane 系统共用同一常量，
 * 避免构造初值（旧为 900）与首帧收敛值不一致导致的深度精度浪费。
 */
export const CAMERA_DEFAULT_FAR = 520;

/**
 * 抗锯齿档位（实验设置，URL ?aa= 选择）：
 * - off：原生分辨率，不做抗锯齿（默认，与 v1.5.1 行为一致）
 * - msaa：创建上下文时打开硬件 MSAA，成本主要在显存与带宽
 */
export type AAMode = 'off' | 'msaa';

export const AA_MODES: readonly AAMode[] = ['off', 'msaa'];
/** 移动端基础像素比上限：1.25 在保持清晰度的同时把填充率压到 1.5 的约 70% */
export const MOBILE_MAX_PIXEL_RATIO = 1.25;
/** 桌面基础像素比上限 */
export const DESKTOP_MAX_PIXEL_RATIO = 2;

/** 引擎构造选项 */
export interface EngineOptions {
  aa?: AAMode;
  /**
   * 渲染后端工厂（WebGPU 实验轨道）。缺省时构造 THREE.WebGLRenderer，
   * 路径与改造前逐位一致；实验后端由构建轨道注入。
   */
  createRenderer?: (aa: AAMode) => EngineRenderer;
  /** WebGPU 后端的异步初始化（await renderer.init()）；WebGL 路径不提供 */
  initRenderer?: (renderer: EngineRenderer) => Promise<void>;
  /** 当前后端标识，供诊断使用 */
  backendKind?: RendererKind;
  /** 后端决策快照，供启动日志说明「为什么走这个后端」 */
  rendererResolution?: RendererResolution;
  /** 异步渲染器 init 失败回调；默认只打日志 */
  onRendererError?: (error: unknown) => void;
  /** 一键回滚钩子（L3）：写入持久化标记并给出降级文案；由 bootstrap 注入 */
  onRendererRollback?: (reason: 'device-lost' | 'explicit') => void;
  /**
   * 设备丢失监视（仅 WebGPU 轨道提供）：后端在 `device.lost` 时调 hooks.onLost。
   * Engine 收到后暂停渲染并重建渲染器，恢复后自动继续；WebGL 路径完全不接触。
   */
  watchDeviceLost?: (renderer: EngineRenderer, hooks: { onLost: (info: unknown) => void }) => void;
}

/**
 * 引擎真正依赖的渲染器能力（结构接口）。
 * THREE.WebGLRenderer 天然满足；WebGPU 后端由薄适配层补齐。
 * 只列引擎 / 诊断 / 摄影模式实际用到的成员，避免把 WebGL 类型扩散到业务层。
 */
export interface EngineRenderer {
  readonly domElement: HTMLCanvasElement;
  outputColorSpace: string;
  info: THREE.WebGLRenderer['info'];
  setPixelRatio(value: number): void;
  getPixelRatio(): number;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  getDrawingBufferSize(target: THREE.Vector2): THREE.Vector2;
  render(scene: THREE.Scene, camera: THREE.Camera): void | Promise<void>;
  dispose(): void;
}

/**
 * 引擎主循环：渲染器、场景、相机、系统调度、尺寸自适应。
 * 扩展点：engine.addSystem() 可挂入任意自定义更新逻辑。
 */

export class Engine {
  renderer: EngineRenderer;
  /** 当前后端标识（默认 webgl） */
  readonly backendKind: RendererKind;
  /** 后端决策快照；null = 未经决策的默认路径 */
  readonly rendererResolution: RendererResolution | null;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly systems: System[] = [];
  readonly host: HostInfo;
  readonly isMobile: boolean;

  paused = false;
  elapsed = 0;
  fps = 60;

  /** 固定像素比：设备原生 DPR 按平台上限收窄，运行期不变（无动态分辨率 / 超采样） */
  readonly basePixelRatio: number;
  /** 抗锯齿档位（仅 msaa 在创建上下文时生效） */
  readonly aaMode: AAMode;
  private container: HTMLElement;
  private clock = new THREE.Clock();
  private raf = 0;
  private disposed = false;
  /** WebGPU 后端的异步初始化门闩；null = 同步 WebGL 路径（首帧时序不变） */
  private rendererReady: Promise<void> | null = null;
  private readonly onRendererError: (error: unknown) => void;
  private readonly onRendererRollback: ((reason: 'device-lost' | 'explicit') => void) | null;
  /** 一键回滚次数（WebGPU 轨道诊断；WebGL 恒 0） */
  deviceLostRollbacks = 0;
  private rolledBack = false;
  private fpsAcc = 0;
  private fpsCount = 0;
  /** 每帧原始（未钳制）帧耗时回调：供性能采样等观察者使用，不受 50ms 上限影响 */
  onRawFrame: ((dtSeconds: number) => void) | null = null;
  /** 同帧截图钩子：紧随 renderer.render 调用，让 readPixels/toDataURL 取到当前帧画面 */
  onAfterRender: (() => void) | null = null;
  /** 相机归属者：null = 玩家可写；非空（如 'photo'）时玩家侧须让出相机控制 */
  cameraOwner: string | null = null;
  /** 保存监听器引用，dispose 时解绑，避免组件化复用时累积泄漏 */
  private readonly onWindowResize: () => void;
  private readonly onOrientation: () => void;
  private readonly onVisualResize: () => void;
  private readonly onContextLost: (e: Event) => void;
  private readonly onContextRestored: () => void;
  /** H06：WebGL 上下文丢失期间暂停渲染，恢复后自动继续（否则画面永久冻结、rAF 空转） */
  private contextLost = false;
  /** 设备丢失恢复计数（WebGPU 轨道诊断；WebGL 恒 0） */
  deviceLostRecoveries = 0;
  /** 重建渲染器所需的工厂（只在提供 watchDeviceLost 时保存） */
  private readonly recreateRenderer: ((aa: AAMode) => EngineRenderer) | null = null;
  private readonly initRenderer: ((renderer: EngineRenderer) => Promise<void>) | null = null;
  private readonly watchDeviceLost: EngineOptions['watchDeviceLost'];
  private recovering = false;
  private orientationTimer = 0;

  constructor(container: HTMLElement, options: EngineOptions = {}) {
    // Android WebView 壳直接识别为移动端；其余设备按粗指针 / 无悬停判断，
    // 避免触摸屏笔记本被误判成手机。
    this.host = detectHost(window, navigator);
    const coarsePointer = matchMedia('(pointer: coarse)').matches;
    const touchNoHover = navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches;
    this.isMobile = this.host.isAndroid || coarsePointer || touchNoHover;
    // MSAA 只能在创建上下文时决定，运行期改不了 —— 因此档位由启动参数选定
    this.aaMode = AA_MODES.includes(options.aa as AAMode) ? (options.aa as AAMode) : 'off';
    this.backendKind = options.backendKind ?? 'webgl';
    this.rendererResolution = options.rendererResolution ?? null;
    this.onRendererError = options.onRendererError ?? ((error) => console.error('[engine] 渲染器初始化失败', error));
    this.onRendererRollback = options.onRendererRollback ?? null;
    this.renderer = options.createRenderer
      ? options.createRenderer(this.aaMode)
      : new THREE.WebGLRenderer({
          antialias: this.aaMode === 'msaa',
          powerPreference: 'high-performance',
        });
    this.container = container;
    this.basePixelRatio = Math.min(
      devicePixelRatio || 1,
      this.isMobile ? MOBILE_MAX_PIXEL_RATIO : DESKTOP_MAX_PIXEL_RATIO,
    );
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.renderer.setSize(container.clientWidth || innerWidth, container.clientHeight || innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.08, CAMERA_DEFAULT_FAR);
    this.scene.add(this.camera);

    this.onWindowResize = () => this.resize(container);
    this.onOrientation = () => {
      clearTimeout(this.orientationTimer);
      this.orientationTimer = window.setTimeout(() => this.resize(container), 120);
    };
    this.onVisualResize = () => this.resize(container);
    this.onContextLost = (e) => {
      // 移动端切后台 / 显存压力会触发上下文丢失：preventDefault 阻止浏览器放弃恢复
      e.preventDefault();
      this.contextLost = true;
    };
    this.onContextRestored = () => {
      this.contextLost = false;
      this.clock.getDelta(); // 丢弃停顿期间积累的 dt，避免恢复瞬间跳帧
    };
    // WebGPU 没有 webglcontextlost / restored：设备丢失由渲染器自身处理
    if (this.backendKind === 'webgl') {
      this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
      this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    }
    // 异步后端（WebGPURenderer.init()）先立门闩，start() 等它 resolve 后再进 rAF
    if (options.initRenderer) this.rendererReady = options.initRenderer(this.renderer);
    // WebGPU 轨道：挂设备丢失监视。此时 onDeviceLost 已存在（Renderer 构造期赋值），
    // 覆盖发生在 init 之前，因此 init 期间触发的丢失也能被捕获。
    if (options.watchDeviceLost && options.createRenderer && options.initRenderer) {
      this.recreateRenderer = options.createRenderer;
      this.initRenderer = options.initRenderer;
      this.watchDeviceLost = options.watchDeviceLost;
      this.attachDeviceLostWatch(this.renderer);
    }
    addEventListener('resize', this.onWindowResize);
    addEventListener('orientationchange', this.onOrientation);
    // 移动端地址栏收放会改变可视区域，需要同步画布尺寸
    if (this.isMobile && window.visualViewport) {
      window.visualViewport.addEventListener('resize', this.onVisualResize);
    }
  }

  private attachDeviceLostWatch(renderer: EngineRenderer): void {
    this.watchDeviceLost?.(renderer, { onLost: () => this.handleDeviceLost() });
  }

  /** three 只在 device lost 时停渲染，不会自行恢复；Engine 负责重建后端 */
  private handleDeviceLost(): void {
    // 自检修复（代码审查 #3）：已一键回滚后不再尝试重建 WebGPU 后端，
    // 否则后续 device lost 会重新拉起后端并把 contextLost 清掉，回滚失效。
    if (this.disposed || this.recovering || this.rolledBack) return;
    this.contextLost = true; // 复用既有暂停语义：不渲染、系统照常更新
    void this.recoverRenderer();
  }

  private async recoverRenderer(): Promise<void> {
    if (this.disposed || this.recovering || this.rolledBack || !this.recreateRenderer || !this.initRenderer) return;
    this.recovering = true;
    try {
      const next = this.recreateRenderer(this.aaMode);
      // 与构造期一致：在 init 之前覆盖 onDeviceLost，init 期间触发的丢失也能被捕获
      this.attachDeviceLostWatch(next);
      await this.initRenderer(next);
      if (this.disposed) {
        next.dispose();
        return;
      }
      next.setPixelRatio(this.basePixelRatio);
      next.setSize(this.container.clientWidth || innerWidth, this.container.clientHeight || innerHeight);
      next.outputColorSpace = THREE.SRGBColorSpace;
      const prev = this.renderer;
      this.container.appendChild(next.domElement);
      prev.domElement.remove();
      this.renderer = next;
      prev.dispose();
      this.deviceLostRecoveries++;
      this.contextLost = false;
      this.clock.getDelta(); // 丢弃停顿期间积累的 dt，避免恢复瞬间跳帧
    } catch {
      // 重建失败不再反复撞同一个 WebGPU 适配器：一键回滚并持久化标记，
      // 下次加载直接走完整默认 WebGL 主链（节点材质不会留在 WebGL 后端上）。
      this.rollbackRenderer('device-lost');
    } finally {
      this.recovering = false;
    }
  }

  /**
   * 一键回滚（生产化 L3 · 运行期可用）。
   * 不做「同场景换 WebGL 后端」这种假恢复——TSL 节点材质只在 WebGPU 轨道注册，
   * 直接换后端画面反而会崩。这里写入持久化标记、暂停渲染、给出降级文案，
   * 用户刷新后由决策层强制 WebGL 并跳过 TSL 注册，回到完整默认主链。
   */
  rollbackRenderer(reason: 'device-lost' | 'explicit' = 'explicit'): boolean {
    if (this.disposed || this.rolledBack) return false;
    this.rolledBack = true;
    this.contextLost = true;
    this.deviceLostRollbacks++;
    this.onRendererRollback?.(reason);
    return true;
  }

  resize(container: HTMLElement = this.container) {
    const w = container.clientWidth || innerWidth;
    const h = container.clientHeight || innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  addSystem<T extends System>(system: T): T {
    this.systems.push(system);
    return system;
  }

  /** 渲染器就绪门闩；WebGL 路径直接返回已 resolve 的 Promise */
  whenReady(): Promise<void> {
    return this.rendererReady ?? Promise.resolve();
  }

  start() {
    this.clock.start();
    const loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      const rawDt = this.clock.getDelta();
      this.onRawFrame?.(rawDt);
      const dt = clamp(rawDt, 0.0001, 0.05);
      this.fpsAcc += rawDt;
      this.fpsCount++;
      if (this.fpsAcc >= 0.5) {
        this.fps = Math.round(this.fpsCount / this.fpsAcc);
        this.fpsAcc = 0;
        this.fpsCount = 0;
      }
      if (!this.paused && !this.contextLost) {
        this.elapsed += dt;
        for (const s of this.systems) s.update(dt, this.elapsed);
      }
      if (this.contextLost) return; // 上下文丢失：不渲染，恢复后自动继续
      this.renderer.render(this.scene, this.camera);
      this.onAfterRender?.(); // 截图必须在渲染之后的同一帧、同一次 rAF 内取画面
    };
    if (this.rendererReady) {
      this.rendererReady.then(
        () => loop(),
        (error) => this.onRendererError(error),
      );
    } else {
      loop(); // 默认 WebGL 路径：同步进 rAF，首帧时序逐位不变
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.orientationTimer);
    removeEventListener('resize', this.onWindowResize);
    removeEventListener('orientationchange', this.onOrientation);
    if (this.backendKind === 'webgl') {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    }
    if (this.isMobile && window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this.onVisualResize);
    }
    this.renderer.dispose();
  }
}
