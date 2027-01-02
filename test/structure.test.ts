/**
 * 迁移自 test/structure-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('structure', () => {
  it('全部断言', async () => {
    /**
     * 静态结构纯数据模板回归（需先 npm run test:snapshot）。
     *
     * 当前覆盖：模板表结构 / 17 陆地群系配色覆盖与回退 / 模板边界与确定性 /
     * 禁止矿石与 glowstone。生成级断言由后续任务补入。
     */
    const assert = await import('node:assert');
    const { DefaultGenerator, blockIdSource } = await import('../src/world/generator');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H, SEA_LEVEL } = await import('../src/core/types');
    const {
      STRUCTURE_KINDS,
      STRUCTURE_PALETTES,
      STRUCTURE_CELL,
      STRUCTURE_CHANCE,
      STRUCTURE_SALT,
      STRUCTURE_DEPTH,
      MINE_PALETTE,
      DUNGEON_PALETTE,
      SHIPWRECK_PALETTE,
      OCEAN_RUINS_PALETTE,
      TROPIC_RUIN_PALETTE,
      WASTELAND_RUIN_PALETTE,
      BRONZE_RUIN_PALETTE,
      LAVA_CHAMBER_PALETTE,
      paletteFor,
      buildStructure,
      STRUCTURE_BLOCK_NAMES,
    } = await import('../src/world/structures');
    const { MARINE_BIOMES } = await import('../src/world/generator');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    const LAND_BIOMES = [
      'plains',
      'forest',
      'taiga',
      'alpine',
      'mesa',
      'swamp',
      'savanna',
      'cherry',
      'jungle',
      'snowy_tundra',
      'mushroom_grove',
      'bamboo_grove',
      'dark_forest',
      'birch_forest',
      'snowy_taiga',
      'desert',
      'glacier',
      // 热带风光：棕榈岛滩 / 红树林（末位追加）
      'palm_beach',
      'mangrove',
      // 荒芜的大陆：荒原 / 枯木林 / 盐碱滩（末位追加）
      'wasteland',
      'dead_forest',
      'salt_flat',
    ];
    const BANNED = [
      'coal_ore',
      'iron_ore',
      'gold_ore',
      'diamond_ore',
      'copper_ore',
      'redstone_ore',
      'lapis_ore',
      'emerald_ore',
      'glowstone',
    ];
    // 只把自然地形绝不会产出的方块当作结构标记
    const MARKERS = new Set([
      'oak_planks',
      'spruce_planks',
      'birch_planks',
      'acacia_planks',
      'cherry_planks',
      'glass',
      'furnace',
      'crafting_table',
      'bookshelf',
      'lantern',
      'glow_torch',
      'torch',
    ]);

    console.log('静态结构模板回归');

    // 1) 模板种类与常量
    ok(
      '十六种结构种类顺序固定（深邃之海追加沉船 / 海底遗迹，热带风光追加火山遗迹，荒芜的大陆追加荒芜遗迹，草原生态追加草垛 / 谷仓 / 牧场围栏，青铜时代追加青铜遗迹，行星式内容更新追加星辉遗迹，溶洞更新追加溶洞厅，动态海洋追加灯塔 / 栈桥，岩浆湖洞更新末位追加岩浆湖洞）',
      assert.deepStrictEqual(STRUCTURE_KINDS, [
        'village_house',
        'mineshaft',
        'dungeon',
        'shipwreck',
        'ocean_ruins',
        'tropical_ruin',
        'wasteland_ruin',
        'haystack',
        'abandoned_barn',
        'ranch_paddock',
        'bronze_ruin',
        'starlight_ruin',
        'karst_cavern',
        'lighthouse',
        'pier',
        'lava_chamber',
      ]) === undefined,
    );
    ok(
      '网格 / 概率 / salt / 深度常量固定',
      STRUCTURE_CELL.village_house === 64 &&
        STRUCTURE_CELL.mineshaft === 96 &&
        STRUCTURE_CELL.dungeon === 80 &&
        STRUCTURE_CELL.shipwreck === 96 &&
        STRUCTURE_CELL.ocean_ruins === 112 &&
        STRUCTURE_CHANCE.village_house === 0.12 &&
        STRUCTURE_CHANCE.mineshaft === 0.24 &&
        STRUCTURE_CHANCE.dungeon === 0.28 &&
        STRUCTURE_CHANCE.shipwreck === 0.3 &&
        STRUCTURE_CHANCE.ocean_ruins === 0.28 &&
        STRUCTURE_SALT.village_house === 0x1d01 &&
        STRUCTURE_SALT.mineshaft === 0x1d02 &&
        STRUCTURE_SALT.dungeon === 0x1d03 &&
        STRUCTURE_SALT.shipwreck === 0x1d04 &&
        STRUCTURE_SALT.ocean_ruins === 0x1d05 &&
        STRUCTURE_DEPTH.village_house === 0 &&
        STRUCTURE_DEPTH.mineshaft === 12 &&
        STRUCTURE_DEPTH.dungeon === 9 &&
        STRUCTURE_DEPTH.shipwreck === 0 &&
        STRUCTURE_DEPTH.ocean_ruins === 0 &&
        STRUCTURE_CELL.lava_chamber === 112 &&
        STRUCTURE_CHANCE.lava_chamber === 0.18 &&
        STRUCTURE_SALT.lava_chamber === 0x1d10 &&
        STRUCTURE_DEPTH.lava_chamber === 14,
    );

    // 2) 群系配色覆盖与回退
    ok(
      '配色表覆盖 22 个陆地群系且排除 ocean / beach',
      Object.keys(STRUCTURE_PALETTES).length === 22 &&
        LAND_BIOMES.every((b) => !!STRUCTURE_PALETTES[b]) &&
        !STRUCTURE_PALETTES.ocean &&
        !STRUCTURE_PALETTES.beach,
      Object.keys(STRUCTURE_PALETTES).join(','),
    );
    ok('森林配色使用橡木', STRUCTURE_PALETTES.forest.wall === 'oak_planks');
    ok(
      '未知群系回退橡木配色',
      assert.deepStrictEqual(paletteFor('__unknown__'), STRUCTURE_PALETTES.plains) === undefined,
    );
    ok(
      '矿井 / 地牢固定配色分别为木梁圆石与苔石石砖',
      MINE_PALETTE.wall === 'oak_planks' &&
        MINE_PALETTE.floor === 'cobblestone' &&
        DUNGEON_PALETTE.wall === 'mossy_cobblestone' &&
        DUNGEON_PALETTE.floor === 'stone_bricks',
    );
    ok(
      '深邃之海配色：沉船用杉木船壳，遗迹用海晶砖系',
      SHIPWRECK_PALETTE.wall === 'spruce_planks' &&
        SHIPWRECK_PALETTE.roof === 'oak_log' &&
        SHIPWRECK_PALETTE.light === 'sea_lantern' &&
        OCEAN_RUINS_PALETTE.wall === 'prismarine_bricks' &&
        OCEAN_RUINS_PALETTE.floor === 'dark_prismarine' &&
        OCEAN_RUINS_PALETTE.accent === 'mossy_prismarine',
    );
    ok(
      '荒芜的大陆配色：荒芜遗迹风化砖断塔 + 鬼火灯笼；荒芜三群系村庄配色齐全',
      TROPIC_RUIN_PALETTE.wall === 'volcanic_rock' &&
        WASTELAND_RUIN_PALETTE.wall === 'ruin_bricks' &&
        WASTELAND_RUIN_PALETTE.floor === 'charred_soil' &&
        WASTELAND_RUIN_PALETTE.accent === 'ruin_mossy' &&
        WASTELAND_RUIN_PALETTE.light === 'wisp_lantern' &&
        STRUCTURE_PALETTES.wasteland.wall === 'dead_planks' &&
        STRUCTURE_PALETTES.dead_forest.wall === 'dead_log' &&
        STRUCTURE_PALETTES.salt_flat.floor === 'salt_block',
    );
    {
      const ruin = buildStructure('wasteland_ruin', WASTELAND_RUIN_PALETTE);
      ok('荒芜遗迹模板 7×7 断塔', ruin.width === 7 && ruin.depth === 7 && ruin.blocks.length > 30);
      ok(
        '荒芜遗迹含远古石碑 / 骸骨 / 余烬岩与鬼火灯笼，且只引用账本内方块',
        ruin.blocks.some((b) => b.block === 'ancient_idol') &&
          ruin.blocks.some((b) => b.block === 'bone_shard') &&
          ruin.blocks.some((b) => b.block === 'ember_rock') &&
          ruin.blocks.some((b) => b.block === 'wisp_lantern') &&
          ruin.blocks.every((b) => STRUCTURE_BLOCK_NAMES.has(b.block)),
      );
    }
    {
      const lava = buildStructure('lava_chamber', LAVA_CHAMBER_PALETTE);
      const count = (name: string) => lava.blocks.filter((b) => b.block === name).length;
      ok(
        '岩浆湖洞模板 7×5×7 与熔岩喷涌口 / 晶簇',
        lava.width === 7 &&
          lava.height === 5 &&
          lava.depth === 7 &&
          count('lava_fountain') > 0 &&
          count('lava') === 16 &&
          count('magma_crystal') === 4 &&
          count('magma_block') > 0 &&
          lava.blocks.every((b) => STRUCTURE_BLOCK_NAMES.has(b.block)),
        `size=${lava.width}x${lava.height}x${lava.depth} fountain=${count('lava_fountain')} lava=${count('lava')} crystal=${count('magma_crystal')} magmaBlock=${count('magma_block')} unknown=${lava.blocks
          .filter((b) => !STRUCTURE_BLOCK_NAMES.has(b.block))
          .map((b) => b.block)
          .join(',')}`,
      );
      ok(
        '岩浆湖洞配色：熔岩砖墙 / 熔岩石地 / 岩浆砖穹顶 / 岩浆块点缀 / 喷涌口灯',
        LAVA_CHAMBER_PALETTE.wall === 'lava_bricks' &&
          LAVA_CHAMBER_PALETTE.floor === 'lava_stone' &&
          LAVA_CHAMBER_PALETTE.roof === 'magma_bricks' &&
          LAVA_CHAMBER_PALETTE.accent === 'magma_block' &&
          LAVA_CHAMBER_PALETTE.light === 'lava_fountain',
      );
    }

    // 3) 模板边界、确定性与名称集合一致
    {
      const palettes = [
        ...new Set([
          ...Object.values(STRUCTURE_PALETTES),
          MINE_PALETTE,
          DUNGEON_PALETTE,
          SHIPWRECK_PALETTE,
          OCEAN_RUINS_PALETTE,
          TROPIC_RUIN_PALETTE,
          WASTELAND_RUIN_PALETTE,
          BRONZE_RUIN_PALETTE,
          LAVA_CHAMBER_PALETTE,
        ]),
      ];
      for (const kind of STRUCTURE_KINDS) {
        const bad = [];
        for (const palette of palettes) {
          const a = buildStructure(kind, palette);
          const b = buildStructure(kind, palette);
          if (a.kind !== kind) bad.push(`kind=${a.kind}`);
          if (a.blocks.length === 0) bad.push('empty');
          try {
            assert.deepStrictEqual(a, b);
          } catch {
            bad.push(`nondeterministic:${palette.wall}`);
          }
          for (const blk of a.blocks) {
            if (
              !Number.isInteger(blk.dx) ||
              blk.dx < 0 ||
              blk.dx >= a.width ||
              !Number.isInteger(blk.dy) ||
              blk.dy < 0 ||
              blk.dy >= a.height ||
              !Number.isInteger(blk.dz) ||
              blk.dz < 0 ||
              blk.dz >= a.depth
            ) {
              bad.push(`oob:${blk.dx},${blk.dy},${blk.dz}`);
            }
            if (!blk.block || !STRUCTURE_BLOCK_NAMES.has(blk.block)) bad.push(`unknown:${blk.block}`);
          }
        }
        ok(`${kind}: 模板非空 / 坐标在界内 / 重复调用一致 / 名称已登记`, bad.length === 0, bad.slice(0, 3).join(';'));
      }
    }

    // 4) 禁止矿石与 glowstone（既有深度 / 群系回归断言不得被结构破坏）
    {
      const leaked = [...STRUCTURE_BLOCK_NAMES].filter((n) => BANNED.includes(n));
      ok('模板方块集合不含矿石与 glowstone', leaked.length === 0, leaked.join(','));
    }

    // 5) 生成级：确定性 / 结构确实落地 / 跨区块边界连续
    {
      const _idx = (x, y, z) => (y * CS + z) * CS + x;
      const make = (seed) => {
        const reg = new BlockRegistry();
        registerBuiltinBlocks(reg);
        return { reg, gen: new DefaultGenerator(seed, reg) };
      };
      const chunk = (gen, cx, cz) => {
        const data = new Uint8Array(CS * CS * H);
        gen.generateChunk(cx, cz, data);
        return data;
      };
      const planted = [...MARKERS].every((n) => STRUCTURE_BLOCK_NAMES.has(n));
      ok('结构标记全部来自模板方块集合', planted);

      const a = make(777);
      const b = make(777);
      const ca = chunk(a.gen, 0, 0);
      const cb = chunk(b.gen, 0, 0);
      ok('同 seed 同区块两次生成逐字节一致', Buffer.compare(Buffer.from(ca), Buffer.from(cb)) === 0);
      ok('换 seed 后区块不同', Buffer.compare(Buffer.from(ca), Buffer.from(chunk(make(778).gen, 0, 0))) !== 0);

      const byId = new Map(a.reg.all().map((block) => [block.id, block.name]));
      let markers = 0;
      for (let cx = -4; cx <= 4; cx++) {
        for (let cz = -4; cz <= 4; cz++) {
          const data = chunk(a.gen, cx, cz);
          for (let i = 0; i < data.length; i++) {
            if (MARKERS.has(byId.get(data[i]))) markers++;
          }
        }
      }
      ok('seed 777 的 [-4..4]² 区块确实生成了结构', markers > 0, `count=${markers}`);

      // 区块边界两侧是相邻但不同的世界列，不能要求逐格相等（家具也可能只落在一侧）。
      // 真正的跨区块连续性判据是：同一座结构在边界两侧都有方块，且重复生成完全一致。
      const cache = new Map();
      const markerCounts = (cx, cz) => {
        const key = `${cx},${cz}`;
        if (!cache.has(key)) {
          const data = chunk(a.gen, cx, cz);
          let n = 0;
          for (let i = 0; i < data.length; i++) if (MARKERS.has(byId.get(data[i]))) n++;
          cache.set(key, n);
        }
        return cache.get(key);
      };
      let spanning = 0;
      for (let cx = -4; cx < 4; cx++) {
        for (let cz = -4; cz < 4; cz++) {
          const here = markerCounts(cx, cz);
          if (here > 0 && markerCounts(cx + 1, cz) > 0) spanning++;
          if (here > 0 && markerCounts(cx, cz + 1) > 0) spanning++;
        }
      }
      ok('存在跨区块连续的结构（相邻区块两侧都有结构方块）', spanning > 0, `pairs=${spanning}`);

      const b2 = make(777);
      const repeat = chunk(b2.gen, -4, 3);
      ok('跨区块结构的重复生成逐字节一致', Buffer.compare(Buffer.from(repeat), Buffer.from(chunk(a.gen, -4, 3))) === 0);
    }

    // 6) 约束守卫：群系 / 出生点 / Worker 逐位一致
    {
      const idx = (x, y, z) => (y * CS + z) * CS + x;
      const make = (seed, ids) => {
        const reg = new BlockRegistry();
        registerBuiltinBlocks(reg);
        return { reg, gen: new DefaultGenerator(seed, ids ? blockIdSource(ids) : reg) };
      };
      const chunk = (gen, cx, cz) => {
        const data = new Uint8Array(CS * CS * H);
        gen.generateChunk(cx, cz, data);
        return data;
      };
      const a = make(777);
      const byId = new Map(a.reg.all().map((block) => [block.id, block.name]));
      const badBiome = [];
      const badSpawn = [];
      for (let cx = -3; cx <= 3; cx++) {
        for (let cz = -3; cz <= 3; cz++) {
          const data = chunk(a.gen, cx, cz);
          for (let y = 0; y < H; y++) {
            for (let lz = 0; lz < CS; lz++) {
              for (let lx = 0; lx < CS; lx++) {
                const name = byId.get(data[idx(lx, y, lz)]);
                if (!MARKERS.has(name)) continue;
                const wx = cx * CS + lx;
                const wz = cz * CS + lz;
                const biome = a.gen.biomeAt(wx, wz);
                // 深邃之海：水下结构（沉船 / 遗迹）合法出现在海洋群系的水体内；
                // 海洋群系里 SEA_LEVEL 以上的结构方块仍判非法（浮冰上方不该有船板）。
                const marine = biome === 'ocean' || MARINE_BIOMES.includes(biome);
                if (marine && y > SEA_LEVEL) badBiome.push(`${wx},${y},${wz}:${biome}:above-sea`);
                if (!marine && Math.hypot(wx, wz) <= 16) badSpawn.push(`${wx},${y},${wz}:${name}`);
              }
            }
          }
        }
      }
      ok('ocean / beach 世界列不出现结构方块', badBiome.length === 0, `${badBiome.length} first=${badBiome[0] ?? ''}`);
      ok('出生点 16 格半径内不出现结构方块', badSpawn.length === 0, `${badSpawn.length} first=${badSpawn[0] ?? ''}`);

      // 复刻 chunkManager：Worker 拿到的是全量注册表 id 表，不是 workerConfig.ids 的规范名子集
      const fullIds = Object.fromEntries(a.reg.all().map((block) => [block.name, block.id]));
      const workerStyle = make(777, fullIds);
      for (const [cx, cz] of [
        [0, 0],
        [2, -1],
        [-4, 3],
      ]) {
        ok(
          `Worker 口径生成器与主线程逐字节一致 (${cx},${cz})`,
          Buffer.compare(Buffer.from(chunk(workerStyle.gen, cx, cz)), Buffer.from(chunk(a.gen, cx, cz))) === 0,
        );
      }
    }

    console.log(`\n${passed} 项通过`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
