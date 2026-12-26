/**
 * 实际部署产物冒烟（最实际化构建的落地守卫）。
 *
 * 用静态 HTTP 托管 `dist-web`（`build:web` 的多文件产物，Pages / 静态托管真正用的那份），
 * 在**带 WebGPU 能力**的 Chromium 里打开：默认构建必须照常起来、恒走 WebGL、不出现
 * TSL stub 抛错。这正好覆盖「能力齐备时 auto 决策误选 WebGPU → stub 抛错 → 白屏」的回归。
 *
 * 用法：npm run build:web && node test/deploy-web-check.mjs
 *       MC_DEPLOY_DIR=dist 可改托管别的产物目录。
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.resolve(ROOT, process.env.MC_DEPLOY_DIR ?? 'dist-web');
const CHROME =
  process.env.CHROME_BIN ??
  ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p)) ??
  '/usr/local/bin/chromium';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
};

const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const p = path.join(DIR, rel === '/' ? 'index.html' : rel);
  if (!p.startsWith(DIR) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404);
    res.end('404');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream' });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-webgpu',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--window-size=1280,760',
    '--mute-audio',
  ],
});
const errs = [];
const failed = [];
let state = null;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text().slice(0, 200));
  });
  page.on('requestfailed', (r) => failed.push(`${r.url().slice(-60)} ${r.failure()?.errorText}`));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  try {
    await page.waitForFunction(() => window.__mc !== undefined, { timeout: 30000 });
  } catch {
    // 超时也继续取样，下面按 state 判定并打印诊断
  }
  state = await page.evaluate(() => ({
    mc: typeof window.__mc,
    title: document.title,
    canvas: !!document.querySelector('canvas'),
    hasGpu: !!navigator.gpu,
    backend: window.__mc?.engine?.backendKind ?? null,
    resolution: window.__mc?.engine?.rendererResolution ?? null,
  }));
} catch (e) {
  errs.push(`HARNESS:${String(e.message).slice(0, 200)}`);
} finally {
  await browser.close();
  srv.close();
}

const checks = [
  ['静态资源全部 200（无 404 / 请求失败）', failed.length === 0],
  ['页面初始化出 window.__mc（不是白屏）', state?.mc === 'object'],
  ['无页面脚本错误（尤其 TSL stub 抛错）', errs.length === 0],
  ['默认构建后端为 webgl', state?.backend === 'webgl'],
  ['浏览器确实带 WebGPU 能力（回归条件成立）', state?.hasGpu === true],
];
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
if (!checks.every(([, ok]) => ok)) {
  console.log(`DIAG  ${JSON.stringify({ state, errs: errs.slice(0, 5), failed: failed.slice(0, 5) })}`);
  process.exitCode = 1;
} else {
  console.log(`PASS  实际部署产物冒烟：${path.basename(DIR)} 在 WebGPU 能力浏览器下正常走 WebGL`);
}
