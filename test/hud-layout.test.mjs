/**
 * P4-A HUD 布局回归（无头 Chromium + 软件 WebGL）。
 *
 * 只验证布局几何，不碰游戏逻辑：
 *  - .vanilla-ui：hearts 在快捷栏左侧、hunger 在右侧、护甲图标在 hearts 上侧、经验条在快捷栏正上方；
 *  - 现代主题（vanillaUI:false）：保持既有「状态条横排居中于快捷栏上方」；
 *  - 窄屏 / 触屏：回退为快捷栏上方居中横排，且不与摇杆、触屏按钮重叠、无横向溢出。
 *
 * 用法：node test/hud-layout.test.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'artifacts');
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  ) ??
  '/usr/local/bin/chromium';
const URL_UNDER_TEST = process.env.MC_URL ?? `file://${path.join(ROOT, 'dist', 'index.html')}`;
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_BASE = ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'];
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? [...GL_BASE, '--use-gl=desktop']
    : [...GL_BASE, '--use-gl=angle', '--use-angle=swiftshader'];

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: HEADLESS,
  args: ['--no-sandbox', '--disable-dev-shm-usage', ...GL_ARGS, '--allow-file-access-from-files', '--mute-audio'],
});

async function openGame({ vanillaUI = true, mobile = false, landscape = false } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  if (mobile) {
    await page.emulate({
      viewport: landscape
        ? { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: true }
        : { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: false },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
  } else {
    await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  }
  await page.evaluateOnNewDocument(
    (opts) => {
      localStorage.clear();
      localStorage.setItem(
        'minecraft-ts-options-v1',
        JSON.stringify({ renderDistance: 5, landscapeMode: opts.landscape, vanillaUI: opts.vanillaUI }),
      );
      sessionStorage.setItem('mc-ts-new-seed', '2026');
      sessionStorage.setItem('mc-ts-new-mode', 'survival');
    },
    { vanillaUI, landscape },
  );
  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__mc !== undefined, { timeout: 60000 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__mc !== undefined, { timeout: 60000 });
  await page.evaluate(() => window.__mc.startGame(false));
  await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await sleep(700);
  return { page, errors };
}

/** 关键元素几何快照（页面内执行） */
const snapshot = (page) =>
  page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    };
    const bar = q('.armor-bar');
    if (bar) bar.style.display = 'flex'; // 强制显示以测量原版主题下的图标位
    const icons = q('.armor-icons');
    const track = q('.armor-track');
    return {
      innerWidth: window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      hearts: r(q('.stat-heart')),
      hunger: r(q('.stat-hunger')),
      breath: r(q('.stat-breath')),
      hotbar: r(q('.hotbar')),
      stats: r(q('.stats-wrap')),
      xp: r(q('.xp-wrap')),
      armor: r(bar),
      armorIcons: icons ? icons.getBoundingClientRect().width : null,
      iconCount: icons ? icons.querySelectorAll('.armor-icon').length : 0,
      trackDisplay: track ? getComputedStyle(track).display : null,
      iconsDisplay: icons ? getComputedStyle(icons).display : null,
      joy: r(q('.joy-zone')),
      jump: r(q('.tbtn-jump')),
      // P4-C：动作按钮簇（含 fly/block/down/break/place/jump），横屏净空压测用
      tbtns: [...document.querySelectorAll('.touch-ui .tbtn')].map((el) => r(el)),
      ch: r(q('.crosshair')),
      vanilla: !!q('#ui.vanilla-ui'),
    };
  });

try {
  // ---------- 桌面 + 原版主题：心左 / 鸡腿右 夹住快捷栏 ----------
  {
    const { page, errors } = await openGame({ vanillaUI: true });
    const s = await snapshot(page);
    ok('桌面原版主题已启用', s.vanilla);
    ok(
      'hearts 在快捷栏左侧且不重叠',
      s.hearts && s.hotbar && s.hearts.right <= s.hotbar.left + 0.6,
      `${s.hearts?.right.toFixed(1)} <= ${s.hotbar?.left.toFixed(1)}`,
    );
    ok(
      'hunger 在快捷栏右侧且不重叠',
      s.hunger && s.hotbar && s.hunger.left >= s.hotbar.right - 0.6,
      `${s.hunger?.left.toFixed(1)} >= ${s.hotbar?.right.toFixed(1)}`,
    );
    const hc = (s.hearts.top + s.hearts.bottom) / 2;
    const hbc = (s.hotbar.top + s.hotbar.bottom) / 2;
    ok('状态行与快捷栏同一水平带', Math.abs(hc - hbc) <= 2, `中心差=${Math.abs(hc - hbc).toFixed(1)}px`);
    ok(
      '状态区不越出视口',
      s.stats.left >= -0.6 && s.stats.right <= s.innerWidth + 0.6,
      `${s.stats.left.toFixed(1)}..${s.stats.right.toFixed(1)} / ${s.innerWidth}`,
    );
    ok(
      'hearts / hunger 不遮挡准星',
      s.hearts.right <= s.ch.left + 0.6 && s.hunger.left >= s.ch.right - 0.6,
      `心右=${s.hearts.right.toFixed(1)} 准星=${s.ch.left.toFixed(1)}..${s.ch.right.toFixed(1)} 腿左=${s.hunger.left.toFixed(1)}`,
    );
    ok(
      '经验条在快捷栏正上方居中',
      s.xp.bottom <= s.hotbar.top + 1.5 &&
        Math.abs((s.xp.left + s.xp.right) / 2 - (s.hotbar.left + s.hotbar.right) / 2) <= 1,
      `xp底=${s.xp.bottom.toFixed(1)} 快捷栏顶=${s.hotbar.top.toFixed(1)}`,
    );
    ok(
      '护甲图标在 hearts 上侧且左缘对齐',
      s.armor && s.armor.bottom <= s.hearts.top + 0.6 && Math.abs(s.armor.left - s.hearts.left) <= 3,
      `甲底=${s.armor?.bottom.toFixed(1)} 心上=${s.hearts.top.toFixed(1)} 左差=${(s.armor?.left - s.hearts.left).toFixed(1)}`,
    );
    ok(
      '护甲为 10 格图标而非细条',
      s.iconCount === 10 && s.trackDisplay === 'none' && s.iconsDisplay === 'flex',
      `icons=${s.iconCount} track=${s.trackDisplay}`,
    );
    ok('页面无横向溢出', s.scrollW <= s.innerWidth + 1, `${s.scrollW}/${s.innerWidth}`);
    ok('桌面原版布局无运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(OUT, 'hud-layout-desktop.png') });
    const toggle = await page.evaluate(() => {
      document.getElementById('ui').classList.remove('vanilla-ui');
      const bar = document.querySelector('.armor-bar');
      return {
        track: getComputedStyle(bar.querySelector('.armor-track')).display,
        icons: getComputedStyle(bar.querySelector('.armor-icons')).display,
        statsBottom: document.querySelector('.stats-wrap').getBoundingClientRect().bottom,
        hotbarTop: document.querySelector('.hotbar').getBoundingClientRect().top,
      };
    });
    ok(
      '运行时切回现代主题：护甲细条恢复、状态条回到快捷栏上方',
      toggle.track !== 'none' && toggle.icons === 'none' && toggle.statsBottom <= toggle.hotbarTop + 1,
      `track=${toggle.track} icons=${toggle.icons} 状态底=${toggle.statsBottom.toFixed(1)} 快捷栏顶=${toggle.hotbarTop.toFixed(1)}`,
    );
    await page.close();
  }

  // ---------- 桌面 + 现代主题：保持既有居中横排 ----------
  {
    const { page, errors } = await openGame({ vanillaUI: false });
    const s = await snapshot(page);
    ok('现代主题未加 .vanilla-ui', !s.vanilla);
    ok(
      '现代主题状态条在快捷栏上方（现状）',
      s.stats.bottom <= s.hotbar.top + 1,
      `${s.stats.bottom.toFixed(1)} <= ${s.hotbar.top.toFixed(1)}`,
    );
    ok(
      '现代主题 hearts 与 hunger 同排居中',
      Math.abs((s.hearts.top + s.hearts.bottom) / 2 - (s.hunger.top + s.hunger.bottom) / 2) <= 1 &&
        s.hearts.right <= s.hunger.left + 0.6,
      `心右=${s.hearts.right.toFixed(1)} 腿左=${s.hunger.left.toFixed(1)}`,
    );
    ok(
      '现代主题护甲仍是细条',
      s.trackDisplay !== 'none' && s.iconsDisplay === 'none',
      `track=${s.trackDisplay} icons=${s.iconsDisplay}`,
    );
    ok('现代主题无运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
  }

  // ---------- 移动端触屏：回退横排，摇杆 / 按钮净空 ----------
  {
    const { page, errors } = await openGame({ vanillaUI: true, mobile: true });
    const s = await snapshot(page);
    ok(
      '触屏状态条在快捷栏上方（回退横排）',
      s.stats.bottom <= s.hotbar.top + 1,
      `${s.stats.bottom.toFixed(1)} <= ${s.hotbar.top.toFixed(1)}`,
    );
    ok('触屏页面无横向溢出', s.scrollW <= s.innerWidth + 1, `${s.scrollW}/${s.innerWidth}`);
    ok(
      '触屏经验条不压状态行',
      s.xp.bottom <= s.stats.top + 1,
      `经验底=${s.xp.bottom.toFixed(1)} 状态顶=${s.stats.top.toFixed(1)}`,
    );
    const overlaps = (a, b) =>
      a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    ok(
      '状态条不与摇杆 / 跳跃按钮重叠',
      !overlaps(s.stats, s.joy) && !overlaps(s.stats, s.jump),
      `joy=${!!s.joy} jump=${!!s.jump}`,
    );
    ok('触屏布局无运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(OUT, 'hud-layout-mobile.png') });
    await page.close();
  }

  // ---------- 移动端横屏：低高度断点同样回退，摇杆 / 按钮净空 ----------
  {
    const { page, errors } = await openGame({ vanillaUI: true, mobile: true, landscape: true });
    const s = await snapshot(page);
    ok(
      '横屏状态条在快捷栏上方（回退横排）',
      s.stats.bottom <= s.hotbar.top + 1,
      `${s.stats.bottom.toFixed(1)} <= ${s.hotbar.top.toFixed(1)}`,
    );
    ok('横屏页面无横向溢出', s.scrollW <= s.innerWidth + 1, `${s.scrollW}/${s.innerWidth}`);
    ok(
      '横屏经验条不压状态行',
      s.xp.bottom <= s.stats.top + 1,
      `经验底=${s.xp.bottom.toFixed(1)} 状态顶=${s.stats.top.toFixed(1)}`,
    );
    const overlaps = (a, b) =>
      a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    ok(
      '横屏状态条不与摇杆 / 跳跃按钮重叠',
      !overlaps(s.stats, s.joy) && !overlaps(s.stats, s.jump),
      `joy=${!!s.joy} jump=${!!s.jump}`,
    );
    ok(
      '横屏快捷栏在视口内',
      s.hotbar.left >= 0 && s.hotbar.right <= s.innerWidth + 1,
      `${s.hotbar.left.toFixed(0)}..${s.hotbar.right.toFixed(0)}`,
    );
    // P4-C 触屏 landscape 压测：hearts / hunger 与摇杆、动作按钮之间保留最小净空
    const btnLeft = Math.min(...s.tbtns.map((b) => b.left));
    ok(
      '横屏 hearts 与摇杆水平净空 ≥40px',
      s.hearts && s.joy && s.hearts.left - s.joy.right >= 40,
      `净空=${(s.hearts?.left - s.joy?.right).toFixed(1)}px`,
    );
    ok(
      '横屏 hunger 与动作按钮簇左缘净空 ≥6px',
      s.hunger && s.tbtns.length > 0 && btnLeft - s.hunger.right >= 6,
      `净空=${(btnLeft - s.hunger?.right).toFixed(1)}px`,
    );
    ok('横屏布局无运行时错误', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(OUT, 'hud-layout-mobile-landscape.png') });
    await page.close();
  }
} catch (e) {
  ok('HUD 布局测试脚本未崩溃', false, e.message);
} finally {
  await browser.close();
}

const failures = results.filter((r) => !r.pass).length;
console.log(`\nHUD 布局测试：${results.length - failures}/${results.length} 通过`);
process.exit(failures ? 1 : 0);
