/**
 * 渲染后端选择（WebGPU 技术更新 · 阶段 0）。
 *
 * 唯一的运行期接缝：把 URL、实验开关、能力快照和「TSL 材质是否已就绪」
 * 合成为一份决策，再交给 Engine 的渲染器工厂 / 异步 init 钩子。
 * Engine 本身不做判断，业务层也不需要知道后端是什么。
 */

import { installWebGPUComputeFactory } from 'tsl-compute';
import { installWebGPUMaterialFactories } from 'tsl-materials';
import { installWebGPUPostFxFactory } from 'tsl-post-fx';
import type { AAMode, EngineRenderer } from '../core/engine';
import { WEBGPU_BUILD } from './buildFlags';
import { detectStaticCapability, type RendererResolution, resolveRendererFromUrl } from './renderBackend';
import { createWebGPUBackend, initWebGPUBackend } from './webgpu/backend';

/**
 * 阶段 1：5 类 GLSL 注入已全部重写为 TSL 节点材质（见 webgpu/tslMaterials.ts），
 * 门控解除。此前 WebGPURenderer 会忽略 onBeforeCompile，让区块光照 / 图集平铺 /
 * 风摆 / 水波静默失效，只能得到错乱画面；现在这些效果都有等价的节点图实现。
 * 默认构建仍由 vite 别名把 TSL 实现换成 stub，且未选中 WebGPU 时不注册工厂。
 */
export const WEBGPU_MATERIALS_READY = true;

/** 只有后端决策真的选中 WebGPU 时，才把 TSL 材质工厂装到全局注册处 */
export function installWebGPUMaterialBackend(): boolean {
  if (!WEBGPU_MATERIALS_READY) return false;
  installWebGPUMaterialFactories();
  // 阶段 2：节点后处理工厂与材质工厂同源注册，PostFX 构造时按注册处决定是否接管渲染
  installWebGPUPostFxFactory();
  // 阶段 3：GPU compute 内核同源注册，实验轨道可用 storage/Loop 派发真正的 compute shader
  installWebGPUComputeFactory();
  return true;
}

export interface RendererSelection {
  resolution: RendererResolution;
  /** null = 走 Engine 默认的 THREE.WebGLRenderer（与改造前逐位一致） */
  createRenderer: ((aa: AAMode) => EngineRenderer) | null;
  /** null = 同步路径；WebGPURenderer 需要 await init() */
  initRenderer: ((renderer: EngineRenderer) => Promise<void>) | null;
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

/** 组合决策；任何不确定都倒向 WebGL */
export function selectRenderer(
  search: string,
  experimental: boolean,
  env: { gpu?: unknown; secureContext?: boolean } = currentRendererEnvironment(),
): RendererSelection {
  const capability = detectStaticCapability(env);
  // 材料门控优先于实验开关 / URL：阶段 0 下不产生任何 WebGPU 渲染路径
  if (!WEBGPU_MATERIALS_READY) {
    const requestedWebGPU = new URLSearchParams(search).get('renderer') === 'webgpu';
    return {
      resolution: { kind: 'webgl', reason: 'materials-pending', fellBack: requestedWebGPU },
      createRenderer: null,
      initRenderer: null,
    };
  }
  const resolution = resolveRendererFromUrl(search, experimental, capability);
  if (resolution.kind === 'webgl') {
    return { resolution, createRenderer: null, initRenderer: null };
  }
  return { resolution, createRenderer: createWebGPUBackend, initRenderer: initWebGPUBackend };
}
