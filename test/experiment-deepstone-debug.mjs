/**
 * 深岩之脉 P10：F3 诊断轨迹受控实验（离线、确定性、零 three / DOM）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-debug.mjs
 *
 * 问题：把地下带信息接进 F3 后，诊断行是否可复现、是否与共享插值同源、
 * 四张带表的生效值是否随深度单调、文本量化是否稳定（不出现 NaN / 漂移）？
 *
 * 方法：固定 seed、沿 y=60→1 逐格用 P5 感知层算带与深度，再用
 * `deepstoneDebugInto` + `deepstoneDebugLine` 生成 60 行；统计校验和、
 * 切带次数、各带首行样例、两轮重跑一致性、与 `caveBlendInto` 的 w/t 一致性。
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

const D = await import('../src/bootstrap/deepstoneDebug.ts');
const { caveBlendInto, makeCaveBlendResult } = await import('../src/world/deepstoneBlend.ts');
const { makeDeepstoneSenseBuffer, senseDeepstoneInto } = await import('../src/world/deepstoneSense.ts');

const SEED = 2033;

function sweep() {
  const senseBuf = makeDeepstoneSenseBuffer();
  const debugBuf = D.makeDeepstoneDebugBuffer();
  const snap = D.makeDeepstoneDebugSnapshot();
  const blend = makeCaveBlendResult();
  const lines = [];
  let checksum = 0;
  let switches = 0;
  let prev = null;
  let blendSync = true;
  for (let y = 60; y >= 1; y--) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, 0, 0.5);
    if (s.layer !== prev) {
      if (prev !== null) switches++;
      prev = s.layer;
    }
    const d = D.deepstoneDebugInto(debugBuf, snap, s, SEED, 0, y, 0);
    const b = caveBlendInto(blend, s);
    if (d.w !== b.w || d.t !== b.t) blendSync = false;
    const line = D.deepstoneDebugLine(d);
    lines.push(line);
    for (let i = 0; i < line.length; i++) checksum = (checksum * 31 + line.charCodeAt(i)) | 0;
  }
  return { lines, checksum, switches, blendSync };
}

const a = sweep();
const b = sweep();
const deterministic = JSON.stringify(a.lines) === JSON.stringify(b.lines);

const samples = [60, 50, 40, 24, 16, 8, 4, 1].map((y) => a.lines[60 - y]);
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
      rows: a.lines.length,
      deterministic,
      blendSync: a.blendSync,
      contractOk: D.deepstoneDebugContractOk(),
      switches: a.switches,
      checksum: a.checksum,
      samples,
      costMs: +minMs.toFixed(3),
    },
    null,
    2,
  ),
);
if (!deterministic || !a.blendSync || !D.deepstoneDebugContractOk()) process.exitCode = 1;
