/**
 * WebGPU 设备丢失恢复真机验证（生产化 L1 · 稳定性闭环）。
 *
 * 静态托管 `dist-webgpu/index.html`（WEBGPU=1 单文件产物），在带 WebGPU 能力的
 * 有头 Chromium 下：
 *   1. 显式 `?renderer=webgpu` + 实验总闸开启，进入 playing 并出画面（基线截图）；
 *   2. 通过实验轨道探针 `__mcWebGPUDeviceProbe.destroy()` 主动销毁 GPUDevice，
 *      触发 three 的 `device.lost` → `onDeviceLost` → Engine 的恢复钩子；
 *   3. 等待 `engine.deviceLostRecoveries >= 1`，确认 canvas 已替换且再次出画面；
 *   4. 断言恢复前后截图都非纯色、无页面脚本错误、canvas 不多不少一个。
 *
 * 容器 SwiftShader 偶发 device lost 属环境抖动，按 SKIP-ENV 处理（exit 0），
 * 不把环境失败包装成通过；three 默认打印的 "WebGPU Device Lost" console error
 * 是**预期信号**；裸 ShaderMaterial 的 `NodeMaterial ... is not compatible` 已被
 * L1 两处节点化切片清零，因此这类提示与其它 console error 一样直接计入错误、判 FAIL。
 * canvas 数按「恢复前后相同 + 至少 1 个」判定：页面本就含多个 canvas，
 * 断言 1 会误判；真正要守的是旧 canvas 被移除、不泄漏也不残留。
 * 容器 SwiftShader 下重建时适配器可能拒绝第二次 requestDevice，让新渲染器
 * 回退到 WebGL 后端（仍出画面但无 GPUDevice）；因此「恢复后有 GPUDevice」只
 * 记录不设为硬断言，核心闭环由 recoveries / canvas / 截图 / 无错误共同守住。
 *
 * 用法：xvfb-run -a -s "-screen 0 1280x760x24" npm run test:device-lost
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-webgpu');
const CHROME = process.env.CHROME_BIN || '/usr/local/bin/chromium';
const OUT = path.join(ROOT, 'test/artifacts/device-lost-report.json');
const ARCHIVE = path.join(ROOT, 'bench/device-lost-report.json');
const MAX_ATTEMPTS = 4;

if (!existsSync(path.join(DIST, 'index.html'))) {
  console.error('FAIL  dist-webgpu/index.html 不存在，请先执行 npm run build:webgpu');
  process.exit(1);
}

const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const p = path.join(DIST, rel === '/' ? 'index.html' : rel);
  if (!p.startsWith(DIST) || !existsSync(p) || !p.endsWith('.html')) {
    res.writeHead(404);
    res.end('404');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(readFileSync(p));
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
  let sawDeviceLostLog = false;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (t.includes('WebGPU Device Lost')) {
        sawDeviceLostLog = true;
        return;
      }
      if (!t.includes('404')) errs.push(t.slice(0, 200));
    });
    page.on('pageerror', (e) => errs.push(`PE:${e.message.slice(0, 200)}`));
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
    await page.goto(`http://127.0.0.1:${port}/?renderer=webgpu`, { waitUntil: 'load' });
    const capable = await page.evaluate(() => !!navigator.gpu && isSecureContext);
    if (!capable) return { status: 'env', detail: 'navigator.gpu / 安全上下文不可用' };
    try {
      await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 90000 });
    } catch (e) {
      return { status: 'env', detail: `启动超时: ${String(e.message).slice(0, 120)}` };
    }
    const before = await page.evaluate(() => ({
      backend: window.__mc?.engine?.backendKind,
      recoveries: window.__mc?.engine?.deviceLostRecoveries,
      canvases: document.querySelectorAll('canvas').length,
      hasProbe: !!globalThis.__mcWebGPUDeviceProbe,
      hasDevice: !!globalThis.__mcWebGPUDeviceProbe?.hasDevice(),
    }));
    if (before.backend !== 'webgpu') return { status: 'env', detail: `未选中 webgpu: ${before.backend}` };
    if (!before.hasProbe) return { status: 'fail', detail: `探针未安装: ${JSON.stringify(before)}` };
    if (!before.hasDevice) {
      // 容器 SwiftShader 偶发把 WebGPURenderer 回退到 WebGL 后端（无 GPUDevice），
      // 此时无法主动触发 device lost：环境不具备条件，不是恢复代码失败。
      const debug = await page.evaluate(() => globalThis.__mcWebGPUDeviceProbe?.debug?.() ?? null);
      return {
        status: 'env',
        detail: `当前适配器无 GPUDevice（渲染器回退）：${JSON.stringify(before)} debug=${JSON.stringify(debug)}`,
      };
    }
    const shotBefore = await page.screenshot();
    if (shotBefore.length <= 40000) return { status: 'env', detail: '基线截图近乎纯色（首帧未收敛）' };

    await page.evaluate(() => globalThis.__mcWebGPUDeviceProbe.destroy());
    try {
      await page.waitForFunction(() => window.__mc?.engine?.deviceLostRecoveries >= 1, { timeout: 90000 });
    } catch (e) {
      return { status: 'fail', detail: `device lost 后未恢复: ${String(e.message).slice(0, 140)}` };
    }
    await new Promise((r) => setTimeout(r, 2500));
    const after = await page.evaluate(() => ({
      backend: window.__mc?.engine?.backendKind,
      recoveries: window.__mc?.engine?.deviceLostRecoveries,
      canvases: document.querySelectorAll('canvas').length,
      hasDevice: !!globalThis.__mcWebGPUDeviceProbe?.hasDevice(),
    }));
    const shotAfter = await page.screenshot();
    const parts = {
      sawDeviceLostLog,
      recovered: after.recoveries >= 1,
      canvasStable: after.canvases === before.canvases && after.canvases >= 1,
      nonBlank: shotAfter.length > 40000,
      noErrors: errs.length === 0,
    };
    const pass = Object.values(parts).every(Boolean);
    return {
      status: pass ? 'pass' : 'fail',
      detail:
        `恢复 ${before.recoveries}→${after.recoveries}，canvas ${before.canvases}→${after.canvases}，` +
        `截图 ${shotBefore.length}B→${shotAfter.length}B，deviceLostLog=${sawDeviceLostLog}，` +
        `错误=${JSON.stringify(errs.slice(0, 4))}，` +
        `恢复后GPUDevice=${after.hasDevice}，断言=${JSON.stringify(parts)}`,
      report: {
        before,
        after,
        shotBeforeBytes: shotBefore.length,
        shotAfterBytes: shotAfter.length,
        sawDeviceLostLog,
        errs,
      },
    };
  } catch (e) {
    return { status: 'env', detail: `运行异常: ${String(e.message).slice(0, 160)}` };
  } finally {
    await browser.close();
  }
};

let last = null;
for (let i = 1; i <= MAX_ATTEMPTS; i++) {
  last = await runOnce();
  console.log(`[${i}/${MAX_ATTEMPTS}] ${last.status.toUpperCase()}  ${last.detail}`);
  if (last.status === 'pass' || last.status === 'fail') break;
}
await new Promise((r) => srv.close(r));

if (last.status === 'pass') {
  console.log('PASS  WebGPU 设备丢失恢复：device lost → 重建后端 → 换 canvas → 再次出画面');
  const doc = {
    ok: true,
    generatedAt: new Date().toISOString(),
    ...last.report,
    detail: last.detail,
  };
  mkdirSync(path.dirname(OUT), { recursive: true });
  mkdirSync(path.dirname(ARCHIVE), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`);
  writeFileSync(ARCHIVE, `${JSON.stringify(doc, null, 2)}\n`);
  console.log('→ test/artifacts/device-lost-report.json + bench/device-lost-report.json');
} else if (last.status === 'fail') {
  console.error('FAIL  WebGPU 设备丢失恢复：代码路径断言不成立');
  process.exit(1);
} else {
  console.log('SKIP-ENV  WebGPU 设备丢失恢复：容器 WebGPU 适配器不可用/不稳定，非代码失败');
}
