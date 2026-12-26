#!/usr/bin/env node
/**
 * 统一微基准套件运行器（基准体系 L0）。
 *
 * 为什么不用 `vitest bench`：项目已有多套分散的耗时护栏（mesher-hotspot / ai-perf /
 * perf-quantiles / ?bench=1），需要的是**一份可归档、可对比、可进 CI** 的基线档案，
 * 而不是又一个 reporter。本运行器用 Vite SSR 加载器直接吃 src TS（解决无扩展名导入），
 * 自己控制 warmup / rounds / min-of-rounds，输出稳定 schema 的 JSON。
 *
 * 用法：
 *   npm run bench                          # 跑全套，结果写 test/artifacts/bench-results.json
 *   npm run bench:check                    # 跑全套并与 bench/baseline.json 比较（防数量级退化）
 *   npm run bench:baseline                 # 重采基线并写 bench/baseline.json（同机、空闲时）
 *   node scripts/bench-suite.mjs --only perf/ --rounds 7 --json
 *
 * 参数：
 *   --out <path>         结果 JSON（默认 test/artifacts/bench-results.json）
 *   --compare <path>     对比基线；超出 --tolerance 或内部对照失败即 exit 1
 *   --write <path>       把本次结果作为基线写入（等价于重采基线）
 *   --tolerance <x>      允许的慢化倍数（默认 2，CI 跨机器用；同机精确 A/B 用 1.1）
 *   --rounds <n>         测量轮数（默认 5）
 *   --warmup <n>         预热轮数（默认 2）
 *   --only <substring>   只跑 id 含该串的 case
 *   --json               stdout 只输出 JSON
 *   --quiet              不打印逐 case 表格
 *
 * 计时口径：每轮循环 iters 次 fn()，取 `min(msPerRound)/iters * 1e6` 得 ns/op。
 * min-of-rounds 压掉宿主负载抖动；setup 构造与 Vite 加载不计入。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { CASES, CONTRASTS } from './bench-cases.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);
const rounds = Math.max(1, Number(arg('rounds', '5')) || 5);
const warmupRounds = Math.max(0, Number(arg('warmup', '2')) || 0);
const tolerance = Math.max(1, Number(arg('tolerance', '2')) || 2);
const only = arg('only', '');
// --only 是排查单个 case 的临时运行，不覆盖归档结果文件（除非显式给 --out）
const outPath = arg('out', only ? '' : 'test/artifacts/bench-results.json');
const comparePath = arg('compare', flag('compare') ? 'bench/baseline.json' : '');
const writePath = arg('write', '');
const asJson = flag('json');
const quiet = flag('quiet') || asJson;

const p = (rel) => path.resolve(root, rel);
const log = (...a) => {
  if (!quiet) console.log(...a);
};

/** Vite SSR 加载器：configFile:false 避开 PWA 插件扫描 dist；noDiscovery 关掉 dep-scan */
async function makeLoader() {
  const server = await createServer({
    configFile: false,
    root,
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  return { load: (url) => server.ssrLoadModule(url), close: () => server.close() };
}

/** 跑一个 case；返回 ns/op 统计 */
function measure(fn, iters, warmups, nRounds) {
  for (let w = 0; w < warmups; w++) {
    for (let i = 0; i < iters; i++) fn();
  }
  const samples = [];
  for (let r = 0; r < nRounds; r++) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn();
    const ms = performance.now() - t0;
    samples.push((ms * 1e6) / iters);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    minNsPerOp: sorted[0],
    medianNsPerOp: sorted[Math.floor(sorted.length / 2)],
    meanNsPerOp: samples.reduce((a, b) => a + b, 0) / samples.length,
    maxNsPerOp: sorted[sorted.length - 1],
  };
}

const fmt = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} µs` : `${v.toFixed(1)} ns`);

async function main() {
  const selected = CASES.filter((c) => !only || c.id.includes(only));
  if (selected.length === 0) {
    console.error(`[bench] --only "${only}" 未匹配任何 case`);
    process.exit(2);
  }
  const loader = await makeLoader();
  const cases = {};
  try {
    log(`微基准套件 · ${selected.length} 个 case · ${warmupRounds} 预热 + ${rounds} 轮 · Node ${process.version}`);
    for (const c of selected) {
      const fn = await c.setup(loader.load);
      const stat = measure(fn, c.iters, c.warmupRounds ?? warmupRounds, c.rounds ?? rounds);
      cases[c.id] = { label: c.label, iters: c.iters, ...stat };
      log(`  ${c.id.padEnd(24)} ${fmt(stat.minNsPerOp).padStart(12)}/op  (median ${fmt(stat.medianNsPerOp)})`);
    }
  } finally {
    await loader.close();
  }

  const result = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    rounds,
    warmupRounds,
    cases,
  };

  if (outPath) {
    mkdirSync(path.dirname(p(outPath)), { recursive: true });
    writeFileSync(p(outPath), `${JSON.stringify(result, null, 2)}\n`);
    log(`→ ${outPath}`);
  }
  if (writePath) {
    mkdirSync(path.dirname(p(writePath)), { recursive: true });
    writeFileSync(p(writePath), `${JSON.stringify(result, null, 2)}\n`);
    log(`基线已写入 ${writePath}`);
  }

  let failed = 0;
  // 1) 内部对照：同机同轮次比较，不受机器差异影响
  if (!only) {
    for (const c of CONTRASTS) {
      const a = cases[c.faster];
      const b = cases[c.slower];
      if (!a || !b) continue;
      const ratio = a.minNsPerOp / b.minNsPerOp;
      const ok = ratio < c.maxRatio;
      log(`${ok ? 'PASS' : 'FAIL'}  对照 ${c.label}: ${ratio.toFixed(2)}× (阈值 < ${c.maxRatio})`);
      if (!ok) failed++;
    }
  }
  // 2) 与基线比较：默认阈值宽松，只防数量级退化
  if (comparePath) {
    let baseline;
    try {
      baseline = JSON.parse(readFileSync(p(comparePath), 'utf8'));
    } catch (e) {
      console.error(`[bench] 基线不可读 ${comparePath}: ${e.message}`);
      process.exit(2);
    }
    if (baseline.schema !== 1) {
      console.error(`[bench] 基线 schema 不匹配: ${baseline.schema}`);
      process.exit(2);
    }
    for (const [id, b] of Object.entries(baseline.cases)) {
      const cur = cases[id];
      if (!cur) {
        console.error(`FAIL  基线 case 缺失: ${id}`);
        failed++;
        continue;
      }
      const ratio = cur.minNsPerOp / b.minNsPerOp;
      // ns 级 case 的 3× 只有几百 ns 绝对余量，一次 GC / 调度抖动就会假失败
      // （实测 backend/select 基线 250ns 偶发到 1.15µs）。附加 1µs 绝对容差：
      // 只影响基线 <500ns 的 case，数量级退化（如 10µs）仍会被拦下。
      const allowance = Math.max(b.minNsPerOp * tolerance, b.minNsPerOp + 1000);
      const ok = cur.minNsPerOp <= allowance;
      log(
        `${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(24)} ${ratio.toFixed(2)}× 基线 (${fmt(cur.minNsPerOp)} vs ${fmt(b.minNsPerOp)}, 阈值 ${tolerance}× / +1µs 下限)`,
      );
      if (!ok) failed++;
    }
    // 新增 case 不阻塞，但提示更新基线
    const added = Object.keys(cases).filter((id) => !(id in baseline.cases));
    if (added.length) log(`INFO  新增 case: ${added.join(', ')}（建议 bench:baseline 重采）`);
  }

  if (asJson) console.log(JSON.stringify(result, null, 2));
  if (failed > 0) {
    console.error(`[bench] ${failed} 项未达标`);
    process.exit(1);
  }
  log(`OK  全部达标${comparePath ? `（基线 ${comparePath}，阈值 ${tolerance}×）` : ''}`);
}

main().catch((e) => {
  console.error('[bench] 运行失败:', e);
  process.exit(2);
});
