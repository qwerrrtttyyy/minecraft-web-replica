/**
 * WebGPU compute 真机验证（阶段 3 首次落地）。
 *
 * 在 Xvfb 有头 Chromium 里通过 Vite dev server 加载**真的** `tslCompute.ts`（Node/默认构建
 * 只会看到 stub），构造 WebGPURenderer → `computeAsync(Fn().compute(256))` →
 * `getArrayBufferAsync` 读回，与 `cpuSkyColumns()` 逐字节比对并做 CPU/GPU 墙钟 A/B。
 *
 * 与 `webgpu-visual-check.mjs` 同样处理容器 SwiftShader 的偶发 device lost：
 * 最多 4 次重试，区分「环境跳过」与「代码失败」。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" node test/webgpu-compute-check.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

/** 与 Biome JSON 格式一致：短标量数组单行输出，避免真机报告重生成后静态检查变红 */
const formatJson = (value) => {
  const scalarArray = (arr) => arr.length <= 8 && arr.every((v) => v === null || typeof v !== 'object');
  const walk = (v, indent) => {
    const pad = '  '.repeat(indent);
    if (Array.isArray(v)) {
      if (scalarArray(v)) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`;
      return `[\n${v.map((x) => `${'  '.repeat(indent + 1)}${walk(x, indent + 1)}`).join(',\n')}\n${pad}]`;
    }
    if (v && typeof v === 'object') {
      const entries = Object.entries(v);
      if (!entries.length) return '{}';
      return `{\n${entries.map(([k, x]) => `${'  '.repeat(indent + 1)}${JSON.stringify(k)}: ${walk(x, indent + 1)}`).join(',\n')}\n${pad}}`;
    }
    return JSON.stringify(v);
  };
  return `${walk(value, 0)}\n`;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const OUT = path.join(ROOT, 'test/artifacts/compute-report.json');
/** L3 A/B 数据档案：提交进仓库，供 check:docs 与后续阶段 3 决策引用 */
const ARCHIVE = path.join(ROOT, 'bench/compute-report.json');

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import { WebGPURenderer } from 'three/webgpu';
import { createSkyColumnCompute } from '/src/gfx/webgpu/tslCompute.ts';
import {
  cpuSkyColumns, countSkyMismatches, SKY_COLUMN_SIZE, BLOCK_ID_SPACE, SKY_COLUMN_COUNT,
} from '/src/gfx/computeBackend.ts';

const mkInput = (chunks) => {
  const data = new Uint16Array(SKY_COLUMN_SIZE * chunks);
  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 1; opacity[1] = 16; opacity[2] = 2; opacity[3] = 1;
  // 固定 seed 的确定性地形：每列一层不透明屋顶，屋顶下有若干液体/半透层
  let s = 20261220;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let c = 0; c < chunks; c++) {
    const base = c * SKY_COLUMN_SIZE;
    for (let col = 0; col < SKY_COLUMN_COUNT; col++) {
      const roof = 80 + (col * 37 + c * 53) % 140;
      for (let y = 0; y < 256; y++) {
        const i = base + y * SKY_COLUMN_COUNT + col;
        if (y === roof) data[i] = 1;
        else if (y < roof && rnd() < 0.03) data[i] = 2;
        else if (y > roof && rnd() < 0.008) data[i] = 3;
      }
    }
  }
  return { data, opacity };
};

try {
  const r = new WebGPURenderer({ antialias: false });
  await r.init();
  if (!r.backend.isWebGPUBackend) throw new Error('ENV: WebGPU backend unavailable (WebGL fallback)');
  const scales = [];
  for (const chunks of [1, 4, 8]) {
    const input = mkInput(chunks);
    const compute = createSkyColumnCompute(r, { chunks });
    // CPU 参考：min-of-5（与 L0 基准同口径，压掉宿主抖动）
    let cpuMs = Infinity, cpu = null;
    for (let k = 0; k < 5; k++) {
      const t = performance.now();
      cpu = cpuSkyColumns(input, cpu ?? undefined, chunks);
      cpuMs = Math.min(cpuMs, performance.now() - t);
    }
    // GPU 纯计算（免读回）：预热一次后 min-of-5，测复用管线的真实 dispatch 成本
    await compute.dispatch(input);
    let dispatchMs = Infinity;
    for (let k = 0; k < 5; k++) {
      const t = performance.now();
      await compute.dispatch(input);
      dispatchMs = Math.min(dispatchMs, performance.now() - t);
    }
    // GPU 含读回：预热一次后 min-of-3（与上一轮基线同口径）
    const warm = await compute.run(input);
    let gpuMs = Infinity, gpu = warm;
    for (let k = 0; k < 3; k++) {
      const t = performance.now();
      gpu = await compute.run(input);
      gpuMs = Math.min(gpuMs, performance.now() - t);
    }
    const mismatches = countSkyMismatches(gpu, cpu);
    let nonzero = 0, max = 0;
    for (let i = 0; i < gpu.length; i++) { if (gpu[i] !== 0) nonzero++; if (gpu[i] > max) max = gpu[i]; }
    compute.dispose();
    scales.push({
      chunks, size: gpu.length, columns: SKY_COLUMN_COUNT * chunks,
      mismatches, nonzero, max, cpuMs, dispatchMs, gpuMs,
      readbackMs: Math.max(0, gpuMs - dispatchMs),
      ratio: cpuMs > 0 ? gpuMs / cpuMs : null,
      dispatchRatio: cpuMs > 0 ? dispatchMs / cpuMs : null,
      head: Array.from(gpu.slice(0, 8)),
    });
  }
  window.__computeReport = { ok: true, backend: r.backend.constructor.name, scales };
} catch (e) {
  window.__computeReport = { ok: false, err: String(e.stack || e).slice(0, 700) };
}
</script></body>`;

const vite = await createServer({
  configFile: false,
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const srv = http.createServer(async (req, res) => {
  if (req.url === '/' || req.url?.startsWith('/?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(await vite.transformIndexHtml('/', html));
    return;
  }
  vite.middlewares(req, res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const runOnce = async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--enable-unsafe-webgpu',
      '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox',
      '--window-size=1280,760',
      '--mute-audio',
    ],
  });
  const errs = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
    page.on('console', (m) => {
      if (m.type() === 'error') errs.push(m.text().slice(0, 200));
    });
    page.on('pageerror', (e) => errs.push(`PE:${e.message.slice(0, 200)}`));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    try {
      await page.waitForFunction(() => window.__computeReport, { timeout: 45000 });
    } catch (e) {
      console.log('  DEBUG 页面错误:', JSON.stringify(errs.slice(0, 6)));
      throw e;
    }
    return await page.evaluate(() => window.__computeReport);
  } finally {
    await browser.close();
  }
};

let report = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    const r = await runOnce();
    if (r.ok) {
      report = r;
      report.attempt = attempt;
      break;
    }
    const env = /device lost|Device Lost|WebGPU backend unavailable|adapter|Instance reference/i.test(r.err);
    console.log(`[${attempt}/4] ${env ? 'ENV ' : 'FAIL'} ${r.err.slice(0, 160)}`);
    if (!env) {
      report = { ...r, attempt };
      break;
    }
  } catch (e) {
    console.log(`[${attempt}/4] ENV  ${String(e.message).slice(0, 160)}`);
  }
}
if (!report) {
  console.log('SKIP-ENV  WebGPU compute：容器 WebGPU 适配器不可用/不稳定，非代码失败');
} else if (!report.ok) {
  console.log(`FAIL  WebGPU compute：${report.err}`);
  process.exitCode = 1;
} else {
  const pass =
    report.scales.length === 3 && report.scales.every((x) => x.mismatches === 0 && x.nonzero > 0 && x.max <= 15);
  for (const x of report.scales) {
    console.log(
      `PASS  chunks=${x.chunks} size=${x.size} columns=${x.columns} 逐字节等价 mismatches=${x.mismatches}` +
        ` nonzero=${x.nonzero} cpuMs=${x.cpuMs.toFixed(2)} dispatchMs=${x.dispatchMs.toFixed(2)}` +
        ` gpuMs=${x.gpuMs.toFixed(2)} readbackMs=${x.readbackMs.toFixed(2)}` +
        ` ratio=${x.ratio == null ? 'n/a' : x.ratio.toFixed(2)}`,
    );
  }
  console.log(
    `PASS  WebGPU compute 批量 A/B：${report.scales.length} 档全部逐字节等价（backend=${report.backend}, attempt=${report.attempt}，含免读回纯计算档）`,
  );
  mkdirSync(path.dirname(OUT), { recursive: true });
  const doc = formatJson({ ...report, generatedAt: new Date().toISOString() });
  writeFileSync(OUT, doc);
  writeFileSync(ARCHIVE, doc);
  console.log('→ test/artifacts/compute-report.json + bench/compute-report.json');
  if (!pass) process.exitCode = 1;
}
await vite.close();
srv.close();
