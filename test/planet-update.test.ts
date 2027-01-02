/**
 * 行星式内容更新（1.6.12）专项回归：方块段 / 星象群系 / 星铁工艺闭环 / 生物 / 星辉遗迹 / 天象调度。
 * 运行：npm run test:planet-update。全部为纯逻辑与确定性扫描，不需要 WebGL。
 */

import { describe, it } from 'vitest';

describe('planet-update', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');

    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY } = await import(
      '../src/world/blocks'
    );
    const { BIOME_PROFILES, DEFAULT_TERRAIN } = await import('../src/world/terrainTypes');
    const { DefaultGenerator } = await import('../src/world/generator');
    const { CRAFTING_RECIPES, matchRecipe, recipeFits } = await import('../src/player/crafting');
    const { smeltOutputOf } = await import('../src/player/smelting');
    const { ITEMS } = await import('../src/player/survival');
    const { EQUIPMENT } = await import('../src/player/equipment');
    const { FOOD_VALUES, METEOR_WISP, NEW_ITEMS } = await import('../src/core/tuning');
    const { EntityManager } = await import('../src/entity/entity');
    const { BehaviorTree } = await import('../src/ai/BehaviorTree');
    const { meteorWispBehavior, starMothBehavior } = await import('../src/ai/behaviors');
    const { buildStructure, STARLIGHT_RUIN_PALETTE, STRUCTURE_BIOMES, STRUCTURE_KINDS } = await import(
      '../src/world/structures'
    );
    const { STRUCTURE_LOOT_KINDS, STRUCTURE_LOOT_POOLS } = await import('../src/world/structureLoot');
    const { auroraIntensityAt, meteorShowerAt, STARFALL_PERIOD_DAYS } = await import('../src/world/starfall');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name: string, cond: unknown, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`PASS  ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('行星式内容更新回归（陨星 / 星辉 / 极光 / 星礁 / 天象）');

    // ---- 1. 方块段 390~425：末位追加、连续无空洞、关键属性 ----
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const PLANET_BLOCKS = [
      // 陨星链（8）
      'meteor_slag',
      'meteorite_rock',
      'meteorite_iron_ore',
      'meteorite_bricks',
      'chiseled_meteorite',
      'star_iron_block',
      'crater_glass',
      'meteorite_pillar',
      // 天象工艺（5）
      'starry_sand',
      'star_glass',
      'star_lamp',
      'aurora_lantern',
      'astronomy_table',
      // 极光冻原（7）
      'permafrost',
      'aurora_ice',
      'aurora_moss',
      'frost_lichen',
      'aurora_crystal',
      'polar_fern',
      'ice_shards',
      // 星辉草甸（8）
      'glow_grass',
      'starwort',
      'moon_daisy',
      'starberry_bush',
      'star_crystal',
      'moonlit_stone',
      'polished_moonlit',
      'moonlit_bricks',
      // 星辉礁（4）
      'star_coral',
      'star_coral_fan',
      'glow_anemone',
      'star_pearl_block',
      // 通用星辉建材（4）
      'aurora_tile',
      'starstone_bricks',
      'chiseled_starstone',
      'slag_pile',
    ];
    ok(
      '行星式内容更新 36 个方块全部注册',
      PLANET_BLOCKS.every((n) => !!reg.byNameGet(n)),
    );
    ok(
      '方块段 390~425 连续无空洞（溶洞段 426~457、岩浆段 458~465、流水 466~472、灌木丛与草丛 473~479，mod 起点顺延到 480）',
      PLANET_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 390 + i),
      PLANET_BLOCKS.map((n) => reg.byNameGet(n)?.id).join(','),
    );
    ok(
      '内置方块总数 436（344 + 潮涌核心 / 信标 2 + 行星式 36 + 溶洞 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7）',
      reg.all().length === 436,
      `${reg.all().length}`,
    );
    ok('内置最大 id 479', Math.max(...reg.all().map((d) => d.id)) === 479);
    ok('mod 分配器起点 480、容量 65056', MOD_BLOCK_ID_START === 480 && MOD_BLOCK_ID_CAPACITY === 65535 - 480 + 1);
    ok(
      '旧 id 锚点不漂移（薄雪层 380 / 箱子 377）',
      reg.byNameGet('snow_layer')?.id === 380 && reg.byNameGet('chest')?.id === 377,
    );
    ok(
      '星灯 / 极光灯为最高档光源（15 / 14）',
      reg.byNameGet('star_lamp')?.lightEmission === 15 && reg.byNameGet('aurora_lantern')?.lightEmission === 14,
    );
    ok(
      '晶簇与冰晶光源：极光晶簇 11 / 星辉晶簇 10 / 冰晶丛 7 / 荧光海葵 6 / 极光冰 6 / 星璃 4 / 极光苔 4 / 陨击玻璃 3 / 荧光草 2',
      reg.byNameGet('aurora_crystal')?.lightEmission === 11 &&
        reg.byNameGet('star_crystal')?.lightEmission === 10 &&
        reg.byNameGet('ice_shards')?.lightEmission === 7 &&
        reg.byNameGet('glow_anemone')?.lightEmission === 6 &&
        reg.byNameGet('aurora_ice')?.lightEmission === 6 &&
        reg.byNameGet('star_glass')?.lightEmission === 4 &&
        reg.byNameGet('aurora_moss')?.lightEmission === 4 &&
        reg.byNameGet('crater_glass')?.lightEmission === 3 &&
        reg.byNameGet('glow_grass')?.lightEmission === 2,
    );
    ok('星砂保留下落方块语义', reg.byNameGet('starry_sand')?.falling === true);
    ok(
      '星璃为透光玻璃语义（透明、可透过、破坏无掉落）',
      reg.byNameGet('star_glass')?.opaque === false &&
        reg.byNameGet('star_glass')?.transparentPass === true &&
        reg.byNameGet('star_glass')?.drops.length === 0,
    );
    ok(
      '陨击玻璃同为透明玻璃语义',
      reg.byNameGet('crater_glass')?.opaque === false && reg.byNameGet('crater_glass')?.transparentPass === true,
    );
    ok('陨铁矿石掉落粗星铁', reg.byNameGet('meteorite_iron_ore')?.drops[0]?.name === 'item:raw_star_iron');
    ok(
      '星莓丛掉星莓、星辉晶簇掉星尘、极光晶簇掉极光碎片、荧光海葵概率掉星珠',
      reg.byNameGet('starberry_bush')?.drops.some((d) => d.name === 'item:starberry') &&
        reg.byNameGet('star_crystal')?.drops[0]?.name === 'item:star_dust' &&
        reg.byNameGet('aurora_crystal')?.drops[0]?.name === 'item:aurora_shard' &&
        reg.byNameGet('glow_anemone')?.drops[0]?.name === 'item:star_pearl' &&
        reg.byNameGet('glow_anemone')?.drops[0]?.chance === 0.35,
    );
    ok(
      '水生植物标志：星辉珊瑚扇 / 荧光海葵',
      reg.byNameGet('star_coral_fan')?.waterPlant === true && reg.byNameGet('glow_anemone')?.waterPlant === true,
    );
    ok(
      '观星台三面纹理齐全（顶 / 底 / 侧）',
      (() => {
        const t = reg.byNameGet('astronomy_table')?.tiles;
        return (
          t?.top === 'astronomy_table_top' && t?.bottom === 'astronomy_table_side' && t?.side === 'astronomy_table_side'
        );
      })(),
    );
    ok(
      '陨星家族实心方块纹理三面齐全',
      [
        'meteor_slag',
        'meteorite_rock',
        'meteorite_bricks',
        'star_iron_block',
        'moonlit_stone',
        'starstone_bricks',
      ].every((n) => {
        const t = reg.byNameGet(n)?.tiles;
        return t?.top === n && t?.bottom === n && t?.side === n;
      }),
    );

    // ---- 2. 四个星象群系：配置齐全 + 固定 seed 实证 + 行星接缝一致 ----
    ok(
      'BIOME_PROFILES 覆盖 45 个群系（39 + 行星式 4 + 溶洞 2）',
      Object.keys(BIOME_PROFILES).length === 45,
      `${Object.keys(BIOME_PROFILES).length}`,
    );
    ok(
      '极光冻原：永冻土地表 + 云杉 + 极光冰浅斑',
      BIOME_PROFILES.aurora_tundra.surface === 'permafrost' &&
        BIOME_PROFILES.aurora_tundra.filler === 'permafrost' &&
        BIOME_PROFILES.aurora_tundra.trees?.some((t) => t.species === 'spruce') === true &&
        BIOME_PROFILES.aurora_tundra.shallowPatch?.name === 'aurora_ice',
    );
    ok(
      '星辉草甸：草地 + 白桦 + 月华石浅斑 + 星莓丛 / 星辉晶簇装饰',
      BIOME_PROFILES.starlit_meadow.surface === 'grass' &&
        BIOME_PROFILES.starlit_meadow.trees?.some((t) => t.species === 'birch') === true &&
        BIOME_PROFILES.starlit_meadow.shallowPatch?.name === 'moonlit_stone' &&
        BIOME_PROFILES.starlit_meadow.plants.some((p) => p.name === 'starberry_bush') &&
        BIOME_PROFILES.starlit_meadow.plants.some((p) => p.name === 'star_crystal'),
    );
    ok(
      '陨星荒原：陨渣地表 + 陨星岩层理 + 矿石 / 陨击玻璃散落',
      BIOME_PROFILES.meteor_wastes.surface === 'meteor_slag' &&
        BIOME_PROFILES.meteor_wastes.filler === 'meteorite_rock' &&
        BIOME_PROFILES.meteor_wastes.strata?.includes('meteorite_rock') === true &&
        BIOME_PROFILES.meteor_wastes.plants.some((p) => p.name === 'meteorite_iron_ore') &&
        BIOME_PROFILES.meteor_wastes.plants.some((p) => p.name === 'crater_glass'),
    );
    ok(
      '星辉礁：珊瑚扇 / 海葵水生植物 + 星辉珊瑚小簇 + 星珠浅斑',
      BIOME_PROFILES.star_reef.waterPlants?.some((p) => p.name === 'star_coral_fan') === true &&
        BIOME_PROFILES.star_reef.waterPlants?.some((p) => p.name === 'glow_anemone') === true &&
        BIOME_PROFILES.star_reef.coralPatch?.blocks.includes('star_coral') === true &&
        BIOME_PROFILES.star_reef.shallowPatch?.name === 'star_pearl_block',
    );
    ok(
      'treeDensity 登记四群系（冻原疏植 / 草甸白桦 / 荒原与礁盘无乔木）',
      DEFAULT_TERRAIN.treeDensity.aurora_tundra === 0.06 &&
        DEFAULT_TERRAIN.treeDensity.starlit_meadow === 0.1 &&
        DEFAULT_TERRAIN.treeDensity.meteor_wastes === 0 &&
        DEFAULT_TERRAIN.treeDensity.star_reef === 0,
    );
    // 固定 seed 扫描实证：±2000 / 步长 8（与深邃之海同口径），四群系全部可达
    const gen = new DefaultGenerator(20270101, reg, {});
    const found: Record<string, [number, number]> = {};
    const NEED = ['aurora_tundra', 'starlit_meadow', 'meteor_wastes', 'star_reef'];
    scan: for (let x = -2000; x <= 2000; x += 8) {
      for (let z = -2000; z <= 2000; z += 8) {
        const b = gen.biomeAt(x, z) as string;
        if (NEED.includes(b) && !found[b]) found[b] = [x, z];
        if (NEED.every((n) => found[n])) break scan;
      }
    }
    ok(
      '固定 seed ±2000 实证 4 群系可达',
      NEED.every((n) => !!found[n]),
      JSON.stringify(found),
    );
    // 行星接缝一致性：星象改写哈希自带 wrapBlock，接缝两侧恒一致
    const pgen = new DefaultGenerator(20261206, reg, { planet: { type: 'planet', size: 13440 } });
    let seamOk = true;
    for (const z of [0, 3360, 7020, 13380]) {
      if (pgen.columnInfo(-1, z).biome !== pgen.columnInfo(13439, z).biome) seamOk = false;
      if (pgen.columnInfo(0, z).biome !== pgen.columnInfo(13440, z).biome) seamOk = false;
    }
    ok('行星接缝两侧群系恒一致（含星象改写）', seamOk);

    // ---- 3. 星铁工艺闭环：熔炼 + 合成 + 物品 + 星铁工具档 ----
    ok(
      '熔炼：粗星铁→星铁锭 / 星砂→星璃 / 陨渣→陨击玻璃',
      smeltOutputOf('raw_star_iron') === 'star_ingot' &&
        smeltOutputOf('starry_sand') === 'star_glass' &&
        smeltOutputOf('meteor_slag') === 'crater_glass',
    );
    ok(
      '陨星砖 4 岩 2×2 可做；陨星柱 2 岩竖排；錾制陨星岩 2 砖拆解',
      matchRecipe(['meteorite_rock', 'meteorite_rock', 'meteorite_rock', 'meteorite_rock'], 2)?.recipe.id ===
        'meteorite_bricks' &&
        matchRecipe(['meteorite_rock', null, 'meteorite_rock', null], 2)?.recipe.id === 'meteorite_pillar' &&
        matchRecipe(['meteorite_bricks', 'meteorite_bricks'], 2)?.recipe.id === 'chiseled_meteorite',
    );
    const ironGrid = [
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
      'item:star_ingot',
    ];
    const ironBlock = CRAFTING_RECIPES.find((r) => r.id === 'star_iron_block');
    ok(
      '星铁块 9 锭 3×3 且放不进 2×2，可拆解 9 锭',
      matchRecipe(ironGrid, 3)?.recipe.id === 'star_iron_block' &&
        !!ironBlock &&
        !recipeFits(ironBlock, 2) &&
        matchRecipe(['star_iron_block'], 1)?.result.material === 'item:star_ingot' &&
        matchRecipe(['star_iron_block'], 1)?.result.count === 9,
    );
    ok(
      '星灯 = 4 星尘环绕星璃；极光灯 = 极光碎片 + 玻璃 + 火把（无序）',
      matchRecipe(
        [null, 'item:star_dust', null, 'item:star_dust', 'star_glass', 'item:star_dust', null, 'item:star_dust', null],
        3,
      )?.recipe.id === 'star_lamp' &&
        matchRecipe(['item:aurora_shard', 'glass', 'torch'], 1)?.recipe.id === 'aurora_lantern',
    );
    ok(
      '观星台 = 6 陨星砖 + 星璃 + 星尘 3×3',
      matchRecipe(
        [
          'meteorite_bricks',
          'meteorite_bricks',
          'meteorite_bricks',
          'meteorite_bricks',
          'star_glass',
          'item:star_dust',
          'meteorite_bricks',
          'meteorite_bricks',
          'meteorite_bricks',
        ],
        3,
      )?.recipe.id === 'astronomy_table',
    );
    ok(
      '建材闭环：极光晶砖 4 碎片 / 星辉石砖 4 石 + 星尘 / 錾制星辉石 / 磨制月华石 / 月华砖 / 熔渣堆',
      matchRecipe(['item:aurora_shard', 'item:aurora_shard', 'item:aurora_shard', 'item:aurora_shard'], 2)?.recipe
        .id === 'aurora_tile' &&
        matchRecipe(['stone', 'stone', 'stone', 'stone', 'item:star_dust'], 3)?.recipe.id === 'starstone_bricks' &&
        matchRecipe(['starstone_bricks', 'starstone_bricks'], 2)?.recipe.id === 'chiseled_starstone' &&
        matchRecipe(['moonlit_stone', 'moonlit_stone', 'moonlit_stone', 'moonlit_stone'], 2)?.recipe.id ===
          'polished_moonlit' &&
        matchRecipe(['polished_moonlit', 'polished_moonlit', 'polished_moonlit', 'polished_moonlit'], 2)?.recipe.id ===
          'moonlit_bricks' &&
        matchRecipe(['meteor_slag', 'meteor_slag'], 2)?.recipe.id === 'slag_pile',
    );
    ok(
      '星珠块 4 珠合成 / 拆解 4 珠',
      matchRecipe(['item:star_pearl', 'item:star_pearl', 'item:star_pearl', 'item:star_pearl'], 2)?.recipe.id ===
        'star_pearl_block' &&
        matchRecipe(['star_pearl_block'], 1)?.result.material === 'item:star_pearl' &&
        matchRecipe(['star_pearl_block'], 1)?.result.count === 4,
    );
    ok(
      '六个新物品已登记，星莓可食且其余不可食',
      ['raw_star_iron', 'star_ingot', 'star_dust', 'aurora_shard', 'starberry', 'star_pearl'].every(
        (n) => !!ITEMS[n],
      ) &&
        NEW_ITEMS.starberry?.food === FOOD_VALUES.starberry.food &&
        FOOD_VALUES.starberry.food === 2 &&
        !NEW_ITEMS.star_ingot?.food &&
        !NEW_ITEMS.star_dust?.food &&
        !NEW_ITEMS.aurora_shard?.food &&
        !NEW_ITEMS.star_pearl?.food,
    );
    ok(
      '星铁工具档：镐挖掘 9 / 剑攻击 8 / 耐久 1750（当前最高档）',
      EQUIPMENT.star_pickaxe?.miningSpeed === 9 &&
        EQUIPMENT.star_sword?.attack === 8 &&
        EQUIPMENT.star_pickaxe?.durability === 1750 &&
        !!EQUIPMENT.star_axe &&
        !!EQUIPMENT.star_shovel,
    );

    // ---- 4. 星蛾与陨星浮灵：属性 / 模型 / 行为树 / 掉落 ----
    const events = { emit() {}, on() {} };
    const mobs = new EntityManager({}, new THREE.Scene(), events, 1);
    const moth = mobs.getType('star_moth');
    const wisp = mobs.getType('meteor_wisp');
    ok('星蛾 / 陨星浮灵已注册', !!moth && !!wisp);
    ok(
      '星蛾夜行飞行（nightOnly 与 dayOnly 成对偶）',
      moth?.flying === true && moth?.nightOnly === true && moth?.hostile !== true,
    );
    ok(
      '陨星浮灵敌对且数值来自调参表',
      wisp?.hostile === true &&
        wisp?.damage === METEOR_WISP.damage &&
        wisp?.attackRange === METEOR_WISP.attackRange &&
        wisp?.speed === METEOR_WISP.speed,
    );
    ok(
      '两者模型可构造（无 DOM 依赖）',
      [moth, wisp].every((t) => !!t?.build().group),
    );
    ok(
      '掉落：星蛾掉星尘 / 浮灵掉粗星铁',
      moth?.drops.some((d) => d.name === 'item:star_dust') === true &&
        wisp?.drops.some((d) => d.name === 'item:raw_star_iron') === true,
    );
    ok(
      '两棵行为树均可构造（schemaVersion 2）',
      (() => {
        try {
          BehaviorTree.fromJSON(starMothBehavior);
          BehaviorTree.fromJSON(meteorWispBehavior);
          return true;
        } catch {
          return false;
        }
      })(),
    );

    // ---- 5. 星辉遗迹：种类 / 群系白名单 / 模板 / 战利品 ----
    ok('结构种类清单含星辉遗迹', STRUCTURE_KINDS.includes('starlight_ruin'));
    ok(
      '星辉遗迹只在三个星象群系出现',
      STRUCTURE_BIOMES.starlight_ruin?.join(',') === 'starlit_meadow,aurora_tundra,meteor_wastes',
    );
    const shape = buildStructure('starlight_ruin', STARLIGHT_RUIN_PALETTE);
    const shapeBlocks = shape.blocks.map((b) => b.block);
    ok(
      '7×7 模板可构建且含观星台 / 星灯 / 陨星柱 / 陨星砖',
      shape.width === 7 &&
        shape.depth === 7 &&
        shapeBlocks.includes('astronomy_table') &&
        shapeBlocks.includes('star_lamp') &&
        shapeBlocks.includes('meteorite_pillar') &&
        shapeBlocks.includes('meteorite_bricks'),
    );
    ok(
      '战利品池专属且非空',
      STRUCTURE_LOOT_KINDS.includes('starlight_ruin') && STRUCTURE_LOOT_POOLS.starlight_ruin.length >= 5,
    );
    ok(
      '星辉遗迹池材料已注册且与其他池无重叠（探索区分度）',
      (() => {
        const mine = new Set(STRUCTURE_LOOT_POOLS.starlight_ruin.map((e) => e.material));
        const others = STRUCTURE_LOOT_KINDS.filter((k) => k !== 'starlight_ruin').flatMap(
          (k) => STRUCTURE_LOOT_POOLS[k]?.map((e) => e.material) ?? [],
        );
        return [...mine].every((m) => !!ITEMS[m]) && [...mine].every((m) => !others.includes(m));
      })(),
    );

    // ---- 6. 天象调度：流星雨 / 极光（确定性、周期、包络、纬度门控）----
    ok(
      '流星雨周期 9 日、窗口恰为第 6~8 日',
      (() => {
        for (let d = 0; d < 9; d++) {
          const p = meteorShowerAt(20270101, d);
          if (p.phase !== d) return false;
          if (p.active !== (d >= 6 && d <= 8)) return false;
        }
        return STARFALL_PERIOD_DAYS === 9;
      })(),
    );
    ok(
      '确定性：同输入恒同输出（含负数天数取模）',
      (() => {
        const a = meteorShowerAt(12345, 700);
        const b = meteorShowerAt(12345, 700);
        // day=-2：(-2 % 9 + 9) % 9 = 7，恰为「上一周期」的峰值日（包络 1）
        const neg = meteorShowerAt(12345, -2);
        return JSON.stringify(a) === JSON.stringify(b) && neg.active && neg.phase === 7 && neg.intensity > 0;
      })(),
    );
    ok(
      '同场流星雨强度随包络起落（第 7 日峰值，比值 0.55 / 0.75）',
      (() => {
        for (let seed = 1; seed <= 40; seed++) {
          const s6 = meteorShowerAt(seed, 6);
          const s7 = meteorShowerAt(seed, 7);
          const s8 = meteorShowerAt(seed, 8);
          if (Math.abs(s6.intensity / s7.intensity - 0.55) > 1e-9) return false;
          if (Math.abs(s8.intensity / s7.intensity - 0.75) > 1e-9) return false;
          if (s6.intensity >= s7.intensity || s8.intensity >= s7.intensity) return false;
        }
        return true;
      })(),
    );
    ok(
      '强度恒落在 (0, 1]，跨 400 日抽样稳定',
      (() => {
        for (let day = -400; day <= 400; day += 2) {
          const p = meteorShowerAt(777, day);
          if (p.active && !(p.intensity > 0 && p.intensity <= 1)) return false;
          if (!p.active && p.intensity !== 0) return false;
        }
        return true;
      })(),
    );
    ok(
      '极光：无限世界恒 0 / 纬度 0.62 起现 0.9 满强度 / 夜色系数乘算 / 高纬单调',
      auroraIntensityAt(null, 1) === 0 &&
        auroraIntensityAt(0, 1) === 0 &&
        auroraIntensityAt(0.62, 1) === 0 &&
        auroraIntensityAt(0.9, 1) === 1 &&
        auroraIntensityAt(1, 1) === 1 &&
        auroraIntensityAt(1, 0) === 0 &&
        auroraIntensityAt(1, 0.5) === 0.5 &&
        auroraIntensityAt(0.8, 1) > auroraIntensityAt(0.7, 1),
    );

    log(`\n${passed} passed / 0 failed`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 240000);
});
