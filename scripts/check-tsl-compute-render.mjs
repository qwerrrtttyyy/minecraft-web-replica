/**
 * TSL compute「storage 直连渲染」契约自检（WebGPU 技术更新 · 阶段 3 免读回工程化首步）。
 *
 * 与 `check-tsl-compute.mjs` 同一套路：用不吃虚拟 id 别名的 Vite SSR 实例直接加载真实现，
 * 在 Node 下构造节点图（不跑 GPU），把「compute 写出的 storage 必须被材质只读采样、
 * 且不得出现 CPU 读回」这些接线钉成源码级护栏。three 0.170 的 WebGPU 构建在模块顶层读 self。
 *
 * 用法：node scripts/check-tsl-compute-render.mjs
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
  const tsl = await server.ssrLoadModule('/src/gfx/webgpu/tslCompute.ts');

  ok('真实现导出 createSkyColumnRenderMaterial', typeof tsl.createSkyColumnRenderMaterial === 'function');
  ok('computeBackend 契约声明可选 skyStorage()', src('src/gfx/computeBackend.ts').includes('skyStorage?(): unknown'));

  const kernel = src('src/gfx/webgpu/tslCompute.ts');
  const factory = kernel.slice(kernel.indexOf('export function createSkyColumnRenderMaterial'));
  ok('渲染工厂复用 compute 暴露的 skyStorage 节点', factory.includes('compute.skyStorage()'));
  ok(
    '只读镜像在内核构造期建立，渲染工厂不改 compute 节点 access',
    kernel.includes("const skyReadBuf = storage(skyAttr, 'uint', size).toReadOnly()") &&
      !factory.includes('.toReadOnly()'),
  );
  ok('渲染工厂按 uv 推导列 / 层索引并采样 storage', factory.includes('uv()') && factory.includes('.element(idx)'));
  ok(
    '渲染工厂不出现 CPU 读回 / 纹理上传',
    !factory.includes('getArrayBufferAsync') && !factory.includes('DataTexture') && !factory.includes('CanvasTexture'),
  );
  ok(
    'compute 管线返回 skyStorage 且指向只读镜像（不是可写 skyBuf）',
    kernel.includes('skyStorage()') && kernel.includes('return skyReadBuf'),
  );
  ok(
    '直连渲染面板支持批量：uv.y 推导全局层号（storage 按 [chunk][layer][col] 平铺）',
    factory.includes('SKY_COLUMN_LAYERS * chunks') && factory.includes('globalLayer'),
  );
  ok(
    '默认构建替身不含直连渲染工厂',
    !src('src/gfx/webgpu/tslComputeStub.ts').includes('createSkyColumnRenderMaterial'),
  );

  // ---- 节点图构造（无 GPU）：验证 storage 节点与材质真的能接起来 ----
  const fakeRenderer = { computeAsync: async () => {}, getArrayBufferAsync: async () => new ArrayBuffer(0) };
  const compute = tsl.createSkyColumnCompute(fakeRenderer, { chunks: 1 });
  ok('compute 管线暴露 skyStorage 函数', typeof compute.skyStorage === 'function');
  const node = compute.skyStorage();
  ok(
    'skyStorage 返回可采样的 TSL 节点',
    node && typeof node.element === 'function' && typeof node.toReadOnly === 'function',
  );

  const material = tsl.createSkyColumnRenderMaterial(compute, { chunks: 1 });
  ok('构造出 MeshBasicNodeMaterial 且挂了 colorNode', material?.isMaterial === true && material.colorNode != null);
  ok(
    '材质为节点材质（TSL 路径而非 GLSL 注入）',
    material.isMeshBasicNodeMaterial === true || /NodeMaterial/.test(material.constructor?.name ?? ''),
  );

  let rejected = false;
  try {
    tsl.createSkyColumnRenderMaterial({ run: async () => new Uint32Array(0), dispatch: async () => {}, dispose() {} });
  } catch {
    rejected = true;
  }
  ok('缺少 skyStorage 的 compute 实现被拒绝（负向守卫）', rejected);

  const batchMaterial = tsl.createSkyColumnRenderMaterial(compute, { chunks: 4 });
  ok(
    '批量区块面板可构造且挂了 colorNode（扩大批量，不再限定单区块）',
    batchMaterial?.isMeshBasicNodeMaterial === true && batchMaterial.colorNode != null,
  );

  // ---- 真机脚本接线 ----
  const check = src('test/webgpu-compute-render-check.mjs');
  ok('真机脚本加载真实现并断言 WebGPUBackend', check.includes('tslCompute.ts') && check.includes('isWebGPUBackend'));
  ok(
    '真机脚本用 CPU 真源做逐像素对照',
    check.includes('cpuSkyColumns') && check.includes('expected') && check.includes('pixels'),
  );
  ok(
    '真机脚本做含读回 / 免读回同场 A/B',
    check.includes('readbackMs') && check.includes('directMs') && check.includes('dispatch('),
  );
  ok(
    '真机脚本按单区块 / 批量分档归档到 bench（不互相覆盖）',
    check.includes("'compute-render-batch-report.json'") &&
      check.includes("'compute-render-report.json'") &&
      check.includes("path.join(ROOT, 'bench', TAG)"),
  );
} catch (e) {
  ok('TSL compute 直连渲染真实现加载与构造', false, String(e.stack || e).slice(0, 500));
} finally {
  await server.close();
}

let failed = 0;
for (const { name, cond, hint } of checks) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && hint ? ` — ${hint}` : ''}`);
  if (!cond) failed++;
}
console.log(
  `[tsl-compute-render] ${checks.length} 项 storage 直连渲染契约检查${failed ? `，${failed} 项失败` : '全部通过'}`,
);
process.exit(failed ? 1 : 0);
