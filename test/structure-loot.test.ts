/**
 * P5-4：结构箱锚点 / 确定性战利品池 / 播种守卫 / 生成端到端回归。
 *
 * 覆盖：锚点在模板内是空气格且有支撑、池不重叠与条目合法、同种子同坐标两次一致、
 * 数量边界、空池兜底、防刷守卫（编辑差分 / 锚点判定 / seeded 痕迹）、
 * 存档往返保留播种痕迹、固定 seed 生成世界枚举结构箱并复跑逐项一致。
 */

import { describe, expect, it } from 'vitest';
import {
  type StructureChestSeedSource,
  seedStructureChestAt,
  seedStructureChestsInChunk,
} from '../src/bootstrap/structureChests';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { ChestStore, filterChestSaves } from '../src/player/chest';
import { itemDef } from '../src/player/survival';
import { normalizeSave, validateSave } from '../src/save/save';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator } from '../src/world/generator';
import {
  rollStructureLoot,
  STRUCTURE_CHEST_ANCHORS,
  STRUCTURE_CHESTS_PER_STRUCTURE,
  STRUCTURE_LOOT_FALLBACK,
  STRUCTURE_LOOT_KINDS,
  STRUCTURE_LOOT_POOLS,
  STRUCTURE_LOOT_SLOTS_MAX,
  STRUCTURE_LOOT_SLOTS_MIN,
  type StructureLootEntry,
  type StructureLootKind,
} from '../src/world/structureLoot';
import {
  BRONZE_RUIN_PALETTE,
  buildStructure,
  DUNGEON_PALETTE,
  KARST_CAVERN_PALETTE,
  LAVA_CHAMBER_PALETTE,
  OCEAN_RUINS_PALETTE,
  SHIPWRECK_PALETTE,
  STARLIGHT_RUIN_PALETTE,
  type StructurePalette,
  TROPIC_RUIN_PALETTE,
  WASTELAND_RUIN_PALETTE,
} from '../src/world/structures';

const CS = CHUNK_SIZE;

/** 每种结构实际使用的配色（锚点与配色无关，这里按生成器的真实选择校验） */
const KIND_PALETTES: Record<StructureLootKind, StructurePalette> = {
  dungeon: DUNGEON_PALETTE,
  shipwreck: SHIPWRECK_PALETTE,
  ocean_ruins: OCEAN_RUINS_PALETTE,
  tropical_ruin: TROPIC_RUIN_PALETTE,
  wasteland_ruin: WASTELAND_RUIN_PALETTE,
  bronze_ruin: BRONZE_RUIN_PALETTE,
  starlight_ruin: STARLIGHT_RUIN_PALETTE,
  karst_cavern: KARST_CAVERN_PALETTE,
  lava_chamber: LAVA_CHAMBER_PALETTE,
};

describe('结构箱锚点', () => {
  it('九种结构各配置 1 只箱（上限常量 = 1），锚点为模板空气格且脚下有支撑', () => {
    expect(STRUCTURE_CHESTS_PER_STRUCTURE).toBe(1);
    expect(Object.keys(STRUCTURE_CHEST_ANCHORS).sort()).toEqual([...STRUCTURE_LOOT_KINDS].sort());
    for (const kind of STRUCTURE_LOOT_KINDS) {
      const anchor = STRUCTURE_CHEST_ANCHORS[kind];
      const shape = buildStructure(kind, KIND_PALETTES[kind]);
      expect(anchor.dx).toBeGreaterThanOrEqual(0);
      expect(anchor.dx).toBeLessThan(shape.width);
      expect(anchor.dz).toBeGreaterThanOrEqual(0);
      expect(anchor.dz).toBeLessThan(shape.depth);
      expect(anchor.dy).toBeGreaterThanOrEqual(1);
      expect(anchor.dy).toBeLessThan(shape.height);
      // 落点不能被模板占用（含后写覆盖的情况）
      const occupied = shape.blocks.filter((b) => b.dx === anchor.dx && b.dy === anchor.dy && b.dz === anchor.dz);
      expect(occupied, `${kind} 锚点被模板占用`).toHaveLength(0);
      // 脚下必须有实心支撑（箱子不能悬空）
      const support = shape.blocks.some((b) => b.dx === anchor.dx && b.dy === anchor.dy - 1 && b.dz === anchor.dz);
      expect(support, `${kind} 锚点脚下无支撑`).toBe(true);
    }
  });
});

describe('战利品池', () => {
  it('池非空、条目合法、材料已注册，且池间材料不重叠（探索区分度）', () => {
    const seen = new Map<string, StructureLootKind>();
    for (const kind of STRUCTURE_LOOT_KINDS) {
      const pool = STRUCTURE_LOOT_POOLS[kind];
      expect(pool.length, `${kind} 池为空`).toBeGreaterThan(0);
      for (const entry of pool) {
        expect(entry.material.length).toBeGreaterThan(0);
        expect(Number.isInteger(entry.min)).toBe(true);
        expect(Number.isInteger(entry.max)).toBe(true);
        expect(entry.max).toBeGreaterThanOrEqual(entry.min);
        expect(entry.min).toBeGreaterThanOrEqual(1);
        expect(entry.weight).toBeGreaterThan(0);
        expect(itemDef(entry.material), `${kind}:${entry.material} 未注册`).toBeDefined();
        expect(
          seen.has(entry.material),
          `材料 ${entry.material} 同时出现在 ${seen.get(entry.material)} 与 ${kind}`,
        ).toBe(false);
        seen.set(entry.material, kind);
      }
    }
  });

  it('同 seed + 同箱坐标两次抽取逐项一致；不同坐标 / 种子 / 池有差异（非恒等）', () => {
    const seed = 20261225;
    const a = rollStructureLoot(seed, 11, 64, -7, 'dungeon');
    const b = rollStructureLoot(seed, 11, 64, -7, 'dungeon');
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);

    const variants = new Set<string>();
    for (let i = 0; i < 8; i++) {
      variants.add(
        JSON.stringify(
          rollStructureLoot(seed, i * 3, 60 + i, -i * 5, STRUCTURE_LOOT_KINDS[i % STRUCTURE_LOOT_KINDS.length]),
        ),
      );
    }
    variants.add(JSON.stringify(rollStructureLoot(seed + 1, 11, 64, -7, 'dungeon')));
    variants.add(JSON.stringify(rollStructureLoot(seed, 12, 64, -7, 'dungeon')));
    expect(variants.size).toBeGreaterThan(1);
  });

  it('数量边界：堆数 2~4，每组数量落在对应条目的 [min,max]', () => {
    const seed = 777;
    for (const kind of STRUCTURE_LOOT_KINDS) {
      const pool = STRUCTURE_LOOT_POOLS[kind];
      const limits = new Map(pool.map((e) => [e.material, e]));
      for (let i = 0; i < 24; i++) {
        const slots = rollStructureLoot(seed, i * 13, 50 + (i % 9), -i * 7, kind);
        expect(slots.length).toBeGreaterThanOrEqual(STRUCTURE_LOOT_SLOTS_MIN);
        expect(slots.length).toBeLessThanOrEqual(STRUCTURE_LOOT_SLOTS_MAX);
        for (const slot of slots) {
          const entry = limits.get(slot.material);
          expect(entry, `${kind} 抽到池外材料 ${slot.material}`).toBeDefined();
          expect(slot.count).toBeGreaterThanOrEqual(entry!.min);
          expect(slot.count).toBeLessThanOrEqual(entry!.max);
        }
      }
    }
  });

  it('空池兜底：缺池 / 空池 / 条目全非法都回落到兜底池，且不产出空箱', () => {
    const seed = 42;
    const cases: Array<Partial<Record<StructureLootKind, readonly StructureLootEntry[]>>> = [
      {},
      { dungeon: [] },
      { dungeon: [{ material: '', min: 0, max: 0, weight: 0 }] },
    ];
    for (const pools of cases) {
      const out = rollStructureLoot(seed, 1, 2, 3, 'dungeon', pools);
      expect(out.length).toBeGreaterThan(0);
      for (const slot of out) {
        expect(STRUCTURE_LOOT_FALLBACK.some((e) => e.material === slot.material)).toBe(true);
      }
    }
    expect(STRUCTURE_LOOT_FALLBACK.length).toBeGreaterThan(0);
  });
});

describe('播种守卫与防刷', () => {
  const chestId = 377;

  const fakeSource = (over: Partial<StructureChestSeedSource> = {}): StructureChestSeedSource => ({
    seed: 2026,
    blockIdAt: () => chestId,
    hasEdit: () => false,
    kindAt: () => 'dungeon',
    ...over,
  });

  it('只有「是箱子 + 无编辑 + 未播种 + 锚点命中」才补种，且幂等', () => {
    const store = new ChestStore();
    expect(seedStructureChestAt(fakeSource(), store, 5, 6, 7, chestId)).toBe(true);
    const first = store.peek(5, 6, 7)!;
    expect(first.some((s) => s !== null)).toBe(true);
    // 已播种：再调不重复写入
    expect(seedStructureChestAt(fakeSource(), store, 5, 6, 7, chestId)).toBe(false);
    expect(store.peek(5, 6, 7)).toEqual(first);
    // 三道守卫分别拦截
    expect(seedStructureChestAt(fakeSource({ hasEdit: () => true }), store, 9, 6, 7, chestId)).toBe(false);
    expect(seedStructureChestAt(fakeSource({ blockIdAt: () => 0 }), store, 9, 6, 7, chestId)).toBe(false);
    expect(seedStructureChestAt(fakeSource({ kindAt: () => null }), store, 9, 6, 7, chestId)).toBe(false);
    expect(seedStructureChestAt(fakeSource(), store, 9, 6, 7, undefined)).toBe(false);
    expect(store.peek(9, 6, 7)).toBeNull();
  });

  it('区块扫描只播真正落地的结构箱，重复扫描不重复补种', () => {
    const CS = CHUNK_SIZE;
    const data = new Uint16Array(CS * CS * WORLD_HEIGHT);
    const positions = [
      [1, 24, 2],
      [5, 30, 7],
      [9, 28, 12],
    ];
    for (const [lx, y, lz] of positions) data[(y * CS + lz) * CS + lx] = chestId;
    const store = new ChestStore();
    const source: StructureChestSeedSource = {
      seed: 2026,
      blockIdAt: (x, y, z) => (positions.some(([lx, py, lz]) => x === lx && y === py && z === lz) ? chestId : 0),
      hasEdit: () => false,
      kindAt: () => 'dungeon',
    };
    const chunk = { generated: true, data };
    expect(seedStructureChestsInChunk(source, store, 0, 0, chunk, chestId)).toBe(positions.length);
    expect(seedStructureChestsInChunk(source, store, 0, 0, chunk, chestId)).toBe(0);
    expect(store.peek(1, 24, 2)!.some((s) => s !== null)).toBe(true);
    expect(seedStructureChestsInChunk(source, store, 0, 0, { generated: false, data }, chestId)).toBe(0);
  });

  it('拿空后存档仍留播种痕迹：读档后不会被重刷（防读档刷物）', () => {
    const store = new ChestStore();
    expect(seedStructureChestAt(fakeSource(), store, 1, 2, 3, chestId)).toBe(true);
    // 模拟玩家把箱子拿空（不破坏方块）
    const slots = store.cell(1, 2, 3);
    for (let i = 0; i < slots.length; i++) slots[i] = null;

    const saved = store.serialize();
    expect(saved).toHaveLength(1);
    expect(saved[0].pos).toEqual([1, 2, 3]);
    expect(saved[0].seeded).toBe(true);
    expect(saved[0].slots.every((s) => s === null)).toBe(true);

    // 差分里没有该坐标 → 过滤时保留（宁可留无害幽灵箱，也不吞玩家物品）
    expect(filterChestSaves(saved, new Map(), chestId)).toHaveLength(1);

    const restored = new ChestStore();
    restored.restore(filterChestSaves(saved, new Map(), chestId));
    expect(restored.isSeeded(1, 2, 3)).toBe(true);
    expect(seedStructureChestAt(fakeSource(), restored, 1, 2, 3, chestId)).toBe(false);
    expect(restored.peek(1, 2, 3)!.every((s) => s === null)).toBe(true);
  });

  it('存档校验接受可选 seeded 标记，非法类型判坏', () => {
    const base = {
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
    };
    const cell = { pos: [1, 2, 3] as [number, number, number], slots: [['coal', 1] as [string, number]], seeded: true };
    expect(validateSave({ ...base, chests: { v: 1 as const, cells: [cell] } })).toBe(true);
    expect(normalizeSave({ ...base, chests: { v: 1 as const, cells: [cell] } })?.chests?.cells[0].seeded).toBe(true);
    expect(validateSave({ ...base, chests: { v: 1 as const, cells: [{ ...cell, seeded: 'yes' }] } })).toBe(false);
    // 旧档没有 seeded 字段仍通过
    expect(validateSave({ ...base, chests: { v: 1 as const, cells: [{ pos: cell.pos, slots: cell.slots }] } })).toBe(
      true,
    );
  });
});

describe('生成端到端（固定 seed）', () => {
  it('枚举结构箱与内容：每只箱都被识别为锚点；同 seed 二次生成逐项一致；坐标不重复', () => {
    const SEED = 20261225;
    const RANGE = 4;
    interface Found {
      x: number;
      y: number;
      z: number;
      kind: StructureLootKind;
      loot: { material: string; count: number }[];
    }
    const enumerate = (): Found[] => {
      const registry = new BlockRegistry();
      registerBuiltinBlocks(registry);
      const chestId = registry.byNameGet('chest')?.id;
      expect(chestId).toBeDefined();
      const gen = new DefaultGenerator(SEED, registry);
      const found: Found[] = [];
      for (let cz = -RANGE; cz <= RANGE; cz++) {
        for (let cx = -RANGE; cx <= RANGE; cx++) {
          const data = new Uint16Array(CS * CS * WORLD_HEIGHT);
          gen.generateChunk(cx, cz, data);
          for (let i = 0; i < data.length; i++) {
            if (data[i] !== chestId) continue;
            const y = Math.floor(i / (CS * CS));
            const rest = i - y * CS * CS;
            const lz = Math.floor(rest / CS);
            const lx = rest - lz * CS;
            const x = cx * CS + lx;
            const z = cz * CS + lz;
            // 每只生成的箱都必须能反查到结构种类（防止白放箱 / 锚点查询漂移）
            const kind = gen.structureChestKindAt(x, y, z);
            expect(kind, `(${x},${y},${z}) 的箱子未被识别为结构锚点`).not.toBeNull();
            found.push({ x, y, z, kind: kind!, loot: rollStructureLoot(SEED, x, y, z, kind!) });
          }
        }
      }
      return found;
    };

    const a = enumerate();
    expect(a.length).toBeGreaterThan(0);
    const keys = new Set(a.map((f) => `${f.x},${f.y},${f.z}`));
    expect(keys.size, '同一坐标出现多只结构箱').toBe(a.length);
    const b = enumerate();
    expect(b).toEqual(a);
  }, 120000);
});
