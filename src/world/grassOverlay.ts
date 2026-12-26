import * as THREE from 'three';

/**
 * 草方块侧面 overlay（P4-F，族 1）。
 *
 * P4-E 在 aAdj 高 4 位预留了族选择子；这里消费族 1：草侧面顶点带上
 * 「四边是否为同类草块」，shader 在 tile 局部坐标里把固定的 overlay tile
 * （顶部草绿、底沿锯齿淡出）按 alpha 叠到底面 grass_side 上。
 *
 * 关键取舍：overlay 不额外建几何、不另开 pass、不改深度写入。
 * - 同一 quad 内做片元混合 → 与底面严格共面同三角形，天然无 z-fight；
 * - 仍走不透明通道（alphaTest: 0.5 / NoBlending），透明排序完全不变；
 * - 混合发生在 injectLight 的光照 / 群系染色之前，overlay 的灰度像素由
 *   既有的饱和度掩膜一并按群系染色，与底层草侧条带共用同一套颜色。
 *
 * 邻接规则（简化但确定）：
 * - 低 4 位沿用 P4-E 位序， U0/U1 是水平侧边（所有侧面 face 的 U 轴都是水平向）；
 * - 该边外侧存在同类草块 → 置位 → overlay 不收边，绿色延续到边；
 * - 未置位 → overlay 在该边 2px 内淡出，露出底层 grass_side 的泥土 / 草带；
 * - V0/V1 恒不收边（顶边要接上表面、底边本来就被草裙渐变覆盖），位仍按语义计算。
 * - aAdj = 0（旧存档 / 快照越界 / 缺 tile）→ 族 0 分支不做任何事，退回现行表现。
 */

const VERT_PREAMBLE = `attribute float aAdj;
varying float vAdj;
`;

const FRAG_PREAMBLE = `varying float vAdj;
uniform vec4 uGrassOverlayUv;
`;

const GRASS_OVERLAY_FRAGMENT = `
#ifdef USE_MAP
{
  float adj = floor(vAdj + 0.5);
  float fam = floor(adj / 16.0);
  if (fam > 0.5 && fam < 1.5) {
    // 与 tiledAtlas 同一套局部坐标：fract 后每方块一格
    vec2 lp = fract(vMapUv) * 16.0;
    vec2 ouv = uGrassOverlayUv.xy + fract(vMapUv) * uGrassOverlayUv.zw;
    vec4 ov = texture2D(map, ouv);
    float m = mod(adj, 16.0);
    float b0 = mod(m, 2.0);
    float b1 = mod(floor(m * 0.5), 2.0);
    // 同类相邻（位=1）不收边；否则边缘 2px 内 smoothstep 淡出
    float f0 = mix(smoothstep(0.0, 2.0, lp.x), 1.0, b0);
    float f1 = mix(smoothstep(0.0, 2.0, 15.0 - lp.x), 1.0, b1);
    diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb, ov.a * f0 * f1);
  }
}
#endif
`;

/**
 * 给不透明材质安装草侧 overlay。串联已有 onBeforeCompile（光照 / 风摆 / 图集平铺），
 * 并在 program cache key 上追加版本后缀，避免复用旧编译结果。
 *
 * tileUv 为 [u0, v0, du, dv]，由调用方从本张图集实例取（换档后不能写死）。
 */
export function installGrassOverlay(mat: THREE.Material, tileUv: readonly [number, number, number, number]): void {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uGrassOverlayUv = { value: new THREE.Vector4(...tileUv) };
    shader.vertexShader =
      VERT_PREAMBLE + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvAdj = aAdj;');
    shader.fragmentShader =
      FRAG_PREAMBLE +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>\n${GRASS_OVERLAY_FRAGMENT}`,
      );
  };
  const sig = `${tileUv[0].toFixed(9)}:${tileUv[1].toFixed(9)}:${tileUv[2].toFixed(9)}:${tileUv[3].toFixed(9)}`;
  mat.customProgramCacheKey = () => `${prevKey.call(mat)}|grass-overlay-v1-${sig}`;
}
