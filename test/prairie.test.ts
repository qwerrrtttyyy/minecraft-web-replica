/**
 * 「草原生态」内容更新回归（1.6.5-alpha.1）。
 *
 * 纯逻辑、零 DOM，覆盖：
 *   1. 方块 id 预算段 291~294 完整性与属性（银草 / 草甸蓟 / 金菊 / 干草捆）
 *   2. 群系配置：plains / savanna 的草原植被权重
 *   3. 地标结构：干草堆 / 废弃畜棚 / 牧场围栏的尺寸、方块与群系白名单
 *   4. 动物数值表 GRASSLAND 与四类型注册（马 / 野牛 / 羊驼 / 狐狸）
 *   5. 按群系刷新接线：trySpawnPrairie 落点同时接受草方块与干草方块
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

describe('prairie', () => {
  it('草原生态：方块段 / 植被 / 结构 / 动物数值 / 注册 / 接线', async () => {
    /**
     * 草原生态回归（「草原生态」1.6.5-alpha.1）。
     * 运行：npm run test:prairie
     */
    const assert = await import('node:assert');
    const THREE = await import('three');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { BIOME_PROFILES } = await import('../src/world/generator');
    const {
      STRUCTURE_KINDS,
      STRUCTURE_CELL,
      STRUCTURE_CHANCE,
      STRUCTURE_SALT,
      STRUCTURE_DEPTH,
      STRUCTURE_BIOMES,
      buildStructure,
      paletteFor,
    } = await import('../src/world/structures');
    const { GRASSLAND, POPULATION } = await import('../src/core/tuning');
    const { EntityManager } = await import('../src/entity/entity');
    const { buildHorse, buildBison, buildAlpaca, buildFox } = await import('../src/entity/models');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(label: string, cond: unknown, extra = ''): void {
      assert.ok(cond, `${label}${extra ? ` — ${extra}` : ''}`);
      passed++;
      log(`  ✓ ${label}${extra ? ' — ' + extra : ''}`);
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 1. 方块段 291~294 ==
    const PRAIRIE_BLOCKS = ['silvergrass', 'meadow_thistle', 'goldenrod', 'hay_bale'] as const;
    ok(
      '草原生态段 id 291~294 末位追加、连续无空洞',
      PRAIRIE_BLOCKS.every((name, i) => reg.byNameGet(name)?.id === 291 + i),
      PRAIRIE_BLOCKS.map((n) => `${n}=${reg.byNameGet(n)?.id}`).join(' '),
    );
    ok(
      '四种新方块的显示名正确',
      reg.byNameGet('silvergrass')?.label === '银草' &&
        reg.byNameGet('meadow_thistle')?.label === '草甸蓟' &&
        reg.byNameGet('goldenrod')?.label === '金菊' &&
        reg.byNameGet('hay_bale')?.label === '干草捆',
    );
    ok(
      '三种草原植物的十字面高度写入注册表（渲染层按 crossHeight 拉伸）',
      reg.byNameGet('silvergrass')?.crossHeight === 0.86 &&
        reg.byNameGet('meadow_thistle')?.crossHeight === 0.7 &&
        reg.byNameGet('goldenrod')?.crossHeight === 0.8,
      [
        reg.byNameGet('silvergrass')?.crossHeight,
        reg.byNameGet('meadow_thistle')?.crossHeight,
        reg.byNameGet('goldenrod')?.crossHeight,
      ].join(' / '),
    );
    ok(
      '干草捆是实体方块：掉自身、硬度 0.5、音色取植物类',
      reg.byNameGet('hay_bale')?.drops.length === 1 &&
        reg.byNameGet('hay_bale')?.drops[0].name === 'self' &&
        reg.byNameGet('hay_bale')?.hardness === 0.5 &&
        reg.byNameGet('hay_bale')?.sound === 'plant',
    );

    // 图集 painter 一律追加在既有 painter 之后，旧 tile 索引不变
    const atlasSrc = readSrc('src/gfx/atlas.ts');
    const lastOld = atlasSrc.indexOf("set('mangrove_sapling'");
    // 内置草甸蓟用专属 tile 名 meadow_thistle，不能与插件蓟 thistle 混用
    const painterOrder = ["set('silvergrass'", "set('meadow_thistle'", "set('goldenrod'", "set('hay_bale'"].map((s) =>
      atlasSrc.indexOf(s),
    );
    ok(
      '四个草原 painter 追加在 mangrove_sapling 之后且顺序固定',
      lastOld > 0 && painterOrder.every((i) => i > lastOld) && painterOrder.every((v, i, a) => i === 0 || v > a[i - 1]),
      painterOrder.join(' < '),
    );

    // == 2. 群系配置 ==
    for (const biome of ['plains', 'savanna'] as const) {
      const plants = BIOME_PROFILES[biome].plants;
      ok(
        `${biome} 由配置表驱动生成银草 / 草甸蓟 / 金菊`,
        ['silvergrass', 'meadow_thistle', 'goldenrod'].every((n) => plants.some((p) => p.name === n && p.weight > 0)),
      );
    }
    ok('热带草原地表仍是干草（dry_grass），刷新落点需兼容', BIOME_PROFILES.savanna.surface === 'dry_grass');

    // == 3. 结构 ==
    ok(
      'STRUCTURE_KINDS 顺序固定，草原三项之后追加青铜遗迹 / 星辉遗迹 / 溶洞厅 / 灯塔 / 栈桥 / 岩浆湖洞',
      STRUCTURE_KINDS.slice(-9).join(',') ===
        'haystack,abandoned_barn,ranch_paddock,bronze_ruin,starlight_ruin,karst_cavern,lighthouse,pier,lava_chamber',
    );
    ok(
      '三种结构的网格 / 概率 / 盐 / 下挖深度入账本',
      STRUCTURE_CELL.haystack === 64 &&
        STRUCTURE_CELL.abandoned_barn === 96 &&
        STRUCTURE_CELL.ranch_paddock === 96 &&
        STRUCTURE_CHANCE.haystack === 0.16 &&
        STRUCTURE_CHANCE.abandoned_barn === 0.2 &&
        STRUCTURE_CHANCE.ranch_paddock === 0.22 &&
        STRUCTURE_SALT.haystack === 0x1d08 &&
        STRUCTURE_SALT.abandoned_barn === 0x1d09 &&
        STRUCTURE_SALT.ranch_paddock === 0x1d0a &&
        STRUCTURE_DEPTH.haystack === 0 &&
        STRUCTURE_DEPTH.abandoned_barn === 0 &&
        STRUCTURE_DEPTH.ranch_paddock === 0,
    );
    ok(
      '结构群系白名单只放开大草甸 / 热带草原',
      ['haystack', 'abandoned_barn', 'ranch_paddock'].every(
        (k) =>
          Array.isArray(STRUCTURE_BIOMES[k]) &&
          (STRUCTURE_BIOMES[k] as readonly string[]).length === 2 &&
          (STRUCTURE_BIOMES[k] as readonly string[]).includes('plains') &&
          (STRUCTURE_BIOMES[k] as readonly string[]).includes('savanna'),
      ),
    );
    const palette = paletteFor('plains');
    const haystack = buildStructure('haystack', palette);
    ok(
      '干草堆是 3×3×3 全干草捆锥体（底 9 + 中层 4 + 顶 1）',
      haystack.width === 3 &&
        haystack.height === 3 &&
        haystack.depth === 3 &&
        haystack.blocks.length === 14 &&
        haystack.blocks.every((b) => b.block === 'hay_bale'),
      `${haystack.width}×${haystack.height}×${haystack.depth} blocks=${haystack.blocks.length} names=${[...new Set(haystack.blocks.map((b) => b.block))].join('/')}`,
    );
    const barn = buildStructure('abandoned_barn', palette);
    ok(
      '废弃畜棚是 7×6×9，含散落干草捆',
      barn.width === 7 &&
        barn.height === 6 &&
        barn.depth === 9 &&
        barn.blocks.filter((b) => b.block === 'hay_bale').length >= 4,
    );
    const paddock = buildStructure('ranch_paddock', palette);
    ok(
      '牧场围栏是 9×4×9，含石槽水与一捆干草',
      paddock.width === 9 &&
        paddock.height === 4 &&
        paddock.depth === 9 &&
        paddock.blocks.filter((b) => b.block === 'water').length === 2 &&
        paddock.blocks.filter((b) => b.block === 'stone').length === 2 &&
        paddock.blocks.filter((b) => b.block === 'hay_bale').length === 1,
    );

    // == 4. 动物数值 ==
    ok('草原动物同屏总上限为 4（共享配额）', GRASSLAND.cap === 4 && GRASSLAND.cap <= POPULATION.cap);
    ok(
      '马 / 野牛 / 羊驼 / 狐狸的体型、速度、生命与权重符合调参表',
      GRASSLAND.horse.width === 0.9 &&
        GRASSLAND.horse.height === 1.6 &&
        GRASSLAND.horse.speed === 1.6 &&
        GRASSLAND.horse.health === 14 &&
        GRASSLAND.bison.width === 1.15 &&
        GRASSLAND.bison.height === 1.5 &&
        GRASSLAND.alpaca.height === 1.5 &&
        GRASSLAND.fox.width === 0.5 &&
        GRASSLAND.fox.height === 0.7 &&
        GRASSLAND.fox.speed === 1.3 &&
        GRASSLAND.fox.weight === 1,
    );
    ok(
      '掉落物走既有物品标识（皮 / 牛肉 / 白羊毛）',
      GRASSLAND.horse.drops.some((d) => d.name === 'item:leather') &&
        GRASSLAND.bison.drops.some((d) => d.name === 'item:beef') &&
        GRASSLAND.alpaca.drops.some((d) => d.name === 'white_wool') &&
        GRASSLAND.fox.drops[0].chance !== undefined,
    );

    // == 5. 实体注册 ==
    const events = { emit() {}, on() {} };
    const entities = new EntityManager({} as never, new THREE.Scene(), events as never, 20261206);
    for (const id of ['horse', 'bison', 'alpaca', 'fox'] as const) {
      const t = entities.getType(id);
      ok(
        `${id} 类型已注册且数值取自 GRASSLAND`,
        !!t &&
          t.width === GRASSLAND[id].width &&
          t.height === GRASSLAND[id].height &&
          t.speed === GRASSLAND[id].speed &&
          t.health === GRASSLAND[id].health &&
          t.drops.length === GRASSLAND[id].drops.length,
      );
    }
    for (const build of [buildHorse, buildBison, buildAlpaca, buildFox]) {
      const m = build();
      ok(`${build.name} 模型可构建且动画可调用`, m.group.children.length > 0 && typeof m.animate === 'function');
    }

    // == 6. 生成接线（源码级契约，防止后续重构悄悄摘掉） ==
    const entitySrc = readSrc('src/entity/entity.ts');
    ok(
      'maintainPopulation 白天分支接入 trySpawnPrairie',
      entitySrc.includes('this.trySpawnPrairie(playerPos, opts.biomeAt)'),
    );
    ok(
      '落点同时接受草方块与干草方块（否则热带草原不刷）',
      entitySrc.includes("topName !== 'grass' && topName !== 'dry_grass'"),
    );
    const generatorSrc = readSrc('src/world/generator.ts');
    ok('stageStructures 按 STRUCTURE_BIOMES 过滤非草原群系', generatorSrc.includes('STRUCTURE_BIOMES[kind]'));

    log(`\n全部通过：${passed} 项`);
  }, 60000);
});
