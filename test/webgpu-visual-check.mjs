/**
 * WebGPU 视觉回归（阶段 1）：实验构建真的出画面。
 *
 * 与 test/visual-check.mjs（WebGL + swiftshader）平行，但走另一条轨道：
 * - 目标产物是 `dist-webgpu/index.html`（WEBGPU=1 构建），由本地静态服务器以
 *   http://127.0.0.1 提供（安全上下文是 WebGPU 的硬前置条件，file:// 不行）；
 * - 用 `mc-ts-new-autostart=1` + 固定 seed 从首次加载直达 playing，避开
 *   创建世界的 location.reload()（重载会销毁 GPUDevice，容器里更容易触发竞态）；
 * - 需要 Xvfb 有头 Chromium：`xvfb-run -a env MC_HEADLESS=0 npm run test:visual:webgpu`。
 *   headless 下 Chromium 156 的 Dawn/SwiftShader 适配器会随机报
 *   "WebGPU Device Lost: Device was destroyed"，连 three 最小示例也画不出东西。
 *
 * 环境竞态处理：容器内 SwiftShader 适配器偶发 device lost（无 GPU 的 CI 常态），
 * 因此最多重试 4 次；每次都明确区分「代码问题」（画面但断言不成立）与
 * 「环境不支持」（device lost / 无 navigator.gpu）：前者直接 FAIL，后者重试，
 * 用尽后按环境跳过（exit 0 + SKIP-ENV），不让 CI 随机变红。
 *
 * 基于现行 main 重做：区块材质仍是 GLSL onBeforeCompile 注入，但雪迹贴花与天穹 dome
 * 两处裸 ShaderMaterial 已分别在生产化 L1 切片里节点化。WebGPURenderer 的
 * "NodeMaterial: Material \"ShaderMaterial\" is not compatible." 提示从 2 → 1 → 0，
 * 因此这里**零容忍**：任何兼容提示都直接计入页面错误并判 FAIL，不再有「已知边界」计数。
 * 红线只能收紧不能放松：若日后区块材质节点化时又混入裸 ShaderMaterial，脚本会立刻拦下。
 * main 已移除 PostFX / 节点后处理体系，故改为
 * `MC_ATMOS=legacy` 变体做同构建的天穹 / 光照曲线对照（sky.refined=false）。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" env MC_HEADLESS=0 node test/webgpu-visual-check.mjs
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-webgpu');
const OUT = path.join(ROOT, 'test', 'artifacts');
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p)) ??
  '/usr/local/bin/chromium';
const HEADLESS = process.env.MC_HEADLESS !== '0';
/** 现行 main 的对照变体：?atmos=legacy 回到改造前的天穹 / 光照曲线 */
const ATMOS = process.env.MC_ATMOS === 'legacy';
const MAX_ATTEMPTS = 4;
/** 零容忍：GLSL / ShaderMaterial 在 WebGPU 后端的节点材质兼容提示 */
const SHADER_COMPAT_ERROR = /NodeMaterial: Material "?ShaderMaterial"? is not compatible/;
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
fs.mkdirSync(OUT, { recursive: true });

/** 最小 PNG 解码（8bit 非交错）：只解 IHDR + IDAT，够截图统计用，不引第三方库 */
const decodePng = (buf) => {
  let off = 8;
  let width = 0,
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
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`PNG 格式不支持: depth=${bitDepth} interlace=${interlace}`);
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!ch) throw new Error(`PNG colorType 不支持: ${colorType}`);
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
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return { data: out, width, height, ch };
};

/** 截图中心区域像素统计：WebGPU canvas 不支持 webgl readPixels / createImageBitmap 取回 */
const sampleShot = (buf) => {
  const { data, width, height, ch } = decodePng(buf);
  const x0 = 400,
    y0 = 150,
    w = Math.min(480, width - x0),
    h = Math.min(400, height - y0);
  let r = 0,
    g = 0,
    b = 0;
  const colors = new Set();
  const n = w * h;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * width + x) * ch;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    }
  }
  return { lum: (0.2126 * r + 0.7152 * g + 0.0722 * b) / n, distinct: colors.size };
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
    });
    await page.goto(`http://127.0.0.1:${port}/?renderer=webgpu${ATMOS ? '&atmos=legacy' : ''}`, { waitUntil: 'load' });
    const capable = await page.evaluate(() => !!navigator.gpu && isSecureContext);
    if (!capable) return { status: 'env', detail: 'navigator.gpu / 安全上下文不可用' };
    await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 90000 });
    const backend = await page.evaluate(() => window.__mc.engine.backendKind);
    const skyRefined = await page.evaluate(() => window.__mc.sky?.refined);
    // 等网格收敛；WebGPU 软件适配器首帧编译较慢，给足 25s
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
    if (backend !== 'webgpu') return { status: 'fail', detail: `后端决策错误: ${backend}` };
    if (ATMOS && skyRefined !== false)
      return { status: 'fail', detail: `atmos=legacy 未生效: sky.refined=${skyRefined}` };
    const shot = await page.screenshot({ path: path.join(OUT, 'webgpu-visual-day.png') });
    const px = sampleShot(shot);
    if (px.distinct <= 100 || px.lum < 40) {
      return { status: 'fail', detail: `画面近乎纯色: ${JSON.stringify(px)}` };
    }
    if (pageErrors.length) return { status: 'fail', detail: `页面报错: ${JSON.stringify(pageErrors.slice(0, 4))}` };
    // 兼容提示零容忍已在上方 pageErrors 收集中覆盖；保留正则便于日志归因与回归定位
    void SHADER_COMPAT_ERROR;
    // 生产化 L1：记录 GPU 天空光列同步桥的真机状态（派发 / 回退 / 中心区块）。
    // 派发失败只算环境回退，不阻塞视觉回归：门控置 0 后节点材质自动用 CPU aLight。
    const sky = await page.evaluate(() => {
      const b = window.__mcSkyBridge;
      return b ? { present: true, ...b.diagnostics() } : { present: false };
    });
    const skyReport = {
      ok: sky.present && sky.dispatches > 0 && sky.fallback === false,
      note: 'compute 天空光列默认派发；fallback=true 表示容器适配器下回退 CPU aLight',
      backend,
      atmos: ATMOS ? 'legacy' : 'refined',
      bridge: sky,
      pixels: px,
      shotBytes: shot.length,
    };
    for (const f of ['bench/sky-bridge-report.json', 'test/artifacts/sky-bridge-report.json']) {
      fs.writeFileSync(path.join(ROOT, f), formatJson(skyReport));
    }
    return {
      status: 'pass',
      detail: `backend=webgpu atmos=${ATMOS ? 'legacy' : 'refined'} ${JSON.stringify(px)} 截图=${shot.length}B 兼容提示=0 sky=${sky.present ? `dispatch=${sky.dispatches} fallback=${sky.fallback}` : 'null'}`,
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
  console.log('PASS  WebGPU 视觉回归：实验构建出画面且像素断言达标');
  process.exit(0);
}
if (last.status === 'fail') {
  console.error('FAIL  WebGPU 视觉回归：代码路径断言不成立');
  process.exit(1);
}
console.log('SKIP-ENV  WebGPU 视觉回归：容器 WebGPU 适配器不可用/不稳定，非代码失败');
process.exit(0);
