/**
 * P4-F 草侧 overlay 回归（纯逻辑，无需 WebGL / 浏览器）。
 *
 * 锁定五件事：
 * 1. computeFaceEdgeMaskRect 的位序与「同类相邻（any）语义」，1×1 与逐面一致；
 * 2. mesher 只给草方块侧面写族 1（顶 / 底 / 其它方块恒 0），同 quad 4 顶点一致；
 * 3. Greedy 合并矩形走 rect 版本：竖向合并边的 U 位按任一邻居草块置位；
 * 4. packMesh 往返后邻接字节逐字节保持；同快照两次网格化哈希一致；
 * 5. 缺 overlay tile 的旧配置整族不写（退回现行 grass_side），不报错。
 */

import { createHash } from 'node:crypto';
import { describe, it } from 'vitest';

describe('mesher-grass-overlay', () => {
  it('全部断言', async () => {
    const assert = (await import('node:assert')).default;
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { buildMeshConfig, buildMeshSnapshot } = await import('../src/world/meshSource');
    const { meshChunk } = await import('../src/world/mesher');
    const { SnapshotMeshSource } = await import('../src/world/snapshotSource');
    const { packMesh, MESH_CHANNELS } = await import('../src/world/meshTypes');
    const { DefaultGenerator } = await import('../src/world/generator');
    const { World } = await import('../src/world/world');
    const { EventService } = await import('../src/core/events');
    const {
      ADJ_U0,
      ADJ_U1,
      ADJ_V0,
      ADJ_V1,
      ADJ_FAMILY_SHIFT,
      ADJ_FAMILY_GRASS_OVERLAY,
      GRASS_OVERLAY_TILE,
      computeFaceEdgeMask,
      computeFaceEdgeMaskRect,
    } = await import('../src/world/adjacency');
    const { FACES } = await import('../src/world/faces');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H } = await import('../src/core/types');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    const FAMILY = ADJ_FAMILY_GRASS_OVERLAY << ADJ_FAMILY_SHIFT;

    // ---------- 配置 / 数据源 ----------

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const grassId = reg.byNameGet('grass').id;
    const dirtId = reg.byNameGet('dirt').id;

    /** 确定性 UV 替身；withOverlay=false 时模拟「旧配置没有 overlay tile」。 */
    const makeAtlas = (withOverlay: boolean) => {
      const order = new Map<string, number>();
      const slot = (name: string) => {
        if (!order.has(name)) order.set(name, order.size);
        return order.get(name)!;
      };
      return {
        uv(name: string) {
          const i = slot(name);
          const u0 = (i % 16) / 16;
          const v0 = Math.floor(i / 16) / 16;
          return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
        },
        hasTile(name: string) {
          return withOverlay && name === GRASS_OVERLAY_TILE;
        },
      };
    };
    const config = buildMeshConfig(reg, makeAtlas(true), true, 1, true);
    const configNoOverlay = buildMeshConfig(reg, makeAtlas(false), true, 1, true);
    const grassDef = config.defs[grassId];

    const W = CS + 2;
    const syntheticSnapshot = (blocks: readonly (readonly [number, number, number, number])[]) => {
      const data = new Uint16Array(W * H * W);
      const sky = new Uint8Array(W * H * W).fill(15);
      const block = new Uint8Array(W * H * W);
      for (const [x, y, z, id] of blocks) data[(y * W + (z + 1)) * W + (x + 1)] = id;
      return { cx: 0, cz: 0, y0: 0, data, sky, block, known: null };
    };

    const sourceOf = (blocks: readonly (readonly [number, number, number, number])[], cfg = config) =>
      new SnapshotMeshSource(cfg, syntheticSnapshot(blocks));

    /** tile 起点反查表：把 quad 的 tile 值映射回 tile 名。 */
    const tileNameByOrigin = (cfg: typeof config): Map<string, string> => {
      const m = new Map<string, string>();
      for (const [name, uv] of Object.entries(cfg.uv)) m.set(`${uv[0]},${uv[1]}`, name);
      return m;
    };

    interface QuadInfo {
      mask: number;
      tile: string;
      w: number;
      h: number;
    }
    /** 逐 quad 取掩码 / tile 名 / 局部 UV 跨度（合并矩形的 w、h）。 */
    const quadsOf = (out: ReturnType<typeof meshChunk>, channel: 'opaque' | 'transparent' = 'opaque'): QuadInfo[] => {
      const g = out[channel];
      if (!g) return [];
      const names = tileNameByOrigin(channel === 'opaque' ? config : config);
      const outList: QuadInfo[] = [];
      for (let q = 0; q < g.indices.length / 6; q++) {
        const b = q * 4;
        let w = 0;
        let h = 0;
        for (let k = 0; k < 4; k++) {
          w = Math.max(w, g.uvs[(b + k) * 2]);
          h = Math.max(h, g.uvs[(b + k) * 2 + 1]);
        }
        outList.push({
          mask: g.adj[b],
          tile: names.get(`${g.tile[b * 2]},${g.tile[b * 2 + 1]}`) ?? '?',
          w: Math.round(w),
          h: Math.round(h),
        });
      }
      return outList;
    };

    const allAdj = (out: ReturnType<typeof meshChunk>): number[] => {
      const vals: number[] = [];
      for (const ch of MESH_CHANNELS) {
        const g = out[ch];
        if (g) for (const v of g.adj) vals.push(v);
      }
      return vals;
    };

    // ---------- 1) computeFaceEdgeMaskRect 位序与 any 语义 ----------

    console.log('computeFaceEdgeMaskRect 语义');
    {
      const side = FACES[4]; // +z：U=x（水平）、V=y（竖直）
      const rect = (extra: readonly (readonly [number, number, number, number])[] = []) =>
        computeFaceEdgeMaskRect(
          sourceOf([[7, 30, 7, grassId], [8, 30, 7, grassId], [9, 30, 7, grassId], ...extra]),
          grassDef,
          side,
          7,
          30,
          7,
          3,
          1,
        );
      ok('孤立横排 · 无边置位', rect() === 0, String(rect()));
      ok('U0 侧有草 · 置 ADJ_U0', rect([[6, 30, 7, grassId]]) === ADJ_U0, String(rect()));
      ok('U1 侧有草 · 置 ADJ_U1', rect([[10, 30, 7, grassId]]) === ADJ_U1, String(rect()));
      ok(
        '两侧都有草 · U0|U1',
        rect([
          [6, 30, 7, grassId],
          [10, 30, 7, grassId],
        ]) ===
          (ADJ_U0 | ADJ_U1),
      );
      ok('邻块是泥土 · 不置位', rect([[6, 30, 7, dirtId]]) === 0, String(rect()));

      // 多格边：h=2，U1 边只在其中一格外侧有草，仍按 any 置位
      const colSrc = sourceOf([
        [7, 30, 7, grassId],
        [7, 31, 7, grassId],
        [8, 31, 7, grassId],
      ]);
      ok(
        '多格边 · 任一格有草即置位（any）',
        computeFaceEdgeMaskRect(colSrc, grassDef, side, 7, 30, 7, 1, 2) === ADJ_U1,
        String(computeFaceEdgeMaskRect(colSrc, grassDef, side, 7, 30, 7, 1, 2)),
      );
      const colSrc0 = sourceOf([
        [7, 30, 7, grassId],
        [7, 31, 7, grassId],
        [6, 30, 7, grassId],
      ]);
      ok('多格边 · U0 any', computeFaceEdgeMaskRect(colSrc0, grassDef, side, 7, 30, 7, 1, 2) === ADJ_U0);

      // 竖直边（V 位）仍按语义计算：草在正上方 / 正下方
      const upSrc = sourceOf([
        [7, 30, 7, grassId],
        [7, 31, 7, grassId],
      ]);
      ok('正上方有草 · 置 ADJ_V1', computeFaceEdgeMaskRect(upSrc, grassDef, side, 7, 30, 7, 1, 1) === ADJ_V1);
      const downSrc = sourceOf([
        [7, 30, 7, grassId],
        [7, 29, 7, grassId],
      ]);
      ok('正下方有草 · 置 ADJ_V0', computeFaceEdgeMaskRect(downSrc, grassDef, side, 7, 30, 7, 1, 1) === ADJ_V0);

      // 1×1 矩形与逐面结果一致
      const one = sourceOf([
        [7, 30, 7, grassId],
        [8, 30, 7, grassId],
      ]);
      ok(
        '1×1 矩形 == computeFaceEdgeMask',
        computeFaceEdgeMaskRect(one, grassDef, side, 7, 30, 7, 1, 1) ===
          computeFaceEdgeMask(one, 7, 30, 7, grassDef, side),
      );
    }

    // ---------- 2) 非贪心逐面路径：只写草侧面 ----------

    console.log('非贪心逐面写入族 1');
    {
      const out = meshChunk(sourceOf([[7, 30, 7, grassId]]), 0, H);
      const quads = quadsOf(out);
      const sides = quads.filter((q) => q.tile === 'grass_side');
      const tops = quads.filter((q) => q.tile !== 'grass_side');
      ok(
        '孤立草块 · 侧 quad 全部带族 1',
        sides.length === 4 && sides.every((q) => q.mask >> ADJ_FAMILY_SHIFT === ADJ_FAMILY_GRASS_OVERLAY),
      );
      ok(
        '孤立草块 · 侧 quad 低 4 位全 0（空气邻居）',
        sides.every((q) => (q.mask & 15) === 0),
      );
      ok(
        '顶 / 底面不带族 1',
        tops.every((q) => q.mask >> ADJ_FAMILY_SHIFT === 0),
      );
      let uniform = true;
      const g = out.opaque!;
      for (let q = 0; q < g.indices.length / 6; q++) {
        const m = g.adj[q * 4];
        for (let k = 1; k < 4; k++) if (g.adj[q * 4 + k] !== m) uniform = false;
      }
      ok('同一 quad 4 个顶点掩码一致', uniform);
    }
    {
      const out = meshChunk(
        sourceOf([
          [7, 30, 7, grassId],
          [8, 30, 7, grassId],
        ]),
        0,
        H,
      );
      const counts = new Map<number, number>();
      for (const q of quadsOf(out).filter((x) => x.tile === 'grass_side')) {
        counts.set(q.mask, (counts.get(q.mask) ?? 0) + 1);
      }
      // 4 个 ±x 外侧面低 4 位 0（中间相接面被 opaque 邻居剔除）；
      // ±z 各两个面：A 的 +z 见 B 置 U1、B 的 -z 见 A 置 U0，镜像亦然
      ok(
        '双联草块 · 侧面掩码分布 {族:2, 族|U0:2, 族|U1:2}',
        counts.get(FAMILY) === 2 && counts.get(FAMILY | ADJ_U0) === 2 && counts.get(FAMILY | ADJ_U1) === 2,
        JSON.stringify([...counts]),
      );
    }

    // ---------- 3) 贪心合并路径：rect 版本落几何 ----------

    console.log('贪心合并矩形写入族 1');
    {
      const out = meshChunk(
        sourceOf([
          [7, 30, 7, grassId],
          [7, 31, 7, grassId],
          [8, 31, 7, grassId],
        ]),
        0,
        H,
      );
      const sides = quadsOf(out).filter((q) => q.tile === 'grass_side');
      ok(
        '竖向合并的侧面存在（h≥2）',
        sides.some((q) => q.h >= 2),
        JSON.stringify(sides.map((q) => [q.w, q.h])),
      );
      ok(
        '所有草侧 quad 带族 1',
        sides.length > 0 && sides.every((q) => q.mask >> ADJ_FAMILY_SHIFT === ADJ_FAMILY_GRASS_OVERLAY),
      );
      ok(
        '合并矩形 · U1 按任一邻居草块置位',
        sides.some((q) => q.h >= 2 && (q.mask & ADJ_U1) !== 0),
        JSON.stringify(sides.map((q) => q.mask)),
      );
      ok('贪心确实发生了合并', out.stats.merged > 0, `merged=${out.stats.merged}`);
    }
    {
      // 横向 6 格平台：overlay 启用时草侧禁止横向合并，每格仍是一个 w=1 的面，
      // 这样块间缝两侧各自的 U 位才能被 shader 的 tile 局部收缩正确读到
      const blocks: (readonly [number, number, number, number])[] = [];
      for (let x = 6; x <= 11; x++) blocks.push([x, 30, 7, grassId]);
      const out = meshChunk(sourceOf(blocks), 0, H);
      const sides = quadsOf(out).filter((q) => q.tile === 'grass_side');
      const front = sides.filter((q) => q.w >= 1);
      ok(
        '横排不合并为宽 quad（全部 w=1）',
        sides.length > 0 && sides.every((q) => q.w === 1),
        JSON.stringify(sides.map((q) => [q.w, q.h])),
      );
      ok(
        '内部块侧面 U0|U1 同时置位',
        front.some((q) => (q.mask & 15) === (ADJ_U0 | ADJ_U1)),
        JSON.stringify(front.map((q) => q.mask)),
      );
      ok(
        '端块只置单侧 U 位',
        front.some((q) => (q.mask & 15) === ADJ_U0) && front.some((q) => (q.mask & 15) === ADJ_U1),
      );
    }

    // ---------- 4) 序列化往返与确定性 ----------

    console.log('序列化往返 / 确定性');
    const snap = syntheticSnapshot([
      [7, 30, 7, grassId],
      [8, 30, 7, grassId],
    ]);
    const outA = meshChunk(new SnapshotMeshSource(config, snap), 0, H);
    const packed = packMesh(outA);
    ok('packed.adj 与收集期逐字节一致', [...packed.mesh.opaque!.adj].join(',') === [...outA.opaque!.adj].join(','));
    ok('packed.adj 长度 = 顶点数', packed.mesh.opaque!.adj.length === packed.mesh.opaque!.positions.length / 3);
    ok(
      'transfer 含 adj ArrayBuffer',
      packed.transfer.some((b) => b.byteLength === packed.mesh.opaque!.adj.byteLength),
    );
    const cloned = structuredClone(packed.mesh);
    ok('structuredClone 后族 1 字节保持', [...cloned.opaque!.adj].join(',') === [...outA.opaque!.adj].join(','));

    const serialize = (out: ReturnType<typeof meshChunk>) => {
      const parts: Buffer[] = [];
      for (const ch of MESH_CHANNELS) {
        const g = out[ch];
        if (!g) continue;
        for (const key of [
          'positions',
          'uvs',
          'shade',
          'lights',
          'tile',
          'tints',
          'climate',
          'sways',
          'adj',
          'indices',
        ]) {
          const v = g[key as keyof typeof g] as unknown as Uint8Array;
          parts.push(Buffer.from(v.buffer, v.byteOffset, v.byteLength));
        }
      }
      return Buffer.concat(parts);
    };
    const h1 = createHash('sha256')
      .update(serialize(packMesh(meshChunk(new SnapshotMeshSource(config, snap), 0, H)).mesh))
      .digest('hex');
    const h2 = createHash('sha256')
      .update(serialize(packMesh(meshChunk(new SnapshotMeshSource(config, snap), 0, H)).mesh))
      .digest('hex');
    ok('同快照两次网格化哈希一致', h1 === h2, `${h1.slice(0, 12)}… vs ${h2.slice(0, 12)}…`);

    // ---------- 5) 真实种子世界 + 确定性草地平台 ----------

    console.log('seed 2026 真实世界');
    {
      const world = new World(reg, new DefaultGenerator(2026, reg), new EventService());
      world.ensureChunk(0, 0);
      // 自然地形在出生区块可能是雪林 / 灰化土，不一定有暴露草侧面；
      // 在 surface+2 摆一块 3×3 草平台，确定性验证「快照→SnapshotMeshSource→mesher」全链路。
      const py = world.surfaceHeight(8, 8) + 2;
      for (let x = 7; x <= 9; x++) for (let z = 7; z <= 9; z++) world.setBlock(x, py, z, grassId);
      const sy = Math.floor(py / 16);
      const yBase = sy * 16;
      const snapshotOf = () => buildMeshSnapshot(world, 0, 0, sy);
      const ha = createHash('sha256')
        .update(serialize(packMesh(meshChunk(new SnapshotMeshSource(config, snapshotOf()), yBase, 16)).mesh))
        .digest('hex');
      const hb = createHash('sha256')
        .update(serialize(packMesh(meshChunk(new SnapshotMeshSource(config, snapshotOf()), yBase, 16)).mesh))
        .digest('hex');
      ok('真实世界两次网格化哈希一致', ha === hb, `${ha.slice(0, 12)}… vs ${hb.slice(0, 12)}…`);
      const out = meshChunk(new SnapshotMeshSource(config, snapshotOf()), yBase, 16);
      const vals = allAdj(out);
      ok(
        '真实世界出现族 1 掩码',
        vals.some((v) => v >> ADJ_FAMILY_SHIFT === ADJ_FAMILY_GRASS_OVERLAY),
      );
      ok(
        '真实世界草平台出现带邻接位（U/V 非零）的族 1',
        vals.some((v) => v >> ADJ_FAMILY_SHIFT === ADJ_FAMILY_GRASS_OVERLAY && (v & 15) !== 0),
      );
      ok(
        '真实世界掩码值域 ⊆ [0,31]',
        vals.every((v) => Number.isInteger(v) && v >= 0 && v <= 31),
      );
    }

    // ---------- 6) 兜底：缺 overlay tile 的旧配置 ----------

    console.log('缺 overlay tile 兜底');
    {
      let threw = false;
      let out: ReturnType<typeof meshChunk> | null = null;
      try {
        out = meshChunk(
          sourceOf(
            [
              [7, 30, 7, grassId],
              [8, 30, 7, grassId],
            ],
            configNoOverlay,
          ),
          0,
          H,
        );
      } catch (e) {
        threw = true;
        console.log(e);
      }
      ok('缺 overlay tile 不抛错', !threw);
      ok('缺 overlay tile 全部邻接位为 0', out !== null && allAdj(out).every((v) => v === 0));
      ok('缺 overlay tile 几何仍生成', out !== null && out.opaque !== null && out.opaque.indices.length > 0);
    }

    // ---------- 7) 带宽 ----------

    console.log('带宽口径');
    {
      const out = meshChunk(sourceOf([[7, 30, 7, grassId]]), 0, H);
      for (const ch of MESH_CHANNELS) {
        const g = out[ch];
        if (!g) continue;
        ok(`${ch} 通道 adj 长度 = 顶点数`, g.adj.length === g.positions.length / 3);
      }
    }

    console.log(`\n合计 ${passed} 项全部通过`);
  }, 120000);
});
