/**
 * 迁移自 test/block-id-budget-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('block-id-budget', () => {
  it('全部断言', async () => {
    /**
     * 方块 id 预算守卫。运行：npm run test:ids
     *
     * 16 位 id 落地后 id 空间是 1..65535，真正的天花板变成了图集
     * （64×64 = 4096 tile，按每方块 3 面算约 1365 种方块），这里仍守住「账本」：
     * - 内置 1..479 已用 436 个（含保留洞），插件植物占用 92~97 / 159~164 / 181~188 / 190~197；
     * - 深邃之海占用 201~229，热带风光用满 230~255，荒芜的大陆用 256~280，沙漠与绿洲用 281~290，
     *   草原生态用 291~294，山地之王 295~302，遥远的地平线 303~306；
     * - 内置插件「飘摇的植物」占用 307~314（仍在内置段，先于 mod 注册）；
     * - 原版体验还原工程占用 349~357，绘画台占用 358，村民职业与工作站占用 359~364，动态海洋占用 365~376，基础体验还原工程占用 377，附魔台与铁砧占用 378~379，薄雪层家族占用 380~387（P5-13 层级变体），潮涌核心 388、信标 389，行星式内容更新占用 390~425，溶洞更新占用 426~457；岩浆湖洞与熔岩喷涌占用 458~465；流水 `water_flow_1..7` 占用 466~472；灌木丛与草丛占用 473~479；
     * - 铜矿工艺与青铜时代 315~332、农夫乐事 333~348；
     * - mod 方块自动分配器从 480 起，到 65535 为止（65056 个槽位）；
     * - 任何新增 id 必须先改这里的账本，避免内置段悄悄侵占 mod 区间。
     */
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { EXPANSION_PLANTS } = await import('../src/plugins/builtin/botanyContent');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('方块 id 预算守卫');

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const builtin = reg.all();
    const builtinMax = Math.max(...builtin.map((d) => d.id));
    ok('内置方块总数为 436', builtin.length === 436, `${builtin.length}`);
    ok('内置最大 id 为 479（岩浆湖洞与熔岩喷涌 + 流水 + 灌木丛与草丛末位追加）', builtinMax === 479, `${builtinMax}`);
    ok(
      '内置 id 全部 ≤ 479（…、388 潮涌核心、389 信标、390~425 行星式、426~457 溶洞、458~465 岩浆湖洞与熔岩喷涌、466~472 流水、473~479 灌木丛与草丛）',
      builtinMax <= 479,
      `${builtinMax}`,
    );
    const enchTable = reg.byNameGet('enchanting_table');
    const anvil = reg.byNameGet('anvil');
    ok('附魔台末位追加在 id 378', enchTable.id === 378, `${enchTable.id}`);
    ok('铁砧末位追加在 id 379', anvil.id === 379, `${anvil.id}`);
    const snowLayer = reg.byNameGet('snow_layer');
    ok('薄雪层末位追加在 id 380（P4-G）', snowLayer?.id === 380 && snowLayer.shape === 'layer', `${snowLayer?.id}`);
    ok(
      '灌木丛与草丛 7 块末位追加在 473~479',
      [
        'hazel_bush',
        'currant_bush',
        'gooseberry_bush',
        'blue_fescue',
        'tufted_hairgrass',
        'fountain_grass',
        'clumping_grass',
      ].every((name, i) => reg.byNameGet(name)?.id === 473 + i),
    );
    const bed = reg.byNameGet('bed');
    ok('原版体验还原工程段 349：床，末位追加无空洞', bed.id === 349, `${bed.id}`);
    ok(
      '床为半高板（slab）、非实心、掉落自身',
      bed.shape === 'slab' && bed.solid === false && bed.drops.length === 1 && bed.drops[0].name === 'self',
      `${bed.shape}`,
    );

    const ids = EXPANSION_PLANTS.map((p) => p.id);
    ok('插件植物 28 种', EXPANSION_PLANTS.length === 28, `${EXPANSION_PLANTS.length}`);
    ok('插件植物 id 唯一', new Set(ids).size === ids.length, ids.join(','));
    ok(
      '插件植物 id 全部 ≤ 65535（16 位存储）',
      ids.every((id) => id <= 65535),
      `${Math.max(...ids)}`,
    );
    ok(
      '插件植物占用 92~97 / 159~164 / 181~188 / 190~197 四段',
      ids.every((id) => (id >= 92 && id <= 97) || (id >= 159 && id <= 164) || (id >= 181 && id <= 197)),
      ids.join(','),
    );
    ok('92~97 为「热带风光」新花卉预留', ids.filter((id) => id >= 92 && id <= 97).length === 6);
    ok('190~197 为「愿春风永续」新花卉预留', ids.filter((id) => id >= 190 && id <= 197).length === 8);
    ok(
      '深邃之海段 201~229 全占：海沟石起、海胆收尾，无空洞',
      reg.byNameGet('trench_stone').id === 201 && reg.byNameGet('sea_urchin').id === 229,
      `${reg.byNameGet('trench_stone').id}~${reg.byNameGet('sea_urchin').id}`,
    );
    ok(
      '热带风光段 230~255 用满：棕榈原木起、红树树苗收尾，无空洞',
      reg.byNameGet('palm_log').id === 230 && reg.byNameGet('mangrove_sapling').id === 255,
      `${reg.byNameGet('palm_log').id}~${reg.byNameGet('mangrove_sapling').id}`,
    );
    ok(
      '荒芜的大陆段 256~280 用满：干裂土起、余烬岩收尾，无空洞',
      reg.byNameGet('cracked_dirt').id === 256 && reg.byNameGet('ember_rock').id === 280,
      `${reg.byNameGet('cracked_dirt').id}~${reg.byNameGet('ember_rock').id}`,
    );
    ok(
      '沙漠与绿洲段 281~290 用满：沙丘沙起、夜开仙人掌收尾，无空洞',
      reg.byNameGet('dune_sand').id === 281 && reg.byNameGet('night_blooming_cactus').id === 290,
      `${reg.byNameGet('dune_sand').id}~${reg.byNameGet('night_blooming_cactus').id}`,
    );
    ok(
      '草原生态段 291~294：银草起、干草捆收尾，无空洞',
      reg.byNameGet('silvergrass').id === 291 && reg.byNameGet('hay_bale').id === 294,
      `${reg.byNameGet('silvergrass').id}~${reg.byNameGet('hay_bale').id}`,
    );
    ok(
      '山地之王段 295~302 用满：片麻岩起、霜茅收尾，无空洞',
      reg.byNameGet('gneiss').id === 295 && reg.byNameGet('frost_grass').id === 302,
      `${reg.byNameGet('gneiss').id}~${reg.byNameGet('frost_grass').id}`,
    );
    ok(
      '遥远的地平线段 303~306 用满：脊岩起、礁珊瑚收尾，无空洞',
      reg.byNameGet('ridge_stone').id === 303 && reg.byNameGet('skerry_coral').id === 306,
      `${reg.byNameGet('ridge_stone').id}~${reg.byNameGet('skerry_coral').id}`,
    );
    ok(
      'mod 预算：480~65535 共 65056 个 id（id 不再是天花板，图集 4096 tile 才是）',
      65535 - 480 + 1 === 65056,
      `${65535 - 480 + 1}`,
    );
    ok(
      '内置 + 插件合并后无重复 id',
      (() => {
        const all = new Set([...builtin.map((d) => d.id), ...ids]);
        return all.size === builtin.length + ids.length;
      })(),
    );

    // ---- mod 方块自动分配器预算（命名空间注册，P0）----
    // 分配器从 480 起、上限 65535：区块数据是 Uint16Array，超过 65535 会被静默截断，
    // 因此 MAX_BLOCK_ID 是唯一的硬边界（内置段 1~479 已被历次内容更新占满，含雪层变体、潮涌核心 / 信标、466~472 流水与 473~479 灌木丛与草丛）。
    const { MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY, MAX_BLOCK_ID } = await import('../src/world/blocks');
    ok('分配器起点为 480', MOD_BLOCK_ID_START === 480, `${MOD_BLOCK_ID_START}`);
    ok('分配器上限为 65535（16 位）', MAX_BLOCK_ID === 65535, `${MAX_BLOCK_ID}`);
    ok('分配器槽位共 65056 个（480~65535）', MOD_BLOCK_ID_CAPACITY === 65535 - 480 + 1, `${MOD_BLOCK_ID_CAPACITY}`);

    const modInput = (name) => ({
      name,
      label: name,
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: { top: 'stone', bottom: 'stone', side: 'stone' },
    });
    const modReg = new BlockRegistry();
    registerBuiltinBlocks(modReg);
    const { registerSnowLayerVariants } = await import('../src/world/snowLayer');
    registerSnowLayerVariants(modReg);
    const autoIds = [];
    for (let i = 0; i < MOD_BLOCK_ID_CAPACITY; i++) autoIds.push(modReg.register(modInput(`my_mod:b${i}`)).id);
    ok(
      '内置 + 雪层变体 + 潮涌核心 / 信标 + 行星式 + 溶洞 + 岩浆湖洞与熔岩喷涌注册后 mod 分配从 480 开始',
      autoIds[0] === 480,
      `${autoIds[0]}`,
    );
    ok('65056 个 mod 方块占满 480~65535', autoIds[MOD_BLOCK_ID_CAPACITY - 1] === 65535, `${autoIds.at(-1)}`);
    ok(
      'mod 分配 id 唯一且全部落在 480~65535',
      new Set(autoIds).size === MOD_BLOCK_ID_CAPACITY && autoIds.every((id) => id >= 480 && id <= 65535),
      `${Math.min(...autoIds)}~${Math.max(...autoIds)}`,
      'mod 分配 id 唯一且全部落在 480~65535',
      new Set(autoIds).size === MOD_BLOCK_ID_CAPACITY && autoIds.every((id) => id >= 480 && id <= 65535),
    );
    ok(
      '槽位用尽后第 65057 个 mod 方块抛错（预算耗尽）',
      (() => {
        try {
          modReg.register(modInput('my_mod:overflow'));
          return false;
        } catch (e) {
          return /mod 方块 id 已用尽/.test(String(e && e.message));
        }
      })(),
    );
    ok(
      '内置 + 插件注册后 1..259 无任何空 id',
      (() => {
        const modReg2 = new BlockRegistry();
        registerBuiltinBlocks(modReg2);
        const used = new Set(modReg2.all().map((d) => d.id));
        for (const p of EXPANSION_PLANTS) used.add(p.id);
        for (let i = 1; i <= 259; i++) if (!used.has(i)) return false;
        return true;
      })(),
    );

    log(`\n全部通过：${passed} 项`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
