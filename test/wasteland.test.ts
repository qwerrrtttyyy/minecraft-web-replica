/**
 * 「荒芜的大陆」内容更新回归（1.6.5）。
 *
 * 纯逻辑、零 three 场景依赖（EntityManager 侧仅构造类型与模型），覆盖：
 *   1. 方块 id 预算段 256~280 完整性与关键属性（鬼火火把 / 鬼火灯笼 / 余烬岩光源、下落灰沙、枯叶掉落）
 *   2. 荒芜群系：wasteland / dead_forest / salt_flat 自然出现，配置表驱动的地表与枯木
 *   3. 树形：枯木短扭曲主干 + 残枝 + 稀疏枯叶（自然树 = 树苗树共用 buildTree）
 *   4. 干燥应激纯逻辑：environmentAridity / AriditySystem 端到端（exhaustion → 饱和度）
 *   5. 沙尘暴：dustStormAt / DustStormSystem 四阶段确定性与事件
 *   6. 实体与结构：秃鹫 / 蝎子行为树、荒芜配色板、荒芜遗迹模板
 *   7. 合成 / 烧炼闭环：枯木板 / 盐块 / 鬼火火把 / 材料组 / 枯木烧炭
 */

import { describe, it } from 'vitest';

describe('wasteland', () => {
  it('荒芜的大陆：方块段 / 群系 / 树形 / 干燥 / 沙尘暴 / 结构 / 合成', async () => {
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY, MAX_BLOCK_ID } =
      await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES } = await import('../src/world/generator');
    const { buildTree } = await import('../src/world/trees');
    const { environmentAridity, AriditySystem } = await import('../src/world/aridity');
    const { dustStormAt, DustStormSystem } = await import('../src/world/dustStorm');
    const { ARIDITY, DUST_STORM, VULTURE, SCORPION } = await import('../src/core/tuning');
    const { vultureBehavior, scorpionBehavior, parrotBehavior, crabBehavior } = await import('../src/ai/behaviors');
    const { STRUCTURE_PALETTES, WASTELAND_RUIN_PALETTE, buildStructure, STRUCTURE_BLOCK_NAMES } = await import(
      '../src/world/structures'
    );
    const { CRAFTING_RECIPES, matchRecipe, CRAFTING_GROUPS } = await import('../src/player/crafting');
    const { smeltOutputOf, FUEL_UNITS } = await import('../src/player/smelting');
    const { SurvivalState, ITEMS } = await import('../src/player/survival');
    const { NEW_ITEMS } = await import('../src/core/tuning');
    const { EntityManager } = await import('../src/entity/entity');
    const { EventBus } = await import('../src/core/events');

    let passed = 0;
    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 荒芜的大陆：方块 id 预算段 256~280 ==
    const WASTELAND_NAMES = [
      'cracked_dirt',
      'withered_soil',
      'barren_clay',
      'coarse_stone',
      'dust_sand',
      'ash_layer',
      'charred_soil',
      'salt_crust',
      'salt_block',
      'bone_shard',
      'dead_log',
      'dead_planks',
      'dead_leaves',
      'dead_branch',
      'dead_sapling',
      'ruin_bricks',
      'ruin_mossy',
      'ancient_idol',
      'dead_grass',
      'dry_shrub',
      'wither_rose',
      'pale_lily',
      'wisp_torch',
      'wisp_lantern',
      'ember_rock',
    ];
    ok(
      '荒芜的大陆段 25 个方块 id 256~280 连续无空洞',
      WASTELAND_NAMES.every((n, i) => reg.byNameGet(n)?.id === 256 + i),
    );
    ok(
      '历次内容用满 256~306、铜矿工艺 315~332、农夫乐事 333~348、原版体验还原工程 349~357、绘画台 358、村民职业与工作站 359~364、动态海洋 365~376、箱子 377、附魔台与铁砧 378~379、薄雪层 380~387、潮涌核心 388、信标 389、行星式 390~425、溶洞 426~457、岩浆 458~465、流水 466~472、灌木丛与草丛 473~479 后 mod 分配器起点后移到 480、容量 65056',
      MOD_BLOCK_ID_START === 480 && MAX_BLOCK_ID === 65535 && MOD_BLOCK_ID_CAPACITY === 65056,
    );
    ok(
      '鬼火火把十字面 12 级光源、鬼火灯笼 14 级、余烬岩 5 级（荒芜冷光体系）',
      reg.byNameGet('wisp_torch')?.shape === 'cross' &&
        reg.byNameGet('wisp_torch')?.lightEmission === 12 &&
        reg.byNameGet('wisp_lantern')?.lightEmission === 14 &&
        reg.byNameGet('ember_rock')?.lightEmission === 5,
    );
    ok('灰沙保留下落方块语义（falling）', reg.byNameGet('dust_sand')?.falling === true);
    ok(
      '盐壳掉盐粒、骨片掉骨粉、枯败土掉泥土（资源循环入口）',
      reg.byNameGet('salt_crust')?.drops[0]?.name === 'item:salt' &&
        reg.byNameGet('bone_shard')?.drops[0]?.name === 'item:bone_meal' &&
        reg.byNameGet('withered_soil')?.drops[0]?.name === 'dirt',
    );
    ok(
      '枯叶掉枯枝 / 枯木苗（枯木自我繁殖闭环）',
      reg.byNameGet('dead_leaves')?.drops.some((d) => d.name === 'dead_branch') &&
        reg.byNameGet('dead_leaves')?.drops.some((d) => d.name === 'dead_sapling'),
    );
    ok(
      '干裂土 / 焦土掉荒黏土（表层退化材料）',
      reg.byNameGet('cracked_dirt')?.drops[0]?.name === 'barren_clay' &&
        reg.byNameGet('charred_soil')?.drops[0]?.name === 'barren_clay',
    );
    ok('枯草掉小麦种子（荒芜的种子来源）', reg.byNameGet('dead_grass')?.drops[0]?.name === 'item:wheat_seeds');

    // == 荒芜群系：配置表 + seed 实证扫描 ==
    ok(
      '3 个荒芜群系配置表齐全',
      !!BIOME_PROFILES.wasteland && !!BIOME_PROFILES.dead_forest && !!BIOME_PROFILES.salt_flat,
    );
    ok(
      '荒原：干裂土面 + 荒黏土填充 + 龟裂地层 + 灰沙风蚀贴面',
      BIOME_PROFILES.wasteland.surface === 'cracked_dirt' &&
        BIOME_PROFILES.wasteland.filler === 'barren_clay' &&
        BIOME_PROFILES.wasteland.strata?.some((s) => s === 'coarse_stone') === true &&
        BIOME_PROFILES.wasteland.shallowPatch?.name === 'dust_sand',
    );
    ok(
      '枯木林：枯败土面 + 枯木残株 + 断枝散布',
      BIOME_PROFILES.dead_forest.surface === 'withered_soil' &&
        BIOME_PROFILES.dead_forest.trees?.some((t) => t.species === 'dead') &&
        BIOME_PROFILES.dead_forest.plants.some((p) => p.name === 'dead_branch'),
    );
    ok(
      '盐碱滩：盐壳面 + 寸草不生 + 无树',
      BIOME_PROFILES.salt_flat.surface === 'salt_crust' &&
        BIOME_PROFILES.salt_flat.plants.length === 0 &&
        BIOME_PROFILES.salt_flat.trees === undefined,
    );
    {
      const gen = new DefaultGenerator(20261206, reg, { densityTerrain: false });
      const counts: Record<string, number> = {};
      for (let x = -480; x <= 480; x += 6) {
        for (let z = -480; z <= 480; z += 6) {
          const b = gen.biomeAt(x, z);
          counts[b] = (counts[b] ?? 0) + 1;
        }
      }
      ok(
        '固定 seed 下 3 个荒芜群系都有自然实例',
        (counts.wasteland ?? 0) > 0 && (counts.dead_forest ?? 0) > 0 && (counts.salt_flat ?? 0) > 0,
        `wasteland=${counts.wasteland ?? 0} dead_forest=${counts.dead_forest ?? 0} salt_flat=${counts.salt_flat ?? 0}`,
      );
      // 抢占台账：旧群系坐标零扰动——三条荒芜谓词都只从 plains 兜底域取格
      ok(
        '既有群系未被清空（plains / forest / desert 仍在）',
        (counts.plains ?? 0) > 0 && (counts.forest ?? 0) > 0 && (counts.desert ?? 0) > 0,
      );
    }

    // == 树形：dead（自然树 = 树苗树共用 buildTree） ==
    {
      const rng = () => 0.42;
      const dead = buildTree('dead', rng, 4);
      const deadLogs = dead.filter((b) => b.kind === 'log');
      const deadLeaves = dead.filter((b) => b.kind === 'leaves');
      // 主干 4 + 中段折位 1 + 残枝 3（branchCount = 2 + 1）
      ok('枯木：主干 + 中段折位 + 斜出残枝', deadLogs.length === 8, `${deadLogs.length}`);
      ok('枯木：残枝稀疏，枯叶远少于健康树种', deadLeaves.length > 0 && deadLeaves.length <= 6, `${deadLeaves.length}`);
      ok(
        '枯木：残枝不离主干基部（|dx| ≤ 3）',
        deadLogs.every((b) => Math.abs(b.dx) <= 3),
      );
      // 中段折位：同一高度出现两根错位原木（干身显扭曲）
      const byDy = new Map<number, Set<number>>();
      for (const b of deadLogs) {
        if (!byDy.has(b.dy)) byDy.set(b.dy, new Set());
        byDy.get(b.dy)?.add(b.dx);
      }
      ok(
        '枯木：中段折位一格（干身错位显扭曲）',
        [...byDy.entries()].some(([, dxs]) => dxs.size === 2),
      );
      ok(
        '枯木：枯叶只挂在枝端与顶端（dy ≥ trunk-1）',
        deadLeaves.every((b) => b.dy >= 3),
      );
    }

    // == 干燥应激纯逻辑 ==
    ok('非荒芜列无干燥消耗', environmentAridity(false, 1, false, false) === 0);
    ok('「天气与季节」关闭后无干燥消耗', environmentAridity(true, 1, false, false, false) === 0);
    ok('荒芜列正午满暴晒有干燥消耗', environmentAridity(true, 1, false, false) > 0);
    ok('荒芜列夜晚消耗降到夜风档', environmentAridity(true, 0, false, false) === ARIDITY.nightDrain);
    ok('树荫下干燥消耗大幅衰减', environmentAridity(true, 1, true, false) < environmentAridity(true, 1, false, false));
    ok('泡水清零干燥消耗', environmentAridity(true, 1, false, true) === 0);
    ok(
      '沙尘暴叠加额外消耗',
      environmentAridity(true, 1, false, false, true, 1) > environmentAridity(true, 1, false, false, true, 0),
    );
    {
      // 端到端：AriditySystem 把消耗写进 exhaustion 池，tick 结算后扣饱和度
      const events = new EventBus();
      const survival = new SurvivalState(events, reg, undefined);
      survival.mode = 'survival';
      const aridity = new AriditySystem({
        survival,
        observe: () => ({ arid: true, daylight: 1, sheltered: false, inWater: false, enabled: true, storm: 1 }),
      });
      const satBefore = survival.saturation;
      // 沙尘暴满强度正午：0.13/s × 200s = 26 点 exhaustion → 6 点饱和度
      aridity.update(200);
      survival.tick(0.01, { moving: false, sprinting: false, mining: false, underwater: false });
      ok(
        '干燥应激走 exhaustion 池扣饱和度',
        survival.saturation === satBefore - 6,
        `${satBefore} → ${survival.saturation}`,
      );
      ok('AriditySystem 暴露实时消耗率（诊断口径）', aridity.lastRate > 0);
      // 关闭总闸后消耗归零
      const idle = new AriditySystem({
        survival,
        observe: () => ({ arid: true, daylight: 1, sheltered: false, inWater: false, enabled: false, storm: 1 }),
      });
      idle.update(100);
      ok('总闸关闭后无干燥消耗', idle.lastRate === 0);
    }

    // == 沙尘暴纯逻辑 ==
    {
      const a = dustStormAt(4321, 10);
      const b = dustStormAt(4321, 10);
      const c = dustStormAt(4321, 11);
      ok('沙尘暴快照由 seed + 游戏日确定性复现', a.phase === b.phase && a.intensity === b.intensity);
      ok('不同游戏日轮次推进', a.day === 10 && c.day === 11);
      ok('沙尘暴周期四阶段齐备', ['calm', 'warning', 'active', 'fading'].includes(a.phase));
      const firstDay = dustStormAt(4321, DUST_STORM.startOffsetDays + DUST_STORM.warningDays / 2);
      ok('预警期强度线性爬升', firstDay.phase === 'warning' && firstDay.intensity > 0 && firstDay.intensity < 0.55);
      const activeDay = dustStormAt(
        4321,
        DUST_STORM.startOffsetDays + DUST_STORM.warningDays + DUST_STORM.activeDays / 2,
      );
      ok('活动期强度不低于下限', activeDay.phase === 'active' && activeDay.intensity >= DUST_STORM.minIntensity);
      const early = dustStormAt(4321, 0);
      ok('周期开始前为平静', early.phase === 'calm' && early.intensity === 0);
    }
    {
      const events = new EventBus();
      const storm = new DustStormSystem({ seed: 7, getTime: () => ({ dayCount: 0 }), events });
      storm.forced = 'active';
      storm.update(10); // 大 dt 让指数逼近饱和到目标强度（帧率无关）
      ok(
        'DustStormSystem 强制钩子生效（强度达下限）',
        storm.current.phase === 'active' && storm.current.intensity >= DUST_STORM.minIntensity,
      );
      storm.enabled = false;
      storm.forced = null;
      storm.update(50);
      ok('设置总闸关闭后平滑回平静', storm.current.phase === 'calm' && storm.current.intensity === 0);
    }
    {
      // 阶段切换事件：预警 → 活动各发一次
      const seen: string[] = [];
      const events = new EventBus() as unknown as {
        on(type: string, fn: (payload: unknown) => void): void;
      };
      events.on('dust:storm:warning', () => seen.push('warning'));
      events.on('dust:storm:start', () => seen.push('start'));
      events.on('dust:storm:end', () => seen.push('end'));
      const storm = new DustStormSystem({ seed: 9, getTime: () => ({ dayCount: 0 }), events: undefined as never });
      // 直接构造会因 events 缺省报错——这里换成带 stub 的完整构造
      void storm;
      const full = new DustStormSystem({
        seed: 9,
        getTime: () => ({ dayCount: 0 }),
        events: events as never,
      });
      full.forced = 'warning';
      full.update(1);
      full.forced = 'active';
      full.update(1);
      ok('沙尘暴阶段切换发出 warning / start 事件', seen.includes('warning') && seen.includes('start'));
    }

    // == 实体行为树与结构 ==
    ok(
      '秃鹫行为树是慢速飞行漫游',
      (vultureBehavior as { root: { nodeType: string; speed: number } }).root.nodeType === 'Wander' &&
        (vultureBehavior as { root: { speed: number } }).root.speed === 1.6,
    );
    ok(
      '蝎子行为树是「近距离追击 + 潜行」选择器（敌对语义）',
      (scorpionBehavior as { root: { type: string } }).root.type === 'selector' &&
        JSON.stringify(scorpionBehavior).includes('AttackPlayer'),
    );
    ok(
      '鹦鹉 / 蟹行为树保持不变（回归对照）',
      (parrotBehavior as { root: { nodeType: string } }).root.nodeType === 'Wander' &&
        (crabBehavior as { root: { nodeType: string } }).root.nodeType === 'Wander',
    );
    {
      const mobs = new EntityManager({} as never, new THREE.Scene(), { emit() {}, on() {} }, 1);
      const vulture = mobs.getType('vulture');
      const scorpion = mobs.getType('scorpion');
      ok('秃鹫与蝎子已注册', !!vulture && !!scorpion);
      ok(
        '秃鹫飞行日行、数值取自调参表',
        vulture?.flying === true && vulture?.dayOnly === true && vulture?.speed === VULTURE.speed,
      );
      ok(
        '蝎子敌对且伤害 / 攻击距离来自调参表',
        scorpion?.hostile === true &&
          scorpion?.damage === SCORPION.damage &&
          scorpion?.attackRange === SCORPION.attackRange,
      );
      ok('秃鹫 / 蝎子模型可构造（无 DOM 依赖）', !!vulture?.build().group && !!scorpion?.build().group);
      ok(
        '秃鹫掉羽毛、蝎子掉骨粉（荒芜资源循环）',
        vulture?.drops.some((d) => d.name === 'item:feather') === true &&
          scorpion?.drops.some((d) => d.name === 'item:bone_meal') === true,
      );
    }
    ok(
      '荒原 / 枯木林 / 盐碱滩有荒芜村庄配色板',
      STRUCTURE_PALETTES.wasteland?.wall === 'dead_planks' &&
        STRUCTURE_PALETTES.dead_forest?.wall === 'dead_log' &&
        STRUCTURE_PALETTES.salt_flat?.roof === 'ruin_mossy',
    );
    ok(
      '荒芜遗迹配色板：风化砖 + 苔纹点缀 + 鬼火灯笼',
      WASTELAND_RUIN_PALETTE.wall === 'ruin_bricks' &&
        WASTELAND_RUIN_PALETTE.accent === 'ruin_mossy' &&
        WASTELAND_RUIN_PALETTE.light === 'wisp_lantern',
    );
    {
      const ruin = buildStructure('wasteland_ruin', WASTELAND_RUIN_PALETTE);
      ok('荒芜遗迹模板 7×7 断塔（高度 4）', ruin.width === 7 && ruin.depth === 7 && ruin.height === 4);
      ok(
        '荒芜遗迹只引用账本内方块（STRUCTURE_BLOCK_NAMES 无漂移）',
        ruin.blocks.every((b) => STRUCTURE_BLOCK_NAMES.has(b.block)),
      );
      ok(
        '荒芜遗迹中央立远古石碑',
        ruin.blocks.some((b) => b.block === 'ancient_idol' && b.dy === 3),
      );
    }

    // == 合成 / 烧炼闭环 ==
    ok('枯木 → 4 枯木板（无序，个人格可做）', matchRecipe(['dead_log'], 1)?.recipe.id === 'dead_planks');
    ok(
      '4 盐粒 → 盐块（2×2）',
      matchRecipe(['item:salt', 'item:salt', 'item:salt', 'item:salt'], 2)?.recipe.id === 'salt_block',
    );
    ok(
      '凋零玫瑰 + 木棍 → 2 鬼火火把（1×2 竖排，个人格可做）',
      matchRecipe(['wither_rose', null, 'item:stick', null], 2)?.recipe.id === 'wisp_torch',
    );
    ok(
      '枯木板进入 #planks、枯木进入 #log 材料组',
      CRAFTING_GROUPS.planks.includes('dead_planks') && CRAFTING_GROUPS.log.includes('dead_log'),
    );
    ok('枯木烧成木炭（荒芜燃料闭环）', smeltOutputOf('dead_log') === 'charcoal');
    ok('骨片磨成骨粉', smeltOutputOf('bone_shard') === 'bone_meal');
    ok('枯木 / 枯木板可作燃料', FUEL_UNITS.dead_log === 1.5 && FUEL_UNITS.dead_planks === 1.5);
    ok('盐粒物品条目齐全且不可食', !!ITEMS.salt && ITEMS.salt.tile === 'salt' && !ITEMS.salt.food && !!NEW_ITEMS.salt);
    ok(
      '盐粒 / 鬼火火把配方的产物与数量逐值落盘',
      CRAFTING_RECIPES.find((r) => r.id === 'wisp_torch')?.result.count === 2 &&
        CRAFTING_RECIPES.find((r) => r.id === 'dead_planks')?.result.count === 4,
    );

    console.log(`  ✓ wasteland ${passed} 项`);
  }, 120000);
});
