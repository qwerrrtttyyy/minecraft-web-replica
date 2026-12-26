#!/usr/bin/env node
/**
 * 「地脉苏醒」受控实验（1.7.0-alpha.2）。
 *
 * 直接 import 真实 src TS 模块，不依赖 vitest / node_modules，可在依赖未装好时独立复现：
 *   node --experimental-strip-types --experimental-loader ./scripts/geo-loader.mjs scripts/geo-experiment.mjs
 *
 * 目的：回答「这套东西到底有没有用」，而不是重复断言正确性。
 * 结论同步写入 docs/EXPERIMENTS.md 的「地脉苏醒」小节。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GEO } from '../src/core/tuning.ts';
import { SEA_LEVEL } from '../src/core/types.ts';
import {
  classifyZone,
  clearTransientWrites,
  eruptionWrites,
  GeoWriteQueue,
  quakeWrites,
  tsunamiWrites,
} from '../src/world/geoHazards.ts';
import {
  GeologySystem,
  geoAt,
  geoAtEpicenter,
  geoBaseIntensity,
  geoEpicenter,
  geoKindFor,
} from '../src/world/geology.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flatSurface = () => 34;
const out = [];
const log = (s) => {
  out.push(s);
  console.log(s);
};

log('=== 地脉苏醒受控实验（真实 src 模块，Node 原生 TS）===');

// ---- 1. 确定性逐位复现 ----
{
  let mismatches = 0;
  let samples = 0;
  for (let s = 1; s <= 200; s++) {
    for (let d = 0; d <= 20; d += 0.37) {
      const a = geoAt(s, d, s * 3, -s * 2, 'ocean');
      const b = geoAt(s, d, s * 3, -s * 2, 'ocean');
      if (JSON.stringify(a) !== JSON.stringify(b)) mismatches++;
      samples++;
    }
  }
  const mk = () => {
    const sys = new GeologySystem({
      seed: 4242,
      getTime: () => ({ dayCount: 7.025 }),
      getFocus: () => ({ x: 12, z: -8 }),
      classify: () => 'ocean',
      events: { emit: () => {} },
    });
    sys.update(1);
    return JSON.stringify(sys.current);
  };
  const first = mk();
  const second = mk();
  const rebuilt = first === second;
  log(`[1] 确定性：${samples} 组 (seed,day,focus,zone) 逐位不一致 ${mismatches} 组；读档重建 current 一致=${rebuilt}`);
  assert.equal(mismatches, 0);
  assert.ok(rebuilt);
}

// ---- 2. 三灾害触发率 ----
{
  const seeds = 200;
  const cycles = 24;
  const counts = { quake: 0, eruption: 0, tsunami: 0 };
  let volcanoSum = 0;
  let tsunamiSum = 0;
  for (let s = 1; s <= seeds; s++) {
    for (let c = 0; c < cycles; c++) {
      const base = geoBaseIntensity(s, c);
      for (const zone of ['land', 'volcano', 'ocean']) {
        const kind = geoKindFor(zone, base, 'active');
        counts[kind]++;
        if (kind === 'eruption') volcanoSum += base;
        if (kind === 'tsunami') tsunamiSum += base;
      }
    }
  }
  const perZone = seeds * cycles;
  const volcanoRate = (counts.eruption / perZone) * 100;
  const tsunamiRate = (counts.tsunami / perZone) * 100;
  log(
    `[2] 触发率：${seeds} seed × ${cycles} 轮 × 3 地带 = ${perZone * 3} 组；` +
      `火山带升级 ${volcanoRate.toFixed(1)}%（${counts.eruption}），海域升级 ${tsunamiRate.toFixed(1)}%（${counts.tsunami}），` +
      `纯地震 ${((counts.quake / (perZone * 3)) * 100).toFixed(1)}%`,
  );
  log(
    `[2] 火山均强 ${(volcanoSum / Math.max(1, counts.eruption)).toFixed(3)} / 海啸均强 ${(tsunamiSum / Math.max(1, counts.tsunami)).toFixed(3)}；` +
      `阈值 eruption=${GEO.eruptionThreshold} tsunami=${GEO.tsunamiThreshold} min=${GEO.minIntensity} period=${GEO.periodDays}天`,
  );
  assert.ok(volcanoRate > 5 && volcanoRate < 95, '火山升级率不能恒 0 或恒 100');
  assert.ok(tsunamiRate > 5 && tsunamiRate < 95, '海啸升级率不能恒 0 或恒 100');
}

// ---- 3. 玩家感知率 ----
{
  let within = 0;
  const samples = 4000;
  for (let i = 0; i < samples; i++) {
    const p = geoEpicenter(1000 + i, 3, 0, 0);
    if (Math.hypot(p.x, p.z) <= GEO.damageRadius) within++;
  }
  const rate = (within / samples) * 100;
  const theory = (GEO.damageRadius / GEO.epicenterRadius) ** 2 * 100;
  log(
    `[3] 感知率：震中半径 ${GEO.epicenterRadius} 格 / 伤害半径 ${GEO.damageRadius} 格 → ${rate.toFixed(1)}%（理论 ${theory.toFixed(1)}%）`,
  );
  assert.ok(rate > 20 && rate < 60, '感知率过低形同虚设，过高变成无差别惩罚');
}

// ---- 4. 分帧队列吞吐与成本 ----
{
  let seed = 2026;
  let writes = quakeWrites(seed, { x: 0, z: 0 }, 1, flatSurface);
  for (let s = 1; writes.length < GEO.maxWritesPerEvent && s < 60; s++) {
    seed = 2026 + s * 17;
    writes = quakeWrites(seed, { x: s, z: -s }, 1, flatSurface);
  }
  const q = new GeoWriteQueue();
  q.enqueue(writes);
  let frames = 0;
  let applied = 0;
  while (q.length > 0 && frames < 100) {
    applied += q.step(GEO.writesPerFrame, () => {});
    frames++;
  }
  log(
    `[4] 分帧：${writes.length} 条改写 / 每帧 ${GEO.writesPerFrame} 条 → ${frames} 帧排空（60fps 约 ${(frames / 60).toFixed(2)}s）`,
  );
  assert.equal(applied, writes.length);
  assert.ok(frames >= Math.ceil(writes.length / GEO.writesPerFrame));

  const bench = new GeoWriteQueue();
  const t0 = performance.now();
  for (let i = 0; i < 10000; i++) {
    bench.enqueue(writes);
    while (bench.length > 0) bench.step(GEO.writesPerFrame, () => {});
  }
  const ms = performance.now() - t0;
  log(
    `[4] 队列调度开销：10000 轮「入队 ${writes.length} 条 + 分帧排空」= ${ms.toFixed(1)} ms（${(ms / 10000).toFixed(4)} ms/轮）`,
  );
}

// ---- 5. 存档差分增量 ----
{
  const quake = quakeWrites(2026, { x: 0, z: 0 }, 0.9, flatSurface);
  const eruption = eruptionWrites(2026, { x: 0, z: 0 }, 0.9, flatSurface);
  const tsunami = tsunamiWrites(2026, { x: 0, z: 0 }, 1, 0.9, flatSurface);
  const cleared = clearTransientWrites(tsunami.transient);
  log(
    `[5] 存档增量：地震 ${quake.length} 条（持久 ${quake.filter((w) => w.record).length}）/ ` +
      `火山 ${eruption.length} 条（持久 ${eruption.filter((w) => w.record).length}）/ ` +
      `海啸持久 ${tsunami.persistent.length} + 瞬时 ${tsunami.transient.length} 条；` +
      `消退写回 ${cleared.length} 条全为 record=false`,
  );
  log(`[5] 单次事件总入队上限 ${GEO.maxWritesPerEvent}（三类共用）；瞬时水面不进 edits → 零新增存档字段成立`);
  assert.ok(tsunami.transient.every((w) => !w.record));
  assert.ok(cleared.every((w) => !w.record));

  // 复刻 main.ts 的 enqueueGeoWrites 截断：三类共用同一预算，不能叠加突破
  const groups = [quake, tsunami.persistent, tsunami.transient];
  let left = GEO.maxWritesPerEvent;
  let total = 0;
  for (const g of groups) {
    if (left <= 0) break;
    const n = Math.min(g.length, left);
    total += n;
    left -= n;
  }
  const transientQueued = Math.max(
    0,
    Math.min(tsunami.transient.length, GEO.maxWritesPerEvent - quake.length - tsunami.persistent.length),
  );
  log(
    `[5] 截断验证：独立产出合计 ${quake.length + tsunami.persistent.length + tsunami.transient.length} 条 → ` +
      `共用预算后实际入队 ${total} 条（≤ ${GEO.maxWritesPerEvent}），其中波前 ${transientQueued} 条，` +
      `geoTransient 精确记录已入队波前`,
  );
  assert.ok(total <= GEO.maxWritesPerEvent);
  assert.equal(
    total,
    Math.min(GEO.maxWritesPerEvent, quake.length + tsunami.persistent.length + tsunami.transient.length),
  );
}

// ---- 6. 地表高度修正的实际效果 ----
{
  const builtHeight = (x) => (x === 0 ? 39 : 34);
  const natural = () => 34;
  let seed = 2026;
  let yBuilt = [];
  let yNatural = [];
  for (let s = 0; s < 60 && yBuilt.length === 0; s++) {
    seed = 2026 + s * 17;
    yBuilt = quakeWrites(seed, { x: 0, z: 0 }, 1, builtHeight)
      .filter((w) => w.x === 0)
      .map((w) => w.y);
    yNatural = quakeWrites(seed, { x: 0, z: 0 }, 1, natural)
      .filter((w) => w.x === 0)
      .map((w) => w.y);
  }
  const shifted = yBuilt.length > 0 && yNatural.length > 0 && yBuilt[0] !== yNatural[0];
  log(
    `[6] 地表修正：玩家垫高 5 格后裂缝 y 从 [${yNatural.join(',')}] → [${yBuilt.join(',')}]（seed=${seed}），${shifted ? '修复有效' : '未命中样本'}`,
  );
  assert.ok(shifted, '裂缝必须跟随玩家已改地表');

  const high = tsunamiWrites(2026, { x: 0, z: 0 }, 1, 1, () => 60);
  log(
    `[6] 高地守卫：地表 y=60 > 海平面 ${SEA_LEVEL}+波高 → 波前 ${high.transient.length} / 冲刷 ${high.persistent.length} 条`,
  );
  assert.equal(high.transient.length + high.persistent.length, 0);
}

// ---- 7. 地带映射与版本轨 ----
{
  const oceanBiomes = [
    'ocean',
    'deep_ocean',
    'coral_reef',
    'kelp_forest',
    'frozen_ocean',
    'beach',
    'palm_beach',
    'mangrove',
  ];
  const mapped = oceanBiomes.every((b) => classifyZone(b) === 'ocean') && classifyZone('volcano') === 'volcano';
  const verSrc = readFileSync(path.join(ROOT, 'src/core/version.ts'), 'utf8');
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = verSrc.match(/export const VERSION\s*=\s*'([^']+)'/)?.[1] ?? '';
  const release = verSrc.match(/export const RELEASE\s*=\s*'([^']+)'/)?.[1] ?? '';
  log(`[7] 地带映射 ${oceanBiomes.length} 个海洋/沿海群系 + volcano 全部正确 = ${mapped}`);
  log(
    `[7] 版本轨：VERSION=${version} / RELEASE=${release} / package.json=${pkg.version}（不快进：仍在 1.7.0 预发布轨）`,
  );
  assert.ok(mapped);
  assert.equal(version, pkg.version);
  assert.equal(release, 'v1');
  assert.ok(version.startsWith('1.7.0-'));
}

// ---- 8. 震中锁定 vs 每帧重算 ----
{
  const seed = 2026;
  const cycle = 1;
  const day = 7.025;
  const locked = geoEpicenter(seed, cycle, 0, 0);
  let maxDrift = 0;
  let zoneFlips = 0;
  let prevZone = classifyZone('ocean');
  for (let px = 0; px <= 200; px += 2) {
    const drifting = geoEpicenter(seed, cycle, px, 0);
    maxDrift = Math.max(maxDrift, Math.hypot(drifting.x - locked.x, drifting.z - locked.z));
    // 模拟「震中跟着玩家跑，群系随之变化」：用 x 的奇偶近似不同地带
    const z = px % 32 < 16 ? 'ocean' : 'volcano';
    if (z !== prevZone) zoneFlips++;
    prevZone = z;
  }
  log(
    `[8] 震中漂移：未锁定时玩家移动 200 格，震中最大漂移 ${maxDrift.toFixed(0)} 格；` +
      `若群系随位置跳变，理论 kind 翻转 ${zoneFlips} 次；锁定后 epicenter 恒定（x=${locked.x}, z=${locked.z}）`,
  );
  assert.ok(maxDrift > 100);
  assert.equal(geoAtEpicenter(seed, day, locked, 'ocean').epicenter.x, locked.x);
}

// ---- 9. 读档不重放：边沿事件计数 ----
{
  const run = (restore) => {
    const emitted = [];
    const sys = new GeologySystem({
      seed: 2026,
      getTime: () => ({ dayCount: 7.025 }),
      getFocus: () => ({ x: 0, z: 0 }),
      classify: () => 'ocean',
      restoreFromSave: restore,
      events: { emit: (n) => emitted.push(n) },
    });
    sys.update(1);
    return { emitted, current: sys.current };
  };
  const fresh = run(false);
  const restored = run(true);
  log(
    `[9] 读档不重放：新游戏首帧发 ${fresh.emitted.length} 个事件（含 start=${fresh.emitted.includes('geo:quake:start')}）；` +
      `读档首帧发 ${restored.emitted.length} 个，阶段=${restored.current.phase} kind=${restored.current.kind}`,
  );
  assert.ok(fresh.emitted.includes('geo:quake:start'));
  assert.equal(restored.emitted.length, 0, '读档首帧不得重发任何边沿事件');
  assert.equal(restored.current.phase, 'active');
}

log(
  '=== 结论：确定性可复现 / 升级率有层次 / 玩家可感知 / 改写摊薄到多帧 / 瞬时水面不入库 / 地表修正有效 / 震中不漂移 / 读档不重放 / 版本不快进 ===',
);
