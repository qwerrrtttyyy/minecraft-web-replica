/**
 * TSL compute 契约自检（WebGPU 技术更新 · 阶段 3 首次落地）。
 *
 * 与 `check-tsl-post-fx.mjs` 同一套路：vitest/vite 默认把虚拟 id `tsl-compute`
 * 别名到 stub，要验证**真实现**必须用不吃该别名的 Vite SSR 实例直接加载源文件。
 * three 0.170 的 WebGPU 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 除节点图与注册契约外，还把 `cpuSkyColumns` 与 `initColumnLight` 第 1 步做
 * 逐字节 oracle 对照：GPU 等价性依赖这份 CPU 真源，真源漂移必须在这里被拦下。
 *
 * 用法：node scripts/check-tsl-compute.mjs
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
  const backend = await server.ssrLoadModule('/src/gfx/computeBackend.ts');
  const lightColumn = await server.ssrLoadModule('/src/world/lightColumn.ts');

  ok(
    '导出安装 / 构造 / 构建标记三个符号',
    ['installWebGPUComputeFactory', 'createSkyColumnCompute', 'isTSLComputeBuild'].every(
      (k) => typeof tsl[k] === 'function',
    ),
  );

  const C = backend;
  ok(
    '几何常量与 core/types 一致',
    C.SKY_COLUMN_COUNT === 256 &&
      C.SKY_COLUMN_LAYERS === 256 &&
      C.SKY_COLUMN_SIZE === 65536 &&
      C.BLOCK_ID_SPACE === 65536,
  );

  // ---- CPU 真源 oracle：cpuSkyColumns 必须等于 initColumnLight 的第 1 步 ----
  const tables = lightColumn.buildLightTables([
    { id: 1, opaque: true, liquid: false, lightEmission: 0 },
    { id: 2, opaque: false, liquid: true, lightEmission: 0 },
    { id: 3, opaque: false, liquid: false, lightEmission: 7 },
  ]);
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let oracleMaxDiff = 0;
  for (let caseNo = 0; caseNo < 6; caseNo++) {
    const data = new Uint16Array(C.SKY_COLUMN_SIZE);
    for (let i = 0; i < data.length; i++) {
      const v = rnd();
      data[i] = v < 0.62 ? 0 : v < 0.78 ? 1 : v < 0.9 ? 2 : 3;
    }
    const ref = lightColumn.initColumnLight(data, 0, 0, tables).sky;
    const own = C.cpuSkyColumns({ data, opacity: tables.opacity });
    let diff = 0;
    for (let i = 0; i < ref.length; i++) if (ref[i] !== own[i]) diff++;
    oracleMaxDiff = Math.max(oracleMaxDiff, diff);
  }
  ok(
    'cpuSkyColumns 与 initColumnLight 第 1 步逐字节等价（6 组随机数据）',
    oracleMaxDiff === 0,
    `diff=${oracleMaxDiff}`,
  );

  const input = { data: new Uint16Array(C.SKY_COLUMN_SIZE), opacity: tables.opacity };
  const a = C.cpuSkyColumns(input);
  const b = C.cpuSkyColumns(input, undefined, 1);
  ok('批量 chunks=1 与单区块结果一致', C.countSkyMismatches(a, b) === 0);
  const multi = C.cpuSkyColumns(
    { data: new Uint16Array(C.SKY_COLUMN_SIZE * 2), opacity: tables.opacity },
    undefined,
    2,
  );
  ok('批量 chunks=2 输出尺寸翻倍且无越界', multi.length === C.SKY_COLUMN_SIZE * 2);
  ok(
    'countSkyMismatches 能检出故意改动',
    C.countSkyMismatches(
      a,
      (() => {
        const x = a.slice();
        x[123] = 99;
        return x;
      })(),
    ) === 1,
  );

  // ---- 真实现构造（不跑 GPU，只验证节点图能建出来） ----
  // renderer 需提供 computeAsync；节点图构造阶段不会调用
  const fakeRenderer = { computeAsync: async () => {}, getArrayBufferAsync: async () => new ArrayBuffer(0) };
  const pipe = tsl.createSkyColumnCompute(fakeRenderer, { chunks: 4 });
  ok(
    '构造出 SkyColumnCompute 的 run / dispatch / dispose',
    ['run', 'dispatch', 'dispose'].every((k) => typeof pipe[k] === 'function'),
  );
  await pipe.run({
    data: new Uint16Array(C.SKY_COLUMN_SIZE * 4),
    opacity: tables.opacity,
  });
  ok('批量 4 区块 run 走通节点图构造与 dispatch（无 GPU 依赖）', true);
  await pipe.dispatch({ data: new Uint16Array(C.SKY_COLUMN_SIZE * 4), opacity: tables.opacity });
  ok('免读回 dispatch 走通（不触发 getArrayBufferAsync）', true);
  pipe.dispose();
  let disposed = false,
    dispatchDisposed = false;
  const disposedInput = { data: new Uint16Array(C.SKY_COLUMN_SIZE * 4), opacity: tables.opacity };
  try {
    await pipe.run(disposedInput);
  } catch {
    disposed = true;
  }
  try {
    await pipe.dispatch(disposedInput);
  } catch {
    dispatchDisposed = true;
  }
  ok('dispose 后 run / dispatch 都被拒绝', disposed && dispatchDisposed);

  // ---- 注册装 / 卸闭环 ----
  C.resetSkyColumnComputeFactory();
  ok('默认（WebGL）不注册 compute 工厂', C.getSkyColumnComputeFactory() === null && !C.hasSkyColumnComputeFactory());
  tsl.installWebGPUComputeFactory();
  ok('安装后工厂可用', typeof C.getSkyColumnComputeFactory() === 'function' && C.hasSkyColumnComputeFactory());
  C.resetSkyColumnComputeFactory();
  ok('reset 后回到 WebGL 默认', C.getSkyColumnComputeFactory() === null);

  // ---- 源码级接线护栏 ----
  const rf = src('src/gfx/rendererFactory.ts');
  const vite = src('vite.config.ts');
  const vitest = src('vitest.config.ts');
  const kernel = src('src/gfx/webgpu/tslCompute.ts');
  const stub = src('src/gfx/webgpu/tslComputeStub.ts');
  const checkScript = src('test/webgpu-compute-check.mjs');
  ok('rendererFactory 与材质 / 后处理工厂同源注册 compute', rf.includes('installWebGPUComputeFactory()'));
  ok(
    'vite / vitest 都登记虚拟 id tsl-compute',
    vite.includes("find: 'tsl-compute'") && vitest.includes("find: 'tsl-compute'"),
  );
  ok('默认构建替身的安装函数立刻抛错', stub.includes('WEBGPU=1 build'));
  ok(
    '内核用 compute(columns) 派发且检查输入尺寸',
    kernel.includes('.compute(columns)') && kernel.includes('输入尺寸不匹配'),
  );
  ok(
    '内核按 instanceIndex 推导列号与区块号',
    kernel.includes('bitAnd') && kernel.includes('shiftRight') && kernel.includes('Loop('),
  );
  ok(
    '内核与 CPU 真源同式：cost>=16 / level<=0 终止',
    kernel.includes('greaterThanEqual(int(16))') && kernel.includes('lessThanEqual(int(0))'),
  );
  ok(
    '性能更新：内核与 storage attribute 在构造期只建一次（复用 WGSL 管线）',
    /const kernel = Fn\(\(\) => \{[\s\S]*?\}\)\(\)\.compute\(columns\);[\s\S]*?const upload =/.test(kernel),
  );
  ok(
    '性能更新：run 复用既有管线、不再新建 StorageBufferAttribute',
    !/const run = [\s\S]*?new StorageBufferAttribute/.test(kernel) &&
      kernel.includes('await renderer.computeAsync(kernel)'),
  );
  ok(
    '上传量优化（生产）：遮光表按引用相等跳过上传（零逐元素比对）',
    kernel.includes('uploadedOpacity !== input.opacity') && !kernel.includes('opacityAttr.array.every'),
  );
  ok(
    '抖动优化已回退：内核逐层写零只在 kernelZero 对照档启用',
    kernel.includes('if (kernelZero) skyBuf.element(idx).assign(uint(0))') && kernel.includes('if (!kernelZero)'),
  );
  ok(
    'uploadMode 三档：cached 生产 / full 基准 / kernelZero 实验对照',
    ["'cached' | 'full' | 'kernelZero'", "opts.uploadMode === 'full'", "opts.uploadMode === 'kernelZero'"].every((t) =>
      kernel.includes(t),
    ),
  );
  ok(
    '上传用 TypedArray.set + needsUpdate（仅变化数据）',
    ['dataAttr.array.set(', 'opacityAttr.array.set(', 'needsUpdate = true'].every((t) => kernel.includes(t)),
  );
  const dispatchBody = kernel.slice(kernel.indexOf('const dispatch = async'), kernel.indexOf('const run = async'));
  ok(
    '性能更新：dispatch 只派发不读回',
    dispatchBody.includes('await renderer.computeAsync(kernel)') && !dispatchBody.includes('getArrayBufferAsync'),
  );
  ok(
    '真机 A/B 脚本测免读回纯计算档',
    checkScript.includes('dispatchMs') && checkScript.includes('compute.dispatch(input)'),
  );
  ok(
    '真机脚本断言 WebGPUBackend 且逐字节比对',
    checkScript.includes('isWebGPUBackend') &&
      checkScript.includes('countSkyMismatches') &&
      checkScript.includes('ratio'),
  );
} catch (e) {
  ok('TSL compute 真实现加载与构造', false, String(e.stack || e).slice(0, 500));
} finally {
  await server.close();
}

let failed = 0;
for (const { name, cond, hint } of checks) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && hint ? ` — ${hint}` : ''}`);
  if (!cond) failed++;
}
console.log(`[tsl-compute] ${checks.length} 项 GPU compute 契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
process.exit(failed ? 1 : 0);
