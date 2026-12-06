/**
 * P2 分发层（mod 数据包）回归。
 *
 * 覆盖：
 * a. 合法 manifest（`mods/demo/mod.json` 经生成器产出的那份）校验通过
 * b. 各类非法（缺 id / 未知权限 / 未定义 tile / 名字无前缀）**一次报出全部**
 * c. 生成器幂等：同一输入跑两次输出逐字节相同，且与仓库里的生成物一致
 * d. 端到端：demo 的方块进注册表、配方能匹配、熔炼 / 食物值能查到
 * e. 存档往返：mod 方块写入 → palette 里是名字 → 反序列化回来仍是同一个方块
 * f. 图集容量预检：构造超限场景，`check:mods` 报错
 * g. 构建期脚本的常量 / 校验与 TS 真源一致（防两份实现漂移）
 *
 * 本文件会污染共享注册表（配方 / 食物值），因此只注册 demo 自己的键，
 * 且 Vitest 默认 `isolate: true` 让其它测试文件不受影响。
 */
import { describe, expect, it } from 'vitest';
import { validateMods } from '../scripts/check-mods.mjs';
import { generateModsSource, MODS_DIR } from '../scripts/generate-mods.mjs';
import {
  ATLAS_CAPACITY as ATLAS_CAPACITY_JS,
  ATLAS_USED_TILES_BASELINE,
  OVERRIDE_FIELDS as OVERRIDE_FIELDS_JS,
  PERMISSIONS as PERMISSIONS_JS,
  validateModManifest as validateModManifestJs,
} from '../scripts/mod-schema.mjs';
import type { CraftAPI } from '../src/api/CraftAPI';
import { MOD_OVERRIDE_FIELDS, type ModManifest, validateModManifest } from '../src/core/modManifest';
import type { RegisterOptions } from '../src/core/registry';
import {
  type FlammableEntry,
  type FoodValueEntry,
  flammableRegistry,
  foodRegistry,
  foodValueOf,
} from '../src/core/tuning';
import { ATLAS_CAPACITY as ATLAS_CAPACITY_TS, ATLAS_MIN_FREE_TILES } from '../src/gfx/atlas';
import { matchRecipe, type Recipe, recipeRegistry } from '../src/player/crafting';
import { type FuelEntry, fuelRegistry, type SmeltEntry, smeltRegistry } from '../src/player/smelting';
import { compileDataMod } from '../src/plugins/dataMod';
import { modManifests, modPlugins } from '../src/plugins/generated';
import type { PluginContext } from '../src/services/plugins';
import { PLUGIN_PERMISSIONS } from '../src/services/plugins/PluginContext';
import { type BlockInput, BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { World } from '../src/world/world';

const root = new URL('..', import.meta.url).pathname;
const demo = modManifests[0] as ModManifest;
const ctx = { permissions: PLUGIN_PERMISSIONS };

/** 一份合法的最小 manifest（改字段即可造坏样本） */
const validManifest = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'probe',
  name: 'Probe',
  permissions: ['blocks:register'],
  tiles: { 'probe:block': { base: '#808080' } },
  blocks: [{ name: 'probe:block', tiles: { top: 'probe:block' } }],
  ...patch,
});

describe('a. 合法 manifest', () => {
  it('demo 的 manifest 校验通过', () => {
    expect(demo.id).toBe('demo');
    expect(validateModManifest(demo, ctx)).toEqual([]);
  });

  it('最小合法 manifest 校验通过', () => {
    expect(validateModManifest(validManifest(), ctx)).toEqual([]);
  });
});

describe('b. 非法 manifest 一次报出全部错误', () => {
  it('缺 id / 未知权限 / 未定义 tile / 名字无前缀 一次全部报出', () => {
    const bad = {
      name: 'Bad',
      permissions: ['blocks:register', 'world:destroy'],
      tiles: { unqualified: { base: '#ffffff' } },
      blocks: [{ name: 'bad_block', tiles: { top: 'probe:ghost' } }],
      recipes: [{ id: 'no_prefix', label: 'x', shapeless: ['stone'], result: { material: 'stone', count: 1 } }],
    };
    const errors = validateModManifest(bad, ctx);
    // 缺 id + 未知权限 + tile 无前缀 + 方块名无前缀 + 未定义 tile + 配方 id 无前缀
    expect(errors.length).toBeGreaterThanOrEqual(6);
    expect(errors.some((e) => e.startsWith('id:'))).toBe(true);
    expect(errors.some((e) => e.includes('未知权限'))).toBe(true);
    expect(errors.some((e) => e.includes('tile 名必须带'))).toBe(true);
    expect(errors.some((e) => e.includes('方块名必须带'))).toBe(true);
    expect(errors.some((e) => e.includes('未定义的 tile'))).toBe(true);
    expect(errors.some((e) => e.includes('配方 id 必须带'))).toBe(true);
  });

  it('单点错误各自可定位', () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['缺 id', validManifest({ id: undefined }), 'id: 缺少必填字段'],
      ['id 与目录不一致', validManifest({ id: 'other_mod' }), 'id: 与目录名不一致'],
      ['未知权限', validManifest({ permissions: ['blocks:register', 'nope:nope'] }), '未知权限'],
      ['未定义 tile', validManifest({ blocks: [{ name: 'probe:b', tiles: { top: 'probe:none' } }] }), '未定义的 tile'],
      [
        '非法形状',
        validManifest({ blocks: [{ name: 'probe:b', shape: 'sphere', tiles: { top: 'probe:block' } }] }),
        '未知形状',
      ],
      [
        '配方 pattern / shapeless 二选一',
        validManifest({ recipes: [{ id: 'probe:r', label: 'r', result: { material: 'stone', count: 1 } }] }),
        '必须二选一',
      ],
      ['override 字段未知', validManifest({ overrides: ['probe:block#durability'] }), '未知字段'],
      ['override 格式非法', validManifest({ overrides: ['probe:block'] }), '格式应为'],
      ['食物数值非法', validManifest({ foods: [{ id: 'probe:x', food: -1, saturation: 0 }] }), 'food: 必须是非负数'],
    ];
    for (const [label, manifest, expected] of cases) {
      const errors = validateModManifest(manifest, { ...ctx, expectedId: 'probe' });
      expect(
        errors.some((e) => e.includes(expected)),
        `${label} → ${errors.join(' | ')}`,
      ).toBe(true);
    }
  });

  it('override 目标豁免 <modid>: 前缀，但必须存在', () => {
    const ok = validManifest({
      overrides: ['minecraft:apple#food_value'],
      foods: [{ id: 'apple', food: 6, saturation: 3 }],
    });
    expect(validateModManifest(ok, { ...ctx, knownNames: ['apple'] })).toEqual([]);
    const missing = validateModManifest(ok, { ...ctx, knownNames: [] });
    expect(missing.some((e) => e.includes('目标不存在'))).toBe(true);
  });
});

describe('c. 生成器幂等', () => {
  it('同一输入跑两次输出逐字节相同', () => {
    const first = generateModsSource(MODS_DIR, { root });
    const second = generateModsSource(MODS_DIR, { root });
    expect(first.errors).toEqual([]);
    expect(first.source).toBe(second.source);
  });

  it('生成物与仓库里的 src/plugins/generated.ts 一致', () => {
    const { source } = generateModsSource(MODS_DIR, { root });
    expect(modPlugins.length).toBe(modManifests.length);
    expect(source).toContain('此文件由 scripts/generate-mods.mjs 生成，请勿手工编辑');
    expect(source).toContain(`"id": "${demo.id}"`);
  });

  it('顺序稳定：mod 按 id 升序，不依赖目录枚举顺序', () => {
    const { entries } = generateModsSource(MODS_DIR, { root });
    const ids = entries.map((e: { manifest: ModManifest }) => e.manifest.id);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b, 'en')));
  });
});

/** 最小宿主：把 compileDataMod 的 setup 接到真实注册表上（图集用 Set 代替） */
function makeHost() {
  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);
  const tiles = new Set<string>();
  const api = {
    registerTile(name: string) {
      tiles.add(name);
    },
    registerBlock(input: BlockInput) {
      return registry.register(input);
    },
    registerRecipe(recipe: Recipe, options?: RegisterOptions) {
      return recipeRegistry.register(recipe, options);
    },
    registerSmelt(entry: SmeltEntry, options?: RegisterOptions) {
      return smeltRegistry.register(entry, options);
    },
    registerFuel(entry: FuelEntry, options?: RegisterOptions) {
      return fuelRegistry.register(entry, options);
    },
    registerFood(entry: FoodValueEntry, options?: RegisterOptions) {
      return foodRegistry.register(entry, options);
    },
    registerFlammable(entry: FlammableEntry, options?: RegisterOptions) {
      return flammableRegistry.register(entry, options);
    },
  } as unknown as CraftAPI;
  return { registry, tiles, ctx: { api } as unknown as PluginContext };
}

/**
 * 共享宿主：注册表（配方 / 熔炼 / 食物…）是模块级单例，demo 只能注册一次，
 * 否则第二次 setup 会撞 id。d / e 两组共用这一份已注册好的世界。
 */
const host = makeHost();

describe('d. 端到端：demo mod 注册', () => {
  it('setup 由生成器合成，且是函数（PluginService 的硬要求）', () => {
    const def = compileDataMod(demo);
    expect(typeof def.setup).toBe('function');
    expect(def.manifest.id).toBe('demo');
    expect(def.manifest.permissions).toEqual(demo.permissions);
    def.setup?.(host.ctx);
  });

  it('tile → block → 配方 → 熔炼 → 食物值 全部生效', () => {
    // tile 先注册（registerBlock 依赖它）
    expect(host.tiles.has('demo:ruby_block')).toBe(true);

    // 方块进注册表，且落在 mod id 段
    const block = host.registry.byNameGet('demo:ruby_block');
    expect(block).toBeDefined();
    expect(block!.id).toBeGreaterThanOrEqual(256);
    expect(host.registry.all().some((b) => b.name === 'demo:ruby_block')).toBe(true);
    // 缺省字段由编译器补齐
    expect(block!.solid).toBe(true);
    expect(block!.opaque).toBe(true);
    expect(block!.hardness).toBe(3);

    // 配方：3 圆石 + 1 玻璃 → 红宝石块（避开内置 4 圆石 = 石砖的组合）
    const match = matchRecipe(['cobblestone', 'cobblestone', 'cobblestone', 'glass'], 2);
    expect(match?.result.material).toBe('demo:ruby_block');

    // 熔炼 + 食物值（override 覆盖了内置 apple 的 4/2.4）
    expect(smeltRegistry.get('demo:ruby_block')?.output).toBe('glass');
    expect(foodValueOf('apple')).toEqual({ id: 'apple', food: 6, saturation: 3.6 });
  });

  it('manifest 校验失败时 setup 抛错（失败隔离，不是静默跳过）', () => {
    const broken = { ...demo, id: 'Demo_Upper' } as ModManifest;
    const def = compileDataMod(broken);
    expect(() => def.setup?.(host.ctx)).toThrow(/manifest 校验失败/);
  });
});

describe('e. 存档往返', () => {
  const generator = {
    generateChunk() {},
    surfaceHeight() {
      return 32;
    },
  };
  const events = { emit() {} };

  it('mod 方块写入 → palette 存名字 → 反序列化回到同一个 id', () => {
    const blockId = host.registry.byNameGet('demo:ruby_block')!.id;

    const src = new World(host.registry, generator, events as never);
    src.setBlock(3, 40, 3, blockId);
    const { palette, entries } = src.serializeEdits();
    expect(palette).toContain('demo:ruby_block');
    expect(palette).not.toContain('undefined');

    const dst = new World(host.registry, generator, events as never);
    dst.stageEdits(palette, entries);
    expect(dst.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 0 });
    dst.ensureChunk(0, 0);
    expect(dst.getBlock(3, 40, 3)).toBe(blockId);
  });

  it('缺 mod 时降级为 air 但保留原名（装回 mod 即恢复）', () => {
    const blockId = host.registry.byNameGet('demo:ruby_block')!.id;

    const src = new World(host.registry, generator, events as never);
    src.setBlock(4, 41, 4, blockId);
    const saved = src.serializeEdits();

    // 目标世界没有装 mod：只注册内置方块
    const bare = new BlockRegistry();
    registerBuiltinBlocks(bare);
    const dst = new World(bare, generator, events as never);
    dst.stageEdits(saved.palette, saved.entries);
    expect(dst.commitStagedEdits()).toEqual({ resolved: 0, unresolved: 1 });
    expect(dst.serializeEdits().palette).toContain('demo:ruby_block');
  });
});

describe('f. 图集容量预检', () => {
  it('真实仓库的 mod 声明不超限', () => {
    expect(validateMods(MODS_DIR, { root })).toEqual([]);
  });

  it('已用格数顶满时 check:mods 报图集容量不足', () => {
    const errors = validateMods(MODS_DIR, { root, usedTiles: ATLAS_CAPACITY_TS });
    expect(errors.some((e) => e.includes('图集容量不足'))).toBe(true);
  });

  it('生成物被手改时报不同步', () => {
    const errors = validateMods(MODS_DIR, { root, generatedPath: `${root}/package.json` });
    expect(errors.some((e) => e.includes('不同步'))).toBe(true);
  });
});

describe('g. 构建期脚本与 TS 真源一致', () => {
  it('权限白名单与 PLUGIN_PERMISSIONS 相同', () => {
    expect([...PERMISSIONS_JS].sort()).toEqual([...PLUGIN_PERMISSIONS].sort());
  });

  it('可覆盖字段与 MOD_OVERRIDE_FIELDS 相同', () => {
    expect([...OVERRIDE_FIELDS_JS]).toEqual([...MOD_OVERRIDE_FIELDS]);
  });

  it('图集常量与 src/gfx/atlas.ts 相同', () => {
    expect(ATLAS_CAPACITY_JS).toBe(ATLAS_CAPACITY_TS);
    expect(ATLAS_CAPACITY_JS).toBe(4096);
    expect(ATLAS_USED_TILES_BASELINE + ATLAS_MIN_FREE_TILES).toBeLessThanOrEqual(ATLAS_CAPACITY_TS);
  });

  it('同一批坏样本：TS 与 JS 两份校验都报错', () => {
    const samples = [
      validManifest({ id: undefined }),
      validManifest({ permissions: ['nope:nope'] }),
      validManifest({ blocks: [{ name: 'probe:b', tiles: { top: 'probe:ghost' } }] }),
      validManifest({ blocks: [{ name: 'bare_name', tiles: { top: 'probe:block' } }] }),
      validManifest({ overrides: ['minecraft:definitely_not_a_block#food_value'] }),
    ];
    // 传 knownNames 才能校验 override 目标（与 check:mods 的口径一致）
    const strict = { ...ctx, knownNames: [] as string[] };
    for (const manifest of samples) {
      expect(validateModManifest(manifest, strict).length).toBeGreaterThan(0);
      expect(validateModManifestJs(manifest, strict).length).toBeGreaterThan(0);
    }
    // 合法样本两边都必须放行
    expect(validateModManifest(validManifest(), strict)).toEqual([]);
    expect(validateModManifestJs(validManifest(), strict)).toEqual([]);
  });
});
