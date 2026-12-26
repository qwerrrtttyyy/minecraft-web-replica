/**
 * 村民与村庄 · 交易与布局回归（1.6.3-alpha.1）。
 *
 * 覆盖：报价表结构与材料合法性（物品 / 方块必须真实存在）、绿宝石为主 + 以物易物混排、
 * 抽取与价格浮动的确定性（同一 seed/entityId 永远同结果）、条数与职业过滤口径；
 * 村庄布局纯函数（栋数 / 栋距 / 朝向 / 不越格 / 旋转）与生成级落地（井 / 路灯 / 房屋 /
 * 整村确定性 / Worker 逐位一致 / 避开 ocean、beach 与出生点）。
 * 实体与行为部分由后续 Phase 的测试覆盖。
 */

import { describe, it } from 'vitest';

describe('village', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const { TRADES, TRADER_TRADES, TRADER, VILLAGES, VILLAGER } = await import('../src/core/tuning');
    const { villageHash, hashText, pickOffers, offerCost, villagerOffers, traderOffers } = await import(
      '../src/core/village'
    );
    const { ITEMS } = await import('../src/player/survival');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');

    let passed = 0;
    const ok = (name: string, cond: unknown, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    console.log('村民交易纯逻辑回归');

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const allTables = [
      ['TRADES', TRADES],
      ['TRADER_TRADES', TRADER_TRADES],
    ] as const;

    // 1) 报价表结构与材料合法性
    {
      const bad: string[] = [];
      for (const [name, table] of allTables) {
        const ids = new Set<string>();
        for (const offer of table) {
          if (!offer.id) bad.push(`${name}:id-empty`);
          if (ids.has(offer.id)) bad.push(`${name}:dup-${offer.id}`);
          ids.add(offer.id);
          for (const side of [offer.give, offer.get]) {
            if (!side.mat) bad.push(`${offer.id}:mat-empty`);
            if (!Number.isInteger(side.count) || side.count < 1) bad.push(`${offer.id}:count-${side.count}`);
            const known = side.mat.startsWith('item:') ? !!ITEMS[side.mat.slice(5)] : !!reg.byNameGet(side.mat);
            if (!known) bad.push(`${offer.id}:unknown-${side.mat}`);
          }
          if (offer.give.mat === offer.get.mat) bad.push(`${offer.id}:self-trade`);
        }
      }
      ok('报价 id 唯一 / 数量为正整数 / 材料真实存在 / 不自换', bad.length === 0, bad.slice(0, 4).join(';'));

      const emerald = (o: (typeof TRADES)[number]) => o.give.mat === 'item:emerald' || o.get.mat === 'item:emerald';
      const barter = TRADES.filter((o) => !emerald(o));
      ok('村民报价以绿宝石为主（过半数条目涉及绿宝石）', TRADES.filter(emerald).length > TRADES.length / 2);
      ok('村民报价含以物易物条目', barter.length >= 2, `barter=${barter.map((o) => o.id).join(',')}`);
      ok(
        '流浪商人报价一律收绿宝石',
        TRADER_TRADES.every((o) => o.give.mat === 'item:emerald'),
      );
      ok(
        '两个报价池 id 不重叠',
        TRADES.every((o) => !TRADER_TRADES.some((t) => t.id === o.id)),
      );
    }

    // 2) 哈希确定性与取值范围
    {
      const h1 = villageHash(2026, 7, 3);
      const h2 = villageHash(2026, 7, 3);
      ok('villageHash 确定性', h1 === h2);
      ok('villageHash 落在 [0,1)', h1 >= 0 && h1 < 1);
      const t1 = hashText('sell_wheat');
      const t2 = hashText('sell_wheat');
      ok('hashText 确定性', t1 === t2);
      ok('hashText 区分不同字符串', t1 !== hashText('sell_beef'));

      // 粗分布检查：1000 个样本应覆盖 [0,1) 的四个四分位
      const buckets = [0, 0, 0, 0];
      for (let i = 0; i < 1000; i++) buckets[Math.floor(villageHash(2026, i, 0x5eed) * 4)]++;
      ok(
        'villageHash 分布大致均匀',
        buckets.every((n) => n > 150 && n < 350),
        buckets.join('/'),
      );
    }

    // 3) 抽取确定性
    {
      const a = pickOffers(TRADES, 2026, 42, VILLAGES.offersPerVillager);
      const b = pickOffers(TRADES, 2026, 42, VILLAGES.offersPerVillager);
      assert.deepStrictEqual(a, b);
      ok('同 seed/entityId 抽取结果一致', true);
      ok('抽取条数等于请求条数', a.length === VILLAGES.offersPerVillager, `len=${a.length}`);
      ok('抽取结果无重复 id', new Set(a.map((o) => o.id)).size === a.length);

      const samples = Array.from({ length: 12 }, (_, i) => pickOffers(TRADES, 2026, i + 1, VILLAGES.offersPerVillager));
      let allDiff = true;
      for (let i = 0; i < samples.length && allDiff; i++) {
        for (let j = i + 1; j < samples.length; j++) {
          if (JSON.stringify(samples[i]) === JSON.stringify(samples[j])) {
            allDiff = false;
            break;
          }
        }
      }
      ok('不同 entityId 抽取结果两两不同', allDiff);

      const generic = TRADES.filter((o) => !o.profession);
      ok(
        '请求条数超过池容量时取满池（未指定职业 = 通用池）',
        pickOffers(TRADES, 2026, 42, 999).length === generic.length,
      );
      ok('请求 0 条返回空', pickOffers(TRADES, 2026, 42, 0).length === 0);
      ok(
        '无职业村民只看通用池：职业专属条目不出现在货架上',
        pickOffers(TRADES, 2026, 42, TRADES.length).every((o) => !o.profession),
      );

      // 职业过滤：指定职业的条目只对该职业可见，未指定职业的条目对所有职业可见
      const withProfession = [
        {
          id: 'p1',
          profession: 'farmer',
          give: { mat: 'wheat', count: 1 },
          get: { mat: 'item:emerald', count: 1 },
        },
        ...TRADES,
      ];
      const farmer = pickOffers(withProfession, 2026, 42, withProfession.length, 'farmer');
      const smith = pickOffers(withProfession, 2026, 42, withProfession.length, 'smith');
      ok(
        '职业过滤：指定职业条目只对该职业可见',
        farmer.some((o) => o.id === 'p1') && !smith.some((o) => o.id === 'p1'),
      );
    }

    // 4) 价格浮动确定性
    {
      const fixed = TRADES.find((o) => !o.jitter);
      ok('无浮动条目按原价结算', offerCost(fixed!, 2026, 42) === fixed!.give.count);

      const floated = TRADES.filter((o) => (o.jitter ?? 0) > 0);
      ok('存在带浮动的条目', floated.length >= 1, floated.map((o) => o.id).join(','));
      const outOfRange: string[] = [];
      const unstable: string[] = [];
      for (const offer of floated) {
        for (let id = 0; id < 40; id++) {
          const cost = offerCost(offer, 2026, id);
          const base = offer.give.count;
          const j = offer.jitter ?? 0;
          if (cost < Math.max(1, base - j) || cost > base + j) outOfRange.push(`${offer.id}#${id}=${cost}`);
          if (cost !== offerCost(offer, 2026, id)) unstable.push(`${offer.id}#${id}`);
        }
      }
      ok('浮动价格落在 [base-jitter, base+jitter] 且 ≥1', outOfRange.length === 0, outOfRange.slice(0, 3).join(','));
      ok('同参数重复计算价格一致', unstable.length === 0, unstable.slice(0, 3).join(','));

      const moved = floated.some((o) => [0, 1, 2, 3, 4, 5, 6, 7].some((id) => offerCost(o, 2026, id) !== o.give.count));
      ok('浮动确实会发生（存在偏离基价的实体）', moved);
    }

    // 5) 对外便捷函数
    {
      const v = villagerOffers(2026, 42);
      ok('村民报价条数符合 VILLAGES.offersPerVillager', v.length === VILLAGES.offersPerVillager, `len=${v.length}`);
      ok(
        '村民报价 cost 与 offerCost 一致',
        v.every((r) => r.cost === offerCost(r.offer, 2026, 42)),
      );
      const t = traderOffers(2026, 42);
      ok('商人报价条数符合 TRADER.offers', t.length === TRADER.offers, `len=${t.length}`);
      ok(
        '商人报价全部收绿宝石',
        t.every((r) => r.offer.give.mat === 'item:emerald'),
      );
      assert.deepStrictEqual(villagerOffers(2026, 42), v);
      ok('villagerOffers 可复现', true);
    }

    // 6) 数值中心自洽
    ok('村民体型与既有生物同量级', VILLAGER.width > 0.3 && VILLAGER.width < 1.2 && VILLAGER.height > 1.2);
    ok('单村容量不超过全局容量', VILLAGES.capPerVillage <= VILLAGES.capTotal);
    ok(
      '商人刷新距离在村界之外',
      TRADER.spawnMin > VILLAGES.radius,
      `spawnMin=${TRADER.spawnMin} radius=${VILLAGES.radius}`,
    );
    ok('商人存在时长短于刷新冷却', TRADER.lifetime < TRADER.cooldown);

    // 7) 村庄布局纯函数
    {
      const { VILLAGE, villageLayout, rotateStructure, buildStructure, buildWell, buildLamp, paletteFor } =
        await import('../src/world/structures');
      const l1 = villageLayout(2, -1, 2026);
      assert.deepStrictEqual(villageLayout(2, -1, 2026), l1);
      ok('同 (gx,gz,seed) 布局完全一致', true);
      ok('换 seed 布局不同', JSON.stringify(villageLayout(2, -1, 2027)) !== JSON.stringify(l1));

      const bad: string[] = [];
      const centerOf = (s: { x: number; z: number; rot: number }) => ({
        x: s.x + (s.rot % 2 === 0 ? 4 : 3),
        z: s.z + (s.rot % 2 === 0 ? 3 : 4),
      });
      for (let gx = -4; gx <= 4; gx++) {
        for (let gz = -4; gz <= 4; gz++) {
          const l = villageLayout(gx, gz, 2026);
          if (l.houses.length < VILLAGE.minHouses || l.houses.length > VILLAGE.maxHouses) {
            bad.push(`count:${gx},${gz}=${l.houses.length}`);
          }
          if (l.lamps.length < 2 || l.lamps.length > 4) bad.push(`lamps:${gx},${gz}=${l.lamps.length}`);
          const centers = l.houses.map(centerOf);
          for (let i = 0; i < centers.length; i++) {
            const slot = l.houses[i];
            for (let j = i + 1; j < centers.length; j++) {
              const d = Math.hypot(centers[i].x - centers[j].x, centers[i].z - centers[j].z);
              if (d < 12) bad.push(`close:${gx},${gz}:${d.toFixed(1)}`);
            }
            const dx = l.cx - centers[i].x;
            const dz = l.cz - centers[i].z;
            const want = Math.abs(dz) >= Math.abs(dx) ? (dz < 0 ? 0 : 2) : dx > 0 ? 1 : 3;
            if (slot.rot !== want) bad.push(`rot:${gx},${gz}:${slot.rot}!=${want}`);
            const w = slot.rot % 2 === 0 ? 9 : 6;
            const d2 = slot.rot % 2 === 0 ? 6 : 9;
            if (slot.x < gx * VILLAGE.cell || slot.x + w > (gx + 1) * VILLAGE.cell) bad.push(`oob-x:${gx},${gz}`);
            if (slot.z < gz * VILLAGE.cell || slot.z + d2 > (gz + 1) * VILLAGE.cell) bad.push(`oob-z:${gx},${gz}`);
          }
        }
      }
      ok('栋数 / 路灯数 / 栋距 / 正门朝向 / 不越候选格 全部合规', bad.length === 0, bad.slice(0, 3).join(';'));

      const base = buildStructure('village_house', paletteFor('plains'));
      const rotBad: string[] = [];
      for (let r = 0; r < 4; r++) {
        const t = rotateStructure(base, r);
        if (t.blocks.length !== base.blocks.length) rotBad.push(`len:${r}`);
        for (const b of t.blocks) {
          if (b.dx < 0 || b.dx >= t.width || b.dz < 0 || b.dz >= t.depth) rotBad.push(`oob:${r}:${b.dx},${b.dz}`);
        }
        const back = rotateStructure(t, 4 - r);
        if (back.width !== base.width || back.depth !== base.depth) rotBad.push(`back:${r}`);
      }
      ok('旋转：方块数守恒 / 坐标在界内 / 反向旋转复原尺寸', rotBad.length === 0, rotBad.slice(0, 3).join(';'));
      const doorHole = base.blocks.some((b) => b.dz === 0 && b.dy === 1 && b.dx === 4);
      ok('未旋转模板正门（dx=4,dz=0,dy=1）留空', !doorHole);
      const doorMoved = rotateStructure(base, 2).blocks.every((b) => !(b.dz === 5 && b.dy === 1 && b.dx === 4));
      ok('旋转 180° 后正门换到 dz=depth-1 侧', doorMoved);
      const well = buildWell(paletteFor('plains'));
      ok(
        '水井模板含水与圆石',
        well.blocks.some((b) => b.block === 'water') && well.blocks.some((b) => b.block === 'cobblestone'),
      );
      ok(
        '路灯：灯笼下方是实心圆石',
        buildLamp().blocks.every((b) => (b.dy === 2 ? b.block === 'lantern' : b.block === 'cobblestone')),
      );
    }

    // 8) 生成级：整村落地 / 确定性 / Worker 一致 / 约束
    {
      const { DefaultGenerator, blockIdSource } = await import('../src/world/generator');
      const { CHUNK_SIZE: CS, WORLD_HEIGHT: H } = await import('../src/core/types');
      const { VILLAGE } = await import('../src/world/structures');
      type Gen = InstanceType<typeof DefaultGenerator>;
      const make = (seed: number, ids?: Record<string, number>) => {
        const r = new BlockRegistry();
        registerBuiltinBlocks(r);
        return { reg: r, gen: new DefaultGenerator(seed, ids ? blockIdSource(ids) : r) };
      };
      const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
      const a = make(2026);
      const cache = new Map<string, Uint8Array>();
      const chunk = (gen: Gen, cx: number, cz: number) => {
        const key = `${cx},${cz}`;
        if (!cache.has(key)) {
          const data = new Uint8Array(CS * CS * H);
          gen.generateChunk(cx, cz, data);
          cache.set(key, data);
        }
        return cache.get(key) as Uint8Array;
      };
      const byId = new Map(a.reg.all().map((b) => [b.id, b.name]));
      const blockAt = (wx: number, y: number, wz: number): string | undefined => {
        const cx = Math.floor(wx / CS);
        const cz = Math.floor(wz / CS);
        return byId.get(chunk(a.gen, cx, cz)[idx(wx - cx * CS, y, wz - cz * CS)]);
      };

      let found: { gx: number; gz: number } | null = null;
      for (let gx = -3; gx <= 3 && !found; gx++) {
        for (let gz = -3; gz <= 3 && !found; gz++) {
          if (a.gen.villageAt(gx, gz)) found = { gx, gz };
        }
      }
      ok('seed 2026 附近存在成村候选格', !!found, found ? `(${found.gx},${found.gz})` : 'none');

      if (found) {
        const layout = a.gen.villageAt(found.gx, found.gz);
        if (layout) {
          const wellY = a.gen.surfaceHeight(layout.cx, layout.cz);
          ok('村中心水井：井心是水', blockAt(layout.cx, wellY, layout.cz) === 'water');
          ok('村中心水井：井壁是圆石', blockAt(layout.cx - 1, wellY, layout.cz) === 'cobblestone');
          ok('村中心水井：顶盖已铺', !!blockAt(layout.cx, wellY + 3, layout.cz));
          const lamp = layout.lamps[0];
          const ly = a.gen.surfaceHeight(lamp.x, lamp.z);
          ok('路灯：柱顶是灯笼', blockAt(lamp.x, ly + 2, lamp.z) === 'lantern');
          ok('路灯：灯笼下方是实心圆石', blockAt(lamp.x, ly + 1, lamp.z) === 'cobblestone');
          const slot = layout.houses[0];
          const baseY = a.gen.surfaceHeight(
            slot.x + (slot.rot % 2 === 0 ? 4 : 3),
            slot.z + (slot.rot % 2 === 0 ? 3 : 4),
          );
          const floorName = blockAt(slot.x, baseY, slot.z);
          ok('房屋地板层已落地', !!floorName && floorName !== 'air', String(floorName));

          const targets: [number, number][] = [
            [Math.floor(layout.cx / CS), Math.floor(layout.cz / CS)],
            [Math.floor(slot.x / CS), Math.floor(slot.z / CS)],
            [Math.floor(lamp.x / CS), Math.floor(lamp.z / CS)],
          ];
          const b = make(2026);
          const fullIds = Object.fromEntries(a.reg.all().map((bl) => [bl.name, bl.id]));
          const w = make(2026, fullIds);
          const raw = (gen: Gen, cx: number, cz: number) => {
            const data = new Uint8Array(CS * CS * H);
            gen.generateChunk(cx, cz, data);
            return Buffer.from(data);
          };
          const diff = targets.filter(([cx, cz]) => Buffer.compare(raw(b.gen, cx, cz), raw(a.gen, cx, cz)) !== 0);
          ok('村庄区块重复生成逐字节一致', diff.length === 0, `diff=${diff.length}`);
          const wdiff = targets.filter(([cx, cz]) => Buffer.compare(raw(w.gen, cx, cz), raw(a.gen, cx, cz)) !== 0);
          ok('Worker 口径生成器与主线程逐字节一致', wdiff.length === 0, `diff=${wdiff.length}`);
        }
      }

      const bad: string[] = [];
      let villages = 0;
      for (let gx = -3; gx <= 3; gx++) {
        for (let gz = -3; gz <= 3; gz++) {
          const l = a.gen.villageAt(gx, gz);
          if (!l) continue;
          villages++;
          const b = a.gen.biomeAt(l.cx, l.cz);
          if (b === 'ocean' || b === 'beach') bad.push(`${gx},${gz}:${b}`);
          if (Math.hypot(l.cx, l.cz) <= VILLAGE.spawnClear) bad.push(`${gx},${gz}:spawn`);
          for (const s of l.houses) {
            const hb = a.gen.biomeAt(s.x, s.z);
            if (hb === 'ocean' || hb === 'beach') bad.push(`${gx},${gz}:house:${hb}`);
          }
        }
      }
      ok(
        '成村候选格全部避开 ocean / beach 与出生点',
        bad.length === 0 && villages > 0,
        `${bad.length} / villages=${villages}`,
      );
    }

    console.log(`\n${passed} 项通过`);
  }, 120000);
});
