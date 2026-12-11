/**
 * 世界创建选项回归（v1.7 地形生成更新）。
 *
 * 覆盖三件事：
 *  1. 超平坦世界：固定地层、无矿脉 / 树木 / 结构 / 水体，群系恒为 plains；
 *  2. 3D 密度场：确定性、保留可站立顶面、头部两格留空、确实生成岩檐与三维洞穴；
 *  3. 存档：worldType / terrainMode 可选字段的新旧档兼容与非法值拒绝。
 *
 * 运行：npx vitest run test/world-creation.test.ts（已并入 npm run test:terrain-system）
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, SEA_LEVEL, WORLD_HEIGHT } from '../src/core/types';
import { normalizeSave, type SaveData, validateSave } from '../src/save/save';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator, type TerrainOptions } from '../src/world/generator';
import { isTerrainMode, isWorldType } from '../src/world/worldTypes';

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;
const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;

function make(seed: number, opts: Partial<TerrainOptions> = {}) {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return { reg, gen: new DefaultGenerator(seed, reg, opts) };
}

function chunk(gen: DefaultGenerator, cx: number, cz: number): Uint16Array {
  const data = new Uint16Array(CS * CS * H);
  gen.generateChunk(cx, cz, data);
  return data;
}

function validSave(): SaveData {
  return {
    version: 3,
    palette: ['stone'],
    seed: 2026,
    mode: 'survival',
    edits: [],
    player: { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, fly: false },
    survival: {
      health: 20,
      hunger: 20,
      saturation: 20,
      breath: 15,
      inventory: [],
      spawn: { x: 1, y: 2, z: 3 },
    },
    dayTime: 0.32,
    hotbar: Array.from({ length: 9 }, () => null),
    slot: 0,
    settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
    savedAt: 1700000000000,
  };
}

describe('world creation options', () => {
  it('超平坦世界：固定地层 + plains 群系 + 无矿脉 / 树木 / 结构', () => {
    const { reg, gen } = make(2026, { worldType: 'flat' });
    const bedrock = reg.byNameGet('bedrock')!.id;
    const dirt = reg.byNameGet('dirt')!.id;
    const grass = reg.byNameGet('grass')!.id;
    const stone = reg.byNameGet('stone')!.id;
    const water = reg.byNameGet('water')!.id;
    const coal = reg.byNameGet('coal_ore')!.id;
    const log = reg.byNameGet('oak_log')!.id;
    const leaves = reg.byNameGet('oak_leaves')!.id;

    expect(gen.surfaceHeight(12, -7)).toBe(3);
    expect(gen.biomeAt(12, -7)).toBe('plains');
    expect(gen.surfaceHeight(-3000, 4411)).toBe(3);
    expect(gen.biomeAt(-3000, 4411)).toBe('plains');

    const data = chunk(gen, 0, 0);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        expect(data[idx(lx, 0, lz)]).toBe(bedrock);
        expect(data[idx(lx, 1, lz)]).toBe(dirt);
        expect(data[idx(lx, 2, lz)]).toBe(dirt);
        expect(data[idx(lx, 3, lz)]).toBe(grass);
      }
    }
    // 地表以上只允许草 / 花 / 南瓜等装饰，不得出现石头、水、矿物或树木
    let forbidden = 0;
    for (let y = 4; y < H; y++) {
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const id = data[idx(lx, y, lz)];
          if (id === stone || id === water || id === coal || id === log || id === leaves) forbidden++;
        }
      }
    }
    expect(forbidden).toBe(0);

    const again = chunk(make(2026, { worldType: 'flat' }).gen, 0, 0);
    expect(Buffer.compare(Buffer.from(data), Buffer.from(again))).toBe(0);
  });

  it('3D 密度场：确定性 + 可站立顶面 + 头部留空 + 岩檐 / 洞穴', () => {
    const classic = make(2026, { terrainMode: 'heightfield' });
    const density = make(2026, { terrainMode: 'density' });
    const densityAgain = make(2026, { terrainMode: 'density' });
    const { reg } = density;
    const isSolid = (id: number) => reg.isSolid(id);

    let overhang = 0;
    let caves = 0;
    for (const [cx, cz] of [
      [0, 0],
      [1, 0],
      [2, 2],
      [4, 4],
    ]) {
      const c = chunk(classic.gen, cx, cz);
      const d = chunk(density.gen, cx, cz);
      const d2 = chunk(densityAgain.gen, cx, cz);
      expect(Buffer.compare(Buffer.from(d), Buffer.from(d2))).toBe(0);

      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const h = density.gen.surfaceHeight(cx * CS + lx, cz * CS + lz);
          if (h < SEA_LEVEL) continue;
          // h 顶面必须保留，供树木 / 花草 / 玩家落脚
          expect(d[idx(lx, h, lz)]).not.toBe(0);
          // 头部两格：相对经典地形不得新增实心方块（树干等两者共有的装饰除外）
          if (c[idx(lx, h + 1, lz)] === 0) expect(isSolid(d[idx(lx, h + 1, lz)])).toBe(false);
          if (c[idx(lx, h + 2, lz)] === 0) expect(isSolid(d[idx(lx, h + 2, lz)])).toBe(false);
          for (let y = h + 3; y < H; y++) {
            if (c[idx(lx, y, lz)] === 0 && d[idx(lx, y, lz)] !== 0) overhang++;
          }
          for (let y = 4; y < h - 3; y++) {
            if (c[idx(lx, y, lz)] !== 0 && d[idx(lx, y, lz)] === 0) caves++;
          }
        }
      }
    }
    expect(overhang).toBeGreaterThan(0);
    expect(caves).toBeGreaterThan(0);
  });

  it('存档：worldType / terrainMode 新档往返、旧档补默认、非法值拒绝', () => {
    const base = validSave();
    const legacy = normalizeSave(base);
    expect(legacy?.worldType).toBe('default');
    // 旧档缺省时 terrainMode 不再强制回填，由生成器按默认 heightfield 处理；
    // 显式设置的值（如下一行的 density）原样保留，避免覆盖已载入存档的地形方式。
    expect(legacy?.terrainMode).toBeUndefined();

    const next = normalizeSave({ ...base, worldType: 'flat', terrainMode: 'density' });
    expect(next?.worldType).toBe('flat');
    expect(next?.terrainMode).toBe('density');
    expect(validateSave({ ...base, worldType: 'flat', terrainMode: 'density' })).toBe(true);

    expect(validateSave({ ...base, worldType: 'nope' })).toBe(false);
    expect(validateSave({ ...base, terrainMode: 'nope' })).toBe(false);
    expect(isWorldType('flat')).toBe(true);
    expect(isWorldType('default')).toBe(true);
    expect(isWorldType('nope')).toBe(false);
    expect(isTerrainMode('density')).toBe(true);
    expect(isTerrainMode('heightfield')).toBe(true);
    expect(isTerrainMode('nope')).toBe(false);
  });
});
