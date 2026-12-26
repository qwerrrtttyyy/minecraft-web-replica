/**
 * TSL 节点材质契约自检（WebGPU 技术更新 · 阶段 1）。
 *
 * 为什么是独立脚本而不是 Vitest 用例：vitest.config.ts 与默认 vite 构建同构，
 * 把 `src/gfx/webgpu/tslMaterials.ts` 别名到 stub（默认构建不含 WebGPU 代码）。
 * 要验证**真实现**的节点图，必须用一个不吃该别名的 Vite SSR 实例加载源文件。
 * three 0.170 的 WebGPU 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 用法：node scripts/check-tsl-materials.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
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
  const tsl = await server.ssrLoadModule('/src/gfx/webgpu/tslMaterials.ts');
  const backend = await server.ssrLoadModule('/src/gfx/materialBackend.ts');

  ok(
    '导出四个工厂符号',
    ['createChunkMaterials', 'createSkyMaterial', 'installWebGPUMaterialFactories', 'TSL_MATERIAL_FACTORIES'].every(
      (k) => k in tsl,
    ),
  );

  const holder = (value) => ({ value });
  const deps = {
    texture: new THREE.Texture(),
    tileUvSize: [0.014375, 0.014375],
    light: holder(1),
    sunTint: holder(new THREE.Color(1, 1, 1)),
    packedLighting: true,
    waterTime: holder(0),
    windDir: holder(new THREE.Vector2(1, 0)),
    windStrength: holder(0.3),
    windGust: holder(0),
    vivid: holder(0),
    sunDir: holder(new THREE.Vector3(0, 1, 0)),
    sunColor: holder(new THREE.Color(1, 1, 1)),
    skyColor: holder(new THREE.Color(0xc4ddff)),
    mergeEmissive: true,
  };

  const mats = tsl.createChunkMaterials(deps);
  const channels = ['opaque', 'emissive', 'transparent', 'water'];
  ok(
    '四通道齐全且都是 NodeMaterial',
    channels.every((c) => mats[c]?.isNodeMaterial === true),
  );
  ok(
    '四通道都有 colorNode（图集平铺 + 光照/染色 + 水面视效）',
    channels.every((c) => !!mats[c].colorNode),
  );
  ok('不透明 / 半透明有风摆 positionNode', !!mats.opaque.positionNode && !!mats.transparent.positionNode);
  ok('水面有微波 positionNode', !!mats.water.positionNode);
  ok('emissive 对照通道不叠加风摆', !mats.emissive.positionNode);
  ok(
    '不参与 three 灯光（等价 MeshBasicMaterial）',
    channels.every((c) => mats[c].lights === false),
  );
  ok(
    'alphaTest 只在不透明通道',
    mats.opaque.alphaTest === 0.5 &&
      mats.emissive.alphaTest === 0.5 &&
      mats.transparent.alphaTest === 0 &&
      mats.water.alphaTest === 0,
  );
  ok(
    '半透明通道双面且不写深度',
    channels
      .filter((c) => ['transparent', 'water'].includes(c))
      .every((c) => mats[c].side === THREE.DoubleSide && mats[c].depthWrite === false),
  );

  const skyDeps = {
    uTop: holder(new THREE.Color()),
    uHorizon: holder(new THREE.Color()),
    uSunDir: holder(new THREE.Vector3(0, 1, 0)),
    uSunColor: holder(new THREE.Color()),
    uDaylight: holder(1),
    uWater: holder(new THREE.Color()),
    uSub: holder(0),
  };
  const sky = tsl.createSkyMaterial(skyDeps);
  ok('天穹是 NodeMaterial 且有 colorNode', sky.isNodeMaterial === true && !!sky.colorNode);
  ok(
    '天穹 BackSide / 不写深度 / 不受雾影响',
    sky.side === THREE.BackSide && sky.depthWrite === false && sky.fog === false,
  );

  // 注册处：装 / 卸闭环
  backend.resetMaterialFactories();
  ok('默认（WebGL）不注册工厂', backend.getMaterialFactories() === null);
  tsl.installWebGPUMaterialFactories();
  const f = backend.getMaterialFactories();
  ok('安装后工厂可用', !!f && typeof f.chunkMaterials === 'function' && typeof f.skyMaterial === 'function');
  ok(
    '安装后的工厂与真实现同源',
    f.chunkMaterials === tsl.createChunkMaterials && f.skyMaterial === tsl.createSkyMaterial,
  );
  backend.resetMaterialFactories();
  ok('reset 后回到 WebGL 默认', backend.getMaterialFactories() === null);

  // 两处真机实拍踩过的坑，源码级护栏
  const chunkManager = src('src/world/chunkManager.ts');
  const tslSrc = src('src/gfx/webgpu/tslMaterials.ts');
  ok(
    'packed8 顶点属性在 TSL 路径转 Float32Array（Dawn 不支持 uint8×1）',
    /packedLightAttribute[\s\S]*?Float32Array\.from\(packed\)/.test(chunkManager) &&
      chunkManager.includes('getMaterialFactories() ? Float32Array.from(packed) : packed'),
  );
  ok(
    'aLight 解包只在 makeUniforms 做一次（回写会生成非法 vec2(vec2,vec2) WGSL）',
    (tslSrc.match(/unpackLight\(/g) || []).length === 2 && !tslSrc.includes('u.light = unpackLight'),
  );
  ok(
    '五类 GLSL 注入都有 TSL 对应实现',
    ['tiledSample', 'applyLightTint', 'swayPosition', 'waterVivid', 'buildSky'].every((k) => tslSrc.includes(k)),
  );
  ok('视觉回归脚本已固化', src('test/webgpu-visual-check.mjs').includes('SKIP-ENV'));
} catch (e) {
  ok('TSL 真实现加载与节点构建', false, String(e.stack || e).slice(0, 300));
} finally {
  await server.close();
}

let failed = 0;
for (const { name, cond, hint } of checks) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && hint ? ` — ${hint}` : ''}`);
  if (!cond) failed++;
}
console.log(`[tsl] ${checks.length} 项 TSL 节点材质契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
process.exit(failed ? 1 : 0);
