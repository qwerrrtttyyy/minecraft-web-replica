/**
 * 迁移自 test/3d-experiments-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import assert from 'node:assert';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('3d-experiments', () => {
  it('全部断言', async () => {
    const { DefaultGenerator, DEFAULT_TERRAIN } = await import('../src/world/generator');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { CHUNK_SIZE: CS, WORLD_HEIGHT: H, SEA_LEVEL } = await import('../src/core/types');
    const { DEFAULT_OPTIONS } = await import('../src/core/options');
    const { packLightVertex, unpackLightVertex, packVertexLights, unpackVertexLights } = await import(
      '../src/world/lightPacking'
    );
    const { nameToTile, tileForPath, filterKnownTiles, normalizeZipPath, firstFrameRect } = await import(
      '../src/gfx/texturePack'
    );
    const { readZip } = await import('../src/gfx/zipReader');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
    };

    const make = (seed, opts = {}) => {
      const reg = new BlockRegistry();
      registerBuiltinBlocks(reg);
      return { reg, gen: new DefaultGenerator(seed, reg, opts) };
    };
    const generate = (gen, cx, cz) => {
      const data = new Uint8Array(CS * CS * H);
      gen.generateChunk(cx, cz, data);
      return data;
    };
    const idx = (x, y, z) => (y * CS + z) * CS + x;

    console.log('3D experiments');

    ok('默认关闭密度地形', DEFAULT_OPTIONS.densityTerrain === false && DEFAULT_TERRAIN.densityTerrain === false);
    ok('光照与材质预设不再占用设置项', !('packedLighting' in DEFAULT_OPTIONS) && !('texturePack' in DEFAULT_OPTIONS));

    const classic = make(2026).gen;
    const density = make(2026, { densityTerrain: true }).gen;
    const densityAgain = make(2026, { densityTerrain: true }).gen;
    let surfaceOk = true;
    let headClear = true;
    let overhang = 0;
    for (const [cx, cz] of [
      [0, 0],
      [1, 0],
      [2, 2],
      [4, 4],
    ]) {
      const c = generate(classic, cx, cz);
      const d = generate(density, cx, cz);
      const d2 = generate(densityAgain, cx, cz);
      if (Buffer.compare(Buffer.from(d), Buffer.from(d2)) !== 0) {
        ok('密度地形确定性', false, `区块 ${cx},${cz} 不稳定`);
      }
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const h = density.surfaceHeight(cx * CS + lx, cz * CS + lz);
          if (h < SEA_LEVEL) continue;
          if (d[idx(lx, h, lz)] === 0) surfaceOk = false;
          if (
            (c[idx(lx, h + 1, lz)] === 0 && d[idx(lx, h + 1, lz)] !== 0) ||
            (c[idx(lx, h + 2, lz)] === 0 && d[idx(lx, h + 2, lz)] !== 0)
          )
            headClear = false;
          for (let y = h + 3; y < H; y++) {
            if (c[idx(lx, y, lz)] === 0 && d[idx(lx, y, lz)] !== 0) overhang++;
          }
        }
      }
    }
    ok('密度地形确定性', true);
    ok('每列保留可站立顶面', surfaceOk);
    ok('密度地形不占用玩家头部两格', headClear);
    ok('密度模式生成原版没有的岩檐 / 悬挑', overhang > 0, `${overhang} 格`);

    const values = [0, 0.25, 0.5, 0.75, 1];
    for (const v of values) {
      const packed = packLightVertex(v, v);
      const [s, b] = unpackLightVertex(packed);
      assert.ok(Math.abs(s - v) <= 1 / 15, `sky 量化误差 ${v} -> ${s}`);
      assert.ok(Math.abs(b - v) <= 1 / 15, `block 量化误差 ${v} -> ${b}`);
    }
    ok('8 位光照打包往返误差 <= 1 档', true);
    ok('光照高级 / 低级半字节布局', packLightVertex(1, 0) === 240 && packLightVertex(0, 1) === 15);

    const packed = packVertexLights(new Float32Array([1, 0, 0, 1, 0.5, 0.5]));
    ok('顶点光照批量打包', Array.from(packed).join(',') === '240,15,136');
    const unpacked = unpackVertexLights(packed);
    ok(
      '顶点光照批量解包',
      unpacked.length === 6 && unpacked[0] === 1 && unpacked[3] === 1 && Math.abs(unpacked[4] - 8 / 15) < 1e-6,
    );

    ok('材质包文件名映射', nameToTile('grass_top.png') === 'grass_top');
    ok(
      'Java 1.13+ 资源包路径与别名',
      nameToTile('assets/minecraft/textures/block/grass_block_top.png') === 'grass_top',
    );
    ok(
      '原版橡木纹理保持同名匹配',
      nameToTile('assets/minecraft/textures/block/oak_planks.png') === 'oak_planks' &&
        nameToTile('assets/minecraft/textures/block/leaves_oak.png') === 'oak_leaves',
    );
    ok(
      'Bedrock 橡木纹理别名',
      nameToTile('textures/blocks/log_oak.png') === 'log_side' &&
        nameToTile('textures/blocks/planks_oak.png') === 'oak_planks',
    );
    ok(
      '草丛侧面叠加层有消费者但未注册时不误配',
      tileForPath('assets/minecraft/textures/block/grass_block_side_overlay.png', new Set(['grass_side'])) === null,
    );
    ok(
      '资源包清单相对路径归一化',
      normalizeZipPath('assets/pack/pack.json', './textures/stone.png') === 'assets/pack/textures/stone.png' &&
        normalizeZipPath('pack.json', 'textures/stone.png') === 'textures/stone.png',
    );
    // P4-F：overlay 从 IGNORED 移入别名表，指向内置 grass_side_overlay；
    // 测试传入的已知集合没有该 tile → 归入 missed（不再被静默丢弃）。
    const filtered = filterKnownTiles(
      ['stone', 'nope.png', 'grass_block_side_overlay.png'],
      new Set(['stone', 'grass_top', 'grass_side']),
    );
    ok(
      '材质包匹配统计',
      filtered.known.join(',') === 'stone' && filtered.missed.join(',') === 'nope.png,grass_block_side_overlay.png',
      JSON.stringify(filtered),
    );

    // 动画纹理首帧：条带与网格都要取左上 16×16，不能把整张表压成一格
    {
      const rect = (w, h) => `${firstFrameRect(w, h).w}x${firstFrameRect(w, h).h}`;
      ok('动画首帧·单格 16×16', rect(16, 16) === '16x16');
      ok('动画首帧·横向条带 64×16', rect(64, 16) === '16x16');
      ok('动画首帧·纵向条带 16×64', rect(16, 64) === '16x16');
      ok('动画首帧·网格 64×64', rect(64, 64) === '16x16');
      ok('动画首帧·非 16 倍数回退到缩略取整张', rect(100, 50) === '50x50');
    }

    // 真实资源包含数千个声音 / 模型文件；条目上限必须只数过滤后的纹理，否则合法包被拒
    function makeZip(names) {
      const locals = [];
      const central = [];
      let offset = 0;
      for (const name of names) {
        const nb = Buffer.from(name, 'utf8');
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 8);
        local.writeUInt16LE(nb.length, 26);
        const dir = Buffer.alloc(46);
        dir.writeUInt32LE(0x02014b50, 0);
        dir.writeUInt16LE(20, 4);
        dir.writeUInt16LE(20, 6);
        dir.writeUInt16LE(nb.length, 28);
        dir.writeUInt32LE(offset, 42);
        locals.push(local, nb);
        central.push(dir, nb);
        offset += local.length + nb.length;
      }
      const dirBuf = Buffer.concat(central);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(names.length, 8);
      eocd.writeUInt16LE(names.length, 10);
      eocd.writeUInt32LE(dirBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, dirBuf, eocd]);
    }

    (async () => {
      const names = [...Array(300).keys()].map((i) => `assets/sounds/step${i}.ogg`);
      names.push('assets/minecraft/textures/block/grass_block_top.png');
      const buffer = makeZip(names);
      const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      const entries = await readZip(arrayBuffer, { filter: (n) => n.endsWith('.png') });
      ok('大资源包：只按过滤后的纹理数计条目上限', entries.size === 1 && entries.has(names[300]));
      console.log(`3D experiments PASS (${passed})`);
    })().catch((e) => {
      console.error(e);
      process.exit(1);
    });

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
