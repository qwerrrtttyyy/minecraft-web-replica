/**
 * P4-F 草侧 overlay / aAdj 族 1 运行时冒烟（无头 Chromium + 软件 WebGL）。
 *
 * 只验证运行链路与数据落地上传，不做像素级断言：
 * 1. 在玩家前方搭石台，放「孤立草、双联草、草+泥土相邻」三组样本；
 * 2. 遍历场景几何，确认不透明通道带 aAdj，族 1 掩码出现，且相邻样本带非零低 4 位；
 * 3. 值域不超过 1 字节有效位（0..31），全程无 pageerror / console.error
 *    （shader 编译失败会走这里）。
 *
 * 用法：npm run test:grass-overlay（需先 npm run build）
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

const FAMILY_GRASS_OVERLAY = 1;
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

  // 石台 + 三组草样本：孤立 / 双联 / 与泥土相邻
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const fx = -Math.sin(mc.player.yaw);
    const fz = -Math.cos(mc.player.yaw);
    const cx = Math.floor(p.x + fx * 4);
    const cz = Math.floor(p.z + fz * 4);
    const stone = mc.registry.byNameGet('stone').id;
    const grass = mc.registry.byNameGet('grass').id;
    const dirt = mc.registry.byNameGet('dirt').id;
    for (let dx = -1; dx <= 6; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const x = cx + dx;
        const z = cz + dz;
        const gy = mc.world.surfaceHeight(x, z);
        mc.world.setBlock(x, gy, z, stone);
        mc.world.setBlock(x, gy + 1, z, stone);
      }
    }
    const y = mc.world.surfaceHeight(cx, cz) + 2;
    mc.world.setBlock(cx, y, cz, grass); // 孤立
    mc.world.setBlock(cx + 2, y, cz, grass); // 双联
    mc.world.setBlock(cx + 3, y, cz, grass);
    mc.world.setBlock(cx + 5, y, cz, grass); // 右侧贴泥土
    mc.world.setBlock(cx + 6, y, cz, dirt);
  });

  await page
    .waitForFunction(() => window.__mc?.world.dirty.size === 0 && window.__mc.chunks.meshCount > 0, { timeout: 30000 })
    .catch(() => {});
  await sleep(2500);

  const probe = await page.evaluate((family) => {
    const out = {
      tileInAtlas: false,
      withAdj: 0,
      vertices: 0,
      family: 0,
      familyLow: 0,
      nonzero: 0,
      max: 0,
      values: new Set(),
    };
    const chunks = window.__mc.chunks;
    try {
      out.tileInAtlas = !!chunks.atlas?.hasTile?.('grass_side_overlay');
    } catch {
      out.tileInAtlas = false;
    }
    window.__mc.engine.scene.traverse((obj) => {
      const geo = obj.geometry;
      if (!geo || !geo.attributes || !geo.attributes.position) return;
      const adj = geo.attributes.aAdj;
      if (!adj) return;
      out.withAdj++;
      const a = adj.array;
      for (let i = 0; i < a.length; i++) {
        out.vertices++;
        const v = a[i];
        if (v !== 0) out.nonzero++;
        if (v > out.max) out.max = v;
        out.values.add(v);
        if (v >> 4 === family) {
          out.family++;
          if ((v & 15) !== 0) out.familyLow++;
        }
      }
    });
    out.values = [...out.values].sort((a, b) => a - b);
    out.meshCount = chunks.meshCount;
    out.dirty = window.__mc.world.dirty.size;
    return out;
  }, FAMILY_GRASS_OVERLAY);

  console.log(
    `  含 aAdj 几何 ${probe.withAdj} 个；顶点 ${probe.vertices}，族 1 ${probe.family}（带低 4 位 ${probe.familyLow}），非零 ${probe.nonzero}`,
  );
  console.log(`  掩码取值 ${JSON.stringify(probe.values)}，tileInAtlas=${probe.tileInAtlas}，dirty=${probe.dirty}`);

  ok('overlay tile 已注册进图集', probe.tileInAtlas);
  ok('网格落地（dirty 清空）', probe.dirty === 0, `dirty=${probe.dirty}`);
  ok('不透明几何带 aAdj 属性', probe.withAdj > 0, `${probe.withAdj} 个`);
  ok('出现族 1 草侧掩码', probe.family > 0, `${probe.family} 个顶点`);
  ok('相邻样本带非零低 4 位（U/V 边）', probe.familyLow > 0, `${probe.familyLow} 个顶点`);
  ok(
    'aAdj 值域 ⊆ [0,31] 且为整数',
    probe.values.every((v) => Number.isInteger(v) && v >= 0 && v <= 31),
    JSON.stringify(probe.values),
  );
  ok('草侧 overlay 渲染无 pageerror / console.error', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}（${results.length} 项断言）`);
process.exit(failures === 0 ? 0 : 1);
