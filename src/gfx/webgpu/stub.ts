/**
 * 默认构建下 `three/webgpu` 的替身。
 *
 * 单文件产物不能引入 WebGPU 渲染器代码（体积 + 动态分包都会破坏 file:// 约束），
 * 因此 vite.config.ts 把 'three/webgpu' 别名指向本文件；实验构建才换成真实现。
 * 导出形状与 backend.ts 使用的子集一致，构造即抛错，防止门控失效时静默走错后端。
 */

export class WebGPURenderer {
  constructor(_parameters?: { antialias?: boolean; forceWebGL?: boolean }) {
    throw new Error('WebGPU backend requires the WEBGPU=1 build');
  }
}
