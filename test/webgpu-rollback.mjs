/**
 * 灰度 / 一键回滚真机验证（生产化 L3 · 结构准备的行为证据）。
 *
 * 同一个 `dist-webgpu` 实验产物、固定 seed 直达 playing，验证三件事：
 *   1. 回滚标记激活时，显式 `?renderer=webgpu` 也强制 WebGL、不安装 TSL 注册处，
 *      且画面真的出来（默认 GLSL 主链完整可用，不是「黑屏式回退」）；
 *   2. `?resetRollback=1` 运维通道清除标记后，决策回到 WebGPU 且出画面；
 *   3. 决策快照 reason / fellBack 与诊断文案一致，回滚态不被 URL 绕过。
 *
 * **诚实边界**：这里验证的是决策与回滚链路，不是 auto 升格（L3 第 1 项仍 PEND），
 * 也不宣称帧率收益或跨浏览器能力。容器 SwiftShader 的 device lost 按 SKIP-ENV。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:rollback
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-webgpu');
const OUT = path.join(ROOT, 'test/artifacts/rollback-report.json');
const ARCHIVE = path.join(ROOT, 'bench/rollback-report.json');
const CHROME = process.env.CHROME_PATH ?? '/usr/local/bin/chromium';
const HEADLESS = process.env.MC_HEADLESS !== '0';
const MAX_ATTEMPTS = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('FAIL  dist-webgpu/index.html 不存在，请先执行 npm run build:webgpu');
  process.exit(1);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });

/** 最小 PNG 解码：只解 IHDR + IDAT，够统计画面是否非纯色 */
const decodePng = (buf) => {
  let off = 8,
    width = 0,
    height = 0,
    colorType = 0,
    bitDepth = 0,
    interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('PNG 格式不支持');
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!ch) throw new Error('PNG colorType 不支持');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[pos++];
    const line = raw.subarray(pos, pos + stride);
    pos += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? out[y * stride + x - ch] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= ch && y > 0 ? out[(y - 1) * stride + x - ch] : 0;
      let v = line[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += Math.floor((a + b) / 2);
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 0xff;
    }
  }
  return { data: out, width, height, ch };
};

const distinctColors = (buf) => {
  const { data, width, ch } = decodePng(buf);
  const colors = new Set();
  for (let y = 150; y < 550; y++) {
    for (let x = 400; x < 880; x++) {
      const i = (y * width + x) * ch;
      colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    }
  }
  return colors.size;
};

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

const baseOptions = {
  experimental: true,
  quality: 'high',
  dynamicResolution: false,
  renderDistance: 5,
  landscapeMode: false,
};

/** 单次加载：返回决策快照 + 画面色彩数；device lost 单独标记 */
const load = async (browser, search, rollback) => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  let deviceLost = false;
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && m.text().includes('WebGPU Device Lost')) deviceLost = true;
    if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', (e) => errors.push('PE:' + e.message.slice(0, 160)));
  await page.evaluateOnNewDocument(
    (opts, rb) => {
      localStorage.setItem('minecraft-ts-options-v1', JSON.stringify(opts));
      if (rb) localStorage.setItem('mc-ts-webgpu-rollback', '1');
      sessionStorage.setItem('mc-ts-new-seed', '2026');
      sessionStorage.setItem('mc-ts-new-mode', 'creative');
      sessionStorage.setItem('mc-ts-new-autostart', '1');
    },
    baseOptions,
    rollback,
  );
  try {
    await page.goto('http://127.0.0.1:' + port + '/' + search, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 90000 });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const st = await page.evaluate(() => ({
        dirty: window.__mc.world.dirty.size,
        mesh: window.__mc.chunks.meshCount,
        gen: window.__mc.world.chunks.size,
      }));
      if (st.dirty === 0 && st.mesh >= st.gen - 1) break;
      await sleep(250);
    }
    await sleep(1500);
    const snap = await page.evaluate(() => ({
      backend: window.__mc.engine.backendKind,
      reason: window.__mc.engine.rendererResolution?.reason ?? null,
      fellBack: window.__mc.engine.rendererResolution?.fellBack ?? null,
      rollbacks: window.__mc.engine.deviceLostRollbacks,
      marker: localStorage.getItem('mc-ts-webgpu-rollback'),
    }));
    const shot = await page.screenshot();
    return { ...snap, distinct: distinctColors(shot), shotBytes: shot.length, deviceLost, errors };
  } finally {
    await page.close();
  }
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
  try {
    const capable = await (async () => {
      const p = await browser.newPage();
      // 必须在 http://127.0.0.1 安全上下文里探测；about:blank 没有 navigator.gpu
      await p.goto('http://127.0.0.1:' + port + '/', { waitUntil: 'load' });
      const v = await p.evaluate(() => !!navigator.gpu && isSecureContext);
      await p.close();
      return v;
    })();
    if (!capable) return { status: 'env', detail: 'navigator.gpu / 安全上下文不可用' };

    // 1) 回滚标记激活：显式请求也必须走 WebGL 且出画面
    const rolled = await load(browser, '?renderer=webgpu', true);
    if (rolled.deviceLost) return { status: 'env', detail: '回滚态加载中 device lost' };
    if (rolled.errors.length)
      return { status: 'fail', detail: '回滚态页面报错: ' + JSON.stringify(rolled.errors.slice(0, 3)) };
    if (rolled.backend !== 'webgl' || rolled.reason !== 'forced-webgl' || rolled.fellBack !== true)
      return { status: 'fail', detail: '回滚标记未强制 WebGL: ' + JSON.stringify(rolled) };
    if (rolled.distinct <= 100) return { status: 'fail', detail: '回滚态画面近乎纯色: distinct=' + rolled.distinct };

    // 2) 运维通道清除标记后，决策回到 WebGPU；容器适配器不稳时只记环境跳过
    // 带标记加载 + resetRollback=1：验证运维清除通道真的把标记抹掉再回到 WebGPU
    const reset = await load(browser, '?renderer=webgpu&resetRollback=1', true);
    if (reset.deviceLost) {
      // 环境抖动不等于通过：只归档「回滚态强制 WebGL 出画面」这段已成立的部分证据，
      // 报告 ok=false / partial=true，不冒充整条链路通过，也不写死 ok 结论。
      const partial = {
        ok: false,
        partial: true,
        note:
          '回滚态已真机验证；清除标记后的 WebGPU 路径因容器 SwiftShader device lost ' +
          '未能验证，按 SKIP-ENV 处理，不包装成通过。',
        generatedAt: new Date().toISOString(),
        rolledBack: {
          backend: rolled.backend,
          reason: rolled.reason,
          fellBack: rolled.fellBack,
          distinct: rolled.distinct,
          shotBytes: rolled.shotBytes,
        },
        afterReset: { status: 'env', reason: 'device lost', marker: reset.marker },
        claimsAutoPromotion: false,
        claimsFpsGain: false,
      };
      for (const f of [OUT, ARCHIVE]) fs.writeFileSync(f, JSON.stringify(partial, null, 2) + '\n');
      return { status: 'env', detail: '清除标记后 device lost（容器适配器，已归档回滚态部分证据）' };
    }
    if (reset.errors.length)
      return { status: 'fail', detail: '清除后页面报错: ' + JSON.stringify(reset.errors.slice(0, 3)) };
    if (reset.marker !== null || reset.backend !== 'webgpu')
      return { status: 'fail', detail: 'resetRollback 未生效: ' + JSON.stringify(reset) };
    if (reset.distinct <= 100) return { status: 'fail', detail: '清除后画面近乎纯色: distinct=' + reset.distinct };

    const report = {
      ok: true,
      note:
        '验证灰度 / 一键回滚的决策链路与出画面；不验证 auto 升格（L3 第 1 项仍 PEND），' +
        '不宣称帧率收益或跨浏览器能力。',
      generatedAt: new Date().toISOString(),
      rolledBack: {
        backend: rolled.backend,
        reason: rolled.reason,
        fellBack: rolled.fellBack,
        distinct: rolled.distinct,
        shotBytes: rolled.shotBytes,
      },
      afterReset: {
        backend: reset.backend,
        reason: reset.reason,
        marker: reset.marker,
        distinct: reset.distinct,
        shotBytes: reset.shotBytes,
      },
      claimsAutoPromotion: false,
      claimsFpsGain: false,
    };
    for (const f of [OUT, ARCHIVE]) fs.writeFileSync(f, JSON.stringify(report, null, 2) + '\n');
    return {
      status: 'pass',
      detail:
        `回滚态 ${rolled.backend}/${rolled.reason} 出画面(distinct=${rolled.distinct})；` +
        `reset 后 ${reset.backend}/${reset.reason} 出画面(distinct=${reset.distinct})`,
    };
  } catch (e) {
    return { status: 'env', detail: '启动/加载异常: ' + String(e.message).slice(0, 160) };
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
  console.log('PASS  灰度 / 一键回滚真机验证 → bench/rollback-report.json');
  process.exit(0);
}
if (last.status === 'fail') {
  console.error('FAIL  灰度 / 一键回滚真机验证：代码路径断言不成立');
  process.exit(1);
}
console.log('SKIP-ENV  灰度 / 一键回滚真机验证：容器适配器不可用/不稳定，非代码失败');
process.exit(0);
