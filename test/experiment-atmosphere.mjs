/**
 * 光影重塑受控实验（2026-12-20）——不挂 verify，改动后按需手动执行。
 *
 * 同页 ABBA：legacy#1 → refined#1 → refined#2 → legacy#2，四个时刻（正午 / 黎明 / 黄昏 / 深夜）。
 * 翻转变量是 `sky.refined`：legacy = 改造前的两条插值曲线，refined = 关键帧大气模型。
 * 每个 arm 采集：整帧降采样签名（MAD 用）、全帧亮度 / 颜色数、Sky.visualState 快照、截图。
 *
 * 判据（任一不满足即非零退出）：
 *   1. 场景一致性：四轮的分辨率 / 三角形数 / draw calls 完全相同；
 *   2. 噪声底：同一 arm 重复测量（legacy#1↔legacy#2、refined#1↔refined#2）MAD 必须为 0；
 *   3. 信号：refined 与 legacy 的 MAD 显著高于噪声底，且画面确实改变；
 *   4. 状态：正午无月光、深夜月光接替日照且夜空更暗。
 *
 * 用法：npm run test:experiment-atmosphere
 * 产物：test/artifacts/atmosphere-exp/{arm}-{scene}.png + atmosphere-exp-results.json
 *
 * 只固定画质（high、关闭动态分辨率）：MAD 只有在四轮同分辨率时才可解释。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'artifacts', 'atmosphere-exp');
const CHROME =
  process.env.CHROME_PATH ??
  ['/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/local/bin/chromium', '/usr/bin/google-chrome'].find((p) =>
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

/** ABBA：同 arm 两次测量之差即噪声底 */
const ROUNDS = [
  { key: 'legacy1', refined: false },
  { key: 'refined1', refined: true },
  { key: 'refined2', refined: true },
  { key: 'legacy2', refined: false },
];

const SCENES = [
  { key: 'day', dayTime: 0.32 },
  { key: 'dawn', dayTime: 0.27 },
  { key: 'dusk', dayTime: 0.74 },
  { key: 'night', dayTime: 0.9 },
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

/** 整帧降采样签名（160×90 平均色）+ 亮度 / 颜色数 */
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

const mad = (a, b) => {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    console.error(`[mad] 签名不可比：len ${a?.length} vs ${b?.length}`);
    return Number.NaN;
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};

/** 等区块收敛：脏队列 / 在途任务为空，且网格数追平生成数 */
const waitSettled = async (page, timeout = 45000) => {
  const deadline = Date.now() + timeout;
  let same = 0;
  let last = null;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => ({
      dirty: window.__mc.world.dirty.size,
      mesh: window.__mc.chunks.meshCount,
      gen: window.__mc.world.chunks.size,
      busy: window.__mc.chunks.workerBusy.reduce((a, b) => a + b, 0),
    }));
    const frozen =
      st.dirty === 0 && st.busy === 0 && st.mesh >= st.gen - 1 && last && st.mesh === last.mesh && st.gen === last.gen;
    last = st;
    same = frozen ? same + 1 : 0;
    if (same >= 3) return st;
    await sleep(200);
  }
  return null;
};

const results = [];
const errors = [];
const gates = [];
const gate = (name, pass, detail = '') => {
  gates.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  const step = (msg) => console.log(`  · ${msg}`);
  step('打开页面');
  await page.goto(URL_UNDER_TEST, { waitUntil: 'load' });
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
  step('进入创造模式并建世界');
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
  step('等待世界加载');
  // 新世界会整页重载，等待期间 window.__mc 可能短暂不存在：用可选链判据
  await page.waitForFunction('window.__mc?.mode === "playing"', { timeout: 120000 });
  await page.evaluate(() => {
    window.__mc.chunks.setRenderDistance(4);
    window.__mc.sky.dayLength = 1000000;
  });
  step('等待区块收敛');
  const settled = await waitSettled(page);
  if (!settled) throw new Error('区块流式加载未在超时内收敛');

  // 冻结：停掉全部调度槽位（区块 / 天空 / 玩家 / 粒子都会改画面），
  // 之后每次取样手工推一次 sky.update(0, 0)，把昼夜与云 / 星相位钉死。
  await page.evaluate(() => {
    const mc = window.__mc;
    for (const s of mc.schedulerStats().slots) mc.scheduler.setEnabled(s.name, false);
    mc.sky.localTime = 0;
    mc.sky.weather = null; // 隔离天气：只比较光影模型本身
    mc.chunks.waterTime.value = 0;
    mc.player.yaw = 0.65;
    mc.player.pitch = -0.06;
    mc.player.vel.set(0, 0, 0);
  });

  /** 应用某一 arm 的某时刻：推一次天空 + 同步区块光照 uniform */
  const applyArm = async (scene, round) => {
    await page.evaluate(
      ({ dayTime, refined }) => {
        const mc = window.__mc;
        mc.sky.dayTime = dayTime;
        mc.sky.refined = refined;
        mc.sky.update(0, 0);
        mc.chunks.lightUniform.value = mc.sky.lightBase;
        mc.chunks.sunTint.value.copy(mc.sky.sunTint);
      },
      { dayTime: scene.dayTime, refined: round.refined },
    );
    await sleep(350);
  };

  const sceneState = new Map();
  for (const scene of SCENES) {
    for (const round of ROUNDS) {
      await applyArm(scene, round);
      const sig = await grabSignature(page);
      const state = await page.evaluate(() => window.__mc.sky.visualState());
      const info = await page.evaluate(() => {
        const mc = window.__mc;
        let verts = 0;
        for (const mm of mc.chunks.meshes.values()) {
          for (const ch of ['opaque', 'emissive', 'transparent', 'water']) {
            if (mm[ch]) verts += mm[ch].geometry.attributes.position.count;
          }
        }
        return {
          scale: mc.engine.qualityScale,
          verts,
          triangles: mc.engine.renderer?.info?.render?.triangles ?? -1,
          calls: mc.engine.renderer?.info?.render?.calls ?? -1,
          yaw: mc.player.yaw,
          pitch: mc.player.pitch,
        };
      });
      const shot = path.join(OUT, `${round.key}-${scene.key}.png`);
      await page.screenshot({ path: shot });
      if (!sceneState.has(scene.key)) sceneState.set(scene.key, []);
      sceneState.get(scene.key).push({ arm: round.key, sig, state, info });
      results.push({
        scene: scene.key,
        arm: round.key,
        refined: round.refined,
        dayTime: scene.dayTime,
        lum: sig.lum,
        colors: sig.colors,
        width: sig.w,
        height: sig.h,
        ...info,
        state,
        signature: sig.sig,
      });
      console.log(
        `${scene.key.padEnd(5)} ${round.key.padEnd(8)} lum=${sig.lum.toFixed(1).padStart(6)} colors=${String(sig.colors).padStart(5)} q=${info.scale} verts=${info.verts} sky=${state.skyTop.toString(16)}/${state.skyHorizon.toString(16)} moon=${state.moonIntensity.toFixed(2)} fog=${state.fogNear.toFixed(1)}..${state.fogFar.toFixed(1)}`,
      );
    }
  }

  // ---------- 闸门 1：四轮场景一致（分辨率 / 三角形 / draw calls / 视角） ----------
  for (const [sceneKey, rows] of sceneState) {
    const first = rows[0];
    const same =
      rows.every(
        (r) =>
          r.sig.w === first.sig.w &&
          r.sig.h === first.sig.h &&
          r.info.verts === first.info.verts &&
          r.info.scale === first.info.scale &&
          r.info.yaw === first.info.yaw &&
          r.info.pitch === first.info.pitch,
      ) && first.info.verts > 0;
    gate(`场景一致 ${sceneKey}`, same, `${first.sig.w}×${first.sig.h} verts=${first.info.verts} q=${first.info.scale}`);
  }

  // ---------- 闸门 2/3：噪声底与信号 ----------
  for (const [sceneKey, rows] of sceneState) {
    const by = Object.fromEntries(rows.map((r) => [r.arm, r]));
    const noise = Math.max(mad(by.legacy1.sig.sig, by.legacy2.sig.sig), mad(by.refined1.sig.sig, by.refined2.sig.sig));
    const signal =
      (mad(by.refined1.sig.sig, by.legacy1.sig.sig) +
        mad(by.refined1.sig.sig, by.legacy2.sig.sig) +
        mad(by.refined2.sig.sig, by.legacy1.sig.sig) +
        mad(by.refined2.sig.sig, by.legacy2.sig.sig)) /
      4;
    gate(`噪声底为零 ${sceneKey}`, noise === 0, `noiseMAD=${noise.toFixed(3)}`);
    gate(
      `信号高于噪声底 ${sceneKey}`,
      signal > Math.max(0.8, noise * 3),
      `signalMAD=${signal.toFixed(3)} noise=${noise.toFixed(3)}`,
    );
    results.push({ summary: { scene: sceneKey, noiseMAD: noise, signalMAD: signal } });
  }

  // ---------- 闸门 4：模型状态（不依赖像素，防止「只换了色但光没变」） ----------
  const s = (sceneKey, arm) => sceneState.get(sceneKey).find((r) => r.arm === arm).state;
  const lumHex = (hex) => 0.2126 * ((hex >> 16) & 0xff) + 0.7152 * ((hex >> 8) & 0xff) + 0.0722 * (hex & 0xff);
  gate(
    '正午无月光',
    s('day', 'refined1').moonIntensity < 0.01,
    `moon=${s('day', 'refined1').moonIntensity.toFixed(3)}`,
  );
  gate(
    '深夜月光接替日照',
    s('night', 'refined1').moonIntensity > 0.15 && s('night', 'legacy1').moonIntensity === 0,
    `refined=${s('night', 'refined1').moonIntensity.toFixed(2)} legacy=${s('night', 'legacy1').moonIntensity.toFixed(2)}`,
  );
  gate(
    '深夜夜空更暗（压深夜色调）',
    lumHex(s('night', 'refined1').skyTop) < lumHex(s('night', 'legacy1').skyTop),
    `refined=${lumHex(s('night', 'refined1').skyTop).toFixed(1)} legacy=${lumHex(s('night', 'legacy1').skyTop).toFixed(1)}`,
  );
  gate(
    '正午天穹比旧曲线更深一档（编码修正后不再发白）',
    lumHex(s('day', 'refined1').skyTop) < lumHex(s('day', 'legacy1').skyTop),
    `refined=${s('day', 'refined1').skyTop.toString(16)} legacy=${s('day', 'legacy1').skyTop.toString(16)}`,
  );
  gate(
    '黄昏世界随太阳高度压暗',
    s('dusk', 'refined1').sunIntensityBase < s('dusk', 'legacy1').sunIntensityBase * 0.5,
    `refined=${s('dusk', 'refined1').sunIntensityBase.toFixed(2)} legacy=${s('dusk', 'legacy1').sunIntensityBase.toFixed(2)}`,
  );
  gate(
    '黎明与黄昏地平线分色',
    s('dawn', 'refined1').skyHorizon !== s('dusk', 'refined1').skyHorizon,
    `dawn=${s('dawn', 'refined1').skyHorizon.toString(16)} dusk=${s('dusk', 'refined1').skyHorizon.toString(16)}`,
  );

  gate('实验无运行时错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();
} catch (e) {
  gate('实验脚本未崩溃', false, e.message);
} finally {
  await browser.close();
}

const failures = gates.filter((g) => !g.pass).length;
fs.writeFileSync(
  path.join(OUT, 'atmosphere-exp-results.json'),
  JSON.stringify({ gates, failures, results, errors }, null, 2),
);
console.log(`\n光影实验：${gates.length - failures}/${gates.length} 闸门通过`);
process.exit(failures ? 1 : 0);
