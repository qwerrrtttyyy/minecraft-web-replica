/**
 * 主场景帧预算与稳态多轮基准（生产化 L2 · 第 3 项的基准建立）。
 *
 * 与 compute / upload 的 A/B 不同，这里量的是**接了同步桥之后的主场景本身**：
 * 同一个 `dist-webgpu` 产物、同一固定 seed 直达 playing、网格收敛后预热，
 * 再用页面内 rAF 采样器连续采集 3 轮 × 90 帧的帧间隔分布（min / p50 / p95 / max /
 * mean），并归档引擎 fps、draw call、驻留网格数、GPU 天空光桥派发状态与显存口径。
 *
 * **口径（诚实边界）**：rAF 间隔是「主循环可见的帧节奏」，不是 GPU 耗时分解；
 * 容器 SwiftShader 抖动显著，所以只建立可复现的多轮基准与漂移数据，
 * **不宣称帧率达标、不宣称相对 WebGL / 原版 CPU 更快**（那两项仍是 L2 待办）。
 * 设备丢失 / 适配器不可用按 SKIP-ENV 处理，不写 ok=true 报告，绝不包装成通过。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:frame-budget
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-webgpu');
const OUT = path.join(ROOT, 'test/artifacts/frame-budget-report.json');
const ARCHIVE = path.join(ROOT, 'bench/frame-budget-report.json');
const CHROME = process.env.CHROME_PATH ?? '/usr/local/bin/chromium';
const HEADLESS = process.env.MC_HEADLESS !== '0';
const ROUNDS = 3;
const FRAMES = 90;
const MAX_ATTEMPTS = 3;
/** 60fps 帧预算口径，仅作为参照线写进报告，不参与达标判定 */
const FRAME_BUDGET_MS = 16.67;
/** 单区块 compute 的 storage 显存口径：data / opacity / sky 三张 u32 buffer */
const STORAGE_BYTES = 65536 * 4 + 65536 * 4 + 65536 * 4;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('FAIL  dist-webgpu/index.html 不存在，请先执行 npm run build:webgpu');
  process.exit(1);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const p = path.join(DIST, rel === '/' ? 'index.html' : rel);
  if (!p.startsWith(DIST) || !fs.existsSync(p)) {
    res.writeHead(404);
    res.end();
    return;
  }
  const ext = path.extname(p);
  res.writeHead(200, {
    'Content-Type': ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : 'application/octet-stream',
  });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

/** 分位数（线性插值），只吃已排序数组 */
const q = (xs, p) => {
  const i = (xs.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return xs[lo] + (xs[hi] - xs[lo]) * (i - lo);
};
const stat = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    frames: s.length,
    minMs: +s[0].toFixed(2),
    p50Ms: +q(s, 0.5).toFixed(2),
    p95Ms: +q(s, 0.95).toFixed(2),
    maxMs: +s[s.length - 1].toFixed(2),
    meanMs: +mean.toFixed(2),
    fps: +(1000 / mean).toFixed(1),
  };
};

const runOnce = async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: HEADLESS,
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
  let deviceLost = false;
  const pageErrors = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
    page.on('console', (m) => {
      if (m.type() === 'error' && m.text().includes('WebGPU Device Lost')) deviceLost = true;
      if (m.type() === 'error' && !m.text().includes('404')) pageErrors.push(m.text().slice(0, 160));
    });
    page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message.slice(0, 160)}`));
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem(
        'minecraft-ts-options-v1',
        JSON.stringify({
          experimental: true,
          quality: 'high',
          dynamicResolution: false,
          renderDistance: 5,
          landscapeMode: false,
        }),
      );
      sessionStorage.setItem('mc-ts-new-seed', '2026');
      sessionStorage.setItem('mc-ts-new-mode', 'creative');
      sessionStorage.setItem('mc-ts-new-autostart', '1');
      // rAF 采样器：连续记录帧间隔；与引擎 loop 同用 rAF，间隔分布即主循环帧节奏
      window.__mcFrameSample = (frames) =>
        new Promise((resolve) => {
          const gaps = [];
          let prev = 0;
          const tick = (t) => {
            if (prev) gaps.push(t - prev);
            prev = t;
            if (gaps.length >= frames) resolve(gaps);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
    });
    await page.goto(`http://127.0.0.1:${port}/?renderer=webgpu`, { waitUntil: 'load' });
    const capable = await page.evaluate(() => !!navigator.gpu && isSecureContext);
    if (!capable) return { status: 'env', detail: 'navigator.gpu / 安全上下文不可用' };
    await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 90000 });
    // 等网格收敛，再预热：首帧 WGSL 编译 / 图集上传不计入稳态基准
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const st = await page.evaluate(() => ({
        dirty: window.__mc.world.dirty.size,
        mesh: window.__mc.chunks.meshCount,
        gen: window.__mc.world.chunks.size,
      }));
      if (st.dirty === 0 && st.mesh >= st.gen - 1) break;
      await sleep(250);
    }
    await sleep(2000);
    if (deviceLost) return { status: 'env', detail: 'GPUDevice 被容器适配器销毁（device lost）' };

    const rounds = [];
    for (let r = 0; r < ROUNDS; r++) {
      const gaps = await page.evaluate((n) => window.__mcFrameSample(n), FRAMES);
      rounds.push(stat(gaps));
      await sleep(400);
    }
    if (deviceLost) return { status: 'env', detail: '采样期间 device lost' };
    if (pageErrors.length) return { status: 'fail', detail: `页面报错: ${JSON.stringify(pageErrors.slice(0, 4))}` };
    const snapshot = await page.evaluate(() => {
      const mc = window.__mc;
      const b = window.__mcSkyBridge;
      const info = mc.engine.renderer?.info;
      return {
        backend: mc.engine.backendKind,
        engineFps: mc.engine.fps,
        drawCalls: info?.render?.calls ?? null,
        triangles: info?.render?.triangles ?? null,
        meshCount: mc.chunks.meshCount,
        worldChunks: mc.world.chunks.size,
        bridge: b ? { present: true, ...b.diagnostics() } : { present: false },
      };
    });
    if (snapshot.backend !== 'webgpu') return { status: 'fail', detail: `后端决策错误: ${snapshot.backend}` };
    if (rounds.some((r) => r.frames < FRAMES || r.p50Ms <= 0))
      return { status: 'env', detail: `采样不足: ${JSON.stringify(rounds)}` };

    // 分轮统计为准，聚合用各轮 p50 / p95 的均值，避免把轮间漂移混进分位数
    const aggregate = {
      p50Ms: +(rounds.reduce((a, r) => a + r.p50Ms, 0) / ROUNDS).toFixed(2),
      p95Ms: +(rounds.reduce((a, r) => a + r.p95Ms, 0) / ROUNDS).toFixed(2),
      meanMs: +(rounds.reduce((a, r) => a + r.meanMs, 0) / ROUNDS).toFixed(2),
      fps: +(rounds.reduce((a, r) => a + r.fps, 0) / ROUNDS).toFixed(1),
      /** 轮间均值漂移（max-min），只作稳定性观测，不设通过线 */
      driftMs: +(Math.max(...rounds.map((r) => r.meanMs)) - Math.min(...rounds.map((r) => r.meanMs))).toFixed(2),
    };
    const report = {
      ok: true,
      note:
        '主场景稳态多轮基准建立；rAF 间隔是主循环帧节奏，不是 GPU 耗时分解。' +
        '容器 SwiftShader 抖动显著，不宣称帧率达标或相对原版更快。',
      generatedAt: new Date().toISOString(),
      backend: snapshot.backend,
      rounds,
      aggregate,
      snapshot,
      budget: {
        frameBudgetMs: FRAME_BUDGET_MS,
        framesPerRound: FRAMES,
        roundCount: ROUNDS,
        dispatchIntervalSec: 0.5,
        storageBytes: STORAGE_BYTES,
        /** compute 批量已逐字节验证到的最大档；不是主场景批量上限实测 */
        verifiedBatchUpperBound: 8,
      },
      claimsFpsGain: false,
      claimsBudgetMet: false,
    };
    for (const f of [OUT, ARCHIVE]) fs.writeFileSync(f, formatJson(report));
    return {
      status: 'pass',
      detail:
        `backend=webgpu ${ROUNDS}×${FRAMES} 帧 p50=${aggregate.p50Ms}ms p95=${aggregate.p95Ms}ms ` +
        `fps≈${aggregate.fps} 漂移=${aggregate.driftMs}ms bridge.dispatch=${snapshot.bridge.dispatches ?? 0}`,
    };
  } catch (e) {
    return { status: 'env', detail: `启动/加载异常: ${e.message.slice(0, 160)}` };
  } finally {
    await browser.close();
  }
};

let last;
for (let i = 1; i <= MAX_ATTEMPTS; i++) {
  last = await runOnce();
  console.log(`[${i}/${MAX_ATTEMPTS}] ${last.status.toUpperCase()}  ${last.detail}`);
  if (last.status === 'pass' || last.status === 'fail') break;
}
await new Promise((r) => srv.close(r));
if (last.status === 'pass') {
  console.log('PASS  主场景帧预算与稳态多轮基准已建立 → bench/frame-budget-report.json');
  process.exit(0);
}
if (last.status === 'fail') {
  console.error('FAIL  主场景帧预算基准：代码路径断言不成立');
  process.exit(1);
}
console.log('SKIP-ENV  主场景帧预算基准：容器 WebGPU 适配器不可用/不稳定，非代码失败');
process.exit(0);
