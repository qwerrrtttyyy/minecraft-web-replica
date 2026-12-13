/**
 * 「深化往际一切」纯逻辑回归。
 *
 * 覆盖：往际纪元表与地层边界（越深越古老 / 按列抖动 / 确定性）、12 个新方块（id 333~344）、
 * 遗物瓮按所处纪元掉落、化石拼合与遗民建材合成、纪元遗迹 / 埋骨地宫两种结构、
 * 化石矿脉生成实证（只在本纪元地层里埋藏）与图集 tile 动态核验。
 */

import { describe, expect, it } from 'vitest';

import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { TextureAtlas } from '../src/gfx/atlas';
import { matchRecipe, recipeFits } from '../src/player/crafting';
import { ITEMS } from '../src/player/survival';
import {
  ANTIQUITY_ERAS,
  columnHash,
  eraAtDepth,
  eraProfile,
  pickFossil,
  STRATA_JITTER,
  strataBoundaries,
} from '../src/world/antiquity';
import {
  BlockRegistry,
  MOD_BLOCK_ID_CAPACITY,
  MOD_BLOCK_ID_START,
  registerBuiltinBlocks,
} from '../src/world/blocks';
import { rollDrops } from '../src/world/drops';
import { DefaultGenerator } from '../src/world/generator';
import {
  buildStructure,
  BURIAL_VAULT_PALETTE,
  EPOCH_RUIN_PALETTE,
  STRUCTURE_BLOCK_NAMES,
  STRUCTURE_CELL,
  STRUCTURE_CHANCE,
  STRUCTURE_DEPTH,
  STRUCTURE_KINDS,
  STRUCTURE_SALT,
} from '../src/world/structures';

const NEW_BLOCKS = [
  'fossil_stone',
  'petrified_log',
  'petrified_planks',
  'amber_ore',
  'amber_lamp',
  'bone_bed',
  'ancient_tiles',
  'carved_stone',
  'relic_urn',
  'relic_pedestal',
  'epoch_stele',
  'layered_stone',
] as const;

const NEW_ITEMS = [
  'fossil_shard',
  'amber',
  'relic_trilobite',
  'relic_fern',
  'relic_fang',
  'relic_seal',
] as const;

function registry() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

describe('往际纪元 · 地层规则', () => {
  it('四个纪元由古到今，各有遗物与化石', () => {
    expect(ANTIQUITY_ERAS.map((e) => e.id)).toEqual(['primordial', 'forest', 'beast', 'settler']);
    const relics = ANTIQUITY_ERAS.map((e) => e.relic);
    expect(new Set(relics).size).toBe(relics.length);
    for (const era of ANTIQUITY_ERAS) {
      expect(era.relic.startsWith('item:')).toBe(true);
      expect(era.fossils.length).toBeGreaterThan(0);
      expect(era.veins).toBeGreaterThan(0);
      expect(era.veinSize).toBeGreaterThan(0);
      // 基准带由下往上首尾相接
      expect(era.minY).toBeLessThanOrEqual(era.maxY);
    }
    for (let i = 1; i < ANTIQUITY_ERAS.length; i++) {
      expect(ANTIQUITY_ERAS[i].minY).toBe(ANTIQUITY_ERAS[i - 1].maxY + 1);
    }
    expect(eraProfile('beast').label).toBe('兽鸣纪');
    expect(() => eraProfile('nope' as never)).toThrow();
  });

  it('地层边界按列抖动且恒单调（纪元带不会倒置）', () => {
    for (let h = 0; h < 2000; h++) {
      const [b1, b2, b3] = strataBoundaries(h);
      expect(b1).toBeLessThan(b2);
      expect(b2).toBeLessThan(b3);
      expect(Math.abs(b1 - ANTIQUITY_ERAS[0].maxY)).toBeLessThanOrEqual(STRATA_JITTER);
      expect(Math.abs(b2 - ANTIQUITY_ERAS[1].maxY)).toBeLessThanOrEqual(STRATA_JITTER);
      expect(Math.abs(b3 - ANTIQUITY_ERAS[2].maxY)).toBeLessThanOrEqual(STRATA_JITTER);
    }
  });

  it('越深越古老：同一列自下而上纪元只向晚近走', () => {
    const order = ANTIQUITY_ERAS.map((e) => e.id);
    for (let h = 0; h < 200; h++) {
      let last = 0;
      for (let y = 1; y < WORLD_HEIGHT; y++) {
        const idx = order.indexOf(eraAtDepth(y, h));
        expect(idx).toBeGreaterThanOrEqual(last);
        last = idx;
      }
      expect(eraAtDepth(1, h)).toBe('primordial');
      expect(eraAtDepth(WORLD_HEIGHT - 1, h)).toBe('settler');
    }
  });

  it('列哈希确定性：同 seed 同坐标同结果，换 seed / 坐标会变', () => {
    expect(columnHash(2026, 12, -7)).toBe(columnHash(2026, 12, -7));
    expect(columnHash(2026, 12, -7)).not.toBe(columnHash(2027, 12, -7));
    expect(columnHash(2026, 12, -7)).not.toBe(columnHash(2026, 13, -7));
    const seen = new Set<number>();
    for (let x = 0; x < 64; x++) seen.add(columnHash(2026, x, 3));
    expect(seen.size).toBeGreaterThan(60);
  });

  it('化石抽取按权重落在本纪元的方块表内', () => {
    for (const era of ANTIQUITY_ERAS) {
      const names = new Set(era.fossils.map((f) => f.name));
      for (let i = 0; i <= 20; i++) {
        const r = i / 20;
        const picked = pickFossil(era, Math.min(r, 0.999));
        expect(names.has(picked)).toBe(true);
      }
      expect(pickFossil(era, 0)).toBe(era.fossils[0].name);
      expect(pickFossil(era, 0.999)).toBe(era.fossils[era.fossils.length - 1].name);
    }
  });
});

describe('深化往际一切 · 方块账本', () => {
  it('12 个新方块按 333~344 末位追加，旧 id 不漂移', () => {
    const reg = registry();
    expect(NEW_BLOCKS.map((n) => reg.byNameGet(n)?.id)).toEqual(NEW_BLOCKS.map((_, i) => 333 + i));
    expect(reg.byNameGet('malachite_ore')?.id).toBe(332);
    expect(reg.all().length).toBe(308);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(344);
  });

  it('mod 分配器起点顺延到 345，容量同步收缩', () => {
    expect(MOD_BLOCK_ID_START).toBe(345);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65535 - 345 + 1);
  });

  it('化石 / 遗存方块的掉落与发光属性符合设定', () => {
    const reg = registry();
    expect(reg.byNameGet('fossil_stone').drops).toEqual([{ name: 'item:fossil_shard', min: 1, max: 2 }]);
    expect(reg.byNameGet('amber_ore').drops).toEqual([{ name: 'item:amber' }]);
    expect(reg.byNameGet('bone_bed').drops).toEqual([{ name: 'item:bone_meal', min: 2, max: 3 }]);
    expect(reg.byNameGet('layered_stone').drops).toEqual([{ name: 'cobblestone' }]);
    expect(reg.byNameGet('amber_lamp').lightEmission).toBe(14);
    expect(reg.byNameGet('epoch_stele').lightEmission).toBe(6);
    // 展台 / 石碑 / 瓮都是带独立顶面纹理的实心方块
    for (const name of ['relic_urn', 'relic_pedestal', 'epoch_stele', 'petrified_log'] as const) {
      const def = reg.byNameGet(name);
      expect(def.shape).toBe('cube');
      expect(def.solid).toBe(true);
      expect(def.tiles.top).not.toBe('');
    }
  });

  it('遗物瓮按所处地层纪元开出对应遗物（掉落表 era 条件）', () => {
    const reg = registry();
    const urn = reg.byNameGet('relic_urn');
    // 掉落表由纪元表派生：四个纪元各一条 era 条件 + 一条必掉的化石碎片
    expect(urn.drops.filter((d) => d.era !== undefined).map((d) => d.era)).toEqual([
      'primordial',
      'forest',
      'beast',
      'settler',
    ]);

    for (const era of ANTIQUITY_ERAS) {
      const ctx = { seed: 20261213, source: 'b:3,20,4', era: era.id };
      const names = rollDrops(urn.drops, ctx).map((d) => d.name);
      expect(names).toContain(era.relic);
      for (const other of ANTIQUITY_ERAS) {
        if (other.id !== era.id) expect(names).not.toContain(other.relic);
      }
      expect(names).toContain('item:fossil_shard');
      // 同 seed + 同来源永远同结果
      expect(rollDrops(urn.drops, ctx)).toEqual(rollDrops(urn.drops, ctx));
    }

    // 没有地层来源（实体掉落 / 旧调用方）时，任何纪元遗物都不满足，只剩化石碎片
    const noEra = rollDrops(urn.drops, { seed: 20261213, source: 'e:1:0' }).map((d) => d.name);
    expect(noEra).toEqual(['item:fossil_shard']);
  });

  it('化石碎片掉落数量落在 1~2 的闭区间', () => {
    const reg = registry();
    const drops = reg.byNameGet('fossil_stone').drops;
    for (let i = 0; i < 40; i++) {
      const rolled = rollDrops(drops, { seed: 7, source: `b:${i},10,0` });
      expect(rolled.length).toBe(1);
      expect(rolled[0].count).toBeGreaterThanOrEqual(1);
      expect(rolled[0].count).toBeLessThanOrEqual(2);
    }
  });
});

describe('深化往际一切 · 物品与合成', () => {
  it('6 件新物品已登记，纹理名与物品名一致', () => {
    for (const name of NEW_ITEMS) {
      expect(ITEMS[name]?.name).toBe(name);
      expect(ITEMS[name]?.tile).toBe(name);
      expect(ITEMS[name]?.label.length).toBeGreaterThan(0);
    }
  });

  it('化石拼合：4 块碎片拼出三叶虫遗骸，多放不相干材料不匹配', () => {
    const F = 'item:fossil_shard';
    const hit = matchRecipe([F, F, F, F], 2);
    expect(hit?.recipe.id).toBe('relic_trilobite');
    expect(hit?.result.material).toBe('item:relic_trilobite');
    // 严格匹配：多一块石头就不该出遗物
    expect(matchRecipe([F, F, F, 'cobblestone'], 2)).toBeNull();
    // 3 块不够
    expect(matchRecipe([F, F, F, null], 2)).toBeNull();
  });

  it('遗民建材链：石化木板 / 古瓦 / 刻纹石 / 遗物展台', () => {
    expect(matchRecipe(['petrified_log', null, null, null], 2)?.result).toEqual({
      material: 'petrified_planks',
      count: 4,
    });
    expect(matchRecipe(['stone_bricks', 'stone_bricks', 'stone_bricks', 'stone_bricks'], 2)?.recipe.id).toBe(
      'ancient_tiles',
    );
    expect(matchRecipe(['ancient_tiles', 'ancient_tiles', null, null], 2)?.recipe.id).toBe('carved_stone');
    expect(matchRecipe(['carved_stone', 'ancient_tiles', null, null], 2)?.recipe.id).toBe('relic_pedestal');
  });

  it('琥珀灯需要 3×3 工作台（5 格无序，2×2 放不下）', () => {
    const A = 'item:amber';
    const hit = matchRecipe([A, A, A, A, 'glowstone', null, null, null, null], 3);
    expect(hit?.recipe.id).toBe('amber_lamp');
    const recipe = hit!.recipe;
    expect(recipeFits(recipe, 2)).toBe(false);
    expect(recipeFits(recipe, 3)).toBe(true);
    // 少一块琥珀就不该出灯
    expect(matchRecipe([A, A, A, 'glowstone', null, null, null, null, null], 3)).toBeNull();
  });
});

describe('深化往际一切 · 结构', () => {
  it('结构清单扩为 13 种，新结构参数已登记', () => {
    expect(STRUCTURE_KINDS).toContain('epoch_ruin');
    expect(STRUCTURE_KINDS).toContain('burial_vault');
    expect(STRUCTURE_KINDS.length).toBe(13);
    expect(STRUCTURE_CELL.epoch_ruin).toBe(112);
    expect(STRUCTURE_CHANCE.epoch_ruin).toBeGreaterThan(0);
    expect(STRUCTURE_DEPTH.epoch_ruin).toBe(0);
    expect(STRUCTURE_DEPTH.burial_vault).toBeGreaterThan(0);
    expect(STRUCTURE_SALT.epoch_ruin).not.toBe(STRUCTURE_SALT.burial_vault);
    for (const kind of ['epoch_ruin', 'burial_vault'] as const) {
      const salts = Object.entries(STRUCTURE_SALT).filter(([, v]) => v === STRUCTURE_SALT[kind]);
      expect(salts.length).toBe(1);
    }
  });

  it('纪元遗迹：7×7 地表残垣，含展台 / 石碑 / 遗物瓮 / 琥珀灯', () => {
    const shape = buildStructure('epoch_ruin', EPOCH_RUIN_PALETTE);
    expect(shape.width).toBe(7);
    expect(shape.depth).toBe(7);
    expect(shape.height).toBe(4);
    const blocks = new Set(shape.blocks.map((b) => b.block));
    for (const name of ['carved_stone', 'ancient_tiles', 'relic_pedestal', 'epoch_stele', 'relic_urn', 'amber_lamp']) {
      expect(blocks.has(name)).toBe(true);
    }
    expect(shape.blocks.every((b) => b.dx >= 0 && b.dx < 7 && b.dz >= 0 && b.dz < 7 && b.dy >= 0 && b.dy < 4)).toBe(
      true,
    );
    for (const name of blocks) expect(STRUCTURE_BLOCK_NAMES.has(name)).toBe(true);
    // 模板确定性：同一输入永远同一输出
    expect(buildStructure('epoch_ruin', EPOCH_RUIN_PALETTE)).toEqual(shape);
  });

  it('埋骨地宫：7×7 封闭墓室（层理岩墙 + 刻纹石顶盖），室内两具遗物瓮', () => {
    const shape = buildStructure('burial_vault', BURIAL_VAULT_PALETTE);
    expect(shape.width).toBe(7);
    expect(shape.depth).toBe(7);
    expect(shape.height).toBe(4);
    const blocks = new Set(shape.blocks.map((b) => b.block));
    expect(blocks.has('layered_stone')).toBe(true);
    expect(blocks.has('relic_urn')).toBe(true);
    expect(shape.blocks.filter((b) => b.block === 'relic_urn').length).toBe(2);
    // 顶盖必须整层封闭，否则地宫会直接露天
    for (let dz = 0; dz < 7; dz++) {
      for (let dx = 0; dx < 7; dx++) {
        expect(shape.blocks.some((b) => b.dx === dx && b.dy === 3 && b.dz === dz && b.block === 'carved_stone')).toBe(
          true,
        );
      }
    }
    for (const name of blocks) expect(STRUCTURE_BLOCK_NAMES.has(name)).toBe(true);
  });

  it('新结构用到的方块名全部能在注册表里解析', () => {
    const reg = registry();
    for (const kind of ['epoch_ruin', 'burial_vault'] as const) {
      const shape = buildStructure(kind, kind === 'epoch_ruin' ? EPOCH_RUIN_PALETTE : BURIAL_VAULT_PALETTE);
      for (const blk of shape.blocks) {
        expect(reg.byNameGet(blk.block), `${kind} 引用了未注册方块 ${blk.block}`).toBeTruthy();
      }
    }
  });
});

describe('深化往际一切 · 世界生成', () => {
  it('化石矿脉真实生成，且只埋在本纪元的地层里', () => {
    const reg = registry();
    const gen = new DefaultGenerator(20261213, reg);
    const id = (name: string) => reg.byNameGet(name).id;
    const fossilStone = id('fossil_stone');
    const petrified = id('petrified_log');
    const amber = id('amber_ore');
    const boneBed = id('bone_bed');
    const layered = id('layered_stone');
    const urn = id('relic_urn');

    const counts = { fossilStone: 0, petrified: 0, amber: 0, boneBed: 0, layered: 0, urn: 0 };
    const CS = CHUNK_SIZE;
    for (let cx = 0; cx < 6; cx++) {
      for (let cz = 0; cz < 6; cz++) {
        const data = new Uint16Array(CS * CS * WORLD_HEIGHT);
        gen.generateChunk(cx, cz, data);
        for (let i = 0; i < data.length; i++) {
          const v = data[i];
          if (
            v !== fossilStone &&
            v !== petrified &&
            v !== amber &&
            v !== boneBed &&
            v !== layered &&
            v !== urn
          ) {
            continue;
          }
          const y = Math.floor(i / (CS * CS));
          const rem = i % (CS * CS);
          const z = Math.floor(rem / CS);
          const x = rem % CS;
          const era = gen.eraAt(cx * CS + x, y, cz * CS + z);
          // 这三种只由矿脉阶段埋藏（结构不摆它们），因此必须严格落在自己的纪元地层里
          if (v === fossilStone) {
            counts.fossilStone++;
            expect(['primordial', 'beast']).toContain(era);
          } else if (v === petrified) {
            counts.petrified++;
            expect(era).toBe('forest');
          } else if (v === amber) {
            counts.amber++;
            expect(era).toBe('forest');
          } else if (v === boneBed) counts.boneBed++;
          else if (v === layered) counts.layered++;
          else counts.urn++;
        }
      }
    }
    expect(counts.fossilStone).toBeGreaterThan(0);
    expect(counts.petrified).toBeGreaterThan(0);
    expect(counts.amber).toBeGreaterThan(0);
    expect(counts.layered).toBeGreaterThan(0);
  }, 180000);

  it('同 seed 两次生成逐位一致（纪元抖动与矿脉都不引入非确定性）', () => {
    const reg = registry();
    const a = new DefaultGenerator(20261213, reg);
    const b = new DefaultGenerator(20261213, reg);
    const CS = CHUNK_SIZE;
    for (const [cx, cz] of [
      [0, 0],
      [3, -2],
      [-5, 7],
    ] as const) {
      const da = new Uint16Array(CS * CS * WORLD_HEIGHT);
      const db = new Uint16Array(CS * CS * WORLD_HEIGHT);
      a.generateChunk(cx, cz, da);
      b.generateChunk(cx, cz, db);
      expect(Array.from(da)).toEqual(Array.from(db));
    }
    expect(a.eraAt(10, 20, 30)).toBe(b.eraAt(10, 20, 30));
  }, 120000);

  it('超平坦世界不埋化石（矿脉阶段被跳过）', () => {
    const reg = registry();
    const gen = new DefaultGenerator(42, reg, { worldType: 'flat' });
    const data = new Uint16Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
    gen.generateChunk(0, 0, data);
    const fossilIds = new Set(
      ANTIQUITY_ERAS.flatMap((e) => e.fossils.map((f) => reg.byNameGet(f.name).id)),
    );
    for (let i = 0; i < data.length; i++) expect(fossilIds.has(data[i])).toBe(false);
  });
});

// ---- 图集动态核验：假 DOM 脚手架（只记录 putImageData 像素，不碰 WebGL） ----

interface FakeCanvas {
  width: number;
  height: number;
  style: Record<string, unknown>;
  getContext(kind: string): unknown;
}

describe('深化往际一切 · 图集 tile 动态核验', () => {
  it('12 个方块纹理 + 6 件物品图标全部真实注册且有像素', () => {
    class FakeImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
    (globalThis as unknown as { ImageData: unknown }).ImageData = FakeImageData;
    const painted = new Map<string, number>();
    const makeContext = () => ({
      clearRect() {},
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      fillRect() {},
      drawImage() {},
      imageSmoothingEnabled: false,
      putImageData(image: InstanceType<typeof FakeImageData>, dx: number, dy: number) {
        for (let y = 0; y < image.height; y++) {
          for (let x = 0; x < image.width; x++) {
            const i = (y * image.width + x) * 4;
            painted.set(`${dx + x},${dy + y}`, (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2]);
          }
        }
      },
      getImageData() {
        return new FakeImageData(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
      },
    });
    const fakeCanvas = (): FakeCanvas => ({
      width: 0,
      height: 0,
      style: {},
      getContext: () => makeContext(),
    });
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
    };

    const atlas = new TextureAtlas();
    const reg = registry();
    // 方块定义引用的每个 tile 名都要真实存在
    const tileNames = new Set<string>();
    for (const name of NEW_BLOCKS) {
      const def = reg.byNameGet(name);
      tileNames.add(def.tiles.top);
      tileNames.add(def.tiles.bottom);
      tileNames.add(def.tiles.side);
    }
    for (const name of NEW_ITEMS) tileNames.add(ITEMS[name].tile);

    for (const name of tileNames) {
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      const idx = atlas.tileNames().indexOf(name);
      expect(idx).toBeGreaterThanOrEqual(0);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      expect(nonZero, `tile ${name} 像素为空`).toBeGreaterThan(20);
    }
    // 独立实例化的图集只含内置 painter：401 + 本次新增 22 张 = 423
    // （另 36 张来自插件启动时 registerTile，合计 459 由 scripts/mod-schema.mjs 基线门禁守卫）
    expect(atlas.tileCount).toBe(423);
  });
});
