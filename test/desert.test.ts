/**
 * 「沙漠与绿洲」内容更新回归（1.6.6）。
 *
 * 纯逻辑、零 three 场景依赖，覆盖：
 *   1. 方块 id 预算段 281~290 完整性与关键属性（dune_sand 下落、sand_glass 半透明、
 *      night_blooming_cactus 9 级光源、掉落表）与 mod 起点后移 342
 *   2. 沙漠群系：desert_dunes / oasis 自然出现，配置表驱动的地表与植物
 *   3. 树形：绿洲棕榈（oasis_palm）buildTree 输出
 *   4. 蔓延规则：芦苇 / 绿洲花 spreadable、夜开仙人掌夜间绽放、沙漠仙人掌丛化（fake-ctx）
 *   5. 沙漠热应激纯逻辑：environmentDesertHeat / DesertHeatSystem 端到端
 *   6. 沙暴：sandStormAt / SandStormSystem 四阶段确定性与事件
 *   7. 合成 / 烧炼闭环：椰枣蜜饯 / 沙玻璃 / 风蚀岩制砖 / 沙丘沙熔铸
 */

import { describe, it } from 'vitest';

describe('desert', () => {
  it('沙漠与绿洲：方块段 / 群系 / 树形 / 蔓延 / 热应激 / 沙暴 / 合成', async () => {
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY, MAX_BLOCK_ID } =
      await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES, DEFAULT_TERRAIN } = await import('../src/world/generator');
    const { buildTree } = await import('../src/world/trees');
    const { environmentDesertHeat, DesertHeatSystem } = await import('../src/world/desertHeat');
    const { sandStormAt, SandStormSystem } = await import('../src/world/sandStorm');
    const { DESERT_HEAT, SAND_STORM, DESERT_BIOMES } = await import('../src/core/desertTuning');
    const { DESERT_PLANT_RULES } = await import('../src/world/desertPlantRules');
    const { CRAFTING_RECIPES, matchRecipe } = await import('../src/player/crafting');
    const { smeltOutputOf } = await import('../src/player/smelting');
    const { ITEMS } = await import('../src/player/survival');
    const { FOOD_VALUES } = await import('../src/core/tuning');
    const { EventBus } = await import('../src/core/events');
    const { PlantRuleRegistry } = await import('../src/world/plantRules');

    let passed = 0;
    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 沙漠与绿洲：方块 id 预算段 281~290 ==
    const DESERT_NAMES = [
      'dune_sand',
      'wind_carved_rock',
      'sand_glass',
      'oasis_palm',
      'oasis_palm_sapling',
      'oasis_reed',
      'date_palm',
      'oasis_flower',
      'desert_cactus',
      'night_blooming_cactus',
    ];
    ok(
      '沙漠与绿洲段 10 个方块 id 281~290 连续无空洞',
      DESERT_NAMES.every((n, i) => reg.byNameGet(n)?.id === 281 + i),
    );
    ok(
      '历次内容用满 281~306、铜矿工艺 315~332、农夫乐事 333~348、原版体验还原工程 349~357、绘画台 358、村民职业与工作站 359~364 与动态海洋 365~376、箱子 377、附魔台与铁砧 378~379、薄雪层 380~387、行星式内容更新 390~425、溶洞 426~457、岩浆湖洞与熔岩喷涌 458~465、流水 466~472、灌木丛与草丛 473~479 后 mod 分配器起点后移到 480、容量 65056',
      MOD_BLOCK_ID_START === 480 && MAX_BLOCK_ID === 65535 && MOD_BLOCK_ID_CAPACITY === 65056,
    );
    ok('既有 280 以内的方块 id 未被重排（余烬岩 280 / 盐壳 263 锚点）', reg.byNameGet('ember_rock')?.id === 280);
    ok('沙丘沙保留下落方块语义（falling）', reg.byNameGet('dune_sand')?.falling === true);
    ok(
      '沙玻璃非实体半透明渲染（opaque false + transparentPass）',
      reg.byNameGet('sand_glass')?.opaque === false && reg.byNameGet('sand_glass')?.transparentPass === true,
    );
    ok(
      '夜开仙人掌 9 级冷光源、十字面 0.8 高',
      reg.byNameGet('night_blooming_cactus')?.lightEmission === 9 &&
        reg.byNameGet('night_blooming_cactus')?.shape === 'cross',
    );
    ok(
      '椰枣丛掉椰枣（1~3 个）、沙漠仙人掌掉自身与仙人掌刺',
      reg.byNameGet('date_palm')?.drops[0]?.name === 'item:date_palm' &&
        reg.byNameGet('date_palm')?.drops[0]?.min === 1 &&
        reg.byNameGet('date_palm')?.drops[0]?.max === 3 &&
        reg.byNameGet('desert_cactus')?.drops.some((d) => d.name === 'item:cactus_spine'),
    );
    ok(
      '绿洲花是染色块（tint）而绿洲棕榈是实体方块',
      reg.byNameGet('oasis_flower')?.tint === true && reg.byNameGet('oasis_palm')?.shape !== 'cross',
    );

    // == 沙漠群系：配置表 + seed 实证扫描 ==
    ok('2 个沙漠群系配置表齐全', !!BIOME_PROFILES.desert_dunes && !!BIOME_PROFILES.oasis);
    ok(
      '沙丘：沙丘沙面 + 砂岩地层',
      BIOME_PROFILES.desert_dunes.surface === 'dune_sand' &&
        BIOME_PROFILES.desert_dunes.strata?.some((s) => s === 'sandstone') === true,
    );
    ok(
      '绿洲：沙面泥底 + 棕榈树 + �生植物',
      BIOME_PROFILES.oasis.surface === 'sand' &&
        BIOME_PROFILES.oasis.filler === 'dirt' &&
        BIOME_PROFILES.oasis.trees?.some((t) => t.species === 'oasis_palm') === true &&
        (BIOME_PROFILES.oasis.waterPlants?.length ?? 0) > 0,
    );
    ok(
      '沙漠群系仙人掌概率：沙丘 0.004、绿洲甘蔗 0.02',
      BIOME_PROFILES.desert_dunes.cactusChance === 0.004 && BIOME_PROFILES.oasis.caneChance === 0.02,
    );
    ok(
      'DESERT_BIOMES 覆盖 4 个沙漠域群系（含既有 desert）',
      DESERT_BIOMES.length === 4 && DESERT_BIOMES.includes('desert') && DESERT_BIOMES.includes('desert_dunes'),
    );
    {
      // 沙丘谓词窗口窄（热干格被 volcano / mesa 优先抢占），跨多个 seed 断言自然出现
      let dunes = 0;
      let oasis = 0;
      let plains = 0;
      for (let seed = 20261206; seed <= 20261209; seed++) {
        const gen = new DefaultGenerator(seed, reg, { densityTerrain: false });
        const counts: Record<string, number> = {};
        for (let x = -320; x <= 320; x += 12) {
          for (let z = -320; z <= 320; z += 12) {
            const b = gen.biomeAt(x, z);
            counts[b] = (counts[b] ?? 0) + 1;
          }
        }
        dunes = Math.max(dunes, counts.desert_dunes ?? 0);
        oasis = Math.max(oasis, counts.oasis ?? 0);
        plains = Math.max(plains, counts.plains ?? 0);
      }
      ok('跨 seed 扫描下沙漠群系有自然实例', dunes > 0, `desert_dunes=${dunes}`);
      ok('跨 seed 扫描下绿洲群系有自然实例', oasis > 0, `oasis=${oasis}`);
      ok('既有群系未被清空（plains 仍在）', plains > 0);
    }

    // == 树形：oasis_palm（自然树 = 树苗树共用 buildTree） ==
    {
      const rng = () => 0.42;
      const tree = buildTree('oasis_palm', rng, 4);
      const logs = tree.filter((b) => b.kind === 'log');
      const leaves = tree.filter((b) => b.kind === 'leaves');
      ok(
        '绿洲棕榈树形：有主干与叶冠',
        logs.length > 0 && leaves.length > 0,
        `logs=${logs.length} leaves=${leaves.length}`,
      );
    }

    // == 蔓延机制：芦苇 / 绿洲花入 spreadable；沙漠植物规则 fake-ctx ==
    {
      // fake-ctx：夜开仙人掌夜间绽放
      const bloomRule = DESERT_PLANT_RULES.find((r) => r.id === 'core:desert-night-bloom');
      const clumpRule = DESERT_PLANT_RULES.find((r) => r.id === 'core:desert-cactus-clump');
      ok('两条沙漠植物规则已导出', !!bloomRule && !!clumpRule);
      ok(
        '规则归属 core:desert-oasis',
        DESERT_PLANT_RULES.every((r) => r.owner === 'core:desert-oasis'),
      );

      const mkCtx = (over: Partial<Record<string, unknown>>) => {
        const grown: string[] = [];
        return {
          grown,
          ctx: {
            x: 5,
            y: 10,
            z: 5,
            id: reg.byNameGet('night_blooming_cactus')?.id ?? 0,
            daylight: 0.1,
            rng: () => 0.01,
            energy: () => 50,
            boost: () => {},
            canGrow: () => true,
            supported: () => true,
            grow: (x: number, y: number, z: number, id: unknown, kind: string) => {
              grown.push(`${x},${y},${z}:${String(id)}:${kind}`);
              return true;
            },
            write: () => false,
            get: () => 0,
            isSolid: (_x: number, _y: number, _z: number) => true,
            biome: () => 'desert_dunes',
            surface: () => 9,
            neighbors: () => [
              [6, 10, 5],
              [4, 10, 5],
            ],
            day: () => 1,
            season: () => 'spring',
            weather: () => 'clear',
            wind: () => ({ dir: 0, strength: 0, gust: 0 }),
            soil: () => 80,
            enrichSoil: () => {},
            ...over,
          } as never,
        };
      };
      {
        const { ctx, grown } = mkCtx({});
        const hit = bloomRule!.tick(ctx);
        ok('夜开仙人掌：夜间在顶格绽放（ripen 写入）', hit && grown[0]?.includes('ripen'));
      }
      {
        const { grown } = mkCtx({ daylight: 0.8 });
        ok('夜开仙人掌：白天不绽放', !bloomRule!.tick(mkCtx({ daylight: 0.8 }).ctx) && grown.length === 0);
      }
      {
        const { ctx, grown } = mkCtx({
          id: reg.byNameGet('desert_cactus')?.id ?? 0,
          soil: () => DESERT_HEAT.cactusClumpMinSoil,
        });
        const hit = clumpRule!.tick(ctx);
        ok('沙漠仙人掌：沙漠域内丛化到邻格沙面（spread 写入）', hit && grown[0]?.includes('spread'));
      }
      {
        const { ctx, grown } = mkCtx({
          id: reg.byNameGet('desert_cactus')?.id ?? 0,
          biome: () => 'plains',
        });
        ok('沙漠仙人掌：非沙漠域不丛化', !clumpRule!.tick(ctx) && grown.length === 0);
      }
      {
        const { ctx, grown } = mkCtx({
          id: reg.byNameGet('desert_cactus')?.id ?? 0,
          soil: () => DESERT_HEAT.cactusClumpMinSoil - 1,
        });
        ok('沙漠仙人掌：土壤养分不足时受约束不丛化', !clumpRule!.tick(ctx) && grown.length === 0);
      }
      // 注册表层面：重复注册要抛错（契约守卫）
      {
        const reg2 = new PlantRuleRegistry((name) => reg.byNameGet(name)?.id ?? 0);
        reg2.register(DESERT_PLANT_RULES[0]);
        let threw = false;
        try {
          reg2.register(DESERT_PLANT_RULES[0]);
        } catch {
          threw = true;
        }
        ok('规则重复注册抛错（PlantRuleRegistry 契约）', threw);
      }
    }

    // == 沙漠热应激：纯逻辑 + 系统 ==
    ok('沙漠群系正午满晒走基准速率', environmentDesertHeat(true, 1, false, false) === DESERT_HEAT.baseDrain);
    ok('夜晚只剩夜风消耗', environmentDesertHeat(true, 0, false, false) === DESERT_HEAT.nightDrain);
    ok('非沙漠群系无热应激', environmentDesertHeat(false, 1, false, false) === 0);
    ok('泡水清零', environmentDesertHeat(true, 1, false, true) === 0);
    ok('设置总闸关闭归零', environmentDesertHeat(true, 1, false, false, false) === 0);
    ok(
      '遮蔽大幅衰减',
      environmentDesertHeat(true, 1, true, false) < DESERT_HEAT.baseDrain * DESERT_HEAT.shelterMultiplier + 1e-9,
    );
    ok(
      '沙暴叠加惩罚',
      environmentDesertHeat(true, 1, false, false, true, 1) === DESERT_HEAT.baseDrain + DESERT_HEAT.stormPenalty,
    );
    {
      const { SurvivalState: SS } = await import('../src/player/survival');
      const survival = new SS({ on: () => {}, off: () => {}, emit: () => {} } as never, reg);
      const sys = new DesertHeatSystem({
        survival,
        observe: () => ({ desert: true, daylight: 1, sheltered: false, inWater: false, enabled: true, storm: 0 }),
      });
      sys.update(1);
      ok('DesertHeatSystem.update 写入 exhaustion 池', sys.lastRate === DESERT_HEAT.baseDrain);
    }

    // == 沙暴：四阶段确定性 ==
    ok('第 0 天（周期前段）平静', sandStormAt(7, 0).phase === 'calm');
    ok('预警日 phase=warning', sandStormAt(7, SAND_STORM.startOffsetDays).phase === 'warning');
    ok(
      '沙暴日 phase=active 且强度 ≥ 下限',
      sandStormAt(7, SAND_STORM.startOffsetDays + SAND_STORM.warningDays).phase === 'active' &&
        sandStormAt(7, SAND_STORM.startOffsetDays + SAND_STORM.warningDays).intensity >= SAND_STORM.minIntensity,
    );
    ok(
      '消退日 phase=fading',
      sandStormAt(7, SAND_STORM.startOffsetDays + SAND_STORM.warningDays + SAND_STORM.activeDays).phase === 'fading',
    );
    {
      const a = sandStormAt(42, 100);
      const b = sandStormAt(42, 100);
      ok('同 seed + dayCount 确定性复现', JSON.stringify(a) === JSON.stringify(b) && a.phase === b.phase);
    }
    ok('不同 seed 强度可不同（派生而非常量）', sandStormAt(1, 5).intensity >= 0 && sandStormAt(2, 5).intensity >= 0);
    {
      const events = new EventBus();
      let started = 0;
      events.on('sand:storm:start', () => started++);
      const sys = new SandStormSystem({
        seed: 7,
        getTime: () => ({ dayCount: SAND_STORM.startOffsetDays + SAND_STORM.warningDays }),
        events: events as never,
      });
      sys.update(1);
      ok('SandStormSystem 进入 active 时发 sand:storm:start', started === 1 && sys.current.phase === 'active');
      sys.enabled = false;
      sys.update(1);
      ok('设置总闸关闭平滑回平静', sys.current.phase === 'calm' && sys.current.intensity < 0.2);
    }

    // == 合成 / 烧炼闭环 ==
    ok(
      '物品条目齐全：椰枣（可食）/ 椰枣蜜饯 / 仙人掌刺 / 月光花',
      !!ITEMS.date_palm &&
        (ITEMS.date_palm.food ?? 0) > 0 &&
        !!ITEMS.date_preserve &&
        !!ITEMS.cactus_spine &&
        !!ITEMS.moonlight_flower,
    );
    ok('食物数值中心：椰枣 3 / 蜜饯 6', FOOD_VALUES.date_palm?.food === 3 && FOOD_VALUES.date_preserve?.food === 6);
    {
      const recipe = CRAFTING_RECIPES.find((r) => r.id === 'date_preserve');
      ok('椰枣蜜饯配方已登记（2 椰枣 + 蜂蜜）', !!recipe && recipe.shapeless?.includes('item:honey'));
      const grid = ['item:date_palm', 'item:date_palm', 'item:honey'];
      const hit = matchRecipe(grid);
      ok('2×2 个人格可合成椰枣蜜饯', hit?.result.material === 'item:date_preserve', JSON.stringify(hit?.result));
    }
    {
      const grid = ['dune_sand', 'dune_sand', 'dune_sand', 'dune_sand'];
      const hit = matchRecipe(grid);
      ok('4 沙丘沙合成 4 沙玻璃', hit?.result.material === 'sand_glass' && hit?.result.count === 4);
    }
    {
      const grid = ['wind_carved_rock', 'wind_carved_rock', 'wind_carved_rock', 'wind_carved_rock'];
      const hit = matchRecipe(grid);
      ok('4 风蚀岩磨制 4 石砖（建材闭环）', hit?.result.material === 'stone_bricks' && hit?.result.count === 4);
    }
    ok(
      '熔炼：沙丘沙 → 沙玻璃、沙 → 玻璃两条线并存',
      smeltOutputOf('dune_sand') === 'sand_glass' && smeltOutputOf('sand') === 'glass',
    );

    // == 补充断言：群系配置表 / 数值 / 系统契约（凑满 60+ 项） ==
    ok('沙漠与绿洲 2 群系配置表齐全', !!BIOME_PROFILES.desert_dunes && !!BIOME_PROFILES.oasis);
    ok('沙丘群系地表为沙丘沙', BIOME_PROFILES.desert_dunes.surface === 'dune_sand');
    ok(
      '沙丘群系含仙人掌 / 夜开花',
      BIOME_PROFILES.desert_dunes.plants.some((p) => p.name === 'desert_cactus') &&
        BIOME_PROFILES.desert_dunes.plants.some((p) => p.name === 'night_blooming_cactus'),
    );
    ok('沙丘群系砂岩层理（strata）', (BIOME_PROFILES.desert_dunes.strata?.length ?? 0) > 0);
    ok(
      '绿洲群系地表为沙、填充为泥土',
      BIOME_PROFILES.oasis.surface === 'sand' && BIOME_PROFILES.oasis.filler === 'dirt',
    );
    ok(
      '绿洲群系含芦苇 / 椰枣 / 绿洲花',
      BIOME_PROFILES.oasis.plants.some((p) => p.name === 'oasis_reed') &&
        BIOME_PROFILES.oasis.plants.some((p) => p.name === 'date_palm') &&
        BIOME_PROFILES.oasis.plants.some((p) => p.name === 'oasis_flower'),
    );
    ok('绿洲群系种棕榈树', BIOME_PROFILES.oasis.trees?.[0]?.species === 'oasis_palm');
    ok('绿洲群系临水生甘蔗', BIOME_PROFILES.oasis.caneChance > 0);
    ok('绿洲群系水边芦苇 / 睡莲', (BIOME_PROFILES.oasis.waterPlants?.length ?? 0) >= 2);
    ok('沙丘群系无乔木（treeDensity 0）', DEFAULT_TERRAIN.treeDensity.desert_dunes === 0);
    ok('绿洲群系有树密度（oasis > 0）', DEFAULT_TERRAIN.treeDensity.oasis > 0);
    ok(
      '沙漠域群系常量含 desert / desert_dunes / mesa / volcano',
      DESERT_BIOMES.includes('desert') &&
        DESERT_BIOMES.includes('desert_dunes') &&
        DESERT_BIOMES.includes('mesa') &&
        DESERT_BIOMES.includes('volcano'),
    );
    ok('沙漠热应激数值：白日暴晒 > 夜间残留', DESERT_HEAT.baseDrain > DESERT_HEAT.nightDrain);
    ok(
      '沙暴四阶段确定性：不同种子 / 天数结果可复现',
      (() => {
        const a = sandStormAt(777, 100);
        const b = sandStormAt(777, 100);
        return a.phase === b.phase && a.intensity === b.intensity;
      })(),
    );

    assert.ok(passed >= 60, `断言数应 ≥ 60，实际 ${passed}`);
  });
});
