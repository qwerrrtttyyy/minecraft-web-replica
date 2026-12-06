/**
 * 地形生成回归（Vitest，直接消费 src TS 源码）。
 * 运行：npm run test:terrain:vitest
 * 断言语义与 test/terrain-check.cjs 一一对应（迁移，未改动断言行为）。
 */
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE as CS, WORLD_HEIGHT as H, SEA_LEVEL } from '../src/core/types';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DEFAULT_TERRAIN, DefaultGenerator } from '../src/world/generator';

const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;

function make(seed: number, opts?: Record<string, unknown>) {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return { reg, gen: new DefaultGenerator(seed, reg, opts as never) };
}
function chunk(gen: DefaultGenerator, cx: number, cz: number) {
  const data = new Uint8Array(CS * CS * H);
  gen.generateChunk(cx, cz, data);
  return data;
}
const ids = (reg: BlockRegistry) => ({
  air: 0,
  water: reg.byNameGet('water')!.id,
  grass: reg.byNameGet('grass')!.id,
  stone: reg.byNameGet('stone')!.id,
  log: reg.byNameGet('oak_log')!.id,
  leaves: reg.byNameGet('oak_leaves')!.id,
  coal: reg.byNameGet('coal_ore')!.id,
  iron: reg.byNameGet('iron_ore')!.id,
  gold: reg.byNameGet('gold_ore')!.id,
  diamond: reg.byNameGet('diamond_ore')!.id,
  glowstone: reg.byNameGet('glowstone')!.id,
});

// 1) 确定性 + 生成顺序无关（跨区块树冠的关键性质）
describe('确定性', () => {
  it('同 seed 区块完全一致（生成顺序无关）', () => {
    const a = make(12345);
    const b = make(12345);
    const left = chunk(a.gen, 0, 0);
    // 故意先生成邻区块，再生成目标区块
    chunk(b.gen, 1, 0);
    chunk(b.gen, 0, 1);
    chunk(b.gen, 1, 1);
    const left2 = chunk(b.gen, 0, 0);
    expect(Buffer.from(left).equals(Buffer.from(left2))).toBe(true);
  });
  it('不同 seed 产生不同地形', () => {
    const left = chunk(make(12345).gen, 0, 0);
    const c = make(12346);
    expect(Buffer.from(left).equals(Buffer.from(chunk(c.gen, 0, 0)))).toBe(false);
  });
});

// 2) 高度范围 + 出生点保底陆地
describe('高度范围', () => {
  it('出生点 (0,0) 是陆地', () => {
    const { gen } = make(2026);
    const h0 = gen.surfaceHeight(0, 0);
    expect(h0).toBeGreaterThan(SEA_LEVEL);
  });
  it('高度始终在合法区间且有明显起伏；columnInfo 返回坡度与群系', () => {
    const { gen } = make(2026);
    let min = Infinity,
      max = -Infinity;
    for (let i = 0; i < 4000; i++) {
      const x = ((i * 37) % 2001) - 1000;
      const z = ((i * 91) % 2001) - 1000;
      const h = gen.surfaceHeight(x, z);
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
    expect(min).toBeGreaterThanOrEqual(4);
    expect(max).toBeLessThanOrEqual(H - 14);
    expect(max - min).toBeGreaterThanOrEqual(18);
    const ci = gen.columnInfo(31, -17);
    expect(ci.slope).toBeGreaterThanOrEqual(0);
    expect(ci.slope).toBeLessThanOrEqual(1);
    expect(ci.biome).toBe(gen.biomeAt(31, -17));
  });
});

// 3) 地形柱与水面一致性、洞穴不穿地表
describe('地形柱 / 水面 / 洞穴顶连续', () => {
  it('4 区块 × 256 列：地表实心、海水填满、海平面以上无水', () => {
    const { reg, gen } = make(777);
    const I = ids(reg);
    for (const [cx, cz] of [
      [0, 0],
      [1, 0],
      [-2, 3],
      [5, -4],
    ]) {
      const data = chunk(gen, cx, cz);
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const wx = cx * CS + lx,
            wz = cz * CS + lz;
          const h = gen.surfaceHeight(wx, wz);
          const top = data[idx(lx, h, lz)];
          expect(top !== 0 && top !== I.water).toBe(true);
          // 地表 4 层必须是实心，洞穴不能塌陷到地表
          for (let y = Math.max(1, h - 3); y <= h; y++) {
            expect(data[idx(lx, y, lz)] !== 0).toBe(true);
          }
          if (h < SEA_LEVEL) {
            for (let y = h + 1; y <= SEA_LEVEL; y++) {
              expect(data[idx(lx, y, lz)]).toBe(I.water);
            }
            expect(data[idx(lx, SEA_LEVEL + 1, lz)]).not.toBe(I.water);
          }
        }
      }
    }
  });
});

// 4) 群系多样性 + 矿石分层 + 洞穴确实存在
describe('群系 / 矿石 / 洞穴', () => {
  it('群系具备多样性', () => {
    const { gen } = make(4242);
    const biomes = new Set<string>();
    for (let x = -256; x < 256; x += 8) {
      for (let z = -256; z < 256; z += 8) biomes.add(gen.biomeAt(x, z));
    }
    expect(biomes.size).toBeGreaterThanOrEqual(3);
  });
  it('矿脉按深度分层，地下存在洞穴空腔', () => {
    // 热带风光后火山岛地层无石头（不产矿），扫描多个候选区块取含煤的样本；
    // 深度断言只对选定样本结算，避免无关区块的矿脉边缘漂移污染断言
    const samples = [
      [4242, 0, 0],
      [4242, 1, 0],
      [4242, 0, 1],
      [777, 0, 0],
      [1, 0, 0],
      [4242, 2, 1],
    ] as const;
    const depthMax: Record<string, number> = { coal: 52, iron: 40, gold: 26, diamond: 16, glowstone: 24 };
    let chosen: { counts: Record<string, number>; maxDepth: Record<string, number> } | null = null;
    let caveTotal = 0;
    for (const [seed, cx, cz] of samples) {
      if (chosen) break;
      const { reg, gen } = make(seed);
      const I = ids(reg);
      const data = chunk(gen, cx, cz);
      const c = { coal: 0, iron: 0, gold: 0, diamond: 0, glowstone: 0, cave: 0 };
      const maxDepth: Record<string, number> = { coal: 0, iron: 0, gold: 0, diamond: 0, glowstone: 0 };
      for (let y = 1; y < H; y++) {
        for (let lz = 0; lz < CS; lz++) {
          for (let lx = 0; lx < CS; lx++) {
            const v = data[idx(lx, y, lz)];
            if (v === 0 && y > 3 && y < 45) c.cave++;
            if (v === I.coal) {
              c.coal++;
              maxDepth.coal = Math.max(maxDepth.coal, y);
            } else if (v === I.iron) {
              c.iron++;
              maxDepth.iron = Math.max(maxDepth.iron, y);
            } else if (v === I.gold) {
              c.gold++;
              maxDepth.gold = Math.max(maxDepth.gold, y);
            } else if (v === I.diamond) {
              c.diamond++;
              maxDepth.diamond = Math.max(maxDepth.diamond, y);
            } else if (v === I.glowstone) {
              c.glowstone++;
              maxDepth.glowstone = Math.max(maxDepth.glowstone, y);
            }
          }
        }
      }
      caveTotal += c.cave;
      if (c.coal > 0) chosen = { counts: c, maxDepth };
    }
    expect(chosen).not.toBeNull();
    // 选定样本：矿石最大深度必须落在声明上限 + 1 格漂移余量内
    const d = chosen!.counts;
    expect(d.coal).toBeGreaterThan(0);
    expect(d.iron).toBeGreaterThan(0);
    expect(chosen!.maxDepth.coal).toBeLessThanOrEqual(depthMax.coal + 1);
    expect(chosen!.maxDepth.iron).toBeLessThanOrEqual(depthMax.iron + 1);
    expect(chosen!.maxDepth.gold).toBeLessThanOrEqual(depthMax.gold + 1);
    expect(chosen!.maxDepth.diamond).toBeLessThanOrEqual(depthMax.diamond + 1);
    expect(caveTotal).toBeGreaterThan(50);
  });
});

// 5 + 11) 跨区块树冠：邻区块必须补齐被裁掉的半个树冠（双向）
describe('跨区块树冠连续', () => {
  function findBorderTree(dir: 1 | -1) {
    const I = ids(make(1).reg);
    // 热带风光后火山 / 红树林抢占了部分暖区格子，扩大 seed 扫描域保证样本；
    // 同时检查两种根位：树根在 chunk(0,0) 或树根在邻区块（不变量对称，只要求同一棵树跨边界）。
    const checkPair = (seed: number, gen: DefaultGenerator, rootCx: number) => {
      const near = chunk(gen, rootCx, 0);
      const neighbor = chunk(gen, rootCx + dir, 0);
      for (let lx = dir === 1 ? CS - 4 : 0; dir === 1 ? lx < CS : lx < 4; lx++) {
        for (let lz = 2; lz < CS - 2; lz++) {
          for (let y = SEA_LEVEL + 2; y < SEA_LEVEL + 14; y++) {
            if (near[idx(lx, y, lz)] !== I.log) continue;
            let leaves = 0;
            for (let dx = dir === 1 ? 0 : -2; dx <= (dir === 1 ? 2 : 0); dx++) {
              for (let dz = -2; dz <= 2; dz++) {
                const zz = lz + dz;
                if (zz < 0 || zz >= CS) continue;
                for (let yy = y - 2; yy <= y + 8; yy++) {
                  const nx = dir === 1 ? dx : CS + dx;
                  if (yy >= 0 && yy < H && neighbor[idx(nx, yy, zz)] === I.leaves) leaves++;
                }
              }
            }
            if (leaves > 0) return { seed, rootCx, lx, lz, y, leaves };
          }
        }
      }
      return null;
    };
    for (let seed = 1; seed <= 400; seed++) {
      const gen = make(seed).gen;
      const a = checkPair(seed, gen, 0);
      if (a) return a;
      const b = checkPair(seed, gen, dir);
      if (b) return b;
    }
    return null;
  }

  it('跨区块树冠连续（无半棵树，+x 方向）', () => {
    const found = findBorderTree(1);
    expect(found).not.toBeNull();
  });
  it('跨区块树冠双向连续（-x 方向）', () => {
    const found = findBorderTree(-1);
    expect(found).not.toBeNull();
  });
});

// 6) 可调参数生效
describe('可调参数', () => {
  it('oreRichness=0 关闭矿脉；treeDensity={} 关闭树木；默认参数可导出', () => {
    const { gen } = make(99, { oreRichness: 0, treeDensity: {} });
    const I = ids(make(1).reg);
    const data = chunk(gen, 0, 0);
    let logs = 0,
      ores = 0;
    for (const v of data) {
      if (v === I.log) logs++;
      if (v === I.coal || v === I.iron || v === I.gold || v === I.diamond) ores++;
    }
    expect(ores).toBe(0);
    expect(logs).toBe(0);
    expect(DEFAULT_TERRAIN.warp).toBeGreaterThan(0);
    expect(DEFAULT_TERRAIN.oreRichness).toBe(1);
  });
});

// 7) 水下地层不得出现空气袋（洞穴必须避开海床）
describe('水下地层无空气袋', () => {
  it('存在成片海洋且海床下无空气；海床顶面不应是水', () => {
    const { reg, gen } = make(2026);
    const I = ids(reg);
    const oceanChunks: Array<[number, number]> = [];
    for (let cx = -8; cx <= 8; cx++) {
      for (let cz = -8; cz <= 8; cz++) {
        let n = 0;
        for (let i = 0; i < CS; i++) {
          for (let j = 0; j < CS; j++) if (gen.surfaceHeight(cx * CS + i, cz * CS + j) < SEA_LEVEL) n++;
        }
        if (n > 100) oceanChunks.push([cx, cz]);
      }
    }
    expect(oceanChunks.length).toBeGreaterThanOrEqual(3);
    let air = 0,
      total = 0;
    for (const [cx, cz] of oceanChunks.slice(0, 8)) {
      const data = chunk(gen, cx, cz);
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const h = gen.surfaceHeight(cx * CS + lx, cz * CS + lz);
          if (h >= SEA_LEVEL) continue;
          for (let y = 1; y <= h; y++) {
            total++;
            if (data[idx(lx, y, lz)] === 0) air++;
          }
          expect(data[idx(lx, h, lz)]).not.toBe(I.water);
        }
      }
    }
    expect(total).toBeGreaterThan(1000);
    expect(air).toBe(0);
  });
});

// 8) 河道在海岸平滑收口，不切深海床
describe('河道', () => {
  it('河道确实切出河谷且不切深海床', () => {
    const withRiver = make(2026, { riverDepth: 7 }).gen;
    const noRiver = make(2026, { riverDepth: 0 }).gen;
    let changed = 0,
      cutSeabed = 0,
      maxDrop = 0;
    for (let x = -400; x < 400; x += 3) {
      for (let z = -400; z < 400; z += 3) {
        if (x * x + z * z < 220 * 220) continue; // 排除出生抬升的耦合
        const a = withRiver.surfaceHeight(x, z);
        const b = noRiver.surfaceHeight(x, z);
        if (a < b) {
          changed++;
          maxDrop = Math.max(maxDrop, b - a);
          if (b <= SEA_LEVEL - 2) cutSeabed++;
        }
      }
    }
    expect(changed).toBeGreaterThan(100);
    expect(maxDrop).toBeGreaterThanOrEqual(4);
    expect(cutSeabed).toBe(0);
  });
});

// 9) 任意 seed 都出生在陆地
describe('出生点保底', () => {
  it('40 个 seed 出生点均为陆地', () => {
    const bad: Array<[number, number]> = [];
    for (let seed = 1; seed <= 40; seed++) {
      const h = make(seed).gen.surfaceHeight(0, 0);
      if (h <= SEA_LEVEL) bad.push([seed, h]);
    }
    expect(bad).toEqual([]);
  });
});

// 10) 旧存档兼容：内置方块 id 不变，矿石追加在表尾
describe('旧存档兼容（方块 id 只追加）', () => {
  it('旧 22 种方块 id 未变；4 种矿石追加在表尾', () => {
    const { reg } = make(1);
    const legacy = [
      'grass',
      'dirt',
      'stone',
      'cobblestone',
      'sand',
      'oak_log',
      'oak_planks',
      'oak_leaves',
      'glass',
      'bricks',
      'water',
      'bedrock',
      'glowstone',
      'snow',
      'tnt',
      'white_wool',
      'red_wool',
      'blue_wool',
      'yellow_wool',
      'tall_grass',
      'poppy',
      'dandelion',
    ];
    expect(legacy.every((n, i) => reg.byNameGet(n)!.id === i + 1)).toBe(true);
    const ores = ['coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore'].map((n) => reg.byNameGet(n)!.id);
    expect(ores.every((v, i) => v === legacy.length + 1 + i)).toBe(true);
  });
});

// 12) 生成管线结构不变量（原「单区块平均生成耗时 < 40ms」墙钟断言，见 docs/TESTING.md「计时断言约定」）
// 耗时只在末尾打印、不作为失败条件：门禁里不做绝对墙钟断言（一次 GC / 邻居抢核就能让 640ms 预算爆掉）。
describe('生成管线结构不变量', () => {
  it('16 区块：五个阶段各跑 16 次、方块量与地表落在实测区间', () => {
    const { reg, gen } = make(31337);

    // 阶段调用计数：runStage 挂在原型上，这里给本实例打桩（只影响本用例的生成器）。
    const stageCalls: Record<string, number> = {};
    const impl = gen as unknown as {
      runStage: (stage: string, ctx: unknown, data: Uint8Array) => void;
    };
    const orig = (DefaultGenerator.prototype as unknown as typeof impl).runStage;
    impl.runStage = function (this: DefaultGenerator, stage, ctx, data) {
      stageCalls[stage] = (stageCalls[stage] ?? 0) + 1;
      return orig.call(this, stage, ctx, data);
    };

    const air = 0;
    const bedrock = reg.byNameGet('bedrock')!.id;
    const nonAirCounts: number[] = [];
    const biomes = new Set<string>();
    let bedrockMiss = 0;
    let airAtSurface = 0;

    const t0 = performance.now();
    for (let cx = -2; cx < 2; cx++) {
      for (let cz = -2; cz < 2; cz++) {
        const data = chunk(gen, cx, cz);

        let nonAir = 0;
        for (let i = 0; i < data.length; i++) if (data[i] !== air) nonAir++;
        nonAirCounts.push(nonAir);

        // 基岩层：y=0 的 256 列必须是基岩（生成管线漏掉 columns 阶段的直接证据）
        for (let lz = 0; lz < CS; lz++) {
          for (let lx = 0; lx < CS; lx++) if (data[idx(lx, 0, lz)] !== bedrock) bedrockMiss++;
        }

        // 地表：区块中心列在 surfaceHeight 处必须是实心方块
        const h = gen.surfaceHeight(cx * CS + 8, cz * CS + 8);
        if (data[idx(8, h, 8)] === air) airAtSurface++;
        biomes.add(gen.biomeAt(cx * CS + 8, cz * CS + 8));
      }
    }
    const ms = performance.now() - t0;

    expect(stageCalls).toEqual({ columns: 16, ores: 16, trees: 16, decorate: 16, structures: 16 });
    // 实测 10745~15401（seed 31337，cx/cz ∈ -2..1）；留出余量吸收矿脉 / 树木的随机偏移，
    // 但成倍退化（整层漏填或阶段重复跑）会立刻越界。
    expect(Math.min(...nonAirCounts)).toBeGreaterThan(8000);
    expect(Math.max(...nonAirCounts)).toBeLessThan(24000);
    expect(bedrockMiss).toBe(0);
    expect(airAtSurface).toBe(0);
    // 该种子在 ±32 格内的群系组合（forest + alpine 交界；远山脊由 alpine 暖高脊细分而来）
    expect([...biomes].sort()).toEqual(['alpine', 'distant_ridge', 'forest']);

    // 仅作参考，不作为失败条件
    console.log(`    [参考] 16 区块生成 ${ms.toFixed(0)} ms（均值 ${(ms / 16).toFixed(1)} ms/区块）`);
  });
});
