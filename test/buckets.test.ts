import { describe, expect, it } from 'vitest';
import { TextureAtlas } from '../src/gfx/atlas';
import {
  BUCKET_ITEMS,
  canMilkCow,
  convertHeldBucket,
  MILK_COOLDOWN_SECONDS,
  pourCellFromHit,
  raycastWaterSource,
} from '../src/player/buckets';
import { CRAFTING_RECIPES, type GridMaterial, matchRecipe } from '../src/player/crafting';
import {
  ITEMS,
  itemDef,
  itemKey,
  MILK_HEAL,
  MILK_WARMTH_CAP,
  MILK_WARMTH_GAIN,
  SurvivalState,
} from '../src/player/survival';
import { EventService } from '../src/services/events';
import { AIR, BlockRegistry, flowWaterId, registerBuiltinBlocks } from '../src/world/blocks';

function makeRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

function grid3(entries: Record<string, GridMaterial>): (GridMaterial | null)[] {
  const cells: (GridMaterial | null)[] = new Array(9).fill(null);
  for (const [k, v] of Object.entries(entries)) cells[Number(k)] = v;
  return cells;
}

describe('铁桶三件套：物品、配方与图集', () => {
  it('ITEMS / itemDef 正确返回三件套且不含 food 字段', () => {
    expect(ITEMS.bucket.bucket).toBe('empty');
    expect(ITEMS.water_bucket.bucket).toBe('water');
    expect(ITEMS.milk_bucket.bucket).toBe('milk');
    for (const id of ['bucket', 'water_bucket', 'milk_bucket']) {
      const def = itemDef(id);
      expect(def?.tile).toBe(id);
      expect(def?.food).toBeUndefined();
    }
    expect(BUCKET_ITEMS).toEqual({ empty: 'bucket', water: 'water_bucket', milk: 'milk_bucket' });
  });

  it('V 形 3 铁锭配方在工作台合成铁桶、2×2 不可合成，且与汤锅配方互不串台', () => {
    const v = grid3({ 0: 'item:iron_ingot', 2: 'item:iron_ingot', 4: 'item:iron_ingot' });
    const m = matchRecipe(v, 3, CRAFTING_RECIPES);
    expect(m?.recipe.id).toBe('bucket');
    expect(m?.result).toEqual({ material: 'item:bucket', count: 1 });
    // 放在右侧列偏移也应匹配
    // 非 V 形缺角或横排三铁不匹配铁桶
    expect(
      matchRecipe(grid3({ 0: 'item:iron_ingot', 1: 'item:iron_ingot', 2: 'item:iron_ingot' }), 3, CRAFTING_RECIPES)
        ?.recipe.id ?? null,
    ).not.toBe('bucket');
    expect(matchRecipe(v, 2, CRAFTING_RECIPES)?.recipe.id ?? null).not.toBe('bucket');
    // 汤锅 'I I' / 'III' 保持原配方
    const pot = grid3({
      0: 'item:iron_ingot',
      2: 'item:iron_ingot',
      3: 'item:iron_ingot',
      4: 'item:iron_ingot',
      5: 'item:iron_ingot',
    });
    expect(matchRecipe(pot, 3, CRAFTING_RECIPES)?.recipe.id).toBe('cooking_pot');
  });

  it('三张桶贴图末位追加且像素非空、既有 tile 顺序不变', () => {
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
    type FakeCanvas = {
      width: number;
      height: number;
      style: Record<string, never>;
      getContext: (k: string) => unknown;
    };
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
            const a = image.data[i + 3];
            painted.set(
              `${dx + x},${dy + y}`,
              a ? (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2] : 0,
            );
          }
        }
      },
      getImageData() {
        return new FakeImageData(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
      },
    });
    const fakeCanvas = (): FakeCanvas => ({ width: 0, height: 0, style: {}, getContext: () => makeContext() });
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
    };

    const atlas = new TextureAtlas();
    const names = atlas.tileNames();
    const n = names.length;
    expect(n).toBe(604);
    // v1.6.14：桶三件套之后末位追加纸 / 书 / 附魔书，既有 tile 顺序不变
    expect(names.slice(n - 6)).toEqual(['bucket', 'water_bucket', 'milk_bucket', 'paper', 'book', 'enchanted_book']);
    expect(names.indexOf('shield')).toBeLessThan(n - 6);
    for (const name of ['bucket', 'water_bucket', 'milk_bucket', 'paper', 'book', 'enchanted_book']) {
      const idx = names.indexOf(name);
      let nonZero = 0;
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          if ((painted.get(`${(idx % 64) * 16 + x},${((idx / 64) | 0) * 16 + y}`) ?? 0) !== 0) nonZero++;
        }
      }
      expect(nonZero, `tile ${name} 像素过少`).toBeGreaterThan(40);
    }
  });
});

describe('桶射线与倒水落点', () => {
  const reg = makeRegistry();
  const getBlock = (x: number, y: number, z: number, map: Record<string, number>) => map[`${x},${y},${z}`] ?? AIR;

  it('直线/斜线 DDA 命中水源，能穿过流水与空气但不能穿实心墙', () => {
    const water = reg.byNameGet('water')!.id;
    const stone = reg.byNameGet('stone')!.id;
    const map: Record<string, number> = { '6,10,0': water, '4,10,0': flowWaterId(2) };
    const hit = raycastWaterSource((x, y, z) => getBlock(x, y, z, map), reg, 0.5, 10.5, 0.5, 1, 0, 0, 6);
    expect(hit).toEqual({ x: 6, y: 10, z: 0, dist: 5.5 });

    // 加一堵石墙挡在 3,10,0
    map['3,10,0'] = stone;
    expect(raycastWaterSource((x, y, z) => getBlock(x, y, z, map), reg, 0.5, 10.5, 0.5, 1, 0, 0, 6)).toBeNull();

    // 超出 maxDist 不命中
    const farMap = { '8,10,0': water };
    expect(raycastWaterSource((x, y, z) => getBlock(x, y, z, farMap), reg, 0.5, 10.5, 0.5, 1, 0, 0, 6)).toBeNull();
    expect(raycastWaterSource((x, y, z) => getBlock(x, y, z, farMap), reg, 0.5, 10.5, 0.5, 1, 0, 0, 8)).not.toBeNull();

    // 非零起点法线方向（向下斜看）
    const downMap = { '0,8,1': water };
    expect(
      raycastWaterSource((x, y, z) => getBlock(x, y, z, downMap), reg, 0.5, 11.5, 0.5, 0, -0.9, 0.3, 6),
    ).toMatchObject({
      x: 0,
      y: 8,
      z: 1,
    });
  });

  it('pourCellFromHit 按法线偏移并拒绝非法命中', () => {
    expect(pourCellFromHit({ x: 5, y: 12, z: -3, nx: 0, ny: 1, nz: 0 })).toEqual({ x: 5, y: 13, z: -3 });
    expect(pourCellFromHit({ x: 5, y: 12, z: -3, nx: -1, ny: 0, nz: 0 })).toEqual({ x: 4, y: 12, z: -3 });
    expect(pourCellFromHit({ x: 5, y: 12, z: -3, nx: 0, ny: 0, nz: 0 })).toBeNull();
    expect(pourCellFromHit(null)).toBeNull();
  });

  it('挤奶冷却窗口判定', () => {
    expect(canMilkCow(undefined, 100)).toBe(true);
    expect(canMilkCow(130, 100)).toBe(false);
    expect(canMilkCow(130, 129.99)).toBe(false);
    expect(canMilkCow(130, 130)).toBe(true);
    expect(MILK_COOLDOWN_SECONDS).toBe(30);
  });
});

describe('桶物品转换与奶桶饮用', () => {
  it('生存模式取水转换保留在原快捷栏槽位、触发 hotbar:select 且不串其他槽', () => {
    const reg = makeRegistry();
    const events = new EventService();
    const survival = new SurvivalState(events, reg);
    survival.mode = 'survival';
    const selectedEvents: { index: number }[] = [];
    events.on('hotbar:select', (p) => selectedEvents.push(p as { index: number }));

    const hotbar: { slots: ({ kind: 'item'; id: string } | null)[]; index: number } = {
      slots: [{ kind: 'item', id: 'iron_pickaxe' }, null, null, null, null],
      index: 2,
    };
    // 模拟 hudFeedback 的 inventory:change 快捷栏同步（单 id 单标记模型）
    events.on('inventory:change', (p) => {
      const { key, count } = p as { key: string; count: number };
      if (!key.startsWith('i:')) return;
      const id = key.slice(2);
      if (count <= 0) {
        hotbar.slots = hotbar.slots.map((s) => (s && s.id === id ? null : s));
      } else if (!hotbar.slots.some((s) => s && s.id === id)) {
        const e = hotbar.slots.indexOf(null);
        if (e >= 0) hotbar.slots[e] = { kind: 'item', id };
      }
    });
    survival.addItem('bucket', 1);
    hotbar.slots[2] = { kind: 'item', id: 'bucket' };
    expect(survival.countKey(itemKey('bucket'))).toBe(1);

    expect(convertHeldBucket(survival, hotbar, events, 'bucket', 'water_bucket')).toBe(true);
    expect(hotbar.slots[2]).toEqual({ kind: 'item', id: 'water_bucket' });
    expect(hotbar.slots.filter((s) => s?.id === 'water_bucket').length).toBe(1);
    expect(survival.countKey(itemKey('bucket'))).toBe(0);
    expect(survival.countKey(itemKey('water_bucket'))).toBe(1);
    expect(selectedEvents.length).toBeGreaterThan(0);
    expect(selectedEvents[selectedEvents.length - 1].index).toBe(2);

    // 喝水/奶桶后回到铁桶
    survival.addItem('milk_bucket', 1);
    hotbar.slots[2] = { kind: 'item', id: 'milk_bucket' };
    expect(convertHeldBucket(survival, hotbar, events, 'milk_bucket', 'bucket')).toBe(true);
    expect(hotbar.slots[2]).toEqual({ kind: 'item', id: 'bucket' });
    expect(hotbar.slots.filter((s) => s?.id === 'milk_bucket').length).toBe(0);

    // 原桶背包仍有剩余时：手持槽原地变新桶，背包剩余的原桶在别的空槽恰好保留一个标记（全程无同 id 重复槽）
    survival.addItem('bucket', 3);
    hotbar.slots[2] = { kind: 'item', id: 'bucket' };
    const beforeRemaining = survival.countKey(itemKey('bucket'));
    convertHeldBucket(survival, hotbar, events, 'bucket', 'water_bucket');
    expect(survival.countKey(itemKey('bucket'))).toBe(beforeRemaining - 1);
    expect(survival.countKey(itemKey('bucket'))).toBeGreaterThan(0);
    expect(hotbar.slots[2]?.id).toBe('water_bucket');
    expect(hotbar.slots.filter((s) => s?.id === 'water_bucket').length).toBe(1);
    expect(hotbar.slots.filter((s) => s?.id === 'bucket').length).toBe(1);
    // 每个槽 id 在快捷栏内均至多出现一次（HUD 不变量）
    const idsInBar = hotbar.slots.filter(Boolean).map((s) => s!.id);
    expect(new Set(idsInBar).size).toBe(idsInBar.length);
  });

  it('创造模式转换不改动背包仍返回成功；背包不足时不发货', () => {
    const reg = makeRegistry();
    const events = new EventService();
    const creative = new SurvivalState(events, reg);
    creative.mode = 'creative';
    const ch: { slots: ({ kind: 'item'; id: string } | null)[]; index: number } = {
      slots: [{ kind: 'item', id: 'bucket' }, null],
      index: 0,
    };
    expect(convertHeldBucket(creative, ch, events, 'bucket', 'water_bucket')).toBe(true);
    expect(ch.slots[0]).toEqual({ kind: 'item', id: 'bucket' });

    const surv = new SurvivalState(events, reg);
    surv.mode = 'survival';
    const sh: { slots: ({ kind: 'item'; id: string } | null)[]; index: number } = {
      slots: [null, null],
      index: 0,
    };
    expect(convertHeldBucket(surv, sh, events, 'bucket', 'water_bucket')).toBe(false);
    expect(surv.countKey(itemKey('water_bucket'))).toBe(0);
  });

  it('奶桶饮用：满饥饿可喝、回血暖身有上限、高暖度不降温、创造/死亡拒喝', () => {
    const reg = makeRegistry();
    const events = new EventService();
    const s = new SurvivalState(events, reg);
    s.mode = 'survival';
    let eatEvents = 0;
    events.on('survival:eat', () => eatEvents++);

    s.damage(5, '测试', false); // health 20 → 15
    expect(s.health).toBe(15);
    s.hunger = 20; // 满饥饿
    s.warmth = 40;
    expect(s.drinkMilk()).toBe(true);
    expect(s.health).toBe(15 + MILK_HEAL);
    expect(s.warmth).toBe(40 + MILK_WARMTH_GAIN);
    expect(eatEvents).toBe(1);

    // 接近上限时只补到 cap，不溢出
    s.warmth = MILK_WARMTH_CAP - 2;
    s.drinkMilk();
    expect(s.warmth).toBe(MILK_WARMTH_CAP);

    // 已经比 cap 更暖（如火堆旁 80）不会降温
    s.warmth = 80;
    s.drinkMilk();
    expect(s.warmth).toBe(80);

    // 生命封顶 MAX_HEALTH 不溢出
    s.health = 19;
    s.drinkMilk();
    expect(s.health).toBe(20);

    s.mode = 'creative';
    expect(s.drinkMilk()).toBe(false);
    s.mode = 'survival';
    s.dead = true;
    expect(s.drinkMilk()).toBe(false);
  });
});
