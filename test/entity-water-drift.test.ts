import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DropManager } from '../src/entity/droppedItem';
import type { TextureAtlas } from '../src/gfx/atlas';
import { EventService } from '../src/services/events';
import { BlockRegistry, flowWaterId, registerBuiltinBlocks } from '../src/world/blocks';
import { DROP_DRIFT_TARGET, FLUID_ENTITY_DRIFT_MAX, FluidFlowSystem, sampleEntityDrift } from '../src/world/fluidFlow';
import { DefaultGenerator } from '../src/world/generator';
import { World } from '../src/world/world';

function makeWorld(): { world: World; reg: BlockRegistry; fluids: FluidFlowSystem; y0: number; zc: number } {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const world = new World(reg, new DefaultGenerator(4242, reg), new EventService());
  const stone = reg.byNameGet('stone')!.id;
  for (let cx = -3; cx <= 1; cx++) {
    for (let cz = -1; cz <= 1; cz++) world.ensureChunk(cx, cz);
  }
  const y0 = 80;
  const zc = 0;
  // 1 格宽直线水渠（x=-8..14）：两侧石墙防止漂移物横向逃逸，水从 (4, y0+1, zc) 发源向 +x 扩散
  for (let x = -8; x <= 14; x++) {
    world.setBlock(x, y0, zc, stone, false);
    world.setBlock(x, y0, zc - 1, stone, false);
    world.setBlock(x, y0, zc + 1, stone, false);
  }
  // 对照静水塘（x=-42..-38，中心四邻同为水源）：仅中间一格四周被水面包围
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      world.setBlock(-40 + dx, y0, zc + dz, stone, false);
    }
  }
  const fluids = new FluidFlowSystem({
    registry: reg,
    access: {
      getBlock: (x, y, z) => world.getBlock(x, y, z),
      setBlock: (x, y, z, id) => world.setBlock(x, y, z, id),
      isChunkLoaded: (x, z) => world.isChunkLoadedAt(x, z),
    },
    seedChunksPerTick: 0,
  });
  world.blockChangedHook = (x, y, z, oldId, newId) => fluids.onBlockChanged(x, y, z, oldId, newId);
  return { world, reg, fluids, y0, zc };
}

function stubAtlas(): TextureAtlas {
  return {
    texture: {},
    makeItemGeometry: () => new THREE.BoxGeometry(0.25, 0.25, 0.25),
    makeBlockGeometry: () => new THREE.BoxGeometry(1, 1, 1),
    avgColor: () => [1, 1, 1],
  } as unknown as TextureAtlas;
}

describe('水流推动实体（生物 / 掉落物共用口径）', () => {
  it('顺流漂移方向指向低水位且封顶在常量；静水塘中心为 0', () => {
    const { world, reg, fluids, y0, zc } = makeWorld();
    const waterId = reg.byNameGet('water')!.id;

    // 水渠发源
    world.setBlock(4, y0 + 1, zc, waterId);
    // 静水塘 3×3 全水源
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) world.setBlock(-40 + dx, y0 + 1, zc + dz, waterId, false);
    }
    fluids.drain(200);
    for (let l = 1; l <= 7; l++) expect(world.getBlock(4 + l, y0 + 1, zc)).toBe(flowWaterId(l));

    const mid = sampleEntityDrift(reg, (x, y, z) => world.getBlock(x, y, z), 5, y0 + 1, zc, FLUID_ENTITY_DRIFT_MAX);
    expect(mid.x).toBeGreaterThan(0); // 指向更低的下游
    expect(Math.abs(mid.z)).toBeLessThan(1e-9); // 两侧是实心墙，不产生横向分力
    expect(Math.hypot(mid.x, mid.z)).toBeLessThanOrEqual(FLUID_ENTITY_DRIFT_MAX);

    const pond = sampleEntityDrift(reg, (x, y, z) => world.getBlock(x, y, z), -40, y0 + 1, zc, FLUID_ENTITY_DRIFT_MAX);
    expect(pond).toEqual({ x: 0, z: 0 }); // 四邻满度相同，不推
  });

  it('流水中掉落物被推向下游并停留在水渠内，静水中的不漂；暂停态不推进', () => {
    const { world, reg, fluids, y0, zc } = makeWorld();
    const waterId = reg.byNameGet('water')!.id;
    world.setBlock(4, y0 + 1, zc, waterId);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) world.setBlock(-40 + dx, y0 + 1, zc + dz, waterId, false);
    }
    fluids.drain(200);

    const drops = new DropManager({ scene: new THREE.Scene(), atlas: stubAtlas(), seed: 42, world });
    const playerPos = new THREE.Vector3(-100, y0, zc);
    const dt = 1 / 60;

    drops.spawn('stone', 1, 6.5, y0 + 1.2, zc + 0.5, 't:river'); // L2 流水格上方
    drops.spawn('stone', 1, -39.5, y0 + 1.2, zc + 0.5, 't:pond'); // 静水塘中心格

    const riverStartX = 6.5;
    const pondStartX = -39.5;
    for (let i = 0; i < 60 * 6; i++) drops.update(dt, playerPos, true);

    const [river, pond] = drops.items;
    expect(river).toBeDefined();
    expect(pond).toBeDefined();
    expect(river.pos.x).toBeGreaterThan(riverStartX + 0.5); // 明显下游位移
    expect(Math.abs(river.pos.z - (zc + 0.5))).toBeLessThan(0.5); // 未冲出 1 格宽水渠
    expect(river.vel.length()).toBeLessThan(2.5); // 有界：阻尼与加速度平衡
    expect(Math.abs(pond.pos.x - pondStartX)).toBeLessThan(0.15); // 静水不推

    // 掉落物漂移目标上限不超过生物推力上限，保证整体节奏温和
    expect(DROP_DRIFT_TARGET).toBeLessThanOrEqual(FLUID_ENTITY_DRIFT_MAX);

    const before = river.pos.x;
    for (let i = 0; i < 10; i++) drops.update(dt, playerPos, false);
    expect(river.pos.x).toBe(before); // 暂停态不推进
  });
});
