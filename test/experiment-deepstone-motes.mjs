/**
 * 深岩之脉 P8：地下带氛围粒子发射轨迹（离线、确定性、零 three / DOM）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-motes.mjs
 *
 * 问题：把"空气感"接进粒子层后，三带的发射节奏 / 颜色 / 漂移是否可复现、
 * 切带是否干净、下潜全程是否始终复用同一组缓冲（零分配语义）？
 *
 * 方法：固定 seed、60fps，沿 y=60→1→60 的下潜/上浮轨迹逐帧调用
 * `moteEmissionInto`（纯逻辑，不实例化粒子池），统计每带簇数、粒子总数、
 * 位置校验和、切带次数与两轮重跑一致性。墙钟只作观察量，不进门禁
 * （TST-006 / EXP-007）。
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

const M = await import('../src/world/deepstoneMotes.ts');
const { makeDeepstoneSenseBuffer, senseDeepstoneInto } = await import('../src/world/deepstoneSense.ts');

const SEED = 2031;
const DT = 1 / 60;
// 下潜 60→1，停留，再上浮 1→60；每 4 帧走 1 格（≈ 0.25s/格）
const track = [];
for (let y = 60; y >= 1; y -= 1) for (let k = 0; k < 4; k++) track.push(y);
for (let k = 0; k < 120; k++) track.push(1);
for (let y = 1; y <= 60; y += 1) for (let k = 0; k < 4; k++) track.push(y);

function sweep() {
  const senseBuf = makeDeepstoneSenseBuffer();
  const moteBuf = M.makeDeepstoneMoteBuffer();
  const out = M.makeMoteEmission();
  const byLayer = { dripstone: { bursts: 0, particles: 0 }, fungal: { bursts: 0, particles: 0 }, core: { bursts: 0, particles: 0 } };
  let checksum = 0;
  let switches = 0;
  let prevLayer = null;
  let aboveGround = 0;
  for (const y of track) {
    const s = senseDeepstoneInto(senseBuf, SEED, 0, y, 0, DT, senseBuf.result.adapt);
    if (s.layer !== prevLayer) {
      if (prevLayer !== null) switches++;
      prevLayer = s.layer;
    }
    const r = M.moteEmissionInto(moteBuf, out, s, SEED, 10, y, -5, DT);
    if (!s.layer) aboveGround++;
    if (!r.emit) continue;
    const b = byLayer[r.layer];
    b.bursts += r.bursts;
    b.particles += r.bursts * r.def.count;
    checksum = (checksum + Math.round(r.x * 1e4) + Math.round(r.y * 1e4) + Math.round(r.z * 1e4) + r.bursts) | 0;
  }
  return { byLayer, checksum, switches, aboveGround, frames: track.length, drift: [M.DEEPSTONE_MOTES.dripstone.driftY, M.DEEPSTONE_MOTES.fungal.driftY, M.DEEPSTONE_MOTES.core.driftY] };
}

const a = sweep();
const b = sweep();
const deterministic = JSON.stringify(a) === JSON.stringify(b);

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
      frames: a.frames,
      deterministic,
      contractOk: M.deepstoneMoteContractOk(),
      switches: a.switches,
      aboveGroundFrames: a.aboveGround,
      byLayer: a.byLayer,
      driftY: a.drift,
      checksum: a.checksum,
      costMs: +minMs.toFixed(3),
    },
    null,
    2,
  ),
);
if (!deterministic || !M.deepstoneMoteContractOk()) process.exitCode = 1;
