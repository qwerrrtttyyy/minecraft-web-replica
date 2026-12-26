/**
 * 材质工厂注册处（WebGPU 技术更新 · 阶段 1）。
 *
 * 目的：让 `ChunkManager` / `Sky` 在构造材质时不必知道自己跑在哪个后端，
 * 也不用 import `three/webgpu`（默认构建必须保持零 WebGPU 代码内联）。
 *
 * 真源只有一处：启动决策选中 WebGPU 后由 `rendererFactory.installWebGPUMaterialBackend()`
 * 注册 TSL 工厂；未注册（默认 WebGL）时 `getMaterialFactories()` 返回 null，
 * 调用方走原有的 GLSL `onBeforeCompile` 注入路径，逐位不变。
 *
 * 纯数据模块，不 import three，可在 Node / Vitest 直接测。
 */

import type * as THREE from 'three';

/** 与 ChunkManager 内部 uniform holder 同形状：TSL 侧用访问器链接到同一对象 */
export interface UniformHolder<T> {
  value: T;
}

export interface ChunkMaterialDeps {
  texture: THREE.Texture;
  /** 本张图集的 tile UV 尺寸（GLSL 侧为 uTileSize） */
  tileUvSize: readonly [number, number];
  light: UniformHolder<number>;
  sunTint: UniformHolder<THREE.Color>;
  packedLighting: boolean;
  waterTime: UniformHolder<number>;
  windDir: UniformHolder<THREE.Vector2>;
  windStrength: UniformHolder<number>;
  windGust: UniformHolder<number>;
  vivid: UniformHolder<number>;
  sunDir: UniformHolder<THREE.Vector3>;
  sunColor: UniformHolder<THREE.Color>;
  skyColor: UniformHolder<THREE.Color>;
  mergeEmissive: boolean;
}

/** 字段名与 GLSL uniform 名一致，方便 Sky 把同一份对象喂给两种材质 */
export interface SkyMaterialDeps {
  uTop: UniformHolder<THREE.Color>;
  uHorizon: UniformHolder<THREE.Color>;
  uSunDir: UniformHolder<THREE.Vector3>;
  uSunColor: UniformHolder<THREE.Color>;
  uDaylight: UniformHolder<number>;
  uWater: UniformHolder<THREE.Color>;
  uSub: UniformHolder<number>;
}

export type ChunkChannel = 'opaque' | 'emissive' | 'transparent' | 'water';

export interface MaterialFactories {
  /** 四个区块通道的材质；形状必须与 ChunkManager.materials 一致 */
  chunkMaterials(deps: ChunkMaterialDeps): Record<ChunkChannel, THREE.Material>;
  /** 渐变天穹材质；形状与 Sky 的 domeMat 兼容 */
  skyMaterial(deps: SkyMaterialDeps): THREE.Material;
}

let factories: MaterialFactories | null = null;

/** 注册 TSL 工厂；只有实验构建 + 后端决策选 WebGPU 时才会调用 */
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
