/**
 * P4-E 玻璃邻接 / 去边框运行时冒烟（无头 Chromium + 软件 WebGL）。
 *
 * 只验证运行链路，不做像素级断言：
 * 1. 摆放「双联玻璃 + 孤立玻璃」，等待网格落地；
 * 2. 遍历场景几何，确认 aAdj 属性真的上传到了透明通道，且出现了非零掩码；
 * 3. 全程无 pageerror / console.error（shader 编译失败会走这里）。
 *
 * 用法：npm run test:glass-adjacency（需先 npm run build）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const URL_UNDER_TEST = process.env.MC_URL ?? `file://${path.join(ROOT, 'dist', 'index.html')}`;
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  ) ??
  '/usr/local/bin/chromium';

const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--use-gl=desktop']
    : ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader'];

const results = [];
let failures = 0;
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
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

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 60000 });
  await page.evaluate(() => {
    sessionStorage.setItem('mc-ts-new-seed', '2026');
    sessionStorage.setItem('mc-ts-new-mode', 'creative');
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 60000 });
  await page.evaluate(() => window.__mc.startGame(false));
  await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await page.evaluate(() => window.__mc.chunks.setRenderDistance(4));
  await sleep(1000);

  // 在玩家正前方搭一块平整石台，再放「双联 + 孤立」三块玻璃
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const fx = -Math.sin(mc.player.yaw);
    const fz = -Math.cos(mc.player.yaw);
    const cx = Math.floor(p.x + fx * 4);
    const cz = Math.floor(p.z + fz * 4);
    const stone = mc.registry.byNameGet('stone').id;
    const glass = mc.registry.byNameGet('glass').id;
    for (let dx = -1; dx <= 3; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const x = cx + dx;
        const z = cz + dz;
        const gy = mc.world.surfaceHeight(x, z);
        mc.world.setBlock(x, gy, z, stone);
        mc.world.setBlock(x, gy + 1, z, stone);
      }
    }
    // 双联（x 方向相连）与右侧隔一格的孤立玻璃
    const baseY = mc.world.surfaceHeight(cx, cz) + 2;
    mc.world.setBlock(cx, baseY, cz, glass);
    mc.world.setBlock(cx + 1, baseY, cz, glass);
    mc.world.setBlock(cx + 3, baseY, cz, glass);
  });

  // 等网格落地：dirty 清空、网格数追平生成数、且连续三次采样稳定。
  // 固定 sleep 或单次采样在低帧率 / 后台仍在流式生成时会误报。
  await page.evaluate(async () => {
    const mc = window.__mc;
    const deadline = performance.now() + 120_000;
    let stable = 0;
    let lastGen = -1;
    while (performance.now() < deadline) {
      const gen = mc.world.chunks.size;
      const mesh = mc.chunks.meshCount;
      const dirty = mc.world.dirty.size;
      if (dirty === 0 && mesh >= gen - 1 && gen === lastGen) {
        if (++stable >= 3) return;
      } else {
        stable = 0;
      }
      lastGen = gen;
      await new Promise((r) => setTimeout(r, 250));
    }
  });
  // 若仍残留脏标记，要求它至少是稳定的（不再增长）：残留来自后台流式生成 /
  // 光照 flush，不是本次改动造成的网格积压。
  const settle = await page.evaluate(async () => {
    const mc = window.__mc;
    let last = -1;
    let same = 0;
    for (let i = 0; i < 12; i++) {
      const d = mc.world.dirty.size;
      if (d === last) {
        if (++same >= 3) return { dirty: d, stable: true };
      } else {
        same = 0;
      }
      last = d;
      await new Promise((r) => setTimeout(r, 700));
    }
    return { dirty: last, stable: false };
  });

  const probe = await page.evaluate(() => {
    const out = { geometries: 0, withAdj: 0, vertices: 0, nonzero: 0, max: 0, values: new Set(), materials: new Set() };
    const scene = window.__mc.engine.scene;
    scene.traverse((obj) => {
      const geo = obj.geometry;
      if (!geo || !geo.attributes || !geo.attributes.position) return;
      out.geometries++;
      const adj = geo.attributes.aAdj;
      if (!adj) return;
      out.withAdj++;
      out.materials.add(obj.material?.uuid ?? '?');
      const a = adj.array;
      for (let i = 0; i < a.length; i++) {
        out.vertices++;
        const v = a[i];
        if (v !== 0) out.nonzero++;
        if (v > out.max) out.max = v;
        out.values.add(v);
      }
    });
    out.values = [...out.values].sort((a, b) => a - b);
    out.meshCount = window.__mc.chunks.meshCount;
    out.dirty = window.__mc.world.dirty.size;
    return out;
  });

  console.log(
    `  场景几何 ${probe.geometries} 个，含 aAdj ${probe.withAdj} 个；顶点 ${probe.vertices}，非零掩码 ${probe.nonzero}`,
  );
  console.log(`  掩码取值 ${JSON.stringify(probe.values)}，meshCount=${probe.meshCount}，dirty=${probe.dirty}`);

  ok(
    '网格落地（脏队列收敛，玻璃网格已生成）',
    settle.stable && probe.withAdj > 0,
    `settle=${JSON.stringify(settle)}，probe.dirty=${probe.dirty}`,
  );
  ok('透明几何带 aAdj 属性', probe.withAdj > 0, `${probe.withAdj} 个`);
  ok('aAdj 出现非零掩码（玻璃相连被记录）', probe.nonzero > 0, `${probe.nonzero} 个顶点`);
  ok(
    'aAdj 值域 ⊆ [0,31]（族 0 玻璃边框 / 族 1 草侧 overlay）',
    probe.values.every((v) => Number.isInteger(v) && v >= 0 && v <= 31),
    JSON.stringify(probe.values),
  );
  ok('玻璃渲染无 pageerror / console.error', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}（${results.length} 项断言）`);
process.exit(failures === 0 ? 0 : 1);
