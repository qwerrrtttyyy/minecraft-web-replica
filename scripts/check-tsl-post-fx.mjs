/**
 * TSL 节点后处理契约自检（WebGPU 技术更新 · 阶段 2 第一步）。
 *
 * 与 `check-tsl-materials.mjs` 同一套路：vitest/vite 默认把虚拟 id `tsl-post-fx`
 * 别名到 stub，要验证**真实现**必须用不吃该别名的 Vite SSR 实例直接加载源文件。
 * three 0.170 的 WebGPU 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 用法：node scripts/check-tsl-post-fx.mjs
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
  const tsl = await server.ssrLoadModule('/src/gfx/webgpu/tslPostFx.ts');
  const backend = await server.ssrLoadModule('/src/gfx/postFxBackend.ts');

  ok(
    '导出安装 / 构造 / 构建标记三个符号',
    ['installWebGPUPostFxFactory', 'createTSLPostFx', 'isTSLPostFxBuild'].every((k) => typeof tsl[k] === 'function'),
  );

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
  // PostProcessing 构造只保存 renderer，不调用其方法；pass() 自行创建 RenderTarget
  const fakeRenderer = { isRenderer: true };
  const pipe = tsl.createTSLPostFx(fakeRenderer, scene, camera);
  ok('构造出 PostProcessing 与 outputNode', !!pipe.postProcessing && !!pipe.postProcessing.outputNode);
  ok('PostProcessing 默认开启输出色彩变换', pipe.postProcessing.outputColorTransform === true);
  ok(
    '管线实现 PostFxNodePipeline 五个方法',
    ['setPreset', 'setFrame', 'setSize', 'render', 'dispose'].every((k) => typeof pipe[k] === 'function'),
  );

  const frame = {
    saturation: 1.14,
    contrast: 1.09,
    tintR: 1.06,
    tintG: 0.99,
    tintB: 0.92,
    vignette: 0.18,
    underwater: 0.4,
    time: 12.5,
    intensity: 0.75,
    sunUvX: 0.3,
    sunUvY: 0.8,
    sunVis: 1,
    daylight: 0.6,
    warmth: 0.2,
    flash: 0.1,
    bloomDaylight: 0.6,
  };
  pipe.setPreset('vivid');
  pipe.setFrame(frame);
  pipe.setSize(1280, 760, 1);
  const u = pipe.uniforms;
  ok(
    'setFrame 把帧参数写进 TSL uniform',
    u.saturation.value === 1.14 &&
      u.contrast.value === 1.09 &&
      u.intensity.value === 0.75 &&
      u.tint.value.x === 1.06 &&
      u.tint.value.y === 0.99 &&
      u.tint.value.z === 0.92 &&
      u.sunUv.value.x === 0.3 &&
      u.sunUv.value.y === 0.8 &&
      u.underwater.value === 0.4 &&
      u.time.value === 12.5 &&
      u.daylight.value === 0.6,
  );
  ok('setSize / setPreset 不抛错且不重建 outputNode', !!pipe.postProcessing.outputNode);
  pipe.dispose();

  // 注册装 / 卸闭环
  backend.resetPostFxNodeFactory();
  ok('默认（WebGL）不注册节点后处理工厂', backend.getPostFxNodeFactory() === null);
  tsl.installWebGPUPostFxFactory();
  const f = backend.getPostFxNodeFactory();
  ok('安装后工厂可用', typeof f === 'function');
  const fromFactory = f(fakeRenderer, scene, camera);
  ok('工厂构造出的管线与真实现同源', !!fromFactory.postProcessing?.outputNode);
  fromFactory.dispose();
  backend.resetPostFxNodeFactory();
  ok('reset 后回到 WebGL 默认', backend.getPostFxNodeFactory() === null);

  // 帧参数单一真源
  const fakeMood = { daylight: 0.4, darkness: 0.7, flash: 0.2, lowSun: 0.8 };
  const p = backend.computePostFxFrame(
    fakeMood,
    { saturation: 1.14, contrast: 1.09, vignette: 0.18 },
    'vivid',
    3,
    0.5,
    0.4,
    0.6,
    1,
    0.9,
  );
  ok(
    'computePostFxFrame 产出完整帧参数',
    p.saturation > 0 &&
      p.tintR !== 1 &&
      p.intensity === 0.9 &&
      p.time === 3 &&
      p.sunUvX === 0.4 &&
      p.underwater === 0.5,
  );
  const off = backend.computePostFxFrame(
    fakeMood,
    { saturation: 1.14, contrast: 1.09, vignette: 0.18 },
    'off',
    3,
    0.5,
    0.4,
    0.6,
    1,
    0,
  );
  ok('off 档 tint 保持中性、无入水扭曲', off.tintR === 1 && off.tintG === 1 && off.tintB === 1 && off.underwater === 0);

  // 源码级接线护栏
  const postFx = src('src/gfx/postFx.ts');
  const base = src('src/bootstrap/base.ts');
  const rf = src('src/gfx/rendererFactory.ts');
  const vite = src('vite.config.ts');
  const vitest = src('vitest.config.ts');
  ok(
    'PostFX 用注册处构造节点管线且两条轨道共用 computePostFxFrame',
    /getPostFxNodeFactory\(\)\?\.\(altRenderer/.test(postFx) &&
      postFx.includes('computePostFxFrame(') &&
      postFx.includes('this.nodePipeline.render(dt)'),
  );
  ok('base 仅在 WebGPU 后端传 engine.renderer', base.includes('engine.webglRenderer ? null : engine.renderer'));
  ok('rendererFactory 与材质工厂同源注册节点后处理', rf.includes('installWebGPUPostFxFactory()'));
  ok(
    'vite / vitest 都登记虚拟 id tsl-post-fx',
    vite.includes("find: 'tsl-post-fx'") && vitest.includes("find: 'tsl-post-fx'"),
  );
  ok('默认构建替身的安装函数立刻抛错', src('src/gfx/webgpu/tslPostFxStub.ts').includes('WEBGPU=1 build'));
  ok('视觉回归支持 MC_POST 档位断言', src('test/webgpu-visual-check.mjs').includes('MC_POST'));
} catch (e) {
  ok('TSL 节点后处理真实现加载与构造', false, String(e.stack || e).slice(0, 400));
} finally {
  await server.close();
}

let failed = 0;
for (const { name, cond, hint } of checks) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && hint ? ` — ${hint}` : ''}`);
  if (!cond) failed++;
}
console.log(`[tsl-post-fx] ${checks.length} 项节点后处理契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
process.exit(failed ? 1 : 0);
