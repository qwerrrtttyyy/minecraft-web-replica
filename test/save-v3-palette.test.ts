/**
 * 存档格式 v3（palette 命名空间 + 两阶段解析 + 缺 mod 降级）回归。
 * 运行：npx vitest run test/save-v3-palette.test.ts
 *
 * 覆盖 mod 系统地基验证的三个前提：
 *  - 存档用方块名描述世界，载档后才映射回数字 id（mod 只剩 55 个 id 槽，数字 id 不可持久化）
 *  - 载档早于插件注册：stageEdits 暂存 → commitStagedEdits 在插件注册后解析
 *  - 名字解析不到时该格按 air 处理但坐标→原名保留，重新序列化仍写回 palette
 *
 * 校验用例一律驱动真实入口（parseSaveFile / LocalStorageProvider.loadResult /
 * loadSaveResult / quarantine），不在测试里自证刚构造的数组。
 */
import { describe, expect, it } from 'vitest';
import { WORLD_HEIGHT } from '../src/core/types';
import { LocalStorageProvider, loadSaveResult, parseSaveFile, type SaveData, validateSave } from '../src/save/save';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { World } from '../src/world/world';

const AIR = 0;
const SAVE_KEY = 'minecraft-ts-save-v1';

/** 内存版 localStorage（Node 环境无 DOM） */
function installLocalStorage(): Record<string, string> {
  const store: Record<string, string> = {};
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
    removeItem: (k: string) => {
      delete store[k];
    },
  };
  return store;
}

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

/** 一份合法的 v3 存档（palette 里带一个当前未注册的 mod 方块名） */
function validSave(): SaveData {
  return {
    version: 3,
    palette: ['stone', 'my_mod:ruby_block'],
    seed: 1,
    mode: 'survival',
    edits: [['10,32,10', 1]],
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

    // 装回 mod 后：新世界按同名 palette 解析成功。
    // 热带风光用满 230~255 后带内置的注册表已无 mod 空位，这里用空注册表注册 mod 方块。
    const withMod = new BlockRegistry();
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

  it('校验拒绝：真实导入入口拒绝 v2 存档、palette 索引越界、palette 非字符串', () => {
    // 合法档先过一遍真实入口：反证下面的拒绝不是「一律拒绝」
    const ok = parseSaveFile(JSON.stringify(validSave()));
    expect(ok).not.toBeNull();
    // 索引经 normalize 后仍指向 palette 里的 mod 方块名（不是测试自己构造的数组）
    expect(ok!.palette[ok!.edits[0][1]]).toBe('my_mod:ruby_block');
    // playTime：可选字段往返；旧档缺省归 0
    expect(parseSaveFile(JSON.stringify({ ...validSave(), playTime: 123.5 }))!.playTime).toBe(123.5);
    expect(ok!.playTime).toBe(0);

    const reject = (patch: Record<string, unknown>, why: string) => {
      expect(parseSaveFile(JSON.stringify({ ...validSave(), ...patch })), why).toBeNull();
    };
    // v2（数字 id 的 edits）不再兼容
    reject({ version: 2 }, 'v2 存档应拒绝');
    // 索引越界 / 负数
    reject({ edits: [['10,32,10', 2]] }, 'palette 索引越界应拒绝');
    reject({ edits: [['10,32,10', -1]] }, 'palette 索引为负应拒绝');
    // 熔炉坐标 y 必须落在 [0, WORLD_HEIGHT)：y === WORLD_HEIGHT 是越界格
    reject(
      {
        furnaces: {
          v: 1,
          cells: [
            { pos: [0, WORLD_HEIGHT, 0], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
          ],
        },
      },
      '熔炉 y=WORLD_HEIGHT 应拒绝',
    );
    // playTime 必须是非负有限数
    reject({ playTime: -1 }, 'playTime 为负应拒绝');
    reject({ playTime: Number.NaN }, 'playTime 非有限数应拒绝');
    // palette 非字符串 / 空串 / 非数组 / 缺失
    reject({ palette: ['stone', 5] }, 'palette 含非字符串应拒绝');
    reject({ palette: ['stone', ''] }, 'palette 含空串应拒绝');
    reject({ palette: 'stone' }, 'palette 非数组应拒绝');
    reject({ palette: undefined }, 'palette 缺失应拒绝');
  });

  it('v2 旧档判 legacy 而非 corrupt：备份 key 带 legacy 后缀且原数据可读回', async () => {
    const store = installLocalStorage();
    const legacyDoc = { ...validSave(), version: 2, edits: [['1,2,3', 5]] };
    store[SAVE_KEY] = JSON.stringify(legacyDoc);
    const provider = new LocalStorageProvider();

    const res = await loadSaveResult(provider);
    expect(res.status).toBe('legacy');
    expect(res.status === 'legacy' ? res.reason : '').toContain('v2');
    // 「不兼容 v2」的决策不变：load() 仍拿不到数据
    expect(await provider.load()).toBeNull();

    // 隔离：legacy 后缀（不是 corrupt），且是复制不是移动
    expect(await provider.quarantine('legacy')).toBe(true);
    const backupKey = Object.keys(store).find((k) => k.startsWith(`${SAVE_KEY}-legacy-`));
    expect(backupKey, '应生成 -legacy- 备份 key').toBeDefined();
    expect(Object.keys(store).some((k) => k.includes('-corrupt-'))).toBe(false);
    expect(JSON.parse(store[backupKey!])).toEqual(legacyDoc);
    expect(JSON.parse(store[SAVE_KEY])).toEqual(legacyDoc);
  });

  it('真正损坏的 v3 档仍判 corrupt，并与 legacy 使用不同备份后缀', async () => {
    const store = installLocalStorage();
    const broken = { ...validSave(), edits: [['10,32,10', 9]] }; // 索引越界
    store[SAVE_KEY] = JSON.stringify(broken);
    const provider = new LocalStorageProvider();

    const res = await loadSaveResult(provider);
    expect(res.status).toBe('corrupt');

    expect(await provider.quarantine()).toBe(true);
    const keys = Object.keys(store);
    expect(keys.some((k) => k.startsWith(`${SAVE_KEY}-corrupt-`))).toBe(true);
    expect(keys.some((k) => k.includes('-legacy-'))).toBe(false);
    // 原档仍留在原 key 上，等待玩家决定
    expect(JSON.parse(store[SAVE_KEY])).toEqual(broken);
  });

  it('无法解析的 JSON 判 corrupt 而非 legacy', async () => {
    const store = installLocalStorage();
    store[SAVE_KEY] = '{ not json';
    const res = await loadSaveResult(new LocalStorageProvider());
    expect(res.status).toBe('corrupt');
  });

  it('校验：热键栏与背包接受新内置方块 id（333~341），上限取 MAX_BLOCK_ID 而非 255', () => {
    const data = validSave();
    data.hotbar[0] = { kind: 'block', id: 333 };
    data.survival.inventory = [
      ['b:341', 1],
      ['i:carrot', 2],
    ];
    expect(validateSave(data)).toBe(true);

    // 越界 id 仍须拒绝，避免把坏档放行
    const bad = validSave();
    bad.hotbar[1] = { kind: 'block', id: 65536 };
    expect(validateSave(bad)).toBe(false);
  });
});
