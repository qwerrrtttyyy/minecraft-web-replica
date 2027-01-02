/**
 * 迁移自 test/botany-rules-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('botany-rules', () => {
  it('全部断言', async () => {
    /**
     * 生态扩展点回归（v1.4.3）。
     * 运行：node test/botany-rules-check.cjs（需先 npm run test:snapshot）
     *
     * 覆盖：
     * - 6 种扩展植物的 id 契约（120~125 末位追加、旧 id 不动、三类代谢）
     * - PlantRuleRegistry 的注册 / 动态解析 / 多规则命中 / 按 owner 注销
     * - botany:register 权限裁剪（写拦截、读保留）
     * - 4 条规则的纯函数行为（确定性 fake ctx，不依赖概率收敛）
     * - Botany 集成：插件规则确实被兜底分派，注销后立即失效
     * - 自然生成选种的确定性与群系 / 临水约束
     * - 未安装插件时内置生态路径不受影响
     */
    const assert = await import('node:assert');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { World } = await import('../src/world/world');
    const { Botany } = await import('../src/world/botany');
    const { PlantRuleRegistry } = await import('../src/world/plantRules');
    const { LITTER_DECAY_TICKS, LITTER_NUTRIENT_PER_UNIT, emptyLitter, addLitter, cycleLitterAt, litterCount } =
      await import('../src/world/litter');
    const { EventService } = await import('../src/services/events/EventService');
    const { scopeAPI } = await import('../src/services/plugins/PluginService');
    const {
      EXPANSION_PLANT_COUNT,
      EXPANSION_PLUGIN_ID,
      EXPANSION_PLANTS,
      EXPANSION_RULES,
      SPAWN_ROLL_CEILING,
      expansionBlockInput,
      planSpawn,
      spawnHash,
      windDirection,
    } = await import('../src/plugins/builtin/botanyContent');
    const { CHUNK_SIZE: CS } = await import('../src/core/types');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    /** 与 botany-check.cjs 同构的平坦世界：y=20 草方块，biomeAt 可动态切换 */
    function makeWorld(seed = 20261115) {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      const ids = {
        bedrock: reg.byNameGet('bedrock').id,
        stone: reg.byNameGet('stone').id,
        dirt: reg.byNameGet('dirt').id,
        grass: reg.byNameGet('grass').id,
      };
      const generator = {
        seed,
        surfaceHeight: () => 20,
        biomeAt: () => 'plains',
        generateChunk(_cx, _cz, data) {
          const idx = (x, y, z) => (y * CS + z) * CS + x;
          for (let z = 0; z < CS; z++) {
            for (let x = 0; x < CS; x++) {
              data[idx(x, 0, z)] = ids.bedrock;
              for (let y = 1; y <= 18; y++) data[idx(x, y, z)] = ids.stone;
              data[idx(x, 19, z)] = ids.dirt;
              data[idx(x, 20, z)] = ids.grass;
            }
          }
        },
      };
      const events = new EventService();
      const world = new World(reg, generator, events);
      world.ensureChunk(0, 0);
      const id = (n) => {
        const def = reg.byNameGet(n);
        assert.ok(def, `缺少方块 ${n}`);
        return def.id;
      };
      const botany = new Botany(world, reg, seed, events, { interval: 0.35, attempts: 1, radius: 8 });
      return { reg, events, world, botany, id, generator };
    }

    /** 模拟插件装配：注册方块 → 注册特性 → 注册规则 */
    function install(t) {
      for (const p of EXPANSION_PLANTS) {
        t.reg.register(expansionBlockInput(p));
        t.botany.registerTrait(p.name, p.trait);
      }
      for (const rule of EXPANSION_RULES) t.botany.registerRule(rule);
    }

    /** 纯函数规则用的确定性上下文 */
    function fakeCtx(overrides = {}) {
      const calls = { boost: [], grow: [], write: [] };
      const ctx = {
        x: 5,
        y: 21,
        z: 5,
        id: 139,
        daylight: 1,
        rng: () => 0,
        energy: () => 100,
        boost: (...a) => calls.boost.push(a),
        canGrow: () => true,
        supported: () => true,
        grow: (...a) => {
          calls.grow.push(a);
          return true;
        },
        write: (...a) => {
          calls.write.push(a);
          return true;
        },
        get: () => 0,
        isSolid: () => false,
        biome: () => 'plains',
        surface: () => 20,
        season: () => 'spring',
        weather: () => 'clear',
        // 愿春风永续：规则可读风场；未注入 Provider 的测试统一给中性采样
        wind: () => ({ dx: 1, dz: 0, strength: 0.6, gust: 0 }),
        day: () => 3,
        soil: () => 100,
        enrichSoil: () => {},
        neighbors: (x, y, z) => [
          [x + 1, y, z],
          [x - 1, y, z],
          [x, y, z + 1],
          [x, y, z - 1],
          [x, y + 1, z],
          [x, y - 1, z],
        ],
        ...overrides,
      };
      return { ctx, calls };
    }

    function fakeApi() {
      return {
        registerBlock() {},
        registerTile() {},
        registerEntity() {},
        setGenerator() {},
        emit() {},
        world: { getBlock: () => 0, setBlock: () => true },
        tnt: { ignite() {} },
        entities: { spawn() {} },
        player: { teleport() {}, setFly() {}, break() {}, place() {} },
        survival: { setMode() {}, respawn() {}, give() {}, damage() {}, heal() {} },
        save: { import() {}, setProvider() {} },
        blocks: { register() {}, get: (v) => v },
        botany: {
          registerPlant() {},
          unregisterPlant() {},
          registerRule() {},
          unregisterRules: () => 0,
          listRules: () => [],
          stats: () => ({}),
        },
      };
    }

    log('\n[1] 扩展植物 id 契约');
    {
      const t = makeWorld();
      ok(
        '内置方块为 436 种（141 基线 + 内容植物扩充 11 + 铜 / 树种 5 + 砂岩家族 4 + 矿产扩充 3 + 簇花 1 + 极寒冰 3 + 深邃之海 29 + 热带风光 26 + 荒芜的大陆 25 + 沙漠与绿洲 10 + 草原生态 4 + 山地之王 8 + 遥远的地平线 4 + 铜矿工艺与青铜时代 18 + 农夫乐事 16 + 原版体验还原工程 9 + 绘画台 1 + 村民职业与工作站 6 + 动态海洋 12 + 基础体验还原 1 + 附魔台与铁砧 2 + 薄雪层 1 + 潮涌核心 1 + 信标 1 + 行星式内容更新 36 + 溶洞更新 32 + 岩浆湖洞与熔岩喷涌 8 + 流水 7 + 灌木丛与草丛 7），插件未挤占内置表',
        t.reg.all().length === 436,
        `${t.reg.all().length}`,
      );
      ok(
        '内置最大 id 为 479（附魔台 378 / 铁砧 379 / 薄雪层 380~387、潮涌核心 388、信标 389、行星式内容更新 390~425、溶洞更新 426~457、岩浆湖洞与熔岩喷涌 458~465、流水 466~472、灌木丛与草丛 473~479，333~348 农夫乐事、349 床、350~355 农作物、356~357 西瓜、358 绘画台、359~364 村民职业与工作站、365~376 动态海洋、377 箱子，92~97 与 159~164、181~188、190~197 为插件植物、189 为簇花、256~280 为荒芜的大陆段、281~290 沙漠与绿洲、291~294 草原生态、295~306 山地之王 / 遥远的地平线、315~332 铜矿工艺与青铜时代）',
        Math.max(...t.reg.all().map((d) => d.id)) === 479,
      );
      ok(
        '砂岩家族 id 170~173 末位追加且不挤占插件植物',
        ['smooth_sandstone', 'chiseled_sandstone', 'cut_sandstone', 'red_sandstone'].every(
          (name, i) => t.reg.byNameGet(name)?.id === 170 + i,
        ),
      );
      install(t);
      ok(
        '28 种插件植物 id 92~97 / 159~164 / 181~184 / 185~188 / 190~197 保持固定（旧档不错位）',
        EXPANSION_PLANTS.every(
          (p, i) =>
            t.reg.byNameGet(p.name)?.id ===
            (i < 6
              ? 159 + i
              : i < 10
                ? 181 + (i - 6)
                : i < 14
                  ? 185 + (i - 10)
                  : i < 22
                    ? 190 + (i - 14)
                    : 92 + (i - 22)),
        ),
        EXPANSION_PLANTS.map((p) => `${p.name}=${t.reg.byNameGet(p.name).id}`).join(' '),
      );
      ok(
        '旧 id 未重排（black_wool=44 / spruce_leaves=91 / glow_fern=147）',
        t.reg.byNameGet('black_wool').id === 44 &&
          t.reg.byNameGet('spruce_leaves').id === 91 &&
          t.reg.byNameGet('glow_fern').id === 147,
      );
      ok(
        '全部 id ≤ 65535（Uint16Array 存储安全）',
        EXPANSION_PLANTS.every((p) => t.reg.byNameGet(p.name).id <= 65535),
      );
      ok('覆盖 solar / hydro / fungal 三类代谢', new Set(EXPANSION_PLANTS.map((p) => p.trait.metabolism)).size === 3);
      ok(
        '扩展方块均为 cross 且非实心',
        EXPANSION_PLANTS.every((p) => {
          const d = t.reg.byNameGet(p.name);
          return d.shape === 'cross' && !d.solid;
        }),
      );
      ok(
        'crossHeight 已转发到注册的方块定义（mesher / atlas 消费）',
        EXPANSION_PLANTS.every((p) => t.reg.byNameGet(p.name)?.crossHeight === p.crossHeight),
      );
      ok('EXPANSION_PLANT_COUNT 与数据一致', EXPANSION_PLANT_COUNT === 28, `${EXPANSION_PLANT_COUNT}`);
    }

    log('\n[2] 规则注册表契约');
    {
      const t = makeWorld();
      install(t);
      const r = new PlantRuleRegistry((n) => t.reg.byNameGet(n)?.id ?? 0);
      const a = { id: 'a', owner: 'o', plants: ['thistle'], tick: () => false };
      const b = { id: 'b', owner: 'o', plants: ['thistle'], tick: () => false };
      r.register(a);
      r.register(b);
      assert.throws(() => r.register(a), /重复注册/);
      assert.throws(() => r.register({ id: '', owner: 'o', plants: ['x'], tick: () => false }), /字段不完整/);
      ok('重复 id 与字段缺失都会被拒绝', r.size === 2, `${r.size}`);
      ok('同一方块命中多条规则', r.ruleFor(159).length === 2, `${r.ruleFor(159).length}`);

      // 优先级：按 (priority, id) 双键稳定排序
      const pr = new PlantRuleRegistry((n) => t.reg.byNameGet(n)?.id ?? 0);
      pr.register({ id: 'zeta', owner: 'o', plants: ['thistle'], priority: 1, tick: () => false });
      pr.register({ id: 'alpha', owner: 'o', plants: ['thistle'], priority: 1, tick: () => false });
      pr.register({ id: 'first', owner: 'o', plants: ['thistle'], priority: -1, tick: () => false });
      const ordered = pr.ruleFor(159).map((rule) => rule.id);
      ok(
        '规则按 (priority, id) 双键稳定排序',
        ordered[0] === 'first' && ordered[1] === 'alpha' && ordered[2] === 'zeta',
        ordered.join(','),
      );
      ok(
        'list() 暴露 priority',
        pr.list().some((info) => info.priority === -1 && info.id === 'first'),
      );

      ok('按 owner 批量注销', r.unregister('o') === 2 && r.ruleFor(159).length === 0);

      // 动态解析：先注册引用「尚不存在方块」的规则，方块补齐后自动命中。
      // 230~255 已被热带风光用满，这里用独立注册表验证「按名称延迟解析」语义。
      const lateReg = new BlockRegistry();
      const late = new PlantRuleRegistry((n) => lateReg.byNameGet(n)?.id ?? 0);
      late.register({ id: 'late', owner: 'late', plants: ['future_plant'], tick: () => false });
      ok('注册时方块尚未存在 → 不命中', late.ruleFor(1).length === 0);
      const futurePlant = lateReg.register({
        name: 'future_plant',
        label: '未来植物',
        shape: 'cross',
        solid: false,
        opaque: false,
        liquid: false,
        transparentPass: false,
        lightEmission: 0,
        hardness: 0,
        sound: 'plant',
        tiles: { top: 'x', bottom: 'x', side: 'x' },
      });
      ok('方块补齐后按名称重新解析即命中', late.ruleFor(futurePlant.id).length === 1);
    }

    log('\n[3] botany:register 权限裁剪');
    {
      const denied = scopeAPI(fakeApi(), []);
      assert.throws(() => denied.botany.registerPlant('thistle', {}), /botany:register/);
      assert.throws(() => denied.botany.registerRule({}), /botany:register/);
      assert.throws(() => denied.botany.unregisterRules('x'), /botany:register/);
      assert.throws(() => denied.world.decorate(1, 2, 3, 4), /world:write/);
      ok('未声明权限时 botany 写入口与 decorate 全部拦截', true);
      ok(
        '读能力保留（listRules / stats）',
        Array.isArray(denied.botany.listRules()) && typeof denied.botany.stats() === 'object',
      );
      const allowed = scopeAPI(fakeApi(), ['botany:register']);
      assert.doesNotThrow(() => allowed.botany.registerRule({}));
      assert.doesNotThrow(() => allowed.botany.registerPlant('x', {}));
      ok('声明权限后放行', true);
    }

    log('\n[4] 三条规则的确定性行为');
    {
      const [pollination, nocturnal, frostline] = EXPANSION_RULES;
      ok(
        '规则数量与 owner 正确',
        EXPANSION_RULES.length === 16 && EXPANSION_RULES.every((r) => r.owner === EXPANSION_PLUGIN_ID),
      );

      {
        const { ctx, calls } = fakeCtx({ get: () => 93 });
        pollination.tick(ctx);
        ok(
          '异花传粉：邻近异种植物时加能 6',
          calls.boost.length === 1 && calls.boost[0][3] === 6,
          JSON.stringify(calls.boost),
        );
      }
      {
        const { ctx, calls } = fakeCtx();
        pollination.tick(ctx);
        ok('异花传粉：无邻居不误加能', calls.boost.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ get: () => 93, rng: () => 0.9 });
        pollination.tick(ctx);
        ok('异花传粉：概率门控生效', calls.boost.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ daylight: 0.1, isSolid: () => true });
        const changed = nocturnal.tick(ctx);
        ok(
          '夜间蔓延：暗光 + 蓄能充足时向空地扩散',
          changed === true && calls.grow.length === 1 && calls.grow[0][4] === 'spread',
          JSON.stringify(calls.grow),
        );
      }
      {
        const { ctx, calls } = fakeCtx({ daylight: 0.9, isSolid: () => true });
        ok('夜间蔓延：白天不触发', nocturnal.tick(ctx) === false && calls.grow.length === 0);
        {
          const { ctx, calls } = fakeCtx({ daylight: 0.3, isSolid: () => true });
          ok('夜间蔓延：黄昏也不触发（收敛保护）', nocturnal.tick(ctx) === false && calls.grow.length === 0);
        }
      }
      {
        const { ctx, calls } = fakeCtx({ daylight: 0.1, energy: () => 10, isSolid: () => true });
        ok('夜间蔓延：能量不足不触发', nocturnal.tick(ctx) === false && calls.grow.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ biome: () => 'alpine' });
        ok('霜线：高山近地表存活', frostline.tick(ctx) === false && calls.write.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx();
        ok(
          '霜线：非高山整列枯萎',
          frostline.tick(ctx) === true &&
            calls.write.length === 1 &&
            calls.write[0][3] === 0 &&
            calls.write[0][4] === 'decay',
          JSON.stringify(calls.write),
        );
      }
      {
        const { ctx, calls } = fakeCtx({ biome: () => 'alpine', y: 5 });
        ok('霜线：高山但远离地表也枯萎', frostline.tick(ctx) === true && calls.write.length === 1);
      }
    }

    log('\n[5] Botany 集成与注销');
    {
      const t = makeWorld();
      install(t);
      ok(
        '16 条规则已注册',
        t.botany.listRules().length === 16,
        t.botany
          .listRules()
          .map((r) => r.id)
          .join(', '),
      );

      t.world.setBlock(5, 21, 5, t.id('thistle'));
      t.botany.setEnergy(5, 21, 5, 40);
      ok('registerTrait 让扩展植物进入能量体系', t.botany.energyAt(5, 21, 5) === 40);
      for (let i = 0; i < 5; i++) t.botany.tickAt(5, 21, 5, 1);
      ok('白天持续蓄能', t.botany.energyAt(5, 21, 5) > 40, `energy=${t.botany.energyAt(5, 21, 5)}`);

      t.world.setBlock(6, 21, 6, t.id('frost_bloom'));
      t.botany.setEnergy(6, 21, 6, 100);
      ok(
        '霜线规则经 Botany 兜底分派生效（ plains 枯萎）',
        t.botany.tickAt(6, 21, 6, 1) === true && t.world.getBlock(6, 21, 6) === 0,
      );

      ok('按 owner 注销 16 条规则', t.botany.unregisterRules(EXPANSION_PLUGIN_ID) === 16);
      ok('注销后规则表为空', t.botany.listRules().length === 0);
      t.world.setBlock(7, 21, 7, t.id('frost_bloom'));
      t.botany.setEnergy(7, 21, 7, 100);
      ok(
        '注销后植物不再被改动（退回静态装饰）',
        t.botany.tickAt(7, 21, 7, 1) === false && t.world.getBlock(7, 21, 7) === t.id('frost_bloom'),
      );
    }

    log('\n[6] 扩展上下文（day / season / weather / soil）与 enrichSoil');
    {
      const t = makeWorld();
      install(t);
      const seen = {};
      t.botany.registerRule({
        id: 'test:env-probe',
        owner: 'test',
        plants: ['thistle'],
        tick(ctx) {
          seen.day = ctx.day();
          seen.season = ctx.season();
          seen.weather = ctx.weather();
          seen.soil = ctx.soil(ctx.x, ctx.y - 1, ctx.z);
          ctx.enrichSoil(ctx.x, ctx.y - 1, ctx.z, 20);
          return false;
        },
      });
      t.world.setBlock(9, 21, 9, t.id('thistle'));
      t.botany.setNutrient(9, 20, 9, 30);
      t.botany.tickAt(9, 21, 9, 1);
      ok(
        '扩展上下文可读 day / season / weather',
        seen.day === 0 && seen.season === 'spring' && seen.weather === 'clear',
        JSON.stringify(seen),
      );
      ok(
        '扩展上下文可读 soil 且 enrichSoil 生效',
        seen.soil === 30 && t.botany.nutrientAt(9, 20, 9) === 50,
        `soil=${seen.soil} now=${t.botany.nutrientAt(9, 20, 9)}`,
      );
      ok('扩展规则按 owner 注销', t.botany.unregisterRules('test') === 1);
    }

    log('\n[6] 自然生成选种');
    {
      const hashA = spawnHash(3, 4, 2026);
      const hashB = spawnHash(3, 4, 2026);
      ok('同一 seed + 坐标哈希稳定', hashA === hashB);
      ok(
        '坐标 / seed 变化会改变哈希',
        spawnHash(3, 4, 2026) !== spawnHash(4, 3, 2026) && spawnHash(3, 4, 2026) !== spawnHash(3, 4, 2027),
      );
      ok('alpine 命中霜花', planSpawn('alpine', 0.001, false) === 'frost_bloom');
      ok('plains 命中蓟', planSpawn('plains', 0.001, false) === 'thistle');
      ok('未知群系不生成', planSpawn('unknown', 0.001, false) === null);
      ok('临水约束：无水时跳过香蒲，命中后续旱生植物', planSpawn('plains', 0.009, false) === 'climbing_vine');
      ok('临水约束：roll 达到上界即落空', planSpawn('plains', SPAWN_ROLL_CEILING, false) === null);
      ok('临水约束：有水时命中香蒲', planSpawn('plains', 0.009, true) === 'cattail');
      ok('大 roll 不命中任何植物', planSpawn('plains', 0.9, true) === null);
      ok(
        'roll 达到上界即短路（插件预过滤契约）',
        planSpawn('beach', SPAWN_ROLL_CEILING, true) === null && SPAWN_ROLL_CEILING === 0.06,
      );
    }

    log('\n[7] 内置生态不受影响');
    {
      const t = makeWorld();
      ok('未安装插件时规则表为空', t.botany.listRules().length === 0);
      t.world.setBlock(5, 21, 5, t.id('poppy'));
      ok('内置花卉仍走原分支且不会抛错', typeof t.botany.tickAt(5, 21, 5, 1) === 'boolean');
    }

    log('\n[8] 插件植物接入 7 个新群系（spawn 权重）');
    {
      const byName = Object.fromEntries(EXPANSION_PLANTS.map((p) => [p.name, p]));
      // 设计表逐值：只在既有 6 种植物的 spawn map 追加新群系键
      const EXPECTED_SPAWN = {
        thistle: { jungle: 0.006, bamboo_grove: 0.004, dark_forest: 0.004, birch_forest: 0.004, mushroom_grove: 0.003 },
        cattail: { jungle: 0.008, bamboo_grove: 0.012, mushroom_grove: 0.006 },
        glow_mushroom: {
          mushroom_grove: 0.012,
          dark_forest: 0.008,
          jungle: 0.005,
          snowy_taiga: 0.004,
          birch_forest: 0.003,
        },
        frost_bloom: { snowy_tundra: 0.014, snowy_taiga: 0.008 },
        ember_fern: { jungle: 0.006, dark_forest: 0.006, bamboo_grove: 0.004, mushroom_grove: 0.005 },
        moonlotus: { jungle: 0.006, bamboo_grove: 0.006, mushroom_grove: 0.004 },
      };
      const missing = [];
      for (const [name, weights] of Object.entries(EXPECTED_SPAWN)) {
        for (const [biome, weight] of Object.entries(weights)) {
          if (byName[name]?.spawn[biome] !== weight) missing.push(`${name}@${biome}=${weight}`);
        }
      }
      ok('6 个插件植物在 7 个新群系的 spawn 权重逐值落盘', missing.length === 0, missing.join(' '));
      ok(
        '插件植物为 28 种且 id 序列固定（159~164 / 181~188 / 190~197 / 92~97 热带洞位）',
        EXPANSION_PLANTS.length === 28 &&
          EXPANSION_PLANTS.map((p) => p.id).join(',') ===
            '159,160,161,162,163,164,181,182,183,184,185,186,187,188,190,191,192,193,194,195,196,197,92,93,94,95,96,97' &&
          EXPANSION_PLANTS.every((p) => p.id <= 197 || (p.id >= 92 && p.id <= 97)),
      );
      ok(
        '新群系可由 planSpawn 命中插件植物',
        planSpawn('snowy_tundra', 0.001, false) === 'frost_bloom' && planSpawn('jungle', 0.001, false) === 'thistle',
      );
    }

    log('\n[9] 四种新机制的确定性断言（T2）');
    {
      const ruleOf = (suffix) => EXPANSION_RULES.find((r) => r.id === `core:botany-expansion:${suffix}`);
      const climbing = ruleOf('climbing');
      const parasitism = ruleOf('parasitism');
      const wind = ruleOf('wind_dispersal');
      const circadian = ruleOf('circadian_phase');
      /** 固定 seed 的线性同余序列：同 seed 必然同序列，用来断言「十次一致」 */
      const seededRng = (seed) => () => {
        seed = (seed * 1824525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      ok(
        '新增 4 条规则均已注入且 owner 一致',
        [climbing, parasitism, wind, circadian].every(Boolean) &&
          [climbing, parasitism, wind, circadian].every((r) => r.owner === EXPANSION_PLUGIN_ID),
      );
      ok(
        '缢丝花 priority = -1（框架越小越先，先于默认 0 的传粉规则）',
        parasitism.priority === -1,
        `priority=${parasitism.priority}`,
      );

      // ---- 攀墙藤：有墙才长 / 向上长 / 高度上限 / 随机门槛 / 确定性 ----
      {
        const { ctx, calls } = fakeCtx({ id: 181, isSolid: (x) => x === 4 });
        const changed = climbing.tick(ctx);
        ok(
          '攀墙藤：有实心墙 + 能量足 → 向上 grow 一次',
          changed === true && calls.grow.length === 1 && calls.grow[0].slice(0, 5).join(',') === '5,22,5,181,grow',
          JSON.stringify(calls.grow),
        );
        ok(
          '攀墙藤：攀援成功后才给向光增益 +2',
          calls.boost.length === 1 && calls.boost[0][3] === 2,
          JSON.stringify(calls.boost),
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 181 });
        ok(
          '攀墙藤：无墙时不生长（退化为矮丛，不横向蔓延）',
          climbing.tick(ctx) === false && calls.grow.length === 0 && calls.boost.length === 0,
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 181, y: 26, surface: () => 20, isSolid: () => true });
        ok('攀墙藤：到达 surface+6 高度上限后不再生长', climbing.tick(ctx) === false && calls.grow.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ id: 181, rng: () => 0.9, isSolid: () => true });
        ok('攀墙藤：随机门槛 >0.08 时不生长', climbing.tick(ctx) === false && calls.grow.length === 0);
      }
      {
        const run = () => {
          const { ctx, calls } = fakeCtx({
            id: 181,
            rng: seededRng(2026),
            isSolid: () => true,
          });
          climbing.tick(ctx);
          return JSON.stringify(calls.grow);
        };
        const outcomes = Array.from({ length: 10 }, run);
        ok('攀墙藤：同 seed 十次结果完全一致', new Set(outcomes).size === 1, outcomes[0]);
      }

      // ---- 缢丝花：定点转移 / 宿主停吸 / 85 自限 / 无宿主 ----
      {
        const { ctx, calls } = fakeCtx({
          id: 182,
          get: (x) => (x === 6 ? 159 : 0),
          energy: (x) => (x === 6 ? 30 : 40),
        });
        parasitism.tick(ctx);
        ok(
          '缢丝花：宿主 -4 / 自身 +6',
          calls.boost.length === 2 && calls.boost[0][0] === 6 && calls.boost[0][3] === -4 && calls.boost[1][3] === 6,
          JSON.stringify(calls.boost),
        );
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 182,
          get: (x) => (x === 6 ? 159 : 0),
          energy: (x) => (x === 6 ? 15 : 40),
        });
        const changed = parasitism.tick(ctx);
        ok(
          '缢丝花：宿主能量 ≤15 时停吸并 write decay',
          changed === true && calls.boost.length === 0 && calls.write.length === 1 && calls.write[0][4] === 'decay',
          JSON.stringify(calls.write),
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 182, energy: () => 90 });
        ok(
          '缢丝花：无宿主且能量越过 bloom 时退回不开花营养体',
          parasitism.tick(ctx) === true && calls.write.length === 1 && calls.write[0][4] === 'decay',
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 182, energy: () => 60 });
        ok(
          '缢丝花：无宿主但未蓄满时零写入',
          parasitism.tick(ctx) === false && calls.write.length === 0 && calls.boost.length === 0,
        );
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 182,
          get: (x) => (x === 6 ? 159 : 0),
          energy: (x) => (x === 6 ? 30 : 85),
        });
        ok(
          '缢丝花：自身已到 85 上限时完全停止补能',
          parasitism.tick(ctx) === false && calls.boost.length === 0,
          JSON.stringify(calls.boost),
        );
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 182,
          get: (x) => (x === 6 ? 159 : 0),
          energy: (x) => (x === 6 ? 30 : 80),
        });
        parasitism.tick(ctx);
        ok(
          '缢丝花：自身 80 时只补 5（85 上限钳制生效）',
          calls.boost.length === 2 && calls.boost[1][3] === 5,
          JSON.stringify(calls.boost),
        );
      }

      // ---- 风信草：方向纯函数 / 只写下风 / 概率门控 / 确定性 ----
      {
        const a = windDirection('spring', 4);
        const b = windDirection('spring', 4);
        ok('风信草：同 season + day 风向恒定', a.dx === b.dx && a.dz === b.dz, `${a.dx},${a.dz}`);
        ok(
          '风信草：day%3!==0 时顺时针偏一格（春东 → 春南）',
          windDirection('spring', 3).dx === 1 &&
            windDirection('spring', 3).dz === 0 &&
            windDirection('spring', 4).dx === 0 &&
            windDirection('spring', 4).dz === 1,
        );
        const year = ['spring', 'summer', 'autumn', 'winter']
          .map((s) => {
            const d = windDirection(s, 3);
            return `${d.dx},${d.dz}`;
          })
          .join('|');
        ok('风信草：四季基准方位为 春东/夏南/秋西/冬北', year === '1,0|0,1|-1,0|0,-1', year);
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 183,
          day: () => 3,
          season: () => 'spring',
          isSolid: () => true,
          // 让 grow 返回 false，规则才会继续尝试 2 格，从而验证「1~2 格」的完整路径
          grow: (...a) => {
            calls.grow.push(a);
            return false;
          },
        });
        wind.tick(ctx);
        ok(
          '风信草：只在下风 1~2 格写入（春分日向东）',
          calls.grow.length === 2 &&
            calls.grow[0][0] === 6 &&
            calls.grow[1][0] === 7 &&
            calls.grow.every((g) => g[2] === 5 && g[4] === 'spread'),
          JSON.stringify(calls.grow),
        );
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 183,
          day: () => 3,
          season: () => 'spring',
          isSolid: () => true,
          get: (x) => (x > 5 ? 159 : 0),
        });
        ok('风信草：下风格被占时不向上风回退', wind.tick(ctx) === false && calls.grow.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({
          id: 183,
          day: () => 3,
          season: () => 'spring',
          isSolid: () => true,
          rng: () => 0.9,
        });
        ok('风信草：概率 >0.05 时不传播', wind.tick(ctx) === false && calls.grow.length === 0);
      }
      {
        const run = () => {
          const { ctx, calls } = fakeCtx({
            id: 183,
            day: () => 4,
            season: () => 'spring',
            isSolid: () => true,
            rng: seededRng(2026),
          });
          wind.tick(ctx);
          return JSON.stringify(calls.grow);
        };
        const outcomes = Array.from({ length: 10 }, run);
        ok('风信草：同 seed 十次结果完全一致', new Set(outcomes).size === 1, outcomes[0]);
      }

      // ---- 日晷花：四个相位互斥 / 阈值边界 / 夜间零写入 ----
      {
        const { ctx, calls } = fakeCtx({ id: 184, daylight: 0.2 });
        ok(
          '日晷花：黎明 [0.15,0.4) 只蓄能 +8，不写世界',
          circadian.tick(ctx) === false &&
            calls.boost.length === 1 &&
            calls.boost[0][3] === 8 &&
            calls.grow.length === 0 &&
            calls.write.length === 0,
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 184, daylight: 0.8, energy: () => 90 });
        ok(
          '日晷花：正午 ≥0.7 且蓄满才 ripen',
          circadian.tick(ctx) === true &&
            calls.write.length === 1 &&
            calls.write[0][4] === 'ripen' &&
            calls.boost.length === 0,
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 184, daylight: 0.8, energy: () => 60 });
        ok('日晷花：正午未蓄满时不成熟', circadian.tick(ctx) === false && calls.write.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ id: 184, daylight: 0.45, isSolid: () => true });
        ok(
          '日晷花：黄昏 [0.4,0.5) 低概率向邻格 spread',
          circadian.tick(ctx) === true &&
            calls.grow.length === 1 &&
            calls.grow[0][4] === 'spread' &&
            calls.boost.length === 0 &&
            calls.write.length === 0,
        );
      }
      {
        const { ctx, calls } = fakeCtx({ id: 184, daylight: 0.1 });
        ok(
          '日晷花：夜间 <0.15 休眠且零写入',
          circadian.tick(ctx) === false &&
            calls.boost.length === 0 &&
            calls.grow.length === 0 &&
            calls.write.length === 0,
        );
      }
      {
        /** 把一个 daylight 映射为实际触发的动作，便于逐点校验阈值 */
        const action = (light) => {
          const { ctx, calls } = fakeCtx({
            id: 184,
            daylight: light,
            energy: () => 100,
            isSolid: () => true,
          });
          circadian.tick(ctx);
          if (calls.boost.length) return 'boost';
          if (calls.write.length) return 'ripen';
          if (calls.grow.length) return 'spread';
          return 'none';
        };
        ok(
          '日晷花阈值边界：.15 黎明 / .4 黄昏 / .5 空档 / .7 正午',
          action(0.15) === 'boost' && action(0.4) === 'spread' && action(0.5) === 'none' && action(0.7) === 'ripen',
          [0.15, 0.4, 0.5, 0.7].map(action).join(','),
        );
      }

      // ---- 数据契约：id / 代谢 / 采集 key / 生成权重 ----
      {
        const ids = EXPANSION_PLANTS.map((p) => p.id);
        ok(
          '28 种扩展植物 id 159~197 / 92~97 唯一且 ≤65535',
          ids.length === 28 &&
            new Set(ids).size === 28 &&
            ids.every(
              (v, i) =>
                v ===
                  (i < 6
                    ? 159 + i
                    : i < 10
                      ? 181 + (i - 6)
                      : i < 14
                        ? 185 + (i - 10)
                        : i < 22
                          ? 190 + (i - 14)
                          : 92 + (i - 22)) && v <= 65535,
            ),
          ids.join(','),
        );
        const meta = EXPANSION_PLANTS.reduce((acc, p) => {
          acc[p.trait.metabolism] = (acc[p.trait.metabolism] ?? 0) + 1;
          return acc;
        }, {});
        ok(
          '三类代谢齐全且 solar / hydro / fungal 均 >0',
          meta.solar > 0 && meta.hydro > 0 && meta.fungal > 0,
          JSON.stringify(meta),
        );
        ok(
          '补移植 4 种植物采集物复用现有 key，未新增 item',
          EXPANSION_PLANTS.slice(6, 10).every((p) =>
            ['item:nectar', 'item:glow_spore', 'item:wheat_seeds'].includes(p.trait.harvest.item),
          ),
        );
        const sums = {};
        for (const p of EXPANSION_PLANTS) {
          for (const [biome, weight] of Object.entries(p.spawn)) {
            sums[biome] = (sums[biome] ?? 0) + weight;
          }
        }
        ok(
          '追加后各群系累计权重仍 ≤ SPAWN_ROLL_CEILING',
          Object.values(sums).every((v) => v <= SPAWN_ROLL_CEILING + 1e-9),
          JSON.stringify(sums),
        );
      }
    }

    log('\n[10] 植物竞争与季节物候');
    {
      const competition = EXPANSION_RULES.find((r) => r.id.endsWith(':competition'));
      const phenology = EXPANSION_RULES.find((r) => r.id.endsWith(':season-phenology'));
      ok('两条新规则已注册', !!competition && !!phenology);

      {
        const { ctx, calls } = fakeCtx({ id: 185, get: () => 185, rng: () => 0 });
        competition.tick(ctx);
        ok('同类≥3 且土壤充足时扣能 6', calls.boost.length === 1 && calls.boost[0][3] === -6);
      }
      {
        const { ctx, calls } = fakeCtx({ id: 185, get: () => 185, soil: () => 30, rng: () => 0 });
        competition.tick(ctx);
        ok('贫瘠土壤竞争更强（扣能 12）', calls.boost.length === 1 && calls.boost[0][3] === -12);
      }
      {
        const { ctx, calls } = fakeCtx({ id: 185, get: () => 0, rng: () => 0 });
        competition.tick(ctx);
        ok('无同类邻居不抑制', calls.boost.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ id: 185, get: () => 185, rng: () => 0.9 });
        competition.tick(ctx);
        ok('竞争概率门控生效', calls.boost.length === 0);
      }

      {
        const { ctx, calls } = fakeCtx({ season: () => 'winter', rng: () => 0 });
        phenology.tick(ctx);
        ok('冬季休眠失能 14', calls.boost.length === 1 && calls.boost[0][3] === -14);
      }
      {
        const { ctx, calls } = fakeCtx({ season: () => 'winter', rng: () => 0.9 });
        phenology.tick(ctx);
        ok('冬季概率门控生效', calls.boost.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ season: () => 'autumn', energy: () => 20, rng: () => 0 });
        ok(
          '秋季低能落叶回田',
          phenology.tick(ctx) === true && calls.write.length === 1 && calls.write[0][4] === 'decay',
        );
      }
      {
        const { ctx, calls } = fakeCtx({ season: () => 'autumn', energy: () => 90, rng: () => 0 });
        ok('秋季高能不落叶', phenology.tick(ctx) === false && calls.write.length === 0);
      }
      {
        const { ctx, calls } = fakeCtx({ season: () => 'spring' });
        ok('春季不触发物候', phenology.tick(ctx) === false && calls.boost.length === 0 && calls.write.length === 0);
      }
    }

    log('\n[11] 凋落物循环闭环');
    {
      let field = emptyLitter();
      field = addLitter(field, 5, 20, 5, 'mint_herb', 2);
      const enriched = [];
      field = cycleLitterAt(field, 5, 20, 5, (n) => enriched.push(n), LITTER_DECAY_TICKS);
      ok(
        '沉积 → 分解 → enrichSoil 回田闭环',
        litterCount(field) === 0 && enriched.length === 1 && enriched[0] === 2 * LITTER_NUTRIENT_PER_UNIT,
      );
    }

    log(`\nPASS 生态扩展点回归：${passed} 组断言全部通过\n`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
