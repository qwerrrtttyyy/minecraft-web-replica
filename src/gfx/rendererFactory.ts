/**
 * 渲染后端选择（基于现行 main 重做的 WebGPU 实验轨道 · 阶段 0 接缝）。
 *
 * 唯一的运行期接缝：把 URL、实验开关、能力快照合成为一份决策，再交给
 * Engine 的渲染器工厂 / 异步 init 钩子。Engine 本身不做判断。
 *
 * 与早期实验分支不同：现行 main 已移除 PostFX / QualityGovernor 体系，且
 * 区块材质仍走 onBeforeCompile 的 GLSL 注入；因此实验轨道先以
 * `tsl-materials` 做**最小可验证切片**（雪迹贴花节点化 + compute 诊断层），
 * 不宣称区块材质已整体节点化。轨道保证：
 *   1) 默认构建恒 WebGL（零 WebGPU 代码内联）；
 *   2) 显式 ?renderer=webgpu 在实验构建里能出画面；
 *   3) 阶段 3 的 TSL compute 内核同源注册，供免读回直连渲染闭环验证。
 */

import { installWebGPUComputeFactory } from 'tsl-compute';
import { installWebGPUMaterialFactories } from 'tsl-materials';
import type { AAMode, EngineRenderer } from '../core/engine';
import { WEBGPU_BUILD } from './buildFlags';
import {
  canAutoPromote,
  detectStaticCapability,
  isWebGPURollbackActive,
  parseRendererRequest,
  probeWebGPUCapability,
  type RendererCapability,
  type RendererResolution,
  type RollbackStorage,
  type RolloutStage,
  resolveRendererFromUrl,
  resolveWithRollout,
} from './renderBackend';
import { createWebGPUBackend, initWebGPUBackend, watchWebGPUDeviceLost } from './webgpu/backend';

/** 轨道就绪标志：实验构建可产生 WebGPU 渲染路径（不代表区块 GLSL 效果已整体节点化） */
export const WEBGPU_MATERIALS_READY = true;

/**
 * auto 升格闸门（生产化 L3 红线）：L0/L1/L2 全部达成前恒 false。
 * 由 `check-production-readiness` 门禁把守——当前 L2 1/3，容器 SwiftShader 下
 * 两项计时收益未认定，因此灰度档位即使设为 canary/full 也不会改变 auto 决策。
 * 改成 true 必须同时让分级报告与契约验证通过，禁止单点放行。
 */
export const WEBGPU_L2_COMPLETE = false;

/** 只有后端决策真的选中 WebGPU 时，才把 TSL compute 工厂装到全局注册处 */
export function installWebGPUMaterialBackend(): boolean {
  if (!WEBGPU_MATERIALS_READY) return false;
  // 阶段 3：GPU compute 内核注册，实验轨道可用 storage/Loop 派发真正的 compute shader
  installWebGPUComputeFactory();
  // 生产化 L1：节点材质工厂注册，让主链材质与 compute 注册处都有真实消费者
  installWebGPUMaterialFactories();
  return true;
}

export interface RendererSelection {
  resolution: RendererResolution;
  /** null = 走 Engine 默认的 THREE.WebGLRenderer（与改造前逐位一致） */
  createRenderer: ((aa: AAMode) => EngineRenderer) | null;
  /** null = 同步路径；WebGPURenderer 需要 await init() */
  initRenderer: ((renderer: EngineRenderer) => Promise<void>) | null;
  /** null = WebGL 路径；WebGPU 后端需要挂 device.lost 监视与自动恢复 */
  watchDeviceLost: ((renderer: EngineRenderer, hooks: { onLost: (info: unknown) => void }) => void) | null;
}

/** 默认环境快照：Node / Vitest 下也能安全调用 */
export function currentRendererEnvironment(): { gpu?: unknown; secureContext?: boolean } {
  if (typeof navigator === 'undefined') return {};
  const secureContext = typeof isSecureContext === 'boolean' ? isSecureContext : undefined;
  // 默认构建没有 WebGPU 渲染代码：不把 navigator.gpu 交给决策层，auto 档才能恒走 WebGL
  if (!WEBGPU_BUILD) return { secureContext };
  const gpu = (navigator as Navigator & { gpu?: unknown }).gpu;
  return { gpu, secureContext };
}

/**
 * 启动期真实能力探测（代码审查 #1 修复）：把 `probeWebGPUCapability` 接进决策链。
 * 默认构建下 currentRendererEnvironment 不返回 gpu，探测立即收敛，不改变决策；
 * 实验构建下会真实 await `requestAdapter()`，失败则决策层直接走 WebGL，
 * 避免「有 navigator.gpu 但适配器不可用 → 创建 WebGPU 后端后 init 崩」。
 */
export async function probeRendererCapability(): Promise<RendererCapability> {
  return probeWebGPUCapability(currentRendererEnvironment());
}

/** 组合决策；任何不确定都倒向 WebGL */
export function selectRenderer(
  search: string,
  experimental: boolean,
  env: { gpu?: unknown; secureContext?: boolean } = currentRendererEnvironment(),
  stage: RolloutStage = 'off',
  storage: RollbackStorage | null = typeof localStorage !== 'undefined' ? localStorage : null,
  /** 启动期真实探测结果；传入后优先于静态快照（代码审查 #1 修复） */
  probedCapability: RendererCapability | null = null,
): RendererSelection {
  const capability = probedCapability ?? detectStaticCapability(env);
  // 一键回滚优先于一切：标记存在时强制 WebGL，且不安装 TSL 材质 / compute 注册处，
  // 下次加载走的是完整默认 GLSL 主链，不会把节点材质留在 WebGL 后端上。
  if (isWebGPURollbackActive(storage)) {
    return {
      resolution: { kind: 'webgl', reason: 'forced-webgl', fellBack: true },
      createRenderer: null,
      initRenderer: null,
      watchDeviceLost: null,
    };
  }
  // 轨道门控优先于实验开关 / URL：未就绪时不产生任何 WebGPU 渲染路径
  if (!WEBGPU_MATERIALS_READY) {
    const requestedWebGPU = new URLSearchParams(search).get('renderer') === 'webgpu';
    return {
      resolution: { kind: 'webgl', reason: 'materials-pending', fellBack: requestedWebGPU },
      createRenderer: null,
      initRenderer: null,
      watchDeviceLost: null,
    };
  }
  // 灰度升格只在「L2 全达成 + 实验总闸开 + canary/full + auto 档 + 能力探测齐备」时生效；
  // 其余情况（含当前默认 off 档）走原有决策，逐位不变并保留 experiment-off 等 reason。
  const request = parseRendererRequest(search, experimental);
  const promotable = experimental && request === 'auto' && canAutoPromote(stage, capability, WEBGPU_L2_COMPLETE);
  const resolution = promotable
    ? resolveWithRollout(request, experimental, stage, capability, WEBGPU_L2_COMPLETE)
    : resolveRendererFromUrl(search, experimental, capability);
  if (resolution.kind === 'webgl') {
    return { resolution, createRenderer: null, initRenderer: null, watchDeviceLost: null };
  }
  return {
    resolution,
    createRenderer: createWebGPUBackend,
    initRenderer: initWebGPUBackend,
    watchDeviceLost: watchWebGPUDeviceLost,
  };
}
