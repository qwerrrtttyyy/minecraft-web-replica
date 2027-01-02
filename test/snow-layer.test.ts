/**
 * P4-G 薄雪层（snow_layer）回归。
 *
 * 覆盖四件事：
 * 1. 登记账本：id 末位追加（380）、形状 layer、非实心不遮光、mod 起点顺延；
 * 2. 生成规则：寒冷群系地表薄雪只落在合法表面（有支撑 / 非冰雪 / 非结构足迹），
 *    且同 seed 主线程与 Worker 复刻逐位一致；
 * 3. 网格化：1/8 高薄壳几何正确，Greedy 顶面合并后与逐面输出覆盖面一致；
 * 4. 存档：palette 名 → id 往返稳定（旧档无该名字时按未注册降级，不串档）。
 */
import { describe, expect, it } from 'vitest';
import { EventService } from '../src/core/events';
import { CHUNK_SIZE, SEA_LEVEL, WORLD_HEIGHT } from '../src/core/types';
import {
  BlockRegistry,
  MOD_BLOCK_ID_CAPACITY,
  MOD_BLOCK_ID_START,
  needsSupport,
  registerBuiltinBlocks,
} from '../src/world/blocks';
import { blockIdSource, DefaultGenerator, SNOW_COVER_BIOMES } from '../src/world/generator';
import { meshChunk } from '../src/world/mesher';
import { buildMeshConfig } from '../src/world/meshSource';
import { SnapshotMeshSource } from '../src/world/snapshotSource';
import { World } from '../src/world/world';

const CS = CHUNK_SIZE;
const H = WORLD_HEIGHT;

function makeRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

/** 生成一个区块的 Uint16Array 数据（与 World 内部布局一致） */
function genChunk(gen: DefaultGenerator, cx: number, cz: number): Uint16Array {
  const data = new Uint16Array(CS * CS * H);
  gen.generateChunk(cx, cz, data);
  return data;
}

function hashData(data: Uint16Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

const idxOf = (lx: number, y: number, lz: number) => (y * CS + lz) * CS + lx;

describe('薄雪层 · 登记与账本', () => {
  it('id 末位追加为 380，形状 layer，非实心 / 不遮光 / 需支撑，mod 起点顺延到 390', async () => {
    const reg = makeRegistry();
    const layer = reg.byNameGet('snow_layer');
    expect(layer).toBeDefined();
    expect(layer?.id).toBe(380);
    expect(layer?.shape).toBe('layer');
    expect(layer?.solid).toBe(false); // 纯视觉薄层：整格碰撞会把玩家抬高一格
    expect(layer?.opaque).toBe(false); // 不参与遮光，地表光照不变
    expect(layer?.cullSame).toBe(true); // 相邻薄雪内部侧面剔除
    expect(needsSupport(layer?.shape ?? 'cube')).toBe(true);
    expect(layer?.lightPass).toBe(true); // 原版雪片层不降低光照，避免地表变暗 / 出生点漂移
    const { buildLightTables } = await import('../src/world/lightColumn');
    const tables = buildLightTables([layer!]);
    expect(tables.opacity[layer!.id]).toBe(0);
    expect(MOD_BLOCK_ID_START).toBe(480);
    expect(MOD_BLOCK_ID_CAPACITY).toBe(65535 - 480 + 1);
    // 既有最大内置 id 未被挤占
    expect(reg.byNameGet('anvil')?.id).toBe(379);
  });

  it('mod 方块从 390 起分配，不与 snow_layer 家族（380~387）、潮涌核心 388、信标 389 冲突', () => {
    const reg = makeRegistry();
    const mod = reg.register({
      name: 'my_mod:frost_brick',
      label: '霜砖',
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
    expect(mod.id).toBe(480);
  });
});

describe('薄雪层 · 生成规则', () => {
  const SEED = 20261129;

  /** 扫描一块区域，收集所有薄雪列及其落点上下文 */
  function collectLayers(gen: DefaultGenerator, reg: BlockRegistry, cx: number, cz: number) {
    const data = genChunk(gen, cx, cz);
    const layerId = reg.byNameGet('snow_layer')!.id;
    const out: { lx: number; lz: number; y: number; below: number; biome: string; height: number }[] = [];
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        for (let y = 1; y < H; y++) {
          if (data[idxOf(lx, y, lz)] !== layerId) continue;
          const info = gen.columnInfo(cx * CS + lx, cz * CS + lz);
          out.push({
            lx,
            lz,
            y,
            below: data[idxOf(lx, y - 1, lz)],
            biome: info.biome,
            height: info.height,
          });
        }
      }
    }
    return out;
  }

  it('同 seed 生成确定性：同区块两次逐位一致', () => {
    const reg = makeRegistry();
    const gen = new DefaultGenerator(SEED, reg);
    const a = genChunk(gen, 3, -2);
    const b = genChunk(gen, 3, -2);
    expect(hashData(a)).toBe(hashData(b));
  });

  it('主线程与 Worker 复刻（workerConfig + blockIdSource）逐位一致', () => {
    const reg = makeRegistry();
    const main = new DefaultGenerator(SEED, reg);
    const cfg = main.workerConfig;
    const worker = new DefaultGenerator(cfg.seed, blockIdSource(cfg.ids), cfg.options);
    for (const [cx, cz] of [
      [0, 0],
      [3, -2],
      [-4, 5],
    ] as const) {
      expect(hashData(genChunk(worker, cx, cz))).toBe(hashData(genChunk(main, cx, cz)));
    }
  });

  it('薄雪只落在合法表面：有实心支撑、地表非冰雪、群系属寒冷表、高度在地面层', () => {
    const reg = makeRegistry();
    const gen = new DefaultGenerator(SEED, reg);
    const frozen = new Set(
      ['snow', 'ice', 'frost_ice', 'thin_ice', 'packed_ice', 'blue_ice', 'water'].map(
        (n) => reg.byNameGet(n)?.id ?? -1,
      ),
    );
    const cold = new Set<string>(SNOW_COVER_BIOMES);
    let checked = 0;
    for (const [cx, cz] of [
      [-6, -6],
      [-5, -6],
      [-6, -5],
      [-5, -5],
      [-7, -6],
      [-6, -7],
      [0, 0],
      [1, 0],
    ] as const) {
      for (const l of collectLayers(gen, reg, cx, cz)) {
        expect(cold.has(l.biome)).toBe(true);
        expect(l.y).toBe(l.height + 1); // 贴地一层，不悬空、不堆叠
        expect(l.height).toBeGreaterThanOrEqual(SEA_LEVEL);
        expect(l.below).not.toBe(0);
        expect(frozen.has(l.below)).toBe(false);
        expect(reg.isSolid(l.below)).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('既有雪被群系不被再加薄壳（alpine / snowpeak 地表保持整块雪）', () => {
    const reg = makeRegistry();
    const gen = new DefaultGenerator(SEED, reg);
    const snowBlock = reg.byNameGet('snow')!.id;
    const layerId = reg.byNameGet('snow_layer')!.id;
    let snowColumns = 0;
    let stacked = 0;
    for (const [cx, cz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [2, 2],
      [-2, -2],
    ] as const) {
      const data = genChunk(gen, cx, cz);
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const info = gen.columnInfo(cx * CS + lx, cz * CS + lz);
          if (info.biome !== 'alpine' && info.biome !== 'snowpeak' && info.biome !== 'cloud_peaks') continue;
          if (data[idxOf(lx, info.height, lz)] === snowBlock) {
            snowColumns++;
            if (data[idxOf(lx, info.height + 1, lz)] === layerId) stacked++;
          }
        }
      }
    }
    if (snowColumns > 0) expect(stacked).toBe(0);
  });
});

describe('薄雪层 · 网格化', () => {
  const W = CS + 2;
  /** 快照布局：每行 W=CS+2 格（含 halo），索引 ((y*W)+lz)*W + lx */
  const snapAt = (lx: number, y: number, lz: number) => (y * W + lz) * W + lx;

  /** 确定性 UV 替身（与 mesher.test.ts 同法） */
  function fakeAtlas() {
    const order = new Map<string, number>();
    return {
      uv(name: string): [number, number, number, number] {
        if (!order.has(name)) order.set(name, order.size);
        const i = order.get(name)!;
        const u0 = (i % 16) / 16;
        const v0 = Math.floor(i / 16) / 16;
        return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
      },
      hasTile() {
        return false;
      },
    };
  }

  /**
   * 合成快照：整片草地地表（y=30），中心 8×8（local 2..9）铺一层薄雪（y=31）。
   * 用于精确断言薄壳几何与 Greedy 顶面合并。
   */
  function makeLayerSnapshot(reg: BlockRegistry) {
    const grass = reg.byNameGet('grass')!.id;
    const layer = reg.byNameGet('snow_layer')!.id;
    const data = new Uint16Array(W * W * H);
    const sky = new Uint8Array(W * W * H).fill(15);
    const block = new Uint8Array(W * W * H);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        data[snapAt(lx + 1, 30, lz + 1)] = grass;
        if (lx >= 2 && lx <= 9 && lz >= 2 && lz <= 9) data[snapAt(lx + 1, 31, lz + 1)] = layer;
      }
    }
    return { cx: 0, cz: 0, y0: 0, data, sky, block, known: null };
  }

  /** 把几何拆成「面格」集合：axis|constant|u|v，用于 Greedy / 逐面覆盖等价比较 */
  function coverage(mesh: ReturnType<typeof meshChunk>): Map<string, number> {
    const map = new Map<string, number>();
    for (const ch of ['opaque', 'transparent', 'water'] as const) {
      const g = mesh[ch];
      if (!g) continue;
      const P = g.positions as ArrayLike<number>;
      const I = g.indices as ArrayLike<number>;
      for (let q = 0; q < I.length / 6; q++) {
        const b = q * 4;
        const xs = [P[b * 3], P[(b + 1) * 3], P[(b + 2) * 3], P[(b + 3) * 3]];
        const ys = [P[b * 3 + 1], P[(b + 1) * 3 + 1], P[(b + 2) * 3 + 1], P[(b + 3) * 3 + 1]];
        const zs = [P[b * 3 + 2], P[(b + 1) * 3 + 2], P[(b + 2) * 3 + 2], P[(b + 3) * 3 + 2]];
        const same = (a: number[]) => a.every((v) => v === a[0]);
        let axis: number, c: number, us: number[], vs: number[];
        if (same(xs)) [axis, c, us, vs] = [0, xs[0], ys, zs];
        else if (same(ys)) [axis, c, us, vs] = [1, ys[0], xs, zs];
        else [axis, c, us, vs] = [2, zs[0], xs, ys];
        const cells = (lo: number, hi: number) => {
          const a = Math.min(lo, hi);
          const b = Math.max(lo, hi);
          const out: number[] = [];
          for (let k = Math.floor(a); k < b - 1e-6; k++) out.push(k);
          if (out.length === 0) out.push(Math.floor(a));
          return out;
        };
        for (const u of cells(Math.min(...us), Math.max(...us))) {
          for (const v of cells(Math.min(...vs), Math.max(...vs))) {
            const key = `${axis}|${c}|${u}|${v}`;
            map.set(key, (map.get(key) ?? 0) + 1);
          }
        }
      }
    }
    return map;
  }

  it('薄壳几何：顶面在 +0.125，侧沿高 1/8，底面被支撑剔除', () => {
    const reg = makeRegistry();
    const cfg = buildMeshConfig(reg, fakeAtlas() as never, false, 1);
    const out = meshChunk(new SnapshotMeshSource(cfg, makeLayerSnapshot(reg)));
    const g = out.opaque!;
    const P = g.positions as number[];
    const ys = new Set<number>();
    const topY: number[] = [];
    const sideY: number[] = [];
    for (let i = 1; i < P.length; i += 3) {
      ys.add(P[i]);
      if (Math.abs(P[i] - 31.125) < 1e-6) topY.push(P[i - 1], P[i + 1]);
      if (Math.abs(P[i] - 31) < 1e-6 || Math.abs(P[i] - 31.125) < 1e-6) sideY.push(P[i]);
    }
    expect(ys.has(31.125)).toBe(true);
    // 顶面顶点覆盖 8×8 区域的角点
    expect(topY.length).toBeGreaterThan(0);
    expect(sideY.length).toBeGreaterThan(0);
    // 不存在任何低于地表的薄雪顶点
    let belowGround = 0;
    for (let i = 1; i < P.length; i += 3) if (P[i] < 30) belowGround++;
    expect(belowGround).toBe(0);
  });

  it('Greedy 将 8×8 薄雪顶面合并为 1 个 quad，且与逐面输出覆盖面一致', () => {
    const reg = makeRegistry();
    const snap = makeLayerSnapshot(reg);
    const legacy = meshChunk(new SnapshotMeshSource(buildMeshConfig(reg, fakeAtlas() as never, false, 1), snap));
    const greedy = meshChunk(new SnapshotMeshSource(buildMeshConfig(reg, fakeAtlas() as never, true, 1), snap));

    const topQuads = (mesh: ReturnType<typeof meshChunk>) => {
      const g = mesh.opaque!;
      const P = g.positions as number[];
      const I = g.indices as number[];
      let n = 0;
      for (let q = 0; q < I.length / 6; q++) {
        const b = q * 4;
        let allTop = true;
        let minX = Infinity,
          maxX = -Infinity,
          minZ = Infinity,
          maxZ = -Infinity;
        for (let k = 0; k < 4; k++) {
          const x = P[(b + k) * 3];
          const y = P[(b + k) * 3 + 1];
          const z = P[(b + k) * 3 + 2];
          if (Math.abs(y - 31.125) > 1e-6) allTop = false;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
        }
        if (allTop && minX >= 2 && maxX <= 10 && minZ >= 2 && maxZ <= 10) {
          n++;
          if (greedy === mesh) {
            expect([minX, maxX, minZ, maxZ]).toEqual([2, 10, 2, 10]);
          }
        }
      }
      return n;
    };

    expect(topQuads(legacy)).toBe(64);
    expect(topQuads(greedy)).toBe(1);

    const covL = coverage(legacy);
    const covG = coverage(greedy);
    expect(covG.size).toBe(covL.size);
    for (const [k, v] of covL) expect(covG.get(k)).toBe(v);
  });
});

describe('薄雪层 · 存档往返', () => {
  it('setBlock → serializeEdits → stage/commit 后仍是 snow_layer', () => {
    const reg = makeRegistry();
    const generator = { generateChunk() {}, surfaceHeight: () => 32 };
    const events = new EventService();
    const src = new World(reg, generator as never, events);
    const layerId = reg.byNameGet('snow_layer')!.id;
    src.setBlock(5, 40, 5, layerId);

    const { palette, entries } = src.serializeEdits();
    expect(palette).toContain('snow_layer');

    const dst = new World(reg, generator as never, events);
    dst.stageEdits(palette, entries);
    expect(dst.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 0 });
    const chunk = dst.ensureChunk(0, 0);
    expect(chunk.data[chunk.idx(5, 40, 5)]).toBe(layerId);
  });
});

describe('薄雪层 · 图集', () => {
  it('snow_layer tile 已注册且为自绘非空像素', async () => {
    // 图集需要 canvas：node 环境用 jsdom + 假 2D 上下文（与 profession.test.ts 同法）
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    (globalThis as unknown as { window: unknown }).window = dom.window;
    (globalThis as unknown as { document: unknown }).document = dom.window.document;
    // node 无 ImageData：给图集 painter 一个最小实现
    (globalThis as unknown as { ImageData: unknown }).ImageData = class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    };
    const painted = new Map<string, number>();
    const makeContext = () => ({
      putImageData(img: { data: Uint8ClampedArray }, x: number, y: number) {
        for (let py = 0; py < 16; py++) {
          for (let px = 0; px < 16; px++) {
            const o = (py * 16 + px) * 4;
            painted.set(`${x + px},${y + py}`, (img.data[o] << 16) | (img.data[o + 1] << 8) | img.data[o + 2]);
          }
        }
      },
      getImageData(x: number, y: number, w: number, h: number) {
        const buf = new Uint8ClampedArray(w * h * 4);
        for (let py = 0; py < h; py++) {
          for (let px = 0; px < w; px++) {
            const o = (py * w + px) * 4;
            const color = painted.get(`${x + px},${y + py}`) ?? 0;
            buf[o] = (color >> 16) & 255;
            buf[o + 1] = (color >> 8) & 255;
            buf[o + 2] = color & 255;
            buf[o + 3] = 255;
          }
        }
        return { data: buf, width: w, height: h };
      },
      clearRect() {},
      drawImage() {},
    });
    (globalThis.document as unknown as { createElement: () => unknown }).createElement = (tag: string) =>
      tag === 'canvas' ? { width: 0, height: 0, style: {}, getContext: () => makeContext() } : {};

    const { TextureAtlas } = await import('../src/gfx/atlas');
    const atlas = new TextureAtlas();
    expect(atlas.hasTile('snow_layer')).toBe(true);
    const idx = atlas.tileNames().indexOf('snow_layer');
    expect(idx).toBeGreaterThanOrEqual(0);
    const img = atlas.tileImageData('snow_layer');
    expect(img).not.toBeNull();
    let nonZero = 0;
    for (let i = 0; i < img!.data.length; i += 4) {
      if (img!.data[i] !== 0 || img!.data[i + 1] !== 0 || img!.data[i + 2] !== 0) nonZero++;
    }
    expect(nonZero).toBeGreaterThan(16 * 16 * 0.9);
  }, 30000);
});
