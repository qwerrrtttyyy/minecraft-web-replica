#!/usr/bin/env node
/**
 * UX 流程截图：把「标题 → 创建世界 → 加载 → 游戏内 → 暂停 → 设置 → 回标题」
 * 这条主流程的关键界面各截一张，用于回归比对与评审沟通。
 *
 * 依赖：先跑 `npm run build`（脚本读 dist/index.html 单文件产物）。
 * 运行：node scripts/capture-ux.mjs
 * 输出：test/artifacts/ux-*.png（该目录不入库）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'test', 'artifacts');
fs.mkdirSync(out, { recursive: true });

const CHROME = process.env.CHROME_PATH ?? '/usr/local/bin/chromium';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIST = 'file://' + path.join(root, 'dist/index.html');

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--allow-file-access-from-files',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
await page.goto(DIST, { waitUntil: 'load' });
await page.waitForFunction('window.__mc !== undefined', { timeout: 120000 });
// 固定种子：截图要可复现，不能每次都是随机地形
await page.evaluate(() => {
  localStorage.clear();
  sessionStorage.setItem('mc-ts-new-seed', '2026');
  sessionStorage.setItem('mc-ts-new-mode', 'survival');
});
await page.reload({ waitUntil: 'load' });
await page.waitForFunction('window.__mc !== undefined', { timeout: 120000 });
await sleep(1200);

const shot = async (name) => {
  await page.screenshot({ path: path.join(out, name) });
  console.log('captured', name);
};

// 1. 标题屏
await shot('ux-01-title.png');

// 2. 创建世界页（实时摘要条）
await page.click('.title-buttons .mc-btn');
await page.waitForFunction(
  () => {
    const el = document.querySelector('.create-screen');
    return !!el && getComputedStyle(el).display !== 'none';
  },
  { timeout: 20000 },
);
await sleep(700);
await shot('ux-02-create.png');

// 回到标题（走真实路径：创建页 → 返回 → 标题）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.create-actions .mc-btn')].find((b) =>
    (b.textContent ?? '').includes('返回'),
  );
  btn?.click();
});
// 软件渲染下帧率很低，转场动画收尾会拖到秒级：等它彻底落定再继续
await sleep(1500);

// 3. 加载页（阶段里程碑 + 小贴士）
// 进度在软件渲染下转瞬即逝，这里把 setLoading 冻在 62% 以便稳定截到中间态
await page.evaluate(() => {
  const hud = window.__mc.hud;
  const orig = hud.setLoading.bind(hud);
  window.__origSetLoading = orig;
  hud.setLoading = (p, t) => {
    if (p === null) return;
    orig(0.62, t);
  };
});
await page.evaluate(() => window.__mc.startGame(false));
await page.waitForFunction(
  () => {
    const el = document.querySelector('.loading-screen');
    return !!el && getComputedStyle(el).display !== 'none';
  },
  { timeout: 30000 },
);
await sleep(1800);
await shot('ux-03-loading.png');
// 还原进度显示，让游戏正常进入
await page.evaluate(() => {
  const hud = window.__mc.hud;
  hud.setLoading = window.__origSetLoading;
  hud.setLoading(null);
});
await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 120000 });
await sleep(2500);

// 4. 游戏内 HUD
await shot('ux-04-gameplay.png');

// 5. 暂停菜单
await page.evaluate(() => window.__mc.openMenu());
await sleep(700);
await shot('ux-05-menu.png');

// 5b. 设置页（覆盖层面板：遮罩淡入 + 面板自身入场位移）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.menu-panel .mc-btn')].find((b) => (b.textContent ?? '').includes('设置'));
  btn?.click();
});
await sleep(900);
await shot('ux-06-options.png');
// 关掉设置页回到菜单（验证覆盖层退场后菜单能正常回来）
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.options-panel .mc-btn-big')].find((b) =>
    (b.textContent ?? '').includes('完成'),
  );
  btn?.click();
});
await sleep(900);

// 6. 回标题（幕布转场 + 世界档案卡）
await page.evaluate(() => {
  // 「保存并返回标题」直接挂在菜单面板下，不在 .menu-row 里
  const btn = [...document.querySelectorAll('.menu-panel .mc-btn')].find((b) =>
    (b.textContent ?? '').includes('返回标题'),
  );
  btn?.click();
});
await page.waitForFunction(() => window.__mc?.mode === 'title', { timeout: 60000 });
await sleep(2600);
await shot('ux-07-title-save.png');

await browser.close();
console.log('UX 截图完成：', out);
