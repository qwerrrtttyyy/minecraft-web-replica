/**
 * 16 位方块 id 迁移：mesher greedy 路径回归（真 Uint16Array 数据）。
 *
 * 背景：mesher.test.ts 的 fixture 用 Uint8Array + UV 替身，从未让 id>255 走过
 * greedy mask 的位打包（id | ao<<16 | sky<<18 | blk<<22）。本测试补这个缺口：
 * 注册两个外观不同、id 分别为 300 与 44 的立方体（300 & 0xff === 44），
 * 构造真 Uint16Array 快照填入 300，验证 mesh 产出的 tile 属于 300 而非 44。
 * 若旧 8 位截断回归（id & 0xff），300 会被当成 44 → tile 错 → 测试失败。
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE as CS, WORLD_HEIGHT as H } from '../src/core/types';
import { BlockRegistry } from '../src/world/blocks';
import { meshChunk } from '../src/world/mesher';
import { buildMeshConfig } from '../src/world/meshSource';
import type { MeshSnapshot } from '../src/world/meshTypes';
import { SnapshotMeshSource } from '../src/world/snapshotSource';

const SW = CS + 2;

function cube(id: number, name: string, tile: string) {
  return {
    id,
    name,
    label: name,
    shape: 'cube' as const,
    solid: true,
    opaque: true,
    liquid: false,
    transparentPass: false,
    lightEmission: 0,
    hardness: 1,
    sound: 'stone' as const,
    tiles: { top: tile, bottom: tile, side: tile },
    drops: [],
  };
}

/** 确定性 UV 替身：每个 tile 名映射到网格中稳定的一格 */
function makeAtlas() {
  const order = new Map<string, number>();
  return {
    uv(name: string): [number, number, number, number] {
      if (!name) return [0, 0, 0, 0];
      if (!order.has(name)) order.set(name, order.size);
      const i = order.get(name)!;
      const u0 = (i % 16) / 16;
      const v0 = Math.floor(i / 16) / 16;
      return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
    },
  };
}

function snapshotWith(id: number, y = 40): MeshSnapshot {
  const data = new Uint16Array(SW * H * SW);
  const sky = new Uint8Array(SW * H * SW).fill(15);
  const block = new Uint8Array(SW * H * SW);
  const known = new Uint8Array(SW * H * SW).fill(1);
  // 在中心 2×2×1 区域填目标方块（greedy 会合并成一个 quad，走 mask 位打包路径）
  for (let lz = 7; lz <= 8; lz++) {
    for (let lx = 7; lx <= 8; lx++) {
      data[(y * SW + (lz + 1)) * SW + (lx + 1)] = id;
    }
  }
  return { cx: 0, cz: 0, y0: 0, data, sky, block, known };
}

function tileOf(id: number, greedy: boolean): string {
  const reg = new BlockRegistry();
  // 两个方块：300 用 tile_high，44 用 tile_low。若 300 被截成 44，会取 tile_low。
  reg.register(cube(44, 'low_id', 'tile_low'));
  reg.register(cube(300, 'high_id', 'tile_high'));
  const cfg = buildMeshConfig(reg, makeAtlas() as never, greedy, 1);
  const src = new SnapshotMeshSource(cfg, snapshotWith(id));
  const mesh = meshChunk(src);
  const g = mesh.opaque;
  expect(g, `id=${id} greedy=${greedy} 应有可见面`).not.toBeNull();
  expect(g!.positions.length, `id=${id} greedy=${greedy} 应有可见面`).toBeGreaterThan(0);
  // 取第一个 quad 的 tile UV（起点 u0,v0）
  const u0 = (g!.tile[0] as number).toFixed(5);
  const v0 = (g!.tile[1] as number).toFixed(5);
  return `${u0},${v0}`;
}

describe('16 位 id 经 mesher greedy mask 位打包不截断', () => {
  it('id=300 的 tile ≠ id=44 的 tile（旧 bit8 截断会把 300 变 44）', () => {
    const t44 = tileOf(44, false);
    const t300 = tileOf(300, false);
    expect(t300).not.toBe(t44);
  });

  it('greedy 开启时同样不截断（mask = id | ao<<16 | sky<<18 | blk<<22）', () => {
    const t44 = tileOf(44, true);
    const t300 = tileOf(300, true);
    expect(t300).not.toBe(t44);
  });

  it('greedy 与逐面输出到同一 id 的 tile 一致（合并只改顶点组织，不改贴图）', () => {
    expect(tileOf(300, true)).toBe(tileOf(300, false));
    expect(tileOf(44, true)).toBe(tileOf(44, false));
  });

  it('id=65535 极值不溢出 int32 位打包', () => {
    const reg = new BlockRegistry();
    reg.register(cube(65535, 'max_id', 'tile_max'));
    const cfg = buildMeshConfig(reg, makeAtlas() as never, true, 1);
    const mesh = meshChunk(new SnapshotMeshSource(cfg, snapshotWith(65535)));
    expect(mesh.opaque!.positions.length).toBeGreaterThan(0);
  });
});
