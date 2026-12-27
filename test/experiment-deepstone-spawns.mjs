/**
 * 深岩之脉 P6：地下带刷怪分布受控实验（离线、确定性、零 three / DOM）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone-spawns.mjs
 *
 * 问题：把「深度」接进刷怪表后，三条地下带的遭遇内容是否真的不同，
 * 且这种差异是否完全由 (seed, 坐标) 决定（可复现、无新随机源）？
 *
 * 方法：对固定 seed 采样 y=1..51 的洞穴坐标格，用 `deepstoneMobAt` 选类型，
 * 按 `depthBand` 判定所属带分别计数；整轮重跑比较完整分布与校验和。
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

const S = await import('../src/world/deepstoneSpawns.ts');
const C = await import('../src/world/caveLayers.ts');

const SEED = 2029;
const XSPAN = 96;
/** 采到 60 以便覆盖 y>=52 的地表带外格，验证带外不刷类型 */
const YSPAN = 60;

function sample() {
  const buf = S.makeDeepstoneSpawnBuffer();
  const counts = { dripstone: {}, fungal: {}, core: {} };
  const totals = { dripstone: 0, fungal: 0, core: 0 };
  let checksum = 0;
  let outside = 0;
  for (let x = -XSPAN; x <= XSPAN; x += 2) {
    for (let z = -XSPAN; z <= XSPAN; z += 6) {
      for (let y = 1; y <= YSPAN; y += 2) {
        const band = C.depthBand(y, x, z, SEED, 0.5);
        const id = S.deepstoneMobAtInto(buf, SEED, x, y, z);
        if (!band.layer) {
          outside++;
          if (id !== null) throw new Error('带外不应命中类型');
          continue;
        }
        if (!id) throw new Error('带内应命中类型');
        const c = counts[band.layer];
        c[id] = (c[id] ?? 0) + 1;
        totals[band.layer]++;
        checksum = (checksum + id.length * 31 + y) | 0;
      }
    }
  }
  return { counts, totals, checksum, outside };
}

const a = sample();
const b = sample();
const deterministic = JSON.stringify(a) === JSON.stringify(b);

/** 与「每次新建缓冲」逐点等价（验证列缓存没有改变语义） */
let cacheEquivalent = true;
{
  const buf = S.makeDeepstoneSpawnBuffer();
  for (let x = -24; x <= 24; x += 3) {
    for (let y = 1; y <= YSPAN; y += 2) {
      const cached = S.deepstoneMobAtInto(buf, SEED, x, y, 11);
      const fresh = S.deepstoneMobAt(SEED, x, y, 11);
      if (cached !== fresh) cacheEquivalent = false;
    }
  }
}

/** 成本：同一次采样的 min-of-5（只作观察量） */
let minMs = Infinity;
for (let n = 0; n < 5; n++) {
  const t = performance.now();
  sample();
  minMs = Math.min(minMs, performance.now() - t);
}

console.log(
  JSON.stringify(
    {
      seed: SEED,
      samples: Object.values(a.totals).reduce((s, n) => s + n, 0),
      outsideBand: a.outside,
      deterministic,
      cacheEquivalent,
      checksum: a.checksum,
      totals: a.totals,
      distribution: a.counts,
      costMs: +minMs.toFixed(3),
      contractOk: S.deepstoneSpawnContractOk(),
    },
    null,
    2,
  ),
);
if (!deterministic || !cacheEquivalent || !S.deepstoneSpawnContractOk()) process.exitCode = 1;
