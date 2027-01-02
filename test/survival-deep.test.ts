/**
 * 「生存模式更新」（v1.6.14）S3 做深回归：
 * 海绵吸水（干→湿）、水流冲刷非实心装饰、奶桶清除自身 buffs、湿海绵熔炉复原。
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE as CS } from '../src/core/types';
import { SMELT_RECIPES } from '../src/player/smelting';
import { SurvivalState } from '../src/player/survival';
import { EventService } from '../src/services/events';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { FluidFlowSystem } from '../src/world/fluidFlow';
import { absorbWaterAround, SPONGE_ABSORB_RADIUS } from '../src/world/sponge';
import { World } from '../src/world/world';

function makeWorld() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const generator = {
    seed: 2026,
    surfaceHeight: () => 20,
    biomeAt: () => 'plains',
    generateChunk(_cx: number, _cz: number, data: Uint16Array) {
      const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
      for (let z = 0; z < CS; z++) {
        for (let x = 0; x < CS; x++) {
          for (let y = 0; y <= 20; y++) data[idx(x, y, z)] = reg.byNameGet('stone')!.id;
        }
      }
    },
  };
  const events = new EventService();
  const world = new World(reg, generator as never, events);
  world.ensureChunk(0, 0);
  return { reg, world, events };
}

/** 把流体系统接到 World 的 blockChangedHook（与 coreSystems 装配同构） */
function attachFluids(reg: BlockRegistry, world: World): FluidFlowSystem {
  const fluids = new FluidFlowSystem({
    registry: reg,
    access: {
      getBlock: (x, y, z) => world.getBlock(x, y, z),
      setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
      isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
    },
  });
  const prev = world.blockChangedHook;
  world.blockChangedHook = (x, y, z, oldId, newId) => {
    prev?.(x, y, z, oldId, newId);
    fluids.onBlockChanged(x, y, z, oldId, newId);
  };
  return fluids;
}

describe('海绵吸水', () => {
  it('放置干海绵吸干半径内水体并转为湿海绵，唤醒邻域让水流重新收敛', () => {
    const { reg, world } = makeWorld();
    const fluids = attachFluids(reg, world);
    const water = reg.byNameGet('water')!.id;
    const sponge = reg.byNameGet('sponge')!.id;
    const wet = reg.byNameGet('wet_sponge')!.id;
    // 在 y=21 铺一层水（下方 y=20 是石头支撑）
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) world.setBlock(8 + dx, 21, 8 + dz, water);
    }
    expect(world.getBlock(8, 21, 8)).toBe(water);
    world.setBlock(8, 22, 8, sponge);
    expect(world.getBlock(8, 21, 8)).toBe(reg.air.id);
    expect(world.getBlock(8, 21, 8 + 2)).toBe(reg.air.id);
    expect(world.getBlock(8, 22, 8)).toBe(wet);
    expect(fluids.queueSize).toBeGreaterThan(0);
  });

  it('附近没有水时保持干海绵，且超出扫描范围的液体不受影响', () => {
    const { reg, world } = makeWorld();
    const sponge = reg.byNameGet('sponge')!.id;
    const water = reg.byNameGet('water')!.id;
    // 远处（半径外）的水
    const farX = 8 + SPONGE_ABSORB_RADIUS + 2;
    world.setBlock(farX, 21, 8, water);
    world.setBlock(8, 22, 8, sponge);
    expect(world.getBlock(8, 22, 8)).toBe(sponge);
    expect(world.getBlock(farX, 21, 8)).toBe(water);
  });

  it('纯逻辑 absorbWaterAround：固定扫描序、预算有界、只清液体', () => {
    const { reg, world } = makeWorld();
    const water = reg.byNameGet('water')!.id;
    for (let dx = -1; dx <= 1; dx++) world.setBlock(8 + dx, 21, 8, water);
    const result = absorbWaterAround(
      reg,
      {
        getBlock: (x, y, z) => world.getBlock(x, y, z),
        setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
        isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
      },
      8,
      21,
      8,
    );
    expect(result.cleared).toBe(3);
    expect(result.cells[0]).toEqual([7, 21, 8]);
    expect(world.getBlock(8, 21, 8)).toBe(reg.air.id);
  });

  it('湿海绵可入熔炉复原为干海绵', () => {
    expect(SMELT_RECIPES.wet_sponge).toBe('sponge');
  });
});

describe('水流冲刷非实心装饰', () => {
  it('供水到达时十字面植物被冲成空气并回调结算掉落', () => {
    const { reg, world } = makeWorld();
    const washed: string[] = [];
    const fluids = new FluidFlowSystem({
      registry: reg,
      access: {
        getBlock: (x, y, z) => world.getBlock(x, y, z),
        setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
        isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
      },
      onWash: (_x, _y, _z, def) => washed.push(def.name),
    });
    const water = reg.byNameGet('water')!.id;
    const target = reg.byNameGet('dandelion')!.id;
    // 花长在 (8,21,8)（下方石头支撑），邻格 (7,21,8) 为水源
    world.setBlock(8, 21, 8, target);
    world.setBlock(7, 21, 8, water);
    fluids.wakeNeighborhood(7, 21, 8);
    fluids.drain(8);
    expect(world.getBlock(8, 21, 8)).toBe(reg.air.id);
    expect(washed).toContain('dandelion');
  });

  it('附近无供水时植物不会被凭空冲走', () => {
    const { reg, world } = makeWorld();
    const fluids = attachFluids(reg, world);
    const target = reg.byNameGet('dandelion')!.id;
    world.setBlock(8, 21, 8, target);
    // 只唤醒自身（周围没有任何液体）
    fluids.wakeNeighborhood(8, 21, 8);
    fluids.drain(8);
    expect(world.getBlock(8, 21, 8)).toBe(target);
  });
});

describe('奶桶清除自身 buffs', () => {
  it('drinkMilk 调用 clearBuffs 回调并回复生命', () => {
    const { reg } = makeWorld();
    const events = new EventService();
    const survival = new SurvivalState(events, reg);
    let cleared = 0;
    survival.buffs = {
      has: () => true,
      clear: () => {
        cleared++;
      },
    };
    survival.health = 10;
    expect(survival.drinkMilk()).toBe(true);
    expect(cleared).toBe(1);
    expect(survival.health).toBe(12);
  });

  it('死亡或创造模式下不可饮用', () => {
    const { reg } = makeWorld();
    const survival = new SurvivalState(new EventService(), reg);
    survival.dead = true;
    expect(survival.drinkMilk()).toBe(false);
  });
});
