/**
 * 后处理受控实验（v1.6.4「流光」）——不挂 verify，改动后按需手动执行。
 *
 * 同页 ABBA：off#1 → vanilla → off#2 → vivid，三个场景（白昼 / 夜晚火光 / 湖泊白天与黑夜）。
 * 湖泊组同时检验「灵动视效」水面升级：vivid 档 uVivid 门控为 1，其余档为 0。
 * 每轮采集：整帧降采样签名（用于 MAD）、全帧亮度 / 颜色数、2 秒帧率、当前渲染分辨率倍率。
 * 输出：test/artifacts/post-exp/exp-{round}-{scene}.png + post-exp-results.json。
 *
 * 用法：npm run build && node test/experiment-post.mjs
 *
 * 只固定画质（high、关闭动态分辨率）：MAD 只有在四轮同分辨率时才可解释。
 * governor 启用时的帧率兜底是另一口径，需在真实设备上人工验证（本脚本不产出结论）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'artifacts', 'post-exp');
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  ) ??
  '/usr/local/bin/chromium';
const URL_UNDER_TEST = process.env.MC_URL ?? `file://${path.join(ROOT, 'dist', 'index.html')}`;
const HEADLESS = process.env.MC_HEADLESS !== '0';
const GL_BASE = ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'];
const GL_ARGS =
  (process.env.MC_GL ?? 'swiftshader') === 'desktop'
    ? [...GL_BASE, '--use-gl=desktop']
    : [...GL_BASE, '--use-gl=angle', '--use-angle=swiftshader'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/** 轮次：ABBA（off#1 / vanilla / off#2 / vivid），off#1↔off#2 之差即噪声底 */
const ROUNDS = [
  { key: 'off1', preset: 'off' },
  { key: 'vanilla', preset: 'vanilla' },
  { key: 'off2', preset: 'off' },
  { key: 'vivid', preset: 'vivid' },
];

/** 场景：固定时段与视角；夜晚火光场景另建光源，湖泊组另建人工水池 */
const SCENES = [
  { key: 'day', dayTime: 0.32, yaw: 0.65, pitch: -0.06 },
  { key: 'night', dayTime: 0.9, yaw: null, pitch: null },
  { key: 'lake-day', dayTime: 0.32, lake: true },
  { key: 'lake-night', dayTime: 0.9, lake: true },
];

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

/** 整帧降采样签名（160×90 平均色），用于轮次间 MAD 对比 */
const grabSignature = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          const canvas = document.querySelector('canvas');
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          const w = gl.drawingBufferWidth;
          const h = gl.drawingBufferHeight;
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          const GW = 160;
          const GH = 90;
          const sig = [];
          let lum = 0;
          const colors = new Set();
          for (let gy = 0; gy < GH; gy++) {
            for (let gx = 0; gx < GW; gx++) {
              const x0 = Math.floor((gx * w) / GW);
              const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * w) / GW));
              const y0 = Math.floor((gy * h) / GH);
              const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * h) / GH));
              let r = 0;
              let g = 0;
              let b = 0;
              let n = 0;
              for (let y = y0; y < y1; y += 4) {
                for (let x = x0; x < x1; x += 4) {
                  const i = (y * w + x) * 4;
                  r += buf[i];
                  g += buf[i + 1];
                  b += buf[i + 2];
                  lum += 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
                  colors.add(`${buf[i]},${buf[i + 1]},${buf[i + 2]}`);
                  n++;
                }
              }
              sig.push(Math.round(r / n), Math.round(g / n), Math.round(b / n));
            }
          }
          resolve({ w, h, sig, lum: lum / (w * h), colors: colors.size });
        });
      }),
  );

/** 2 秒实跑帧率 */
const measureFps = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        let frames = 0;
        const t0 = performance.now();
        const loop = () => {
          frames++;
          const elapsed = performance.now() - t0;
          if (elapsed < 2000) requestAnimationFrame(loop);
          else resolve(Math.round((frames / elapsed) * 1000));
        };
        requestAnimationFrame(loop);
      }),
  );

const mad = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    console.error(`[mad] 签名不可比：len ${a?.length} vs ${b?.length}`);
    return Number.NaN;
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};

const errors = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
  // 固定画质档（默认）或 auto + 动态分辨率：四轮保持一致，MAD 才有可比性
  await page.evaluateOnNewDocument(() => {
    localStorage.clear();
    localStorage.setItem(
      'minecraft-ts-options-v1',
      JSON.stringify({ quality: 'high', dynamicResolution: false, renderDistance: 4, landscapeMode: false }),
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
  await page.waitForFunction('window.__mc.mode === "playing"', { timeout: 60000 });
  await page.evaluate(() => {
    window.__mc.chunks.setRenderDistance(4);
    window.__mc.sky.dayLength = 1000000;
  });

  // 夜晚火光场景的地面与光源（一次性搭建，四轮共用同一场景）
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const fx = -Math.sin(mc.player.yaw);
    const fz = -Math.cos(mc.player.yaw);
    const cx = Math.floor(p.x + fx * 4);
    const cz = Math.floor(p.z + fz * 4);
    const gy = mc.world.surfaceHeight(cx, cz);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const x = cx + dx;
        const z = cz + dz;
        mc.world.setBlock(x, mc.world.surfaceHeight(x, z), z, mc.registry.byNameGet('stone').id);
      }
    }
    mc.world.setBlock(cx, gy + 1, cz, mc.registry.byNameGet('torch').id);
    mc.world.setBlock(cx + 2, gy + 1, cz, mc.registry.byNameGet('jack_o_lantern').id);
    mc.world.setBlock(cx - 2, gy + 1, cz, mc.registry.byNameGet('glowstone').id);
  });

  // 湖泊场景：侧向人工水池（四轮共用；池体远离主场景，避免遮挡既有构图）
  await page.evaluate(() => {
    const mc = window.__mc;
    const p = mc.player.pos;
    const cx = Math.floor(p.x) + 11;
    const cz = Math.floor(p.z) - 7;
    const gy = mc.world.surfaceHeight(cx, cz);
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
    window.__lakeCenter = { x: cx + 0.5, y: gy - 1, z: cz + 0.5 };
  });
  await sleep(3500);

  /** 应用轮次预设（页面内直接切档，避免重载引入噪声） */
  const applyPreset = async (preset) => {
    await page.evaluate((p) => window.__mc.postFx.setPreset(p), preset);
    await sleep(700);
  };

  const results = {};
  for (const scene of SCENES) {
    await page.evaluate((s) => {
      const mc = window.__mc;
      mc.sky.dayTime = s.dayTime;
      if (s.lake) {
        // 飞到湖心斜上方俯视：让水面铺满画面主体，实验指标不被远景稀释
        const c = window.__lakeCenter;
        mc.player.fly = true;
        mc.player.pos.set(c.x - 6, c.y + 4.5, c.z + 6);
        mc.player.vel.set(0, 0, 0);
        const ex = mc.player.pos.x;
        const ey = mc.player.pos.y + 1.62;
        const ez = mc.player.pos.z;
        const dx = c.x - ex;
        const dy = c.y + 0.5 - ey;
        const dz = c.z - ez;
        mc.player.yaw = Math.atan2(-dx, -dz);
        mc.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      } else if (s.yaw !== null) {
        mc.player.yaw = s.yaw;
        mc.player.pitch = s.pitch;
      } else {
        // 夜晚场景：面向火把方向（与 visual-check 同法）
        const p = mc.player.pos;
        const cx = Math.floor(p.x - Math.sin(mc.player.yaw) * 4) + 0.5;
        const cz = Math.floor(p.z - Math.cos(mc.player.yaw) * 4) + 0.5;
        const gy = mc.world.surfaceHeight(Math.floor(cx), Math.floor(cz)) + 1;
        const ex = p.x;
        const ey = p.y + 1.62;
        const ez = p.z;
        const dx = cx - ex;
        const dy = gy - ey;
        const dz = cz - ez;
        mc.player.yaw = Math.atan2(-dx, -dz);
        mc.player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      }
    }, scene);
    await sleep(600);

    for (const round of ROUNDS) {
      await applyPreset(round.preset);
      const sig = await grabSignature(page);
      const fps = await measureFps(page);
      const shot = path.join(OUT, `exp-${round.key}-${scene.key}.png`);
      await page.screenshot({ path: shot });
      const q = await page.evaluate(() => ({
        scale: window.__mc.engine.qualityScale,
        active: window.__mc.postFx.active,
        preset: window.__mc.postFx.preset,
      }));
      results[`${round.key}:${scene.key}`] = {
        round: round.key,
        scene: scene.key,
        preset: round.preset,
        fps,
        lum: sig.lum,
        colors: sig.colors,
        qualityScale: q.scale,
        active: q.active,
        signature: sig.sig,
      };
      console.log(
        `${round.key.padEnd(8)} ${scene.key.padEnd(6)} fps=${String(fps).padStart(3)} lum=${sig.lum.toFixed(1).padStart(6)} colors=${String(sig.colors).padStart(5)} q=${q.scale}`,
      );
    }
  }

  // ---- 对比结论（原始数据落盘，阈值判断留给人 / CI 决策）----
  const cmp = (a, b) => mad(results[a].signature, results[b].signature);
  const summary = {
    noiseFloor: {
      day: cmp('off1:day', 'off2:day'),
      night: cmp('off1:night', 'off2:night'),
      lakeDay: cmp('off1:lake-day', 'off2:lake-day'),
      lakeNight: cmp('off1:lake-night', 'off2:lake-night'),
    },
    vanillaVsOff: {
      day: cmp('vanilla:day', 'off1:day'),
      night: cmp('vanilla:night', 'off1:night'),
      lakeDay: cmp('vanilla:lake-day', 'off1:lake-day'),
      lakeNight: cmp('vanilla:lake-night', 'off1:lake-night'),
    },
    vividVsOff: {
      day: cmp('vivid:day', 'off1:day'),
      night: cmp('vivid:night', 'off1:night'),
      lakeDay: cmp('vivid:lake-day', 'off1:lake-day'),
      lakeNight: cmp('vivid:lake-night', 'off1:lake-night'),
    },
    fpsCostVivid: {
      day: results['vivid:day'].fps - results['off1:day'].fps,
      night: results['vivid:night'].fps - results['off1:night'].fps,
      lakeDay: results['vivid:lake-day'].fps - results['off1:lake-day'].fps,
      lakeNight: results['vivid:lake-night'].fps - results['off1:lake-night'].fps,
    },
    // 水面专属观感：vivid 相对 off 的整帧亮度差（含调色与水面，正值应明显大于噪声底）
    lakeLumDeltaVivid: {
      day: results['vivid:lake-day'].lum - results['off1:lake-day'].lum,
      night: results['vivid:lake-night'].lum - results['off1:lake-night'].lum,
    },
    errors,
  };
  fs.writeFileSync(path.join(OUT, 'post-exp-results.json'), JSON.stringify({ summary, results }, null, 2));
  console.log('\n===== 摘要 =====');
  console.log(JSON.stringify(summary, null, 2));

  // ---- 受控实验有效性闸门（docs/experience/experiment-diagnostics.md）----
  const NF_GATE = 1.5; // 两轮 off 之间的帧间差，应远小于 effect 差异
  const requiredRounds = ['off1', 'vanilla', 'off2', 'vivid'];
  const requiredScenes = ['day', 'night'];
  const qScales = new Set(Object.values(results).map((r) => (r && r.q ? r.q.scale : null)));
  if (qScales.size !== 1 || !qScales.has(1)) {
    errors.push(
      `实验门禁失败：qScale 不统一或不等于 1（${[...qScales].join(', ')}），四轮 MAD 不可比，请固定画质并关闭动态分辨率`,
    );
  }
  if (typeof summary.noiseFloor.day === 'number' && summary.noiseFloor.day > NF_GATE) {
    errors.push(`实验门禁失败：白昼噪声底 ${summary.noiseFloor.day.toFixed(2)} 超过阈值 ${NF_GATE}，场景未稳定`);
  }
  if (typeof summary.noiseFloor.night === 'number' && summary.noiseFloor.night > NF_GATE) {
    errors.push(`实验门禁失败：夜晚噪声底 ${summary.noiseFloor.night.toFixed(2)} 超过阈值 ${NF_GATE}，场景未稳定`);
  }
  for (const r of requiredRounds) {
    for (const s of requiredScenes) {
      if (!results[`${r}:${s}`]) {
        errors.push(`实验门禁失败：缺少场景 ${r}:${s}`);
      }
    }
  }
  console.log(
    `[experiment-post] 门禁：qScale=${[...qScales].join(',')} noiseFloor(day=${summary.noiseFloor.day.toFixed(2)},night=${summary.noiseFloor.night.toFixed(2)}) gate=${NF_GATE}`,
  );
  if (errors.length) {
    console.error(`\n运行期错误 ${errors.length} 条：`);
    for (const e of errors) console.error(` - ${e}`);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
