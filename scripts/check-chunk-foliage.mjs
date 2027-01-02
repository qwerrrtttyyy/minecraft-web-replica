/**
 * 区块片元细节 TSL 等价契约自检（生产化 L1 · 最后一组 GLSL 注入）。
 *
 * 用 Vite SSR 直接加载真实现（不吃默认构建的 stub 别名），three 0.170 的 WebGPU
 * 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 覆盖：foliageHash / Noise / Tint 与 FOLIAGE_GLSL 逐式、花抖动 / folMask / 季相 /
 * 雪顶与 injectLight 逐式、sunShadowAt 6 步与 SUN_SHADOW_GLSL 逐式、阴影只压暗
 * 天空光、uniform 同源与帧同步、GLSL 注入顺序、默认轨道零影响护栏。
 *
 * 用法：node scripts/check-chunk-foliage.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond, hint = '') => checks.push({ name, cond: !!cond, hint });

globalThis.self = globalThis;
const server = await createServer({
  configFile: false,
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const fol = await server.ssrLoadModule('/src/gfx/webgpu/tslChunkFoliage.ts');
  const THREE = await import('three');

  const kernel = src('src/gfx/webgpu/tslChunkFoliage.ts');
  const light = src('src/gfx/webgpu/tslChunkLight.ts');
  const cm = src('src/world/chunkManager.ts');
  const colormap = src('src/world/foliageColormap.ts');
  const sunShadows = src('src/world/sunShadows.ts');
  const suites = src('scripts/test-suites.mjs');

  const glsl = cm.slice(cm.indexOf('function injectLight('), cm.indexOf('function injectWaterWave('));
  const folGlsl = cm.slice(cm.indexOf('const FOLIAGE_GLSL'), cm.indexOf('const SUN_SHADOW_GLSL'));
  const shadowGlsl = cm.slice(cm.indexOf('const SUN_SHADOW_GLSL'), cm.indexOf('function injectLegacyEmissive'));
  ok(
    '三段 GLSL 注入都在主链里',
    glsl.includes('foliageTint(vec2(') &&
      folGlsl.includes('foliageHash(vec2 p)') &&
      shadowGlsl.includes('sunShadowAt(vec3 wp)'),
  );

  ok(
    '导出 createChunkDetailNodes 与 10 条签名',
    typeof fol.createChunkDetailNodes === 'function' && fol.CHUNK_FOLIAGE_TSL_SIGNATURE.length === 10,
  );

  // 构造一组真实 uniform 引用，验证构图期不抛异常
  const opts = {
    seasonMix: { value: new THREE.Vector4(0, 1, 0, 0) },
    shadows: {
      uShadowTex: { value: new THREE.DataTexture(new Uint8Array(4), 2, 2) },
      uShadowOrigin: { value: new THREE.Vector2() },
      uShadowSpan: { value: 160 },
      uShadowSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uShadowStrength: { value: 0 },
    },
    map: {},
  };
  const d = fol.createChunkDetailNodes(opts);
  ok(
    '构图期构造出 vFolPos / uSeasonMix / shadowOcc / 函数节点',
    d?.vFolPos != null &&
      d?.uSeasonMix != null &&
      d?.shadowOcc != null &&
      typeof d.foliageNoise === 'function' &&
      typeof d.foliageTint === 'function' &&
      d.shadowDarken === 0.68,
  );
  ok(
    '无 shadows 时不构建阴影节点（?rt=off 等价）',
    fol.createChunkDetailNodes({ seasonMix: opts.seasonMix, shadows: null, map: {} }).shadowOcc === null,
  );

  // ---- FOLIAGE_GLSL 逐式 ----
  ok(
    'foliageHash 与 GLSL 同式（0.1031 / 33.33 / p3.yzx / 显式广播）',
    kernel.includes('fract(vec3(p.x, p.y, p.x).mul(0.1031))') &&
      kernel.includes('p3.yzx.add(33.33)') &&
      kernel.includes('p3.add(vec3(d))') &&
      kernel.includes('fract(p3.x.add(p3.y).mul(p3.z))') &&
      folGlsl.includes('fract(vec3(p.xyx) * 0.1031)') &&
      folGlsl.includes('p3.yzx + 33.33'),
  );
  ok(
    'foliageNoise 与 GLSL 同式（f*f*(3-2*f) 四角双线性）',
    kernel.includes('f.mul(f).mul(float(3.0).sub(f.mul(2.0)))') &&
      ['vec2(1.0, 0.0)', 'vec2(0.0, 1.0)', 'vec2(1.0, 1.0)'].every((t) => kernel.includes(t)) &&
      folGlsl.includes('f * f * (3.0 - 2.0 * f)'),
  );
  ok(
    'foliageTint 与 foliageTintGlsl 同式（hu/hi/hf、tu/ti/tf 双线性）',
    kernel.includes('h.mul(2.0)') &&
      kernel.includes('hu.min(1.0).floor()') &&
      kernel.includes('t.mul(2.0)') &&
      kernel.includes('tu.min(1.0).floor()') &&
      kernel.includes('mix(mix(row0, row1, ti), mix(row1, row2, ti), tf)') &&
      colormap.includes('return mix(mix(row0, row1, ti), mix(row1, row2, ti), tf);'),
  );
  ok(
    '3×3 锚点网格与 foliageColormap 同源（FOLIAGE_ANCHORS）',
    kernel.includes("import { FOLIAGE_ANCHORS } from '../../world/foliageColormap'") &&
      kernel.includes('FOLIAGE_ANCHORS.filter((a) => a.t === t)') &&
      colormap.includes('export const FOLIAGE_ANCHORS'),
  );

  // ---- injectLight 片元链逐式 ----
  ok(
    'aClimate 解码 / 花抖动 / folMask 与 GLSL 同式',
    light.includes("attribute('aTint', 'float')") &&
      light.includes("attribute('aClimate', 'float')") &&
      light.includes('step(0.01, aSway)') &&
      light.includes('vec2(41.7, 289.3)') &&
      light.includes('43758.5453') &&
      glsl.includes('vec2(41.7, 289.3)') &&
      light.includes('floor(vClimate.add(0.5))') &&
      light.includes('ck.div(256.0)') &&
      glsl.includes('floor(vClimate + 0.5)') &&
      light.includes('smoothstep(0.1, 0.22, sat)') &&
      glsl.includes('smoothstep(0.10, 0.22'),
  );
  // GLSL 用 0.80 / 0.70 / 1.00 定宽写法，TSL 用 0.8 / 0.7 / 1.0，先归一再对照
  const glslNorm = glsl
    .replaceAll('0.80', '0.8')
    .replaceAll('0.70', '0.7')
    .replaceAll('0.90', '0.9')
    .replaceAll('1.00', '1.0')
    .replaceAll('0.10', '0.1');
  ok(
    '季相常量与门控同式（春 / 秋 / 冬 / seasonBlend）',
    [
      '0.8, 1.46, 0.46',
      '1.55, 0.7, 0.24',
      '1.62, 1.26, 0.38',
      '0.94, 1.0, 0.9',
      'smoothstep(0.35, 0.68, goldN)',
      '0.26',
    ].every((t) => light.includes(t) && glslNorm.includes(t)) &&
      light.includes('const seasonW = uSeasonMix.x.add(uSeasonMix.z).add(uSeasonMix.w)'),
  );
  ok(
    '冬雪顶：dFdx/dFdy 面法线 / upFace / openSky / snowNoise / snowLit 同式',
    light.includes('dFdx(vFolPos).cross(dFdy(vFolPos)).normalize()') &&
      glsl.includes('normalize(cross(dFdx(vFolPos), dFdy(vFolPos)))') &&
      light.includes('smoothstep(0.45, 0.82, nSnow.y)') &&
      light.includes('smoothstep(0.04, 0.4, vLight.x)') &&
      light.includes('vFolPos.xz.mul(0.21).add(3.7)') &&
      light.includes('vec3(0.85, 0.9, 0.95)') &&
      glsl.includes('vec3(0.85, 0.90, 0.95)'),
  );
  ok(
    '片元链顺序与 GLSL 注入块一致（邻接族 → 花抖动 → folMask → 光照 → 染色 → 雪顶）',
    light.indexOf('族 1：草侧 overlay') < light.indexOf('1) 花朵逐株色相抖动') &&
      light.indexOf('1) 花朵逐株色相抖动') < light.indexOf('2) 植被掩膜') &&
      light.indexOf('2) 植被掩膜') < light.indexOf('3) 光照') &&
      light.indexOf('3) 光照') < light.indexOf('4) 群系染色') &&
      light.indexOf('4) 群系染色') < light.indexOf('冬雪顶'),
  );

  // ---- SUN_SHADOW_GLSL 逐式 ----
  ok(
    '6 步几何步进常量与 sunShadows.ts 同源',
    kernel.includes('i < SHADOW_MARCH_STEPS') &&
      ['SHADOW_START_DIST', 'SHADOW_STEP_GROWTH', 'SHADOW_SOFTNESS', 'SHADOW_MARCH_STEPS'].every(
        (t) => kernel.includes(t) && sunShadows.includes(`export const ${t}`),
      ) &&
      sunShadows.includes('SHADOW_MARCH_STEPS = 6'),
  );
  ok(
    'sunShadowAt 与 GLSL 同式（edge 6% / 高度图 *255 / occ 单调 max / 只改天空光）',
    kernel.includes('smoothstep(\n    0.0,\n    0.06') ||
      (kernel.includes('0.06') &&
        kernel.includes('mul(255.0)') &&
        kernel.includes('occ.assign(occ.max(smoothstep(0.0, SHADOW_SOFTNESS') &&
        kernel.includes('return occ.mul(edge).mul(strength)') &&
        shadowGlsl.includes('occ = max(occ, smoothstep') &&
        shadowGlsl.includes('* 255.0') &&
        shadowGlsl.includes('return occ * edge * uShadowStrength')),
  );
  ok(
    '阴影只压暗 skyPart 并褪太阳染色（方块光不受影响）',
    light.includes('skyPart.mul(float(1.0).sub(float(d.shadowDarken).mul(shadowOcc))).max(vLight.y)') &&
      light.includes('mix(mix(skyTint.mul(uSunTint), skyTint, shadowOcc), blockTint, blockLit)') &&
      glsl.includes('sunShadowAt(vFolPos)') &&
      glsl.includes('skyPart * (1.0 - $' + '{SHADOW_DARKEN.toFixed(2)} * shadowOcc)') &&
      sunShadows.includes('SHADOW_DARKEN = 0.68'),
  );
  ok(
    '提前 break 展开为全 6 步有等价性说明（occ 单调 max）',
    kernel.includes('occ 单调') && kernel.includes('构图期展开') && shadowGlsl.includes('if (occ > 0.99) break'),
  );
  ok(
    '阴影 / 季相 uniform 与主链同源且 number 型帧同步',
    kernel.includes('uniform(u.uShadowOrigin.value)') &&
      kernel.includes('uniform(u.uShadowSunDir.value)') &&
      kernel.includes('onFrameUpdate(() => u.uShadowStrength.value)') &&
      light.includes('uniform(o.sunTint.value)') &&
      cm.includes('seasonMix: this.seasonMix') &&
      cm.includes('sunShadowUniforms: this.sunShadowUniforms') &&
      cm.includes('readonly seasonMix = { value: new THREE.Vector4(0, 1, 0, 0) }'),
  );
  ok(
    'vFolPos 用未位移原始坐标（与 GLSL begin_vertex 注入一致）',
    kernel.includes('modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz') &&
      glsl.includes('vFolPos = (modelMatrix * vec4(position, 1.0)).xyz'),
  );

  // ---- 双轨零影响 ----
  ok(
    '默认轨道零影响：GLSL 注入链仍由 !nodeTrack 包裹',
    cm.includes('if (!nodeTrack) {') &&
      cm.includes('injectLight(') &&
      light.includes('const detail = o.seasonMix') &&
      light.includes('if (d)'),
  );
  ok('契约自检已登记清单', suites.includes('npm run check:chunk-foliage'));
} finally {
  await server.close();
}

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[chunk-foliage] ${checks.length} 项区块片元细节契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
