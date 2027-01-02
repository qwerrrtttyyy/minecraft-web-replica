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
import { getSkyColumnComputeFactory, setActiveSkyColumnCompute } from '../computeBackend';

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
  // 生产化 L1：用已注册的工厂实例化本后端专属的 compute 管线，登记为活跃实例。
  // ChunkManager 每次同步都重读注册处，设备丢失后 Engine 重建后端会走到这里重新登记，
  // 不会持有过期 renderer / storage buffer。
  setActiveSkyColumnCompute(getSkyColumnComputeFactory()?.(raw) ?? null);
  return adapter;
}

/** WebGPURenderer 初始化是异步的：必须 await init() 后 Engine 才进 rAF */
export async function initWebGPUBackend(renderer: EngineRenderer): Promise<void> {
  const raw = rawByAdapter.get(renderer);
  if (!raw) throw new Error('WebGPU backend adapter not found');
  await raw.init();
}

/**
 * 设备丢失检测（生产化 L1 · 稳定性）。
 *
 * three 0.170 的 WebGPUBackend 在 `device.lost` 上挂了 `renderer.onDeviceLost(info)`，
 * 默认实现只打日志 + 置 `_isDeviceLost`，之后 Renderer.render() 直接 return —— 画面
 * 永久冻结、rAF 空转。这里**保留默认日志**（便于诊断与真机脚本识别），再叠一层回调
 * 通知 Engine 暂停并重建渲染器。不修改 three 内部字段，只覆盖公开钩子。
 *
 * 同时挂实验轨道诊断探针 `__mcWebGPUDeviceProbe`：仅 WebGPU 轨道存在，
 * 供 `test:device-lost` 主动 destroy device 验证恢复闭环；默认构建完全不内联。
 */
export interface DeviceLostHooks {
  onLost: (info: unknown) => void;
}

export function watchWebGPUDeviceLost(renderer: EngineRenderer, hooks: DeviceLostHooks): void {
  const raw = rawByAdapter.get(renderer);
  if (!raw) return;
  // three 0.170 的 d.ts 未声明 onDeviceLost / backend（运行期存在），按结构取用
  const r = raw as unknown as {
    // biome-ignore lint/suspicious/noExplicitAny: three 0.170 的 d.ts 未声明 device.lost 回调载荷类型
    onDeviceLost: (info: any) => void;
    backend?: { device?: { destroy(): void } };
  };
  const original = r.onDeviceLost.bind(r);
  // biome-ignore lint/suspicious/noExplicitAny: 与上方结构断言同一运行期载荷
  r.onDeviceLost = (info: any) => {
    original(info); // 保留 three 默认错误日志（真机脚本据此识别 device lost）
    hooks.onLost(info);
  };
  (globalThis as unknown as Record<string, unknown>).__mcWebGPUDeviceProbe = {
    destroy: () => r.backend?.device?.destroy(),
    hasDevice: () => !!r.backend?.device,
    debug: () => ({
      hasBackend: !!r.backend,
      backendName: (r.backend as unknown as { constructor?: { name?: string } })?.constructor?.name,
      keys: r.backend ? Object.keys(r.backend as object).slice(0, 30) : [],
    }),
  };
}
