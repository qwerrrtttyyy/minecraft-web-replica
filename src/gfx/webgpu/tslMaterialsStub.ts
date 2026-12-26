/**
 * 默认构建下 TSL 材质工厂的替身（阶段 1）。
 *
 * 与 `stub.ts` 同为「轨道替身」：默认构建把 tslMaterials.ts 别名到这里，
 * 避免把 TSL 节点图代码内联进单文件产物。真正请求注册工厂时立刻抛错，
 * 防止默认构建被误当成 WebGPU 后端。
 */

import { setMaterialFactories } from '../materialBackend';

export function installWebGPUMaterialFactories(): void {
  throw new Error('TSL material factories require the WEBGPU=1 build');
}

/** 供工厂契约的源码守卫使用；默认构建不应触及 */
export function isTSLBuild(): boolean {
  return false;
}

export function disableWebGPUMaterialFactories(): void {
  setMaterialFactories(null);
}
