/**
 * 高度场光线追踪太阳阴影（WebGL / three.js 下的务实形态）。
 *
 * 为什么不是「真正的」光线追踪：
 * - 世界是流式区块 + 单一 WebGL2 渲染器，没有硬件 RT，路径追踪的采样量在浏览器里
 *   只能做到每帧个位数 SPP，对体素世界的硬边阴影是灾难；
 * - 屏幕空间方案（SSR 阴影 / SSAO）需要深度纹理，而现有后处理链
 *   （gfx/postFx.ts 的 EffectComposer：RenderPass → Bloom → OutputPass → Grade）
 *   不产出 depth，改造整条管线风险远大于收益；
 * - 体素地表本质是 2.5D：一列方块的遮挡关系只由「这一列最高点」决定。
 *
 * 于是把玩家周围 `SHADOW_TEXELS` × `SHADOW_TEXELS` 格的地表最高方块烘成一张
 * 8 位高度图（DataTexture，1 texel = 1 格），在区块 shader 里沿太阳方向做
 * 6 步几何步进的 ray march：命中地形高度即判为遮蔽，只压暗该像素的**天空光**
 * 分量（方块光不受影响，火把在阴影里照常发亮）。
 *
 * 代价：零额外渲染 pass、零 depth 依赖；每像素最多 6 次纹理取样，
 * CPU 侧每 `SHADOW_TEXELS²` 列一次高度扫描（约 1~2ms，按 1 秒 / 8 格节流）。
 *
 * 纯函数（`columnTop` / `sunShadowOccupancy` / `sunShadowStrength`）与 GLSL 实现一一对应，
 * 便于在 Node 侧做几何断言：见 test/sun-shadows.test.ts。
 */

import * as THREE from 'three';
import { CHUNK_SIZE, SECTION_HEIGHT, SECTIONS, WORLD_HEIGHT } from '../core/types';

/** 高度图边长（texel）。1 texel = 1 格 → 覆盖玩家周围 160×160 格 */
export const SHADOW_TEXELS = 160;
/** 沿太阳方向的步进次数（几何步进：近处密、远处疏） */
export const SHADOW_MARCH_STEPS = 6;
/** 第一步的距离（格）：跳过自身列，避免垂直墙面自阴影 */
export const SHADOW_START_DIST = 2;
/** 每步距离倍率 */
export const SHADOW_STEP_GROWTH = 1.7;
/** 命中判定的软过渡高度差（格）：小于它的高差按比例渐变，形成半影 */
export const SHADOW_SOFTNESS = 0.35;
/** 天空光最多被压暗的比例（0.68 = 阴影处约为原亮度的 32%） */
export const SHADOW_DARKEN = 0.68;
/** 高度图 0 表示「无数据 / 无遮挡」，实际高度存 1..255 */
export const SHADOW_NO_DATA = 0;

/** 高度场只需要 Chunk 的两项能力，便于测试用假 chunk 构造 */
export interface ShadowColumnSource {
  readonly data: Uint16Array;
  /** 该 16³ section 是否全空气（Chunk 内部增量维护的计数） */
  isSectionEmpty(sy: number): boolean;
}

/** 方块是否遮挡阳光（水 / 岩浆 / 十字面植物不算） */
export type OccluderTest = (id: number) => boolean;

/**
 * 一列方块的「顶面高度」：最高遮挡方块 y + 1（= 该方块顶面的世界 y），
 * 整列为空 / 只有不遮挡方块时返回 0。
 *
 * 从最高的非空 section 往下扫，空 section 直接跳过（Chunk 的 isSectionEmpty 是
 * O(1) 的增量计数），因此每列通常只扫 16~32 格。
 */
export function columnTop(src: ShadowColumnSource, lx: number, lz: number, isOccluder: OccluderTest): number {
  const data = src.data;
  let sy = SECTIONS - 1;
  while (sy > 0 && src.isSectionEmpty(sy)) sy--;
  const yStart = Math.min(WORLD_HEIGHT - 1, (sy + 1) * SECTION_HEIGHT - 1);
  for (let y = yStart; y >= 0; y--) {
    if (isOccluder(data[(y * CHUNK_SIZE + lz) * CHUNK_SIZE + lx])) return y + 1;
  }
  return SHADOW_NO_DATA;
}

/** GLSL smoothstep 的 CPU 镜像 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 太阳高度角 / 昼夜亮度 → 阴影强度。
 *
 * 太阳贴近地平线时射线的水平位移被放大，高度场的采样误差会长成整片条纹，
 * 而且此时地形起伏本身就会遮住大半地面 —— 全强度会让黄昏整体压成灰调。
 * 因此 0.14~0.42（约 8°~25°）淡入：黄昏保留暖色受光，正午给出硬朗的短影。
 * 夜间（elev ≤ 0）恒为 0。
 */
export function sunShadowStrength(elevation: number, daylight: number): number {
  return smoothstep(0.14, 0.42, elevation) * smoothstep(0.05, 0.4, daylight);
}

/**
 * 从 (x, y, z) 沿 `sun`（指向太阳的单位向量）做几何步进的 ray march，
 * 返回 0~1 的遮蔽量。`sampleHeight` 返回该列顶面高度（0 = 无数据）。
 *
 * 与 chunkManager 里的 `sunShadowAt()` 逐行对应：改这里必须同步 GLSL。
 */
export function sunShadowOccupancy(
  sampleHeight: (x: number, z: number) => number,
  x: number,
  y: number,
  z: number,
  sun: { x: number; y: number; z: number },
): number {
  let t = SHADOW_START_DIST;
  let occ = 0;
  for (let i = 0; i < SHADOW_MARCH_STEPS; i++) {
    const px = x + sun.x * t;
    const py = y + sun.y * t;
    const pz = z + sun.z * t;
    occ = Math.max(occ, smoothstep(0, SHADOW_SOFTNESS, sampleHeight(px, pz) - py));
    if (occ > 0.99) break;
    t *= SHADOW_STEP_GROWTH;
  }
  return occ;
}

/** 区块 shader 共享的阴影 uniforms（由 ChunkManager 注入 injectLight） */
export interface SunShadowUniforms {
  uShadowTex: { value: THREE.Texture | null };
  uShadowOrigin: { value: THREE.Vector2 };
  uShadowSpan: { value: number };
  uShadowSunDir: { value: THREE.Vector3 };
  uShadowStrength: { value: number };
}

/**
 * 高度场：一张 8 位 DataTexture + 以玩家为中心的填图接口。
 *
 * 更新节奏由调用方控制（session 每 1 秒 / 玩家移动超过 8 格时重建一次），
 * 重建只改 uniform 纹理内容，不需要重网格化任何区块。
 */
export class SunShadowField {
  readonly texels = SHADOW_TEXELS;
  private readonly heights = new Uint8Array(SHADOW_TEXELS * SHADOW_TEXELS);
  readonly texture: THREE.DataTexture;
  readonly uniforms: SunShadowUniforms = {
    uShadowTex: { value: null },
    uShadowOrigin: { value: new THREE.Vector2(0, 0) },
    uShadowSpan: { value: SHADOW_TEXELS },
    uShadowSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uShadowStrength: { value: 0 },
  };
  /** 高度场左上角（texel 0 的左边界）的世界 XZ */
  private originX = 0;
  private originZ = 0;
  /** 最近一次重建的耗时（ms）与写入列数，供 F3 / 测试观测 */
  lastBuildMs = 0;
  lastColumns = 0;
  private buildStart = 0;

  constructor() {
    this.texture = new THREE.DataTexture(
      this.heights,
      SHADOW_TEXELS,
      SHADOW_TEXELS,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    // 单通道 8 位：行字节数不是 4 的倍数时也要按字节对齐，避免错行
    this.texture.unpackAlignment = 1;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;
    this.uniforms.uShadowTex.value = this.texture;
  }

  /** 高度场原点（世界 XZ），测试与诊断用 */
  get origin(): { x: number; z: number } {
    return { x: this.originX, z: this.originZ };
  }

  /** 原始高度缓冲（0 = 无数据，其余 = 顶面高度），测试用 */
  get heightsView(): Uint8Array {
    return this.heights;
  }

  /** 以 (centerX, centerZ) 为中心清空高度场 */
  begin(centerX: number, centerZ: number): void {
    this.buildStart = performance.now();
    this.originX = Math.floor(centerX) - SHADOW_TEXELS / 2;
    this.originZ = Math.floor(centerZ) - SHADOW_TEXELS / 2;
    this.heights.fill(SHADOW_NO_DATA);
    this.uniforms.uShadowOrigin.value.set(this.originX, this.originZ);
    this.uniforms.uShadowSpan.value = SHADOW_TEXELS;
    this.lastColumns = 0;
  }

  /**
   * 写入一个区块的可见列。`blockX / blockZ` 是该区块在**渲染空间**的原点
   * （= mesh.position.x/z，行星式世界里不等于 cx*16）。
   * 返回实际写入的列数（完全在场外时为 0）。
   */
  fillChunk(src: ShadowColumnSource, blockX: number, blockZ: number, isOccluder: OccluderTest): number {
    const tx0 = blockX - this.originX;
    const tz0 = blockZ - this.originZ;
    const x0 = Math.max(0, -tx0);
    const x1 = Math.min(CHUNK_SIZE, SHADOW_TEXELS - tx0);
    const z0 = Math.max(0, -tz0);
    const z1 = Math.min(CHUNK_SIZE, SHADOW_TEXELS - tz0);
    if (x1 <= x0 || z1 <= z0) return 0;
    let columns = 0;
    for (let lz = z0; lz < z1; lz++) {
      const row = (tz0 + lz) * SHADOW_TEXELS + tx0;
      for (let lx = x0; lx < x1; lx++) {
        // 顶面 256 落在 8 位上限上：夹到 255（世界顶层的差异对阴影无意义）
        this.heights[row + lx] = Math.min(255, columnTop(src, lx, lz, isOccluder));
        columns++;
      }
    }
    this.lastColumns += columns;
    return columns;
  }

  /** 提交到 GPU（一次上传整张纹理，160×160×1B = 25.6KB） */
  end(): void {
    this.texture.needsUpdate = true;
    this.lastBuildMs = performance.now() - this.buildStart;
  }

  /** texel 高度（越界返回 0），测试 / 诊断用 */
  heightAt(tx: number, tz: number): number {
    if (tx < 0 || tz < 0 || tx >= SHADOW_TEXELS || tz >= SHADOW_TEXELS) return SHADOW_NO_DATA;
    return this.heights[tz * SHADOW_TEXELS + tx];
  }

  /** 双线性采样（与 GPU 的 LinearFilter 一致），测试用来复算遮蔽 */
  sampleBilinear(x: number, z: number): number {
    const fx = x - this.originX - 0.5;
    const fz = z - this.originZ - 0.5;
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const ax = fx - x0;
    const az = fz - z0;
    const h = (tx: number, tz: number) => this.heightAt(tx, tz);
    const top = h(x0, z0) * (1 - ax) + h(x0 + 1, z0) * ax;
    const bottom = h(x0, z0 + 1) * (1 - ax) + h(x0 + 1, z0 + 1) * ax;
    return top * (1 - az) + bottom * az;
  }
}
