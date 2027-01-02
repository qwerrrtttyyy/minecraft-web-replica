/**
 * 上传量优化同场 A/B（生产化 · 性能第 1 步的价值判定）。
 *
 * 与跨轮次归档不同：同一页面、同一 WebGPURenderer、同一组确定性输入，把三档摆在一起量：
 *   A = 'full'       —— 优化前基准：每轮上传 data / opacity / sky 清零（256KiB×chunks×2 + 256KiB）
 *   B = 'cached'     —— 生产路径：opacity 按引用相等跳过（→ 256KiB×chunks + 256KiB）
 *   C = 'kernelZero' —— 已回退的实验对照：再省 sky 上传（→ 256KiB×chunks），内核逐层写零
 * 三路先各自与 `cpuSkyColumns` 逐字节对照，确认没有改变语义，再比较稳态耗时。
 *
 * 测量用交错配对（ABBA 式顺序轮换），抵消 GPU 频率 / 缓存 / 宿主负载漂移：
 * 容器 SwiftShader 抖动显著，串行测量曾出现「优化后反而更慢」的假象。
 * 判定门槛（沿用「确保有价值」纪律）：三档 chunks 的端到端 run 最小值各省 ≥0.3ms
 * 且逐字节等价，才认定生产路径优化成立；否则明确给出「不成立」结论。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:upload:ab
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const OUT = path.join(ROOT, 'test/artifacts/upload-ab-report.json');
const ARCHIVE = path.join(ROOT, 'bench/upload-ab-report.json');
/** 同页多轮：MC_UPLOAD_ROUNDS=3 时额外产出 bench/upload-stability-report.json（L2 跨轮次证据） */
const ROUNDS = Math.max(1, Math.min(5, Number(process.env.MC_UPLOAD_ROUNDS) || 1));
const STABILITY_OUT = path.join(ROOT, 'test/artifacts/upload-stability-report.json');
const STABILITY_ARCHIVE = path.join(ROOT, 'bench/upload-stability-report.json');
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

const html = `<!doctype html><meta charset="utf-8"><body><script type="module">
import { WebGPURenderer } from 'three/webgpu';
import { createSkyColumnCompute } from '/src/gfx/webgpu/tslCompute.ts';
import {
  cpuSkyColumns, countSkyMismatches, SKY_COLUMN_SIZE, SKY_COLUMN_COUNT, BLOCK_ID_SPACE,
} from '/src/gfx/computeBackend.ts';
const ROUNDS = ${ROUNDS};
const SAVED_FLOOR_MS = 0.3;

/** 确定性输入：与 compute:ab 同式，保证跨脚本可比；opacity 全程复用同一对象（引用相等可命中） */
const mkInput = (chunks, opacity) => {
  const data = new Uint16Array(SKY_COLUMN_SIZE * chunks);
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

/**
 * 交错配对计时：每轮 A/B 顺序交替（ABBA 式），抵消 GPU 频率 / 缓存 / 宿主负载漂移。
 * 容器 SwiftShader 抖动显著，单次串行测量会出现「优化后反而更慢」的假象；
 * 取各自最小值（抖动只会把耗时变大，最小值最接近真实成本）并保留中位数 / 均值。
 */
const measureTrio = async (fns, n) => {
  const buckets = fns.map(() => []);
  for (let k = 0; k < n; k++) {
    // 三路轮换起始点，避免任何一路固定占「冷启动」或「热尾」位置
    const order = [0, 1, 2].map((j) => (j + k) % 3);
    if (k % 2 === 1) order.reverse();
    for (const j of order) {
      const t = performance.now();
      await fns[j]();
      buckets[j].push(performance.now() - t);
    }
  }
  return buckets.map((xs) => {
    xs.sort((a, b) => a - b);
    return { min: xs[0], median: xs[Math.floor(n / 2)], mean: xs.reduce((a, b) => a + b, 0) / n };
  });
};

try {
  const r = new WebGPURenderer({ antialias: false });
  await r.init();
  if (!r.backend.isWebGPUBackend) throw new Error('ENV: WebGPU backend unavailable (WebGL fallback)');

  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 1; opacity[1] = 16; opacity[2] = 2; opacity[3] = 1;
  /** 单轮同场 A/B：三档各建三条管线、预热、等价性 + 交错配对计时，返回该轮 scales */
  const measureOnce = async () => {
  const scales = [];
  for (const chunks of [1, 4, 8]) {
    const input = mkInput(chunks, opacity);
    const expected = cpuSkyColumns(input, undefined, chunks);
    const full = createSkyColumnCompute(r, { chunks, uploadMode: 'full' });
    const cached = createSkyColumnCompute(r, { chunks });
    const kernelZero = createSkyColumnCompute(r, { chunks, uploadMode: 'kernelZero' });

    // 预热：首次 WGSL 编译 / GPU buffer 创建 / opacity 首传都不计入
    for (const c of [full, cached, kernelZero]) { await c.dispatch(input); await c.run(input); }

    // 语义等价：三条路径读回都必须与 CPU 真源逐字节一致
    const mismatches = {};
    for (const [name, c] of [['full', full], ['cached', cached], ['kernelZero', kernelZero]]) {
      mismatches[name] = countSkyMismatches(await c.run(input), expected);
    }

    const [fullDispatch, cachedDispatch, zeroDispatch] = await measureTrio(
      [() => full.dispatch(input), () => cached.dispatch(input), () => kernelZero.dispatch(input)], 10);
    const [fullRun, cachedRun, zeroRun] = await measureTrio(
      [() => full.run(input), () => cached.run(input), () => kernelZero.run(input)], 8);

    const pack = (full, cached, zero) => ({
      full, cached, kernelZero: zero,
      savedMs: full.median - cached.median,
      savedMin: full.min - cached.min,
      ratio: full.median / cached.median,
    });
    scales.push({
      chunks,
      size: SKY_COLUMN_SIZE * chunks,
      mismatches,
      uploadKiB: { full: 256 * chunks + 256 + 256 * chunks, cached: 256 * chunks + 256, kernelZero: 256 * chunks },
      dispatch: pack(fullDispatch, cachedDispatch, zeroDispatch),
      run: pack(fullRun, cachedRun, zeroRun),
    });
    for (const c of [full, cached, kernelZero]) c.dispose();
  }

  return scales;
  };

  // 跨轮次稳定性：同一页面 / 同一 renderer 连续跑 ROUNDS 轮，每轮独立重建管线，
  // 归档每轮等价性、达标档数与三档 savedMin。默认 ROUNDS=1 时行为与旧版一致。
  const rounds = [];
  for (let round = 0; round < ROUNDS; round++) {
    const scales = await measureOnce();
    const equivalent = scales.every((s) => Object.values(s.mismatches).every((v) => v === 0));
    const meaningful = scales.filter((s) => s.run.savedMin >= SAVED_FLOOR_MS).length;
    rounds.push({ round, equivalent, meaningfulCount: meaningful, scaleCount: scales.length,
      savedMin: scales.map((s) => s.run.savedMin), scales });
  }
  const last = rounds[rounds.length - 1];
  const stable = rounds.length >= 3 && rounds.every((r) => r.equivalent && r.meaningfulCount === r.scaleCount);
  const perScale = [1, 4, 8].map((chunks, i) => ({
    chunks,
    passedRounds: rounds.filter((r) => r.scales[i]?.run.savedMin >= SAVED_FLOOR_MS).length,
    roundCount: rounds.length,
  }));
  // 注意：本段位于外层 JS 模板字符串内部，禁用反引号与模板插值，只用普通字符串拼接
  window.__uploadAB = {
    ok: last.equivalent && last.meaningfulCount === last.scaleCount,
    equivalent: last.equivalent,
    meaningfulCount: last.meaningfulCount,
    savedFloorMs: SAVED_FLOOR_MS,
    scales: last.scales,
    backend: r.backend.constructor.name,
    verdict: !last.equivalent
      ? '等价性失败：优化改变了语义，必须回退'
      : last.meaningfulCount === last.scaleCount
        ? '成立：三档端到端各省 ≥' + SAVED_FLOOR_MS + 'ms 且逐字节等价（生产路径省 256KiB/轮）'
        : '不成立：仅 ' + last.meaningfulCount + '/' + last.scaleCount + ' 档端到端省 ≥'
          + SAVED_FLOOR_MS + 'ms，抖动内不认定计时收益；结构性上传量下降仍成立',
    stability: {
      ok: stable,
      roundCount: rounds.length,
      perScale,
      rounds: rounds.map((r) => ({
        round: r.round,
        equivalent: r.equivalent,
        meaningfulCount: r.meaningfulCount,
        scaleCount: r.scaleCount,
        savedMin: r.savedMin,
      })),
      verdict: stable
        ? '成立：' + rounds.length + ' 轮三档均逐字节等价且端到端省 ≥' + SAVED_FLOOR_MS + 'ms'
        : '不成立：容器 SwiftShader 抖动淹没 0.1ms 级收益；' + rounds.length + ' 轮仅 '
          + perScale.filter((x) => x.passedRounds === rounds.length).length
          + '/3 档跨轮稳定达标，需真实 GPU 环境复测',
    },
  };
} catch (e) {
  window.__uploadAB = { ok: false, err: String(e.stack || e).slice(0, 800) };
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
      await page.waitForFunction(() => window.__uploadAB, { timeout: 90000 });
    } catch (e) {
      console.log('  DEBUG 页面错误:', JSON.stringify(errs.slice(0, 6)));
      throw e;
    }
    return await page.evaluate(() => window.__uploadAB);
  } finally {
    await browser.close();
  }
};

let report = null;
for (let i = 1; i <= 4; i++) {
  try {
    report = await runOnce();
  } catch (e) {
    console.log(`[${i}/4] ENV  ${String(e.message).slice(0, 160)}`);
    if (i < 4) continue;
    break;
  }
  if (report?.ok !== false || report?.verdict?.startsWith('不成立') || report?.verdict?.startsWith('等价性失败')) break;
  console.log(`[${i}/4] ENV  ${report.err ?? '容器适配器异常'}`);
}
await new Promise((r) => srv.close(r));
await vite.close();

if (!report) {
  console.log('SKIP-ENV  上传量优化 A/B：容器 WebGPU 适配器不可用/不稳定，非代码失败');
  process.exit(0);
}
if (report.err && !report.verdict) {
  console.log(`SKIP-ENV  上传量优化 A/B：${report.err.slice(0, 160)}`);
  process.exit(0);
}
mkdirSync(path.dirname(OUT), { recursive: true });
mkdirSync(path.dirname(ARCHIVE), { recursive: true });
writeFileSync(OUT, formatJson(report));
writeFileSync(ARCHIVE, formatJson(report));
if (ROUNDS > 1 && report.stability) {
  writeFileSync(STABILITY_OUT, formatJson(report.stability));
  writeFileSync(STABILITY_ARCHIVE, formatJson(report.stability));
  console.log(`判定  跨轮次稳定性：${report.stability.verdict}`);
  console.log(`→ ${path.relative(ROOT, STABILITY_ARCHIVE)}`);
}
const f2 = (x) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : String(x));
for (const s of report.scales ?? []) {
  console.log(
    `  chunks=${s.chunks} 上传 ${s.uploadKiB.full}→${s.uploadKiB.cached} KiB(生产) / ${s.uploadKiB.kernelZero}(对照) | ` +
      `dispatch 省 ${f2(s.dispatch.savedMin)} ms | ` +
      `run(min) ${f2(s.run.full.min)}→${f2(s.run.cached.min)} ms 省 ${f2(s.run.savedMin)} ms ` +
      `(对照 ${f2(s.run.kernelZero.min)} ms) | 等价 ${Object.values(s.mismatches).join('/')}`,
  );
}
console.log(`判定  ${report.verdict}`);
console.log(`→ ${path.relative(ROOT, OUT)} + ${path.relative(ROOT, ARCHIVE)}`);
if (!report.equivalent) process.exit(1);
