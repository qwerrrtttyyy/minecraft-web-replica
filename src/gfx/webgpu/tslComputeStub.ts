/**
 * 默认构建下 TSL compute 内核的替身（阶段 3 首次落地）。
 *
 * 与 `tslMaterialsStub.ts` / `tslPostFxStub.ts` 同为「轨道替身」：默认构建把虚拟 id
 * `tsl-compute` 别名到这里，避免把 compute 节点图内联进单文件产物。真正请求注册时
 * 立刻抛错，防止默认构建被误当成有 GPU compute 能力。
 */

import { setSkyColumnComputeFactory } from '../computeBackend';

export function installWebGPUComputeFactory(): void {
  throw new Error('TSL compute requires the WEBGPU=1 build');
}

/** 供工厂契约的源码守卫使用；默认构建不应触及 */
export function isTSLComputeBuild(): boolean {
  return false;
}

export function disableWebGPUComputeFactory(): void {
  setSkyColumnComputeFactory(null);
}
