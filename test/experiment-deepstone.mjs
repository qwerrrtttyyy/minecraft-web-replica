/**
 * 深岩之脉：列预计算受控实验（离线、确定性、零 GPU）。
 *
 * 复现：node --experimental-strip-types test/experiment-deepstone.mjs
 * 开销口径：min-of-N 墙钟只作观察量，不进任何门禁（TST-006）；
 * 门禁守的是「逐位等价签名 + 结构量」（EXP-007 先测不变再改）。
 *
 * 脚本自带扩展名解析钩子，直接吃 src 的 TS 源码，不依赖 vitest / 构建产物。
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

const CL = await import('../src/world/caveLayers.ts');

/** FNV-1a：把一批结果压成可逐位比较的签名 */
function signature(chunks) {
  let h = 0x811c9dc5;
  for (const s of chunks) {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const SEED = 2026;
const XS = 32;
const ZS = 32;
const YS = 64;
const points = [];
for (let ix = 0; ix < XS; ix++) {
  for (let iz = 0; iz < ZS; iz++) {
    const x = ix * 7 - 110;
    const z = iz * 11 - 170;
    for (let iy = 0; iy < YS; iy++) points.push([iy, x, z, 0.1 + ((ix + iz + iy) % 9) * 0.1]);
  }
}

/** 逐格路径签名：优化前后必须完全相同 */
function pointSignature() {
  const chunks = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const [y, x, z, hum] = points[i];
    chunks[i] = JSON.stringify(CL.depthBand(y, x, z, SEED, hum));
  }
  return signature(chunks);
}

/** 逐格路径成本（min-of-N） */
function benchPoint() {
  const run = () => {
    let acc = 0;
    for (const [y, x, z, hum] of points) acc += CL.depthBand(y, x, z, SEED, hum).edge;
    return acc;
  };
  const acc = run();
  let min = Infinity;
  for (let n = 0; n < 5; n++) {
    const t = performance.now();
    if (run() !== acc) throw new Error('逐格路径不确定');
    min = Math.min(min, performance.now() - t);
  }
  return { ms: min, acc };
}

/** 列路径成本：列外层算一次边界，y 循环内零噪声调用 */
function benchColumn() {
  if (typeof CL.caveColumnAt !== 'function' || typeof CL.depthBandInColumnInto !== 'function') return null;
  const coords = [];
  for (let ix = 0; ix < XS; ix++) {
    for (let iz = 0; iz < ZS; iz++) coords.push([ix * 7 - 110, iz * 11 - 170]);
  }
  const col = CL.makeCaveColumn();
  const out = CL.makeCaveBandResult();
  const run = () => {
    let acc = 0;
    for (let k = 0; k < coords.length; k++) {
      CL.caveColumnAtInto(coords[k][0], coords[k][1], SEED, col);
      for (let iy = 0; iy < YS; iy++) {
        const hum = 0.1 + ((k + iy) % 9) * 0.1;
        CL.depthBandInColumnInto(iy, col, hum, out);
        acc += out.edge;
      }
    }
    return acc;
  };
  const acc = run();
  let min = Infinity;
  for (let n = 0; n < 5; n++) {
    const t = performance.now();
    if (run() !== acc) throw new Error('列路径不确定');
    min = Math.min(min, performance.now() - t);
  }
  return { ms: min, acc, columns: coords.length, lookups: coords.length * YS, zeroAlloc: true };
}

/** 列路径与逐格路径逐位等价（列路径存在时才跑） */
function columnEquivalence() {
  if (typeof CL.caveColumnAt !== 'function' || typeof CL.depthBandInColumn !== 'function') return null;
  let checked = 0;
  for (let ix = 0; ix < XS; ix += 3) {
    for (let iz = 0; iz < ZS; iz += 3) {
      const x = ix * 7 - 110;
      const z = iz * 11 - 170;
      const col = CL.caveColumnAt(x, z, SEED);
      for (let iy = 0; iy < YS; iy++) {
        const hum = 0.1 + ((ix + iz + iy) % 9) * 0.1;
        const a = JSON.stringify(CL.depthBand(iy, x, z, SEED, hum));
        const b = JSON.stringify(CL.depthBandInColumn(iy, col, hum));
        if (a !== b) throw new Error(`列路径与逐格路径分叉：${iy},${x},${z} ${a} vs ${b}`);
        checked++;
      }
    }
  }
  return checked;
}

/** 同场基线：`DEEPSTONE_BASELINE=/path/to/caveLayers.ts` 指向改造前模块 */
async function benchBaseline() {
  const p = process.env.DEEPSTONE_BASELINE;
  if (!p) return null;
  const OLD = await import(pathToFileURL(p).href);
  if (typeof OLD.depthBand !== 'function') throw new Error('基线模块缺少 depthBand');
  const sig = signature(points.map(([y, x, z, hum]) => JSON.stringify(OLD.depthBand(y, x, z, SEED, hum))));
  if (sig !== pointSignature()) throw new Error(`基线签名分叉：${sig} vs ${pointSignature()}`);
  const run = () => {
    let acc = 0;
    for (const [y, x, z, hum] of points) acc += OLD.depthBand(y, x, z, SEED, hum).edge;
    return acc;
  };
  const acc = run();
  let min = Infinity;
  for (let n = 0; n < 5; n++) {
    const t = performance.now();
    if (run() !== acc) throw new Error('基线逐格路径不确定');
    min = Math.min(min, performance.now() - t);
  }
  return { ms: min, acc, signature: sig };
}

const result = {
  points: points.length,
  pointSignature: pointSignature(),
  baseline: await benchBaseline(),
  point: benchPoint(),
  column: benchColumn(),
  columnEquivalence: columnEquivalence(),
};
console.log(JSON.stringify(result, null, 2));
