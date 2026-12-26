/**
 * 迁移自 test/gen-hash-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('gen-hash', () => {
  it('全部断言', async () => {
    /**
     * gen 池同 seed 逐位哈希回归（issue #56，纯逻辑，无浏览器 / 无 three / 无真实 Worker）。
     *
     * 背景：v1.6.0-beta.2 地形生成 Worker 化时做过「同 seed 89 区块逐位哈希 0 差异」的
     * 一次性验证。本回归把它常驻化：主线程构造的生成器（BlockRegistry + 地形选项）与
     * gen 池 Worker 侧的复刻构造（workerConfig + blockIdSource，即 mesh.worker.ts
     * genConfig 的方式）必须对同一 seed 产出逐位一致的区块数据。
     *
     * Worker 内没有 BlockRegistry / WASM 后端：一旦两侧出现差异（例如噪声后端、
     * 名字→id 解析分叉），立即以首个差异区块坐标与字节偏移报错。
     */
    const assert = await import('node:assert');
    const { CHUNK_SIZE, WORLD_HEIGHT } = await import('../src/core/types');
    const { DefaultGenerator, blockIdSource } = await import('../src/world/generator');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    /** FNV-1a 32 位哈希：足以检出任意逐位差异 */
    function hashChunk(data) {
      let h = 0x811c9dc5;
      for (let i = 0; i < data.length; i++) {
        h ^= data[i];
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    }

    /** 主线程路径：与 main.ts 组装根一致 —— registry + 种子 + 地形选项 */
    function makeMainThreadGenerator(seed) {
      const registry = new BlockRegistry();
      registerBuiltinBlocks(registry);
      return new DefaultGenerator(seed, registry, { densityTerrain: false });
    }

    /** gen 池路径：与 mesh.worker.ts genConfig 一致 —— workerConfig + blockIdSource 复刻 */
    function makeWorkerGenerator(mainGen) {
      const cfg = mainGen.workerConfig;
      return new DefaultGenerator(cfg.seed, blockIdSource(cfg.ids), cfg.options);
    }

    /** 89 个区块坐标：9×9 方阵 + 外圈 8 点扩展，含负坐标与跨区块边界 */
    const CHUNKS = [];
    for (let dz = -4; dz <= 4; dz++) {
      for (let dx = -4; dx <= 4; dx++) CHUNKS.push([dx, dz]);
    }
    CHUNKS.push([5, 0], [-5, 0], [0, 5], [0, -5], [5, 5], [-5, -5], [5, -5], [-5, 5]);
    assert.strictEqual(CHUNKS.length, 89, '固定 89 个区块坐标');

    const SEED = 20261129;

    // ---- 1. 主线程 vs gen 池：89 区块逐位一致 ----
    const mainGen = makeMainThreadGenerator(SEED);
    const workerGen = makeWorkerGenerator(mainGen);

    let mismatches = 0;
    for (const [cx, cz] of CHUNKS) {
      const a = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
      const b = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
      mainGen.generateChunk(cx, cz, a);
      workerGen.generateChunk(cx, cz, b);
      const ha = hashChunk(a);
      const hb = hashChunk(b);
      if (ha !== hb) {
        mismatches++;
        // 首个逐位差异定位（字节偏移 = x + z*16 + y*256），便于排查是哪个体素字段分叉
        let off = -1;
        for (let i = 0; i < a.length; i++) {
          if (a[i] !== b[i]) {
            off = i;
            break;
          }
        }
        console.error(`  ✗ 哈希不一致 @ (${cx}, ${cz})：主线程 ${ha} ≠ gen 池 ${hb}，首差异字节偏移 ${off}`);
        break;
      }
    }
    ok('同 seed 89 区块：主线程与 gen 池逐位一致', mismatches === 0, `${CHUNKS.length} 个区块`);

    // ---- 2. 同一路径重复生成：哈希稳定（生成器无跨区块隐式状态泄漏） ----
    const a0 = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
    const a1 = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
    mainGen.generateChunk(3, -7, a0);
    mainGen.generateChunk(3, -7, a1);
    ok('同一区块重复生成哈希稳定', hashChunk(a0) === hashChunk(a1));

    // ---- 3. 不同 seed 必须产生不同产物（哈希不是恒等的假阳性） ----
    const otherGen = makeMainThreadGenerator(SEED + 1);
    const c0 = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
    const c1 = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
    mainGen.generateChunk(0, 0, c0);
    otherGen.generateChunk(0, 0, c1);
    ok('不同 seed 产物哈希不同（防假阳性）', hashChunk(c0) !== hashChunk(c1));

    console.log(`\n共 ${passed} 组断言全部通过。`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
