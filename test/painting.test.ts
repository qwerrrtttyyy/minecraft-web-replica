/**
 * 「绘画台与画」（1.6.9）纯逻辑回归。
 *
 * 覆盖：调色板 / 物品名解析、像素绘制算子（单点 / 连线 / 填充 / 清空）、
 * RLE 存档编码往返与坏串拒绝、画仓库（id 分配 / 摆放 / 取下 / 支撑查询 / 序列化恢复）、
 * 射线拾取，以及与生存背包 / 合成配方 / 存档校验的端到端衔接。
 */

import { describe, expect, it } from 'vitest';

import { CRAFTING_RECIPES, matchRecipe, recipeFits } from '../src/player/crafting';
import { ITEMS, itemDef, SurvivalState } from '../src/player/survival';
import { validateSave } from '../src/save/save';
import { EventService } from '../src/services/events';
import { BlockRegistry, MOD_BLOCK_ID_CAPACITY, MOD_BLOCK_ID_START, registerBuiltinBlocks } from '../src/world/blocks';
import {
  clearPixels,
  decodePixels,
  encodePixels,
  floodFill,
  isBlank,
  isPaintingsSave,
  MAX_PAINTINGS,
  PAINTING_COLORS,
  PAINTING_PALETTE,
  PAINTING_PIXELS,
  PAINTING_SIZE,
  PaintingStore,
  paintingIdOf,
  paintingItemName,
  paintLine,
  paintPixel,
  raycastPaintings,
} from '../src/world/paintings';

const makeStore = () => new PaintingStore();

describe('painting 纯逻辑', () => {
  it('调色板与物品名', () => {
    expect(PAINTING_SIZE).toBe(16);
    expect(PAINTING_PIXELS).toBe(256);
    expect(PAINTING_COLORS).toBe(16);
    expect(PAINTING_PALETTE.length).toBe(PAINTING_COLORS);
    // 每个颜色都是合法的 0xRRGGBB
    for (const hex of PAINTING_PALETTE) expect(hex).toBeGreaterThanOrEqual(0);
    for (const hex of PAINTING_PALETTE) expect(hex).toBeLessThanOrEqual(0xffffff);

    expect(paintingItemName(7)).toBe('painting:7');
    expect(paintingIdOf('painting:7')).toBe(7);
    expect(paintingIdOf('painting:255')).toBe(255);
    expect(paintingIdOf('painting:256')).toBeNull();
    expect(paintingIdOf('painting:0')).toBeNull();
    expect(paintingIdOf('painting:')).toBeNull();
    expect(paintingIdOf('painting:x')).toBeNull();
    expect(paintingIdOf('apple')).toBeNull();
    expect(paintingIdOf('painting:1:2')).toBeNull();
    // 物品名能被背包键正则接受（存档校验不会把带画的档判成坏档）
    expect(/^i:[A-Za-z0-9_.:-]+$/.test(`i:${paintingItemName(3)}`)).toBe(true);
  });

  it('像素绘制算子', () => {
    const px = new Uint8Array(PAINTING_PIXELS);
    expect(isBlank(px)).toBe(true);
    expect(paintPixel(px, 3, 4, 5)).toBe(true);
    expect(px[4 * PAINTING_SIZE + 3]).toBe(5);
    // 重复画同色 / 越界 / 颜色越界都不算改动
    expect(paintPixel(px, 3, 4, 5)).toBe(false);
    expect(paintPixel(px, -1, 4, 5)).toBe(false);
    expect(paintPixel(px, 16, 4, 5)).toBe(false);
    expect(paintPixel(px, 3, 4, PAINTING_COLORS)).toBe(false);
    expect(paintPixel(px, 3.5, 4, 5)).toBe(false);

    // 连线：水平 / 垂直 / 斜线都要连续无断点
    const line = new Uint8Array(PAINTING_PIXELS);
    expect(paintLine(line, 0, 0, 15, 0, 2)).toBe(true);
    for (let x = 0; x < 16; x++) expect(line[x]).toBe(2);
    const diag = new Uint8Array(PAINTING_PIXELS);
    expect(paintLine(diag, 0, 0, 15, 15, 3)).toBe(true);
    for (let i = 0; i < 16; i++) expect(diag[i * PAINTING_SIZE + i]).toBe(3);
    // 连线端点越界时被裁掉，不会抛错
    const clipped = new Uint8Array(PAINTING_PIXELS);
    expect(() => paintLine(clipped, -5, -5, 40, 2, 1)).not.toThrow();
    expect(paintLine(line, 0, 0, 15, 0, 2)).toBe(false);

    // 填充：封闭区域只填内部，不越过边界
    const fill = new Uint8Array(PAINTING_PIXELS);
    for (let i = 0; i < 16; i++) {
      fill[i] = 1; // 上边
      fill[15 * PAINTING_SIZE + i] = 1; // 下边
      fill[i * PAINTING_SIZE] = 1; // 左边
      fill[i * PAINTING_SIZE + 15] = 1; // 右边
    }
    expect(floodFill(fill, 8, 8, 9)).toBe(true);
    expect(fill[8 * PAINTING_SIZE + 8]).toBe(9);
    expect(fill[0]).toBe(1);
    expect(fill[15]).toBe(1);
    // 同色填充 / 越界起点直接返回 false
    expect(floodFill(fill, 8, 8, 9)).toBe(false);
    expect(floodFill(fill, -1, 8, 9)).toBe(false);

    expect(clearPixels(fill)).toBe(true);
    expect(isBlank(fill)).toBe(true);
    expect(clearPixels(fill)).toBe(false);
  });

  it('RLE 存档编码', () => {
    const blank = new Uint8Array(PAINTING_PIXELS);
    expect(encodePixels(blank)).toBe('074');
    expect(decodePixels('074')).toEqual(blank);

    const px = new Uint8Array(PAINTING_PIXELS);
    for (let i = 0; i < px.length; i++) px[i] = i % PAINTING_COLORS;
    const text = encodePixels(px);
    expect(decodePixels(text)).toEqual(px);
    // 最坏情况（逐像素换色）也只占 768 字符
    expect(text.length).toBeLessThanOrEqual(PAINTING_PIXELS * 3);

    // 坏串一律拒绝，而不是解出半截画布
    expect(decodePixels('')).toBeNull();
    expect(decodePixels('07')).toBeNull();
    expect(decodePixels('g01')).toBeNull();
    expect(decodePixels('001')).toBeNull(); // 长度不足 256
    expect(decodePixels('074074')).toBeNull(); // 超过 256
    expect(decodePixels('fzz')).toBeNull();
    expect(() => encodePixels(new Uint8Array(4))).toThrow();
  });

  it('画仓库：id 分配 / 摆放 / 取下 / 支撑', () => {
    const store = makeStore();
    const a = store.create()!;
    const b = store.create()!;
    expect(a.id).toBe(1);
    expect(b.id).toBe(2);
    expect(store.size).toBe(2);
    expect(store.has(1)).toBe(true);
    expect(store.get(2)).toBe(b);
    expect(store.get(99)).toBeUndefined();

    const rev0 = store.revision;
    const px = new Uint8Array(PAINTING_PIXELS).fill(4);
    expect(store.setPixels(1, px)).toBe(true);
    expect(store.get(1)!.pixels[0]).toBe(4);
    expect(store.get(1)!.rev).toBe(2);
    expect(store.revision).toBeGreaterThan(rev0);
    // 尺寸 / 颜色非法的像素整体拒绝
    expect(store.setPixels(1, new Uint8Array(10))).toBe(false);
    const bad = new Uint8Array(PAINTING_PIXELS).fill(PAINTING_COLORS);
    expect(store.setPixels(1, bad)).toBe(false);
    expect(store.get(1)!.pixels[0]).toBe(4);

    // 摆放：同格同朝向互斥；同格不同朝向可以共存
    expect(store.place(1, 10, 20, 30, 0)).toBe(true);
    expect(store.place(2, 10, 20, 30, 0)).toBe(false);
    expect(store.place(2, 10, 20, 30, 1)).toBe(true);
    expect(store.place(1, 11, 20, 30, 0)).toBe(false); // 已挂出的不能重复挂
    expect(store.place(99, 0, 0, 0, 0)).toBe(false);
    expect(store.place(1, 1.5, 0, 0, 0)).toBe(false);
    expect(store.at(10, 20, 30, 0)!.id).toBe(1);
    expect(
      store
        .inCell(10, 20, 30)
        .map((p) => p.id)
        .sort(),
    ).toEqual([1, 2]);
    expect(store.placed().length).toBe(2);

    // 支撑查询：法线 +x 的画背靠 x-1 的方块；法线 -x 的画背靠 x+1
    expect(store.onSupport(9, 20, 30).map((p) => p.id)).toEqual([1]);
    expect(store.onSupport(11, 20, 30).map((p) => p.id)).toEqual([2]);
    expect(store.onSupport(10, 20, 30).length).toBe(0);

    // 挂着的时候不能删（否则墙上留残影）
    expect(store.remove(1)).toBe(false);
    expect(store.unplace(1)).toBe(true);
    expect(store.unplace(1)).toBe(false);
    expect(store.placed().length).toBe(1);
    expect(store.remove(1)).toBe(true);
    expect(store.has(1)).toBe(false);
    // id 复用最小空位
    expect(store.create()!.id).toBe(1);
  });

  it('容量上限', () => {
    const store = makeStore();
    for (let i = 0; i < MAX_PAINTINGS; i++) expect(store.create()).not.toBeNull();
    expect(store.size).toBe(MAX_PAINTINGS);
    expect(store.create()).toBeNull();
    // 存档里超过上限的条目会被结构校验拦下
    expect(isPaintingsSave({ v: 1, list: [{ id: MAX_PAINTINGS + 1, px: '074' }] })).toBe(false);
  });

  it('序列化 / 恢复往返与坏条目降级', () => {
    const store = makeStore();
    const a = store.create()!;
    const b = store.create()!;
    paintLine(a.pixels, 0, 0, 15, 15, 6);
    store.place(a.id, 1, 2, 3, 2);
    // b 保持未挂墙：恢复后 place 必须为 null（挂墙信息不被凭空补上）
    expect(b.place).toBeNull();
    const data = store.serialize();
    expect(data.v).toBe(1);
    expect(data.list.length).toBe(2);
    expect(isPaintingsSave(data)).toBe(true);

    const back = makeStore();
    expect(back.restore(data)).toBe(0);
    expect(back.size).toBe(2);
    expect(back.get(1)!.pixels).toEqual(a.pixels);
    expect(back.get(1)!.place).toEqual({ x: 1, y: 2, z: 3, face: 2 });
    expect(back.get(2)!.place).toBeNull();
    // 恢复后再序列化逐字节一致（幂等）
    expect(JSON.stringify(back.serialize())).toBe(JSON.stringify(data));

    // 坏条目逐条丢弃，好条目照常恢复
    const mixed = makeStore();
    expect(
      mixed.restore({
        v: 1,
        list: [
          { id: 1, px: '074' },
          { id: 2, px: 'zz' },
          { id: 1, px: '074' }, // id 重复
          { id: 3, px: '074', at: [5, 5, 5, 0] },
          { id: 4, px: '074', at: [5, 5, 5, 0] }, // 位置冲突
        ],
      }),
    ).toBe(3);
    expect(mixed.size).toBe(2);
    expect(mixed.has(1)).toBe(true);
    expect(mixed.has(3)).toBe(true);
    // 旧档缺省字段
    expect(makeStore().restore(undefined)).toBe(0);
    expect(makeStore().size).toBe(0);
  });

  it('存档结构校验', () => {
    expect(isPaintingsSave({ v: 1, list: [] })).toBe(true);
    expect(isPaintingsSave({ v: 2, list: [] })).toBe(false);
    expect(isPaintingsSave({ v: 1 })).toBe(false);
    expect(isPaintingsSave(null)).toBe(false);
    expect(isPaintingsSave({ v: 1, list: [{ id: 1 }] })).toBe(false);
    expect(isPaintingsSave({ v: 1, list: [{ id: 1, px: '074', at: [1, 2, 3] }] })).toBe(false);
    expect(isPaintingsSave({ v: 1, list: [{ id: 1, px: '074', at: [1, 2, 3, 4] }] })).toBe(false);
    expect(isPaintingsSave({ v: 1, list: [{ id: 1, px: '074', at: [1, 2, 3.5, 0] }] })).toBe(false);
    expect(isPaintingsSave({ v: 1, list: [{ id: 1, px: '074', at: [1, 2, 3, 2] }] })).toBe(true);
  });

  it('射线拾取：命中最近的画，方向背离时不相交', () => {
    const store = makeStore();
    const a = store.create()!;
    const b = store.create()!;
    store.place(a.id, 5, 10, 5, 0);
    store.place(b.id, 8, 10, 5, 0);
    // 从 +x 方向朝 -x 看：先碰到 b（x=8）再碰到 a（x=5）
    const hit = raycastPaintings(store, 12.5, 10.5, 5.5, -1, 0, 0, 6);
    expect(hit).not.toBeNull();
    expect(hit!.id).toBe(b.id);
    expect(hit!.dist).toBeCloseTo(12.5 - 9, 5);
    // 超出最大距离
    expect(raycastPaintings(store, 12.5, 10.5, 5.5, -1, 0, 0, 2)).toBeNull();
    // 射线从画的上方掠过
    expect(raycastPaintings(store, 12.5, 12.5, 5.5, -1, 0, 0, 20)).toBeNull();
    // 背离方向
    expect(raycastPaintings(store, 12.5, 10.5, 5.5, 1, 0, 0, 20)).toBeNull();
    // 没有挂墙的画不参与拾取
    const idle = makeStore();
    idle.create();
    expect(raycastPaintings(idle, 0.5, 0.5, 0.5, 1, 0, 0, 20)).toBeNull();
  });
});

describe('painting 与玩法衔接', () => {
  it('物品定义：画布 + 动态画物品', () => {
    expect(ITEMS.canvas).toBeDefined();
    expect(ITEMS.canvas.tile).toBe('canvas');
    expect(ITEMS.painting).toBeUndefined();
    const def = itemDef('painting:12');
    expect(def).toBeDefined();
    expect(def!.name).toBe('painting:12');
    expect(def!.tile).toBe('painting_item');
    expect(def!.label).toContain('12');
    // 动态物品不进静态表（方块库 / JEI 不会把它当成可合成物品列出）
    expect(itemDef('painting:999')).toBeUndefined();
    expect(itemDef('not_an_item')).toBeUndefined();
  });

  it('背包：画可以入包、堆叠与消耗', () => {
    const registry = new BlockRegistry();
    registerBuiltinBlocks(registry);
    const events = new EventService();
    const survival = new SurvivalState(events, registry);
    expect(survival.addItem('canvas', 2)).toBe(true);
    expect(survival.addItem('painting:5', 1)).toBe(true);
    expect(survival.addItem('painting:999', 1)).toBe(false);
    expect(survival.countKey('i:canvas')).toBe(2);
    expect(survival.countKey('i:painting:5')).toBe(1);
    expect(survival.consume({ kind: 'item', id: 'painting:5' }, 1)).toBe(true);
    expect(survival.countKey('i:painting:5')).toBe(0);
    // 掉落表口径同样认得 item:painting:<id>
    expect(survival.addDrop('item:painting:7', 1)).toBe(true);
    expect(survival.countKey('i:painting:7')).toBe(1);
  });

  it('合成配方：绘画台与画布', () => {
    const table = CRAFTING_RECIPES.find((r) => r.id === 'painting_table');
    expect(table).toBeDefined();
    expect(table!.result).toEqual({ material: 'painting_table', count: 1 });
    const canvas = CRAFTING_RECIPES.find((r) => r.id === 'canvas');
    expect(canvas).toBeDefined();
    expect(canvas!.result).toEqual({ material: 'item:canvas', count: 2 });

    const match = (grid: (string | null)[], size: number) => matchRecipe(grid, size)?.recipe.id;
    // 绘画台：3 木板 + 2 木棍（3×3）
    expect(
      match(['oak_planks', 'oak_planks', 'oak_planks', 'item:stick', null, 'item:stick', null, null, null], 3),
    ).toBe('painting_table');
    // 材料组：任一木板都行
    expect(
      match(['dead_planks', 'dead_planks', 'dead_planks', 'item:stick', null, 'item:stick', null, null, null], 3),
    ).toBe('painting_table');
    // 少一根木棍 / 多一个不相干材料都不该匹配
    expect(match(['oak_planks', 'oak_planks', 'oak_planks', 'item:stick', null, null, null, null, null], 3)).not.toBe(
      'painting_table',
    );
    expect(
      match(['oak_planks', 'oak_planks', 'oak_planks', 'item:stick', null, 'item:stick', 'item:stick', null, null], 3),
    ).not.toBe('painting_table');
    // 画布：3 白色羊毛 + 2 木棍 → 2（3×3，2×2 个人格放不下）
    expect(
      match(['white_wool', 'white_wool', 'white_wool', 'item:stick', null, 'item:stick', null, null, null], 3),
    ).toBe('canvas');
    expect(recipeFits(table!, 3)).toBe(true);
    expect(recipeFits(table!, 2)).toBe(false);
    expect(recipeFits(canvas!, 2)).toBe(false);
  });

  it('方块：绘画台末位追加，mod 起点顺延', () => {
    const registry = new BlockRegistry();
    registerBuiltinBlocks(registry);
    const def = registry.byNameGet('painting_table');
    expect(def).toBeDefined();
    expect(def!.id).toBe(358);
    expect(def!.solid).toBe(true);
    expect(def!.sound).toBe('wood');
    expect(def!.tiles.top).toBe('painting_table_top');
    expect(def!.tiles.side).toBe('painting_table_side');
    expect(registry.all().length).toBe(328);
    expect(MOD_BLOCK_ID_START).toBe(365);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65171);
  });

  it('存档校验：带画的存档合法，坏条目被拦下', () => {
    const store = makeStore();
    const p = store.create()!;
    paintLine(p.pixels, 0, 0, 15, 0, 8);
    store.place(p.id, 4, 5, 6, 1);
    const base = {
      version: 3,
      seed: 1,
      mode: 'survival',
      palette: [],
      edits: [],
      player: { x: 0, y: 40, z: 0, yaw: 0, pitch: 0, fly: false },
      survival: {
        health: 20,
        hunger: 20,
        saturation: 20,
        warmth: 0,
        breath: 15,
        inventory: [['i:painting:1', 1]] as [string, number][],
        spawn: { x: 0, y: 40, z: 0 },
      },
      dayTime: 0.3,
      hotbar: [{ kind: 'item', id: 'painting:1' }, null, null, null, null, null, null, null, null],
      slot: 0,
      settings: { sound: true, renderDistance: 6, sensitivity: 1, fov: 70 },
      savedAt: 1,
    };
    expect(validateSave({ ...base, paintings: store.serialize() })).toBe(true);
    // 旧档没有 paintings 字段仍然合法
    expect(validateSave(base)).toBe(true);
    // 结构非法的 paintings 让整份存档判坏（与熔炉 / 生态字段同口径）
    expect(validateSave({ ...base, paintings: { v: 1, list: [{ id: 0, px: '074' }] } })).toBe(false);
    expect(validateSave({ ...base, paintings: { v: 2, list: [] } })).toBe(false);
  });
});
