/**
 * 存档迁移回归守卫（质量改进 R5）。
 *
 * 覆盖点：
 *  1. golden schema 快照 —— SaveData v3 的顶层字段集合一旦增删，必须同步更新
 *     test/fixtures/save-v3.schema.json 并在 CHANGELOG 说明兼容性；防止「无声改格式」。
 *  2. 旧版本 / 损坏存档一律判 null（v3 明确不兼容 v1/v2）。
 *  3. dayTime 回拨（负值）与超界值必须被夹回合法区间，而不是原样放行。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadSave() {
  return await import('../src/save/save');
}

/** 一份最小但合法的 v3 存档（字段集合与 validateSave 的要求对齐） */
function minimalV3(overrides: Record<string, unknown> = {}) {
  return {
    version: 3,
    palette: ['stone'],
    seed: 42,
    mode: 'survival',
    edits: [['0,0,0', 0] as [string, number]],
    player: { x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0, fly: false },
    survival: {
      health: 20,
      hunger: 20,
      breath: 10,
      saturation: 5,
      inventory: [],
      spawn: { x: 0, y: 64, z: 0 },
    },
    dayTime: 0.25,
    hotbar: [null, null, null, null, null, null, null, null, null],
    slot: 0,
    settings: { sound: true, renderDistance: 6, sensitivity: 0.02, fov: 75 },
    savedAt: 1700000000000,
    ...overrides,
  };
}

describe('save migration guards (R5)', () => {
  it('golden schema：v3 顶层字段集合与快照一致', async () => {
    const { normalizeSave } = await loadSave();
    const out = normalizeSave(minimalV3());
    expect(out).not.toBeNull();
    const snapshotPath = path.join(root, 'test/fixtures/save-v3.schema.json');
    const expected = JSON.parse(readFileSync(snapshotPath, 'utf8')) as string[];
    const actual = Object.keys(out!).sort();
    // 若此处失败：要么是新字段（更新快照 + CHANGELOG），要么是意外删除（回归）。
    expect(actual).toEqual(expected);
  });

  it('legacy v1 / v2 / 未知版本均拒绝载入', async () => {
    const { isLegacySaveVersion, normalizeSave } = await loadSave();
    expect(isLegacySaveVersion({ version: 1 })).toBe(true);
    expect(isLegacySaveVersion({ version: 2 })).toBe(true);
    expect(normalizeSave({ version: 1, seed: 1 })).toBeNull();
    expect(normalizeSave({ version: 2, seed: 1 })).toBeNull();
    expect(normalizeSave({ version: 99, seed: 1 })).toBeNull();
    expect(normalizeSave('not json')).toBeNull();
    expect(normalizeSave(null)).toBeNull();
  });

  it('dayTime 回拨为负 / 超前于合法区间时整档拒绝（不原样放行）', async () => {
    const { normalizeSave } = await loadSave();
    // validateSave 对 dayTime ∈ [0,1] 做硬校验：越界即视为坏档返回 null，
    // 由上层走「无存档 / 隔离」路径——绝不允许带着非法时钟启动。
    expect(normalizeSave(minimalV3({ dayTime: -0.5 }))).toBeNull();
    expect(normalizeSave(minimalV3({ dayTime: 3.75 }))).toBeNull();
    expect(normalizeSave(minimalV3({ dayTime: Number.NaN }))).toBeNull();
    // 合法边界仍须通过，防止过度收紧导致正常档被误拒
    expect(normalizeSave(minimalV3({ dayTime: 0 }))).not.toBeNull();
    expect(normalizeSave(minimalV3({ dayTime: 1 }))).not.toBeNull();
  });

  it('palette 越界索引 / 非字符串名不会污染载档结果', async () => {
    const { normalizeSave } = await loadSave();
    const bad = normalizeSave(
      minimalV3({
        palette: ['stone', 42, {}],
        edits: [
          ['1,1,1', 999],
          ['2,2,2', 0],
          ['3,3,3', -1],
        ],
      }),
    );
    // 允许整体拒绝（null）或剔除非法项后通过——但不允许带着越界索引通过。
    if (bad) {
      for (const [, idx] of bad.edits) {
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(bad.palette.length);
      }
    }
  });
});
