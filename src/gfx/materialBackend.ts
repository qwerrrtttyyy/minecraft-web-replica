import type { SkyColumnBridgeHandle } from './computeBackend';

/**
 * 材质后端注册处（WebGPU 轨道生产化 · L1 第一步）。
 *
 * 与 `computeBackend.ts` 同一套路：主链只依赖这份**不引用 three/webgpu** 的纯契约，
 * 具体材质由虚拟 id `tsl-materials` 按构建轨道解析（实验构建 → TSL 节点材质真实现，
 * 默认构建 → stub）。默认构建里注册处恒为 null，主链仍走原 GLSL 材质，逐位不变。
 *
 * 目的：让 TSL 节点材质与 compute 注册链拥有**真实的主链消费者**，
 * 而不是只有真机脚本走源码直连、产物里整条链被 tree-shaking 摇掉。
 */

/** 节点材质工厂集合；注册只在实验构建 + 后端决策选中 WebGPU 时发生 */
export interface MaterialFactories {
  /** 雪迹贴花：TSL 等价重写裸 ShaderMaterial（首个视觉等价切片） */
  createSnowTrackMaterial: (map: unknown) => unknown;
  /** 天穹 dome：TSL 等价重写裸 ShaderMaterial（消除最后一条兼容提示） */
  createDomeMaterial: (uniforms: unknown) => unknown;
  /** 区块核心光照链：TSL 等价重写 injectLight 的主公式并接入 storage 诊断层 */
  createChunkLightMaterial: (opts: unknown) => unknown;
  /**
   * compute storage 直连诊断面板：把注册处的内核真正实例化一次，
   * 返回可挂载的节点材质与 compute 句柄。尚未接入 ChunkManager 光照链。
   */
  createComputePanel: (renderer: unknown, opts?: { chunks?: number }) => unknown;
  /**
   * compute 天空光列 → ChunkManager 主渲染链的同步桥（生产化 L1 最后一项）。
   * 返回纯形状句柄，真实现在 TSL 轨道内；默认构建注册处恒 null。
   */
  createSkyColumnBridge: (opts?: { enabled?: boolean }) => SkyColumnBridgeHandle | null;
}

let factories: MaterialFactories | null = null;

/** 只有实验构建 + 后端决策选 WebGPU 时才会调用 */
export function setMaterialFactories(next: MaterialFactories | null): void {
  factories = next;
}

export function getMaterialFactories(): MaterialFactories | null {
  return factories;
}

/** 测试隔离用：把注册处恢复为默认 WebGL 状态 */
export function resetMaterialFactories(): void {
  factories = null;
}

export const hasMaterialFactories = (): boolean => factories !== null;
