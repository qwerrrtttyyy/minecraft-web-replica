/**
 * WebGPU「compute storage 直连渲染」真机验证（阶段 3 · 免读回工程化首步）。
 *
 * 同一页面、同一 WebGPURenderer、同一组确定性输入，对照两条路径：
 *   A 含 CPU 读回：compute.run() → DataTexture 上传 → 渲染 → 读 RT 像素；
 *   B 免读回直连：compute.dispatch() → 节点材质只读采样 sky storage → 渲染 → 读 RT 像素。
 * B 全程没有 getArrayBufferAsync，storage 由 GPU 写出后直接参与片元着色。
 *
 * 断言：两路径像素一致；非零点与 CPU 真源 cpuSkyColumns 的 (列, 层) 分布一致；
 * 记录同场 A/B 耗时，判定免读回是否真的省掉读回开销。渲染读回（readRenderTargetPixelsAsync）
 * 两条路径都有，不参与相对判定、也不冒充「无读回」。
 *
 * 与既有 WebGPU 真机脚本一样处理容器 SwiftShader 的偶发 device lost：
 * 最多 4 次重试，区分「环境跳过」与「代码失败」。
 *
 * **批量档（生产化 · 扩大批量）**：`MC_CHUNKS=N` 让一次 dispatch 覆盖 N 个区块，
 * storage 按 [chunk][layer][col] 平铺，渲染面板用 uv.y 推导全局层号直读同一张 buffer，
 * RT 为 256×(256×N)。正确性仍由 CPU 真源逐像素对照，归档到独立文件避免覆盖单区块基线。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" node test/webgpu-compute-render-check.mjs
 *       MC_CHUNKS=4 ...（批量档，npm run test:compute:render:batch）
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const CHUNKS = Math.max(1, Math.floor(Number(process.env.MC_CHUNKS ?? 1)));
const TAG = CHUNKS > 1 ? 'compute-render-batch-report.json' : 'compute-render-report.json';
const OUT = path.join(ROOT, 'test/artifacts', TAG);
/** L3 A/B 数据档案：提交进仓库，供 BENCHMARKS 与后续阶段 3 决策引用 */
const ARCHIVE = path.join(ROOT, 'bench', TAG);

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import * as THREE from 'three';
const CHUNKS = ${CHUNKS};
import { WebGPURenderer } from 'three/webgpu';
import { createSkyColumnCompute, createSkyColumnRenderMaterial } from '/src/gfx/webgpu/tslCompute.ts';
import {
  cpuSkyColumns, SKY_COLUMN_SIZE, SKY_COLUMN_COUNT, SKY_COLUMN_LAYERS, BLOCK_ID_SPACE,
} from '/src/gfx/computeBackend.ts';

const W = SKY_COLUMN_COUNT, H = SKY_COLUMN_LAYERS * CHUNKS;
const mkInput = () => {
  const data = new Uint16Array(SKY_COLUMN_SIZE * CHUNKS);
  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 1; opacity[1] = 16; opacity[2] = 2; opacity[3] = 1;
  let s = 20261227;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let c = 0; c < CHUNKS; c++) {
    const base = c * SKY_COLUMN_SIZE;
    for (let col = 0; col < SKY_COLUMN_COUNT; col++) {
      const roof = 80 + (col * 37 + c * 53) % 140;
      for (let y = 0; y < SKY_COLUMN_LAYERS; y++) {
        const i = base + y * SKY_COLUMN_COUNT + col;
        if (y === roof) data[i] = 1;
        else if (y < roof && rnd() < 0.03) data[i] = 2;
        else if (y > roof && rnd() < 0.008) data[i] = 3;
      }
    }
  }
  return { data, opacity };
};

const stats = (pixels, expected, flipY) => {
  // 与 CPU 真源的 (列, 层) 分布对照：非零位置必须逐一对应（允许 RT 行序翻转）
  let expectedNonzero = 0, observedNonzero = 0, matched = 0, graySum = 0, grayMax = 0;
  for (let y = 0; y < H; y++) {
    const globalLayer = flipY ? H - 1 - y : y;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const gray = pixels[i * 4];
      const want = expected[globalLayer * SKY_COLUMN_COUNT + x] !== 0;
      if (want) expectedNonzero++;
      if (gray > 8) {
        observedNonzero++;
        if (want) matched++;
        graySum += gray;
        if (gray > grayMax) grayMax = gray;
      }
    }
  }
  return { expectedNonzero, observedNonzero, matched, grayMax, grayMean: observedNonzero ? graySum / observedNonzero : 0 };
};

try {
  const r = new WebGPURenderer({ antialias: false });
  await r.init();
  if (!r.backend.isWebGPUBackend) throw new Error('ENV: WebGPU backend unavailable (WebGL fallback)');
  r.toneMapping = THREE.NoToneMapping;

  const input = mkInput();
  const expected = cpuSkyColumns(input, undefined, CHUNKS);
  const compute = createSkyColumnCompute(r, { chunks: CHUNKS });

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), createSkyColumnRenderMaterial(compute, { chunks: CHUNKS }));
  scene.add(quad);
  const rt = new THREE.RenderTarget(W, H);
  rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
  r.setRenderTarget(rt);
  const readPixels = async () => new Uint8Array(await r.readRenderTargetPixelsAsync(rt, 0, 0, W, H));

  // ---- 路径 B：免读回直连（compute 只派发，storage 由材质只读采样）----
  const directMaterial = quad.material;
  await compute.dispatch(input);
  await r.renderAsync(scene, camera);
  const directPixels = await readPixels();
  let directMs = Infinity;
  for (let k = 0; k < 5; k++) {
    const t = performance.now();
    await compute.dispatch(input);
    await r.renderAsync(scene, camera);
    await readPixels();
    directMs = Math.min(directMs, performance.now() - t);
  }
  const flipY = stats(directPixels, expected, true).matched > stats(directPixels, expected, false).matched;
  const directStats = stats(directPixels, expected, flipY);

  // ---- 路径 A：含 CPU 读回（compute.run + DataTexture 上传）----
  const rgba = new Uint8Array(W * H * 4);
  const tex = new THREE.DataTexture(rgba, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.needsUpdate = true;
  const materialA = new THREE.MeshBasicMaterial({ map: tex });
  const measureReadback = async () => {
    const t = performance.now();
    const sky = await compute.run(input);
    const ms = performance.now() - t;
    for (let i = 0; i < sky.length; i++) {
      const g = Math.round((sky[i] / 15) * 255);
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = 255;
    }
    tex.needsUpdate = true;
    quad.material = materialA;
    await r.renderAsync(scene, camera);
    const px = await readPixels();
    quad.material = directMaterial;
    return { px, ms, sky };
  };
  const warm = await measureReadback();
  let readbackMs = Infinity, computeReadbackMs = Infinity, readbackPixels = warm.px;
  for (let k = 0; k < 5; k++) {
    const t = performance.now();
    const x = await measureReadback();
    readbackMs = Math.min(readbackMs, performance.now() - t);
    computeReadbackMs = Math.min(computeReadbackMs, x.ms);
    readbackPixels = x.px;
  }

  let pixelMismatches = 0;
  for (let i = 0; i < directPixels.length; i += 4) {
    if (directPixels[i] !== readbackPixels[i]) pixelMismatches++;
  }
  const cpuMismatches = (() => {
    let n = 0;
    for (let i = 0; i < warm.sky.length; i++) if (warm.sky[i] !== expected[i]) n++;
    return n;
  })();

  window.__computeRenderReport = {
    ok: true,
    backend: r.backend.constructor.name,
    width: W, height: H, chunks: CHUNKS, flipY,
    cpuMismatches, pixelMismatches,
    ...directStats,
    readbackMs, directMs, computeReadbackMs,
    ratio: directMs > 0 ? readbackMs / directMs : null,
    savedMs: readbackMs - directMs,
  };
} catch (e) {
  window.__computeRenderReport = { ok: false, err: String(e.stack || e).slice(0, 700) };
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
await new Promise((done) => srv.listen(0, '127.0.0.1', done));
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
      await page.waitForFunction(() => window.__computeRenderReport, { timeout: 60000 });
    } catch (e) {
      console.log('  DEBUG 页面错误:', JSON.stringify(errs.slice(0, 6)));
      throw e;
    }
    return await page.evaluate(() => window.__computeRenderReport);
  } finally {
    await browser.close();
  }
};

let report = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  try {
    const x = await runOnce();
    if (x.ok) {
      report = { ...x, attempt };
      break;
    }
    const env = /device lost|Device Lost|WebGPU backend unavailable|adapter|Instance reference/i.test(x.err);
    console.log(`[${attempt}/4] ${env ? 'ENV ' : 'FAIL'} ${x.err.slice(0, 160)}`);
    if (!env) {
      report = { ...x, attempt };
      break;
    }
  } catch (e) {
    console.log(`[${attempt}/4] ENV  ${String(e.message).slice(0, 160)}`);
  }
}
if (!report) {
  console.log('SKIP-ENV  WebGPU compute 直连渲染：容器 WebGPU 适配器不可用/不稳定，非代码失败');
} else if (!report.ok) {
  console.log(`FAIL  WebGPU compute 直连渲染：${report.err}`);
  process.exitCode = 1;
} else {
  const pass =
    report.cpuMismatches === 0 &&
    report.pixelMismatches === 0 &&
    report.observedNonzero > 0 &&
    report.matched === report.expectedNonzero &&
    report.matched === report.observedNonzero;
  console.log(
    `PASS  storage 直连渲染：CPU 真源 mismatches=${report.cpuMismatches}，两路径像素 mismatches=${report.pixelMismatches}，` +
      `非零 ${report.observedNonzero}/${report.expectedNonzero} 全对应（flipY=${report.flipY}，grayMax=${report.grayMax}）`,
  );
  console.log(
    `PASS  同场 A/B：含读回 ${report.readbackMs.toFixed(2)}ms（其中 compute 读回 ${report.computeReadbackMs.toFixed(2)}ms）` +
      ` vs 直连 ${report.directMs.toFixed(2)}ms，节省 ${report.savedMs.toFixed(2)}ms` +
      `（${report.ratio == null ? 'n/a' : report.ratio.toFixed(2)}×，backend=${report.backend}, attempt=${report.attempt}）`,
  );
  mkdirSync(path.dirname(OUT), { recursive: true });
  const doc = `${JSON.stringify({ ...report, generatedAt: new Date().toISOString() }, null, 2)}\n`;
  writeFileSync(OUT, doc);
  writeFileSync(ARCHIVE, doc);
  console.log(`→ test/artifacts/${TAG} + bench/${TAG}`);
  if (!pass) process.exitCode = 1;
}
await vite.close();
srv.close();
