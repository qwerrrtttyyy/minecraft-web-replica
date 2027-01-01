/**
 * P4-D 群系植被色图（foliage colormap）回归：
 *   1. 锚点 / 极端气候的颜色语义（冷 → 深绿、干热 → 黄褐、湿热 → 浓绿）；
 *   2. 温度 × 湿度打包（8+8 位进一个 float）的往返与值域；
 *   3. mesher 顶点数据通路：aClimate 存在、有限整数、染色顶点非中性、
 *      快照逐列气候与生成器 columnInfo 一致；
 *   4. 确定性：同 seed 两次构建的顶点气候逐字节一致。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('foliage-colormap', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const { FOLIAGE_ANCHORS, foliageColor, foliageTintGlsl, packClimate, unpackClimate, NEUTRAL_PACKED_CLIMATE } =
      await import('../src/world/foliageColormap');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    // ---------- 1) 锚点与极端气候 ----------

    console.log('色图锚点与极端气候语义');

    for (const a of FOLIAGE_ANCHORS) {
      const c = foliageColor(a.t, a.h);
      ok(
        `锚点 ${a.name}(${a.t},${a.h}) 逐通道精确`,
        c.every((v, i) => Math.abs(v - a.color[i]) < 1e-9),
        c.map((v) => v.toFixed(3)).join(','),
      );
    }

    const coldDry = foliageColor(0, 0);
    const coldWet = foliageColor(0, 1);
    const dryHot = foliageColor(1, 0);
    const wetHot = foliageColor(1, 1);

    ok('冷 → 深绿（G 最大，R 低）', coldDry[1] > coldDry[0] && coldDry[1] > coldDry[2], coldDry.join(','));
    ok('冷湿保持深绿', coldWet[1] > coldWet[0] && coldWet[1] > coldWet[2], coldWet.join(','));
    ok(
      '干热 → 黄褐（R>G>B 且 R/G 明显偏暖）',
      dryHot[0] > dryHot[1] && dryHot[1] > dryHot[2] && dryHot[0] / dryHot[1] > 1.2,
      dryHot.join(','),
    );
    ok(
      '湿热 → 浓绿（G 最大且 R 被压低）',
      wetHot[1] > wetHot[0] && wetHot[1] > wetHot[2] && wetHot[1] > 1.0,
      wetHot.join(','),
    );
    ok(
      '温度升高把干热推向黄褐（R 升、B 降）',
      dryHot[0] > coldDry[0] && dryHot[2] < coldDry[2],
      `${coldDry.join(',')} → ${dryHot.join(',')}`,
    );

    // 色图是纯函数：重复采样逐位一致（无噪声 / 无随机源）
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const h = ((i * 3) % 7) / 7;
      const a = foliageColor(t, h);
      const b = foliageColor(t, h);
      ok(
        `采样确定性 (${t.toFixed(3)},${h.toFixed(3)})`,
        a.every((v, k) => v === b[k]),
      );
    }

    // GLSL 由同一张锚点表生成： Nine anchors must appear verbatim in shader source
    const glsl = foliageTintGlsl();
    ok('GLSL 暴露 foliageTint(vec2)', /vec3 foliageTint\(vec2 climate\)/.test(glsl));
    for (const a of FOLIAGE_ANCHORS) {
      for (const v of a.color) {
        ok(`GLSL 含锚点值 ${v.toFixed(3)}`, glsl.includes(v.toFixed(3)));
      }
    }

    // ---------- 2) 打包往返与值域 ----------

    console.log('aClimate 打包往返');

    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      for (const h of [0, 0.25, 0.5, 0.75, 1]) {
        const p = packClimate(t, h);
        const [rt, rh] = unpackClimate(p);
        ok(
          `pack/unpack (${t},${h})`,
          Number.isInteger(p) &&
            p >= 0 &&
            p <= 65535 &&
            Math.abs(rt - t) <= 1 / 255 + 1e-9 &&
            Math.abs(rh - h) <= 1 / 255 + 1e-9,
          `${p} → (${rt.toFixed(4)},${rh.toFixed(4)})`,
        );
      }
    }
    {
      const [nt, nh] = unpackClimate(NEUTRAL_PACKED_CLIMATE);
      ok(
        '缺省兜底 = 色图中心中性气候',
        NEUTRAL_PACKED_CLIMATE === packClimate(0.5, 0.5) &&
          Math.abs(nt - 0.5) <= 1 / 255 + 1e-9 &&
          Math.abs(nh - 0.5) <= 1 / 255 + 1e-9,
        `${NEUTRAL_PACKED_CLIMATE} → (${nt.toFixed(4)},${nh.toFixed(4)})`,
      );
    }

    // ---------- 3) 顶点数据通路 ----------

    console.log('mesher 顶点气候通路（真实 seed 2026 世界）');

    const { EventService } = await import('../src/core/events');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { DefaultGenerator } = await import('../src/world/generator');
    const { World } = await import('../src/world/world');
    const { buildMeshConfig, buildMeshSnapshot } = await import('../src/world/meshSource');
    const { SnapshotMeshSource } = await import('../src/world/snapshotSource');
    const { meshChunk } = await import('../src/world/mesher');
    const { CHUNK_SIZE: CS, SECTION_HEIGHT, SECTIONS } = await import('../src/core/types');

    const SEED = 2026;
    const makeWorld = (seed: number) => {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      return { world: new World(reg, new DefaultGenerator(seed, reg), new EventService()), reg };
    };
    /** 与 mesher-fixture 相同的确定性 UV 替身（Node 侧无图集） */
    const makeConfig = (reg) => {
      const order = new Map<string, number>();
      const slot = (name?: string) => {
        if (!name) return 0;
        if (!order.has(name)) order.set(name, order.size);
        return order.get(name) as number;
      };
      const atlas = {
        uv(name: string) {
          const i = slot(name);
          const u0 = (i % 16) / 16;
          const v0 = Math.floor(i / 16) / 16;
          return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
        },
      };
      return buildMeshConfig(reg, atlas as never, true, 1, true);
    };

    /**
     * 收集一个区块全部 section 的气候通道（按通道拼成一维数组）。
     * 同时做值域 / 占位 / 染色顶点非中性的检查。
     */
    const collectClimate = (world, reg) => {
      const config = makeConfig(reg);
      // 3×3 邻域保证 halo 气候也来自真实生成列
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) world.ensureChunk(dx, dz);

      const bytes: number[] = [];
      let tintVerts = 0;
      let nonNeutralTint = 0;
      let badTintPlaceholder = 0;
      for (let sy = 0; sy < SECTIONS; sy++) {
        const snap = buildMeshSnapshot(world, 0, 0, sy);
        const out = meshChunk(new SnapshotMeshSource(config, snap), sy * SECTION_HEIGHT, SECTION_HEIGHT);
        for (const ch of ['opaque', 'emissive', 'transparent', 'water']) {
          const g = out[ch];
          if (!g) continue;
          for (let i = 0; i < g.climate.length; i++) {
            const c = g.climate[i];
            bytes.push(c);
            if (!Number.isInteger(c) || c < 0 || c > 65535) {
              throw new Error(`${ch}[${i}] 气候值越界或非整数：${c}`);
            }
            const isTint = g.tints[i] === 1;
            if (isTint) {
              tintVerts++;
              if (c !== NEUTRAL_PACKED_CLIMATE) nonNeutralTint++;
            } else if (c !== NEUTRAL_PACKED_CLIMATE) {
              badTintPlaceholder++;
            }
          }
        }
      }
      return { bytes, tintVerts, nonNeutralTint, badTintPlaceholder };
    };

    const worldA = makeWorld(SEED);
    const first = collectClimate(worldA.world, worldA.reg);
    ok('采集到染色顶点（aTint=1）', first.tintVerts > 0, `${first.tintVerts} 个`);
    ok(
      '染色顶点带真实群系气候（非中性占位）',
      first.nonNeutralTint > 0,
      `${first.nonNeutralTint} / ${first.tintVerts}`,
    );
    ok('非染色顶点全为中性占位（无越界写入）', first.badTintPlaceholder === 0, `${first.badTintPlaceholder} 个异常`);

    // 确定性：同 seed 两次构建，气候通道逐字节一致
    const worldB = makeWorld(SEED);
    const second = collectClimate(worldB.world, worldB.reg);
    ok(
      '同 seed 两次构建气候逐字节一致',
      first.bytes.length === second.bytes.length && first.bytes.every((v, i) => v === second.bytes[i]),
      `${first.bytes.length} 个顶点值`,
    );

    // 快照逐列气候 == 生成器 columnInfo（数据通路源头一致）
    const probe = makeWorld(SEED);
    probe.world.ensureChunk(0, 0);
    probe.world.ensureChunk(-1, 0);
    probe.world.ensureChunk(1, 0);
    probe.world.ensureChunk(0, -1);
    probe.world.ensureChunk(0, 1);
    const W = CS + 2;
    const snap = buildMeshSnapshot(probe.world, 0, 0, 0);
    const src = new SnapshotMeshSource(makeConfig(probe.reg), snap);
    let mismatch = 0;
    for (let lz = -1; lz <= CS; lz++) {
      for (let lx = -1; lx <= CS; lx++) {
        const info = probe.world.generator.columnInfo?.(lx, lz);
        if (!info) continue;
        const expect = packClimate(info.temperature, info.humidity);
        const rawT = snap.climate?.[((lz + 1) * W + (lx + 1)) * 2];
        const rawH = snap.climate?.[((lz + 1) * W + (lx + 1)) * 2 + 1];
        const got = rawT === undefined || rawH === undefined ? -1 : (rawT << 8) | rawH;
        const viaSource = src.getClimate(lx, 0, lz);
        const expectSrc: readonly [number, number] = [info.temperature, info.humidity];
        if (got !== expect) mismatch++;
        if (
          !viaSource ||
          Math.abs(viaSource[0] - expectSrc[0]) > 1 / 255 + 1e-9 ||
          Math.abs(viaSource[1] - expectSrc[1]) > 1 / 255 + 1e-9
        ) {
          mismatch++;
        }
      }
    }
    ok('快照逐列气候与 columnInfo 一致（含 SnapshotMeshSource 解码）', mismatch === 0, `${mismatch} 处不一致`);

    console.log(`\n合计 ${passed} 项全部通过`);
  }, 120000);
});
