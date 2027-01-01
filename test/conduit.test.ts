/**
 * P7-2 潮涌核心逻辑回归：可放置点判定（水格 + 实心支撑）与作用范围球。
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE as CS } from '../src/core/types';
import { EventService } from '../src/services/events/EventService';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { CONDUIT_RANGE, canPlaceConduitAt, isWaterCell, withinConduitRange } from '../src/world/conduit';
import { World } from '../src/world/world';

function makeWorld() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const stone = reg.byNameGet('stone').id;
  const water = reg.byNameGet('water').id;
  const sand = reg.byNameGet('sand').id;
  const generator = {
    seed: 2026,
    surfaceHeight: () => 20,
    biomeAt: () => 'ocean',
    generateChunk(_cx: number, _cz: number, data: Uint16Array) {
      const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
      for (let z = 0; z < CS; z++) {
        for (let x = 0; x < CS; x++) {
          data[idx(x, 0, z)] = stone;
          for (let y = 1; y <= 18; y++) data[idx(x, y, z)] = stone;
          data[idx(x, 19, z)] = sand;
          data[idx(x, 20, z)] = sand;
          for (let y = 21; y <= 24; y++) data[idx(x, y, z)] = water;
        }
      }
    },
  };
  const world = new World(reg, generator, new EventService());
  world.ensureChunk(0, 0);
  return { reg, world, stone, water, sand };
}

describe('潮涌核心 · 可放置点', () => {
  it('水格 + 正下方实心才可放置', () => {
    const { reg, world } = makeWorld();
    // (5,21,5) 是水，脚下 (5,20,5) 是沙子（实心）
    expect(isWaterCell(reg, world.getBlock(5, 21, 5))).toBe(true);
    expect(canPlaceConduitAt(world, reg, 5, 21, 5)).toBe(true);
  });

  it('非水格 / 脚下悬空都拒绝', () => {
    const { reg, world } = makeWorld();
    expect(canPlaceConduitAt(world, reg, 5, 20, 5)).toBe(false); // 沙地不是水
    // (5,24,5) 是水但脚下 (5,23,5) 也是水 → 悬空
    expect(canPlaceConduitAt(world, reg, 5, 24, 5)).toBe(false);
  });
});

describe('潮涌核心 · 作用范围', () => {
  it('半径内持有、超出不含；边界为闭区间', () => {
    const c = { x: 0, y: 0, z: 0 };
    expect(withinConduitRange(c.x, c.y, c.z, CONDUIT_RANGE, 0, 0)).toBe(true);
    expect(withinConduitRange(c.x, c.y, c.z, CONDUIT_RANGE + 1, 0, 0)).toBe(false);
    const d = Math.sqrt(CONDUIT_RANGE * CONDUIT_RANGE - 1);
    expect(withinConduitRange(c.x, c.y, c.z, d, 1, 0)).toBe(true);
    expect(withinConduitRange(c.x, c.y, c.z, d + 1, 1, 0)).toBe(false);
  });

  it('三维球面而非圆柱（高处离开范围）', () => {
    expect(withinConduitRange(0, 0, 0, 0, CONDUIT_RANGE + 1, 0)).toBe(false);
  });
});
