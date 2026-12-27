/**
 * 深岩之脉 P5：暗适应曲线与 HUD 写入节流受控实验（离线、确定性、零 DOM）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-sense.mjs
 * 模拟 60fps × 20 秒：0~8s 地下、8~14s 地表、14~20s 再入地下。
 * 统计「感知调用数」「veil 量化变化数（≈DOM opacity 写入）」「横幅文案变化数」，
 * 验证节流确实把逐帧 DOM 写入压到极低比例，且曲线可逐位复现。
 *
 * 墙钟只作观察量，不进门禁（TST-006 / EXP-007）。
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

const T = await import('../src/world/deepstoneSense.ts');

const DT = 1 / 60;
const FRAMES = 1200;
const SEED = 2028;
function run() {
  // 每次 run 用新缓冲：adapt 是调用方持有的状态，模块本身无状态。
  // 复用上一轮的缓冲会带上一次末尾的进度，得到不同曲线（这正是契约，不是 bug）。
  const buf = T.makeDeepstoneSenseBuffer();
  let veilWrites = 0;
  let bannerWrites = 0;
  let lastStep = -1;
  let lastBanner = '';
  let checksum = 0;
  const samples = [];
  for (let f = 0; f < FRAMES; f++) {
    const t = f * DT;
    const y = t < 8 || t >= 14 ? 30 : 70;
    const s = T.senseDeepstoneInto(buf, SEED, 40, y, -12, DT, buf.result.adapt);
    const step = T.veilStep(s.veil);
    if (step !== lastStep) {
      veilWrites++;
      lastStep = step;
    }
    if (s.banner !== lastBanner) {
      bannerWrites++;
      lastBanner = s.banner;
    }
    checksum = (checksum + Math.round(s.adapt * 1e6) + Math.round(s.veil * 1e6)) | 0;
    if (f % 120 === 0 || f === FRAMES - 1) {
      samples.push({ t: +t.toFixed(2), y, layer: s.layer, adapt: +s.adapt.toFixed(4), veil: +s.veil.toFixed(4) });
    }
  }
  return { veilWrites, bannerWrites, checksum, samples };
}

const a = run();
const b = run();
const deterministic = JSON.stringify(a) === JSON.stringify(b);

/** 成本：同 1200 帧的 min-of-5（只作观察量） */
function bench() {
  const one = () => {
    const local = T.makeDeepstoneSenseBuffer();
    let acc = 0;
    for (let f = 0; f < FRAMES; f++) {
      const t = f * DT;
      const y = t < 8 || t >= 14 ? 30 : 70;
      const s = T.senseDeepstoneInto(local, SEED, 40, y, -12, DT, local.result.adapt);
      acc += s.adapt + s.veil + T.veilStep(s.veil);
    }
    return acc;
  };
  const base = one();
  let min = Infinity;
  for (let n = 0; n < 5; n++) {
    const t = performance.now();
    if (one() !== base) throw new Error('感知曲线不确定');
    min = Math.min(min, performance.now() - t);
  }
  return { ms: +min.toFixed(3), acc: +base.toFixed(3) };
}

const result = {
  frames: FRAMES,
  dt: DT,
  deterministic,
  veilWrites: a.veilWrites,
  veilWriteRatio: +(a.veilWrites / FRAMES).toFixed(4),
  bannerWrites: a.bannerWrites,
  bannerWriteRatio: +(a.bannerWrites / FRAMES).toFixed(4),
  checksum: a.checksum,
  samples: a.samples,
  cost: bench(),
};
console.log(JSON.stringify(result, null, 2));
if (!deterministic) process.exitCode = 1;
