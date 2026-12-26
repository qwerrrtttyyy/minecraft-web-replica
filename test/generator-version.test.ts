/**
 * 地形生成器版本注册表回归（纯逻辑，无 three 运行时）。
 * 守护：注册表 id 唯一、组合回推、显式 id 校验、稳定版清单、存档读写与旧档兼容。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SaveData } from '../src/save/save';
import { normalizeSave, validateSave } from '../src/save/save';
import {
  GENERATOR_VERSIONS,
  generatorVersionById,
  generatorVersionLabel,
  isGeneratorVersionId,
  resolveGeneratorVersion,
  stableGeneratorVersions,
  versionsForCombo,
} from '../src/world/generatorVersion';

describe('generatorVersion 注册表', () => {
  it('id 唯一且每个稳定组合都有对应版本', () => {
    const ids = GENERATOR_VERSIONS.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    const stable = stableGeneratorVersions();
    const combos = stable.map((v) => `${v.worldType}|${v.terrainMode}`);
    expect(new Set(combos).size).toBe(combos.length);
    expect(combos).toContain('default|heightfield');
    expect(combos).toContain('default|density');
    expect(combos).toContain('flat|heightfield');
  });

  it('按组合回推稳定版本，实验版不抢占稳定版', () => {
    expect(resolveGeneratorVersion('default', 'heightfield').id).toBe('classic-v1');
    expect(resolveGeneratorVersion('default', 'density').id).toBe('density-v1');
    expect(resolveGeneratorVersion('flat', 'heightfield').id).toBe('flat-v1');
    expect(resolveGeneratorVersion('flat', 'density').id).toBe('flat-v1');
  });

  it('显式 id 合法且组合匹配时采用，否则回退', () => {
    expect(resolveGeneratorVersion('default', 'heightfield', 'classic-v2-continents').id).toBe('classic-v2-continents');
    // id 的组合与传入选项冲突 → 视为坏 id，按组合回推
    expect(resolveGeneratorVersion('flat', 'heightfield', 'density-v1').id).toBe('flat-v1');
    expect(resolveGeneratorVersion('default', 'heightfield', 'not-a-version' as never).id).toBe('classic-v1');
  });

  it('isGeneratorVersionId / byId / label 行为正确', () => {
    expect(isGeneratorVersionId('classic-v1')).toBe(true);
    expect(isGeneratorVersionId('bogus')).toBe(false);
    expect(isGeneratorVersionId(123)).toBe(false);
    expect(generatorVersionById('density-v1').family).toBe('density');
    expect(generatorVersionLabel(generatorVersionById('classic-v1'))).toBe('经典高度场 1.0');
  });

  it('versionsForCombo 按组合过滤（稳定 + 实验版）', () => {
    // default|heightfield 有 classic-v1 / classic-v2-continents / classic-v3-islands
    const hf = versionsForCombo('default', 'heightfield');
    expect(hf.map((v) => v.id)).toEqual(
      expect.arrayContaining(['classic-v1', 'classic-v2-continents', 'classic-v3-islands']),
    );
    expect(hf.every((v) => v.worldType === 'default' && v.terrainMode === 'heightfield')).toBe(true);

    // default|density 有 density-v1 / density-v2-caves
    const df = versionsForCombo('default', 'density');
    expect(df.map((v) => v.id)).toEqual(expect.arrayContaining(['density-v1', 'density-v2-caves']));
    expect(df.every((v) => v.worldType === 'default' && v.terrainMode === 'density')).toBe(true);

    // flat 组合只有 flat-v1
    const flat = versionsForCombo('flat', 'heightfield');
    expect(flat.map((v) => v.id)).toEqual(['flat-v1']);
  });
});

describe('存档中的 generatorVersion', () => {
  const baseSave = (): SaveData => ({
    version: 3,
    seed: 123,
    mode: 'survival',
    palette: ['grass_block', 'dirt', 'stone'],
    edits: [],
    player: { x: 0, y: 70, z: 0, yaw: 0, pitch: 0, fly: false },
    survival: {
      health: 20,
      hunger: 20,
      breath: 10,
      saturation: 5,
      inventory: [],
      spawn: { x: 0, y: 64, z: 0 },
    } as SaveData['survival'],
    dayTime: 0.25,
    hotbar: [null, null, null, null, null, null, null, null, null],
    slot: 0,
    settings: { sound: true, renderDistance: 8, sensitivity: 1, fov: 70 },
    savedAt: 1700000000000,
  });

  it('合法 id 通过校验，非法 id 判为坏档', () => {
    const good = { ...baseSave(), generatorVersion: 'density-v1' };
    expect(validateSave(good)).toBe(true);
    const bad = { ...baseSave(), generatorVersion: 'nope' };
    expect(validateSave(bad)).toBe(false);
  });

  it('旧档无字段时按组合回推稳定版本', () => {
    const old = { ...baseSave(), worldType: 'default', terrainMode: 'density' };
    const normalized = normalizeSave(old);
    expect(normalized?.generatorVersion).toBe('density-v1');

    const flat = { ...baseSave(), worldType: 'flat' };
    expect(normalizeSave(flat)?.generatorVersion).toBe('flat-v1');
  });

  it('已有显式 id 的存档不被覆盖', () => {
    const save = {
      ...baseSave(),
      worldType: 'default',
      terrainMode: 'heightfield',
      generatorVersion: 'classic-v2-continents',
    };
    expect(normalizeSave(save)?.generatorVersion).toBe('classic-v2-continents');
  });
});

describe('生成器版本传递链', () => {
  it('buildWorld 把 launch 解析出的 generatorVersion 传给 DefaultGenerator', () => {
    // 界面显示版本号（HUD）只是展示层；真正决定旧档新区块用哪套算法的是
    // DefaultGenerator 的选项。漏传会让 classic-v3-islands 旧档读档后退回稳定版。
    const worldSrc = readFileSync(new URL('../src/bootstrap/world.ts', import.meta.url), 'utf8');
    // 从 launch 解构出 generatorVersion
    expect(worldSrc).toMatch(/const \{[^}]*\bgeneratorVersion\b[^}]*\} = launch/);
    // 传给 DefaultGenerator 的选项里带 generatorVersion
    expect(worldSrc).toMatch(/new DefaultGenerator\([\s\S]*?generatorVersion:\s*generatorVersion\.id/);
  });
});
