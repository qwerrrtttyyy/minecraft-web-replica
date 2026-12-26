import * as THREE from 'three';
import { TILE_UV_SIZE } from '../gfx/atlas';

/**
 * Greedy Meshing 的图集 UV 平铺。
 *
 * 图集是单张 16×16 tile 纹理；合并后的大 quad 若直接把 UV 写成 0..w，
 * 会采样到相邻 tile。这里给几何体增加 aTileOrigin（每顶点 u0,v0），
 * 在 fragment 里用 fract(局部 UV) 把采样限制在单个 tile 内并横向重复。
 *
 * tile 尺寸全图集一致（内缩比例固定），所以走 uniform uTileSize，
 * 顶点每 quad 少写 8 字节 —— 见 docs/EXPERIMENTS.md 实验 E1。
 *
 * 未合并的普通面局部 UV 为 0..1，fract 后几乎不变（末端做了 UV_EPS 内缩），
 * 因此三个渲染通道可以共用同一套注入逻辑，不需要两套材质。
 */

const VERT_PREAMBLE = `attribute vec2 aTileOrigin;
varying vec2 vTileOrigin;
`;

const FRAG_PREAMBLE = `varying vec2 vTileOrigin;
uniform vec2 uTileSize;
`;

const TILED_MAP_FRAGMENT = `
#ifdef USE_MAP
  vec2 tiledUv = vTileOrigin + fract(vMapUv) * uTileSize;
  vec4 sampledDiffuseColor = texture2D( map, tiledUv );
  #ifdef DECODE_VIDEO_TEXTURE
    sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
  #endif
  diffuseColor *= sampledDiffuseColor;
#endif
`;

/**
 * 安装到材质上。会保留并串联已有的 onBeforeCompile（水面波动动画也用它），
 * 每个材质用独立 cache key，避免 water 与 opaque 复用同一编译结果。
 *
 * `tileUvSize` 必须由调用方传入**本张图集**的 tile UV 尺寸：图集扩容（GRID 变化）后
 * UV 尺寸跟着变，写死常量会让 shader 采样到相邻 tile。
 */
export function installTiledAtlas(mat: THREE.Material, tileUvSize: readonly [number, number] = TILE_UV_SIZE): void {
  const uvSig = `${tileUvSize[0].toFixed(9)}:${tileUvSize[1].toFixed(9)}`;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uTileSize = { value: new THREE.Vector2(tileUvSize[0], tileUvSize[1]) };
    shader.vertexShader =
      VERT_PREAMBLE +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvTileOrigin = aTileOrigin;');
    shader.fragmentShader =
      FRAG_PREAMBLE + shader.fragmentShader.replace('#include <map_fragment>', TILED_MAP_FRAGMENT);
  };
  // three 默认以 onBeforeCompile.toString() 作为 cache key；此处按材质实例 + UV 签名区分，
  // 保证 water（额外顶点动画）与 opaque 不会误共享 program，图集换档后也不会复用旧 UV 的编译结果。
  // v3：UV 尺寸进入 key（v2 的 key 不含 UV，图集扩容后会命中旧 program）。
  mat.customProgramCacheKey = () => `tiled-atlas-v3-${uvSig}-${mat.uuid}`;
}
