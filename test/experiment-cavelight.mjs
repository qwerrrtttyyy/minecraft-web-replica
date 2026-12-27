/**
 * 深岩之脉 P2：彩色光源受控实验（离线、确定性、零 GPU）。
 *
 * 复现：node --experimental-strip-types test/experiment-cavelight.mjs
 * 同页 A/B/A′ 四轮：legacy1 / refined1 / refined2 / legacy2，同 arm 两次测量噪声底必须为 0。
 * 口径沿用 docs/EXPERIMENTS.md §18：signalMAD > max(0.8, 3 × noise) 才算有信号；
 * 墙钟只作观察量，不进任何门禁（TST-006）。
 *
 * 注意：本实验测的是**色表纯函数**（CPU 与 GLSL 同源），不是浏览器逐像素画面；
 * 真机 / 浏览器实景数据留 shader 接线后复测（EXP-005）。
 */

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

const loader = [
  'export async function resolve(s, c, n) {',
  "if (s.startsWith('.')) {",
  '  try { return await n(s, c); }',
  "  catch (e) { if (e.code === 'ERR_MODULE_NOT_FOUND') return n(s + '.ts', c); throw e; }",
  '}',
  'return n(s, c); }',
].join('\n');
register('data:text/javascript,' + encodeURIComponent(loader), pathToFileURL('./'));

const T = await import('../src/gfx/caveLightTint.ts');
const CL = await import('../src/world/caveLayers.ts');

/** 采样格：52 个高度 × 8 组世界坐标，覆盖三条带与两处边界过渡 */
const SAMPLES = [];
for (let y = 1; y < CL.CAVE_LAYERS[0].maxY; y++) {
  for (let k = 0; k < 8; k++) SAMPLES.push([y, k * 37 - 130, k * 53 - 200]);
}

/** 0~255 色差 MAD：arm 已是 ×255 取整的 8 位色值，直接算平均绝对差 */
function signalMad(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i][0] - b[i][0]) + Math.abs(a[i][1] - b[i][1]) + Math.abs(a[i][2] - b[i][2]);
  }
  return sum / (a.length * 3);
}

/** 一个 arm：同 daylight 下，对每个采样点算方块光色（×255，取整便于逐位比较） */
function arm(enabled, daylight) {
  return SAMPLES.map(([y, x, z]) => {
    const t = T.caveBlockTint(y + ((x ^ z) & 1) * 0, daylight, enabled);
    return t.map((v) => Math.round(v * 255));
  });
}

/** 确定性签名（FNV-1a over 展平的 0~255 整数） */
function signature(a) {
  let h = 0x811c9dc5;
  for (const row of a) for (const v of row) {
    h ^= v;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const NIGHT = 0;
const DAY = 1;
const legacy1 = arm(false, NIGHT);
const refined1 = arm(true, NIGHT);
const refined2 = arm(true, NIGHT);
const legacy2 = arm(false, NIGHT);

const noise = signalMad(refined1, refined2);
const signal = signalMad(legacy1, refined1);
const legacyNoise = signalMad(legacy1, legacy2);
const gate = noise === 0 && legacyNoise === 0 && signal > Math.max(0.8, 3 * noise);

/** 白昼回中性：与 legacy 白天基色差必须极小 */
const dayLegacy = arm(false, DAY);
const dayRefined = arm(true, DAY);
const dayMad = signalMad(dayLegacy, dayRefined);

/** 带边界连续：相邻高度色差上界（过渡宽度 1.5 格，不应出现硬接缝） */
let maxStep = 0;
let maxStepY = -1;
for (let y = 2; y < CL.CAVE_LAYERS[0].maxY; y++) {
  const a = T.caveTintAt(y - 1);
  const b = T.caveTintAt(y);
  const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) * 255;
  if (d > maxStep) {
    maxStep = d;
    maxStepY = y;
  }
}

/** 三带主色：各取代表高度，验证色相分离 */
const bands = {
  dripstone: T.caveTintAt(40).map((v) => +v.toFixed(3)),
  fungal: T.caveTintAt(16).map((v) => +v.toFixed(3)),
  core: T.caveTintAt(4).map((v) => +v.toFixed(3)),
};

/** 成本：列路径与色表混合的 min-of-5（只作观察量） */
function bench() {
  const run = () => {
    let acc = 0;
    for (const [y] of SAMPLES) {
      const t = T.caveBlockTint(y, NIGHT, true);
      acc += t[0] + t[1] * 2 + t[2] * 3;
    }
    return acc;
  };
  const base = run();
  let min = Infinity;
  for (let n = 0; n < 5; n++) {
    const t = performance.now();
    if (run() !== base) throw new Error('色表不确定');
    min = Math.min(min, performance.now() - t);
  }
  return { ms: min, acc: base };
}

const result = {
  samples: SAMPLES.length,
  arms: {
    legacy1: signature(legacy1),
    refined1: signature(refined1),
    refined2: signature(refined2),
    legacy2: signature(legacy2),
  },
  noiseMAD: noise,
  legacyNoiseMAD: legacyNoise,
  signalMAD: signal,
  gate: gate ? 'PASS' : 'FAIL',
  dayMAD: dayMad,
  boundaryContinuity: { maxStep255: +maxStep.toFixed(3), atY: maxStepY },
  bands,
  cost: bench(),
  glslConstants: T.caveLightGlslConstants(),
};
console.log(JSON.stringify(result, null, 2));
if (!gate) process.exitCode = 1;
