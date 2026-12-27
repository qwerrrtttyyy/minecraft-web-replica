/**
 * 深岩之脉 P9：地下带音乐层受控实验（离线、确定性、零 three / DOM / WebAudio）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-music.mjs
 *
 * 问题：把 Y 轴接进留白流 BGM 后，从地表下潜到熔核带的情绪曲线是否单调平滑、
 * 是否与 P7 声景共用同一条淡入 / 跨带曲线、关闭态是否完全等价于原 mood？
 *
 * 方法：固定 bright mood，沿 y=60→1 逐格用 P5 感知层算带与深度，
 * 再用 deepstoneMusicInto 调制；记录每格 (density, tempo, padMix, root, 音域跨度)，
 * 统计相邻格最大跳变、地表段等价性、与 caveBlend 的 (w,t) 一致性、两轮重跑一致。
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

const M = await import('../src/audio/deepstoneMusic.ts');
const { musicMoodAt, pitchesFor } = await import('../src/audio/music.ts');
const { caveBlendInto, makeCaveBlendResult } = await import('../src/world/deepstoneBlend.ts');
const { makeDeepstoneSenseBuffer, senseDeepstoneInto } = await import('../src/world/deepstoneSense.ts');

const SEED = 2032;
const base = { name: 'bright', scale: [0, 2, 4, 7, 9], root: 52, low: 52, high: 79, density: 0.62, tempo: 64, padMix: 0.1 };

function sweep() {
  const senseBuf = makeDeepstoneSenseBuffer();
  const out = { ...base };
  const blend = makeCaveBlendResult();
  const rows = [];
  for (let y = 60; y >= 1; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    const m = M.deepstoneMusicInto(base, s, out);
    const b = caveBlendInto(blend, s);
    rows.push([y, s.layer, +m.density.toFixed(6), +m.tempo.toFixed(3), +m.padMix.toFixed(6), m.root, m.high - m.low, +b.w.toFixed(6), +b.t.toFixed(6)]);
  }
  return rows;
}

const a = sweep();
const b2 = sweep();
const deterministic = JSON.stringify(a) === JSON.stringify(b2);

let maxDensity = 0;
let maxTempo = 0;
let maxPad = 0;
for (let i = 1; i < a.length; i++) {
  maxDensity = Math.max(maxDensity, Math.abs(a[i][2] - a[i - 1][2]));
  maxTempo = Math.max(maxTempo, Math.abs(a[i][3] - a[i - 1][3]));
  maxPad = Math.max(maxPad, Math.abs(a[i][4] - a[i - 1][4]));
}

// 关闭态等价：地表段逐字段与 base 相同
let surfaceEquivalent = true;
{
  const senseBuf = makeDeepstoneSenseBuffer();
  const out = { ...base };
  for (let y = 60; y >= 52; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    if (JSON.stringify(M.deepstoneMusicInto(base, s, out)) !== JSON.stringify(base)) surfaceEquivalent = false;
  }
}

// 音域可用性：每个深度的 mood 都能给出非空整数音高
let pitchCheckOk = true;
{
  const senseBuf = makeDeepstoneSenseBuffer();
  const out = { ...base };
  for (let y = 60; y >= 1; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    const m = M.deepstoneMusicInto(base, s, out);
    const ps = pitchesFor(m);
    if (ps.length === 0 || ps.some((p) => !Number.isInteger(p))) pitchCheckOk = false;
  }
}

// 与声景同曲线：声景 birdRate 权重应恰为 (1 - w)
let blendSync = true;
{
  const S = await import('../src/audio/deepstoneSoundscape.ts');
  const D = await import('../src/audio/soundscape.ts');
  const senseBuf = makeDeepstoneSenseBuffer();
  const ambBuf = { ...D.DEFAULT_SOUNDSCAPE };
  const loud = { ...D.DEFAULT_SOUNDSCAPE, windGain: 0.8, windFreq: 1600, birdRate: 0.4 };
  for (const row of a) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, row[0], 0, 0, 0.5);
    const p = S.deepstoneAmbienceInto(loud, s, ambBuf);
    if (Math.abs(p.birdRate - 0.4 * (1 - row[7])) > 1e-6) blendSync = false;
  }
}

const checkpoints = [60, 52, 50, 40, 24, 16, 8, 4, 1].map((y) => a.find((r) => r[0] === y));
let minMs = Infinity;
for (let n = 0; n < 5; n++) {
  const t = performance.now();
  sweep();
  minMs = Math.min(minMs, performance.now() - t);
}

console.log(
  JSON.stringify(
    {
      seed: SEED,
      rows: a.length,
      deterministic,
      surfaceEquivalent,
      pitchCheckOk,
      blendSync,
      contractOk: M.deepstoneMusicContractOk(),
      maxStep: { density: +maxDensity.toFixed(6), tempo: +maxTempo.toFixed(3), padMix: +maxPad.toFixed(6) },
      // 列：y, layer, density, tempo, padMix, root, span, w, t
      checkpoints,
      costMs: +minMs.toFixed(3),
    },
    null,
    2,
  ),
);
if (!deterministic || !surfaceEquivalent || !pitchCheckOk || !blendSync || !M.deepstoneMusicContractOk()) process.exitCode = 1;
