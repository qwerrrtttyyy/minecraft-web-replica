/**
 * 「本色工程」画质 A/B 基准（无头 Chromium + 软件 WebGL）。
 *
 * 用途：为本工程的「拆除后处理 / 统一最高画质」提供不劣化对照。
 *  - 画面指纹：固定种子 2026、创造模式，画面唯一全分辨率直出（P2 起无画质档位 / 动态分辨率 / 后处理），
 *    在昼 / 黄昏 / 夜三个固定时段抓帧，记录 16×16 网格平均亮度与整帧均值（双帧平均抗漂移），
 *    另存整帧 SHA256 供人工核对。
 *  - 帧耗基线：?bench=1 的 35 秒固定场景（warmup/idle/walk/look），取 phases p95。
 *
 * 用法：
 *   node test/quality-baseline.mjs [--save [out.json]]  采集当前实现（默认写 quality-current.json；可指定归档路径）
 *   node test/quality-baseline.mjs --compare <baseline.json> [--tolerance 1.5]
 *                                                       用 quality-current.json 与归档基准对比：网格亮度超容差 /
 *                                                       p95 变慢即报差异
 *
 * 退出码：--compare 时发现超容差差异返回 1，否则 0。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'test', 'artifacts');
/** 当前采集值：每次 --save 写入；--compare 以此为“当前” */
const CURRENT_OUT = path.join(OUT_DIR, 'quality-current.json');
/** 归档基准：--save <path> 显式保存，供长期对照 */
const DEFAULT_OUT = CURRENT_OUT;
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  ) ??
  '/usr/local/bin/chromium';
const DIST_URL = process.env.MC_URL ?? `file://${path.join(ROOT, 'dist', 'index.html')}`;
const SEED = 2026;

const GRID = 16;
const FRAMES = [
  { name: 'day', dayTime: 0.32 },
  { name: 'dusk', dayTime: 0.74 },
  { name: 'night', dayTime: 0.9 },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

/** 与 visual-check.mjs 保持同一套渲染后端开关 */
const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_BASE = ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'];
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? [...GL_BASE, '--use-gl=desktop']
    : [...GL_BASE, '--use-gl=angle', '--use-angle=swiftshader'];

const launchBrowser = () =>
  puppeteer.launch({
    executablePath: CHROME,
    headless: HEADLESS,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      ...GL_ARGS,
      '--allow-file-access-from-files',
      '--window-size=1280,760',
      '--mute-audio',
    ],
  });

/** 固定基准环境：唯一全分辨率直出 + 关后处理（P2 工程目标态） */
const seedOptions = () => ({
  localStorage: {
    clear: true,
    set: {
      'minecraft-ts-options-v1': JSON.stringify({
        renderDistance: 5,
        landscapeMode: false,
      }),
    },
  },
  sessionStorage: {
    'mc-ts-new-seed': String(SEED),
    'mc-ts-new-mode': 'creative',
  },
});

/** 读整帧像素，返回网格平均亮度 + 整帧均值 + 哈希 */
const readFrame = async (page) => {
  const buf = await page.evaluate(
    ({ grid }) =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const canvas = document.querySelector('canvas');
            const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
            const w = canvas.width;
            const h = canvas.height;
            const px = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
            //  WebGL 原点在左下，翻转后按屏幕坐标统计（只影响方位，不影响亮度分布）
            const cells = new Float64Array(grid * grid);
            const counts = new Float64Array(grid * grid);
            let sum = 0;
            for (let y = 0; y < h; y++) {
              const sy = h - 1 - y;
              const gy = Math.min(grid - 1, Math.floor((sy / h) * grid));
              for (let x = 0; x < w; x++) {
                const gx = Math.min(grid - 1, Math.floor((x / w) * grid));
                const i = (y * w + x) * 4;
                const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
                const g = gy * grid + gx;
                cells[g] += lum;
                counts[g] += 1;
                sum += lum;
              }
            }
            const gridLum = Array.from(cells, (v, i) => v / counts[i]);
            resolve({ w, h, gridLum, meanLum: sum / (w * h), raw: Array.from(px) });
          });
        });
      }),
    { grid: GRID },
  );
  return buf;
};

const sha256 = (arr) => crypto.createHash('sha256').update(Uint8Array.from(arr)).digest('hex');

async function captureFrames(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.evaluateOnNewDocument(
    ({ opts }) => {
      localStorage.clear();
      localStorage.setItem('minecraft-ts-options-v1', opts.localStorage.set['minecraft-ts-options-v1']);
      for (const [k, v] of Object.entries(opts.sessionStorage)) sessionStorage.setItem(k, v);
    },
    { opts: seedOptions() },
  );
  await page.goto(DIST_URL, { waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 30000 });
  await page.click('.mode-btn[data-mode="creative"]');
  await page.click('.title-buttons .mc-btn');
  await page.waitForFunction(() => window.__mc?.engine?.fps > 0, { timeout: 60000 });

  // 冻结昼夜推进，避免采样期间天色漂移
  await page.evaluate(() => {
    window.__mc.sky.dayLength = 1_000_000;
  });
  await sleep(1500);

  const frames = [];
  for (const f of FRAMES) {
    await page.evaluate((t) => {
      window.__mc.sky.dayTime = t;
    }, f.dayTime);
    await sleep(1200); // 等光照/雾/水面过渡稳定
    const a = await readFrame(page);
    const b = await readFrame(page);
    const gridLum = a.gridLum.map((v, i) => (v + b.gridLum[i]) / 2);
    const meanLum = (a.meanLum + b.meanLum) / 2;
    frames.push({
      name: f.name,
      dayTime: f.dayTime,
      width: a.w,
      height: a.h,
      meanLum: Number(meanLum.toFixed(3)),
      gridLum: gridLum.map((v) => Number(v.toFixed(2))),
      sha256: sha256(a.raw),
    });
    console.log(`帧 ${f.name}（dayTime=${f.dayTime}）meanLum=${meanLum.toFixed(2)}`);
  }
  if (errors.length) console.warn('页面错误：', errors.slice(0, 5));
  await page.close();
  return frames;
}

async function captureBench(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.evaluateOnNewDocument(
    ({ opts }) => {
      localStorage.clear();
      localStorage.setItem('minecraft-ts-options-v1', opts.localStorage.set['minecraft-ts-options-v1']);
      for (const [k, v] of Object.entries(opts.sessionStorage)) sessionStorage.setItem(k, v);
    },
    { opts: seedOptions() },
  );
  const url = new URL(DIST_URL);
  url.searchParams.set('bench', '1');
  url.searchParams.set('seed', String(SEED));
  await page.goto(url.toString(), { waitUntil: 'load' });
  await page.waitForFunction('window.__mcBench !== undefined', { timeout: 30000 });
  // 35s 采样（warmup5 + idle5 + walk20 + look5）：result() 未结束时也返回（空样本），
  // 须等最后的 look 阶段攒够帧再补 2s 收尾，避免采到半截数据。
  await page.waitForFunction('window.__mcBench.result()?.phases?.look?.count >= 10', {
    timeout: 90000,
    polling: 1000,
  });
  await sleep(2000);
  const result = await page.evaluate(() => window.__mcBench.result());
  if (errors.length) console.warn('bench 页面错误：', errors.slice(0, 5));
  await page.close();
  return result;
}

function summarizeBench(bench) {
  if (!bench) return null;
  const out = {
    version: bench.version,
    seed: bench.seed,
    pixelRatio: bench.pixelRatio,
    basePixelRatio: bench.basePixelRatio,
    qualityScale: bench.qualityScale,
    devicePixelRatio: bench.devicePixelRatio,
    phases: {},
  };
  for (const [k, v] of Object.entries(bench.phases ?? {})) {
    out.phases[k] = {
      mean: v.mean ?? null,
      p50: v.p50 ?? null,
      p95: v.p95 ?? null,
      max: v.max ?? null,
      over33: v.over33 ?? null,
      over50: v.over50 ?? null,
      count: v.count ?? null,
    };
  }
  return out;
}

async function save(argv) {
  const outIdx = argv.indexOf('--save');
  const outPath =
    outIdx >= 0 && argv[outIdx + 1] && !argv[outIdx + 1].startsWith('--')
      ? path.resolve(argv[outIdx + 1])
      : DEFAULT_OUT;
  const browser = await launchBrowser();
  let ua = '';
  try {
    const probe = await browser.newPage();
    ua = await probe.evaluate(() => navigator.userAgent);
    await probe.close();
    const frames = await captureFrames(browser);
    const benchRaw = await captureBench(browser);
    const data = {
      capturedAt: new Date().toISOString(),
      seed: SEED,
      config: seedOptions().localStorage.set['minecraft-ts-options-v1'],
      env: { chrome: CHROME, gl: process.env.MC_GL ?? 'swiftshader', ua },
      frames,
      bench: summarizeBench(benchRaw),
    };
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2));
    console.log(`基准已写入 ${outPath}`);
    console.log('p95:', Object.fromEntries(Object.entries(data.bench?.phases ?? {}).map(([k, v]) => [k, v.p95])));
  } finally {
    await browser.close();
  }
}

function compare(argv) {
  const refIdx = argv.indexOf('--compare');
  if (refIdx < 0 || !argv[refIdx + 1]) {
    console.error('用法：--compare <baseline.json> [--tolerance 1.5]');
    process.exit(2);
  }
  const tolIdx = argv.indexOf('--tolerance');
  const tolerance = tolIdx >= 0 ? Number(argv[tolIdx + 1]) : 1.5;
  const ref = JSON.parse(fs.readFileSync(path.resolve(argv[refIdx + 1]), 'utf8'));
  const cur = JSON.parse(fs.readFileSync(CURRENT_OUT, 'utf8'));
  let bad = 0;
  console.log(`对比基准：${argv[refIdx + 1]}（容差 ±${tolerance} 亮度）`);
  console.log(`当前采集：${CURRENT_OUT}`);
  for (const rf of ref.frames) {
    const cf = cur.frames.find((f) => f.name === rf.name);
    if (!cf) {
      console.log(`缺少帧 ${rf.name}`);
      bad++;
      continue;
    }
    let maxD = 0;
    let big = 0;
    for (let i = 0; i < rf.gridLum.length; i++) {
      const d = Math.abs(cf.gridLum[i] - rf.gridLum[i]);
      if (d > maxD) maxD = d;
      if (d > tolerance) big++;
    }
    const status = big === 0 ? 'OK' : `差异 ${big} 格（maxΔ=${maxD.toFixed(2)}）`;
    console.log(`帧 ${rf.name}：${status}`);
    if (big > 0) bad++;
  }
  const rb = ref.bench?.phases ?? {};
  const cb = cur.bench?.phases ?? {};
  for (const k of Object.keys(rb)) {
    const r = rb[k]?.p95;
    const c = cb[k]?.p95;
    if (typeof r === 'number' && typeof c === 'number') {
      const pct = ((c - r) / r) * 100;
      const status = pct > 5 ? `变慢 ${pct.toFixed(1)}%` : pct < -5 ? `变快 ${(-pct).toFixed(1)}%` : '持平';
      console.log(`p95 ${k}：${r} → ${c} ms（${status}）`);
      if (pct > 5) bad++;
    }
  }
  console.log(bad === 0 ? '结论：与基准一致，无劣化。' : `结论：${bad} 项超出阈值，需人工核对。`);
  process.exit(bad === 0 ? 0 : 1);
}

const argv = process.argv.slice(2);
if (argv.includes('--compare')) compare(argv);
else await save(argv);
