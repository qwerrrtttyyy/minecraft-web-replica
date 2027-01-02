/**
 * 生产路径形状同场端到端对照 契约自检（生产化 L2 · 第 1 项口径）。
 *
 * 守住「口径不能放水」：两路必须都走到结果能用于画面、共用同一个渲染读回、
 * 交错配对取 min、三档逐像素与 CPU 真源对照，且报告不得冒充帧率 / 视觉等价。
 *
 * 用法：node scripts/check-path-ab.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond) => checks.push({ name, cond: !!cond });

const script = src('test/webgpu-path-ab.mjs');
const readiness = src('scripts/check-production-readiness.mjs');
const suites = src('scripts/test-suites.mjs');
const bench = src('docs/BENCHMARKS.md');
let report = null;
try {
  report = JSON.parse(src('bench/path-ab-report.json'));
} catch {
  /* 报告缺失时相应断言会失败 */
}

ok('三档 [1,4,8] 与既有 compute:ab / upload:ab 规模口径一致', script.includes('const SCALES = [1, 4, 8]'));
ok(
  '原版 CPU 形状：cpuSkyColumns 扫描 + DataTexture 上传 + 同一渲染读回',
  script.includes('const sky = cpuSkyColumns(input, undefined, chunks)') &&
    script.includes('tex.needsUpdate = true') &&
    script.includes('quad.material = cpuMaterial') &&
    script.includes('await readPixels()'),
);
ok(
  '生产 GPU 形状：只 dispatch 不读回，storage 由节点材质只读采样 + 同一渲染读回',
  script.includes('await compute.dispatch(input)') &&
    script.includes('quad.material = directMaterial') &&
    !/await\s+compute\.run\(/.test(script) &&
    !/renderer\.getArrayBufferAsync\(/.test(script),
);
ok(
  '公平性：两路共用同一个 RT / readPixels / renderAsync，渲染读回不参与相对判定',
  script.includes(
    'const readPixels = async () => new Uint8Array(await r.readRenderTargetPixelsAsync(rt, 0, 0, W, H))',
  ) &&
    script.includes('new THREE.RenderTarget(W, H)') &&
    script.includes('两路都含**同一个**渲染读回'),
);
ok(
  '交错配对、每轮顺序轮换、取各自最小值（抖动只会变大）',
  script.includes('const measurePair') &&
    script.includes('k % 2 === 0 ? [a, b] : [b, a]') &&
    script.includes('Math.min(ta, ms)') &&
    script.includes('Math.min(tb, ms)') &&
    script.includes('const ROUNDS = 6'),
);
ok(
  '正确性：两路像素逐字节一致 + B 非零点分布与 cpuSkyColumns 真源逐一对应',
  script.includes('pixelMismatches === 0 && matched === observedNonzero && matched === expectedNonzero') &&
    script.includes('gpuPixels[i] !== cpuPixels[i]') &&
    script.includes('expected[globalLayer * W + x] !== 0'),
);
ok(
  '报告含更快档数 / 等价性 / 诚实说明，不宣称帧率收益或主场景视觉等价',
  script.includes('fasterCount: faster') &&
    script.includes('equivalent, scales') &&
    script.includes('不宣称帧率收益、不宣称主场景视觉等价') &&
    script.includes('容器 SwiftShader 下渲染读回主导'),
);
ok(
  '就绪度门禁基于本报告判定（等价 + 多数档更快），不再用含读回旧形状',
  readiness.includes('pathABReport') &&
    readiness.includes('!!pathABReport?.equivalent') &&
    readiness.includes('!!pathABStability?.ok') &&
    !readiness.includes('pathABReport.fasterCount >= 2') &&
    !readiness.includes('fasterCases.length >= 2'),
);
ok('脚本与手动入口已登记清单', suites.includes("'test:path-ab'") && suites.includes("'test/webgpu-path-ab.mjs'"));
ok('基准文档记录该口径', bench.includes('生产路径形状的同场端到端对照'));
ok(
  '真机报告结构完整、全档逐像素等价（更快与否由跨轮报告判定，不靠单轮数字）',
  !!report?.equivalent &&
    (report.scales ?? []).length === 3 &&
    report.rounds >= 6 &&
    report.scales.every((s) => s.pixelMismatches === 0 && s.matched === s.expectedNonzero),
);
ok(
  '同页多轮框架与跨轮报告齐备，就绪度门禁基于跨轮判定',
  script.includes('const REPEATS = $' + '{REPEATS}') &&
    script.includes('path-ab-stability-report.json') &&
    suites.includes("'test:path-ab:stability'") &&
    readiness.includes('pathABStability') &&
    readiness.includes('pathABStability.perScale.every') &&
    !readiness.includes('pathABReport.fasterCount >= 2'),
);

for (const c of checks) console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}`);
const failed = checks.filter((c) => !c.cond).length;
console.log(`[path-ab] ${checks.length} 项生产路径对照口径契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
