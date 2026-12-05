/**
 * P1b 纹理注册口 + 参数化纹理 DSL。
 *
 * 覆盖：
 * a. `validateTileSpec` 合法 / 各类非法，且一次报出全部错误
 * b. `paintFromSpec` 确定性（同 spec 逐像素一致、不同 spec 不同）
 * c. 7 种 pattern 都真的落到像素上（颜色出现在输出里，且落在该图案该在的位置）
 * d. `registerTile` 传非法 spec 抛错且不占图集格位
 * e. 命名空间名可注册；同名覆盖不占新格；spec 注册的像素与直接绘制一致
 * f. 图集容量守卫：已用 + 剩余 = 4096（64×64），且剩余 ≥ 下限
 *
 * 图集需要 canvas：这里用 jsdom + 假 2D 上下文（与 crack-overlay.test.ts 同法），
 * 只记录 `putImageData` 的像素，不碰 WebGL。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { ATLAS_CAPACITY, ATLAS_MIN_FREE_TILES, DEFAULT_GRID, TextureAtlas } from '../src/gfx/atlas';
import { paintFromSpec, TILE_SPEC_SIZE, type TilePattern, type TileSpec, validateTileSpec } from '../src/gfx/tileSpec';

const TILE = TILE_SPEC_SIZE;
/** 图集每行格数（容量开方）：16 位迁移后是 64，读回像素必须按它换算 */
const GRID = DEFAULT_GRID;
const WHITE = 0xffffff;
const RED = 0xff0000;

/** 逐像素渲染一张 spec，返回 16×16 的 hex 数组（未画到的格子为 -1） */
function render(spec: TileSpec) {
  const px = new Array<number>(TILE * TILE).fill(-1);
  const outside: string[] = [];
  paintFromSpec(spec)({
    set(x, y, hex) {
      if (x < 0 || y < 0 || x >= TILE || y >= TILE) {
        outside.push(`${x},${y}`);
        return;
      }
      px[y * TILE + x] = hex;
    },
  });
  const at = (x: number, y: number) => px[y * TILE + x];
  const colors = new Set(px.filter((v) => v >= 0));
  const count = (hex: number) => px.filter((v) => v === hex).length;
  return { px, at, colors, count, outside };
}

/** 单层 pattern 的 spec：白底、无噪声，便于断言「图案色确实出现」 */
function only(pattern: TilePattern): TileSpec {
  return { base: '#ffffff', noise: 0, patterns: [pattern] };
}

describe('a. validateTileSpec', () => {
  it('合法 spec 返回空数组', () => {
    expect(validateTileSpec({ base: '#a1b2c3' })).toEqual([]);
    expect(
      validateTileSpec({
        base: '#000000',
        noise: 0.4,
        patterns: [
          { type: 'ore', color: '#ffcc00', density: 0.3, seed: 7 },
          { type: 'speckle', color: '#ffffff', density: 1 },
          { type: 'border', color: '#333333', width: 2 },
          { type: 'stripes', color: '#884400', horizontal: false, width: 3 },
          { type: 'gradient', from: '#000000', to: '#ffffff', vertical: true },
          { type: 'brick', color: '#aa5533', mortar: '#554433', rows: 4 },
          { type: 'checker', color: '#112233', size: 4 },
        ],
      }),
    ).toEqual([]);
  });

  it('颜色格式错 / 缺必填字段都能报出', () => {
    const errors = validateTileSpec({ base: 'red' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('base');
    expect(errors[0]).toContain('#rrggbb');

    expect(validateTileSpec({}).some((e) => e.startsWith('base:'))).toBe(true);
    expect(validateTileSpec({ base: '#12345' })[0]).toContain('#rrggbb');
    expect(validateTileSpec({ base: '#12345g' })[0]).toContain('#rrggbb');
    expect(
      validateTileSpec({ base: '#ffffff', patterns: [{ type: 'brick', color: '#ffffff' }] }).some((e) =>
        e.includes('mortar'),
      ),
    ).toBe(true);
  });

  it('density / noise 越界、width / size / rows 非正整数都能报出', () => {
    expect(validateTileSpec({ base: '#ffffff', noise: 1.5 })[0]).toContain('noise');
    expect(validateTileSpec({ base: '#ffffff', noise: -0.1 })[0]).toContain('noise');
    expect(validateTileSpec(only({ type: 'ore', color: '#ffffff', density: 2 }))[0]).toContain('density');
    expect(validateTileSpec(only({ type: 'speckle', color: '#ffffff', density: -1 }))[0]).toContain('density');
    expect(validateTileSpec(only({ type: 'border', color: '#ffffff', width: 0 }))[0]).toContain('width');
    expect(validateTileSpec(only({ type: 'border', color: '#ffffff', width: 1.5 }))[0]).toContain('width');
    expect(validateTileSpec(only({ type: 'checker', color: '#ffffff', size: -4 }))[0]).toContain('size');
    expect(validateTileSpec(only({ type: 'brick', color: '#ffffff', mortar: '#000000', rows: 0 }))[0]).toContain(
      'rows',
    );
    expect(validateTileSpec(only({ type: 'stripes', color: '#ffffff', width: 0 }))[0]).toContain('width');
  });

  it('未知 type / 缺 type 报错', () => {
    const unknown = validateTileSpec({ base: '#ffffff', patterns: [{ type: 'glow', color: '#ffffff' }] });
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toContain('patterns[0].type');
    expect(unknown[0]).toContain('glow');

    const missing = validateTileSpec({ base: '#ffffff', patterns: [{ color: '#ffffff' }] });
    expect(missing[0]).toContain('patterns[0].type');
  });

  it('一次报出全部错误，而不是只报第一条', () => {
    const errors = validateTileSpec({
      base: 'nope',
      noise: 9,
      patterns: [
        { type: 'ore', color: 'x', density: 5 },
        { type: 'border', color: '#ffffff', width: -1 },
        { type: 'gradient', from: '#000000' },
      ],
    });
    // base + noise + ore.color + ore.density + border.width + gradient.to
    expect(errors.length).toBeGreaterThanOrEqual(6);
    expect(errors.some((e) => e.startsWith('base:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('noise:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('patterns[0].color:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('patterns[0].density:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('patterns[1].width:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('patterns[2].to:'))).toBe(true);
  });

  it('纯函数：不依赖图集状态，同一入参两次调用结果相同', () => {
    const spec = { base: 'bad', patterns: [{ type: 'nope' }] };
    expect(validateTileSpec(spec)).toEqual(validateTileSpec(spec));
  });
});

describe('b. paintFromSpec 确定性', () => {
  const spec: TileSpec = {
    base: '#7a5230',
    noise: 0.5,
    patterns: [
      { type: 'ore', color: '#33ccff', density: 0.5 },
      { type: 'border', color: '#101010', width: 1 },
    ],
  };

  it('同一 spec 调两次逐像素一致', () => {
    const a = render(spec);
    const b = render(spec);
    expect(b.px).toEqual(a.px);
    // 重复调用同一 painter 实例也一致（painter 内部不能残留 rng 状态）
    const painter = paintFromSpec(spec);
    const first = new Array<number>(TILE * TILE).fill(-1);
    const second = new Array<number>(TILE * TILE).fill(-1);
    const sink = (buf: number[]) => ({
      set(x: number, y: number, hex: number) {
        buf[y * TILE + x] = hex;
      },
    });
    painter(sink(first));
    painter(sink(second));
    expect(second).toEqual(first);
  });

  it('键序不同的等价 spec 产出相同像素（种子按内容派生）', () => {
    const a: TileSpec = {
      base: '#7a5230',
      noise: 0.5,
      patterns: [{ type: 'speckle', color: '#ffffff', density: 0.4 }],
    };
    const b: TileSpec = {
      patterns: [{ density: 0.4, color: '#ffffff', type: 'speckle' }],
      noise: 0.5,
      base: '#7a5230',
    };
    expect(render(b).px).toEqual(render(a).px);
  });

  it('不同 spec 产出不同像素', () => {
    const other: TileSpec = { ...spec, base: '#7a5231' };
    expect(render(other).px).not.toEqual(render(spec).px);
    const differentPattern: TileSpec = { ...spec, patterns: [{ type: 'speckle', color: '#33ccff', density: 0.5 }] };
    expect(render(differentPattern).px).not.toEqual(render(spec).px);
  });

  it('只画 16×16：不向越界坐标写像素', () => {
    const r = render({ base: '#ffffff', noise: 1, patterns: [{ type: 'ore', color: '#ff0000', density: 1 }] });
    expect(r.outside).toEqual([]);
    expect(r.px.every((v) => v >= 0)).toBe(true);
  });

  it('noise=0 时底色是纯色', () => {
    const r = render({ base: '#123456', noise: 0 });
    expect(r.colors.size).toBe(1);
    expect(r.count(0x123456)).toBe(TILE * TILE);
  });
});

describe('c. 7 种 pattern 都真的落到像素上', () => {
  it('ore：出现矿石色，且是不规则团块（非满屏）', () => {
    const r = render(only({ type: 'ore', color: '#ff0000', density: 0.5 }));
    expect(r.colors.has(RED)).toBe(true);
    const ore = r.px.filter((v) => v !== WHITE).length;
    expect(ore).toBeGreaterThan(0);
    expect(ore).toBeLessThan(TILE * TILE);
    // 团块：至少有一个 4 邻域相邻的同色像素对（均匀撒点很难出现）
    let adjacent = 0;
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE - 1; x++) if (r.at(x, y) !== WHITE && r.at(x + 1, y) !== WHITE) adjacent++;
    }
    expect(adjacent).toBeGreaterThan(0);
  });

  it('speckle：出现杂点色，密度越高点越多', () => {
    const low = render(only({ type: 'speckle', color: '#ff0000', density: 0.1 }));
    const high = render(only({ type: 'speckle', color: '#ff0000', density: 1 }));
    expect(low.colors.has(RED)).toBe(true);
    expect(high.count(RED)).toBeGreaterThan(low.count(RED));
    expect(high.count(RED)).toBeLessThan(TILE * TILE);
  });

  it('border：外框是该 pattern 色，内部保留底色', () => {
    const r = render(only({ type: 'border', color: '#ff0000', width: 2 }));
    expect(r.at(0, 0)).toBe(RED);
    expect(r.at(15, 15)).toBe(RED);
    expect(r.at(1, 8)).toBe(RED);
    expect(r.at(2, 8)).toBe(WHITE);
    expect(r.at(8, 8)).toBe(WHITE);
    expect(r.count(RED)).toBe(TILE * TILE - 12 * 12);
  });

  it('stripes：横向条纹按宽度交替', () => {
    const r = render(only({ type: 'stripes', color: '#ff0000', width: 2 }));
    expect(r.at(0, 0)).toBe(RED);
    expect(r.at(0, 1)).toBe(RED);
    expect(r.at(0, 2)).toBe(WHITE);
    expect(r.at(15, 0)).toBe(RED);
  });

  it('stripes：horizontal=false 时改成竖向条纹', () => {
    const r = render(only({ type: 'stripes', color: '#ff0000', horizontal: false, width: 2 }));
    expect(r.at(0, 0)).toBe(RED);
    expect(r.at(1, 15)).toBe(RED);
    expect(r.at(2, 0)).toBe(WHITE);
  });

  it('gradient：两端是 from / to，中间是过渡色', () => {
    const r = render(only({ type: 'gradient', from: '#000000', to: '#ffffff' }));
    expect(r.at(0, 0)).toBe(0x000000);
    expect(r.at(15, 15)).toBe(WHITE);
    const mid = r.at(0, 8) as number;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(WHITE);
  });

  it('gradient：vertical=false 时沿 x 方向渐变', () => {
    const r = render(only({ type: 'gradient', from: '#000000', to: '#ffffff', vertical: false }));
    expect(r.at(0, 15)).toBe(0x000000);
    expect(r.at(15, 0)).toBe(WHITE);
  });

  it('brick：砖体色与灰缝色都出现，且上下两行错缝', () => {
    const r = render(only({ type: 'brick', color: '#aa5533', mortar: '#101010', rows: 4 }));
    expect(r.colors.has(0xaa5533)).toBe(true);
    expect(r.colors.has(0x101010)).toBe(true);
    // rows=4 → 砖高 4：第 0 行是横向灰缝，第 1 行与第 5 行砖缝错开半块
    expect(r.at(3, 0)).toBe(0x101010);
    const joints = (y: number) => {
      const xs: number[] = [];
      for (let x = 0; x < TILE; x++) if (r.at(x, y) === 0x101010) xs.push(x);
      return xs;
    };
    expect(joints(1)).not.toEqual(joints(5));
    expect(joints(1).length).toBeGreaterThan(0);
  });

  it('checker：按 size 交替，格子色正确', () => {
    const r = render(only({ type: 'checker', color: '#ff0000', size: 4 }));
    expect(r.at(0, 0)).toBe(RED);
    expect(r.at(3, 3)).toBe(RED);
    expect(r.at(4, 0)).toBe(WHITE);
    expect(r.at(4, 4)).toBe(RED);
    expect(r.count(RED)).toBe((TILE * TILE) / 2);
  });

  it('多层叠加按顺序绘制（后层盖住前层）', () => {
    const r = render({
      base: '#ffffff',
      noise: 0,
      patterns: [
        { type: 'checker', color: '#ff0000', size: 8 },
        { type: 'border', color: '#0000ff', width: 1 },
      ],
    });
    expect(r.at(0, 0)).toBe(0x0000ff); // 边框盖住了棋盘格
    expect(r.at(1, 1)).toBe(RED);
  });
});

describe('d. registerTile 传非法 spec：抛错且不占格位', () => {
  it('报出全部错误项，图集格数不变', () => {
    const atlas = createAtlas();
    const before = atlas.tileCount;
    expect(() => atlas.registerTile('my_mod:broken', { base: 'red', noise: 2 } as TileSpec)).toThrowError(
      /非法的纹理 spec/,
    );
    try {
      atlas.registerTile('my_mod:broken', { base: 'red', noise: 2 } as TileSpec);
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('base');
      expect(message).toContain('noise');
      expect(message).toContain('2 项');
    }
    expect(atlas.tileCount).toBe(before);
    expect(atlas.hasTile('my_mod:broken')).toBe(false);
  });

  it('非法命名空间名抛错且不占格位', () => {
    const atlas = createAtlas();
    const before = atlas.tileCount;
    expect(() => atlas.registerTile('a:b:c', { base: '#ffffff' })).toThrowError(/非法的纹理名/);
    expect(atlas.tileCount).toBe(before);
  });
});

describe('e. 命名空间名与同名覆盖', () => {
  it('命名空间名可注册，UV 与已有 tile 不同', () => {
    const atlas = createAtlas();
    const before = atlas.tileCount;
    atlas.registerTile('my_mod:ruby_block', { base: '#cc2244', noise: 0.3 });
    expect(atlas.tileCount).toBe(before + 1);
    expect(atlas.hasTile('my_mod:ruby_block')).toBe(true);
    expect(atlas.uv('my_mod:ruby_block')).not.toEqual(atlas.uv('stone'));
  });

  it('spec 注册出的像素与直接 paintFromSpec 逐像素一致', () => {
    const atlas = createAtlas();
    const spec: TileSpec = {
      base: '#3366aa',
      noise: 0.6,
      patterns: [
        { type: 'ore', color: '#ffe066', density: 0.6, seed: 42 },
        { type: 'border', color: '#0a0a0a', width: 1 },
      ],
    };
    atlas.registerTile('my_mod:ore_block', spec);
    const expected = render(spec).px;
    expect(atlasTilePixels(atlas, 'my_mod:ore_block')).toEqual(expected);
  });

  it('同名覆盖不占新格', () => {
    const atlas = createAtlas();
    atlas.registerTile('my_mod:gem', { base: '#00ff00' });
    const afterFirst = atlas.tileCount;
    atlas.registerTile('my_mod:gem', { base: '#ff00ff' });
    expect(atlas.tileCount).toBe(afterFirst);
    expect(atlasTilePixels(atlas, 'my_mod:gem').every((v) => v === 0xff00ff)).toBe(true);
  });

  it('内置 painter 路径不受影响（函数入参仍可用）', () => {
    const atlas = createAtlas();
    const before = atlas.tileCount;
    atlas.registerTile('my_mod:fn_tile', (setPixel) => {
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) setPixel(x, y, 0x010203);
    });
    expect(atlas.tileCount).toBe(before + 1);
    expect(atlasTilePixels(atlas, 'my_mod:fn_tile').every((v) => v === 0x010203)).toBe(true);
  });
});

describe('f. 图集容量守卫', () => {
  it('已用 + 剩余 = 容量，且剩余不低于下限', () => {
    const atlas = createAtlas();
    expect(ATLAS_CAPACITY).toBe(4096);
    expect(atlas.tileCount + atlas.freeTiles).toBe(ATLAS_CAPACITY);
    expect(atlas.freeTiles).toBeGreaterThanOrEqual(ATLAS_MIN_FREE_TILES);
    // 内置 + 插件植物已占用的格数：写死一个下界，防止「剩余」被算成虚高
    expect(atlas.tileCount).toBeGreaterThan(200);
  });

  it('注册失败与覆盖都不会改变剩余格数', () => {
    const atlas = createAtlas();
    const free = atlas.freeTiles;
    atlas.registerTile('my_mod:a', { base: '#ffffff' });
    atlas.registerTile('my_mod:a', { base: '#000000' });
    expect(atlas.freeTiles).toBe(free - 1);
    expect(() => atlas.registerTile('my_mod:b', { base: 'oops' } as TileSpec)).toThrow();
    expect(atlas.freeTiles).toBe(free - 1);
  });
});

// ---- 图集测试脚手架：jsdom + 假 2D 上下文（只记录 putImageData 的像素） ----

interface FakeCanvas {
  width: number;
  height: number;
  style: Record<string, unknown>;
  getContext(kind: string): unknown;
}

/** 图集画布像素：`x,y` → 0xrrggbb，用于把 spec 注册结果读回来比对 */
let canvasPixels: Map<string, number>;
let atlasUnderTest: TextureAtlas | null = null;

beforeEach(() => {
  canvasPixels = new Map();
  atlasUnderTest = null;
});

function installFakeDom(): void {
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

  const makeContext = () => ({
    clearRect() {},
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    fillRect() {},
    drawImage() {},
    imageSmoothingEnabled: false,
    putImageData(image: FakeImageData, dx: number, dy: number) {
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const i = (y * image.width + x) * 4;
          const hex = (image.data[i] << 16) | (image.data[i + 1] << 8) | image.data[i + 2];
          canvasPixels.set(`${dx + x},${dy + y}`, hex);
        }
      }
    },
    getImageData() {
      return new FakeImageData(new Uint8ClampedArray(TILE * TILE * 4), TILE, TILE);
    },
  });

  const fakeCanvas = (): FakeCanvas => {
    const canvas: FakeCanvas = {
      width: 0,
      height: 0,
      style: {},
      getContext: () => makeContext(),
    };
    return canvas;
  };

  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : {}),
  };
}

/** 构造一张图集（首次调用时装好假 DOM） */
function createAtlas(): TextureAtlas {
  if (atlasUnderTest) return atlasUnderTest;
  installFakeDom();
  canvasPixels = new Map();
  const atlas = new TextureAtlas();
  atlasUnderTest = atlas;
  return atlas;
}

/** 从假画布里读回一张 tile 的 16×16 像素（行优先） */
function atlasTilePixels(atlas: TextureAtlas, name: string): number[] {
  const [u0, v0] = atlas.uv(name);
  // uv 带内缩，取 tile 起点：col = u0 * GRID，row = (1 - v0) * GRID - 1
  const col = Math.round(u0 * GRID);
  const row = Math.round((1 - v0) * GRID) - 1;
  const out: number[] = [];
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const hex = canvasPixels.get(`${col * TILE + x},${row * TILE + y}`);
      out.push(hex === undefined ? -1 : hex);
    }
  }
  return out;
}
