// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图以宽松类型补齐
/// <reference types="vite/client" />

/**
 * WebGPU 实验构建轨道的最小类型补齐（技术更新 · 阶段 0）。
 *
 * three 0.170 的 @types/three 虽声明了 './webgpu' 导出，但它 re-export 的
 * `renderers/webgpu/WebGPURenderer.js` 在该版本类型包中并不存在，直接 import 会
 * 在 tsgo strict 下报缺声明。这里只声明适配层真正用到的成员子集；
 * 阶段 1 升级 three 版本时应删除本段，改用上游完整类型。
 */
declare module 'three/webgpu' {
  import type { Camera, ColorSpace, Scene, Vector2, WebGLRenderer } from 'three';

  export class WebGPURenderer {
    constructor(parameters?: { antialias?: boolean; forceWebGL?: boolean });
    readonly domElement: HTMLCanvasElement;
    outputColorSpace: ColorSpace;
    readonly info: WebGLRenderer['info'];
    setPixelRatio(value: number): void;
    getPixelRatio(): number;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    getDrawingBufferSize(target: Vector2): Vector2;
    render(scene: Scene, camera: Camera): void;
    dispose(): void;
    init(): Promise<void>;
  }

  /**
   * 阶段 1 的 TSL 节点材质子集：上游类型包 0.170 缺 WebGPU/TSL 声明，
   * 这里以宽松类型补齐工厂层用到的符号（节点本身是自描述的图对象，
   * 运行期由 three 的 NodeBuilder 校验，静态类型无法提供更强的约束）。
   * 升级 three 后删除本段，改用上游完整类型。
   */
  export type TSLNode = any;
  export class MeshBasicNodeMaterial {
    constructor(parameters?: Record<string, unknown>);
    colorNode: TSLNode;
    positionNode: TSLNode;
    outputNode: TSLNode;
    opacityNode: TSLNode;
    lights: boolean;
    fog: boolean;
    side: number;
    transparent: boolean;
    opacity: number;
    alphaTest: number;
    depthWrite: boolean;
    depthTest: boolean;
    renderOrder: number;
  }
  export const Fn: (...args: any[]) => any;
  export const uniform: (value: any, nodeType?: string) => any;
  export const vec2: (...args: any[]) => any;
  export const vec3: (...args: any[]) => any;
  export const vec4: (...args: any[]) => any;
  export const float: (...args: any[]) => any;
  export const attribute: (name: string, nodeType?: string) => any;
  export const varying: (node: any, name?: string) => any;
  export const uv: () => any;
  export const texture: (value: any, uvNode?: any) => any;
  export const positionLocal: any;
  export const positionWorld: any;
  export const modelWorldMatrix: any;
  export const cameraPosition: any;
  export const screenCoordinate: any;
  export const fract: (x: any) => any;
  export const sin: (x: any) => any;
  export const cos: (x: any) => any;
  export const floor: (x: any) => any;
  export const abs: (x: any) => any;
  export const exp: (x: any) => any;
  export const length: (x: any) => any;
  export const normalize: (x: any) => any;
  export const dot: (a: any, b: any) => any;
  export const mix: (a: any, b: any, t: any) => any;
  export const clamp: (x: any, a: any, b: any) => any;
  export const max: (a: any, b: any) => any;
  export const min: (a: any, b: any) => any;
  export const pow: (a: any, b: any) => any;
  export const step: (edge: any, x: any) => any;
  export const smoothstep: (a: any, b: any, x: any) => any;
  export const reflect: (i: any, n: any) => any;
  export const dFdx: (x: any) => any;
  export const dFdy: (x: any) => any;
  /** 阶段 2：节点后处理链（`PostProcessing` + `pass(scene, camera)`） */
  export class PostProcessing {
    constructor(renderer: any, outputNode?: TSLNode);
    outputNode: TSLNode;
    needsUpdate: boolean;
    outputColorTransform: boolean;
    render(): void;
    renderAsync(): Promise<void>;
  }
  export const pass: (scene: Scene, camera: Camera, options?: any) => any;
  /** 阶段 3：TSL compute 内核所需的 storage / Loop / 控制流节点 */
  export class StorageBufferAttribute {
    constructor(array: ArrayLike<number> | number, itemSize: number, typeClass?: any);
    array: any;
    itemSize: number;
    /** three 的 BufferAttribute setter：bump version，触发 GPU buffer 重新上传 */
    needsUpdate: boolean;
  }
  export const storage: (value: any, type: string, count: number) => any;
  export const instanceIndex: any;
  export const int: any;
  export const uint: any;
  export const Loop: (...args: any[]) => any;
  export const If: (...args: any[]) => any;
  export const Break: () => any;
}

/** 阶段 1：TSL 材质工厂的虚拟模块 id，由 vite/vitest 别名解析到实验实现或替身 */
declare module 'tsl-materials' {
  export function installWebGPUMaterialFactories(): void;
}

/** 阶段 2：TSL 节点后处理的虚拟模块 id，由 vite/vitest 别名解析到实验实现或替身 */
declare module 'tsl-post-fx' {
  export function installWebGPUPostFxFactory(): void;
  export function isTSLPostFxBuild(): boolean;
}

/** 阶段 3：TSL compute 内核的虚拟模块 id，由 vite/vitest 别名解析到实验实现或替身 */
declare module 'tsl-compute' {
  export function installWebGPUComputeFactory(): void;
  export function isTSLComputeBuild(): boolean;
}
