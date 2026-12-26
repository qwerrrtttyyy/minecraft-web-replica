/**
 * 基础体验还原工程 第二轮：箱子储物纯逻辑回归。
 *
 * 覆盖：方块 id 377 末位追加与账本顺延、27 格堆叠 / 合并 / 取回、存档往返、
 * 载档按差分过滤、未注册材料降级、合成配方与存档校验。
 */

import { describe, expect, it } from 'vitest';
import { CHEST_SLOTS, CHEST_STACK_LIMIT, ChestStore, filterChestSaves } from '../src/player/chest';
import { matchRecipe, recipeFits } from '../src/player/crafting';
import { itemDef } from '../src/player/survival';
import { normalizeSave, validateSave } from '../src/save/save';
import {
  BlockRegistry,
  MAX_BLOCK_ID,
  MOD_BLOCK_ID_CAPACITY,
  MOD_BLOCK_ID_START,
  registerBuiltinBlocks,
} from '../src/world/blocks';

const registry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};

describe('箱子方块与账本', () => {
  it('箱子末位追加在 id 377（附魔台 378 / 铁砧 379 / 薄雪层 380 收尾于其后），mod 分配器顺延到 381', () => {
    const reg = registry();
    const chest = reg.byNameGet('chest');
    expect(chest?.id).toBe(377);
    expect(chest?.label).toBe('箱子');
    expect(chest?.shape).toBe('cube');
    expect(chest?.sound).toBe('wood');
    expect(reg.all().length).toBe(344);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(380);
    expect(MOD_BLOCK_ID_START).toBe(381);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65535 - 381 + 1);
    expect(MAX_BLOCK_ID).toBe(65535);
  });

  it('8 个木板围一圈合成箱子（3×3 工作台）', () => {
    const grid = [
      'oak_planks',
      'oak_planks',
      'oak_planks',
      'oak_planks',
      null,
      'oak_planks',
      'oak_planks',
      'oak_planks',
      'oak_planks',
    ];
    const hit = matchRecipe(grid, 3);
    expect(hit).not.toBeNull();
    expect(hit!.recipe.id).toBe('chest');
    expect(hit!.result.material).toBe('chest');
    expect(hit!.result.count).toBe(1);
    expect(recipeFits(hit!.recipe, 3)).toBe(true);
    expect(recipeFits(hit!.recipe, 2)).toBe(false);
    // 任意木板都可（材料组）
    const birch = matchRecipe(
      grid.map((m) => (m === 'oak_planks' ? 'birch_planks' : m)),
      3,
    );
    expect(birch?.recipe.id).toBe('chest');
    // 多一个不相干材料不匹配
    expect(matchRecipe([...grid.slice(0, 4), 'stone', ...grid.slice(5)], 3)).toBeNull();
  });
});

describe('ChestStore 存取与堆叠', () => {
  it('默认 27 格空槽，put 合并同类并受 64 一叠上限约束，溢出顺延到下一格', () => {
    const store = new ChestStore();
    const slots = store.cell(1, 2, 3);
    expect(slots).toHaveLength(CHEST_SLOTS);
    expect(slots.every((s) => s === null)).toBe(true);

    expect(store.put(1, 2, 3, 'cobblestone', 70)).toBe(70);
    expect(slots[0]).toEqual({ material: 'cobblestone', count: CHEST_STACK_LIMIT });
    expect(slots[1]).toEqual({ material: 'cobblestone', count: 6 });

    // 再放同类：优先补满已有槽
    expect(store.put(1, 2, 3, 'cobblestone', 5)).toBe(5);
    expect(slots[0]!.count).toBe(64);
    expect(slots[1]!.count).toBe(11);

    // 非正 / 非有限数量不入库
    expect(store.put(1, 2, 3, 'dirt', 0)).toBe(0);
    expect(store.put(1, 2, 3, 'dirt', -3)).toBe(0);
    expect(store.put(1, 2, 3, 'dirt', Number.NaN)).toBe(0);
  });

  it('箱子装满 27 格后 put 返回实际存入数（不会超格）', () => {
    const store = new ChestStore();
    const capacity = CHEST_SLOTS * CHEST_STACK_LIMIT;
    expect(store.put(0, 0, 0, 'dirt', capacity + 10)).toBe(capacity);
    expect(store.put(0, 0, 0, 'dirt', 1)).toBe(0);
    const slots = store.cell(0, 0, 0);
    expect(slots.filter((s) => s !== null)).toHaveLength(CHEST_SLOTS);
  });

  it('takeSlot 取走整叠，越界 / 空槽返回 null', () => {
    const store = new ChestStore();
    store.put(4, 5, 6, 'apple', 3);
    expect(store.takeSlot(4, 5, 6, 0)).toEqual({ material: 'apple', count: 3 });
    expect(store.takeSlot(4, 5, 6, 0)).toBeNull();
    expect(store.takeSlot(4, 5, 6, -1)).toBeNull();
    expect(store.takeSlot(4, 5, 6, CHEST_SLOTS)).toBeNull();
    expect(store.takeSlot(4, 5, 6, 1.5)).toBeNull();
    // 未知坐标不创建空箱
    expect(store.takeSlot(9, 9, 9, 0)).toBeNull();
    expect(store.peek(9, 9, 9)).toBeNull();
  });

  it('takeAll 释放坐标并返回全部内容（挖掉箱子掉落用）', () => {
    const store = new ChestStore();
    store.put(2, 3, 4, 'cod', 5);
    store.put(2, 3, 4, 'iron_ingot', 2);
    const contents = store.takeAll(2, 3, 4).filter((s): s is NonNullable<typeof s> => s !== null);
    expect(contents).toEqual([
      { material: 'cod', count: 5 },
      { material: 'iron_ingot', count: 2 },
    ]);
    expect(store.peek(2, 3, 4)).toBeNull();
    expect(store.takeAll(2, 3, 4)).toEqual([]);
  });

  it('serialize 跳过空箱，restore 往返保持槽位', () => {
    const store = new ChestStore();
    store.cell(1, 1, 1); // 空箱不落盘
    store.put(2, 2, 2, 'apple', 4);
    store.put(2, 2, 2, 'dirt', 70);
    const saved = store.serialize();
    expect(saved).toHaveLength(1);
    expect(saved[0].pos).toEqual([2, 2, 2]);
    expect(saved[0].slots).toHaveLength(CHEST_SLOTS);
    expect(saved[0].slots[0]).toEqual(['apple', 4]);
    expect(saved[0].slots[1]).toEqual(['dirt', 64]);
    expect(saved[0].slots[2]).toEqual(['dirt', 6]);

    const restored = new ChestStore();
    restored.restore(saved);
    expect(restored.peek(2, 2, 2)).toEqual(store.peek(2, 2, 2));
    expect(restored.peek(1, 1, 1)).toBeNull();
  });

  it('filterChestSaves：差分里仍是箱子（或没有差分）的保留，被换成别的方块的丢弃', () => {
    const cells = [
      { pos: [1, 2, 3] as [number, number, number], slots: [['apple', 1] as [string, number]] },
      { pos: [7, 8, 9] as [number, number, number], slots: [['dirt', 1] as [string, number]] },
    ];
    const chestId = 377;
    const stoneId = 1;
    const edits = new Map<string, number>([
      ['1,2,3', chestId],
      ['7,8,9', stoneId],
    ]);
    expect(filterChestSaves(cells, edits, chestId).map((c) => c.pos.join(','))).toEqual(['1,2,3']);
    // 差分里没有该坐标：保留（宁可留一个无害幽灵箱，也不吞掉玩家物品）
    expect(filterChestSaves(cells, new Map(), chestId)).toHaveLength(2);
  });

  it('degradeUnknown：未注册材料清空并记录警告，其余保留', () => {
    const store = new ChestStore();
    store.put(3, 4, 5, 'apple', 2);
    store.put(3, 4, 5, 'test:missing_item', 9);
    const warnings: string[] = [];
    const isKnown = (m: string) => m === 'apple' || itemDef(m) !== undefined;
    expect(store.degradeUnknown(isKnown, warnings)).toBe(1);
    const slots = store.peek(3, 4, 5)!;
    expect(slots[0]).toEqual({ material: 'apple', count: 2 });
    expect(slots[1]).toBeNull();
    expect(warnings[0]).toContain('test:missing_item');
  });
});

describe('箱子存档校验', () => {
  const base = () => ({
    version: 3 as const,
    palette: ['stone'],
    seed: 1,
    mode: 'survival' as const,
    edits: [] as [string, number][],
    player: { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, fly: false },
    survival: {
      health: 20,
      hunger: 20,
      saturation: 20,
      warmth: 0,
      breath: 15,
      inventory: [] as [string, number][],
      spawn: { x: 0, y: 64, z: 0 },
    },
    dayTime: 0.3,
    hotbar: Array.from({ length: 9 }, () => null),
    slot: 0,
    settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
    savedAt: 1,
  });

  it('chests 为可选字段：旧档缺省仍通过，合法快照通过并可 normalize', () => {
    const legacy = base();
    expect(validateSave(legacy)).toBe(true);
    const withChest = {
      ...legacy,
      chests: {
        v: 1 as const,
        cells: [{ pos: [1, 2, 3] as [number, number, number], slots: [['apple', 4] as [string, number], null] }],
      },
    };
    expect(validateSave(withChest)).toBe(true);
    expect(normalizeSave(withChest)?.chests?.cells[0].slots[0]).toEqual(['apple', 4]);
  });

  it('非法箱子快照判坏：版本错 / 坐标越界 / 槽位过多 / 数量非法', () => {
    const legacy = base();
    const mk = (cells: unknown, v = 1) => ({ ...legacy, chests: { v, cells } });
    expect(validateSave(mk([], 2))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 999, 3], slots: [] }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2], slots: [] }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2, 3], slots: Array.from({ length: 28 }, () => null) }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2, 3], slots: [['apple', 0]] }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2, 3], slots: [['apple', 1.5]] }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2, 3], slots: [['', 1]] }]))).toBe(false);
    expect(validateSave(mk([{ pos: [1, 2, 3], slots: ['apple'] }]))).toBe(false);
  });
});
