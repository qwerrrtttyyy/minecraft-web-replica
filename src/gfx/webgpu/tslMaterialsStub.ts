/**
 * TSL 节点材质替身（默认构建）。
 *
 * 与 `tslComputeStub.ts` 同构：默认构建把虚拟 id `tsl-materials` 别名到本文件，
 * 任何注册调用都显式抛错，保证 WebGPU 节点材质代码不会悄悄进入 WebGL 轨道。
 * 主链通过 `materialBackend` 注册处的 null 判断走原 GLSL 材质，逐位不变。
 */

export function installWebGPUMaterialFactories(): never {
  throw new Error('[tsl-materials] 节点材质只存在于 WEBGPU=1 build');
}

export function isTSLMaterialsBuild(): boolean {
  return false;
}
