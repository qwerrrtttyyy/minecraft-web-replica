/**
 * 区块核心光照链 TSL 等价契约自检（生产化 L1 · 接入 ChunkManager 主渲染链）。
 *
 * 用 Vite SSR 直接加载真实现（不吃默认构建的 stub 别名），three 0.170 的 WebGPU
 * 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 覆盖：节点图与 injectLight GLSL 主公式逐式对照、uniform 帧同步、compute storage
 * 只读镜像进入 ChunkManager 材质构造链、四通道配置一致、默认轨道逐位不变护栏。
 *
 * 用法：node scripts/check-chunk-light.mjs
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
  const tsl = await server.ssrLoadModule('/src/gfx/webgpu/tslChunkLight.ts');
  const materialBackend = await server.ssrLoadModule('/src/gfx/materialBackend.ts');
  const computeBackend = await server.ssrLoadModule('/src/gfx/computeBackend.ts');
  const THREE = await import('three');

  const kernel = src('src/gfx/webgpu/tslChunkLight.ts');
  const cm = src('src/world/chunkManager.ts');
  const registry = src('src/gfx/materialBackend.ts');
  const tslMaterials = src('src/gfx/webgpu/tslMaterials.ts');
  const tiled = src('src/world/tiledAtlas.ts');
  const border = src('src/world/borderAdjacency.ts');
  const overlay = src('src/world/grassOverlay.ts');
  const textureNode = src('node_modules/three/src/nodes/accessors/TextureNode.js');
  const suites = src('scripts/test-suites.mjs');

  ok(
    '导出构造 / storage 解析 / 签名三个符号',
    ['createChunkLightNodeMaterial', 'resolveSkyStorageNode', 'CHUNK_LIGHT_TSL_SIGNATURE'].every(
      (k) => tsl[k] !== undefined,
    ),
  );

  // ---- 节点图构造 ----
  const opts = {
    map: { isTexture: true },
    daylight: { value: 1 },
    sunTint: { value: new THREE.Color(1, 1, 1) },
    alphaTest: 0.5,
  };
  const mat = tsl.createChunkLightNodeMaterial(opts);
  ok('构造出 MeshBasicNodeMaterial 且挂了 colorNode', mat?.isMeshBasicNodeMaterial === true && mat.colorNode != null);
  ok('alphaTest 与 GLSL 不透明通道一致', mat.alphaTest === 0.5);
  const tm = tsl.createChunkLightNodeMaterial({
    ...opts,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  ok(
    '半透明通道配置与 GLSL 版一致',
    tm.transparent === true && tm.opacity === 0.8 && tm.depthWrite === false && tm.side === THREE.DoubleSide,
  );

  // ---- 与 injectLight GLSL 主公式逐式对照 ----
  const glsl = cm.slice(cm.indexOf('function injectLight('), cm.indexOf('function injectWaterWave('));
  ok(
    'aLight packed8 解包同式',
    kernel.includes("attribute('aLight', 'float')") &&
      kernel.includes('lp.div(16.0)') &&
      kernel.includes('lp.mod(16.0)') &&
      kernel.includes('div(15.0)') &&
      glsl.includes('floor(lp / 16.0), mod(lp, 16.0)) / 15.0'),
  );
  ok(
    'aShade 单分量明暗同式',
    kernel.includes("attribute('aShade', 'float')") && glsl.includes('attribute float aShade;'),
  );
  ok(
    'skyPart / lit / blockLit 同式',
    kernel.includes('sky.mul(uDaylight)') &&
      kernel.includes('skyPart.max(vLight.y)') &&
      kernel.includes('smoothstep(0.0, 0.08, vLight.y.sub(skyPart))') &&
      glsl.includes('float lit = max(skyPart, vLight.y);'),
  );
  ok(
    'skyTint / blockTint 常量与曲线同式',
    kernel.includes('vec3(0.56, 0.65, 0.94)') &&
      /vec3\(1\.10?, 0\.97, 0\.82\)/.test(kernel) &&
      kernel.includes('uDaylight.mul(1.35).clamp(0.0, 1.0)') &&
      kernel.includes('uDaylight.mul(1.1).clamp(0.0, 1.0)') &&
      glsl.includes('vec3(0.56, 0.65, 0.94)'),
  );
  ok(
    'lightTint 混合与最终 diffuse 同式',
    kernel.includes('mix(skyTint.mul(uSunTint), blockTint, blockLit)') &&
      kernel.includes('float(0.07).add(lit.mul(0.93))') &&
      kernel.includes('baseRgb.mul(shade).mul(lightTint)') &&
      glsl.includes('vShade * (0.07 + 0.93 * lit) * lightTint'),
  );
  ok(
    'daylight 每帧回读主链同一份对象（不会昼夜脱钩）',
    kernel.includes('uniform(o.daylight.value).onFrameUpdate(() => o.daylight.value)') &&
      cm.includes('readonly lightUniform = { value: 1 }'),
  );
  ok('sunTint 用 THREE.Color 引用（主链 .copy() 自然生效）', kernel.includes('uniform(o.sunTint.value)'));

  // ---- 图集平铺 TSL 等价（installTiledAtlas 的第 2 个节点化切片） ----
  ok(
    '图集采样与 GLSL TILED_MAP_FRAGMENT 同式：aTileOrigin + fract(uv) * uTileSize',
    kernel.includes("attribute('aTileOrigin', 'vec2')") &&
      kernel.includes('fract(uv())') &&
      kernel.includes('.mul(uTileSize)') &&
      tiled.includes('vTileOrigin + fract(vMapUv) * uTileSize'),
  );
  ok(
    'uTileSize 用 Vector2 uniform（与 GLSL shader.uniforms.uTileSize 同口径）',
    kernel.includes('uniform(new Vector2(o.tileUvSize?.[0] ?? 0, o.tileUvSize?.[1] ?? 0))') &&
      tiled.includes('shader.uniforms.uTileSize = { value: new THREE.Vector2('),
  );
  ok(
    'tileUvSize 由 ChunkManager 传入且与 GLSL 安装同源',
    cm.includes('tileUvSize: this.atlas.tileUvSize') &&
      cm.includes('installTiledAtlas(this.materials[ch], this.atlas.tileUvSize)'),
  );
  ok(
    'texture() 节点自带 colorSpaceToWorking，与 GLSL sRGB 贴图解码口径一致',
    kernel.includes('texture(o.map as any, tiledUv)') && textureNode.includes('colorSpaceToWorking('),
  );
  ok(
    '签名常量含图集平铺式（长度 8）',
    tsl.CHUNK_LIGHT_TSL_SIGNATURE.includes('vTileOrigin + fract(vMapUv) * uTileSize'),
  );

  // ---- 邻接族：borderAdjacency(族 0) + grassOverlay(族 1) 的 TSL 等价 ----
  ok(
    'aAdj 只在需要的通道读、族选择子解码同式',
    kernel.includes("o.borderAdjacency || o.grassOverlayUv ? attribute('aAdj', 'float') : null") &&
      kernel.includes('floor(aAdj.add(0.5))') &&
      kernel.includes('floor(adj.div(16.0))') &&
      border.includes('floor(vAdj + 0.5)') &&
      overlay.includes('floor(vAdj + 0.5)'),
  );
  ok(
    '局部 tile 坐标与两个 GLSL 注入同套：fract(uv()) * 16',
    kernel.includes('const localUv = fract(uv())') &&
      kernel.includes('localUv.mul(16.0)') &&
      border.includes('fract(vMapUv) * 16.0') &&
      overlay.includes('fract(vMapUv) * 16.0'),
  );
  ok(
    '族 0 边框剔除：四个邻接位 / 四条边 / hide 归零 alpha 同式',
    [
      'bits.mod(2.0)',
      'floor(bits.mul(0.5)).mod(2.0)',
      'floor(bits.mul(0.25)).mod(2.0)',
      'floor(bits.mul(0.125)).mod(2.0)',
    ].every((t) => kernel.includes(t)) &&
      kernel.includes('step(15.0, tileLp.x)') &&
      kernel.includes('select(fam.lessThan(0.5)') &&
      kernel.includes('alpha.mul(float(1.0).sub(hide))') &&
      border.includes('diffuseColor.a *= 1.0 - hide'),
  );
  ok(
    '族 1 草侧 overlay：uGrassOverlayUv 采样 / 双边 smoothstep / 光照前混合同式',
    kernel.includes('uniform(new Vector4(...o.grassOverlayUv))') &&
      kernel.includes('uGrassOverlayUv.xy.add(localUv.mul(uGrassOverlayUv.zw))') &&
      kernel.includes('smoothstep(0.0, 2.0, tileLp.x)') &&
      kernel.includes('float(15.0).sub(tileLp.x)') &&
      kernel.includes('baseRgb.assign(mix(baseRgb, ov.rgb') &&
      kernel.includes('baseRgb.mul(shade).mul(lightTint)') &&
      overlay.includes('diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb'),
  );
  ok(
    '邻接消费在光照之前（与 GLSL color_fragment 注入点一致）',
    kernel.indexOf('baseRgb.assign(mix(baseRgb') < kernel.indexOf('baseRgb.mul(shade).mul(lightTint)') &&
      border.includes('#include <color_fragment>') &&
      overlay.includes('#include <color_fragment>'),
  );
  ok(
    'ChunkManager 按通道分发且与 GLSL 安装同源',
    cm.includes('borderAdjacency: true') &&
      cm.includes('grassOverlayUv,') &&
      cm.includes('this.atlas.hasTile?.(GRASS_OVERLAY_TILE)') &&
      cm.includes('installBorderAdjacency(this.materials.transparent)'),
  );
  ok(
    '签名常量含两个邻接族（长度 10）',
    tsl.CHUNK_LIGHT_TSL_SIGNATURE.length === 10 &&
      tsl.CHUNK_LIGHT_TSL_SIGNATURE.includes('adjacency-family-0-border') &&
      tsl.CHUNK_LIGHT_TSL_SIGNATURE.includes('grass-overlay-family-1'),
  );

  // ---- compute storage 进入 ChunkManager 主渲染链 ----
  ok(
    '真实现从注册处取 compute 工厂并解析 skyStorage 只读节点',
    kernel.includes('getSkyColumnComputeFactory') &&
      kernel.includes('compute.skyStorage()') &&
      kernel.includes('resolveSkyStorageNode'),
  );
  ok(
    'ChunkManager 构造链调用 getMaterialFactories 并传 storage 同步桥',
    cm.includes('const factories = getMaterialFactories()') &&
      cm.includes('createChunkLightMaterial(') &&
      cm.includes('createSkyColumnBridge?.(') &&
      cm.includes('storageNode: this.skyBridge?.storageNode()') &&
      cm.includes('storageEnabled: this.skyBridge?.enabledNode()'),
  );
  ok(
    'GPU 天空光列用真实体素坐标索引、门控为 0 时回退 CPU aLight',
    kernel.includes('local.x.floor().clamp(0.0, 15.0)') &&
      kernel.includes('ly.mul(float(SKY_COLUMN_COUNT)).add(lz.mul(16.0)).add(lx)') &&
      kernel.includes('sky.assign(mix(vLight.x, gpuSky, o.storageEnabled as any))') &&
      !kernel.includes('仅作节点链接性验证') &&
      !kernel.includes('const coord = uv();'),
  );
  ok(
    '注册契约与真实现都声明 createChunkLightMaterial',
    registry.includes('createChunkLightMaterial') && tslMaterials.includes('createChunkLightMaterial'),
  );
  materialBackend.resetMaterialFactories();
  ok('默认（WebGL）不注册材质工厂', materialBackend.getMaterialFactories() === null);
  computeBackend.resetSkyColumnComputeFactory();
  ok('compute 工厂未安装时 storage 解析返回 null（负向守卫）', tsl.resolveSkyStorageNode({}) === null);

  // ---- 双轨零影响护栏 ----
  ok(
    'GLSL 注入链整段由 !nodeTrack 包裹（默认轨道逐位不变）',
    cm.includes('if (!nodeTrack) {') &&
      cm.includes('const nodeTrack = !!factories?.createChunkLightMaterial && this.packedLightingOption') &&
      cm.includes('installTiledAtlas(this.materials[ch], this.atlas.tileUvSize)'),
  );
  ok(
    '节点轨道不支持运行期切 float2（aLight 解包固定 packed8）',
    cm.includes('if (getMaterialFactories()?.createChunkLightMaterial) return;'),
  );
  ok('契约自检已登记清单', suites.includes('npm run check:chunk-light'));
} finally {
  await server.close();
}

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[chunk-light] ${checks.length} 项区块光照节点材质契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
