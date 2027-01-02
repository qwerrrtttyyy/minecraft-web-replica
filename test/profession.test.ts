/**
 * 「村民职业与工作站」（1.6.9-alpha.3）纯逻辑回归。
 *
 * 覆盖：职业表与工作站方块账本（id 359~364 末位追加）、职业报价池隔离与确定性、
 * 「村内序号 → 职业」的派生、村庄布局里的工作站、生成落地（圆石基座 + 工作站方块）、
 * 职业外观的共享材质上界、图集 tile 像素（假 DOM 脚手架，不碰 WebGL）、交易面板分组规则。
 */

import { describe, expect, it } from 'vitest';
import { PROFESSIONS, TRADES, VILLAGES } from '../src/core/tuning';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { pickOffers, professionDef, villagerOffers, villagerProfession } from '../src/core/village';
import { CRAFTING_GROUPS, CRAFTING_RECIPES, matchRecipe, recipeFits } from '../src/player/crafting';
import { ITEMS } from '../src/player/survival';
import { tradeGroupOf } from '../src/ui/trade';
import { BlockRegistry, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator } from '../src/world/generator';
import { buildStation, STRUCTURE_BLOCK_NAMES, VILLAGE, villageLayout } from '../src/world/structures';

const registry = () => {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
};

describe('村民职业与工作站 · 职业表与方块账本', () => {
  it('6 个职业：id / 工作站 / 徽标唯一且齐备', () => {
    expect(PROFESSIONS.length).toBe(6);
    expect(new Set(PROFESSIONS.map((p) => p.id)).size).toBe(6);
    expect(new Set(PROFESSIONS.map((p) => p.station)).size).toBe(6);
    expect(new Set(PROFESSIONS.map((p) => p.badge)).size).toBe(6);
    for (const p of PROFESSIONS) {
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.particle.length).toBe(3);
    }
  });

  it('工作站方块按 359~364 末位追加，旧 id 不漂移', () => {
    const reg = registry();
    expect(reg.byNameGet('farmer_station')?.id).toBe(359);
    expect(reg.byNameGet('cartographer_station')?.id).toBe(364);
    for (const [i, p] of PROFESSIONS.entries()) {
      expect(reg.byNameGet(p.station)?.id, p.station).toBe(359 + i);
    }
    // 绘画台收尾于 358：新段紧接其后，账本同步顺延
    expect(reg.byNameGet('painting_table')?.id).toBe(358);
    expect(reg.all().length).toBe(429);
    expect(MOD_BLOCK_ID_START).toBe(473);
  });

  it('铁砧 / 熏肉炉带炉火余温，其余工作站不发光', () => {
    const reg = registry();
    expect(reg.byNameGet('smith_station')?.lightEmission).toBe(13);
    expect(reg.byNameGet('butcher_station')?.lightEmission).toBe(12);
    for (const p of PROFESSIONS) {
      if (p.id === 'smith' || p.id === 'butcher') continue;
      expect(reg.byNameGet(p.station)?.lightEmission, p.station).toBe(0);
    }
  });

  it('工作站模板：圆石基座 + 职业方块，未知职业返回 null', () => {
    for (const p of PROFESSIONS) {
      const tpl = buildStation(p.id);
      expect(tpl?.kind).toBe('village_station');
      expect(tpl?.blocks[0].block).toBe('cobblestone');
      expect(tpl?.blocks[1].block).toBe(p.station);
      expect(STRUCTURE_BLOCK_NAMES.has(p.station), `${p.station} 未登记进结构方块表`).toBe(true);
    }
    expect(buildStation('nope')).toBeNull();
  });
});

describe('村民职业与工作站 · 报价池', () => {
  it('每个职业至少 2 条专属报价，且只对本职业可见', () => {
    const generic = TRADES.filter((o) => !o.profession);
    expect(generic.length).toBeGreaterThanOrEqual(VILLAGES.offersPerVillager);
    for (const p of PROFESSIONS) {
      expect(TRADES.filter((o) => o.profession === p.id).length, p.id).toBeGreaterThanOrEqual(2);
      const pool = pickOffers(TRADES, 2026, 42, TRADES.length, p.id);
      expect(pool.every((o) => !o.profession || o.profession === p.id)).toBe(true);
      expect(
        pool.some((o) => o.profession === p.id),
        `${p.id} 看不到自己的专属报价`,
      ).toBe(true);
      for (const other of PROFESSIONS) {
        if (other.id === p.id) continue;
        expect(
          pool.some((o) => o.profession === other.id),
          `${p.id} 看到了 ${other.id} 的报价`,
        ).toBe(false);
      }
    }
  });

  it('无职业村民只看通用池：职业专属条目不出现在货架上', () => {
    const none = pickOffers(TRADES, 2026, 42, TRADES.length);
    expect(none.every((o) => !o.profession)).toBe(true);
    expect(none.length).toBe(TRADES.filter((o) => !o.profession).length);
  });

  it('职业报价确定性：同 (seed, 实体 key, 职业) 两次一致', () => {
    const a = villagerOffers(2026, 42, 'smith');
    const b = villagerOffers(2026, 42, 'smith');
    expect(a.map((o) => o.offer.id)).toEqual(b.map((o) => o.offer.id));
    expect(a.length).toBe(VILLAGES.offersPerVillager);
    expect(a.every((o) => !o.offer.profession || o.offer.profession === 'smith')).toBe(true);
    // 换职业必然换池：铁匠货架里不可能出现农夫专属条目
    expect(villagerOffers(2026, 42, 'farmer').some((o) => o.offer.profession === 'smith')).toBe(false);
  });
});

describe('村民职业与工作站 · 职业派生', () => {
  it('按村内序号取模绑定工作站；无工作站回退 undefined', () => {
    expect(villagerProfession([], 0)).toBeUndefined();
    expect(villagerProfession([], 3)).toBeUndefined();
    expect(professionDef(undefined)).toBeUndefined();
    expect(professionDef('nope')).toBeUndefined();
    expect(professionDef('smith')?.station).toBe('smith_station');

    const stations = [{ profession: 'farmer' }, { profession: 'smith' }, { profession: 'fisher' }];
    expect(villagerProfession(stations, 0)).toBe('farmer');
    expect(villagerProfession(stations, 2)).toBe('fisher');
    expect(villagerProfession(stations, 3)).toBe('farmer');
    expect(villagerProfession(stations, 4)).toBe('smith');
    expect(villagerProfession(stations, -1)).toBe('fisher');
    // 确定性：同输入重复调用结论一致
    expect(villagerProfession(stations, 5)).toBe(villagerProfession(stations, 5));
  });
});

describe('村民职业与工作站 · 布局与生成', () => {
  it('布局：工作站数量 / 职业 / 位置满足约束且确定性', () => {
    const a = villageLayout(3, -2, 2026);
    const b = villageLayout(3, -2, 2026);
    expect(a).toEqual(b);
    expect(a.stations.length).toBeGreaterThanOrEqual(VILLAGE.stationsMin);
    expect(a.stations.length).toBeLessThanOrEqual(VILLAGE.stationsMax);
    expect(new Set(a.stations.map((s) => s.profession)).size).toBe(a.stations.length);
    for (const s of a.stations) {
      expect(PROFESSIONS.some((p) => p.id === s.profession)).toBe(true);
      const r = Math.hypot(s.x - a.cx, s.z - a.cz);
      expect(Math.abs(r - VILLAGE.stationRing)).toBeLessThanOrEqual(1);
      for (const lamp of a.lamps) {
        expect(Math.hypot(s.x - lamp.x, s.z - lamp.z), '工作站压到路灯').toBeGreaterThanOrEqual(2);
      }
      // 不出候选格
      expect(s.x).toBeGreaterThanOrEqual(3 * VILLAGE.cell);
      expect(s.x).toBeLessThan((3 + 1) * VILLAGE.cell);
      expect(s.z).toBeGreaterThanOrEqual(-2 * VILLAGE.cell);
      expect(s.z).toBeLessThan((-2 + 1) * VILLAGE.cell);
    }
  });

  it('生成落地：工作站落在布局列上（圆石基座 + 职业工作站方块）', () => {
    const reg = registry();
    const gen = new DefaultGenerator(2026, reg);
    const byId = new Map(reg.all().map((b) => [b.id, b.name]));
    const cache = new Map<string, Uint16Array>();
    const chunk = (cx: number, cz: number) => {
      const key = `${cx},${cz}`;
      let data = cache.get(key);
      if (!data) {
        data = new Uint16Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
        gen.generateChunk(cx, cz, data);
        cache.set(key, data);
      }
      return data;
    };
    const blockAt = (wx: number, y: number, wz: number): string | undefined => {
      const cx = Math.floor(wx / CHUNK_SIZE);
      const cz = Math.floor(wz / CHUNK_SIZE);
      const idx = (y * CHUNK_SIZE + (wz - cz * CHUNK_SIZE)) * CHUNK_SIZE + (wx - cx * CHUNK_SIZE);
      return byId.get(chunk(cx, cz)[idx]);
    };

    let layout: ReturnType<typeof gen.villageAt> = null;
    for (let gx = -3; gx <= 3 && !layout; gx++) {
      for (let gz = -3; gz <= 3 && !layout; gz++) layout = gen.villageAt(gx, gz);
    }
    expect(layout, 'seed 2026 附近应存在成村候选格').not.toBeNull();
    if (!layout) return;
    expect(layout.stations.length).toBeGreaterThanOrEqual(VILLAGE.stationsMin);
    for (const s of layout.stations) {
      const def = professionDef(s.profession);
      expect(def, s.profession).toBeTruthy();
      const h = gen.surfaceHeight(s.x, s.z);
      expect(blockAt(s.x, h, s.z), `${s.profession} 基座`).toBe('cobblestone');
      expect(blockAt(s.x, h + 1, s.z), `${s.profession} 工作站`).toBe(def?.station);
    }
  }, 120000);
});

describe('村民职业与工作站 · 表现层', () => {
  it('职业外观：材质走共享缓存，重复建造不再增长；职业模型带配件', async () => {
    const { buildVillager } = await import('../src/entity/models');
    const { modelResourceStats } = await import('../src/entity/modelResources');

    const before = modelResourceStats();
    const first = [...PROFESSIONS.map((p) => buildVillager(p.id)), buildVillager()];
    const afterFirst = modelResourceStats();
    // 6 职业 + 默认：颜色键控的共享材质总量有上界（袍 / 袍摆 / 胸扣 / 配件）
    expect(afterFirst.materials - before.materials).toBeLessThanOrEqual(40);

    const again = [...PROFESSIONS.map((p) => buildVillager(p.id)), buildVillager()];
    expect(modelResourceStats()).toEqual(afterFirst);
    expect(again.length).toBe(first.length);

    const base = buildVillager();
    for (const p of PROFESSIONS) {
      const model = buildVillager(p.id);
      expect(model.group.children.length, `${p.id} 缺少职业配件`).toBeGreaterThan(base.group.children.length);
      // 在岗开关可用，且不抛错
      model.setWorking?.(true);
      model.animate(1.3, false);
      model.setWorking?.(false);
      model.animate(1.3, true);
    }
    // 未指定职业 = 1.6.3 默认外观（无配件）
    expect(buildVillager().group.children.length).toBe(base.group.children.length);
  });

  it('交易面板分组：出售 / 购买 / 以物易物', () => {
    expect(tradeGroupOf({ give: { mat: 'wheat' }, get: { mat: 'item:emerald' } })).toBe('sell');
    expect(tradeGroupOf({ give: { mat: 'item:emerald' }, get: { mat: 'item:apple' } })).toBe('buy');
    expect(tradeGroupOf({ give: { mat: 'item:cotton' }, get: { mat: 'item:string' } })).toBe('barter');
    const groups = new Set(TRADES.map((o) => tradeGroupOf(o)));
    expect(groups.size).toBe(3);
  });

  it('图集：工作站顶 / 侧面、共用底面与 6 个职业徽标 tile 真实注册且有像素', async () => {
    class FakeImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
    (globalThis as unknown as { ImageData: unknown }).ImageData = FakeImageData;
    const painted = new Map<string, number>();
    const makeContext = () => ({
      clearRect() {},
      save() {},
      restore() {},
      setTransform() {},
      translate() {},
      fillRect() {},
      drawImage() {},
      imageSmoothingEnabled: false,
      putImageData(image: InstanceType<typeof FakeImageData>, dx: number, dy: number) {
        for (let y = 0; y < image.height; y++) {
          for (let x = 0; x < image.width; x++) {
            const i = (y * image.width + x) * 4;
            painted.set(`${dx + x},${dy + y}`, (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2]);
          }
        }
      },
      getImageData() {
        return new FakeImageData(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
      },
    });
    const fakeCanvas = () => ({
      width: 0,
      height: 0,
      style: {},
      getContext: () => makeContext(),
    });
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
    };

    const { TextureAtlas } = await import('../src/gfx/atlas');
    const atlas = new TextureAtlas();
    const names = ['station_base', ...PROFESSIONS.flatMap((p) => [`${p.station}_top`, `${p.station}_side`, p.badge])];
    for (const name of names) {
      expect(atlas.tileImageData(name), `tile ${name} 未注册`).not.toBeNull();
      const idx = atlas.tileNames().indexOf(name);
      expect(idx).toBeGreaterThanOrEqual(0);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      expect(nonZero, `tile ${name} 像素为空`).toBeGreaterThan(20);
    }
    // 内置 painter 总数：绘画台段 468 + 工作站 13 张（6 顶 + 6 侧 + 1 共用底）+ 职业徽标 6 张 + 动态海洋 12 张
    // + 基础体验还原工程 3 张 = 502；P5-3 附魔台 / 铁砧 5 + P5-5 盾牌 1 + P4-F 草侧 overlay 1 = 509；P4-G 薄雪层 +1 = 510；
    // P6 展示框 +1、盔甲架 +1 = 512；1.6.13 溶洞 / 1.6.14 岩浆后内置基线 617（另 36 张插件，合计 653）
    expect(atlas.tileCount).toBe(617);
  });
});

describe('村民职业与工作站 · 合成配方', () => {
  const recipeOf = (station: string) => CRAFTING_RECIPES.find((r) => r.id === station);
  /** 把配方槽位落成真实材料：材料组取组内首个成员 */
  const concrete = (slot: string) => (slot.startsWith('#') ? CRAFTING_GROUPS[slot.slice(1)][0] : slot);
  /** 按配方摆一张 3×3 网格 */
  const gridOf = (station: string): Array<string | null> => {
    const recipe = recipeOf(station);
    if (!recipe) throw new Error(`缺配方 ${station}`);
    const cells: Array<string | null> = new Array(9).fill(null);
    if (recipe.shapeless) {
      recipe.shapeless.forEach((slot, i) => {
        cells[i] = concrete(slot);
      });
      return cells;
    }
    recipe.pattern?.forEach((row, r) => {
      [...row].forEach((ch, c) => {
        if (ch === ' ') return;
        cells[r * 3 + c] = concrete(recipe.key?.[ch] ?? '');
      });
    });
    return cells;
  };

  it('6 个工作站都有配方，产物是工作站方块且材料全部真实存在', () => {
    const reg = registry();
    for (const p of PROFESSIONS) {
      const recipe = recipeOf(p.station);
      expect(recipe, `${p.station} 缺配方`).toBeTruthy();
      expect(recipe?.result).toEqual({ material: p.station, count: 1 });
      expect(reg.byNameGet(p.station)).toBeTruthy();
      const slots = recipe?.shapeless ?? Object.values(recipe?.key ?? {});
      expect(slots.length).toBeGreaterThan(0);
      for (const slot of slots) {
        if (slot.startsWith('#')) {
          expect(CRAFTING_GROUPS[slot.slice(1)]?.length, slot).toBeGreaterThan(0);
        } else if (slot.startsWith('item:')) {
          expect(ITEMS[slot.slice(5)], slot).toBeTruthy();
        } else {
          expect(reg.byNameGet(slot), slot).toBeTruthy();
        }
      }
    }
  });

  it('按配方摆放能合成出工作站；多放一个不相干材料不匹配', () => {
    for (const p of PROFESSIONS) {
      const cells = gridOf(p.station);
      const hit = matchRecipe(cells, 3);
      expect(hit?.recipe.id, p.station).toBe(p.station);
      expect(hit?.result.material).toBe(p.station);
      // 严格匹配：多一个不相干材料就不该再匹配这条配方
      const dirty = [...cells];
      const empty = dirty.indexOf(null);
      dirty[empty === -1 ? 0 : empty] = 'item:diamond';
      expect(matchRecipe(dirty, 3)?.recipe.id, `${p.station} 不该被多余材料匹配`).not.toBe(p.station);
    }
  });

  it('熏肉炉 2×2 个人格可做，其余工作站需要 3×3 工作台', () => {
    expect(recipeFits(recipeOf('butcher_station')!, 2)).toBe(true);
    for (const p of PROFESSIONS) {
      if (p.station === 'butcher_station') continue;
      expect(recipeFits(recipeOf(p.station)!, 2), p.station).toBe(false);
      expect(recipeFits(recipeOf(p.station)!, 3), p.station).toBe(true);
    }
  });
});
