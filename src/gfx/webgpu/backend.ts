/**
 * WebGPU 后端适配层（实验构建轨道专用）。
 *
 * `three/webgpu` 由 vite.config.ts 的别名决定：
 * - 默认构建 → ./stub.ts（WebGPU 代码不进入单文件产物，体积零增量）；
 * - WEBGPU=1 构建 → three 0.170 自带的 WebGPURenderer。
 *
 * 这里只把 WebGPURenderer 收敛成 EngineRenderer 结构接口，不含任何 TSL 材质。
 * 材质重写（阶段 1）完成前由 rendererFactory 的材料门控挡住，不会走到这里。
 */

import type { ColorSpace } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { AAMode, EngineRenderer } from '../../core/engine';

/** 适配器 → 原始渲染器，供 init() 使用；不污染 EngineRenderer 接口 */
const rawByAdapter = new WeakMap<EngineRenderer, WebGPURenderer>();

export function createWebGPUBackend(aa: AAMode): EngineRenderer {
  const raw = new WebGPURenderer({ antialias: aa === 'msaa' });
  const adapter: EngineRenderer = {
    get domElement() {
      return raw.domElement;
    },
    get outputColorSpace() {
      return raw.outputColorSpace;
    },
    set outputColorSpace(value: string) {
      raw.outputColorSpace = value as ColorSpace;
    },
    get info() {
      return raw.info;
    },
    setPixelRatio: (value) => raw.setPixelRatio(value),
    getPixelRatio: () => raw.getPixelRatio(),
    setSize: (width, height, updateStyle) => raw.setSize(width, height, updateStyle),
    getDrawingBufferSize: (target) => raw.getDrawingBufferSize(target),
    render: (scene, camera) => raw.render(scene, camera),
    dispose: () => raw.dispose(),
  };
  rawByAdapter.set(adapter, raw);
  return adapter;
}

/** WebGPURenderer 初始化是异步的：必须 await init() 后 Engine 才进 rAF */
export async function initWebGPUBackend(renderer: EngineRenderer): Promise<void> {
  const raw = rawByAdapter.get(renderer);
  if (!raw) throw new Error('WebGPU backend adapter not found');
  await raw.init();
}
