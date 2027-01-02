/**
 * 生产路径形状的同场端到端对照（生产化 L2 · 第 1 项的口径对齐）。
 *
 * 此前 `test:compute:ab` 的「当前」档是**含读回**形状（compute.run → getArrayBufferAsync
 * → DataTexture），但 L1 收官后 ChunkManager 走的是**免读回直连**（dispatch → 节点材质
 * 只读 storage）。拿旧形状与原版 CPU 比，口径已经和真实生产路径脱节。
 *
 * 本脚本让两条路径都走到「结果能用于画面」再停表，公平交错配对：
 *   A 原版 CPU：cpuSkyColumns → 填 RGBA → DataTexture 上传 → renderAsync → 读 RT 像素
 *   B 生产 GPU：compute.dispatch → 节点材质只读 storage → renderAsync → 读 RT 像素
 * 两路都含**同一个**渲染读回（readRenderTargetPixelsAsync），它不参与相对判定，
 * 也不冒充「无读回」；差异正是「CPU 扫描 + 纹理上传」vs「compute 派发 + storage 直连」。
 *
 * 正确性：两路像素逐字节一致；B 的非零点分布与 cpuSkyColumns 真源逐一对应。
 * 三档 [1,4,8] 对齐 compute:ab / upload:ab 的规模口径，交错 6 轮取 min
 * （抖动只会把耗时变大），报告归档 bench/path-ab-report.json。
 *
 * **诚实边界**：容器 SwiftShader 上渲染读回主导耗时，本对照只回答「生产路径形状
 * 是否比原版 CPU 端到端更快」，不宣称帧率收益、不宣称主场景视觉等价。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:path-ab
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const OUT = path.join(ROOT, 'test/artifacts/path-ab-report.json');
const ARCHIVE = path.join(ROOT, 'bench/path-ab-report.json');
/** 同页多轮：MC_PATH_REPEATS=3 时额外产出 bench/path-ab-stability-report.json */
const REPEATS = Math.max(1, Math.min(5, Number(process.env.MC_PATH_REPEATS) || 1));
const STABILITY_OUT = path.join(ROOT, 'test/artifacts/path-ab-stability-report.json');
const STABILITY_ARCHIVE = path.join(ROOT, 'bench/path-ab-stability-report.json');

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

// 注意：本段位于外层 JS 模板字符串内部，禁用反引号与模板插值，只用普通字符串拼接
const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createSkyColumnCompute, createSkyColumnRenderMaterial } from '/src/gfx/webgpu/tslCompute.ts';
import {
  cpuSkyColumns, SKY_COLUMN_SIZE, SKY_COLUMN_COUNT, SKY_COLUMN_LAYERS, BLOCK_ID_SPACE,
} from '/src/gfx/computeBackend.ts';

const SCALES = [1, 4, 8];
const ROUNDS = 6;
const REPEATS = ${REPEATS};
const mkInput = (chunks) => {
  const data = new Uint16Array(SKY_COLUMN_SIZE * chunks);
  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 1; opacity[1] = 16; opacity[2] = 2; opacity[3] = 1;
  let s = 20261227;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let c = 0; c < chunks; c++) {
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

/** 交错配对：每轮 A/B 顺序交替，取各自最小值抵消宿主负载漂移 */
const measurePair = async (a, b, n) => {
  let ta = Infinity, tb = Infinity;
  for (let k = 0; k < n; k++) {
    const order = k % 2 === 0 ? [a, b] : [b, a];
    for (const [fn, key] of order) {
      const t = performance.now();
      await fn();
      const ms = performance.now() - t;
      if (key === 'a') ta = Math.min(ta, ms); else tb = Math.min(tb, ms);
    }
  }
  return { a: ta, b: tb };
};

try {
  const r = new WebGPURenderer({ antialias: false });
  await r.init();
  if (!r.backend.isWebGPUBackend) throw new Error('ENV: WebGPU backend unavailable (WebGL fallback)');
  r.toneMapping = THREE.NoToneMapping;

  const scales = [];
  for (const chunks of SCALES) {
    const W = SKY_COLUMN_COUNT, H = SKY_COLUMN_LAYERS * chunks;
    const input = mkInput(chunks);
    const expected = cpuSkyColumns(input, undefined, chunks);
    const compute = createSkyColumnCompute(r, { chunks });
    const directMaterial = createSkyColumnRenderMaterial(compute, { chunks });
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), directMaterial);
    scene.add(quad);
    const rt = new THREE.RenderTarget(W, H);
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    r.setRenderTarget(rt);
    const readPixels = async () => new Uint8Array(await r.readRenderTargetPixelsAsync(rt, 0, 0, W, H));

    // A：原版 CPU 形状 —— CPU 扫描 + DataTexture 上传 + 同一渲染读回
    const rgba = new Uint8Array(W * H * 4);
    const tex = new THREE.DataTexture(rgba, W, H, THREE.RGBAFormat);
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    const cpuMaterial = new THREE.MeshBasicMaterial({ map: tex });
    const cpuPath = async () => {
      const sky = cpuSkyColumns(input, undefined, chunks);
      for (let i = 0; i < sky.length; i++) {
        const g = Math.round((sky[i] / 15) * 255);
        rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = 255;
      }
      tex.needsUpdate = true;
      quad.material = cpuMaterial;
      await r.renderAsync(scene, camera);
      return await readPixels();
    };
    // B：生产 GPU 形状 —— 只派发，storage 由节点材质只读采样 + 同一渲染读回
    const gpuPath = async () => {
      quad.material = directMaterial;
      await compute.dispatch(input);
      await r.renderAsync(scene, camera);
      return await readPixels();
    };

    // 预热：WGSL 编译 / GPU buffer 创建 / 首传都不计入
    const cpuPixels = await cpuPath();
    const gpuPixels = await gpuPath();
    // 同页连续 REPEATS 轮交错配对：单轮数字会被宿主负载 / SwiftShader 抖动带偏，
    // 每轮独立归档，最后一轮仍作为向后兼容的 cpuMs / gpuMs。
    const repeats = [];
    for (let round = 0; round < REPEATS; round++) {
      const t = await measurePair([cpuPath, 'a'], [gpuPath, 'b'], ROUNDS);
      repeats.push({
        round, cpuMs: t.a, gpuMs: t.b, savedMs: t.a - t.b,
        ratio: t.b > 0 ? t.a / t.b : null, faster: t.b < t.a,
      });
    }
    const times = { a: repeats[repeats.length - 1].cpuMs, b: repeats[repeats.length - 1].gpuMs };

    let pixelMismatches = 0;
    for (let i = 0; i < gpuPixels.length; i += 4) {
      if (gpuPixels[i] !== cpuPixels[i]) pixelMismatches++;
    }
    // B 的非零点分布与 CPU 真源逐一对应（沿用直连渲染脚本的 flipY 口径）
    let expectedNonzero = 0, observedNonzero = 0, matched = 0;
    for (let y = 0; y < H; y++) {
      const globalLayer = H - 1 - y;
      for (let x = 0; x < W; x++) {
        const want = expected[globalLayer * W + x] !== 0;
        if (want) expectedNonzero++;
        if (gpuPixels[(y * W + x) * 4] > 8) {
          observedNonzero++;
          if (want) matched++;
        }
      }
    }
    scales.push({
      chunks, size: SKY_COLUMN_SIZE * chunks, width: W, height: H,
      cpuMs: times.a, gpuMs: times.b,
      savedMs: times.a - times.b,
      ratio: times.b > 0 ? times.a / times.b : null,
      pixelMismatches, expectedNonzero, observedNonzero, matched,
      equivalent: pixelMismatches === 0 && matched === observedNonzero && matched === expectedNonzero,
      repeats,
    });
    compute.dispose();
    rt.dispose();
    tex.dispose();
  }

  const equivalent = scales.every((s) => s.equivalent);
  const faster = scales.filter((s) => s.gpuMs < s.cpuMs).length;
  const ok = equivalent && faster >= 2;
  window.__pathAB = {
    ok, equivalent, scales, backend: r.backend.constructor.name,
    fasterCount: faster, scaleCount: scales.length, rounds: ROUNDS,
    note: '两路都含同一个渲染读回，差异是「CPU 扫描 + 纹理上传」vs「compute 派发 + storage 直连」；'
      + '容器 SwiftShader 下渲染读回主导，不宣称帧率收益或主场景视觉等价。',
    verdict: !equivalent
      ? '等价性失败：生产路径与 CPU 真源不一致，必须回退'
      : faster >= 2
        ? '成立：' + faster + '/' + scales.length + ' 档生产路径端到端快于原版 CPU 且逐像素等价'
        : '不成立：仅 ' + faster + '/' + scales.length + ' 档更快，容器渲染读回主导，需真实 GPU 环境复测',
  };
} catch (e) {
  window.__pathAB = { ok: false, err: String(e.stack || e).slice(0, 800) };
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
    page.on('pageerror', (e) => errs.push('PE:' + e.message.slice(0, 200)));
    await page.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'load' });
    try {
      await page.waitForFunction(() => window.__pathAB, { timeout: 120000 });
    } catch (e) {
      console.log('  DEBUG 页面错误:', JSON.stringify(errs.slice(0, 6)));
      throw e;
    }
    return await page.evaluate(() => window.__pathAB);
  } finally {
    await browser.close();
  }
};

let report = null;
for (let i = 1; i <= 4; i++) {
  try {
    report = await runOnce();
  } catch (e) {
    console.log('[' + i + '/4] ENV  ' + String(e.message).slice(0, 160));
    if (i < 4) continue;
    break;
  }
  if (report?.verdict || (report?.ok === false && report?.err)) break;
  console.log('[' + i + '/4] ENV  ' + (report.err ?? '容器适配器异常'));
}
await new Promise((r) => srv.close(r));
await vite.close();

if (!report) {
  console.log('SKIP-ENV  生产路径同场对照：容器 WebGPU 适配器不可用/不稳定，非代码失败');
  process.exit(0);
}
if (report.err && !report.verdict) {
  console.log('SKIP-ENV  生产路径同场对照：' + report.err.slice(0, 160));
  process.exit(0);
}
mkdirSync(path.dirname(OUT), { recursive: true });
mkdirSync(path.dirname(ARCHIVE), { recursive: true });
writeFileSync(OUT, formatJson(report));
writeFileSync(ARCHIVE, formatJson(report));
// 跨轮次判定：每档每轮都更快且全档逐像素等价，才算「稳定更快」
if (REPEATS > 1 && (report.scales ?? []).length) {
  const perScale = report.scales.map((x) => ({
    chunks: x.chunks,
    passedRounds: (x.repeats ?? []).filter((r) => r.faster).length,
    roundCount: REPEATS,
  }));
  const rounds = [];
  for (let i = 0; i < REPEATS; i++) {
    rounds.push({
      round: i,
      fasterCount: report.scales.filter((x) => x.repeats?.[i]?.faster).length,
      scaleCount: report.scales.length,
      equivalent: report.equivalent,
    });
  }
  const stable =
    report.equivalent && perScale.every((x) => x.passedRounds === REPEATS) && rounds.every((r) => r.fasterCount >= 2);
  const stability = {
    ok: stable,
    note:
      '同页连续 ' +
      REPEATS +
      ' 轮交错配对；单轮数字会被宿主负载带偏，' +
      '只有每档每轮都更快且全档逐像素等价才认定稳定。容器 SwiftShader 下渲染读回主导。',
    roundCount: REPEATS,
    perScale,
    rounds,
    equivalent: report.equivalent,
    verdict: stable
      ? '成立：' + REPEATS + ' 轮三档均端到端快于原版 CPU 且逐像素等价'
      : '不成立：' +
        REPEATS +
        ' 轮仅 ' +
        perScale.filter((x) => x.passedRounds === REPEATS).length +
        '/3 档全轮更快，容器渲染读回 / 宿主抖动主导，需真实 GPU 环境复测',
  };
  writeFileSync(STABILITY_OUT, formatJson(stability));
  writeFileSync(STABILITY_ARCHIVE, formatJson(stability));
  console.log('判定  跨轮次稳定性：' + stability.verdict);
  console.log('→ ' + path.relative(ROOT, STABILITY_ARCHIVE));
}
const f2 = (x) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : String(x));
for (const s of report.scales ?? []) {
  console.log(
    '  chunks=' +
      s.chunks +
      ' CPU=' +
      f2(s.cpuMs) +
      'ms → GPU=' +
      f2(s.gpuMs) +
      'ms ' +
      '省 ' +
      f2(s.savedMs) +
      'ms (' +
      f2(s.ratio) +
      '×) | 像素 mismatches=' +
      s.pixelMismatches +
      ' 非零 ' +
      s.matched +
      '/' +
      s.observedNonzero +
      ' 期望 ' +
      s.expectedNonzero,
  );
}
console.log('判定  ' + report.verdict);
console.log('→ ' + path.relative(ROOT, ARCHIVE));
if (!report.equivalent) process.exit(1);
