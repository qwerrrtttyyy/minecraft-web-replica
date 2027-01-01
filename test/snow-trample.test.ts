/**
 * P5-15 雪层踩踏形变回归。
 *
 * 覆盖：
 * 1. 纯机制：踩实 = 层级 -1，逐层降到空气；非雪格不动；
 * 2. 存档口径：写库走环境通道（record=false），不进玩家编辑差分——与融化同口径，重载后由
 *    生成器复原（已知取舍，原版会保留）；
 * 3. 边界：雪层家族全体（380~387）都可踩，满 8 层踩后变 7 层（几何凹陷可见）。
 *
 * 零 three / DOM，直吃 src TS（TST-002）。
 */
import { describe, expect, it } from 'vitest';
import { EventService } from '../src/core/events';
import { CHUNK_SIZE } from '../src/core/types';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import type { IWorldGenerator } from '../src/world/generator';
import { registerSnowLayerVariants } from '../src/world/snowLayer';
import { trampleSnowAt } from '../src/world/snowTrample';
import { World } from '../src/world/world';

const CS = CHUNK_SIZE;
const GROUND_Y = 30;

function makeWorld() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  registerSnowLayerVariants(reg);
  const grass = reg.byNameGet('grass')!.id;
  const gen: IWorldGenerator = {
    seed: 1,
    generateChunk(_cx, _cz, data) {
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          data[(GROUND_Y * CS + lz) * CS + lx] = grass;
        }
      }
    },
    surfaceHeight: () => GROUND_Y,
    biomeAt: () => 'plains',
    columnInfo: (x, z) => ({
      x,
      z,
      height: GROUND_Y,
      biome: 'plains' as const,
      temperature: 0.9,
      humidity: 0.5,
      slope: 0,
    }),
  };
  const world = new World(reg, gen, new EventService());
  world.ensureChunk(0, 0);
  return { reg, world };
}

describe('雪层踩踏形变', () => {
  it('踩实一层：8 层 → 7 层，逐层降到空气', () => {
    const { reg, world } = makeWorld();
    const eight = reg.byNameGet('snow_layer_8')!.id;
    const seven = reg.byNameGet('snow_layer_7')!.id;
    world.setBlock(5, GROUND_Y + 1, 5, eight);
    expect(trampleSnowAt(world, 5, GROUND_Y + 1, 5)).toBe(seven);
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(seven);
    // 一直踩到 1 层后再踩一次 → 空气
    let guard = 0;
    while (world.getBlock(5, GROUND_Y + 1, 5) !== 0 && guard++ < 10) {
      trampleSnowAt(world, 5, GROUND_Y + 1, 5);
    }
    expect(guard).toBe(7); // 8→7→…→1→空气 共 7 次
    expect(world.getBlock(5, GROUND_Y + 1, 5)).toBe(0);
  });

  it('非雪格不动，返回 null（草 / 空气 / 石头）', () => {
    const { world } = makeWorld();
    expect(trampleSnowAt(world, 5, GROUND_Y + 1, 5)).toBeNull(); // 空气
    expect(trampleSnowAt(world, 5, GROUND_Y, 5)).toBeNull(); // 草方块地表
  });

  it('环境口径：不进玩家编辑差分（重载后由生成器复原，与融化一致）', () => {
    const { reg, world } = makeWorld();
    const eight = reg.byNameGet('snow_layer_8')!.id;
    world.setBlock(6, GROUND_Y + 1, 6, eight, false);
    const before = world.edits.size;
    trampleSnowAt(world, 6, GROUND_Y + 1, 6);
    expect(world.getBlock(6, GROUND_Y + 1, 6)).toBe(reg.byNameGet('snow_layer_7')!.id);
    expect(world.edits.size).toBe(before);
  });
});
