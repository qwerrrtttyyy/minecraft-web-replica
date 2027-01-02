/**
 * 溶洞更新（1.6.13）专项回归：方块段 / 喀斯特群系 / 溶洞生态与工艺闭环 / 洞穴生物 / 溶洞厅 / 溶洞水文。
 * 运行：npm run test:karst-update。全部为纯逻辑与确定性扫描，不需要 WebGL。
 */

import { describe, it } from 'vitest';

describe('karst-update', () => {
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
    const { FOOD_VALUES, CAVE_BAT, KARST_BEETLE, NEW_ITEMS } = await import('../src/core/tuning');
    const { EntityManager } = await import('../src/entity/entity');
    const { BehaviorTree } = await import('../src/ai/BehaviorTree');
    const { caveBatBehavior, karstBeetleBehavior } = await import('../src/ai/behaviors');
    const { buildStructure, KARST_CAVERN_PALETTE, STRUCTURE_BIOMES, STRUCTURE_KINDS } = await import(
      '../src/world/structures'
    );
    const { STRUCTURE_LOOT_KINDS, STRUCTURE_LOOT_POOLS, structureChestAnchor } = await import(
      '../src/world/structureLoot'
    );
    const { karstFlowAt, KARST_FLOW_PERIOD_DAYS } = await import('../src/world/karstflow');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name: string, cond: unknown, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`PASS  ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('溶洞更新回归（石灰岩 / 滴石 / 溶洞生态 / 暗河 / 溶洞厅）');

    // ---- 1. 方块段 426~457：末位追加、连续无空洞、关键属性 ----
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const KARST_BLOCKS = [
      // 溶洞石材（12）
      'limestone',
      'polished_limestone',
      'limestone_bricks',
      'chiseled_limestone',
      'limestone_pillar',
      'travertine',
      'polished_travertine',
      'travertine_bricks',
      'dripstone_block',
      'calcite',
      'calcite_bricks',
      'river_stone',
      // 溶洞矿脉与晶簇（4）
      'calcite_ore',
      'cave_crystal_block',
      'karst_crystal',
      'cave_moss_block',
      // 溶洞生态（8）
      'cave_moss',
      'cave_fern',
      'cave_mushroom',
      'mushroom_cap_block',
      'stalactite',
      'stalagmite',
      'drip_vine',
      'blind_reed',
      // 溶洞建材与光源（8）
      'cave_lantern',
      'glow_lamp',
      'dripstone_bricks',
      'chiseled_dripstone',
      'dripstone_pillar',
      'polished_river_stone',
      'river_stone_bricks',
      'cave_pearl_block',
    ];
    ok('溶洞更新 32 个方块全部注册', KARST_BLOCKS.length === 32 && KARST_BLOCKS.every((n) => !!reg.byNameGet(n)));
    ok(
      '方块段 426~457 连续无空洞（岩浆 458~465、流水 466~472、灌木丛与草丛 473~479，mod 起点顺延到 480）',
      KARST_BLOCKS.every((n, i) => reg.byNameGet(n)?.id === 426 + i),
      KARST_BLOCKS.map((n) => reg.byNameGet(n)?.id).join(','),
    );
    ok(
      '内置方块总数 436（382 + 溶洞 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7）',
      reg.all().length === 436,
      `${reg.all().length}`,
    );
    ok('内置最大 id 479', Math.max(...reg.all().map((d) => d.id)) === 479);
    ok('mod 分配器起点 480、容量 65056', MOD_BLOCK_ID_START === 480 && MOD_BLOCK_ID_CAPACITY === 65535 - 480 + 1);
    ok(
      '旧 id 锚点不漂移（石灰岩 426 / 行星式末位 425 / 潮涌核心 388）',
      reg.byNameGet('limestone')?.id === 426 &&
        reg.byNameGet('slag_pile')?.id === 425 &&
        reg.byNameGet('conduit')?.id === 388,
    );
    ok(
      '溶洞光源梯度：荧光灯 15 / 溶洞灯 14 / 晶簇 12 / 苔块 9 / 晶块 7 / 洞穴菇 6 / 溶洞苔 5 / 菇盖 4',
      reg.byNameGet('glow_lamp')?.lightEmission === 15 &&
        reg.byNameGet('cave_lantern')?.lightEmission === 14 &&
        reg.byNameGet('karst_crystal')?.lightEmission === 12 &&
        reg.byNameGet('cave_moss_block')?.lightEmission === 9 &&
        reg.byNameGet('cave_crystal_block')?.lightEmission === 7 &&
        reg.byNameGet('cave_mushroom')?.lightEmission === 6 &&
        reg.byNameGet('cave_moss')?.lightEmission === 5 &&
        reg.byNameGet('mushroom_cap_block')?.lightEmission === 4,
    );
    ok(
      '方解石矿石与溶洞晶块掉方解石碎片',
      reg.byNameGet('calcite_ore')?.drops[0]?.name === 'item:calcite_shard' &&
        reg.byNameGet('cave_crystal_block')?.drops[0]?.name === 'item:calcite_shard',
    );
    ok(
      '溶洞晶簇掉方解石碎片且概率掉溶洞珍珠（0.2）',
      reg.byNameGet('karst_crystal')?.drops[0]?.name === 'item:calcite_shard' &&
        reg.byNameGet('karst_crystal')?.drops.some((d) => d.name === 'item:cave_pearl' && d.chance === 0.2),
    );
    ok(
      '洞穴菇掉自身与发光菇',
      reg.byNameGet('cave_mushroom')?.drops.some((d) => d.name === 'self') === true &&
        reg.byNameGet('cave_mushroom')?.drops.some((d) => d.name === 'item:glowcap') === true,
    );
    ok(
      '盲苇为高株十字面植物',
      reg.byNameGet('blind_reed')?.shape === 'cross' && reg.byNameGet('blind_reed')?.crossHeight === 1,
    );
    ok(
      '钟乳石 / 石笋 / 滴藤 / 溶洞苔 / 洞穴蕨为十字面植物',
      ['stalactite', 'stalagmite', 'drip_vine', 'cave_moss', 'cave_fern'].every(
        (n) => reg.byNameGet(n)?.shape === 'cross',
      ),
    );
    ok(
      '钟乳石 / 滴藤为倒挂植物（hanging），石笋 / 溶洞苔 / 洞穴蕨为地生',
      reg.byNameGet('stalactite')?.hanging === true &&
        reg.byNameGet('drip_vine')?.hanging === true &&
        reg.byNameGet('stalagmite')?.hanging !== true &&
        reg.byNameGet('cave_moss')?.hanging !== true &&
        reg.byNameGet('cave_fern')?.hanging !== true,
    );
    ok(
      '溶洞石材实心方块纹理三面齐全',
      [
        'limestone',
        'polished_limestone',
        'limestone_bricks',
        'chiseled_limestone',
        'limestone_pillar',
        'travertine',
        'polished_travertine',
        'travertine_bricks',
        'dripstone_block',
        'calcite',
        'calcite_bricks',
        'river_stone',
        'cave_lantern',
        'glow_lamp',
        'dripstone_bricks',
        'chiseled_dripstone',
        'dripstone_pillar',
        'polished_river_stone',
        'river_stone_bricks',
        'cave_pearl_block',
      ].every((n) => {
        const t = reg.byNameGet(n)?.tiles;
        return t?.top === n && t?.bottom === n && t?.side === n;
      }),
    );
    ok(
      '溶洞方块均有对应图集纹理（无缺 tile）',
      KARST_BLOCKS.every((n) => {
        const t = reg.byNameGet(n)?.tiles;
        return !!t?.top && !!t?.bottom && !!t?.side;
      }),
    );

    // ---- 2. 两个喀斯特群系：配置齐全 + 固定 seed 实证 + 行星接缝一致 ----
    ok(
      'BIOME_PROFILES 覆盖 45 个群系（43 + 溶洞 2）',
      Object.keys(BIOME_PROFILES).length === 45,
      `${Object.keys(BIOME_PROFILES).length}`,
    );
    ok(
      '峰林石山：石灰岩地表 / 填充 + 钙华层理 + 溶洞晶簇 / 石笋 + 钙华浅斑',
      BIOME_PROFILES.karst_peak.surface === 'limestone' &&
        BIOME_PROFILES.karst_peak.filler === 'limestone' &&
        BIOME_PROFILES.karst_peak.strata?.includes('travertine') === true &&
        BIOME_PROFILES.karst_peak.plants.some((p) => p.name === 'karst_crystal') &&
        BIOME_PROFILES.karst_peak.plants.some((p) => p.name === 'stalagmite') &&
        BIOME_PROFILES.karst_peak.shallowPatch?.name === 'travertine',
    );
    ok(
      '溶洞泉谷：草地地表 + 石灰岩填充 + 橡树疏林 + 溶洞生态最密',
      BIOME_PROFILES.karst_spring.surface === 'grass' &&
        BIOME_PROFILES.karst_spring.filler === 'limestone' &&
        BIOME_PROFILES.karst_spring.trees?.some((t) => t.species === 'oak') === true &&
        BIOME_PROFILES.karst_spring.caveChance >= 0.4,
    );
    ok(
      '两群系均配置地下溶洞植物（溶洞苔 / 晶簇 / 石笋 / 晶块 / 苔块）',
      ['karst_peak', 'karst_spring'].every((b) => {
        const p = BIOME_PROFILES[b as keyof typeof BIOME_PROFILES];
        const names = (p.cavePlants ?? []).map((x) => x.name);
        return (
          p.caveChance > 0 &&
          [
            'cave_moss',
            'cave_fern',
            'cave_mushroom',
            'karst_crystal',
            'stalagmite',
            'cave_crystal_block',
            'cave_moss_block',
          ].every((n) => names.includes(n))
        );
      }),
    );
    ok(
      '两群系均配置洞顶悬挂植物（钟乳石 / 滴藤）',
      ['karst_peak', 'karst_spring'].every((b) => {
        const p = BIOME_PROFILES[b as keyof typeof BIOME_PROFILES];
        const names = (p.ceilingPlants ?? []).map((x) => x.name);
        return names.includes('stalactite') && names.includes('drip_vine');
      }),
    );
    ok(
      '喀斯特层理含滴石岩与暗河石（自然可采）',
      BIOME_PROFILES.karst_peak.strata?.includes('dripstone_block') === true &&
        BIOME_PROFILES.karst_spring.strata?.includes('dripstone_block') === true &&
        BIOME_PROFILES.karst_spring.strata?.includes('river_stone') === true,
    );
    ok(
      '溶洞泉谷洞穴植物含盲苇，两群系均含既有荧光洞穴植物',
      BIOME_PROFILES.karst_spring.cavePlants?.some((p) => p.name === 'blind_reed') === true &&
        BIOME_PROFILES.karst_peak.cavePlants?.some((p) => p.name === 'moonflower') === true &&
        BIOME_PROFILES.karst_spring.cavePlants?.some((p) => p.name === 'glow_moss') === true,
    );
    ok(
      'treeDensity 登记两群系（峰林疏植 / 泉谷疏林）',
      DEFAULT_TERRAIN.treeDensity.karst_peak === 0.05 && DEFAULT_TERRAIN.treeDensity.karst_spring === 0.12,
    );
    ok(
      '配置表引用的方块全部已注册（地表 / 填充 / 层理 / 植物 / 洞穴植物 / 浅斑）',
      ['karst_peak', 'karst_spring'].every((b) => {
        const p = BIOME_PROFILES[b as keyof typeof BIOME_PROFILES];
        return (
          !!reg.byNameGet(p.surface) &&
          !!reg.byNameGet(p.filler) &&
          (p.strata ?? []).every((s) => !!reg.byNameGet(s)) &&
          p.plants.every((pl) => !!reg.byNameGet(pl.name)) &&
          (p.cavePlants ?? []).every((pl) => !!reg.byNameGet(pl.name)) &&
          (p.shallowPatch ? !!reg.byNameGet(p.shallowPatch.name) : true)
        );
      }),
    );
    // 固定 seed 扫描实证：±2000 / 步长 8（与行星式同口径），两群系全部可达
    const gen = new DefaultGenerator(20270101, reg, {});
    const found: Record<string, [number, number]> = {};
    const NEED = ['karst_peak', 'karst_spring'];
    scan: for (let x = -2000; x <= 2000; x += 8) {
      for (let z = -2000; z <= 2000; z += 8) {
        const b = gen.biomeAt(x, z) as string;
        if (NEED.includes(b) && !found[b]) found[b] = [x, z];
        if (NEED.every((n) => found[n])) break scan;
      }
    }
    ok(
      '固定 seed ±2000 实证 2 群系可达',
      NEED.every((n) => !!found[n]),
      JSON.stringify(found),
    );
    // 行星接缝一致性：喀斯特改写哈希自带 wrapBlock，接缝两侧恒一致
    const pgen = new DefaultGenerator(20261206, reg, { planet: { type: 'planet', size: 13440 } });
    let seamOk = true;
    for (const z of [0, 3360, 7020, 13380]) {
      if (pgen.columnInfo(-1, z).biome !== pgen.columnInfo(13439, z).biome) seamOk = false;
      if (pgen.columnInfo(0, z).biome !== pgen.columnInfo(13440, z).biome) seamOk = false;
    }
    ok('行星接缝两侧群系恒一致（含溶洞改写）', seamOk);
    // 生成实证：固定 seed 在喀斯特群系附近 5×5 区块内确实产出岩层 / 矿脉 / 洞顶与地下植物
    {
      const { CHUNK_SIZE, WORLD_HEIGHT } = await import('../src/core/types');
      const seen = new Set<string>();
      for (const [tcx, tcz] of [
        [-125, 24],
        [-125, 35],
      ]) {
        for (let cx = tcx - 2; cx <= tcx + 2; cx++) {
          for (let cz = tcz - 2; cz <= tcz + 2; cz++) {
            const data = new Uint16Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
            gen.generateChunk(cx, cz, data);
            for (let i = 0; i < data.length; i++) {
              const id = data[i];
              if (id >= 426 && id <= 457) seen.add(reg.get(id).name);
            }
          }
        }
      }
      ok(
        '生成实证：喀斯特岩层 / 方解石矿脉 / 溶洞植物与洞顶悬挂植物自然产出',
        ['limestone', 'travertine', 'dripstone_block', 'river_stone', 'calcite_ore'].every((n) => seen.has(n)) &&
          ['cave_moss', 'cave_fern', 'stalactite', 'karst_crystal'].some((n) => seen.has(n)),
        [...seen].join(','),
      );
    }

    // ---- 3. 溶洞工艺闭环：熔炼 + 合成 + 物品 ----
    ok(
      '熔炼：石灰岩→方解石 / 钙华→磨制钙华 / 滴石岩→钙华',
      smeltOutputOf('limestone') === 'calcite' &&
        smeltOutputOf('travertine') === 'polished_travertine' &&
        smeltOutputOf('dripstone_block') === 'travertine',
    );
    ok(
      '石灰岩建材：磨制 2×2 → 砖 2×2 / 柱竖排；錾制 2 砖拆解',
      matchRecipe(['limestone', 'limestone', 'limestone', 'limestone'], 2)?.recipe.id === 'polished_limestone' &&
        matchRecipe(['polished_limestone', 'polished_limestone', 'polished_limestone', 'polished_limestone'], 2)?.recipe
          .id === 'limestone_bricks' &&
        matchRecipe(['polished_limestone', null, 'polished_limestone', null], 2)?.recipe.id === 'limestone_pillar' &&
        matchRecipe(['limestone_bricks', 'limestone_bricks'], 2)?.recipe.id === 'chiseled_limestone',
    );
    ok(
      '钙华建材：磨制 2×2 与钙华砖 2×2',
      matchRecipe(['travertine', 'travertine', 'travertine', 'travertine'], 2)?.recipe.id === 'polished_travertine' &&
        matchRecipe(['polished_travertine', 'polished_travertine', 'polished_travertine', 'polished_travertine'], 2)
          ?.recipe.id === 'travertine_bricks',
    );
    ok(
      '方解石 4 碎片无序合成 / 方解石砖 2×2',
      matchRecipe(['item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard'], 2)?.recipe
        .id === 'calcite' &&
        matchRecipe(['calcite', 'calcite', 'calcite', 'calcite'], 2)?.recipe.id === 'calcite_bricks',
    );
    ok(
      '滴石建材：滴石砖 / 錾制滴石 / 滴石柱',
      matchRecipe(['dripstone_block', 'dripstone_block', 'dripstone_block', 'dripstone_block'], 2)?.recipe.id ===
        'dripstone_bricks' &&
        matchRecipe(['dripstone_bricks', 'dripstone_bricks'], 2)?.recipe.id === 'chiseled_dripstone' &&
        matchRecipe(['dripstone_block', null, 'dripstone_block', null], 2)?.recipe.id === 'dripstone_pillar',
    );
    ok(
      '暗河石建材：磨制 2×2 与暗河石砖 2×2',
      matchRecipe(['river_stone', 'river_stone', 'river_stone', 'river_stone'], 2)?.recipe.id ===
        'polished_river_stone' &&
        matchRecipe(['polished_river_stone', 'polished_river_stone', 'polished_river_stone', 'polished_river_stone'], 2)
          ?.recipe.id === 'river_stone_bricks',
    );
    ok(
      '溶洞灯 = 蝙蝠翼 + 方解石碎片 + 溶洞苔块；荧光灯 = 碎片 + 珍珠 + 甲虫壳（无序）',
      matchRecipe(
        [
          null,
          'item:bat_wing',
          null,
          'item:calcite_shard',
          'cave_moss_block',
          'item:calcite_shard',
          null,
          'item:bat_wing',
          null,
        ],
        3,
      )?.recipe.id === 'cave_lantern' &&
        matchRecipe(['item:calcite_shard', 'item:cave_pearl', 'item:beetle_shell'], 3)?.recipe.id === 'glow_lamp',
    );
    ok(
      '溶洞苔块 / 菇盖块 / 溶洞晶块可合成（消耗溶洞苔 / 洞穴菇 / 方解石碎片 + 溶洞珍珠）',
      matchRecipe(['cave_moss', 'cave_moss', 'cave_moss', 'cave_moss'], 2)?.recipe.id === 'cave_moss_block' &&
        matchRecipe(['cave_mushroom', 'cave_mushroom', 'cave_mushroom', 'cave_mushroom'], 2)?.recipe.id ===
          'mushroom_cap_block' &&
        matchRecipe(
          ['item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard', 'item:calcite_shard', 'item:cave_pearl'],
          3,
        )?.recipe.id === 'cave_crystal_block',
    );
    ok(
      '溶洞珍珠块 4 珠合成 / 拆解 4 珠',
      matchRecipe(['item:cave_pearl', 'item:cave_pearl', 'item:cave_pearl', 'item:cave_pearl'], 2)?.recipe.id ===
        'cave_pearl_block' &&
        matchRecipe(['cave_pearl_block'], 1)?.result.material === 'item:cave_pearl' &&
        matchRecipe(['cave_pearl_block'], 1)?.result.count === 4,
    );
    ok(
      '配方无重复 id，且溶洞灯 / 溶洞晶块需 3×3 工作台',
      (() => {
        const ids = CRAFTING_RECIPES.map((r) => r.id);
        if (new Set(ids).size !== ids.length) return false;
        const lantern = CRAFTING_RECIPES.find((r) => r.id === 'cave_lantern');
        const crystal = CRAFTING_RECIPES.find((r) => r.id === 'cave_crystal_block');
        return !!lantern && !recipeFits(lantern, 2) && !!crystal && !recipeFits(crystal, 2);
      })(),
    );
    ok(
      '五个新物品已登记，发光菇可食且其余不可食',
      ['calcite_shard', 'cave_pearl', 'glowcap', 'bat_wing', 'beetle_shell'].every((n) => !!ITEMS[n]) &&
        NEW_ITEMS.glowcap?.food === FOOD_VALUES.glowcap.food &&
        FOOD_VALUES.glowcap.food === 2 &&
        !NEW_ITEMS.calcite_shard?.food &&
        !NEW_ITEMS.cave_pearl?.food &&
        !NEW_ITEMS.bat_wing?.food &&
        !NEW_ITEMS.beetle_shell?.food,
    );

    // ---- 4. 洞穴蝙蝠与溶洞甲虫：属性 / 模型 / 行为树 / 掉落 ----
    const events = { emit() {}, on() {} };
    const mobs = new EntityManager({}, new THREE.Scene(), events, 1);
    const bat = mobs.getType('cave_bat');
    const beetle = mobs.getType('karst_beetle');
    ok('洞穴蝙蝠 / 溶洞甲虫已注册', !!bat && !!beetle);
    ok(
      '洞穴蝙蝠夜行飞行（nightOnly 与 dayOnly 成对偶）',
      bat?.flying === true && bat?.nightOnly === true && bat?.hostile !== true,
    );
    ok(
      '溶洞甲虫敌对且数值来自调参表',
      beetle?.hostile === true &&
        beetle?.damage === KARST_BEETLE.damage &&
        beetle?.attackRange === KARST_BEETLE.attackRange &&
        beetle?.speed === KARST_BEETLE.speed &&
        beetle?.health === KARST_BEETLE.health,
    );
    ok('洞穴蝙蝠数值来自调参表', bat?.speed === CAVE_BAT.speed && bat?.health === CAVE_BAT.health);
    ok(
      '两者模型可构造（无 DOM 依赖）',
      [bat, beetle].every((t) => !!t?.build().group),
    );
    ok(
      '掉落：洞穴蝙蝠掉蝙蝠翼 / 溶洞甲虫掉甲虫壳',
      bat?.drops.some((d) => d.name === 'item:bat_wing') === true &&
        beetle?.drops.some((d) => d.name === 'item:beetle_shell') === true,
    );
    ok(
      '两棵行为树均可构造（schemaVersion 2）',
      (() => {
        try {
          BehaviorTree.fromJSON(caveBatBehavior);
          BehaviorTree.fromJSON(karstBeetleBehavior);
          return true;
        } catch {
          return false;
        }
      })(),
    );

    // ---- 5. 溶洞厅：种类 / 群系白名单 / 模板 / 战利品 ----
    ok('结构种类清单含溶洞厅', STRUCTURE_KINDS.includes('karst_cavern'));
    ok('溶洞厅只在两个喀斯特群系出现', STRUCTURE_BIOMES.karst_cavern?.join(',') === 'karst_peak,karst_spring');
    const shape = buildStructure('karst_cavern', KARST_CAVERN_PALETTE);
    const shapeBlocks = shape.blocks.map((b) => b.block);
    ok(
      '9×5×9 模板可构建且含溶洞灯 / 晶簇 / 石笋 / 滴石岩 / 石灰岩 / 暗河石',
      shape.width === 9 &&
        shape.height === 5 &&
        shape.depth === 9 &&
        shapeBlocks.includes('cave_lantern') &&
        shapeBlocks.includes('karst_crystal') &&
        shapeBlocks.includes('stalagmite') &&
        shapeBlocks.includes('dripstone_block') &&
        shapeBlocks.includes('limestone') &&
        shapeBlocks.includes('river_stone') &&
        shapeBlocks.includes('cave_crystal_block') &&
        shapeBlocks.includes('cave_moss_block') &&
        shapeBlocks.includes('mushroom_cap_block'),
    );
    ok(
      '溶洞厅模板方块全部已注册',
      shapeBlocks.every((n) => !!reg.byNameGet(n)),
    );
    ok(
      '溶洞厅战利品池专属且非空，含箱锚点',
      STRUCTURE_LOOT_KINDS.includes('karst_cavern') &&
        STRUCTURE_LOOT_POOLS.karst_cavern.length >= 5 &&
        !!structureChestAnchor('karst_cavern'),
    );
    ok(
      '溶洞厅池材料已注册且与其他池无重叠（探索区分度）',
      (() => {
        const mine = new Set(STRUCTURE_LOOT_POOLS.karst_cavern.map((e) => e.material));
        const others = STRUCTURE_LOOT_KINDS.filter((k) => k !== 'karst_cavern').flatMap(
          (k) => STRUCTURE_LOOT_POOLS[k]?.map((e) => e.material) ?? [],
        );
        return [...mine].every((m) => !!ITEMS[m]) && [...mine].every((m) => !others.includes(m));
      })(),
    );

    // ---- 6. 溶洞水文调度：滴水季 / 地下河水位（确定性、周期、包络）----
    ok(
      '溶洞水文周期 7 日、窗口恰为第 3~5 日',
      (() => {
        for (let d = 0; d < 7; d++) {
          const p = karstFlowAt(20270101, d);
          if (p.phase !== d) return false;
          if (p.active !== (d >= 3 && d <= 5)) return false;
        }
        return KARST_FLOW_PERIOD_DAYS === 7;
      })(),
    );
    ok(
      '确定性：同输入恒同输出（含负数天数取模）',
      (() => {
        const a = karstFlowAt(12345, 700);
        const b = karstFlowAt(12345, 700);
        // day=-2：(-2 % 7 + 7) % 7 = 5，恰为「上一周期」的窗口末日
        const neg = karstFlowAt(12345, -2);
        return JSON.stringify(a) === JSON.stringify(b) && neg.active && neg.phase === 5 && neg.intensity > 0;
      })(),
    );
    ok(
      '同轮滴水强度随包络起落（第 4 日峰值，比值 0.6 / 0.7）',
      (() => {
        for (let seed = 1; seed <= 40; seed++) {
          const s3 = karstFlowAt(seed, 3);
          const s4 = karstFlowAt(seed, 4);
          const s5 = karstFlowAt(seed, 5);
          if (Math.abs(s3.intensity / s4.intensity - 0.6) > 1e-9) return false;
          if (Math.abs(s5.intensity / s4.intensity - 0.7) > 1e-9) return false;
          if (s3.intensity >= s4.intensity || s5.intensity >= s4.intensity) return false;
        }
        return true;
      })(),
    );
    ok(
      '强度恒落在 (0, 1]，跨 400 日抽样稳定',
      (() => {
        for (let day = -400; day <= 400; day += 2) {
          const p = karstFlowAt(777, day);
          if (p.active && !(p.intensity > 0 && p.intensity <= 1)) return false;
          if (!p.active && p.intensity !== 0) return false;
        }
        return true;
      })(),
    );
    ok(
      '地下河水位：窗口内 0.35~1 且随强度单调，窗口外归零',
      (() => {
        for (let day = -60; day <= 60; day++) {
          const p = karstFlowAt(424242, day);
          if (!p.active) {
            if (p.riverLevel !== 0) return false;
            continue;
          }
          if (!(p.riverLevel >= 0.35 - 1e-9 && p.riverLevel <= 1 + 1e-9)) return false;
          if (Math.abs(p.riverLevel - (0.35 + p.intensity * 0.65)) > 1e-9) return false;
        }
        return true;
      })(),
    );
    ok(
      '不同种子 / 轮次性格系数非恒定（避免全部同值）',
      (() => {
        const values = new Set<string>();
        for (let seed = 1; seed <= 12; seed++) values.add(karstFlowAt(seed, 4).intensity.toFixed(6));
        return values.size > 1;
      })(),
    );

    log(`\n${passed} passed / 0 failed`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 240000);
});
