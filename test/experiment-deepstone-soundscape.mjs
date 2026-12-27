/**
 * 深岩之脉 P7：地下带声景调制受控实验（离线、确定性、零 three / DOM / WebAudio）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-soundscape.mjs
 *
 * 问题：把 Y 轴接进环境声景后，从地表下潜到熔核带的过程中，
 * 参数是否单调、是否平滑（无突跳）、关闭态是否完全等价于原声景？
 *
 * 方法：固定一组"最吵"的地表声景参数，沿 y=60→1 逐格用 P5 感知层算带与深度，
 * 再用 deepstoneAmbienceInto 调制；记录每格的 (windGain, birdRate, muffled)，
 * 统计相邻格最大跳变、地表段等价性、两轮重跑逐位一致。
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

const A = await import('../src/audio/deepstoneSoundscape.ts');
const { DEFAULT_SOUNDSCAPE } = await import('../src/audio/soundscape.ts');
const { makeDeepstoneSenseBuffer, senseDeepstoneInto } = await import('../src/world/deepstoneSense.ts');

const SEED = 2030;
// 一组刻意"最吵"的地表声景：强风 + 海浪 + 鸟鸣 + 虫鸣 + 雨
const base = {
  ...DEFAULT_SOUNDSCAPE,
  windGain: 0.8,
  windFreq: 1600,
  windQ: 0.8,
  oceanGain: 0.6,
  oceanFreq: 700,
  birdRate: 0.4,
  insectGain: 0.3,
  rainGain: 0.5,
};

function sweep() {
  const senseBuf = makeDeepstoneSenseBuffer();
  const out = { ...DEFAULT_SOUNDSCAPE };
  const rows = [];
  for (let y = 60; y >= 1; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    const p = A.deepstoneAmbienceInto(base, s, out);
    rows.push([y, s.layer, +p.windGain.toFixed(6), +p.birdRate.toFixed(6), +p.muffled.toFixed(6), +p.windFreq.toFixed(3)]);
  }
  return rows;
}

const a = sweep();
const b = sweep();
const deterministic = JSON.stringify(a) === JSON.stringify(b);

// 相邻格最大跳变（检查入口淡入没有参数悬崖）
let maxWindStep = 0;
let maxMuffStep = 0;
let maxFreqStep = 0;
for (let i = 1; i < a.length; i++) {
  maxWindStep = Math.max(maxWindStep, Math.abs(a[i][2] - a[i - 1][2]));
  maxMuffStep = Math.max(maxMuffStep, Math.abs(a[i][4] - a[i - 1][4]));
  maxFreqStep = Math.max(maxFreqStep, Math.abs(a[i][5] - a[i - 1][5]));
}

// 关闭态等价：地表段（y>=52）逐字段与 base 相同
let surfaceEquivalent = true;
{
  const senseBuf = makeDeepstoneSenseBuffer();
  const out = { ...DEFAULT_SOUNDSCAPE };
  for (let y = 60; y >= 52; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    const p = A.deepstoneAmbienceInto(base, s, out);
    if (JSON.stringify(p) !== JSON.stringify(base)) surfaceEquivalent = false;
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
      contractOk: A.deepstoneAmbienceContractOk(),
      maxStep: { windGain: +maxWindStep.toFixed(6), muffled: +maxMuffStep.toFixed(6), windFreq: +maxFreqStep.toFixed(3) },
      // 列：y, layer, windGain, birdRate, muffled, windFreq
      checkpoints,
      costMs: +minMs.toFixed(3),
    },
    null,
    2,
  ),
);
if (!deterministic || !surfaceEquivalent || !A.deepstoneAmbienceContractOk()) process.exitCode = 1;
