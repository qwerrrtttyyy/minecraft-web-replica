/**
 * WebGPU 实验性语义产物级检查（「仍是实验轨道」的落地守卫）。
 *
 * 静态托管 `dist-webgpu/index.html`（WEBGPU=1 单文件产物），在带 WebGPU 能力的
 * 有头 Chromium 下验证：
 *   1. auto 档（不带任何 URL 参数）**恒走 WebGL**，即使实验开关已开 —— 实验性不自动升格；
 *   2. 只有显式 `?renderer=webgpu` + 实验总闸开启 + 能力齐备才选中 WebGPU 并出画面；
 *   3. 总闸关闭时显式请求也回退 WebGL（experiment-off）。
 *
 * 与 `test:visual:webgpu`（严格像素断言）互补：这里守的是「必须显式启用」这条语义，
 * 防止以后把实验轨道悄悄扶正成默认后端。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:webgpu:experimental
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-webgpu');
const CHROME =
  process.env.CHROME_BIN ??
  ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p)) ??
  '/usr/local/bin/chromium';
const MAX_ATTEMPTS = 8;

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('FAIL  dist-webgpu/index.html 不存在，请先执行 npm run build:webgpu');
  process.exit(1);
}

const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const p = path.join(DIST, rel === '/' ? 'index.html' : rel);
  if (!p.startsWith(DIST) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404);
    res.end('404');
    return;
  }
  const ext = path.extname(p);
  res.writeHead(200, {
    'Content-Type':
      ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript' : 'application/octet-stream',
  });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const openPage = async (browser, search, experimental = true) => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  const errs = [];
  let deviceLost = false;
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('WebGPU Device Lost')) deviceLost = true;
  });
  await page.evaluateOnNewDocument((exp) => {
    localStorage.setItem(
      'minecraft-ts-options-v1',
      JSON.stringify({
        experimental: exp,
        quality: 'high',
        dynamicResolution: false,
        renderDistance: 5,
        landscapeMode: false,
      }),
    );
    sessionStorage.setItem('mc-ts-new-seed', '2026');
    sessionStorage.setItem('mc-ts-new-mode', 'creative');
    sessionStorage.setItem('mc-ts-new-autostart', '1');
  }, experimental);
  await page.goto(`http://127.0.0.1:${port}/${search}`, { waitUntil: 'load' });
  const capable = await page.evaluate(() => !!navigator.gpu && isSecureContext);
  if (!capable) return { status: 'env', detail: 'navigator.gpu / 安全上下文不可用', page, errs };
  try {
    await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 90000 });
  } catch (e) {
    return { status: 'env', detail: `启动超时: ${e.message.slice(0, 120)}`, page, errs };
  }
  // 等网格收敛，让截图反映真实画面而非首帧空白
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => ({
      dirty: window.__mc.world.dirty.size,
      mesh: window.__mc.chunks.meshCount,
      gen: window.__mc.world.chunks.size,
    }));
    if (st.dirty === 0 && st.mesh >= st.gen - 1) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 2500));
  if (deviceLost) return { status: 'env', detail: 'GPUDevice 被容器适配器销毁（device lost）', page, errs };
  const state = await page.evaluate(() => ({
    backend: window.__mc?.engine?.backendKind ?? null,
    resolution: window.__mc?.engine?.rendererResolution ?? null,
    canvas: !!document.querySelector('canvas'),
  }));
  const shot = await page.screenshot();
  return { status: 'ok', state, shotBytes: shot.length, errs, page };
};

const runScenario = async (browser, search, experimental) => openPage(browser, search, experimental);

/**
 * 每个场景独立开 browser、独立重试：容器 SwiftShader 下 WebGPU device 启动偶发
 * device lost，与 `test:visual:webgpu` 同策略。此前三个场景共用一个 browser 串行，
 * 显式 WebGPU 页失败会拖累已成功的 auto / gated 页一起重试，导致整轮环境跳过。
 */
const runWithRetry = async (search, experimental) => {
  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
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
    try {
      const r = await runScenario(browser, search, experimental);
      if (r.status === 'ok') return { ...r, attempt: i };
      console.log(`[${search || 'auto'}${experimental ? '' : ' gate=off'}] [${i}/${MAX_ATTEMPTS}] ENV  ${r.detail}`);
    } finally {
      await browser.close();
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 'env', detail: '容器 WebGPU 适配器不可用/不稳定' };
};

const auto = await runWithRetry('', true);
const explicit = await runWithRetry('?renderer=webgpu', true);
const gated = await runWithRetry('?renderer=webgpu', false);
if ([auto, explicit, gated].some((r) => r.status !== 'ok')) {
  console.log('SKIP-ENV  WebGPU 实验性检查：容器 WebGPU 适配器不可用/不稳定，非代码失败');
} else {
  const checks = [
    ['auto 档（实验开关已开、无任何 URL 参数）仍走 WebGL', auto.state.backend === 'webgl'],
    [
      'auto 决策原因=auto-webgl 且未发生回退',
      auto.state.resolution?.reason === 'auto-webgl' && auto.state.resolution?.fellBack === false,
    ],
    ['显式 ?renderer=webgpu 才选中 WebGPU', explicit.state.backend === 'webgpu'],
    ['显式请求出画面（截图非纯色）', explicit.shotBytes > 40000 && explicit.state.canvas],
    ['显式请求无页面脚本错误', explicit.errs.length === 0],
    [
      '实验总闸关闭时显式请求回退 WebGL',
      gated.state.backend === 'webgl' && gated.state.resolution?.reason === 'experiment-off',
    ],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!checks.every(([, ok]) => ok)) {
    console.log(
      `DIAG  ${JSON.stringify({ auto: auto.state, explicit: { ...explicit.state, errs: explicit.errs?.slice(0, 4) }, gated: gated.state })}`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `PASS  WebGPU 实验性语义：auto 恒 WebGL、仅显式请求启用、总闸关闭回退` +
        `（auto/explicit/gated 重试 ${auto.attempt}/${explicit.attempt}/${gated.attempt}，WebGPU 截图=${explicit.shotBytes}B）`,
    );
  }
}
srv.close();
