import type * as THREE from 'three';

/**
 * 邻接掩码的片元消费（阶段一：玻璃边框条）。
 *
 * mesher 在 glass 面的顶点上写入低 4 位「四边是否与同类块相邻」，这里在
 * tile 局部坐标里把对应边的 1px 边框像素 alpha 清零，使相连玻璃不再显示分隔线。
 * 高 4 位是族选择子：只有族 0（通用边邻接）走这套规则；草侧 overlay 等后续族
 * 使用独立族号与自己的 shader 分支，不会互相误伤。
 *
 * 只装在透明通道：玻璃是 transparentPass；不透明 / 水面的 adj 恒为 0，
 * 本注入对它们无副作用，但不在这里多花每个像素的分支。
 */
const VERT_PREAMBLE = `attribute float aAdj;
varying float vAdj;
`;

const FRAG_PREAMBLE = `varying float vAdj;
`;

const ADJACENCY_FRAGMENT = `
#ifdef USE_MAP
{
  // tile 固定 16×16：fract(vMapUv) 与 tiledAtlas 的平铺采样同一套局部坐标
  vec2 lp = fract(vMapUv) * 16.0;
  float m = floor(vAdj + 0.5);
  // 族选择子在高 4 位；非 0 族留给后续 overlay，当前不解释
  if (floor(m / 16.0) < 0.5) {
    float b0 = mod(m, 2.0);
    float b1 = mod(floor(m * 0.5), 2.0);
    float b2 = mod(floor(m * 0.25), 2.0);
    float b3 = mod(floor(m * 0.125), 2.0);
    float eU0 = 1.0 - step(1.0, lp.x);
    float eU1 = step(15.0, lp.x);
    float eV0 = 1.0 - step(1.0, lp.y);
    float eV1 = step(15.0, lp.y);
    float hide = max(max(eU0 * b0, eU1 * b1), max(eV0 * b2, eV1 * b3));
    diffuseColor.a *= 1.0 - hide;
  }
}
#endif
`;

/**
 * 给材质安装邻接边框剔除。串联已有 onBeforeCompile（光照 / 风摆 / 图集平铺），
 * 并给 program cache key 加版本后缀，避免将来语义变化时复用旧编译结果。
 */
export function installBorderAdjacency(mat: THREE.Material): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.vertexShader =
      VERT_PREAMBLE + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvAdj = aAdj;');
    shader.fragmentShader =
      FRAG_PREAMBLE +
      shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${ADJACENCY_FRAGMENT}`);
  };
  mat.customProgramCacheKey = () => `border-adjacency-v1-${mat.uuid}`;
}
