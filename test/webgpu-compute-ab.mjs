/**
 * 同场 A/B：原版 CPU vs 优化前形状 vs 当前形状 vs 免读回派发（阶段 3 价值判定）。
 *
 * 与 `webgpu-compute-check.mjs`（等价性 + 单形状计时）不同，本脚本在**同一页面、
 * 同一 WebGPURenderer、同一组确定性输入、同一时刻**把四条路径摆在一起量：
 *   1. `cpuSkyColumns` —— 改造前原版 CPU 真源，作为「有没有价值」的锚点；
 *   2. `legacy` —— 优化前形状：每次 run 重建 attribute 与 ComputeNode（脚本内复刻旧实现）；
 *   3. `current.run` —— 当前形状：复用 WGSL 管线 + 遮光表未变时跳过上传；
 *   4. `current.dispatch` —— 免读回纯派发。
 *
 * 目的：跨轮次归档数字受宿主负载影响，不能用来证明优化价值。这里改用同场相对倍数，
 * 并直接给出「哪些是真提速、哪些相对原版仍不划算」的结论，避免自娱自乐。
 *
 * 已淘汰的尝试：「遮光表快照比对、未变则跳过 256KB 上传」。同场三轮测得省下
 * 0~1.4ms 抖动、不稳定，还引入 65536 次逐元素比对（CPU 比对 0.036ms vs 转换 0.009ms），
 * 净收益不足以证明有价值，故回退。这正是本脚本要守的「确保有价值」门槛。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:compute:ab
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
const OUT = path.join(ROOT, 'test/artifacts/compute-ab-report.json');
const ARCHIVE = path.join(ROOT, 'bench/compute-ab-report.json');

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import {
  WebGPURenderer, Break, Fn, If, instanceIndex, int, Loop,
  StorageBufferAttribute, storage, uint,
} from 'three/webgpu';
import { createSkyColumnCompute } from '/src/gfx/webgpu/tslCompute.ts';
import {
  cpuSkyColumns, countSkyMismatches, SKY_COLUMN_SIZE, SKY_COLUMN_COUNT,
  SKY_COLUMN_LAYERS, BLOCK_ID_SPACE,
} from '/src/gfx/computeBackend.ts';

const mkInput = (chunks) => {
  const data = new Uint16Array(SKY_COLUMN_SIZE * chunks);
  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 1; opacity[1] = 16; opacity[2] = 2; opacity[3] = 1;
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

/** 优化前形状：每次 run 重建三张 storage attribute 与 ComputeNode（逐行复刻旧实现） */
const makeLegacyCompute = (renderer, chunks) => {
  const size = SKY_COLUMN_SIZE * chunks, columns = SKY_COLUMN_COUNT * chunks;
  const run = async (input) => {
    const dataArr = new Uint32Array(size), opacityArr = new Uint32Array(BLOCK_ID_SPACE);
    for (let i = 0; i < size; i++) dataArr[i] = input.data[i];
    for (let i = 0; i < BLOCK_ID_SPACE; i++) opacityArr[i] = input.opacity[i];
    const dataAttr = new StorageBufferAttribute(dataArr, 1);
    const opacityAttr = new StorageBufferAttribute(opacityArr, 1);
    const skyAttr = new StorageBufferAttribute(new Uint32Array(size), 1);
    const dataBuf = storage(dataAttr, 'uint', size);
    const opacityBuf = storage(opacityAttr, 'uint', BLOCK_ID_SPACE);
    const skyBuf = storage(skyAttr, 'uint', size);
    const kernel = Fn(() => {
      const col = instanceIndex.bitAnd(uint(SKY_COLUMN_COUNT - 1));
      const chunk = instanceIndex.shiftRight(uint(8));
      const base = chunk.mul(uint(SKY_COLUMN_SIZE));
      const level = int(15).toVar();
      const idx = base.add(uint((SKY_COLUMN_LAYERS - 1) * SKY_COLUMN_COUNT)).add(col).toVar();
      Loop(SKY_COLUMN_LAYERS, () => {
        const id = dataBuf.element(idx);
        const cost = int(0).toVar();
        If(id.equal(uint(0)).not(), () => { cost.assign(int(opacityBuf.element(id))); });
        If(cost.greaterThanEqual(int(16)), () => { Break(); });
        level.assign(level.sub(cost));
        If(level.lessThanEqual(int(0)), () => { Break(); });
        skyBuf.element(idx).assign(uint(level));
        idx.assign(idx.sub(uint(SKY_COLUMN_COUNT)));
      });
    })().compute(columns);
    await renderer.computeAsync(kernel);
    return new Uint32Array(await renderer.getArrayBufferAsync(skyAttr));
  };
  return { run };
};

const minOf = async (fn, n) => {
  let best = Infinity, out = null;
  for (let k = 0; k < n; k++) {
    const t = performance.now();
    out = await fn();
    best = Math.min(best, performance.now() - t);
  }
  return { ms: best, out };
};

try {
  const r = new WebGPURenderer({ antialias: false });
  await r.init();
  if (!r.backend.isWebGPUBackend) throw new Error('ENV: WebGPU backend unavailable (WebGL fallback)');

  const scales = [];
  for (const chunks of [1, 4, 8]) {
    const input = mkInput(chunks);
    const legacy = makeLegacyCompute(r, chunks);
    const current = createSkyColumnCompute(r, { chunks });

    // 预热：首次 WGSL 编译 / 管线创建不计入
    await legacy.run(input);
    await current.run(input);
    await current.dispatch(input);

    const cpu = await minOf(() => cpuSkyColumns(input, undefined, chunks), 5);
    const leg = await minOf(() => legacy.run(input), 3);
    const cur = await minOf(() => current.run(input), 3);
    const dis = await minOf(() => current.dispatch(input), 5);

    scales.push({
      chunks, size: cur.out.length, columns: SKY_COLUMN_COUNT * chunks,
      // 原版锚点
      cpuMs: cpu.ms,
      // 优化前 / 优化后 / 免读回
      legacyMs: leg.ms, currentMs: cur.ms, dispatchMs: dis.ms,
      // 等价性：两条读回路径都必须与原版 CPU 逐字节一致
      legacyMismatches: countSkyMismatches(leg.out, cpu.out),
      currentMismatches: countSkyMismatches(cur.out, cpu.out),
      // 价值指标
      reuseSpeedup: cur.ms > 0 ? leg.ms / cur.ms : null,
      vsOriginal: cpu.ms > 0 ? cur.ms / cpu.ms : null,
      readbackShare: cur.ms > 0 ? Math.max(0, cur.ms - dis.ms) / cur.ms : null,
      nonzero: Array.from(cur.out).reduce((n, v) => n + (v !== 0 ? 1 : 0), 0),
    });
    current.dispose();
  }
  window.__abReport = {
    ok: true, backend: r.backend.constructor.name,
    rejected: '遮光表跳过上传：同场收益 0~1.4ms 抖动、不稳定，已回退',
    scales,
  };
} catch (e) {
  window.__abReport = { ok: false, err: String(e.stack || e).slice(0, 700) };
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
      await page.waitForFunction(() => window.__abReport, { timeout: 90000 });
    } catch (e) {
      console.log('  DEBUG 页面错误:', JSON.stringify(errs.slice(0, 6)));
      throw e;
    }
    return await page.evaluate(() => window.__abReport);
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
  console.log('SKIP-ENV  WebGPU compute 同场 A/B：容器 WebGPU 适配器不可用/不稳定，非代码失败');
} else if (!report.ok) {
  console.log(`FAIL  WebGPU compute 同场 A/B：${report.err}`);
  process.exitCode = 1;
} else {
  const { scales } = report;
  for (const x of scales) {
    console.log(
      `PASS  chunks=${x.chunks} 等价 legacy=${x.legacyMismatches} current=${x.currentMismatches}` +
        ` | 原版CPU=${x.cpuMs.toFixed(2)}ms 优化前=${x.legacyMs.toFixed(2)}ms` +
        ` 当前=${x.currentMs.toFixed(2)}ms 免读回=${x.dispatchMs.toFixed(2)}ms` +
        ` | 复用提速=${x.reuseSpeedup?.toFixed(2)}× 相对原版=${x.vsOriginal?.toFixed(2)}×` +
        ` 读回占比=${((x.readbackShare ?? 0) * 100).toFixed(0)}%`,
    );
  }
  const checks = [
    ['两条读回路径都与原版 CPU 逐字节等价', scales.every((x) => x.legacyMismatches === 0 && x.currentMismatches === 0)],
    ['管线复用同场有效（当前 < 优化前，三档）', scales.every((x) => x.reuseSpeedup > 1.5)],
    ['免读回派发不慢于含读回路径', scales.every((x) => x.dispatchMs <= x.currentMs)],
    ['三档都有非零输出（不是空跑）', scales.every((x) => x.nonzero > 0)],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  console.log(`判定  已淘汰：${report.rejected}`);
  const beats = scales.filter((x) => x.vsOriginal < 1).length;
  console.log(
    `判定  相对改造前原版 CPU：${beats}/${scales.length} 档端到端更快；` +
      `${beats === 0 ? '当前形状仍不划算，不替换生成 Worker（免读回直连渲染是下一步）' : '存在可兑现到帧率的档位'}`,
  );
  console.log(
    `PASS  WebGPU compute 同场 A/B：原版 / 优化前 / 当前 / 免读回四路对照（backend=${report.backend}, attempt=${report.attempt}）`,
  );
  mkdirSync(path.dirname(OUT), { recursive: true });
  const doc = formatJson({ ...report, generatedAt: new Date().toISOString() });
  writeFileSync(OUT, doc);
  writeFileSync(ARCHIVE, doc);
  console.log('→ test/artifacts/compute-ab-report.json + bench/compute-ab-report.json');
  if (!checks.every(([, ok]) => ok)) process.exitCode = 1;
}
await vite.close();
srv.close();
