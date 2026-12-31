/**
 * P8-A 信标逻辑回归：金字塔层数、头顶净空、作用半径与仓库扫描。
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE as CS } from '../src/core/types';
import { EventService } from '../src/services/events/EventService';
import {
  BEACON_MAX_LEVEL,
  BeaconStore,
  type BeaconsSave,
  beaconInfoAt,
  beaconRange,
  defaultBeaconSelection,
  isBeaconsSave,
  pyramidLevel,
} from '../src/world/beacon';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { World } from '../src/world/world';

function makeWorld() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const stone = reg.byNameGet('stone').id;
  const copper = reg.byNameGet('copper_block').id;
  const glass = reg.byNameGet('glass').id;
  const beacon = reg.byNameGet('beacon').id;
  const generator = {
    seed: 2026,
    surfaceHeight: () => 20,
    biomeAt: () => 'plains',
    generateChunk(_cx: number, _cz: number, data: Uint16Array) {
      const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
      for (let z = 0; z < CS; z++) {
        for (let x = 0; x < CS; x++) {
          for (let y = 0; y <= 19; y++) data[idx(x, y, z)] = stone;
        }
      }
    },
  };
  const events = new EventService();
  const world = new World(reg, generator, events);
  world.ensureChunk(0, 0);
  return { reg, world, events, stone, copper, glass, beacon };
}

/** 在 (cx,cz) 处搭 level 层同心方形金字塔（每层 2l+1 见方），塔顶位于 yTop+1 */
function buildPyramid(world: World, copper: number, cx: number, z: number, yTop: number, level: number): void {
  for (let l = 1; l <= level; l++) {
    const y = yTop - l + 1;
    for (let dx = -l; dx <= l; dx++) {
      for (let dz = -l; dz <= l; dz++) world.setBlock(cx + dx, y, z + dz, copper);
    }
  }
}

describe('信标 · 金字塔与激活', () => {
  it('无金字塔为 0 层；1~4 层逐级识别；缺层即停', () => {
    const { reg, world, copper } = makeWorld();
    expect(pyramidLevel(world, reg, 8, 26, 8)).toBe(0);
    buildPyramid(world, copper, 8, 8, 25, 1);
    expect(pyramidLevel(world, reg, 8, 26, 8)).toBe(1);
    buildPyramid(world, copper, 8, 8, 25, 4);
    expect(pyramidLevel(world, reg, 8, 26, 8)).toBe(BEACON_MAX_LEVEL);
    // 挖掉第 2 层一角 → 只剩第 1 层
    world.setBlock(8, 24, 8, 0);
    expect(pyramidLevel(world, reg, 8, 26, 8)).toBe(1);
  });

  it('非矿物块（石头）不参与金字塔', () => {
    const { reg, world, stone } = makeWorld();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) world.setBlock(8 + dx, 25, 8 + dz, stone);
    }
    expect(pyramidLevel(world, reg, 8, 26, 8)).toBe(0);
  });

  it('头顶有实心方块则未激活；玻璃透光仍激活', () => {
    const { reg, world, copper, glass, stone } = makeWorld();
    buildPyramid(world, copper, 8, 8, 25, 1);
    world.setBlock(8, 26, 8, reg.byNameGet('beacon').id);
    expect(beaconInfoAt(world, reg, 8, 26, 8).active).toBe(true);
    world.setBlock(8, 28, 8, stone);
    const blocked = beaconInfoAt(world, reg, 8, 26, 8);
    expect(blocked.active).toBe(false);
    expect(blocked.topY).toBe(27);
    // 玻璃不透明标志为 false，不挡光束
    world.setBlock(8, 28, 8, glass);
    expect(beaconInfoAt(world, reg, 8, 26, 8).active).toBe(true);
  });
});

describe('信标 · 作用半径与仓库', () => {
  it('半径 20 / 30 / 40 / 50，越界收敛到端点', () => {
    expect([1, 2, 3, 4].map(beaconRange)).toEqual([20, 30, 40, 50]);
    expect(beaconRange(0)).toBe(20);
    expect(beaconRange(9)).toBe(50);
  });

  it('block:place / block:break 事件即时增删；轮询扫描兜底发现', () => {
    const { reg, world, events, copper, beacon } = makeWorld();
    const store = new BeaconStore(world, reg, events);
    expect(store.size).toBe(0);
    buildPyramid(world, copper, 8, 8, 25, 1);
    world.setBlock(8, 26, 8, beacon);
    events.emit('block:place', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.size).toBe(1);
    expect(store.all()[0].level).toBe(1);
    expect(store.all()[0].active).toBe(true);

    // 无事件的直接写入靠轮询找回（读档恢复路径）
    const store2 = new BeaconStore(world, reg, events);
    expect(store2.size).toBe(0);
    store2.update(0.25, 8, 8);
    expect(store2.size).toBe(1);
    expect(store2.all()[0].active).toBe(true);

    events.emit('block:break', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.size).toBe(0);
  });

  it('nearest：球面内取最近；超出半径 / 未激活返回 null', () => {
    const { reg, world, events, copper, beacon } = makeWorld();
    const store = new BeaconStore(world, reg, events);
    buildPyramid(world, copper, 8, 8, 25, 1); // 半径 20
    world.setBlock(8, 26, 8, beacon);
    events.emit('block:place', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.nearest(8.5, 26.5, 8.5)?.x).toBe(8);
    // dz≈20.5、dx=dy=0：超出 20 格半径
    expect(store.nearest(8.5, 26.5, 29)).toBeNull();
    // 未激活（挖掉塔身一角）后不再授予
    world.setBlock(8, 25, 8, 0);
    store.update(0.25, 8, 8);
    expect(store.nearest(8.5, 26.5, 8.5)).toBeNull();
  });
});

describe('信标 · P8-B 效果选择', () => {
  it('默认选择：1 层仅急迫；4 层追加生命恢复', () => {
    const { reg, world, events, copper, beacon } = makeWorld();
    const store = new BeaconStore(world, reg, events);
    buildPyramid(world, copper, 8, 8, 25, 4);
    world.setBlock(8, 26, 8, beacon);
    events.emit('block:place', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.selectionAt(8, 26, 8)).toEqual({ primary: 'haste', secondary: 'regeneration' });
    // 挖到只剩一层 → 默认推导立即变为无第二效果
    world.setBlock(8, 24, 8, 0);
    store.update(0.25, 8, 8);
    expect(defaultBeaconSelection(store.at(8, 26, 8)?.level ?? 0).secondary).toBeNull();
    expect(store.selectionAt(8, 26, 8).primary).toBe('haste');
  });

  it('面板写入生效；未满级时第二效果收敛为 null；破坏后清空', () => {
    const { reg, world, events, copper, beacon } = makeWorld();
    const store = new BeaconStore(world, reg, events);
    buildPyramid(world, copper, 8, 8, 25, 1);
    world.setBlock(8, 26, 8, beacon);
    events.emit('block:place', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.setSelection(8, 26, 8, { primary: 'speed', secondary: 'regeneration' })).toEqual({
      primary: 'speed',
      secondary: null,
    });
    // 补齐四层后可启用生命恢复
    buildPyramid(world, copper, 8, 8, 25, 4);
    store.update(0.25, 8, 8);
    expect(store.setSelection(8, 26, 8, { primary: 'speed', secondary: 'regeneration' })).toEqual({
      primary: 'speed',
      secondary: 'regeneration',
    });
    expect(store.selectionAt(8, 26, 8).primary).toBe('speed');
    events.emit('block:break', { x: 8, y: 26, z: 8, block: beacon });
    expect(store.selectionAt(8, 26, 8).primary).toBe('haste');
  });

  it('序列化 / 恢复往返；坏条目丢弃，合法字段通过校验', () => {
    const { reg, world, events, copper, beacon } = makeWorld();
    const store = new BeaconStore(world, reg, events);
    buildPyramid(world, copper, 8, 8, 25, 4);
    world.setBlock(8, 26, 8, beacon);
    events.emit('block:place', { x: 8, y: 26, z: 8, block: beacon });
    store.setSelection(8, 26, 8, { primary: 'strength', secondary: 'regeneration' });
    const save = store.serialize();
    expect(save.cells).toHaveLength(1);
    const store2 = new BeaconStore(world, reg);
    store2.restore(save);
    expect(store2.selectionAt(8, 26, 8)).toEqual({ primary: 'strength', secondary: 'regeneration' });

    const bad = {
      v: 1,
      cells: [
        ['8,26,8', { primary: 'nope', secondary: null }],
        ['x', { primary: 'haste', secondary: null }],
      ],
    };
    expect(isBeaconsSave(bad)).toBe(false);
    expect(isBeaconsSave({ v: 1, cells: [['8,26,8', { primary: 'jumpBoost', secondary: null }]] })).toBe(true);
    const drop = new BeaconStore(world, reg);
    drop.restore(bad as unknown as BeaconsSave);
    expect(drop.selectionAt(8, 26, 8).primary).toBe('haste');
  });
});
