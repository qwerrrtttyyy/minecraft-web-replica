/**
 * 图形 / 视觉回归（无头 Chromium + 软件 WebGL）。
 *
 * 固定种子与时段，抓取昼 / 黄昏 / 夜 / 火光 / 方块展示截图，并对关键画面
 * 做像素级断言：夜间确实变暗、火光确实提亮、画面不是纯色。
 * 光照的数值正确性由 `test/light-check.cjs` 保证，这里只验证「渲染出来能看见」。
 *
 * 用法：node test/visual-check.mjs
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
const errors = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

/** 与 survival-smoke.mjs 保持同一套渲染后端开关（CI 用 Xvfb + Mesa） */
const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_BASE = ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'];
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? [...GL_BASE, '--use-gl=desktop']
    : [...GL_BASE, '--use-gl=angle', '--use-angle=swiftshader'];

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

const sample = async (page, x, y, w, h) =>
  page.evaluate(
    ({ x, y, w, h }) =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          const canvas = document.querySelector('canvas');
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          let r = 0,
            g = 0,
            b = 0;
          const colors = new Set();
          for (let i = 0; i < buf.length; i += 4) {
            r += buf[i];
            g += buf[i + 1];
            b += buf[i + 2];
            colors.add(`${buf[i]},${buf[i + 1]},${buf[i + 2]}`);
          }
          const n = w * h;
          resolve({
            r: r / n,
            g: g / n,
            b: b / n,
            lum: (0.2126 * r + 0.7152 * g + 0.0722 * b) / n,
            colors: colors.size,
          });
        });
      }),
    { x, y, w, h },
  );

/** 等世界网格收敛（新光照会额外标脏邻块，固定 sleep 容易采样过早） */
const waitSettled = async (page, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => ({
      dirty: window.__mc.world.dirty.size,
      mesh: window.__mc.chunks.meshCount,
      gen: window.__mc.world.chunks.size,
    }));
    if (st.dirty === 0 && st.mesh >= st.gen - 1) return st;
    await sleep(200);
  }
  return null;
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 30000 });
  // 固定种子 / 模式 / 画质档：清掉存档后通过 sessionStorage 指定下一局；
  // 画质钉死 high 且关闭动态分辨率——本测试按像素比对画面，governor 中途降采样会让断言失真
  await page.evaluateOnNewDocument(() => {
    localStorage.clear();
    localStorage.setItem(
      'minecraft-ts-options-v1',
      JSON.stringify({ quality: 'high', dynamicResolution: false, renderDistance: 5, landscapeMode: false }),
    );
    sessionStorage.setItem('mc-ts-new-seed', '2026');
    sessionStorage.setItem('mc-ts-new-mode', 'creative');
  });
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction('window.__mc !== undefined', { timeout: 30000 });
  await page.click('.mode-btn[data-mode="creative"]');
  await page.click('.title-buttons .mc-btn');
  await page.waitForFunction(
    () => {
      const el = document.querySelector('.create-screen');
      return !!el && getComputedStyle(el).display !== 'none';
    },
    { timeout: 10000 },
  );
  await page.$eval('.create-seed', (el) => {
    el.value = '2026';
  });
  await page.click('.create-actions .mc-btn-big');
  await page.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await page.evaluate(() => {
    window.__mc.chunks.setRenderDistance(4);
    // 冻结昼夜，避免截图期间光照漂移
    window.__mc.sky.dayLength = 1000000;
  });
  await waitSettled(page);
  await sleep(800);

  // ---------- 昼 ----------
  await page.evaluate(() => {
    const mc = window.__mc;
    mc.sky.dayTime = 0.32;
    mc.player.yaw = 0.65;
    mc.player.pitch = -0.06;
  });
  await sleep(900);
  const day = await sample(page, 608, 300, 64, 64);
  const skyDay = await page.evaluate(() => window.__mc.sky.visualState());
  await page.screenshot({ path: path.join(OUT, 'visual-day.png') });
  ok('白天画面非纯色', day.colors > 12, `distinct=${day.colors} lum=${day.lum.toFixed(1)}`);
  ok('大气模型为 refined 路径', skyDay.atmosphere === 'refined', `atmosphere=${skyDay.atmosphere}`);

  // ---------- 黄昏 ----------
  await page.evaluate(() => {
    window.__mc.sky.dayTime = 0.74;
  });
  await sleep(900);
  await page.screenshot({ path: path.join(OUT, 'visual-sunset.png') });
  const duskSky = await page.evaluate(() => window.__mc.sky.visualState());
  ok(
    '黄昏地平线大气放大生效',
    duskSky.sunScale > 1.2 && duskSky.moonScale > 1.1,
    `sun=${duskSky.sunScale.toFixed(2)} moon=${duskSky.moonScale.toFixed(2)}`,
  );
  // 暖度 = 红 - 蓝：黄昏地平线应显著暖于正午，否则等于没做昼夜分色
  const warmth = (hex) => ((hex >> 16) & 0xff) - (hex & 0xff);
  ok(
    '黄昏地平线显著暖于正午',
    warmth(duskSky.skyHorizon) > warmth(skyDay.skyHorizon) + 25,
    `day=${warmth(skyDay.skyHorizon)} dusk=${warmth(duskSky.skyHorizon)}`,
  );

  // ---------- 夜 ----------
  await page.evaluate(() => {
    window.__mc.sky.dayTime = 0.9;
  });
  await sleep(900);
  const night = await sample(page, 608, 300, 64, 64);
  await page.screenshot({ path: path.join(OUT, 'visual-night.png') });
  ok('夜间画面明显变暗', night.lum < day.lum * 0.72, `day=${day.lum.toFixed(1)} night=${night.lum.toFixed(1)}`);
  ok('夜间仍有可见细节', night.colors > 12, `distinct=${night.colors}`);
  const skyNight = await page.evaluate(() => window.__mc.sky.visualState());
  ok(
    '月相为 8 相且相位有效',
    skyNight.moonPhases === 8 && skyNight.moonPhase >= 0 && skyNight.moonPhase < 8,
    `phases=${skyNight.moonPhases} current=${skyNight.moonPhase}`,
  );
  ok(
    '夜间双层星点各自可见',
    skyNight.starLayers === 2 && skyNight.starOpacity.every((v) => v > 0.3 && v <= 0.95),
    `opacity=${skyNight.starOpacity.map((v) => v.toFixed(3)).join('/')}`,
  );
  ok(
    '雾区间有效且地平线过渡早于远裁剪',
    skyNight.fogNear > 0 && skyNight.fogNear < skyNight.fogFar,
    `fog=${skyNight.fogNear.toFixed(1)}..${skyNight.fogFar.toFixed(1)}`,
  );
  ok(
    '夜间月光接替日照（太阳降到环境底噪）',
    skyNight.moonIntensity > 0.15 && skyNight.sunIntensityBase <= 0.2,
    `moon=${skyNight.moonIntensity.toFixed(2)} sunBase=${skyNight.sunIntensityBase.toFixed(2)}`,
  );
  const fogLum = (hex) => 0.2126 * ((hex >> 16) & 0xff) + 0.7152 * ((hex >> 8) & 0xff) + 0.0722 * (hex & 0xff);
  ok(
    '夜间雾色压暗（与天穹衔接，不出现亮雾带）',
    fogLum(skyNight.fogColor) < fogLum(skyDay.fogColor) * 0.5,
    `day=${fogLum(skyDay.fogColor).toFixed(1)} night=${fogLum(skyNight.fogColor).toFixed(1)}`,
  );

  // ---------- 火光 ----------
  const lightScene = await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const yaw = mc.player.yaw;
    const fx = -Math.sin(yaw),
      fz = -Math.cos(yaw);
    const cx = Math.floor(p.x + fx * 4),
      cz = Math.floor(p.z + fz * 4);
    const gy = mc.world.surfaceHeight(cx, cz);
    // 平整一小块地面，放火把与南瓜灯
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const x = cx + dx,
          z = cz + dz;
        const h = mc.world.surfaceHeight(x, z);
        mc.world.setBlock(x, h, z, mc.registry.byNameGet('stone').id);
      }
    }
    mc.world.setBlock(cx, gy + 1, cz, mc.registry.byNameGet('torch').id);
    mc.world.setBlock(cx + 2, gy + 1, cz, mc.registry.byNameGet('jack_o_lantern').id);
    mc.world.setBlock(cx - 2, gy + 1, cz, mc.registry.byNameGet('glowstone').id);
    // 面向灯火
    const ex = p.x,
      ey = p.y + 1.62,
      ez = p.z;
    const dx = cx + 0.5 - ex,
      dy = gy + 1 - ey,
      dz = cz + 0.5 - ez;
    mc.player.yaw = Math.atan2(-dx, -dz);
    mc.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    return { cx, cz, gy };
  });
  await waitSettled(page);
  await sleep(900);
  const lit = await sample(page, 540, 280, 200, 160);
  const lightValues = await page.evaluate((s) => {
    const w = window.__mc.world;
    return {
      torch: w.getBlockLight(s.cx, s.gy + 1, s.cz),
      // 取 z 方向邻格：只受 torch(14) 直接影响，距 jack_o_lantern/glowstone 各 3 格(<=12)
      near: w.getBlockLight(s.cx, s.gy + 1, s.cz + 1),
    };
  }, lightScene);
  await page.screenshot({ path: path.join(OUT, 'visual-lights.png') });
  ok('火把自身方块光 14', lightValues.torch === 14, `got=${lightValues.torch}`);
  ok('火把向邻格发光', lightValues.near === 13, `got=${lightValues.near}`);

  // ---------- 后处理（v1.6.4「流光」）：默认零变化 + 灵动视效可测 ----------
  const fxDefault = await page.evaluate(() => ({
    preset: window.__mc.postFx.preset,
    active: window.__mc.postFx.active,
  }));
  ok(
    '画面效果默认关闭且引擎直出',
    fxDefault.preset === 'off' && fxDefault.active === false,
    `preset=${fxDefault.preset} active=${fxDefault.active}`,
  );
  const moodBefore = await page.evaluate(() => {
    const v = window.__mc.sky.visualState();
    return { daylight: v.daylight, weatherDarkness: v.weatherDarkness };
  });
  // 整帧亮度网格：用于定位「开 / 关 bloom」差异最大的单元，断言不依赖固定坐标
  const gridLum = (page, cols = 24, rows = 13) =>
    page.evaluate(
      ({ cols, rows }) =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            const cv = document.querySelector('canvas');
            const gl = cv.getContext('webgl2') || cv.getContext('webgl');
            const w = gl.drawingBufferWidth,
              h = gl.drawingBufferHeight;
            const buf = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
            const cw = Math.floor(w / cols),
              ch = Math.floor(h / rows);
            const out = [];
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                let sum = 0,
                  n = 0;
                for (let y = r * ch; y < (r + 1) * ch; y += 2) {
                  for (let x = c * cw; x < (c + 1) * cw; x += 2) {
                    const i = (y * w + x) * 4;
                    sum += 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
                    n++;
                  }
                }
                out.push(sum / n);
              }
            }
            resolve(out);
          });
        }),
      { cols, rows },
    );
  // 同一状态采两帧取均值：削弱场景动画与采样时机带来的单帧漂移
  const avgGrid = async (page) => {
    const a = await gridLum(page);
    const b = await gridLum(page);
    return a.map((v, i) => (v + b[i]) / 2);
  };
  const gridOff = await avgGrid(page);
  await page.evaluate(() => window.__mc.postFx.setPreset('vivid'));
  await sleep(1500);
  const vividActive = await page.evaluate(() => window.__mc.postFx.active);
  await page.screenshot({ path: path.join(OUT, 'visual-lights-vivid.png') });
  ok('灵动视效下 composer 生效', vividActive === true);
  const gridVivid = await avgGrid(page);
  await page.evaluate(() => {
    window.__mc.postFx.composer.passes[1].enabled = false; // 关 bloom 保留调色
  });
  await sleep(800);
  const gridNoBloom = await avgGrid(page);
  await page.evaluate(() => {
    window.__mc.postFx.composer.passes[1].enabled = true;
  });
  // 不同软件光栅化后端（SwiftShader / llvmpipe）单帧数值差异大，且场景动画使
  // 单次采样本身漂移：故每个状态采两帧取均值，并在暗部单元集合上要求「系统性」
  // 提亮——存在相对提升最大的单元，且有多个单元被抬高，避免单点阈值抖动。
  let best = -1;
  let bestIdx = -1;
  let bestRatio = 0;
  let lifted = 0;
  for (let i = 0; i < gridVivid.length; i++) {
    const base = gridNoBloom[i];
    if (base < 6 || base >= 30) continue; // 只看暗部；过暗单元比值噪声大，亮单元比值趋近 1
    const d = gridVivid[i] - base;
    if (d > 1.5) lifted += 1;
    if (d > 2.5 && gridVivid[i] / base > bestRatio) {
      bestRatio = gridVivid[i] / base;
      best = d;
      bestIdx = i;
    }
  }
  ok(
    '灵动视效相对关闭档改变画面',
    Math.max(...gridVivid.map((v, i) => Math.abs(v - gridOff[i]))) > 5,
    `maxΔ=${Math.max(...gridVivid.map((v, i) => Math.abs(v - gridOff[i]))).toFixed(1)}`,
  );
  ok(
    '暗部提亮来自 UnrealBloomPass',
    bestRatio > 1.15 && best > 2.5 && lifted >= 3,
    `bestCell=${bestIdx} bloom=${gridVivid[bestIdx].toFixed(1)} noBloom=${gridNoBloom[bestIdx].toFixed(1)} Δ=${best.toFixed(1)} ratio=${bestRatio.toFixed(3)} liftedCells=${lifted}`,
  );
  await page.evaluate(() => window.__mc.postFx.setPreset('vanilla'));
  await sleep(1000);
  const vanillaState = await page.evaluate(() => ({
    preset: window.__mc.postFx.preset,
    active: window.__mc.postFx.active,
  }));
  ok('原彩档生效', vanillaState.preset === 'vanilla' && vanillaState.active === true);
  await page.evaluate(() => window.__mc.postFx.setPreset('off'));
  await sleep(1200);
  const litBack = await sample(page, 540, 280, 200, 160);
  ok(
    '切回关闭档后画面回到基线',
    Math.abs(litBack.lum - lit.lum) < Math.max(1.5, lit.lum * 0.1),
    `base=${lit.lum.toFixed(1)} back=${litBack.lum.toFixed(1)}`,
  );
  const moodAfter = await page.evaluate(() => {
    const v = window.__mc.sky.visualState();
    return { daylight: v.daylight, weatherDarkness: v.weatherDarkness };
  });
  ok(
    '画面效果切换不改变天空模拟状态',
    moodBefore.daylight === moodAfter.daylight && moodBefore.weatherDarkness === moodAfter.weatherDarkness,
    `before=${JSON.stringify(moodBefore)} after=${JSON.stringify(moodAfter)}`,
  );
  // 移除三个光源，用同一块区域的亮度对比验证「方块光确实在照亮环境」
  await page.evaluate((s) => {
    const mc = window.__mc;
    mc.world.setBlock(s.cx, s.gy + 1, s.cz, 0);
    mc.world.setBlock(s.cx + 2, s.gy + 1, s.cz, 0);
    mc.world.setBlock(s.cx - 2, s.gy + 1, s.cz, 0);
  }, lightScene);
  await waitSettled(page);
  await sleep(900);
  const dark = await sample(page, 540, 280, 200, 160);
  const removed = await page.evaluate((s) => window.__mc.world.getBlockLight(s.cx, s.gy + 1, s.cz), lightScene);
  ok('移除火把后方块光归零', removed === 0, `got=${removed}`);
  ok(
    '火光区域比无火光时更亮',
    lit.lum > dark.lum * 1.15,
    `lit=${lit.lum.toFixed(1)} dark=${dark.lum.toFixed(1)} @${lightScene.cx},${lightScene.cz}`,
  );

  // ---------- 灵动视效水面（v1.6.4）：uVivid 门控 1/0 同实例对照 ----------
  await page.evaluate((s) => {
    const mc = window.__mc;
    mc.sky.dayTime = 0.32; // 与诊断基准同条件（白昼），避免夜间低亮度干扰水面判据
    const { cx, cz, gy } = s;
    const waterId = mc.registry.byNameGet('water').id;
    const stoneId = mc.registry.byNameGet('stone').id;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const x = cx + dx;
        const z = cz + dz;
        for (let y = gy - 2; y <= gy; y++) mc.world.setBlock(x, y, z, 0);
        mc.world.setBlock(x, gy - 2, z, waterId);
        mc.world.setBlock(x, gy - 1, z, waterId);
      }
    }
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        if (Math.abs(dx) === 3 || Math.abs(dz) === 3) {
          mc.world.setBlock(cx + dx, gy, cz + dz, stoneId);
        }
      }
    }
    const p = mc.player.pos;
    const ex = p.x;
    const ey = p.y + 1.62;
    const ez = p.z;
    const dx = cx + 0.5 - ex;
    const dy = gy - 1 - ey;
    const dz = cz + 0.5 - ez;
    mc.player.yaw = Math.atan2(-dx, -dz);
    mc.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }, lightScene);
  await waitSettled(page);
  await sleep(1000);

  // 门控语义：只有 vivid 档拉高 uVivid；vanilla / off / ?water=legacy 均保持 0
  await page.evaluate(() => window.__mc.postFx.setPreset('vanilla'));
  await sleep(1200);
  const uvVanilla = await page.evaluate(() => window.__mc.chunks.waterUniforms.uVivid.value);
  ok('原彩档不启用新水面', uvVanilla < 0.05, `uVivid=${uvVanilla.toFixed(3)}`);

  // vivid 档应启用新水面（uVivid 收敛到 1）；vanilla 档应回落到旧水面（uVivid 收敛到 0）
  await page.evaluate(() => window.__mc.postFx.setPreset('vivid'));
  // 门控按帧收敛，软件渲染帧率低时固定 sleep 不可靠——轮询到位再采样
  await page.waitForFunction('window.__mc.chunks.waterUniforms.uVivid.value > 0.95', { timeout: 30000 });
  const uvVivid = await page.evaluate(() => window.__mc.chunks.waterUniforms.uVivid.value);
  const waterVivid = await sample(page, 520, 260, 240, 240);
  // 切回 vanilla：后处理与水面门控目标都回到 legacy 路径
  await page.evaluate(() => window.__mc.postFx.setPreset('vanilla'));
  await page.waitForFunction('window.__mc.chunks.waterUniforms.uVivid.value < 0.05', { timeout: 30000 });
  const uvOff = await page.evaluate(() => window.__mc.chunks.waterUniforms.uVivid.value);
  const waterNoVivid = await sample(page, 520, 260, 240, 240);
  await page.screenshot({ path: path.join(OUT, 'visual-water-vivid.png') });
  await page.screenshot({ path: path.join(OUT, 'visual-water-novivid.png') });
  ok(
    'vivid 档水面亮度高于 vanilla 档',
    waterVivid.lum > waterNoVivid.lum + 3,
    `vivid=${waterVivid.lum.toFixed(1)} noVivid=${waterNoVivid.lum.toFixed(1)}`,
  );
  ok(
    '新水面不掉颜色丰富度',
    waterVivid.colors >= waterNoVivid.colors * 0.6,
    `novivid=${waterNoVivid.colors} vivid=${waterVivid.colors}`,
  );
  ok('vivid 档门控 uVivid≈1', uvVivid > 0.95, `uVivid=${uvVivid.toFixed(3)}`);
  ok('vanilla 档门控 uVivid≈0', uvOff < 0.05, `uVivid=${uvOff.toFixed(3)}`);
  await page.evaluate(() => window.__mc.postFx.setPreset('off'));
  await sleep(1000);

  const legacyUrl = URL_UNDER_TEST + (URL_UNDER_TEST.includes('?') ? '&' : '?') + 'post=vivid&water=legacy';
  const legacyPage = await browser.newPage();
  await legacyPage.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  legacyPage.on('pageerror', (e) => errors.push(`legacy pageerror: ${e.message}`));
  legacyPage.on('console', (m) => {
    if (m.type() === 'error') errors.push(`legacy console: ${m.text()}`);
  });
  await legacyPage.evaluateOnNewDocument(() => {
    localStorage.clear();
    localStorage.setItem(
      'minecraft-ts-options-v1',
      JSON.stringify({ quality: 'high', dynamicResolution: false, renderDistance: 4, landscapeMode: false }),
    );
    sessionStorage.setItem('mc-ts-new-seed', '2026');
    sessionStorage.setItem('mc-ts-new-mode', 'creative');
  });
  await legacyPage.goto(legacyUrl, { waitUntil: 'load' });
  await legacyPage.waitForFunction('window.__mc !== undefined', { timeout: 30000 });
  await legacyPage.click('.mode-btn[data-mode="creative"]');
  await legacyPage.click('.title-buttons .mc-btn');
  await legacyPage.waitForFunction(
    () => {
      const el = document.querySelector('.create-screen');
      return !!el && getComputedStyle(el).display !== 'none';
    },
    { timeout: 10000 },
  );
  await legacyPage.$eval('.create-seed', (el) => {
    el.value = '2026';
  });
  await legacyPage.click('.create-actions .mc-btn-big');
  await legacyPage.waitForFunction(() => window.__mc?.mode === 'playing', { timeout: 60000 });
  await sleep(2500);
  const legacy = await legacyPage.evaluate(() => ({
    preset: window.__mc.postFx.preset,
    uVivid: window.__mc.chunks.waterUniforms.uVivid.value,
  }));
  ok(
    'water=legacy 时即便 vivid 档也保持旧水面',
    legacy.preset === 'vivid' && legacy.uVivid < 0.05,
    `preset=${legacy.preset} uVivid=${legacy.uVivid.toFixed(3)}`,
  );
  await legacyPage.close();

  // ---------- 方块展示墙（悬空，避免树木/花朵干扰） ----------
  await page.evaluate(() => {
    window.__mc.sky.dayTime = 0.32;
  });
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const yaw = mc.player.yaw;
    const fx = -Math.sin(yaw),
      fz = -Math.cos(yaw);
    const rx = Math.cos(yaw),
      rz = -Math.sin(yaw);
    // 全部内置方块，按材质分组排布
    const names = [
      'grass',
      'dirt',
      'stone',
      'cobblestone',
      'stone_bricks',
      'mossy_cobblestone',
      'gravel',
      'sand',
      'sandstone',
      'ice',
      'obsidian',
      'bricks',
      'oak_log',
      'oak_planks',
      'spruce_planks',
      'birch_planks',
      'crafting_table',
      'glass',
      'glowstone',
      'torch',
      'jack_o_lantern',
      'tnt',
      'snow',
      'coal_ore',
      'iron_ore',
      'gold_ore',
      'diamond_ore',
      'white_wool',
      'red_wool',
      'blue_wool',
      'yellow_wool',
      'orange_wool',
      'green_wool',
      'purple_wool',
      'black_wool',
      'oak_leaves',
      'red_mushroom',
      'brown_mushroom',
      'dead_bush',
      'copper_ore',
      'emerald_ore',
      'lapis_ore',
      'redstone_ore',
      'clay',
      'podzol',
      'granite',
      'cactus',
      'sugar_cane',
      'fern',
      'pumpkin',
      'bookshelf',
      'lavender',
      'edelweiss',
      'ghost_flower',
      'moonflower',
      'duckweed',
      'sea_anemone',
    ];
    const baseY = Math.floor(p.y) + 16;
    const wallDist = 7;
    const cols = 8;
    const rows = Math.ceil(names.length / cols);
    for (let i = 0; i < names.length; i++) {
      const col = i % cols,
        row = (i / cols) | 0;
      const x = Math.floor(p.x + fx * wallDist + rx * (col - (cols - 1) / 2));
      const z = Math.floor(p.z + fz * wallDist + rz * (col - (cols - 1) / 2));
      mc.world.setBlock(x, baseY + row, z, mc.registry.byNameGet(names[i]).id);
    }
    // 飞到墙中心高度、正对墙面，背景只剩天空
    const centerY = baseY + rows / 2;
    mc.player.fly = true;
    mc.player.pos.y = centerY - 1.62;
    mc.player.vel.set(0, 0, 0);
    mc.player.pitch = 0;
  });
  await waitSettled(page);
  await sleep(900);
  const wall = await sample(page, 380, 170, 520, 400);
  await page.screenshot({ path: path.join(OUT, 'visual-blocks.png') });
  ok('方块展示墙颜色丰富', wall.colors > 60, `distinct=${wall.colors}`);

  // ---------- N1 横屏兜底 / N2 PE 触屏 / N5 提示安全区 ----------
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
  ok('N1 PWA 清单锁定横屏', manifest.orientation === 'landscape', `orientation=${manifest.orientation}`);
  const distHtml = fs.readFileSync(path.join(ROOT, 'dist', 'index.html'), 'utf8');
  ok('N1 单文件产物包含旋转引导', distHtml.includes('rotate-gate'));

  const gateState = await page.evaluate(() => {
    const el = document.getElementById('rotate-gate');
    if (!el) return null;
    el.hidden = false;
    const shown = !el.hidden;
    el.querySelector('.rotate-gate-play')?.click();
    return { shown, dismissed: el.hidden, icon: !!el.querySelector('svg') };
  });
  ok(
    'N1 旋转引导可显示且「仍要游玩」可关闭',
    !!gateState && gateState.shown && gateState.dismissed && gateState.icon,
    JSON.stringify(gateState),
  );

  const pe = await page.evaluate(() => {
    const host = document.createElement('div');
    host.className = 'touch-ui';
    host.innerHTML =
      '<div class="joy-zone joy-zone--pe"><div class="joy-base joy-base--pe"><div class="joy-knob joy-knob--pe"></div></div></div>' +
      '<button class="tbtn tbtn--pe tbtn-jump" data-role="jump" data-icon="jump" aria-label="跳跃"></button>';
    document.body.appendChild(host);
    const btn = host.querySelector('.tbtn--pe');
    const base = host.querySelector('.joy-base--pe');
    const knob = host.querySelector('.joy-knob--pe');
    const bs = getComputedStyle(btn),
      bass = getComputedStyle(base),
      ks = getComputedStyle(knob);
    const rect = btn.getBoundingClientRect();
    const out = {
      radius: parseFloat(bs.borderRadius),
      width: rect.width,
      height: rect.height,
      baseRadius: parseFloat(bass.borderRadius),
      baseWidth: base.getBoundingClientRect().width,
      knobRadius: parseFloat(ks.borderRadius),
    };
    host.remove();
    return out;
  });
  ok(
    'N2 动作为圆角方形且命中区 ≥44×44',
    pe.radius >= 6 && pe.width >= 44 && pe.height >= 44,
    `radius=${pe.radius}px ${pe.width}×${pe.height}`,
  );
  ok(
    'N2 摇杆为方形底盘 + 圆形拇指盘',
    pe.baseRadius >= 8 && pe.baseWidth >= 100 && pe.knobRadius >= 20,
    `base=${pe.baseRadius}px/${pe.baseWidth}px knob=${pe.knobRadius}px`,
  );

  const noteLayout = await page.evaluate(() => {
    const note = document.querySelector('.save-note');
    const hotbar = document.querySelector('.hotbar');
    if (!note || !hotbar) return null;
    note.textContent = '已自动保存于 20:59';
    note.classList.add('show');
    const a = note.getBoundingClientRect();
    const b = hotbar.getBoundingClientRect();
    return {
      gap: b.top - a.bottom,
      height: a.height,
      overflow: note.scrollWidth > note.clientWidth + 1,
    };
  });
  ok(
    'N5 保存提示与快捷栏垂直间距 ≥8px',
    !!noteLayout && noteLayout.gap >= 8,
    `gap=${noteLayout ? noteLayout.gap.toFixed(1) : 'n/a'}px`,
  );
  ok(
    'N5 长提示不换行溢出',
    !!noteLayout && !noteLayout.overflow && noteLayout.height < 24,
    `height=${noteLayout ? noteLayout.height.toFixed(1) : 'n/a'}px`,
  );

  const miningStyle = await page.evaluate(() => {
    const bar = document.querySelector('.mining-bar');
    if (!bar) return null;
    const s = getComputedStyle(bar);
    return { width: parseFloat(s.width), opacity: parseFloat(s.opacity) };
  });
  ok(
    'N3 绿条已弱化为辅助反馈',
    !!miningStyle && miningStyle.width <= 96 && miningStyle.opacity <= 0.6,
    JSON.stringify(miningStyle),
  );

  ok('图形测试无运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();
} catch (e) {
  ok('图形测试脚本未崩溃', false, e.message);
} finally {
  await browser.close();
}

const failures = results.filter((r) => !r.pass).length;
fs.writeFileSync(path.join(OUT, 'visual-results.json'), JSON.stringify({ results, failures, errors }, null, 2));
console.log(`\n图形测试：${results.length - failures}/${results.length} 通过`);
process.exit(failures ? 1 : 0);
