/**
 * 基准套件结构守卫（基准体系 L0）。
 *
 * 不测墙钟（耗时判定由 `npm run bench:check` 与 test:perf-quantiles 负责），
 * 只保证「用例清单 ↔ 归档基线」不漂移：新增 case 必须重采基线，
 * 删 case / 改 id / 基线字段缺失都要在 CI 立刻失败，而不是等某天基准悄悄少跑一项。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CASES, CONTRASTS } from '../scripts/bench-cases';

const suiteScript = readFileSync(new URL('../scripts/bench-suite.mjs', import.meta.url), 'utf8');

const baseline = JSON.parse(readFileSync(new URL('../bench/baseline.json', import.meta.url), 'utf8'));

describe('bench 用例清单', () => {
  it('id 唯一且字段合法', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CASES) {
      expect(typeof c.label).toBe('string');
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.iters).toBeGreaterThan(0);
      expect(typeof c.setup).toBe('function');
    }
  });

  it('ns 级 case 有绝对容差下限（防 GC 抖动假失败）', () => {
    expect(suiteScript).toMatch(/minNsPerOp \* tolerance, b\.minNsPerOp \+ 1000/);
    expect(suiteScript).toMatch(/cur\.minNsPerOp <= allowance/);
  });

  it('内部对照引用的 case 都存在，且 faster ≠ slower', () => {
    const ids = new Set(CASES.map((c) => c.id));
    for (const c of CONTRASTS) {
      expect(ids.has(c.faster)).toBe(true);
      expect(ids.has(c.slower)).toBe(true);
      expect(c.faster).not.toBe(c.slower);
      expect(c.maxRatio).toBeGreaterThan(0);
      expect(c.maxRatio).toBeLessThan(1);
    }
  });
});

describe('bench/baseline.json 基线档案', () => {
  it('schema 1，含运行元数据', () => {
    expect(baseline.schema).toBe(1);
    expect(typeof baseline.generatedAt).toBe('string');
    expect(typeof baseline.node).toBe('string');
    expect(typeof baseline.platform).toBe('string');
    expect(baseline.rounds).toBeGreaterThan(0);
  });

  it('case 集合与清单逐项一致', () => {
    expect(Object.keys(baseline.cases).sort()).toEqual(CASES.map((c) => c.id).sort());
  });

  it('每个 case 的统计量有效且 min ≤ median ≤ max', () => {
    for (const [id, c] of Object.entries(baseline.cases) as [string, Record<string, number | string>][]) {
      const { label, iters, minNsPerOp, medianNsPerOp, meanNsPerOp, maxNsPerOp } = c;
      expect(typeof label, id).toBe('string');
      expect(iters, id).toBeGreaterThan(0);
      for (const v of [minNsPerOp, medianNsPerOp, meanNsPerOp, maxNsPerOp]) {
        expect(typeof v, id).toBe('number');
        expect(Number.isFinite(v), id).toBe(true);
        expect(v, id).toBeGreaterThan(0);
      }
      expect(minNsPerOp, id).toBeLessThanOrEqual(medianNsPerOp);
      expect(medianNsPerOp, id).toBeLessThanOrEqual(maxNsPerOp);
    }
  });
});
