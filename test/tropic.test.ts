/**
 * 「热带风光」内容更新回归（1.6.4）。
 *
 * 纯逻辑、零 three/DOM，覆盖：
 *   1. 方块 id 预算段 230~255 完整性与关键属性（棕榈灯 / 提基火把光源、下落方沙、发光火山系）
 *   2. 热带群系：palm_beach / mangrove / volcano 自然出现，配置表驱动的地表与树木
 *   3. 树形：棕榈裸干伞骨冠、红树支柱根低冠（自然树 = 树苗树共用 buildTree）
 *   4. 中暑纯逻辑：environmentHeat / heatstrokeDue / HeatWaveSystem 四阶段确定性
 *   5. 实体与结构：蟹 / 鹦鹉行为树、热带配色板、火山遗迹模板
 *   6. 插件花卉：92~97 六种热带花的 trait 与 spawn 域
 */

import { describe, it } from 'vitest';

describe('tropic', () => {
  it('热带风光：方块段 / 群系 / 树形 / 中暑 / 结构 / 花卉', async () => {
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks, MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY, MAX_BLOCK_ID } =
      await import('../src/world/blocks');
    const { DefaultGenerator, BIOME_PROFILES } = await import('../src/world/generator');
    const { buildTree } = await import('../src/world/trees');
    const { environmentHeat, heatstrokeDue, HeatSystem } = await import('../src/world/heat');
    const { heatWaveAt, HeatWaveSystem } = await import('../src/world/heatWave');
    const { HEAT, HEAT_WAVE } = await import('../src/core/tuning');
    const { crabBehavior, parrotBehavior, beeBehavior } = await import('../src/ai/behaviors');
    const { STRUCTURE_PALETTES, TROPIC_RUIN_PALETTE, buildStructure, STRUCTURE_BLOCK_NAMES } = await import(
      '../src/world/structures'
    );
    const { EXPANSION_PLANTS, expansionBlockInput } = await import('../src/plugins/builtin/botanyContent');
    const { SurvivalState } = await import('../src/player/survival');
    const { EventBus } = await import('../src/core/events');

    let passed = 0;
    function ok(label: string, cond: unknown, detail = ''): void {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // == 热带风光：方块 id 预算段 230~255 ==
    const TROPIC_NAMES = [
      'palm_log',
      'palm_planks',
      'palm_leaves',
      'palm_sapling',
      'palm_wood',
      'thatch',
      'coconut',
      'split_coconut',
      'coconut_fiber',
      'mangrove_log',
      'mangrove_leaves',
      'mangrove_roots',
      'mangrove_mud',
      'black_sand',
      'volcanic_rock',
      'volcanic_scoria',
      'sulfur_block',
      'magma_crust',
      'conch',
      'star_sand',
      'driftwood',
      'tropical_grass',
      'palm_lantern',
      'volcano_vent',
      'tiki_torch',
      'mangrove_sapling',
    ];
    ok(
      '热带风光段 26 个方块 id 230~255 连续无空洞',
      TROPIC_NAMES.every((n, i) => reg.byNameGet(n)?.id === 230 + i),
    );
    // 草原生态 291~294、山地之王 / 遥远的地平线 295~306、铜矿工艺 315~332、农夫乐事 333~348、原版体验还原工程 349~357、绘画台 358、村民职业与工作站 359~364、动态海洋 365~376 后，起点顺延到 377
    ok(
      '历次内容用满 230~306、铜矿工艺 315~332、农夫乐事 333~348、原版体验还原工程 349~357、绘画台 358、村民职业与工作站 359~364、动态海洋 365~376、箱子 377、附魔台与铁砧 378~379、薄雪层 380~387、潮涌核心 388、信标 389、行星式 390~425、溶洞 426~457、岩浆 458~465、流水 466~472、灌木丛与草丛 473~479 后 mod 分配器起点后移到 480、容量 65056',
      MOD_BLOCK_ID_START === 480 && MAX_BLOCK_ID === 65535 && MOD_BLOCK_ID_CAPACITY === 65056,
    );
    ok('棕榈灯 14 级光源（海滩小屋主光源）', reg.byNameGet('palm_lantern')?.lightEmission === 14);
    ok(
      '提基火把十字面 14 级光源',
      reg.byNameGet('tiki_torch')?.lightEmission === 14 && reg.byNameGet('tiki_torch')?.shape === 'cross',
    );
    ok(
      '火山喷气口 6 级微光且掉火山岩',
      reg.byNameGet('volcano_vent')?.lightEmission === 6 &&
        reg.byNameGet('volcano_vent')?.drops[0]?.name === 'volcanic_rock',
    );
    ok('熔岩壳 3 级微光（熔岩坑余温）', reg.byNameGet('magma_crust')?.lightEmission === 3);
    ok(
      '黑沙 / 星砂保留下落方块语义（falling）',
      reg.byNameGet('black_sand')?.falling === true && reg.byNameGet('star_sand')?.falling === true,
    );
    ok(
      '棕榈叶掉椰子 / 树苗（资源循环入口）',
      reg.byNameGet('palm_leaves')?.drops.some((d) => d.name === 'coconut') &&
        reg.byNameGet('palm_leaves')?.drops.some((d) => d.name === 'palm_sapling'),
    );

    // == 热带群系：配置表 + seed 实证扫描 ==
    ok('3 个热带群系配置表齐全', !!BIOME_PROFILES.palm_beach && !!BIOME_PROFILES.mangrove && !!BIOME_PROFILES.volcano);
    ok(
      '棕榈岛滩：沙面 + 棕榈树 + 星砂贴面',
      BIOME_PROFILES.palm_beach.surface === 'sand' &&
        BIOME_PROFILES.palm_beach.trees?.some((t) => t.species === 'palm') &&
        BIOME_PROFILES.palm_beach.shallowPatch?.name === 'star_sand',
    );
    ok(
      '红树林：泥面 + 红树 + 浮萍漂浮',
      BIOME_PROFILES.mangrove.surface === 'mangrove_mud' &&
        BIOME_PROFILES.mangrove.trees?.some((t) => t.species === 'mangrove') &&
        BIOME_PROFILES.mangrove.floaters?.some((f) => f.name === 'duckweed'),
    );
    ok(
      '火山岛：黑沙面 + 火山岩地层 + 无树',
      BIOME_PROFILES.volcano.surface === 'black_sand' &&
        BIOME_PROFILES.volcano.filler === 'volcanic_rock' &&
        BIOME_PROFILES.volcano.strata?.some((s) => s === 'volcanic_scoria') === true &&
        BIOME_PROFILES.volcano.trees === undefined,
    );
    {
      const gen = new DefaultGenerator(20261204, reg, { densityTerrain: false });
      const counts: Record<string, number> = {};
      for (let x = -480; x <= 480; x += 6) {
        for (let z = -480; z <= 480; z += 6) {
          const b = gen.biomeAt(x, z);
          counts[b] = (counts[b] ?? 0) + 1;
        }
      }
      ok(
        '固定 seed 下 3 个热带群系都有自然实例',
        (counts.palm_beach ?? 0) > 0 && (counts.mangrove ?? 0) > 0 && (counts.volcano ?? 0) > 0,
        `palm_beach=${counts.palm_beach ?? 0} mangrove=${counts.mangrove ?? 0} volcano=${counts.volcano ?? 0}`,
      );
      // 抢占台账：旧群系坐标零扰动——同级联下温暖带群系仍出现
      ok(
        '既有群系未被清空（plains / forest / desert 仍在）',
        (counts.plains ?? 0) > 0 && (counts.forest ?? 0) > 0 && (counts.desert ?? 0) > 0,
      );
    }

    // == 树形：palm / mangrove（自然树 = 树苗树共用 buildTree） ==
    {
      const rng = () => 0.42;
      const palm = buildTree('palm', rng, 6);
      const palmLogs = palm.filter((b) => b.kind === 'log');
      const palmLeaves = palm.filter((b) => b.kind === 'leaves');
      ok('棕榈：裸干 + 顶部散开的稀疏叶冠', palmLogs.length === 6 && palmLeaves.length > 0 && palmLeaves.length < 20);
      ok(
        '棕榈：叶冠集中在树干顶部两层',
        palmLeaves.every((b) => b.dy >= 5),
      );
      const mangrove = buildTree('mangrove', rng, 5);
      const roots = mangrove.filter((b) => b.kind === 'log' && (b.dx !== 0 || b.dz !== 0));
      ok('红树：基部有支柱根（非中轴的斜向原木）', roots.length > 0);
      ok(
        '红树：低矮宽冠',
        mangrove.filter((b) => b.kind === 'leaves').every((b) => b.dy >= 3),
      );
    }

    // == 中暑纯逻辑 ==
    ok('低温列无热应激', environmentHeat(0.3, 1, false, false) === 0);
    ok('「天气与季节」关闭后无热应激', environmentHeat(0.9, 1, false, false, false) === 0);
    ok('高温列正午满日晒有热应激', environmentHeat(0.9, 1, false, false) > 0);
    ok('夜晚无热应激（daylight=0）', environmentHeat(0.9, 0, false, false) === 0);
    ok('树荫下热应激大幅衰减', environmentHeat(0.9, 1, true, false) < environmentHeat(0.9, 1, false, false));
    ok('泡水清零热应激', environmentHeat(0.9, 1, false, true) === 0);
    ok(
      '热浪叠加额外惩罚',
      environmentHeat(0.9, 1, false, false, true, 1) > environmentHeat(0.9, 1, false, false, true, 0),
    );
    ok('无惩罚不中暑', heatstrokeDue(999, 0) === false);
    ok(
      '达到间隔才中暑',
      heatstrokeDue(HEAT.damageInterval - 0.1, 1) === false && heatstrokeDue(HEAT.damageInterval, 1) === true,
    );
    ok('热浪期间隔缩短', heatstrokeDue(HEAT.damageInterval - 0.1, 1, 1) === true);
    {
      // 确定性：同 seed + 同游戏日恒定；关闭后归平静
      const a = heatWaveAt(1234, 10);
      const b = heatWaveAt(1234, 10);
      const c = heatWaveAt(1234, 11);
      ok('热浪快照由 seed + 游戏日确定性复现', a.phase === b.phase && a.intensity === b.intensity);
      ok('不同游戏日阶段可推进', a.day === 10 && c.day === 11);
      ok('热浪周期四阶段齐备', ['calm', 'warning', 'active', 'fading'].includes(a.phase));
    }
    {
      // HeatSystem 节拍：暴晒满间隔后触发一次中暑回调
      const events = new EventBus();
      const survival = new SurvivalState(events, reg, undefined);
      survival.mode = 'survival';
      let hurt = 0;
      const heat = new HeatSystem({
        survival,
        observe: () => ({ temperature: 0.9, daylight: 1, sheltered: false, inWater: false, enabled: true, wave: 0 }),
        hurt: (amount, cause, kind) => {
          hurt++;
          ok(`中暑回调 ${amount} ${cause} ${kind}`, amount === HEAT.damage && kind === 'overheat');
        },
      });
      heat.update(HEAT.damageInterval + 0.1);
      ok('暴晒满间隔触发一次中暑', hurt === 1, `${hurt}`);
    }
    {
      const events = new EventBus();
      const wave = new HeatWaveSystem({ seed: 7, getTime: () => ({ dayCount: 0 }), events });
      wave.forced = 'active';
      wave.update(10); // 大 dt 让指数逼近饱和到目标强度（帧率无关）
      ok(
        'HeatWaveSystem 强制钩子生效（强度达下限）',
        wave.current.phase === 'active' && wave.current.intensity >= HEAT_WAVE.minIntensity,
      );
    }

    // == 实体行为树与结构 ==
    ok(
      '蟹行为树是慢速 Wander',
      (crabBehavior as { root: { nodeType: string; speed: number } }).root.nodeType === 'Wander' &&
        (crabBehavior as { root: { speed: number } }).root.speed === 0.9,
    );
    ok(
      '鹦鹉行为树是飞行漫游',
      (parrotBehavior as { root: { nodeType: string; speed: number } }).root.nodeType === 'Wander' &&
        (parrotBehavior as { root: { speed: number } }).root.speed === 1.8,
    );
    ok('蜜蜂行为树保持不变（回归对照）', (beeBehavior as { root: { nodeType: string } }).root.nodeType === 'BeeForage');
    ok(
      '棕榈岛滩 / 红树林有热带配色板（海滩小屋）',
      STRUCTURE_PALETTES.palm_beach?.roof === 'thatch' && STRUCTURE_PALETTES.mangrove?.wall === 'mangrove_log',
    );
    ok(
      '火山遗迹配色板：火山岩 + 熔岩壳 + 棕榈灯',
      TROPIC_RUIN_PALETTE.wall === 'volcanic_rock' &&
        TROPIC_RUIN_PALETTE.accent === 'magma_crust' &&
        TROPIC_RUIN_PALETTE.light === 'palm_lantern',
    );
    {
      const ruin = buildStructure('tropical_ruin', TROPIC_RUIN_PALETTE);
      ok('火山遗迹模板 7×7 残垣', ruin.width === 7 && ruin.depth === 7 && ruin.blocks.length > 30);
      ok(
        '火山遗迹只引用账本内方块（STRUCTURE_BLOCK_NAMES 无漂移）',
        ruin.blocks.every((b) => STRUCTURE_BLOCK_NAMES.has(b.block)),
      );
    }

    // == 插件热带花卉（92~97 历史洞位） ==
    {
      const flowers = EXPANSION_PLANTS.filter((p) => p.id >= 92 && p.id <= 97);
      ok('插件热带花卉 6 种（id 92~97）', flowers.length === 6, flowers.map((f) => `${f.name}=${f.id}`).join(','));
      ok(
        '6 种花都是 flower trait 且掉花蜜',
        flowers.every((f) => f.trait.flower === true && !!f.trait.harvest),
      );
      ok(
        '花的 spawn 域只落在热带群系',
        flowers.every((f) => Object.keys(f.spawn).every((b) => ['palm_beach', 'mangrove', 'volcano'].includes(b))),
      );
      ok(
        '注册输入携带显式 id 且为十字面',
        flowers.every((f) => expansionBlockInput(f).id === f.id && expansionBlockInput(f).shape === 'cross'),
      );
    }

    console.log(`  ✓ tropic ${passed} 项`);
  });
});
