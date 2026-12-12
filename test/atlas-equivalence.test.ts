import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_GRID,
  MAX_GRID,
  TextureAtlas,
  TILE_INSET,
  TILE_UV_SIZE,
  tileInsetFor,
  tileUvSizeFor,
} from '../src/gfx/atlas';
import { installTiledAtlas } from '../src/world/tiledAtlas';

/**
 * 图集扩容（GRID 32 → 64）等价性守护。
 *
 * Node 侧无真实 canvas：painter 操作纯内存 Px(Uint8ClampedArray)，与 GRID 无关，
 * 因此最小 canvas stub 即可拿到真实 16×16 RGBA 与 uv()，无需新依赖。
 *
 * 核心不变量：UV 数值随 GRID 变化，但采样像素不变。
 *   insetPx  = TILE_INSET(grid) * (TILE*grid) = 0.64（恒定）
 *   tileWpx  = tileUvSize(grid)[0] * (TILE*grid) = 14.72（恒定）
 */

class MemCanvas {
  width = 0;
  height = 0;
  private buf = new Uint8ClampedArray(0);
  private ensure() {
    if (this.buf.length !== this.width * this.height * 4)
      this.buf = new Uint8ClampedArray(this.width * this.height * 4);
  }
  getContext(kind: string) {
    if (kind !== '2d') return null;
    this.ensure();
    const self = this;
    return {
      clearRect(x: number, y: number, w: number, h: number) {
        const x0 = Math.max(0, x);
        const y0 = Math.max(0, y);
        const x1 = Math.min(self.width, x + w);
        const y1 = Math.min(self.height, y + h);
        for (let r = y0; r < y1; r++) self.buf.fill(0, (r * self.width + x0) * 4, (r * self.width + x1) * 4);
      },
      putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number) {
        // 真实 canvas 会裁剪越界写入；stub 照做，否则小 GRID 实例会写出缓冲区
        for (let r = 0; r < img.height; r++) {
          const ty = dy + r;
          if (ty < 0 || ty >= self.height) continue;
          for (let c = 0; c < img.width; c++) {
            const tx = dx + c;
            if (tx < 0 || tx >= self.width) continue;
            const src = (r * img.width + c) * 4;
            const dst = (ty * self.width + tx) * 4;
            self.buf[dst] = img.data[src];
            self.buf[dst + 1] = img.data[src + 1];
            self.buf[dst + 2] = img.data[src + 2];
            self.buf[dst + 3] = img.data[src + 3];
          }
        }
      },
      getImageData(x: number, y: number, w: number, h: number) {
        const out = new Uint8ClampedArray(w * h * 4);
        for (let r = 0; r < h; r++)
          out.set(self.buf.subarray(((y + r) * self.width + x) * 4, ((y + r) * self.width + x + w) * 4), r * w * 4);
        return new ImageData(out, w, h);
      },
      drawImage() {},
      setTransform() {},
      fillRect() {},
      imageSmoothingEnabled: false,
      fillStyle: '',
    };
  }
  toDataURL() {
    return 'data:,';
  }
}

let a32: TextureAtlas;
let a64: TextureAtlas;

beforeAll(() => {
  (
    globalThis as unknown as {
      document: { createElement: (t: string) => HTMLElement };
    }
  ).document = {
    createElement: (t: string) => (t === 'canvas' ? new MemCanvas() : ({} as unknown as HTMLElement)),
  };
  (
    globalThis as unknown as {
      ImageData: { new (data: Uint8ClampedArray, w: number, h: number): ImageData };
    }
  ).ImageData = class {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {}
  };
  a32 = new TextureAtlas({ grid: 32 });
  a64 = new TextureAtlas({ grid: 64 });
});

const sha = (b: Uint8ClampedArray) => createHash('sha256').update(Buffer.from(b)).digest('hex');

describe('图集扩容 4096 槽', () => {
  it('默认档为 64，硬上限 64，且默认导出常量与默认档一致', () => {
    expect(DEFAULT_GRID).toBe(64);
    expect(MAX_GRID).toBe(64);
    expect(TILE_INSET).toBeCloseTo(tileInsetFor(64), 12);
    expect(TILE_UV_SIZE[0]).toBeCloseTo(tileUvSizeFor(64)[0], 12);
    // 默认实例与常量同档
    expect(a64.grid).toBe(DEFAULT_GRID);
    expect(a64.tileUvSize[0]).toBeCloseTo(TILE_UV_SIZE[0], 12);
  });

  it('内缩像素与平铺宽度在任意 GRID 下恒定', () => {
    for (const grid of [16, 32, 64]) {
      const size = 16 * grid;
      expect(tileInsetFor(grid) * size).toBeCloseTo(0.64, 9);
      expect(tileUvSizeFor(grid)[0] * size).toBeCloseTo(14.72, 9);
      expect(tileUvSizeFor(grid)[1] * size).toBeCloseTo(14.72, 9);
    }
  });

  it('非法 GRID 被拒绝（非 2 的幂 / 超上限 / <1）', () => {
    expect(() => new TextureAtlas({ grid: 0 })).toThrow();
    expect(() => new TextureAtlas({ grid: 3 })).toThrow();
    expect(() => new TextureAtlas({ grid: 128 })).toThrow();
  });

  it('tiled shader cache key 带 UV 签名：uvSig 真实参与 key（旧 v2 key 已消失）', () => {
    // 关键：不能只断言两实例 key 不同——mat.uuid 本身就会造成差异，
    // 即使删掉 uvSig 断言仍通过（假阳性）。必须断言 key 内含各自 GRID 的 UV 签名数字。
    const m32 = new THREE.MeshBasicMaterial();
    const m64 = new THREE.MeshBasicMaterial();
    installTiledAtlas(m32, tileUvSizeFor(32));
    installTiledAtlas(m64, tileUvSizeFor(64));
    const k32 = m32.customProgramCacheKey();
    const k64 = m64.customProgramCacheKey();
    expect(k32).not.toContain('tiled-atlas-v2-');
    // uvSig = tileUvSize[0].toFixed(9)，若删掉 uvSig 这两条会失败
    expect(k32).toContain(tileUvSizeFor(32)[0].toFixed(9));
    expect(k64).toContain(tileUvSizeFor(64)[0].toFixed(9));
    // 两档 UV 签名确实不同，且 key 随之不同
    expect(tileUvSizeFor(32)[0]).not.toBe(tileUvSizeFor(64)[0]);
    expect(k32).not.toBe(k64);
  });

  it('小 GRID 实例：容量越界抛错（按实例 GRID 计）、同名覆盖幂等', () => {
    const small = new TextureAtlas({ grid: 32 }); // 1024 槽，内置约 272 张
    const noop = () => {};
    let used = small.tileNames().length;
    expect(used).toBeLessThan(1024);
    for (let i = 0; used < 1024; i++, used++) small.registerTile(`extra_${i}`, noop);
    expect(() => small.registerTile('overflow_tile', noop)).toThrow(/图集已满（1024 格）/);
    // 同名注册不占新槽，且保持原索引
    const before = small.tileNames().indexOf('stone');
    expect(() => small.registerTile('stone', noop)).not.toThrow();
    expect(small.tileNames().indexOf('stone')).toBe(before);
    expect(small.tileNames().length).toBe(1024);
  });
});

describe('GRID 32 vs 64 渲染像素等价', () => {
  it('tile 名称与顺序完全一致（append-only 不漂移）', () => {
    const n32 = a32.tileNames();
    const n64 = a64.tileNames();
    expect(n32).toEqual(n64);
    expect(new Set(n64).size).toBe(n64.length);
    expect(n64.length).toBeGreaterThan(200);
    expect(n64.length).toBeLessThanOrEqual(64 * 64);
  });

  it('全部内置 tile 的 16×16 源像素逐字节一致', () => {
    const names = a32.tileNames();
    for (const name of names) {
      const p32 = a32.tileImageData(name);
      const p64 = a64.tileImageData(name);
      expect(p32).not.toBeNull();
      expect(sha(p64!.data)).toBe(sha(p32!.data));
    }
  });

  it('uv() 的 tile 内局部内缩像素逐点相等（UV 数值变、采样窗口不变）', () => {
    const names = a32.tileNames();
    names.forEach((name, idx) => {
      const [u0_32, v0_32, u1_32, v1_32] = a32.uv(name);
      const [u0_64, v0_64, u1_64, v1_64] = a64.uv(name);
      // U：tile 起点相对本格左边缘的内缩像素 = u0*size - col*TILE
      const insetU32 = u0_32 * 512 - (idx % 32) * 16;
      const insetU64 = u0_64 * 1024 - (idx % 64) * 16;
      expect(insetU64).toBeCloseTo(insetU32, 9);
      expect(insetU64).toBeCloseTo(0.64, 9);
      // V：v0 = 1-(row+1)/GRID+inset，v1 = 1-row/GRID-inset
      // 故 (1-v1)*size = row*TILE + inset*size，tile 顶边内缩 = (1-v1)*size - row*TILE = 0.64
      const insetV32 = (1 - v1_32) * 512 - Math.floor(idx / 32) * 16;
      const insetV64 = (1 - v1_64) * 1024 - Math.floor(idx / 64) * 16;
      expect(insetV64).toBeCloseTo(insetV32, 9);
      expect(insetV64).toBeCloseTo(0.64, 9);
      // 采样窗口宽度（像素）两档恒等
      expect((u1_64 - u0_64) * 1024).toBeCloseTo((u1_32 - u0_32) * 512, 9);
      expect((v1_64 - v0_64) * 1024).toBeCloseTo((v1_32 - v0_32) * 512, 9);
    });
  });
});
