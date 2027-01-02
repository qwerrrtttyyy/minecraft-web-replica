/**
 * 迁移自 test/terrain-system-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import type { World } from '../src/world/world';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('terrain-system', () => {
  it('全部断言', async () => {
    /**
     * 地形体系回归（v1.4.0 起）：方块扩充 + 统一阶段管线 + 群系配置表。
     * 运行：node test/terrain-system-check.cjs（需先 npm run test:snapshot）
     *
     * 与 terrain-check.cjs 的分工：
     * - terrain-check：确定性、洞穴、水面、跨区块树冠、矿脉分层等基础不变量；
     * - terrain-system：方块是否末位追加、生成阶段顺序、群系配置表是否真正驱动
     *   自然生成，以及黏土 / 灰化土 / 仙人掌 / 甘蔗 / 蕨 / 绿宝石 / 花圃 / 洞穴
     *   发光植物的生成位置约束。
     */
    const assert = await import('node:assert');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { DefaultGenerator, DEFAULT_TERRAIN, BIOME_PROFILES, TERRAIN_STAGES, MARINE_BIOMES } = await import(
      '../src/world/generator'
    );
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H, SEA_LEVEL } = await import('../src/core/types');

    const idx = (x, y, z) => (y * CS + z) * CS + x;
    const { levelOf, nextId: composterNext, harvestOf } = await import('../src/world/compost');
    const { EntityManager } = await import('../src/entity/entity');
    const { FallingSystem } = await import('../src/entity/falling');
    const { CRAFTING_RECIPES, matchRecipe } = await import('../src/player/crafting');
    const { PLANT_TRAITS } = await import('../src/world/plantTraits');
    const THREE = await import('three');

    // C02：复用堆肥桶段落创建的 EntityManager 实例，供新动物注册断言使用
    let mobs: EntityManager;

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    function make(seed, opts) {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      return { reg, gen: new DefaultGenerator(seed, reg, opts) };
    }
    function chunk(gen, cx, cz) {
      const data = new Uint16Array(CS * CS * H);
      gen.generateChunk(cx, cz, data);
      return data;
    }

    const NEW_BLOCKS = [
      'copper_ore',
      'emerald_ore',
      'lapis_ore',
      'redstone_ore',
      'clay',
      'podzol',
      'cactus',
      'sugar_cane',
      'fern',
      'granite',
    ];
    // 矿产扩充：银 / 锡矿脉 + 紫水晶晶洞
    const ORE_BLOCKS = ['silver_ore', 'tin_ore', 'amethyst_ore'];

    // v1.4.1 植物大扩充：id 57 起末位追加（35 种）
    const PLANT_BLOCKS = [
      'bluebell',
      'allium',
      'azure_bluet',
      'oxeye_daisy',
      'cornflower',
      'lily_of_the_valley',
      'tulip_red',
      'tulip_orange',
      'tulip_white',
      'tulip_pink',
      'sunflower',
      'lilac',
      'rose_bush',
      'peony',
      'tall_fern',
      'vine',
      'lily_pad',
      'seagrass',
      'kelp',
      'bamboo',
      'glow_lichen',
      'moss_carpet',
      'wheat_seedling',
      'wheat_growing',
      'wheat',
      'sweet_berry_bush',
      'sweet_berry_bush_ripe',
      'pumpkin_stem',
      'oak_sapling',
      'birch_sapling',
      'spruce_sapling',
      'birch_log',
      'birch_leaves',
      'spruce_log',
      'spruce_leaves',
    ];
    const NATURAL_PLANTS = [
      'birch_log',
      'birch_leaves',
      'spruce_log',
      'spruce_leaves',
      'seagrass',
      'kelp',
      'lily_pad',
      'pumpkin',
      'bluebell',
      'allium',
      'azure_bluet',
      'oxeye_daisy',
      'cornflower',
      'lily_of_the_valley',
      'tulip_red',
      'tulip_orange',
      'tulip_white',
      'tulip_pink',
      'sunflower',
      'lilac',
      'rose_bush',
      'peony',
      'tall_fern',
      'sweet_berry_bush',
      // 群系扩充（v1.5.1）：新群系的乔木 / 地表方块也属于自然植物
      'acacia_log',
      'acacia_leaves',
      'cherry_log',
      'cherry_leaves',
    ];

    // v1.6.0 花海扩充：id 92 起末位追加（28 种植物）
    const FLOWER_BLOCKS = [
      'lavender',
      'buttercup',
      'forget_me_not',
      'marigold',
      'foxglove',
      'hollyhock',
      'violet',
      'wood_anemone',
      'wild_garlic',
      'hyacinth',
      'ivy',
      'glow_moss',
      'lingonberry_bush',
      'snowdrop',
      'edelweiss',
      'snow_lily',
      'crocus',
      'gentian',
      'yucca',
      'desert_marigold',
      'ghost_flower',
      'beach_grass',
      'sea_thrift',
      'duckweed',
      'sea_anemone',
      'red_algae',
      'moonflower',
      'glow_fern',
    ];
    // 新植物的自然生成约束：地表 = 群系 + h+1；cave = 深层洞穴；floating / underwater = 水面 / 水下
    const FLORA_RULES = {
      lavender: 'plains|flower_forest',
      buttercup: 'plains|flower_forest',
      forget_me_not: 'plains|forest|flower_forest',
      marigold: 'plains|flower_forest',
      foxglove: 'plains|flower_forest',
      hollyhock: 'plains',
      violet: 'plains|flower_forest',
      // 11 → 19 群系扩展：以下植物也进入新群系配置表，按实际配置放宽分布域
      wood_anemone: 'forest',
      wild_garlic: 'forest|taiga',
      hyacinth: 'forest',
      ivy: 'forest|jungle|mushroom_grove|dark_forest',
      lingonberry_bush: 'taiga|snowy_taiga',
      snowdrop: 'taiga|alpine|snowy_tundra|snowy_taiga',
      edelweiss: 'alpine|snowy_tundra|snowpeak',
      snow_lily: 'alpine|snowy_tundra|snowpeak',
      crocus: 'alpine',
      gentian: 'alpine',
      yucca: 'desert',
      desert_marigold: 'desert|desert_dunes',
      ghost_flower: 'desert',
      beach_grass: 'beach|palm_beach',
      sea_thrift: 'beach|palm_beach',
      duckweed: 'floating',
      sea_anemone: 'underwater',
      red_algae: 'underwater',
      glow_moss: 'cave',
      moonflower: 'cave',
      glow_fern: 'cave',
    };
    const NEW_NATURAL_PLANTS = Object.keys(FLORA_RULES);

    log('地形体系回归（方块扩充 + 生成管线 + 群系配置表）');

    // 1) 10 种新方块：末位追加、旧 id 稳定、属性可玩
    {
      const { reg } = make(1);
      const all = reg.all();
      // 花之森林签名方块：簇花末位追加 id 189（181~188 为插件植物），纹理追加在图集末尾不漂移旧索引
      {
        const bloom = reg.byNameGet('bloom_cluster');
        ok('簇花末位追加为 id 189', !!bloom && bloom.id === 189, bloom ? `${bloom.id}` : 'missing');
        ok('簇花掉落自身', !!bloom && bloom.drops.length === 1 && bloom.drops[0].name === 'self');
        ok(
          '方块总数由 168 增至 436（簇花 + 极寒冰 + 深邃之海 + 热带风光 + 荒芜的大陆 + 沙漠与绿洲 + 草原生态 + 山地之王 + 遥远的地平线 + 铜矿工艺与青铜时代 + 农夫乐事 + 原版体验还原工程床 + 作物 9 + 绘画台 + 村民职业与工作站 + 动态海洋 + 基础体验还原 + 附魔台与铁砧 + 薄雪层 + 潮涌核心 + 信标 + 行星式内容更新 + 溶洞更新）',
          reg.all().length === 436,
          `${reg.all().length}`,
        );
        const atlasSrc = fs.readFileSync(path.join(__dirname, '../src/gfx/atlas.ts'), 'utf8');
        const ameAt = atlasSrc.indexOf("set('amethyst'");
        const bloomAt = atlasSrc.indexOf("set('bloom_cluster'");
        const indexAt = atlasSrc.indexOf('for (const name of this.painters.keys())');
        ok(
          '簇花纹理追加在图集末尾，旧索引不漂移',
          ameAt > 0 && bloomAt > ameAt && bloomAt < indexAt,
          `${ameAt} < ${bloomAt} < ${indexAt}`,
        );
      }
      ok(
        '内置方块总数 436 种（141 + 内容植物扩充 11 + 铜 / 树种 5 + 砂岩家族 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29 + 热带风光 26 + 荒芜的大陆 25 + 沙漠与绿洲 10 + 草原生态 4 + 山地之王 8 + 遥远的地平线 4 + 铜矿工艺与青铜时代 18 + 农夫乐事 16 + 原版体验还原工程 9 + 绘画台 1 + 村民职业与工作站 6 + 动态海洋 12 + 基础体验还原 1 + 附魔台与铁砧 2 + 薄雪层 1 + 潮涌核心 1 + 信标 1 + 行星式内容更新 36 + 溶洞更新 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7）',
        all.length === 436,
        `${all.length}`,
      );
      ok(
        '3 种矿产扩充方块 id 178~180 末位追加（旧存档差分有效）',
        ORE_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 178 + i),
        ORE_BLOCKS.map((n) => `${n}=${reg.byNameGet(n)?.id}`).join(' '),
      );
      ok(
        '3 种极寒冰方块 id 198~200 末位追加（旧存档差分有效）',
        ['frost_ice', 'packed_ice', 'blue_ice'].every((n, i) => reg.byNameGet(n)?.id === 198 + i),
        ['frost_ice', 'packed_ice', 'blue_ice'].map((n) => `${n}=${reg.byNameGet(n)?.id}`).join(' '),
      );
      ok(
        '深海海床方块 id 201~202 末位追加（深邃之海预留段起点）',
        reg.byNameGet('trench_stone')?.id === 201 &&
          reg.byNameGet('deep_mud')?.id === 202 &&
          reg.byNameGet('trench_stone')?.shape === 'cube' &&
          reg.byNameGet('deep_mud')?.shape === 'cube',
        `trench_stone=${reg.byNameGet('trench_stone')?.id} deep_mud=${reg.byNameGet('deep_mud')?.id}`,
      );
      ok(
        '5 种珊瑚块 id 203~207 末位追加',
        ['tube_coral', 'brain_coral', 'bubble_coral', 'fire_coral', 'horn_coral'].every(
          (n, i) => reg.byNameGet(n)?.id === 203 + i && reg.byNameGet(n)?.shape === 'cube',
        ),
      );
      ok(
        '5 种珊瑚扇 id 208~212：十字水生装饰、掉落自身',
        ['tube_coral_fan', 'brain_coral_fan', 'bubble_coral_fan', 'fire_coral_fan', 'horn_coral_fan'].every((n, i) => {
          const d = reg.byNameGet(n);
          return d?.id === 208 + i && d.shape === 'cross' && d.waterPlant === true && d.drops.some((x) => x.name === n);
        }),
      );
      ok(
        '海晶系 id 213~218，海晶灯为 15 级光源',
        ['prismarine', 'prismarine_bricks', 'dark_prismarine', 'prismarine_pillar', 'mossy_prismarine'].every(
          (n, i) => reg.byNameGet(n)?.id === 213 + i,
        ) &&
          reg.byNameGet('sea_lantern')?.id === 218 &&
          reg.byNameGet('sea_lantern')?.lightEmission === 15,
      );
      ok(
        '深海功能块 id 219~226：海绵 / 骨块 / 海带块 / 气泡柱 / 发光藻(7 级光) / 高海草 / 薄冰',
        reg.byNameGet('sponge')?.id === 219 &&
          reg.byNameGet('wet_sponge')?.id === 220 &&
          reg.byNameGet('bone_block')?.id === 221 &&
          reg.byNameGet('kelp_block')?.id === 222 &&
          reg.byNameGet('bubble_column')?.id === 223 &&
          reg.byNameGet('bubble_column')?.waterPlant === true &&
          reg.byNameGet('glow_algae')?.id === 224 &&
          reg.byNameGet('glow_algae')?.lightEmission === 7 &&
          reg.byNameGet('tall_seagrass')?.id === 225 &&
          reg.byNameGet('thin_ice')?.id === 226,
      );
      ok(
        '海洋弹性位 id 227~229：贝砂 / 海星 / 海胆',
        reg.byNameGet('shell_sand')?.id === 227 &&
          reg.byNameGet('starfish')?.id === 228 &&
          reg.byNameGet('sea_urchin')?.id === 229,
      );
      ok(
        '热带风光段 id 230~255 末位追加用满：棕榈木套件 / 椰子系 / 红树林系 / 火山系 / 沙滩装饰',
        reg.byNameGet('palm_log')?.id === 230 &&
          reg.byNameGet('palm_planks')?.id === 231 &&
          reg.byNameGet('palm_leaves')?.id === 232 &&
          reg.byNameGet('palm_sapling')?.id === 233 &&
          reg.byNameGet('thatch')?.id === 235 &&
          reg.byNameGet('coconut')?.id === 236 &&
          reg.byNameGet('mangrove_log')?.id === 239 &&
          reg.byNameGet('black_sand')?.id === 243 &&
          reg.byNameGet('volcanic_rock')?.id === 244 &&
          reg.byNameGet('magma_crust')?.id === 247 &&
          reg.byNameGet('palm_lantern')?.id === 252 &&
          reg.byNameGet('palm_lantern')?.lightEmission === 14 &&
          reg.byNameGet('tiki_torch')?.id === 254 &&
          reg.byNameGet('tiki_torch')?.lightEmission === 14 &&
          reg.byNameGet('mangrove_sapling')?.id === 255,
      );
      ok(
        '荒芜的大陆段 id 256~280 末位追加：荒芜土 8 / 盐骨 2 / 枯木 5 / 遗迹 3 / 植物 4 / 照明 3',
        reg.byNameGet('cracked_dirt')?.id === 256 &&
          reg.byNameGet('withered_soil')?.id === 257 &&
          reg.byNameGet('barren_clay')?.id === 258 &&
          reg.byNameGet('coarse_stone')?.id === 259 &&
          reg.byNameGet('dust_sand')?.id === 260 &&
          reg.byNameGet('dust_sand')?.falling === true &&
          reg.byNameGet('ash_layer')?.id === 261 &&
          reg.byNameGet('charred_soil')?.id === 262 &&
          reg.byNameGet('salt_crust')?.id === 263 &&
          reg.byNameGet('salt_block')?.id === 264 &&
          reg.byNameGet('bone_shard')?.id === 265 &&
          reg.byNameGet('dead_log')?.id === 266 &&
          reg.byNameGet('dead_planks')?.id === 267 &&
          reg.byNameGet('dead_leaves')?.id === 268 &&
          reg.byNameGet('dead_branch')?.id === 269 &&
          reg.byNameGet('dead_branch')?.shape === 'cross' &&
          reg.byNameGet('dead_sapling')?.id === 270 &&
          reg.byNameGet('ruin_bricks')?.id === 271 &&
          reg.byNameGet('ruin_mossy')?.id === 272 &&
          reg.byNameGet('ancient_idol')?.id === 273 &&
          reg.byNameGet('dead_grass')?.id === 274 &&
          reg.byNameGet('dry_shrub')?.id === 275 &&
          reg.byNameGet('wither_rose')?.id === 276 &&
          reg.byNameGet('pale_lily')?.id === 277 &&
          reg.byNameGet('wisp_torch')?.id === 278 &&
          reg.byNameGet('wisp_torch')?.lightEmission === 12 &&
          reg.byNameGet('wisp_lantern')?.id === 279 &&
          reg.byNameGet('wisp_lantern')?.lightEmission === 14 &&
          reg.byNameGet('ember_rock')?.id === 280 &&
          reg.byNameGet('ember_rock')?.lightEmission === 5,
      );
      ok('黑色羊毛仍为 id 44（旧存档差分有效）', reg.byNameGet('black_wool').id === 44);
      ok(
        '两种新方块 id 55~56 末位追加',
        reg.byNameGet('pumpkin')?.id === 55 && reg.byNameGet('bookshelf')?.id === 56,
        `pumpkin=${reg.byNameGet('pumpkin')?.id} bookshelf=${reg.byNameGet('bookshelf')?.id}`,
      );
      ok(
        '两种新方块纹理与属性完整',
        ['pumpkin', 'bookshelf'].every((n) => {
          const d = reg.byNameGet(n);
          return (
            d && d.tiles.top && d.tiles.bottom && d.tiles.side && d.shape === 'cube' && d.solid && d.drops.length > 0
          );
        }),
      );
      ok(
        '10 种新方块 id 45~54 末位追加',
        NEW_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 45 + i),
        NEW_BLOCKS.map((n) => reg.byNameGet(n).id).join(','),
      );
      ok(
        '新方块都注册了顶 / 底 / 侧纹理',
        NEW_BLOCKS.every((n) => {
          const d = reg.byNameGet(n);
          return d && d.tiles.top && d.tiles.bottom && d.tiles.side;
        }),
      );

      const podzol = reg.byNameGet('podzol');
      ok('灰化土掉落泥土', podzol.drops.length === 1 && podzol.drops[0].name === 'dirt');
      ok(
        '仙人掌是实心立方体，甘蔗 / 蕨是十字植物',
        reg.byNameGet('cactus').shape === 'cube' &&
          reg.byNameGet('cactus').solid &&
          reg.byNameGet('sugar_cane').shape === 'cross' &&
          !reg.byNameGet('sugar_cane').solid &&
          reg.byNameGet('fern').shape === 'cross',
      );

      ok(
        '35 种植物 id 57~91 连续末位追加',
        PLANT_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 57 + i),
        `${PLANT_BLOCKS[0]}=${reg.byNameGet(PLANT_BLOCKS[0])?.id}..${PLANT_BLOCKS.at(-1)}=${reg.byNameGet(PLANT_BLOCKS.at(-1))?.id}`,
      );
      ok(
        '所有新植物都注册了非空纹理',
        PLANT_BLOCKS.every((n) => {
          const d = reg.byNameGet(n);
          return d && d.tiles.top && d.tiles.bottom && d.tiles.side;
        }),
      );
      ok(
        '树苗 / 作物 / 浆果是十字植物，三种原木是实心立方体',
        ['oak_sapling', 'birch_sapling', 'spruce_sapling', 'wheat_seedling', 'sweet_berry_bush'].every(
          (n) => reg.byNameGet(n).shape === 'cross' && !reg.byNameGet(n).solid,
        ) && ['birch_log', 'spruce_log'].every((n) => reg.byNameGet(n).shape === 'cube' && reg.byNameGet(n).solid),
      );
      ok(
        '成熟小麦掉种子、成熟浆果掉甜浆果',
        reg.byNameGet('wheat').drops.some((d) => d.name === 'item:wheat_seeds') &&
          reg.byNameGet('sweet_berry_bush_ripe').drops.some((d) => d.name === 'item:sweet_berries'),
      );
      ok(
        '草丛掉小麦种子，三种树叶各掉对应树苗',
        reg.byNameGet('tall_grass').drops.some((d) => d.name === 'item:wheat_seeds') &&
          reg.byNameGet('oak_leaves').drops.some((d) => d.name === 'oak_sapling') &&
          reg.byNameGet('birch_leaves').drops.some((d) => d.name === 'birch_sapling') &&
          reg.byNameGet('spruce_leaves').drops.some((d) => d.name === 'spruce_sapling'),
      );
      ok(
        '发光植物覆盖洞穴与夜晚（地衣 / 荧光苔 / 月光花 / 荧光蕨 / 幽灵花）',
        reg.byNameGet('glow_lichen').lightEmission === 7 &&
          reg.byNameGet('glow_moss').lightEmission === 4 &&
          reg.byNameGet('moonflower').lightEmission === 7 &&
          reg.byNameGet('glow_fern').lightEmission === 5 &&
          reg.byNameGet('ghost_flower').lightEmission === 6 &&
          reg.byNameGet('bluebell').lightEmission === 0,
      );
      ok(
        '海草 / 海带 / 海葵 / 红藻标记为水生植物，藤蔓 / 浮萍不是',
        ['seagrass', 'kelp', 'sea_anemone', 'red_algae'].every((n) => reg.byNameGet(n).waterPlant === true) &&
          reg.byNameGet('vine').waterPlant !== true &&
          reg.byNameGet('duckweed').waterPlant !== true,
      );
      ok(
        '28 种新植物 id 120~147 连续末位追加（堆肥桶 110~118 + 熔炉 119 之后）',
        FLOWER_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 120 + i),
        `${FLOWER_BLOCKS[0]}=${reg.byNameGet(FLOWER_BLOCKS[0])?.id}..${FLOWER_BLOCKS.at(-1)}=${reg.byNameGet(FLOWER_BLOCKS.at(-1))?.id}`,
      );
      ok(
        '28 种新植物全部是十字面且纹理 / 高度完整',
        FLOWER_BLOCKS.every((n) => {
          const d = reg.byNameGet(n);
          return (
            d &&
            d.shape === 'cross' &&
            !d.solid &&
            d.tiles.top &&
            d.tiles.bottom &&
            d.tiles.side &&
            d.crossHeight > 0 &&
            d.crossHeight <= 1
          );
        }),
      );
      ok(
        '植物高度形成地被 / 矮花 / 高穗层次',
        reg.byNameGet('moss_carpet').crossHeight < reg.byNameGet('crocus').crossHeight &&
          reg.byNameGet('crocus').crossHeight < reg.byNameGet('poppy').crossHeight &&
          reg.byNameGet('poppy').crossHeight < reg.byNameGet('hollyhock').crossHeight &&
          reg.byNameGet('hollyhock').crossHeight === 1,
      );
      ok(
        '越橘丛可掉甜浆果',
        reg.byNameGet('lingonberry_bush').drops.some((d) => d.name === 'item:sweet_berries'),
      );
      ok(
        '砂岩家族末位追加（glow_torch 之后，id 连续）',
        (() => {
          const names = ['smooth_sandstone', 'chiseled_sandstone', 'cut_sandstone', 'red_sandstone'];
          const ids = names.map((n) => reg.byNameGet(n)?.id);
          return (
            ids.every((id) => typeof id === 'number' && id > reg.byNameGet('glow_torch').id) &&
            ids.every((id, i) => i === 0 || id === ids[i - 1] + 1)
          );
        })(),
      );

      const { ITEMS } = await import('../src/player/survival');
      ok(
        '种子 / 浆果 / 花蜜物品注册完整',
        ITEMS.wheat_seeds.plant === 'wheat_seedling' &&
          ITEMS.sweet_berries.plant === 'sweet_berry_bush' &&
          ITEMS.sweet_berries.food > 0 &&
          ITEMS.nectar.food > 0 &&
          ITEMS.nectar.tile === 'nectar',
      );
    }

    // 2) 统一阶段管线 + 群系配置表
    {
      const { reg, gen } = make(1);
      ok(
        '生成阶段固定为 columns → ores → trees → decorate → structures',
        JSON.stringify(gen.stageNames) === JSON.stringify(TERRAIN_STAGES) &&
          TERRAIN_STAGES.join('>') === 'columns>ores>trees>decorate>structures',
        gen.stageNames.join(' → '),
      );

      const biomes = [
        'ocean',
        'beach',
        'desert',
        'plains',
        'forest',
        'taiga',
        'alpine',
        'mesa',
        'swamp',
        'savanna',
        'cherry',
        // 11 → 19 群系扩展：含花之森林共在末尾追加 8 项，既有 11 项顺序不变
        'jungle',
        'snowy_tundra',
        'mushroom_grove',
        'bamboo_grove',
        'dark_forest',
        'birch_forest',
        'snowy_taiga',
        // 19 群系扩展：花之森林末位追加，既有 18 项顺序不变
        'flower_forest',
        // 1.6.1-alpha.2 极寒内容：冰川群系（第 20 个）
        'glacier',
        // 1.6.2-alpha.1 深邃之海：4 个海洋群系（第 21~24 个，末尾追加）
        'deep_ocean',
        'coral_reef',
        'kelp_forest',
        'frozen_ocean',
        // 1.6.4 热带风光：3 个热带群系（第 25~27 个，末尾追加）
        'palm_beach',
        'mangrove',
        'volcano',
        // 1.6.5 荒芜的大陆：3 个荒芜群系（第 28~30 个，末尾追加）
        'wasteland',
        'dead_forest',
        'salt_flat',
        // 1.6.6 沙漠与绿洲：2 个沙漠群系（第 31~32 个，末尾追加）
        'desert_dunes',
        'oasis',
        // 1.6.5 山地之王：雪峰群系（第 28 个，末尾追加）
        'snowpeak',
        // 1.6.6 遥远的地平线：远山脊 / 礁屿群岛（第 29~30，末尾追加）
        'distant_ridge',
        'skerry',
      ];
      const NEW_BIOMES = [
        'jungle',
        'snowy_tundra',
        'mushroom_grove',
        'bamboo_grove',
        'dark_forest',
        'birch_forest',
        'snowy_taiga',
        'flower_forest',
        'desert_dunes',
        'oasis',
      ];
      ok('群系配置表覆盖全部 35 个群系', biomes.length === 35 && biomes.every((b) => BIOME_PROFILES[b]));
      ok(
        '10 个新群系配置全部存在',
        NEW_BIOMES.every((b) => !!BIOME_PROFILES[b]),
      );
      ok(
        '荒芜的大陆 3 群系配置齐全',
        ['wasteland', 'dead_forest', 'salt_flat'].every((b) => !!BIOME_PROFILES[b]),
      );
      ok(
        '沙漠与绿洲 2 群系配置齐全',
        ['desert_dunes', 'oasis'].every((b) => !!BIOME_PROFILES[b]),
      );
      ok(
        'DEFAULT_TERRAIN.treeDensity 覆盖 8 个新群系键',
        NEW_BIOMES.every((b) => b in DEFAULT_TERRAIN.treeDensity),
      );
      ok(
        '5 个有林新群系树密度 > 0',
        ['jungle', 'mushroom_grove', 'dark_forest', 'birch_forest', 'snowy_taiga'].every(
          (b) => DEFAULT_TERRAIN.treeDensity[b] > 0,
        ),
      );
      {
        const p = BIOME_PROFILES.flower_forest;
        ok('花之森林地表为草、填充为泥土', p && p.surface === 'grass' && p.filler === 'dirt');
        ok('花之森林有高密度花床', !!p && !!p.flowerBeds && p.flowerBeds.chance >= 0.25 && p.flowerBeds.radius >= 2);
        ok('花之森林树密度为 0.16', DEFAULT_TERRAIN.treeDensity.flower_forest === 0.16);
        ok('花之森林 plants 含簇花（低权重野化散布）', !!p && p.plants.some((x) => x.name === 'bloom_cluster'));
        ok(
          '花之森林 flowerBeds.plants 含簇花（参与花床混色）',
          !!p && (p.flowerBeds?.plants ?? []).some((x) => x.name === 'bloom_cluster'),
        );
      }
      ok(
        '新群系地貌特征：雪原雪面 / 竹林竹子 / 白桦林纯白桦',
        BIOME_PROFILES.snowy_tundra.surface === 'snow' &&
          BIOME_PROFILES.bamboo_grove.plants.some((p) => p.name === 'bamboo') &&
          BIOME_PROFILES.birch_forest.trees.every((t) => t.species === 'birch'),
      );
      ok(
        '极寒冰川群系：冰表面 / 分层冰体 / 无树',
        BIOME_PROFILES.glacier.surface === 'ice' &&
          BIOME_PROFILES.glacier.filler === 'packed_ice' &&
          BIOME_PROFILES.glacier.plants.length === 0 &&
          BIOME_PROFILES.glacier.trees === undefined &&
          DEFAULT_TERRAIN.treeDensity.glacier === 0,
      );
      ok(
        '雪峰群系：雪面 / 霜岩填充 / 无乔木 / 含雪峰花与霜茅',
        BIOME_PROFILES.snowpeak.surface === 'snow' &&
          BIOME_PROFILES.snowpeak.filler === 'frost_stone' &&
          BIOME_PROFILES.snowpeak.trees === undefined &&
          DEFAULT_TERRAIN.treeDensity.snowpeak === 0 &&
          BIOME_PROFILES.snowpeak.plants.some((x) => x.name === 'snowpeak_flower'),
      );
      ok(
        '远山脊 / 礁屿群岛：脊岩地表·云杉 / 礁砂地表·珊瑚礁盘，礁屿无乔木',
        BIOME_PROFILES.distant_ridge.surface === 'ridge_stone' &&
          BIOME_PROFILES.distant_ridge.trees?.some((t) => t.species === 'spruce') === true &&
          BIOME_PROFILES.skerry.surface === 'skerry_sand' &&
          (BIOME_PROFILES.skerry.coralPatch?.blocks?.length ?? 0) >= 5 &&
          DEFAULT_TERRAIN.treeDensity.skerry === 0,
      );
      ok(
        '深邃之海 4 群系：海沟泥 / 珊瑚礁沙 / 海带林密植 / 冰冻海砾石，均无树',
        BIOME_PROFILES.deep_ocean.surface === 'deep_mud' &&
          BIOME_PROFILES.deep_ocean.filler === 'trench_stone' &&
          BIOME_PROFILES.deep_ocean.waterPlants?.some((p) => p.name === 'glow_algae') &&
          BIOME_PROFILES.coral_reef.surface === 'sand' &&
          BIOME_PROFILES.kelp_forest.waterPlants?.some((p) => p.name === 'kelp') &&
          BIOME_PROFILES.kelp_forest.waterPlantChance >= 0.4 &&
          BIOME_PROFILES.frozen_ocean.surface === 'gravel' &&
          BIOME_PROFILES.frozen_ocean.waterPlantChance === undefined &&
          ['deep_ocean', 'coral_reef', 'kelp_forest', 'frozen_ocean'].every(
            (b) => DEFAULT_TERRAIN.treeDensity[b] === 0,
          ),
      );
      ok(
        '珊瑚礁配置：珊瑚簇 5 色与浅滩贝砂贴面都由配置表驱动',
        BIOME_PROFILES.coral_reef.coralPatch?.chance > 0 &&
          BIOME_PROFILES.coral_reef.coralPatch.blocks.length === 5 &&
          BIOME_PROFILES.coral_reef.shallowPatch?.name === 'shell_sand' &&
          BIOME_PROFILES.coral_reef.waterPlants.some((p) => p.name === 'tube_coral_fan'),
      );
      ok(
        '荒芜的大陆群系：荒原干裂土 / 枯木林枯败土 / 盐碱滩盐壳，均无水下植物与黏土',
        BIOME_PROFILES.wasteland.surface === 'cracked_dirt' &&
          BIOME_PROFILES.wasteland.filler === 'barren_clay' &&
          BIOME_PROFILES.wasteland.plants.some((p) => p.name === 'wither_rose') &&
          BIOME_PROFILES.dead_forest.surface === 'withered_soil' &&
          BIOME_PROFILES.dead_forest.trees?.every((t) => t.species === 'dead') &&
          BIOME_PROFILES.salt_flat.surface === 'salt_crust' &&
          BIOME_PROFILES.salt_flat.plants.length === 0 &&
          BIOME_PROFILES.salt_flat.waterPlants === undefined &&
          ['wasteland', 'dead_forest', 'salt_flat'].every((b) => BIOME_PROFILES[b].clayChance === 0),
      );
      ok(
        '荒芜树密度：枯木林 > 0，荒原 / 盐碱滩无树',
        DEFAULT_TERRAIN.treeDensity.dead_forest > 0 &&
          DEFAULT_TERRAIN.treeDensity.wasteland === 0 &&
          DEFAULT_TERRAIN.treeDensity.salt_flat === 0,
      );
      ok(
        '荒原灰沙贴面走 shallowPatch 配置（内陆风蚀路径）',
        BIOME_PROFILES.wasteland.shallowPatch?.name === 'dust_sand',
      );
      ok('针叶林地表配置为灰化土', BIOME_PROFILES.taiga.surface === 'podzol');
      ok(
        '浅海黏土 / 沙漠仙人掌 / 临水甘蔗都在配置表里',
        BIOME_PROFILES.ocean.clayChance > 0 &&
          BIOME_PROFILES.desert.cactusChance > 0 &&
          BIOME_PROFILES.beach.caneChance > 0,
      );
      ok(
        '蕨进入草甸 / 森林 / 针叶林装饰',
        ['plains', 'forest', 'taiga'].every((b) => BIOME_PROFILES[b].plants.some((p) => p.name === 'fern')),
      );
      ok(
        '草甸新增 9 种花卉且全部由配置表驱动',
        [
          'azure_bluet',
          'oxeye_daisy',
          'cornflower',
          'tulip_red',
          'tulip_orange',
          'tulip_white',
          'tulip_pink',
          'bluebell',
          'allium',
          'sunflower',
        ].every((n) => BIOME_PROFILES.plains.plants.some((p) => p.name === n)),
      );
      ok(
        '森林按权重混交橡树 / 白桦，针叶林与高山为云杉',
        BIOME_PROFILES.forest.trees.some((t) => t.species === 'birch') &&
          BIOME_PROFILES.forest.trees.some((t) => t.species === 'oak') &&
          BIOME_PROFILES.taiga.trees.every((t) => t.species === 'spruce') &&
          BIOME_PROFILES.alpine.trees.every((t) => t.species === 'spruce'),
      );
      ok(
        '海洋配置 4 种水生植物与 2 种漂浮植物',
        BIOME_PROFILES.ocean.waterPlants.length === 4 &&
          BIOME_PROFILES.ocean.waterPlantChance > 0 &&
          BIOME_PROFILES.ocean.lilyChance > 0 &&
          BIOME_PROFILES.ocean.floaters.length === 2,
      );
      ok('草甸 / 森林配置野生南瓜', BIOME_PROFILES.plains.pumpkinChance > 0 && BIOME_PROFILES.forest.pumpkinChance > 0);
      ok(
        '草甸 / 森林 / 针叶林 / 高山配置成片花圃',
        ['plains', 'forest', 'taiga', 'alpine'].every(
          (b) =>
            BIOME_PROFILES[b].flowerBeds &&
            BIOME_PROFILES[b].flowerBeds.chance > 0 &&
            BIOME_PROFILES[b].flowerBeds.plants.length > 0,
        ),
      );
      ok(
        '森林 / 针叶林 / 高山配置洞穴发光植物',
        ['forest', 'taiga', 'alpine'].every(
          (b) =>
            BIOME_PROFILES[b].caveChance > 0 && BIOME_PROFILES[b].cavePlants.some((pl) => pl.name === 'moonflower'),
        ),
      );
      ok(
        '配置表所有地表 / 填充 / 装饰 / 树种 / 水生 / 花圃 / 洞穴方块都在注册表',
        biomes.every((b) => {
          const p = BIOME_PROFILES[b];
          return (
            !!reg.byNameGet(p.surface) &&
            !!reg.byNameGet(p.filler) &&
            p.plants.every((pl) => !!reg.byNameGet(pl.name)) &&
            (p.trees ?? []).every(
              (t) =>
                !!reg.byNameGet(
                  t.species === 'birch'
                    ? 'birch_log'
                    : t.species === 'spruce'
                      ? 'spruce_log'
                      : t.species === 'acacia'
                        ? 'acacia_log'
                        : t.species === 'cherry'
                          ? 'cherry_log'
                          : 'oak_log',
                ),
            ) &&
            (p.waterPlants ?? []).every((pl) => !!reg.byNameGet(pl.name)) &&
            (p.floaters ?? []).every((pl) => !!reg.byNameGet(pl.name)) &&
            (p.flowerBeds?.plants ?? []).every((pl) => !!reg.byNameGet(pl.name)) &&
            (p.cavePlants ?? []).every((pl) => !!reg.byNameGet(pl.name)) &&
            (p.ceilingPlants ?? []).every((pl) => !!reg.byNameGet(pl.name))
          );
        }),
      );
      ok(
        '恶地 / 沼泥 / 干草原 / 樱花林 4 个新群系地貌规则',
        BIOME_PROFILES.mesa.surface === 'red_sand' &&
          BIOME_PROFILES.mesa.strata?.[0] === 'terracotta_red' &&
          BIOME_PROFILES.mesa.strata?.length >= 2 &&
          BIOME_PROFILES.swamp.surface === 'mud' &&
          BIOME_PROFILES.savanna.surface === 'dry_grass' &&
          BIOME_PROFILES.cherry.trees?.[0].species === 'cherry',
      );
      // 级联契约（N01）：旧 11 条谓词逐字保留且相对顺序不变，8 条新规则只插在其间。
      {
        const src = fs.readFileSync(path.join(__dirname, '../src/world/generator.ts'), 'utf8');
        const baseSrc = src.slice(
          src.indexOf('private base(x: number, z: number): ColumnBase {'),
          src.indexOf('const info: ColumnBase'),
        );
        ok('能从源码定位 base() 级联体', baseSrc.length > 400, `${baseSrc.length}`);
        const OLD_PREDICATES = [
          "height < SEA_LEVEL) biome = 'ocean'",
          "height <= SEA_LEVEL + 1) biome = 'beach'",
          "m > 0.62 && t >= 0.3 && t <= 0.62 && height <= SEA_LEVEL + 8) biome = 'swamp'",
          "alt > 0.55 || (t < 0.2 && height > 50)) biome = 'alpine'",
          "t < 0.3) biome = 'taiga'",
          "t > 0.68 && m < 0.28) biome = 'mesa'",
          "t > 0.68 && m < 0.45) biome = 'desert'",
          "m >= 0.6 && m < 0.7 && t >= 0.4 && t <= 0.68) biome = 'cherry'",
          "t > 0.6 && m >= 0.45 && m < 0.62) biome = 'savanna'",
          "m > 0.56) biome = 'forest'",
          "else biome = 'plains'",
        ];
        // 源码可能被格式化拆行：比较前把连续空白压成单空格，
        // 断言仍然要求「文本逐字存在、相对顺序不变」，但不再随缩进/换行失效。
        const flat = baseSrc.replace(/\s+/g, ' ');
        const oldAt = OLD_PREDICATES.map((s) => flat.indexOf(s.replace(/\s+/g, ' ')));
        ok(
          '旧 11 条谓词文本逐字存在',
          oldAt.every((i) => i >= 0),
          OLD_PREDICATES.map((_s, i) => `${i}:${oldAt[i]}`).join(' '),
        );
        ok(
          '旧 11 条谓词相对顺序不变',
          oldAt.every((i, k) => i >= 0 && (k === 0 || i > oldAt[k - 1])),
        );

        const NEW_BEFORE_OLD = [
          ["t < 0.3 && m < 0.4 && height <= SEA_LEVEL + 12) biome = 'snowy_tundra'", "t < 0.3) biome = 'taiga'"],
          ["t < 0.2 && m >= 0.4 && height <= 50) biome = 'snowy_taiga'", "t < 0.3) biome = 'taiga'"],
          ["t > 0.68 && m >= 0.62 && m < 0.78) biome = 'jungle'", "m > 0.56) biome = 'forest'"],
          [
            "t >= 0.3 && t <= 0.55 && m > 0.56 && m <= 0.7 && height <= SEA_LEVEL + 24) biome = 'dark_forest'",
            "m > 0.56) biome = 'forest'",
          ],
          [
            "t >= 0.3 && t <= 0.55 && m > 0.45 && m <= 0.56 && height <= SEA_LEVEL + 24) biome = 'birch_forest'",
            "m > 0.56) biome = 'forest'",
          ],
          [
            "t >= 0.35 && t <= 0.55 && m > 0.38 && m <= 0.45 && height <= SEA_LEVEL + 18) biome = 'flower_forest'",
            "m > 0.56) biome = 'forest'",
          ],
        ];
        ok(
          '8 条新规则逐字存在且抢占位置正确',
          NEW_BEFORE_OLD.every(([rule, old]) => {
            // 同样做空白归一，避免格式化拆行/缩进导致文本定位失效
            const r = flat.indexOf(rule.replace(/\s+/g, ' '));
            const o = flat.indexOf(old.replace(/\s+/g, ' '));
            return r >= 0 && o >= 0 && r < o;
          }),
          NEW_BEFORE_OLD.map(([rule]) => `${rule.split('biome = ')[1]}:${flat.indexOf(rule)}`).join(' '),
        );
        ok(
          'bamboo_grove / mushroom_grove 位于 jungle 之后、savanna 之前',
          (() => {
            const j = baseSrc.indexOf("biome = 'jungle'");
            const b = baseSrc.indexOf("biome = 'bamboo_grove'");
            const g = baseSrc.indexOf("biome = 'mushroom_grove'");
            const s = baseSrc.indexOf("biome = 'savanna'");
            return j > 0 && j < b && b < g && g < s;
          })(),
        );
        ok(
          '抢占台账（代码注释）已落盘',
          baseSrc.includes('抢占台账') && baseSrc.includes('snowy_tundra') && baseSrc.includes('birch_forest'),
        );
      }
      // seed 777 的 ±7 区块（±112）只覆盖 15 个群系，缺 ocean / snowy_tundra / snowy_taiga；
      // 按设计口径先把采样半径扩到 ±12 区块（±192），不调整任何气候阈值或级联条件。
      ok(
        'seed 777 的 ±12 区块内 35 个群系都有地表实例（x/z=-192..192 step 4）',
        (() => {
          const gen = new DefaultGenerator(777, reg);
          const seen = new Set();
          for (let x = -192; x < 192; x += 4) {
            for (let z = -192; z < 192; z += 4) seen.add(gen.biomeAt(x, z));
          }
          const missing = biomes.filter((b) => !seen.has(b));
          if (missing.length) log(`    缺失群系：${missing.join(',')}`);
          return missing.length === 0;
        })(),
      );
    }

    // 3) 固定种子下 10 种新方块都能自然生成，且位置符合各自规则
    {
      const { reg, gen } = make(777);
      const ids = Object.fromEntries(NEW_BLOCKS.map((n) => [n, reg.byNameGet(n).id]));
      const byName = Object.fromEntries(NEW_BLOCKS.map((n) => [ids[n], n]));
      const counts = Object.fromEntries(NEW_BLOCKS.map((n) => [n, 0]));
      // 矿脉会长到 8 格、且可能顺带漂移 1 格，深度上限按「声明最大 + 矿脉尺寸」留余量
      const depthCap = {
        copper_ore: 50 + 7,
        lapis_ore: 32 + 5,
        redstone_ore: 22 + 5,
        emerald_ore: 42 + 4,
        granite: 44 + 8,
      };
      const bad = [];
      const R = 7;
      const fail = (msg) => {
        if (bad.length < 20) bad.push(msg);
      };

      const t0 = Date.now();
      for (let cx = -R; cx <= R; cx++) {
        for (let cz = -R; cz <= R; cz++) {
          const data = chunk(gen, cx, cz);
          for (let y = 0; y < H; y++) {
            for (let lz = 0; lz < CS; lz++) {
              for (let lx = 0; lx < CS; lx++) {
                const v = data[idx(lx, y, lz)];
                const name = byName[v];
                if (!name) continue;
                counts[name]++;
                const wx = cx * CS + lx;
                const wz = cz * CS + lz;
                const h = gen.surfaceHeight(wx, wz);
                const biome = gen.biomeAt(wx, wz);

                if (name === 'emerald_ore' && biome !== 'alpine') {
                  fail(`绿宝石不在高山 ${wx},${y},${wz}:${biome}`);
                } else if (depthCap[name]) {
                  if (y < 1 || y > depthCap[name]) {
                    fail(`${name} 超出深度上限 ${wx},${y},${wz} cap=${depthCap[name]}`);
                  }
                } else if (name === 'clay') {
                  // 深邃之海起海洋级浅滩黏土覆盖全部海洋群系（clayChance 走各群系配置表）
                  const marine = biome === 'ocean' || MARINE_BIOMES.includes(biome);
                  if (!marine || y !== h || SEA_LEVEL - h > 3) {
                    fail(`黏土不在浅海床 ${wx},${y},${wz} h=${h} ${biome}`);
                  }
                } else if (name === 'podzol') {
                  // 灰化土同时是 taiga 与 snowy_taiga 的地表层
                  if (!['taiga', 'snowy_taiga'].includes(biome) || y !== h) {
                    fail(`灰化土不在针叶林地表 ${wx},${y},${wz} ${biome}`);
                  }
                } else if (name === 'cactus') {
                  if (!['desert', 'mesa'].includes(biome) || y <= h || y > h + 3) {
                    fail(`仙人掌不在沙质地貌 ${wx},${y},${wz} h=${h} ${biome}`);
                  }
                } else if (name === 'sugar_cane') {
                  // 竹林把甘蔗列为普通地表植物（配置表 plants），不受临水甘蔗规则约束
                  if (biome === 'bamboo_grove') {
                    if (y !== h + 1) fail(`竹林甘蔗不在地表 ${wx},${y},${wz} h=${h}`);
                  } else {
                    const near =
                      gen.surfaceHeight(wx + 1, wz) < h ||
                      gen.surfaceHeight(wx - 1, wz) < h ||
                      gen.surfaceHeight(wx, wz + 1) < h ||
                      gen.surfaceHeight(wx, wz - 1) < h;
                    if (y <= h || !near) fail(`甘蔗不在临水浅岸 ${wx},${y},${wz} h=${h}`);
                  }
                } else if (name === 'fern') {
                  if (
                    y !== h + 1 ||
                    ![
                      'plains',
                      'forest',
                      'taiga',
                      'jungle',
                      'dark_forest',
                      'birch_forest',
                      'snowy_taiga',
                      'mangrove',
                    ].includes(biome)
                  ) {
                    fail(`蕨不在草甸/森林/针叶林地表 ${wx},${y},${wz} ${biome}`);
                  }
                }
              }
            }
          }
        }
      }
      const ms = Date.now() - t0;

      ok(
        '10 种新方块都自然生成',
        NEW_BLOCKS.every((n) => counts[n] > 0),
        NEW_BLOCKS.map((n) => `${n}×${counts[n]}`).join(' '),
      );
      ok('新方块位置全部符合群系 / 深度规则', bad.length === 0, bad.length ? `${bad.length} 处，例如 ${bad[0]}` : '');
      // 仅作参考，不作为失败条件：本循环里还夹着约 460 万次逐格判定与 surfaceHeight / biomeAt
      // 调用，测的不是纯生成耗时。挂死由用例级 testTimeout 兜底（见 docs/TESTING.md「计时断言约定」）。
      log(`    [参考] ${(2 * R + 1) ** 2} 区块遍历 ${ms} ms（含逐格判定，仅参考）`);
    }

    // 3b) v1.4.1 自然植物：固定种子 ±12 区块内全部出现，且位置符合规则
    // 11 → 19 群系扩展后 forest / taiga 域被新群系大幅细分，稀有植物需更大样本才能覆盖；
    // 与 Task 3 的可达性采样半径保持一致（seed 777，±12 区块）。
    {
      const { reg, gen } = make(777);
      const ids = Object.fromEntries(NATURAL_PLANTS.map((n) => [n, reg.byNameGet(n).id]));
      const byName = Object.fromEntries(NATURAL_PLANTS.map((n) => [ids[n], n]));
      const counts = Object.fromEntries(NATURAL_PLANTS.map((n) => [n, 0]));
      const bad = [];
      const fail = (msg) => {
        if (bad.length < 12) bad.push(msg);
      };
      const R = 12;

      for (let cx = -R; cx <= R; cx++) {
        for (let cz = -R; cz <= R; cz++) {
          const data = chunk(gen, cx, cz);
          for (let y = 0; y < H; y++) {
            for (let lz = 0; lz < CS; lz++) {
              for (let lx = 0; lx < CS; lx++) {
                const name = byName[data[idx(lx, y, lz)]];
                if (!name) continue;
                counts[name]++;
                const wx = cx * CS + lx;
                const wz = cz * CS + lz;
                const h = gen.surfaceHeight(wx, wz);
                const biome = gen.biomeAt(wx, wz);
                if (name === 'birch_log' || name === 'spruce_log') {
                  // 白桦进入白桦林 / 暗林，云杉进入积雪针叶林；行星式：极光冻原云杉、星辉草甸白桦
                  const okBiome =
                    name === 'birch_log'
                      ? ['forest', 'birch_forest', 'dark_forest', 'flower_forest', 'starlit_meadow'].includes(biome)
                      : ['taiga', 'alpine', 'snowy_taiga', 'distant_ridge', 'aurora_tundra'].includes(biome);
                  if (!okBiome || y <= h) fail(`${name} 不在正确群系 ${wx},${y},${wz} ${biome}`);
                } else if (
                  name === 'acacia_log' ||
                  name === 'acacia_leaves' ||
                  name === 'cherry_log' ||
                  name === 'cherry_leaves'
                ) {
                  // 树冠可跨区块伸进邻区块（既有设计），断言只限高度，不限生成区块群系
                  if (y <= h) fail(`${name} 出现在树冠高度以下 ${wx},${y},${wz} h=${h}`);
                } else if (name === 'birch_leaves' || name === 'spruce_leaves') {
                  if (y <= h) fail(`${name} 出现在树冠高度以下 ${wx},${y},${wz} h=${h}`);
                } else if (name === 'seagrass' || name === 'kelp') {
                  // 深邃之海起水生植物覆盖全部海洋群系（权重与密度走各群系配置表）
                  const marine = biome === 'ocean' || MARINE_BIOMES.includes(biome) || biome === 'skerry';
                  if (!marine || y <= h || y > SEA_LEVEL) {
                    fail(`${name} 不在浅海床 ${wx},${y},${wz} h=${h} ${biome}`);
                  }
                } else if (name === 'lily_pad') {
                  const shallowMarine = biome === 'ocean' || MARINE_BIOMES.includes(biome) || biome === 'skerry';
                  if (!shallowMarine || y !== SEA_LEVEL + 1) {
                    fail(`睡莲不在海面 ${wx},${y},${wz} ${biome}`);
                  }
                } else if (name === 'pumpkin') {
                  if (!['plains', 'forest'].includes(biome) || y !== h + 1) {
                    fail(`南瓜不在草甸/森林地表 ${wx},${y},${wz} h=${h} ${biome}`);
                  }
                } else if (name === 'sweet_berry_bush') {
                  if (biome !== 'taiga' || y !== h + 1) fail(`甜浆果丛不在针叶林 ${wx},${y},${wz} ${biome}`);
                } else if (
                  y !== h + 1 ||
                  !['plains', 'forest', 'taiga', 'jungle', 'snowy_taiga', 'birch_forest', 'flower_forest'].includes(
                    biome,
                  )
                ) {
                  fail(`${name} 不在草甸/森林/针叶林地表 ${wx},${y},${wz} ${biome}`);
                }
              }
            }
          }
        }
      }

      ok(
        '28 种自然植物 / 树种全部生成',
        NATURAL_PLANTS.every((n) => counts[n] > 0),
        NATURAL_PLANTS.map((n) => `${n}×${counts[n]}`).join(' '),
      );
      ok(
        '自然植物位置全部符合群系 / 高度 / 水位规则',
        bad.length === 0,
        bad.length ? `${bad.length} 处，例如 ${bad[0]}` : '',
      );
    }

    // 3c) 新群系地貌方块（terracotta / red_sand / mud / dry_grass）生成在对应群系表面
    {
      const { reg, gen } = make(777);
      const counts = Object.fromEntries(
        [
          'terracotta_red',
          'terracotta_orange',
          'terracotta_yellow',
          'terracotta_white',
          'terracotta_blue',
          'red_sand',
          'mud',
          'dry_grass',
        ].map((n) => [n, 0]),
      );
      const bad = [];
      const fail = (msg) => {
        if (bad.length < 16) bad.push(msg);
      };
      const R = 7;
      for (let cx = -R; cx <= R; cx++) {
        for (let cz = -R; cz <= R; cz++) {
          const data = chunk(gen, cx, cz);
          for (let lz = 0; lz < CS; lz++) {
            for (let lx = 0; lx < CS; lx++) {
              const wx = cx * CS + lx;
              const wz = cz * CS + lz;
              const h = gen.surfaceHeight(wx, wz);
              const biome = gen.biomeAt(wx, wz);
              const top = data[idx(lx, h, lz)];
              const topName = reg.get(top).name;
              // terracotta 在 mesa 地表(red_sand)下层的 strata 层里，这里扫 y=h 之下一深度段
              const strataNames = [];
              for (let y = h - 1; y >= Math.max(1, h - 6); y--) {
                const nm = reg.get(data[idx(lx, y, lz)]).name;
                if (nm.startsWith('terracotta_')) strataNames.push(nm);
              }
              if (topName === 'red_sand') {
                if (biome !== 'mesa') fail(`red_sand 在非恶地 ${wx},${h},${wz}:${biome}`);
                else counts.red_sand++;
              } else if (topName === 'mud') {
                if (biome !== 'swamp' || top === 0) fail(`mud 不在沼泥表面 ${wx},${h},${wz} ${biome}`);
                else counts.mud++;
              } else if (topName === 'dry_grass') {
                if (biome !== 'savanna') fail(`dry_grass 不在干草原表面 ${wx},${h},${wz} ${biome}`);
                else counts.dry_grass++;
              }
              if (strataNames.length > 0) {
                if (biome === 'mesa') {
                  for (const nm of strataNames) {
                    if (counts[nm] !== undefined) counts[nm]++;
                  }
                } else {
                  fail(`非恶地出现 terracotta 层 ${wx},${h},${wz}:${biome} ${strataNames.join('/')}`);
                }
              }
            }
          }
        }
      }
      ok(
        '群系地貌方块生成在对应群系表面',
        ['terracotta_red', 'terracotta_orange', 'terracotta_yellow', 'terracotta_white', 'terracotta_blue'].every(
          (n) => counts[n] > 0,
        ) &&
          counts.red_sand > 0 &&
          counts.mud > 0 &&
          counts.dry_grass > 0,
        JSON.stringify(counts),
      );
    }

    // 3c-2) v1.6.0 新植物：±12 区块内全部出现，位置符合花圃 / 洞穴 / 水面规则
    // 11 → 19 群系扩展后新群系（含 snowy_tundra）需 ±12 区块才全部可达，采样半径同步扩大
    {
      const { reg, gen } = make(777);
      const ids = Object.fromEntries(NEW_NATURAL_PLANTS.map((n) => [n, reg.byNameGet(n).id]));
      const byName = Object.fromEntries(NEW_NATURAL_PLANTS.map((n) => [ids[n], n]));
      const counts = Object.fromEntries(NEW_NATURAL_PLANTS.map((n) => [n, 0]));
      const bad = [];
      const fail = (msg) => {
        if (bad.length < 12) bad.push(msg);
      };
      const R = 12;

      for (let cx = -R; cx <= R; cx++) {
        for (let cz = -R; cz <= R; cz++) {
          const data = chunk(gen, cx, cz);
          for (let y = 0; y < H; y++) {
            for (let lz = 0; lz < CS; lz++) {
              for (let lx = 0; lx < CS; lx++) {
                const name = byName[data[idx(lx, y, lz)]];
                if (!name) continue;
                counts[name]++;
                const wx = cx * CS + lx;
                const wz = cz * CS + lz;
                const h = gen.surfaceHeight(wx, wz);
                const biome = gen.biomeAt(wx, wz);
                const rule = FLORA_RULES[name];
                // 真菌林把荧光苔列为地表植物（配置表 plants），它同时仍是各群系洞穴植物
                const surfaceGlowMoss = name === 'glow_moss' && biome === 'mushroom_grove' && y === h + 1;
                if (rule === 'cave' && !surfaceGlowMoss) {
                  if (!(y < h - 2)) fail(`${name} 不在深层洞穴 ${wx},${y},${wz} h=${h} ${biome}`);
                } else if (surfaceGlowMoss) {
                  // 合法地表实例，放行
                } else if (rule === 'floating') {
                  if (biome !== 'ocean' || y !== SEA_LEVEL + 1) {
                    fail(`${name} 不在海面 ${wx},${y},${wz} ${biome}`);
                  }
                } else if (rule === 'underwater') {
                  if (biome !== 'ocean' || y <= h || y > SEA_LEVEL) {
                    fail(`${name} 不在浅海床 ${wx},${y},${wz} h=${h} ${biome}`);
                  }
                } else if (!rule.split('|').includes(biome) || y !== h + 1) {
                  fail(`${name} 不在目标群系地表 ${wx},${y},${wz} h=${h} ${biome}`);
                }
              }
            }
          }
        }
      }
      ok(
        '28 种新植物全部自然生成（含花圃 / 浮萍 / 洞穴）',
        NEW_NATURAL_PLANTS.every((n) => counts[n] > 0),
        NEW_NATURAL_PLANTS.map((n) => `${n}×${counts[n]}`).join(' '),
      );
      ok(
        '新植物位置全部符合群系 / 花圃 / 洞穴 / 水面规则',
        bad.length === 0,
        bad.length ? `${bad.length} 处，例如 ${bad[0]}` : '',
      );
    }

    // 4) 新矿脉同样受 oreRichness 统一控制
    {
      const { reg, gen } = make(777, { oreRichness: 0 });
      const oreIds = new Set(
        [
          'copper_ore',
          'emerald_ore',
          'lapis_ore',
          'redstone_ore',
          'granite',
          'silver_ore',
          'tin_ore',
          'amethyst_ore',
        ].map((n) => reg.byNameGet(n).id),
      );
      const data = chunk(gen, 0, 0);
      let n = 0;
      for (const v of data) if (oreIds.has(v)) n++;
      ok('oreRichness=0 同时关闭 8 种矿脉（含 3 种矿产扩充）', n === 0, `${n}`);
      ok('默认参数未被破坏', DEFAULT_TERRAIN.oreRichness === 1 && DEFAULT_TERRAIN.warp > 0);
    }

    // 5) 新装饰 / 矿脉不破坏「生成顺序无关」
    {
      const a = make(777);
      const b = make(777);
      const left = chunk(a.gen, 0, 0);
      chunk(b.gen, 1, 0);
      chunk(b.gen, 0, 1);
      chunk(b.gen, 1, 1);
      const left2 = chunk(b.gen, 0, 0);
      ok('同 seed 且先生成邻区块时结果仍完全一致', Buffer.from(left).equals(Buffer.from(left2)));
    }

    // 堆肥桶与肥料来源（P04）
    {
      const { reg } = make(1);
      const all = reg.all();
      ok(
        '方块总数增至 436（141 + 内容植物扩充 11 + 铜 / 树种 5 + 砂岩家族 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29 + 热带风光 26 + 荒芜的大陆 25 + 沙漠与绿洲 10 + 草原生态 4 + 山地之王 8 + 遥远的地平线 4 + 铜矿工艺与青铜时代 18 + 农夫乐事 16 + 原版体验还原工程 9 + 绘画台 1 + 村民职业与工作站 6 + 动态海洋 12 + 基础体验还原 1 + 附魔台与铁砧 2 + 薄雪层 1 + 潮涌核心 1 + 信标 1 + 行星式内容更新 36 + 溶洞更新 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7）',
        all.length === 436,
        `${all.length}`,
      );
      ok(
        '堆肥桶方块 id 110~118 连续且末位追加',
        reg.byNameGet('composter')?.id === 110 &&
          reg.byNameGet('composter_7')?.id === 117 &&
          reg.byNameGet('composter_ready')?.id === 118,
      );
      ok(
        '堆肥等级编码：空=0 / 满=8',
        levelOf(reg.byNameGet('composter').id) === 0 && levelOf(reg.byNameGet('composter_ready').id) === 8,
      );
      ok(
        '满级拒绝继续填、取肥回到空桶',
        composterNext(reg.byNameGet('composter_ready').id, 'item:apple') === null &&
          composterNext(reg.byNameGet('composter').id, 'item:wheat_seeds') === reg.byNameGet('composter_1').id,
      );
      ok('满级可收取肥料', harvestOf(reg.byNameGet('composter_ready').id) === 'item:fertilizer');
      ok(
        'PR-5 农作物可堆肥：胡萝卜 +2 / 西瓜 +3，方块与物品同口径；烤土豆不可堆',
        composterNext(reg.byNameGet('composter').id, 'item:carrot') === reg.byNameGet('composter_2').id &&
          composterNext(reg.byNameGet('composter').id, 'melon') === reg.byNameGet('composter_3').id &&
          composterNext(reg.byNameGet('composter').id, 'beetroot') === reg.byNameGet('composter_1').id &&
          composterNext(reg.byNameGet('composter').id, 'item:baked_potato') === null,
      );
      ok(
        '堆肥桶掉落自身',
        reg.byNameGet('composter').drops.some((d) => d.name === 'self'),
      );

      mobs = new EntityManager({} as unknown as World, new THREE.Scene(), { on() {} }, 1);
      ok(
        '猪 / 羊掉落肥料、骷髅掉落骨粉',
        mobs.getType('pig').drops.some((d) => d.name === 'item:fertilizer') &&
          mobs.getType('sheep').drops.some((d) => d.name === 'item:fertilizer') &&
          mobs.getType('skeleton').drops.some((d) => d.name === 'item:bone_meal'),
      );
    }

    // 评审修复：堆肥桶必须能在生存模式获得（E 方块库仅创造模式全覆盖）
    {
      const recipe = CRAFTING_RECIPES.find((r) => r.id === 'composter');
      ok('堆肥桶有可用合成配方（生存模式可获得）', !!recipe);
      if (recipe) {
        const m = matchRecipe(['oak_planks', 'oak_planks', 'oak_planks', 'dirt'], 2);
        ok('合成木板+泥土产出堆肥桶', !!m && m.result.material === 'composter', m ? m.result.material : 'no match');
      }
    }

    // 评审修复：nightOnly 掉落必须能拿到真实 daylight（生产路径不能永远当作白天）
    {
      const mobWorld = {
        registry: { get: () => ({ liquid: false }) },
        getBlock: () => 0,
        surfaceHeight: () => 20,
        isSolidAt: () => false,
      };
      const mobs = new EntityManager(mobWorld, new THREE.Scene(), { on() {}, emit() {} }, 1);
      mobs.registerType({
        id: 'nightprobe',
        label: '夜行探针',
        width: 0.5,
        height: 1,
        speed: 1,
        build: () => ({ group: new THREE.Group(), animate() {} }),
        drops: [{ name: 'item:apple', chance: 1, nightOnly: true }],
      });
      const ctx = (daylight) => ({
        daylight,
        playerPos: new THREE.Vector3(),
        hurtPlayer: () => false,
        playerDead: false,
      });
      const drops = [];
      mobs.onDrop = (name) => drops.push(name);
      const day = mobs.spawn('nightprobe', 0, 1, 0);
      mobs.update(0, ctx(1));
      day.hurt(999);
      mobs.update(0, ctx(1));
      ok('白天夜行掉落不触发', drops.length === 0, drops.join(','));
      const night = mobs.spawn('nightprobe', 0, 1, 0);
      mobs.update(0, ctx(0.1));
      night.hurt(999);
      mobs.update(0, ctx(0.1));
      ok('夜晚夜行掉落触发（daylight 已接入生产路径）', drops.length === 1, drops.join(','));
    }

    // 评审修复：失支撑植物掉落必须带真实坐标，而非固定 b:0,0,0
    {
      const freg = new BlockRegistry();
      registerBuiltinBlocks(freg);
      const fworld = {
        getBlock: (_x, y) => (y === 21 ? freg.byNameGet('poppy').id : 0),
        setBlock: () => true,
        isSolidAt: () => false,
      };
      const falling = new FallingSystem(fworld, freg, {}, new THREE.Scene(), { emit() {} });
      let seen = null;
      falling.onPlantDrop = (_def, x, y, z) => {
        seen = [x, y, z];
      };
      falling.triggerColumn(7, 21, 9);
      ok(
        '失支撑植物掉落携带真实坐标',
        !!seen && seen[0] === 7 && seen[1] === 21 && seen[2] === 9,
        JSON.stringify(seen),
      );
    }

    // 12) v1.7.0 内容植物扩充：末位追加、特性入表、群系有分布
    {
      const { reg } = make(1);
      const NEW_PLANTS = [
        'cotton_bush',
        'rice_plant',
        'grape_vine',
        'chili_bush',
        'lotus',
        'orchid',
        'sage',
        'pitcher_plant',
        'glow_cordyceps',
        'cotton_block',
        'glow_torch',
      ];
      ok(
        '11 个内容植物方块 id 148~158 连续末位追加',
        NEW_PLANTS.every((n, i) => reg.byNameGet(n)?.id === 148 + i),
        `${NEW_PLANTS[0]}=${reg.byNameGet(NEW_PLANTS[0])?.id}..${NEW_PLANTS.at(-1)}=${reg.byNameGet(NEW_PLANTS.at(-1))?.id}`,
      );
      ok(
        '作物与花卉植物全部进入能量特性表',
        [
          'cotton_bush',
          'rice_plant',
          'grape_vine',
          'chili_bush',
          'lotus',
          'orchid',
          'sage',
          'pitcher_plant',
          'glow_cordyceps',
        ].every((n) => !!PLANT_TRAITS[n]),
      );
      ok(
        '发光虫菌自发光且掉落荧光孢子',
        reg.byNameGet('glow_cordyceps').lightEmission === 6 &&
          reg.byNameGet('glow_cordyceps').drops.some((d) => d.name === 'item:glow_spore'),
      );
      ok(
        '荧光火把亮度 12 且棉花块是实心建材',
        reg.byNameGet('glow_torch').lightEmission === 12 &&
          reg.byNameGet('cotton_block').solid === true &&
          reg.byNameGet('cotton_block').opaque === true,
      );
    }

    // 铜与宝石工艺扩展：5 个新方块末位追加、纹理与形状完整
    {
      const { reg } = make(1);
      const CRAFT_BLOCKS = ['copper_block', 'acacia_planks', 'cherry_planks', 'acacia_sapling', 'cherry_sapling'];
      ok(
        '5 个铜/树种方块 id 165~169 连续末位追加（159~164 留给插件植物）',
        CRAFT_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 165 + i),
        `${CRAFT_BLOCKS[0]}=${reg.byNameGet(CRAFT_BLOCKS[0])?.id}..${CRAFT_BLOCKS.at(-1)}=${reg.byNameGet(CRAFT_BLOCKS.at(-1))?.id}`,
      );
      ok(
        '铜块/木板为实心立方体，树苗为十字面且纹理完整',
        ['copper_block', 'acacia_planks', 'cherry_planks'].every((n) => {
          const d = reg.byNameGet(n);
          return (
            d && d.shape === 'cube' && d.solid && d.drops.length > 0 && d.tiles.top && d.tiles.bottom && d.tiles.side
          );
        }) &&
          ['acacia_sapling', 'cherry_sapling'].every((n) => {
            const d = reg.byNameGet(n);
            return (
              d && d.shape === 'cross' && !d.solid && d.crossHeight > 0 && d.tiles.top && d.tiles.bottom && d.tiles.side
            );
          }),
      );
      ok(
        '金合欢/樱花树叶有概率掉对应树苗',
        reg.byNameGet('acacia_leaves').drops.some((d) => d.name === 'acacia_sapling') &&
          reg.byNameGet('cherry_leaves').drops.some((d) => d.name === 'cherry_sapling'),
      );
    }

    // C01：煤矿石 → 煤炭闭环（方块总数不变）
    const { reg } = make(1);
    ok(
      '煤矿石掉落煤炭（item:coal，1~2）',
      reg.byNameGet('coal_ore').drops.length === 1 &&
        reg.byNameGet('coal_ore').drops[0].name === 'item:coal' &&
        reg.byNameGet('coal_ore').drops[0].min === 1 &&
        reg.byNameGet('coal_ore').drops[0].max === 2,
    );
    ok(
      '方块总数 436（141 基线 + 内容植物扩充 11 + 铜 / 树种 5 + 砂岩家族 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29 + 热带风光 26 + 荒芜的大陆 25 + 沙漠与绿洲 10 + 草原生态 4 + 山地之王 8 + 遥远的地平线 4 + 铜矿工艺与青铜时代 18 + 农夫乐事 16 + 原版体验还原工程 9 + 绘画台 1 + 村民职业与工作站 6 + 动态海洋 12 + 基础体验还原 1 + 附魔台与铁砧 2 + 薄雪层 1 + 潮涌核心 1 + 信标 1 + 行星式内容更新 36 + 溶洞更新 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7）',
      reg.all().length === 436,
    );
    // 矿产扩充掉落闭环：银 / 锡粗矿、紫水晶宝石
    ok(
      '银 / 锡矿石掉粗矿、紫水晶掉宝石',
      reg.byNameGet('silver_ore').drops[0].name === 'item:raw_silver' &&
        reg.byNameGet('tin_ore').drops[0].name === 'item:raw_tin' &&
        reg.byNameGet('amethyst_ore').drops[0].name === 'item:amethyst',
    );

    // C02：三种新动物 + 按权重生成
    ok(
      '五种被动动物全部注册',
      ['pig', 'sheep', 'cow', 'chicken', 'rabbit'].every((id) => !!mobs.getType(id)),
    );
    ok(
      '新动物掉落名带 item: 前缀',
      ['cow', 'chicken', 'rabbit'].every((id) => mobs.getType(id).drops.every((d) => d.name.startsWith('item:'))),
    );

    // C02 回归：固化按权重确定性生成，防后续任务改 ANIMALS / pickPassiveType 后静默失守
    {
      const pickWorld = {
        registry: { get: (id) => ({ name: id === 1 ? 'grass' : 'air', liquid: false }) },
        getBlock: (_x, y) => (y === 40 ? 1 : 0),
        surfaceHeight: () => 40,
        isSolidAt: () => false,
      };
      const pickEvents = { on() {}, emit() {} };
      const player = new THREE.Vector3(0, 0, 0);
      const passive = ['pig', 'sheep', 'cow', 'chicken', 'rabbit'];

      // 走公开 trySpawnNear：草地桩保证每次都命中，抽完立即 despawn 以绕过 cap 但保留生成序号
      const naturalSequence = (seed, n) => {
        const m = new EntityManager(pickWorld, new THREE.Scene(), pickEvents, seed);
        const ids = [];
        for (let i = 0; i < n; i++) {
          m.trySpawnNear(player);
          const e = m.entities[m.entities.length - 1];
          ids.push(e ? e.type.id : null);
          if (e) m.despawn(e);
        }
        return ids;
      };

      const N = 200;
      const seqA = naturalSequence(424242, N);
      const seqB = naturalSequence(424242, N);
      ok(
        '同 seed + 同生成序号序列：加权抽取完全复现',
        seqA.length === N && JSON.stringify(seqA) === JSON.stringify(seqB),
      );
      const seen = new Set(seqA);
      ok(
        '加权抽取覆盖全部正权重被动动物且无未知 id',
        passive.every((id) => seen.has(id)) && seqA.every((id) => passive.includes(id)),
        [...seen].join(','),
      );

      // typeId 覆盖优先，且不消耗 spawnSerial：下一次自然抽取仍是该 seed 的首个结果
      const fresh = new EntityManager(pickWorld, new THREE.Scene(), pickEvents, 424242);
      fresh.trySpawnNear(player);
      const expectedFirst = fresh.entities[0].type.id;
      const overridden = new EntityManager(pickWorld, new THREE.Scene(), pickEvents, 424242);
      overridden.trySpawnNear(player, 'zombie');
      const overrideId = overridden.entities[0] ? overridden.entities[0].type.id : null;
      overridden.trySpawnNear(player);
      const afterOverrideId = overridden.entities[1] ? overridden.entities[1].type.id : null;
      ok(
        'typeId 覆盖优先且不消耗生成序号',
        overrideId === 'zombie' && afterOverrideId === expectedFirst,
        `${overrideId} -> ${afterOverrideId} (期望 ${expectedFirst})`,
      );
    }

    // C03：繁殖规则（纯函数）+ 喂食 / 求爱 / 幼崽 / 冷却 / 上限接线
    {
      const { isBreedFood, pickMate, canBreed } = await import('../src/entity/breeding');
      const { BREED: BREED_TUNING, POPULATION: POP_TUNING } = await import('../src/core/tuning');

      ok(
        '兔子吃蒲公英与所有花朵，不吃煤炭',
        isBreedFood('rabbit', 'dandelion') && isBreedFood('rabbit', 'poppy') && !isBreedFood('rabbit', 'item:coal'),
      );
      ok('牛吃小麦不吃种子', isBreedFood('cow', 'wheat') && !isBreedFood('cow', 'item:wheat_seeds'));

      const breedWorld = {
        registry: { get: (id) => ({ name: id === 1 ? 'grass' : 'air', liquid: false }) },
        getBlock: (_x, y) => (y === 40 ? 1 : 0),
        surfaceHeight: () => 40,
        isSolidAt: () => false,
      };
      const breedEvents = { on() {}, emit() {} };
      let heartBursts = 0;
      const particles = {
        burst: () => {
          heartBursts++;
        },
      };
      const ectx = (playing) => ({
        playing,
        daylight: 1,
        playerPos: new THREE.Vector3(0, 0, 0),
        playerDead: true,
        hurtPlayer: () => false,
      });
      const makeMobs = () => new EntityManager(breedWorld, new THREE.Scene(), breedEvents, 99, particles);

      // 纯函数：canBreed 要求双方求爱，pickMate 只在半径内按 id 升序选
      {
        const pm = makeMobs();
        const p1 = pm.spawn('sheep', 2.5, 41.05, 2.5);
        const p2 = pm.spawn('sheep', 3.5, 41.05, 2.5);
        pm.spawn('sheep', 8.5, 41.05, 2.5);
        pm.spawn('cow', 3.5, 41.05, 2.5);
        const beforeLove = !canBreed(p1, p2);
        p1.loveTimer = BREED_TUNING.loveDuration;
        const oneLoving = !canBreed(p1, p2);
        p2.loveTimer = BREED_TUNING.loveDuration;
        ok('canBreed 要求双方同类成体且都在求爱且冷却结束', beforeLove && oneLoving && canBreed(p1, p2));
        ok(
          'pickMate 只在半径内按 id 升序选求爱伙伴',
          pickMate(p1, pm.entities, BREED_TUNING.mateRadius) === p2 && pickMate(p1, pm.entities, 0.5) === null,
        );
        ok('异类不成对', !canBreed(p1, pm.entities[3]));
      }

      // 喂食 → 求爱 → 幼崽 → 冷却 → 成长
      {
        const m = makeMobs();
        const a = m.spawn('rabbit', 10.5, 41.05, 10.5);
        const b = m.spawn('rabbit', 12.5, 41.05, 10.5);
        ok('喂错食物不进入求爱', !m.feed(a, 'item:coal') && a.loveTimer === 0);
        ok(
          '喂食两种成体进入求爱窗口',
          m.feed(a, 'dandelion') &&
            m.feed(b, 'poppy') &&
            a.loveTimer === BREED_TUNING.loveDuration &&
            b.loveTimer === BREED_TUNING.loveDuration,
        );
        m.update(0.016, ectx(true));
        const baby = m.entities.find((e) => e.baby);
        ok('两只求爱成体生成幼崽', !!baby && m.entities.length === 3);
        ok(
          '双亲进入冷却且求爱结束',
          a.cooldown === BREED_TUNING.cooldown &&
            b.cooldown === BREED_TUNING.cooldown &&
            a.loveTimer === 0 &&
            b.loveTimer === 0,
        );
        ok('冷却中再喂静默拒绝', !m.feed(a, 'dandelion'));
        ok('求爱期发心形粒子', heartBursts >= 1);
        if (baby) {
          ok('幼崽初始缩放为 babyScale', Math.abs(baby.model.group.scale.x - BREED_TUNING.babyScale) < 0.02);
          baby.hurt(1);
          const hurtScale = baby.model.group.scale.x;
          // P4-B：受击表现改为姿态后仰 / 收缩，不再整体缩放；幼崽体型只由 age 决定
          ok(
            '受击不再整体缩放（姿态层表达，幼崽保持 babyScale）',
            Math.abs(hurtScale - BREED_TUNING.babyScale) < 0.02,
            `${hurtScale}`,
          );
          for (let i = 0; i < 20; i++) baby.update(0.1, breedWorld, ectx(true));
          ok(
            '闪光消退后幼崽缩放仍为 babyScale',
            Math.abs(baby.model.group.scale.x - BREED_TUNING.babyScale) < 0.02,
            `${baby.model.group.scale.x}`,
          );
          ok('幼崽不可繁殖', !canBreed(baby, a) && !m.feed(baby, 'dandelion'));
          const ageBefore = baby.age;
          const cool = a.cooldown;
          m.update(1, ectx(false));
          ok('非 playing 不推进繁殖计时', a.cooldown === cool && baby.age === ageBefore);
          baby.update(BREED_TUNING.growTime, breedWorld, ectx(true));
          ok('age 达 growTime 后成年', !baby.baby && baby.age >= BREED_TUNING.growTime);
          ok('成年后缩放回到 1', Math.abs(baby.model.group.scale.x - 1) < 0.02, `${baby.model.group.scale.x}`);
        }
      }

      // 全局 cap 满时拒绝繁殖（静默）
      {
        const full = makeMobs();
        while (full.entities.length < POP_TUNING.cap) full.spawn('pig', 5.5, 41.05, 5.5);
        const f1 = full.entities[0],
          f2 = full.entities[1];
        full.feed(f1, 'wheat');
        full.feed(f2, 'wheat');
        full.update(0.016, ectx(true));
        ok('全局 cap 满时拒绝繁殖', full.entities.length === POP_TUNING.cap);
      }
    }

    // 13) 植物特性逐株差异化：不允许「同参复读机」
    {
      const sig = (t) =>
        JSON.stringify([
          t.metabolism,
          t.bloom,
          t.growthCost,
          t.shareRadius,
          t.sharePower,
          t.harvest?.item ?? '',
          t.harvest?.count ?? 0,
          t.hub ?? false,
        ]);
      const FLOWERS = [
        'poppy',
        'dandelion',
        'bluebell',
        'allium',
        'azure_bluet',
        'oxeye_daisy',
        'cornflower',
        'lily_of_the_valley',
        'tulip_red',
        'tulip_orange',
        'tulip_white',
        'tulip_pink',
        'lilac',
        'rose_bush',
        'peony',
        'lavender',
        'buttercup',
        'forget_me_not',
        'marigold',
        'hyacinth',
        'orchid',
      ];
      const seen = new Map();
      const dup = [];
      for (const f of FLOWERS) {
        const s = sig(PLANT_TRAITS[f]);
        if (seen.has(s)) dup.push(`${seen.get(s)}=${f}`);
        seen.set(s, f);
      }
      ok('21 株花卉能量特性两两不同（无同参复读机）', dup.length === 0, dup.join(' '));
      ok(
        '草 / 树苗 / 蘑菇家族内部也逐株不同',
        [
          'tall_grass',
          'fern',
          'tall_fern',
          'beach_grass',
          'oak_sapling',
          'birch_sapling',
          'spruce_sapling',
          'red_mushroom',
          'brown_mushroom',
        ].every((n) => !!PLANT_TRAITS[n]) &&
          new Set(['tall_grass', 'fern', 'tall_fern', 'beach_grass'].map((n) => sig(PLANT_TRAITS[n]))).size === 4 &&
          new Set(['oak_sapling', 'birch_sapling', 'spruce_sapling'].map((n) => sig(PLANT_TRAITS[n]))).size === 3,
      );
      ok(
        '重点株特化：薰衣草/山鼠尾草是枢纽，野蒜采收大蒜，玫瑰丛采收玫瑰果',
        PLANT_TRAITS.lavender.hub === true &&
          PLANT_TRAITS.sage.hub === true &&
          PLANT_TRAITS.sage.shareRadius === 4 &&
          PLANT_TRAITS.wild_garlic.harvest?.item === 'item:garlic' &&
          PLANT_TRAITS.rose_bush.harvest?.item === 'item:rose_hips',
      );
    }

    // 14) 矿产扩充：新矿脉与晶洞在世界中自然生成、确定性、深度受控
    {
      const { reg, gen } = make(4242);
      const ids = Object.fromEntries(ORE_BLOCKS.map((n) => [n, reg.byNameGet(n).id]));
      const counts = Object.fromEntries(ORE_BLOCKS.map((n) => [n, 0]));
      for (let cx = -6; cx <= 6; cx++) {
        for (let cz = -6; cz <= 6; cz++) {
          const data = chunk(gen, cx, cz);
          for (let i = 0; i < data.length; i++) {
            for (const n of ORE_BLOCKS) if (data[i] === ids[n]) counts[n]++;
          }
        }
      }
      ok(
        '银 / 锡 / 紫水晶在世界中自然生成',
        ORE_BLOCKS.every((n) => counts[n] > 0),
        ORE_BLOCKS.map((n) => `${n}×${counts[n]}`).join(' '),
      );
      // 晶洞：紫水晶应成簇出现（单区块内 ≥6 格），而非零星散点
      const cellCounts = [];
      for (let cx = -6; cx <= 6; cx++) {
        for (let cz = -6; cz <= 6; cz++) {
          const data = chunk(gen, cx, cz);
          let n = 0;
          for (let i = 0; i < data.length; i++) if (data[i] === ids.amethyst_ore) n++;
          if (n > 0) cellCounts.push(n);
        }
      }
      ok(
        '紫水晶以晶洞形态成簇生成（含晶洞的区块 ≥6 格）',
        cellCounts.length > 0 && cellCounts.every((n) => n >= 6),
        `晶洞区块=${cellCounts.length} 最小=${cellCounts.length ? Math.min(...cellCounts) : 0}`,
      );
    }

    // 15) 花丘地形：抬升只在花之森林、公开高度与列信息一致、签名花保证
    {
      const { reg, gen } = make(777);
      const I = reg.byNameGet('bloom_cluster').id;
      let hill = null;
      const seen = new Set();
      for (let x = -192; x < 192 && !hill; x += 2) {
        for (let z = -192; z < 192; z += 2) {
          const b = gen.biomeAt(x, z);
          const lift = gen.surfaceHeight(x, z) - gen.height(x, z);
          seen.add(b);
          if (b === 'flower_forest' && lift > 0) {
            hill = { x, z, lift };
            break;
          }
        }
      }
      ok('找到带花丘的花之森林列', !!hill, hill ? JSON.stringify(hill) : 'none');

      if (hill) {
        ok('花丘抬升限制在 1..3', hill.lift >= 1 && hill.lift <= 3, `${hill.lift}`);
        ok('抬升后不超过 WORLD_HEIGHT-2', gen.surfaceHeight(hill.x, hill.z) <= H - 2);
        ok('公开高度与 columnInfo 一致', gen.columnInfo(hill.x, hill.z).height === gen.surfaceHeight(hill.x, hill.z));
        ok('气候群系不受花丘影响', gen.biomeAt(hill.x, hill.z) === 'flower_forest');
        const gen2 = make(777).gen;
        ok('花丘按世界坐标确定性', gen2.surfaceHeight(hill.x, hill.z) === gen.surfaceHeight(hill.x, hill.z));

        const cx = Math.floor(hill.x / CS);
        const cz = Math.floor(hill.z / CS);
        const data = chunk(gen, cx, cz);
        let bloomCount = 0;
        for (let i = 0; i < data.length; i++) if (data[i] === I) bloomCount++;
        ok('花丘所在的区块必有簇花', bloomCount > 0, `${bloomCount}`);
      }

      // 显式签名花分支的回归：lift==3 必种，必须检查花丘顶格本身。
      // 上面的区块级计数可能来自群系花圃 / 低权重植物，不能证明显式分支生效。
      let peak = null;
      for (let x = -192; x < 192 && !peak; x += 2) {
        for (let z = -192; z < 192; z += 2) {
          if (gen.biomeAt(x, z) !== 'flower_forest') continue;
          const h = gen.surfaceHeight(x, z);
          if (h - gen.height(x, z) >= 3) {
            peak = { x, z, h };
            break;
          }
        }
      }
      ok('找到抬升 3 格的花丘列', !!peak, peak ? JSON.stringify(peak) : 'none');
      if (peak) {
        const cx = Math.floor(peak.x / CS);
        const cz = Math.floor(peak.z / CS);
        const data = chunk(gen, cx, cz);
        const lx = peak.x - cx * CS;
        const lz = peak.z - cz * CS;
        const top = data[idx(lx, peak.h + 1, lz)];
        ok('抬升 3 格的花丘顶格显式种下簇花', top === I, `(${peak.x},${peak.h + 1},${peak.z}) id=${top}`);
      }

      const other = [...seen].find((b) => b !== 'flower_forest' && b !== 'ocean' && b !== 'beach');
      if (other) {
        // 任取一个非花之森林列：公开高度必须等于原始高度
        let found = false;
        for (let x = -192; x < 192 && !found; x += 4) {
          for (let z = -192; z < 192; z += 4) {
            if (gen.biomeAt(x, z) === other) {
              ok('非花之森林群系不抬升', gen.surfaceHeight(x, z) === gen.height(x, z));
              found = true;
              break;
            }
          }
        }
      }
      const genSrc = fs.readFileSync(path.join(__dirname, '../src/world/generator.ts'), 'utf8');
      ok('树干落点使用 groundAt', genSrc.includes('const baseY = groundAt(wx, wz) + 1'));
    }

    log(`\nPASS 地形体系回归：${passed} 组断言全部通过`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
    // 300s 不是性能守卫，只是防挂死的兜底（正常约 55s；满载 CI 上会成倍放大）。
    // vitest 默认 testTimeout 只有 5s，兜不住这个 225 区块 + 460 万次判定的用例，必须显式给。
  }, 300000);
});
