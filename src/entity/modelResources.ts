import * as THREE from 'three';

/**
 * 实体模型资源进程级共享缓存。
 *
 * 实体（猪、羊、玩家等）在每次 spawn 时都会重新 build() 模型，原来的做法是每个实例
 * 新建 BoxGeometry / MeshLambertMaterial / CanvasTexture，离场再 dispose。种群反复刷新
 * 时会持续分配/释放 GPU 资源，在移动端是 GC 尖峰与长帧的来源。
 *
 * 本模块把 geometry / material / texture 按（尺寸、颜色、标签）缓存，多个实例复用同一
 * 引用；`disposeModel` 不再释放共享资源，仅在页面卸载时由 `clearModelResourceCache()`
 * 统一次性释放。Group / Mesh 本身仍每实例新建，动画闭包与变换不受影响。
 *
 * 共享材质在构造后不再被逐实例修改（已核实：entity 侧无每实例 material 写入），因此
 * 安全共享；若未来需要每实例着色，应在实例上克隆而非修改共享引用。
 */

const geoCache = new Map<string, THREE.BoxGeometry | THREE.SphereGeometry>();
const matCache = new Map<string, THREE.Material>();
const texCache = new Map<string, THREE.Texture>();

function geoKey(w: number, h: number, d: number): string {
  return `box:${w}x${h}x${d}`;
}

function sphereKey(radius: number, wSeg: number, hSeg: number): string {
  return `sphere:${radius}:${wSeg}:${hSeg}`;
}

function lambertKey(color: number): string {
  return `lambert:${color}`;
}

/** 共享长方体几何；相同尺寸返回同一实例。 */
export function sharedBoxGeometry(w: number, h: number, d: number): THREE.BoxGeometry {
  const key = geoKey(w, h, d);
  let geo = geoCache.get(key) as THREE.BoxGeometry | undefined;
  if (!geo) {
    geo = new THREE.BoxGeometry(w, h, d);
    geoCache.set(key, geo);
  }
  return geo;
}

/** 共享球体几何；相同参数返回同一实例。 */
export function sharedSphereGeometry(
  radius: number,
  widthSegments: number,
  heightSegments: number,
): THREE.SphereGeometry {
  const key = sphereKey(radius, widthSegments, heightSegments);
  let geo = geoCache.get(key) as THREE.SphereGeometry | undefined;
  if (!geo) {
    geo = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
    geoCache.set(key, geo);
  }
  return geo;
}

/** 共享单色 Lambert 材质；相同颜色返回同一实例。 */
export function sharedLambert(color: number): THREE.MeshLambertMaterial {
  const key = lambertKey(color);
  let mat = matCache.get(key) as THREE.MeshLambertMaterial | undefined;
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({ color });
    matCache.set(key, mat);
  }
  return mat;
}

/** 共享带贴图的 Lambert 材质；贴图由调用方预先共享，key 按材质用途区分。 */
export function sharedMappedLambert(key: string, map: THREE.Texture): THREE.MeshLambertMaterial {
  let mat = matCache.get(key) as THREE.MeshLambertMaterial | undefined;
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({ map });
    matCache.set(key, mat);
  }
  return mat;
}

/** 共享基础材质；key 包含 opacity / side / color 等可变特征，工厂仅首次调用。 */
export function sharedBasic(key: string, make: () => THREE.MeshBasicMaterial): THREE.MeshBasicMaterial {
  let mat = matCache.get(key) as THREE.MeshBasicMaterial | undefined;
  if (!mat) {
    mat = make();
    matCache.set(key, mat);
  }
  return mat;
}

/** 共享 8×8 程序化画布纹理（兼容原 faceTexture 的 NearestFilter + SRGBColorSpace 设置）。 */
export function sharedCanvasTexture(
  key: string,
  draw: (ctx: CanvasRenderingContext2D) => void,
): THREE.CanvasTexture {
  let tex = texCache.get(key) as THREE.CanvasTexture | undefined;
  if (!tex) {
    const c = document.createElement('canvas');
    c.width = 8;
    c.height = 8;
    const ctx = c.getContext('2d')!;
    draw(ctx);
    tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    texCache.set(key, tex);
  }
  return tex;
}

export interface ModelResourceStats {
  geometries: number;
  materials: number;
  textures: number;
}

/** 当前缓存的资源数量，供测试与诊断使用。 */
export function modelResourceStats(): ModelResourceStats {
  return {
    geometries: geoCache.size,
    materials: matCache.size,
    textures: texCache.size,
  };
}

/** 释放并清空全部缓存（页面卸载 / 测试隔离）。幂等。 */
export function clearModelResourceCache(): void {
  for (const geo of geoCache.values()) geo.dispose();
  geoCache.clear();
  for (const mat of matCache.values()) mat.dispose();
  matCache.clear();
  for (const tex of texCache.values()) tex.dispose();
  texCache.clear();
}
