/**
 * P4-E 邻接通道回归（纯逻辑，无需 WebGL / 浏览器）。
 *
 * 覆盖四件事：
 * 1. computeFaceEdgeMask 在孤立玻璃 / 双联 / L 形下的逐面位序正确；
 * 2. mesher 把掩码写进 transparent 通道的每个顶点（同一 quad 4 个顶点一致）；
 * 3. packMesh 往返（typed array + structured clone）后掩码逐字节保持；
 * 4. 同一种子快照两次网格化输出完全一致（含 adj 字节）。
 */

import { createHash } from 'node:crypto';
import { describe, it } from 'vitest';

describe('mesher-adjacency', () => {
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
    const { ADJ_U0, ADJ_U1, ADJ_V0, ADJ_V1, computeFaceEdgeMask } = await import('../src/world/adjacency');
    const { FACES } = await import('../src/world/faces');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H } = await import('../src/core/types');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    // ---------- 配置与数据源 ----------

    function makeConfig(reg) {
      const order = new Map();
      const slot = (name) => {
        if (!name) return 0;
        if (!order.has(name)) order.set(name, order.size);
        return order.get(name);
      };
      const atlas = {
        uv(name) {
          const i = slot(name);
          const u0 = (i % 16) / 16;
          const v0 = Math.floor(i / 16) / 16;
          return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
        },
      };
      return buildMeshConfig(reg, atlas, true, 1, true);
    }

    /** 稀疏坐标表数据源：只实现 mesher 用到的接口，缺省空气 */
    class GridSource {
      constructor(config, blocks) {
        this.config = config;
        this.blocks = blocks;
      }
      getId(x, y, z) {
        if (y < 0) return this.config.bedrockId;
        if (y >= H) return 0;
        return this.blocks.get(`${x},${y},${z}`) ?? 0;
      }
      def(id) {
        return this.config.defs[id];
      }
      isOpaque() {
        return false;
      }
      getSkyLight() {
        return 15;
      }
      getBlockLight() {
        return 0;
      }
      isKnown() {
        return true;
      }
      uv(tile) {
        return this.config.uv[tile];
      }
      get greedy() {
        return true;
      }
      get mergeEmissive() {
        return true;
      }
    }

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const config = makeConfig(reg);
    const glassId = reg.byNameGet('glass').id;
    const glassDef = config.defs[glassId];

    /** 合成整列快照：W=18 halo，y0=0；blocks 为 [x,y,z] */
    const W = CS + 2;
    function syntheticSnapshot(blocks) {
      const data = new Uint8Array(W * H * W);
      const sky = new Uint8Array(W * H * W).fill(15);
      const block = new Uint8Array(W * H * W);
      for (const [x, y, z] of blocks) {
        data[(y * W + (z + 1)) * W + (x + 1)] = glassId;
      }
      return { cx: 0, cz: 0, y0: 0, data, sky, block, known: null };
    }

    const quadsOf = (g) => {
      const out = [];
      if (!g) return out;
      for (let q = 0; q < g.indices.length / 6; q++) out.push(g.adj[q * 4]);
      return out;
    };
    const countMasks = (masks) => {
      const c = new Map();
      for (const m of masks) c.set(m, (c.get(m) ?? 0) + 1);
      return c;
    };

    // ---------- 1) 逐面位序 ----------

    console.log('computeFaceEdgeMask 布局位序');
    {
      const src = new GridSource(config, new Map([[`10,20,10`, glassId]]));
      for (let fi = 0; fi < FACES.length; fi++) {
        ok(`孤立玻璃 · 面 ${fi} 无邻接`, computeFaceEdgeMask(src, 10, 20, 10, glassDef, FACES[fi]) === 0);
      }
    }
    {
      // A(10,20,10) + B(11,20,10)，沿 X 相连
      const blocks = new Map([
        [`10,20,10`, glassId],
        [`11,20,10`, glassId],
      ]);
      const a = new GridSource(config, blocks);
      const expectA = [0, 0, ADJ_U1, ADJ_U1, ADJ_U1, ADJ_U0];
      for (let fi = 0; fi < FACES.length; fi++) {
        ok(
          `双联 A · 面 ${fi} 位掩码`,
          computeFaceEdgeMask(a, 10, 20, 10, glassDef, FACES[fi]) === expectA[fi],
          `期望 ${expectA[fi]}，实得 ${computeFaceEdgeMask(a, 10, 20, 10, glassDef, FACES[fi])}`,
        );
      }
      const expectB = [0, 0, ADJ_U0, ADJ_U0, ADJ_U0, ADJ_U1];
      for (let fi = 0; fi < FACES.length; fi++) {
        ok(
          `双联 B · 面 ${fi} 位掩码`,
          computeFaceEdgeMask(a, 11, 20, 10, glassDef, FACES[fi]) === expectB[fi],
          `期望 ${expectB[fi]}，实得 ${computeFaceEdgeMask(a, 11, 20, 10, glassDef, FACES[fi])}`,
        );
      }
    }
    {
      // L 形：A(10,20,10) / B(11,20,10) / C(10,20,11)
      const blocks = new Map([
        [`10,20,10`, glassId],
        [`11,20,10`, glassId],
        [`10,20,11`, glassId],
      ]);
      const src = new GridSource(config, blocks);
      // +Y 是 FACES[2]：A 的 U 终点边接 B、V 起点边接 C
      ok('L 形 · A 顶面同时带 U1|V0', computeFaceEdgeMask(src, 10, 20, 10, glassDef, FACES[2]) === (ADJ_U1 | ADJ_V0));
      ok('L 形 · B 顶面仅 U0', computeFaceEdgeMask(src, 11, 20, 10, glassDef, FACES[2]) === ADJ_U0);
      ok('L 形 · C 顶面仅 V1', computeFaceEdgeMask(src, 10, 20, 11, glassDef, FACES[2]) === ADJ_V1);
    }

    // ---------- 2) mesher 写入 transparent 通道 ----------

    console.log('mesher 邻接掩码落几何');
    {
      const out = meshChunk(new SnapshotMeshSource(config, syntheticSnapshot([[7, 30, 7]])), 0, H);
      const g = out.transparent;
      ok('孤立玻璃生成 6 个透明 quad', g.indices.length / 6 === 6, String(g.indices.length / 6));
      ok(
        '孤立玻璃所有顶点掩码为 0',
        quadsOf(g).every((m) => m === 0),
      );
      ok('adj 逐顶点长度 = 顶点数', g.adj.length === g.positions.length / 3);
    }
    {
      const snap = syntheticSnapshot([
        [7, 30, 7],
        [8, 30, 7],
      ]);
      const out = meshChunk(new SnapshotMeshSource(config, snap), 0, H);
      const g = out.transparent;
      const counts = countMasks(quadsOf(g));
      ok('双联共 10 个可见 quad', g.indices.length / 6 === 10, String(g.indices.length / 6));
      ok(
        '双联掩码分布 {0:2, 1:4, 2:4}',
        counts.get(0) === 2 && counts.get(1) === 4 && counts.get(2) === 4 && counts.size === 3,
        JSON.stringify([...counts]),
      );
      // 同一 quad 的 4 个顶点必须共用一份掩码（shader 插值不会串位）
      let uniform = true;
      for (let q = 0; q < g.indices.length / 6; q++) {
        const m = g.adj[q * 4];
        for (let k = 1; k < 4; k++) if (g.adj[q * 4 + k] !== m) uniform = false;
      }
      ok('同一 quad 的 4 个顶点掩码一致', uniform);
      ok(
        '不透明 / 水通道掩码恒 0',
        ['opaque', 'water'].every((ch) => !out[ch] || quadsOf(out[ch]).every((m) => m === 0)),
      );
    }
    {
      const snap = syntheticSnapshot([
        [7, 30, 7],
        [8, 30, 7],
        [7, 30, 8],
      ]);
      const out = meshChunk(new SnapshotMeshSource(config, snap), 0, H);
      const counts = countMasks(quadsOf(out.transparent));
      ok(
        'L 形共 14 个可见 quad',
        out.transparent.indices.length / 6 === 14,
        String(out.transparent.indices.length / 6),
      );
      // A: {-x:2, +y:6, -y:10, -z:1}；B: {+x:0, +y:1, -y:1, +z:1, -z:2}；C: {+x:2, -x:1, +y:8, -y:4, +z:0}
      const expected = { 0: 2, 1: 5, 2: 3, 4: 1, 6: 1, 8: 1, 10: 1 };
      let same = counts.size === Object.keys(expected).length;
      for (const [k, v] of Object.entries(expected)) if (counts.get(Number(k)) !== v) same = false;
      ok('L 形掩码分布符合逐面推导', same, JSON.stringify([...counts]));
    }

    // ---------- 3) 序列化往返 ----------

    console.log('packMesh 邻接往返');
    const snap2 = syntheticSnapshot([
      [7, 30, 7],
      [8, 30, 7],
    ]);
    const srcA = new SnapshotMeshSource(config, snap2);
    const outA = meshChunk(srcA, 0, H);
    const packedA = packMesh(outA);
    const adjBytes = [...packedA.mesh.transparent.adj];
    ok('packed.adj 与收集期逐字节一致', adjBytes.join(',') === [...outA.transparent.adj].join(','));
    ok(
      'packed.adj 长度 = 顶点数',
      packedA.mesh.transparent.adj.length === packedA.mesh.transparent.positions.length / 3,
    );
    ok(
      'transfer 含 adj ArrayBuffer',
      packedA.transfer.some((b) => b.byteLength === packedA.mesh.transparent.adj.byteLength),
    );
    const cloned = structuredClone(packedA.mesh);
    ok('structuredClone 后 adj 保持', [...cloned.transparent.adj].join(',') === adjBytes.join(','));

    // ---------- 4) 确定性（真实世界种子） ----------

    console.log('seed 2026 两次输出一致');
    const serialize = (out) => {
      const parts = [];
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
          const v = g[key];
          parts.push(Buffer.from(v.buffer, v.byteOffset, v.byteLength));
        }
      }
      return Buffer.concat(parts);
    };
    const world = new World(reg, new DefaultGenerator(2026, reg), new EventService());
    world.ensureChunk(0, 0);
    const gy = world.surfaceHeight(8, 8) + 1;
    const sy = Math.max(0, Math.min(4, Math.floor((gy + 1) / 16)));
    world.setBlock(8, gy, 8, glassId);
    world.setBlock(9, gy, 8, glassId);
    world.setBlock(8, gy, 9, glassId);
    const snapshotOf = () => buildMeshSnapshot(world, 0, 0, sy);
    const hashAt = (snap) => {
      const out = meshChunk(new SnapshotMeshSource(config, snap), sy * 16, 16);
      return createHash('sha256')
        .update(serialize(packMesh(out).mesh))
        .digest('hex');
    };
    const h1 = hashAt(snapshotOf());
    const h2 = hashAt(snapshotOf());
    ok('同 seed / 同快照两次网格化哈希一致', h1 === h2, `${h1.slice(0, 12)}… vs ${h2.slice(0, 12)}…`);

    console.log(`\n合计 ${passed} 项全部通过`);
  }, 120000);
});
