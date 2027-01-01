/**
 * 「深邃之海」内容更新回归（v1.6.2-alpha.1）。
 * 迁移自 PR #67 的 test/ocean-check.cjs（main 侧已删除 terrain-logic CJS 快照，改直吃 src TS）。
 *
 * 纯逻辑、零 three/DOM，覆盖：
 *   1. 方块 id 预算段 201~229 完整性与关键属性（海晶灯 / 发光藻光源、水生装饰、薄冰）
 *   2. 海洋群系细化链：4 个新群系自然出现，深度场 / 浮冰 / 珊瑚 / 海带的实证生成
 *   3. 鱼群数值：NEW_MOBS 水生参数与掉落、FISH 群刷上限、FOOD_VALUES 鱼肉、熔炼与燃料
 *   4. 行为树：鱼类巡游树是纯 Wander（接触伤害由河豚膨胀逻辑结算，不进行为树）
 */

import { describe, it } from 'vitest';

describe('ocean', () => {
  it('深邃之海：方块段 / 群系细化 / 鱼群 / 供氧', async () => {
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES, MARINE_BIOMES } = await import('../src/world/generator');
    const { SEA_LEVEL } = await import('../src/core/types');
    const { FOOD_VALUES, NEW_MOBS, FISH } = await import('../src/core/tuning');
    const { SMELT_RECIPES, FUEL_UNITS } = await import('../src/player/smelting');
    const { fishBehavior } = await import('../src/ai/behaviors');
    const { SurvivalState } = await import('../src/player/survival');
    const { EventBus } = await import('../src/core/events');

    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 深邃之海：方块 id 预算段 201~229 ==
    const OCEAN_NAMES = [
      'trench_stone',
      'deep_mud',
      'tube_coral',
      'brain_coral',
      'bubble_coral',
      'fire_coral',
      'horn_coral',
      'tube_coral_fan',
      'brain_coral_fan',
      'bubble_coral_fan',
      'fire_coral_fan',
      'horn_coral_fan',
      'prismarine',
      'prismarine_bricks',
      'dark_prismarine',
      'prismarine_pillar',
      'mossy_prismarine',
      'sea_lantern',
      'sponge',
      'wet_sponge',
      'bone_block',
      'kelp_block',
      'bubble_column',
      'glow_algae',
      'tall_seagrass',
      'thin_ice',
      'shell_sand',
      'starfish',
      'sea_urchin',
    ];
    ok(
      '深邃之海段 29 个方块 id 201~229 连续无空洞',
      OCEAN_NAMES.every((n, i) => reg.byNameGet(n)?.id === 201 + i),
    );
    ok('海晶灯 15 级光源（深海主光源）', reg.byNameGet('sea_lantern')?.lightEmission === 15);
    ok('发光藻 7 级微光（海沟导航）', reg.byNameGet('glow_algae')?.lightEmission === 7);
    ok(
      '珊瑚扇 / 发光藻 / 高海草 / 海星 / 海胆 / 气泡柱都占据水格（waterPlant）',
      ['tube_coral_fan', 'glow_algae', 'tall_seagrass', 'starfish', 'sea_urchin', 'bubble_column'].every(
        (n) => reg.byNameGet(n)?.waterPlant === true && reg.byNameGet(n)?.shape === 'cross',
      ),
    );
    ok(
      '薄冰透光且同面剔除（浮冰边缘）',
      reg.byNameGet('thin_ice')?.opaque === false && reg.byNameGet('thin_ice')?.cullSame === true,
    );
    ok('气泡柱不掉落自身（结构专用供氧方块）', reg.byNameGet('bubble_column')?.drops.length === 0);

    // == 深邃之海：海洋群系细化链（seed 20261204 实证）==
    const gen = new DefaultGenerator(20261204, reg, { densityTerrain: false });
    {
      const counts: Record<string, number> = {};
      let deepOk = true;
      for (let x = -480; x <= 480; x += 6) {
        for (let z = -480; z <= 480; z += 6) {
          const b = gen.biomeAt(x, z);
          counts[b] = (counts[b] ?? 0) + 1;
          if (b === 'deep_ocean' && gen.surfaceHeight(x, z) > 18) deepOk = false;
        }
      }
      for (const b of ['deep_ocean', 'coral_reef', 'kelp_forest', 'frozen_ocean']) {
        ok(`海洋细分群系「${b}」在固定 seed 下自然出现`, (counts[b] ?? 0) > 0, `${counts[b] ?? 0} 格`);
      }
      ok('deep_ocean 海床全部 ≤18（深度场契约）', deepOk);
    }
    {
      // 浮冰实证：frozen_ocean 区域海面出现 ice / frost_ice / thin_ice
      const iceNames = new Set(['ice', 'frost_ice', 'thin_ice']);
      let floe = 0;
      let water = 0;
      const chunks = new Map<string, Uint8Array>();
      for (let x = -480; x <= 480; x += 3) {
        for (let z = -480; z <= 480; z += 3) {
          if (gen.biomeAt(x, z) !== 'frozen_ocean') continue;
          if (gen.surfaceHeight(x, z) >= SEA_LEVEL) continue;
          const cx = Math.floor(x / 16);
          const cz = Math.floor(z / 16);
          const key = `${cx},${cz}`;
          if (!chunks.has(key)) {
            const data = new Uint8Array(16 * 16 * 80);
            gen.generateChunk(cx, cz, data);
            chunks.set(key, data);
          }
          const data = chunks.get(key)!;
          const lx = ((x % 16) + 16) % 16;
          const lz = ((z % 16) + 16) % 16;
          const id = data[(SEA_LEVEL * 16 + lz) * 16 + lx];
          const name = reg.get(id).name;
          if (iceNames.has(name)) floe++;
          else if (name === 'water') water++;
        }
      }
      ok(
        'frozen_ocean 海面铺出成片浮冰（含薄冰边缘）',
        floe > 0 && floe / Math.max(1, floe + water) > 0.1,
        `覆盖率 ${((floe / Math.max(1, floe + water)) * 100).toFixed(1)}%`,
      );
    }
    {
      // 珊瑚与海带实证：找一片 coral_reef / kelp_forest，各自生成物必须落格
      const findBiome = (biome: string): [number, number] | null => {
        for (let x = -2000; x <= 2000; x += 8) {
          for (let z = -2000; z <= 2000; z += 8) {
            if (gen.biomeAt(x, z) === biome) return [x, z];
          }
        }
        return null;
      };
      const countInArea = (cx0: number, cz0: number, names: string[]) => {
        const hits: Record<string, number> = {};
        for (let cx = cx0 - 2; cx <= cx0 + 2; cx++) {
          for (let cz = cz0 - 2; cz <= cz0 + 2; cz++) {
            const data = new Uint8Array(16 * 16 * 80);
            gen.generateChunk(cx, cz, data);
            for (const id of data) {
              const d = reg.get(id);
              if (names.includes(d.name)) hits[d.name] = (hits[d.name] ?? 0) + 1;
            }
          }
        }
        return hits;
      };
      const reef = findBiome('coral_reef');
      if (reef) {
        const hits = countInArea(Math.floor(reef[0] / 16), Math.floor(reef[1] / 16), [
          'tube_coral',
          'brain_coral',
          'bubble_coral',
          'fire_coral',
          'horn_coral',
          'tube_coral_fan',
          'shell_sand',
        ]);
        ok(
          'coral_reef 生成珊瑚块小簇 / 珊瑚扇 / 贝砂贴面',
          Object.keys(hits).length >= 3 && ['tube_coral', 'brain_coral'].some((n) => hits[n]),
          JSON.stringify(hits),
        );
      } else {
        ok('coral_reef 生成珊瑚块小簇 / 珊瑚扇 / 贝砂贴面', false, '固定 seed ±2000 内未找到珊瑚礁');
      }
      const kelp = findBiome('kelp_forest');
      if (kelp) {
        const hits = countInArea(Math.floor(kelp[0] / 16), Math.floor(kelp[1] / 16), ['kelp', 'tall_seagrass']);
        ok('kelp_forest 密植海带与高海草', (hits.kelp ?? 0) > 10, JSON.stringify(hits));
      } else {
        ok('kelp_forest 密植海带与高海草', false, '固定 seed ±2000 内未找到海带森林');
      }
    }
    ok(
      'MARINE_BIOMES 为 4 个海洋细分群系 + 行星式的星辉礁',
      MARINE_BIOMES.length === 5 && MARINE_BIOMES.every((b) => BIOME_PROFILES[b]),
    );
    ok(
      '珊瑚礁装饰全部由配置表驱动（coralPatch 5 色 + shallowPatch 贝砂）',
      BIOME_PROFILES.coral_reef.coralPatch.blocks.length === 5 &&
        BIOME_PROFILES.coral_reef.coralPatch.blocks.every((n) => reg.byNameGet(n)) &&
        BIOME_PROFILES.coral_reef.shallowPatch.name === 'shell_sand',
    );

    // == 深邃之海：鱼群数值与食物链 ==
    const FISH_IDS = ['cod', 'salmon', 'tropical_fish', 'pufferfish'];
    ok(
      '4 种鱼全部 aquatic 且有 item 掉落',
      FISH_IDS.every((id) => {
        const m = NEW_MOBS[id];
        return m.aquatic === true && m.drops.length >= 1 && m.drops[0].name.startsWith('item:');
      }),
    );
    ok(
      '河豚配置接触毒素（damage 2、速度最慢、体重稀有）',
      NEW_MOBS.pufferfish.damage === 2 &&
        NEW_MOBS.pufferfish.speed < NEW_MOBS.cod.speed &&
        NEW_MOBS.pufferfish.weight === 1,
    );
    ok('热带鱼最快（观赏鱼灵动）', NEW_MOBS.tropical_fish.speed > NEW_MOBS.cod.speed);
    ok('FISH 群刷数值：cap 12、每群 3~5', FISH.cap === 12 && FISH.schoolMin === 3 && FISH.schoolMax === 5);
    ok(
      '鱼肉食物：生鱼微量、熟鱼接近熟肉档',
      FOOD_VALUES.cod.food === 2 &&
        FOOD_VALUES.cooked_cod.food === 5 &&
        FOOD_VALUES.cooked_salmon.food === 6 &&
        FOOD_VALUES.cooked_salmon.food > FOOD_VALUES.salmon.food,
    );
    ok(
      '熔炉：生鳕鱼 / 生鲑鱼可烤成熟鱼',
      SMELT_RECIPES.cod === 'cooked_cod' && SMELT_RECIPES.salmon === 'cooked_salmon',
    );
    ok('海带块作燃料（压实海藻，高于木棍）', (FUEL_UNITS.kelp_block ?? 0) >= 2);

    // == 深邃之海：鱼类行为树 ==
    ok(
      '鱼类巡游树是纯 Wander 且速度按种类给值',
      fishBehavior(NEW_MOBS.cod.speed).root.nodeType === 'Wander' &&
        fishBehavior(NEW_MOBS.tropical_fish.speed).root.speed === NEW_MOBS.tropical_fish.speed,
    );

    // == 深邃之海：海底结构与气泡柱供氧 ==
    {
      // 固定 seed 20261204：±16 区块内沉船与遗迹都要落格（实证扫描通过后再写入断言）
      let ruinsBlocks = 0;
      let bubbles = 0;
      let bubbleAtSurface = false;
      let shipInOcean = 0;
      const CS = 16;
      for (let cx = -16; cx <= 16; cx++) {
        for (let cz = -16; cz <= 16; cz++) {
          const data = new Uint8Array(CS * CS * 80);
          gen.generateChunk(cx, cz, data);
          for (let y = 0; y < 80; y++) {
            for (let lz = 0; lz < CS; lz++) {
              for (let lx = 0; lx < CS; lx++) {
                const d = reg.get(data[(y * CS + lz) * CS + lx]);
                if (d.name === 'bubble_column') {
                  bubbles++;
                  if (y === SEA_LEVEL - 1) bubbleAtSurface = true;
                } else if (d.name === 'prismarine_bricks' || d.name === 'dark_prismarine') {
                  ruinsBlocks++;
                } else if (d.name === 'spruce_planks') {
                  const wx = cx * CS + lx;
                  const wz = cz * CS + lz;
                  const b = gen.biomeAt(wx, wz);
                  if ((b === 'ocean' || MARINE_BIOMES.includes(b)) && y <= SEA_LEVEL) shipInOcean++;
                }
              }
            }
          }
        }
      }
      ok('seed 20261204 ±16 区块生成海底遗迹（海晶砖系）', ruinsBlocks > 0, `${ruinsBlocks} 块`);
      ok('seed 20261204 ±16 区块生成沉船（海体杉木板）', shipInOcean > 0, `${shipInOcean} 块`);
      ok('遗迹中央气泡柱直通海面（SEA_LEVEL-1 仍有气泡格）', bubbles > 0 && bubbleAtSurface, `${bubbles} 格`);
    }
    {
      // 氧气玩法：气泡柱内水下回氧；离开后恢复消耗语义
      const s = new SurvivalState(new EventBus(), reg);
      s.mode = 'survival';
      const drowning = { moving: false, sprinting: false, mining: false, underwater: true };
      const inColumn = { ...drowning, inBubbleColumn: true };
      s.tick(3, drowning);
      const lowBreath = s.breath;
      ok('水下 3 秒正常消耗氧气', lowBreath < 15 && lowBreath > 10, `breath=${lowBreath.toFixed(2)}`);
      s.tick(1, inColumn);
      // 回充速率 6/秒：1 秒至少回 5 点（低氧气量时被 MAX 截断也算达标）
      ok('气泡柱内水下快速回氧（≥5/秒）', s.breath >= Math.min(15, lowBreath + 5), `breath=${s.breath.toFixed(2)}`);
      s.tick(6, inColumn);
      ok('气泡柱内可回满氧气', s.breath === 15);
    }
  }, 120000);

  it('动态海洋：潮间带方块 / 新方块段 / 表现数值包络', async () => {
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { OCEAN } = await import('../src/core/oceanTuning');
    const ok = (label: string, cond: unknown, detail = '') => {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
    };

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // 12 个新方块按此顺序分配 id 365~376（末位追加、连续无空洞）。
    // 原清单的 driftwood 早已在热带风光段注册，跳过，改由 seashell 补齐第 12 个。
    // 变基到远程后顺延 16 位（远程占用 349~364：原版还原 / 绘画台 / 村民职业）。
    const NEW_NAMES = [
      'wet_sand',
      'tide_pool',
      'barnacle_rock',
      'mussel_bed',
      'basalt',
      'pumice',
      'guano_rock',
      'coral_rubble',
      'lighthouse_lamp',
      'palm_frond',
      'sea_glass',
      'seashell',
    ];
    ok(
      '动态海洋段 12 方块 id 365~376 连续无空洞',
      NEW_NAMES.every((n, i) => reg.byNameGet(n)?.id === 365 + i),
      NEW_NAMES.map((n) => `${n}:${reg.byNameGet(n)?.id}`).join(' '),
    );
    ok(
      '潮间带四块（湿沙 / 潮池 / 藤壶岩 / 贻贝床）全部存在',
      ['wet_sand', 'tide_pool', 'barnacle_rock', 'mussel_bed'].every((n) => !!reg.byNameGet(n)),
    );
    ok('灯塔灯自发光（15 级）', (reg.byNameGet('lighthouse_lamp')?.lightEmission ?? 0) >= 15);

    // 海洋权重 / 表现数值包络：潮差与浪不越过方块顶面，洋流速度受限
    ok(
      '海洋表现数值包络：潮幅 ≤0.5 / 洋流 ≤0.5 / 泡沫带宽 >0 / 波浪叠层 ≥4',
      OCEAN.TIDE_AMPLITUDE <= 0.5 && OCEAN.CURRENT_MAX <= 0.5 && OCEAN.FOAM_BAND_WIDTH > 0 && OCEAN.WAVE_BANDS >= 4,
      JSON.stringify(OCEAN),
    );
  }, 30000);
});
