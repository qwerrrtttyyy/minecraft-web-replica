/**
 * 存档格式 v3（palette 命名空间 + 两阶段解析 + 缺 mod 降级）回归。
 * 运行：npx vitest run test/save-v3-palette.test.ts
 *
 * 覆盖 mod 系统地基验证的三个前提：
 *  - 存档用方块名描述世界，载档后才映射回数字 id（mod 只剩 55 个 id 槽，数字 id 不可持久化）
 *  - 载档早于插件注册：stageEdits 暂存 → commitStagedEdits 在插件注册后解析
 *  - 名字解析不到时该格按 air 处理但坐标→原名保留，重新序列化仍写回 palette
 */
import { describe, expect, it } from 'vitest';
import { validateSave } from '../src/save/save';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { World } from '../src/world/world';

const AIR = 0;

function makeRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

function makeWorld(registry: BlockRegistry): World {
  const generator = {
    generateChunk() {},
    surfaceHeight() {
      return 32;
    },
  };
  const events = { emit() {} };
  return new World(registry, generator, events);
}

/** 存档里的一条编辑 + 它的坐标解析结果（测试断言用） */
function coords(k: string): [number, number, number] {
  const [x, y, z] = k.split(',').map(Number);
  return [x, y, z];
}

describe('save v3 palette', () => {
  it('往返：写入方块 → 序列化 → 反序列化后方块一致', () => {
    const registry = makeRegistry();
    const stone = registry.byNameGet('stone')!.id;
    const dirt = registry.byNameGet('dirt')!.id;
    const glass = registry.byNameGet('glass')!.id;

    const src = makeWorld(registry);
    src.setBlock(4, 20, 4, stone);
    src.setBlock(-5, 21, 7, dirt);
    src.setBlock(20, 22, -3, glass);
    src.setBlock(4, 20, 4, dirt); // 同坐标覆盖：只应留下最后一条

    const { palette, entries } = src.serializeEdits();
    // 只保存名字，不保存数字 id
    expect(palette).toEqual(['dirt', 'glass']);
    expect(entries).toHaveLength(3);
    expect(entries.every(([, i]) => typeof i === 'number' && i < palette.length)).toBe(true);

    const dst = makeWorld(registry);
    dst.stageEdits(palette, entries);
    // 阶段一只暂存：解析之前差分是空的
    expect(dst.edits.size).toBe(0);
    const result = dst.commitStagedEdits();
    expect(result).toEqual({ resolved: 3, unresolved: 0 });
    expect(dst.unresolved.size).toBe(0);

    for (const [k, id] of [
      ['4,20,4', dirt],
      ['-5,21,7', dirt],
      ['20,22,-3', glass],
    ] as const) {
      const [x, y, z] = coords(k);
      const chunk = dst.ensureChunk(Math.floor(x / 16), Math.floor(z / 16));
      expect(chunk.data[chunk.idx(x - Math.floor(x / 16) * 16, y, z - Math.floor(z / 16) * 16)]).toBe(id);
    }
  });

  it('降级：palette 含未注册名时该格为 air，坐标→原名进 unresolved', () => {
    const registry = makeRegistry();
    const stone = registry.byNameGet('stone')!.id;
    const w = makeWorld(registry);
    w.stageEdits(
      ['stone', 'my_mod:ghost'],
      [
        ['0,30,0', 0],
        ['1,30,0', 1],
      ],
    );
    expect(w.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 1 });

    const chunk = w.ensureChunk(0, 0);
    expect(chunk.data[chunk.idx(0, 30, 0)]).toBe(stone);
    // 不写 chunk：该格保持生成结果（测试生成器为全空气）
    expect(chunk.data[chunk.idx(1, 30, 0)]).toBe(AIR);
    expect(w.edits.has('1,30,0')).toBe(false);
    expect(w.unresolved.get('1,30,0')).toBe('my_mod:ghost');
  });

  it('恢复：降级后再序列化，palette 仍含原名且索引指向该坐标', () => {
    const registry = makeRegistry();
    const w = makeWorld(registry);
    w.stageEdits(['my_mod:ghost'], [['2,30,2', 0]]);
    w.commitStagedEdits();

    const { palette, entries } = w.serializeEdits();
    expect(palette).toContain('my_mod:ghost');
    const entry = entries.find(([k]) => k === '2,30,2');
    expect(entry).toBeDefined();
    expect(palette[entry![1]]).toBe('my_mod:ghost');

    // 装回 mod 后：新世界按同名 palette 解析成功
    const withMod = makeRegistry();
    withMod.register({
      name: 'my_mod:ghost',
      label: '幽灵石',
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: { top: 'stone', bottom: 'stone', side: 'stone' },
    });
    const restored = makeWorld(withMod);
    restored.stageEdits(palette, entries);
    expect(restored.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 0 });
    const ghost = withMod.byNameGet('my_mod:ghost')!.id;
    const chunk = restored.ensureChunk(0, 0);
    expect(chunk.data[chunk.idx(2, 30, 2)]).toBe(ghost);
    expect(restored.unresolved.size).toBe(0);
  });

  it('覆盖清理：降级后对同一坐标 setBlock，unresolved 条目被删除', () => {
    const registry = makeRegistry();
    const stone = registry.byNameGet('stone')!.id;
    const w = makeWorld(registry);
    w.stageEdits(['my_mod:ghost'], [['3,30,3', 0]]);
    w.commitStagedEdits();
    expect(w.unresolved.has('3,30,3')).toBe(true);

    w.setBlock(3, 30, 3, stone);
    expect(w.unresolved.has('3,30,3')).toBe(false);
    // 保存时该格按玩家写入的方块走，不会把旧 mod 方块复活
    const { palette, entries } = w.serializeEdits();
    const entry = entries.find(([k]) => k === '3,30,3')!;
    expect(palette[entry[1]]).toBe('stone');
    expect(palette).not.toContain('my_mod:ghost');
  });

  it('校验拒绝：v2 存档、palette 索引越界、palette 非字符串', () => {
    const base = {
      version: 3,
      palette: ['stone', 'my_mod:ruby_block'],
      seed: 1,
      mode: 'survival',
      edits: [['10,32,10', 1]] as [string, number][],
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
    expect(validateSave(base)).toBe(true);
    // 示例档：palette 索引 2 → my_mod:ruby_block
    expect(base.palette[base.edits[0][1]]).toBe('my_mod:ruby_block');

    // v2（数字 id 的 edits）不再兼容
    expect(validateSave({ ...base, version: 2 })).toBe(false);
    // 索引越界
    expect(validateSave({ ...base, edits: [['10,32,10', 2]] })).toBe(false);
    expect(validateSave({ ...base, edits: [['10,32,10', -1]] })).toBe(false);
    // palette 非字符串 / 空串 / 非数组
    expect(validateSave({ ...base, palette: ['stone', 5] })).toBe(false);
    expect(validateSave({ ...base, palette: ['stone', ''] })).toBe(false);
    expect(validateSave({ ...base, palette: 'stone' })).toBe(false);
    expect(validateSave({ ...base, palette: undefined })).toBe(false);
  });
});
