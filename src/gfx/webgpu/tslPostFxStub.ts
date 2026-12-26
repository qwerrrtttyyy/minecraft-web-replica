/**
 * 默认构建下 TSL 节点后处理的替身（阶段 2 第一步）。
 *
 * 与 `tslMaterialsStub.ts` 同为「轨道替身」：默认构建把虚拟 id `tsl-post-fx`
 * 别名到这里，避免把 PostProcessing / pass 节点图内联进单文件产物。真正请求注册
 * 时立刻抛错，防止默认构建被误当成 WebGPU 后处理后端。
 */

import { setPostFxNodeFactory } from '../postFxBackend';

export function installWebGPUPostFxFactory(): void {
  throw new Error('TSL post-processing requires the WEBGPU=1 build');
}

/** 供工厂契约的源码守卫使用；默认构建不应触及 */
export function isTSLPostFxBuild(): boolean {
  return false;
}

export function disableWebGPUPostFxFactory(): void {
  setPostFxNodeFactory(null);
}
