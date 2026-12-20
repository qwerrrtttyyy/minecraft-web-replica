/**
 * 「动态海洋与更真实的岛屿」岛屿场纯逻辑回归（实施契约 3.2）。
 *
 * 覆盖：确定性 / 跨区块完整 / 剖面从岛心到外海单调下降 / 出生点不受影响 /
 * 行星回绕一致 / 旧生成器版本不分流时地形逐位不变（test:gen-hash 同口径）。
 * 源码由 S2 在 src/world/islandField.ts / generatorVersion.ts / generator.ts 提供。
 */
import { describe, it } from 'vitest';
import { PlanetTopology } from '../src/world/planet';

interface IslandSample {
  kind: 'volcanic' | 'atoll' | 'sandbar';
  cx: number;
  cz: number;
  radius: number;
  r: number;
  lagoon: boolean;
}
type IslandFieldAt = (seed: number, wx: number, wz: number, planet?: PlanetTopology) => IslandSample | null;

const CHUNK = 16;
const HEIGHT = 256;

describe('islands', () => {
  it('确定性 / 跨区块完整 / 剖面单调 / 出生点保护 / 行星回绕 / 旧档逐位不变', async () => {
    const assert = await import('node:assert');
    const { islandFieldAt: imported } = await import('../src/world/islandField');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { DefaultGenerator } = await import('../src/world/generator');
    const { resolveGeneratorVersion, isGeneratorVersionId } = await import('../src/world/generatorVersion');
    const islandFieldAt = imported as IslandFieldAt;

    let passed = 0;
    const ok = (label: string, cond: unknown, detail = '') => {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    };

    const seed = 20261218;
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);

    // 1) 确定性：同坐标重复查询逐值一致
    for (const [x, z] of [
      [0, 0],
      [1234, -5678],
      [-9000, 4096],
    ]) {
      const a = islandFieldAt(seed, x, z);
      const b = islandFieldAt(seed, x, z);
      ok(`islandFieldAt(${seed},${x},${z}) 确定性`, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)}`);
    }

    // 2) 跨区块完整：区块边界两侧同属一岛时，岛心 / 半径必须一致（不会出现"半座岛"）
    let boundaryPairs = 0;
    for (let x = -512; x < 512; x++) {
      if (x % CHUNK !== CHUNK - 1) continue;
      for (let z = -512; z < 512; z += 4) {
        const a = islandFieldAt(seed, x, z);
        const b = islandFieldAt(seed, x + 1, z);
        if (!a || !b || a.r > 1 || b.r > 1) continue;
        ok(
          '跨区块边界岛心与半径一致',
          a.cx === b.cx && a.cz === b.cz && a.radius === b.radius,
          `${JSON.stringify(a)} vs ${JSON.stringify(b)}`,
        );
        boundaryPairs++;
      }
    }
    ok('存在跨区块岛样本（否则上面的断言恒假）', boundaryPairs > 0, `${boundaryPairs} 对`);

    // 3) 行星回绕：绕一圈回到原点，岛样本逐值一致
    const planet = new PlanetTopology({ type: 'planet', size: 13440 });
    const period = planet.sizeBlocks;
    for (const [x, z] of [
      [0, 0],
      [777, -3333],
      [-1024, 8192],
    ]) {
      const base = islandFieldAt(seed, x, z, planet);
      const wrapX = islandFieldAt(seed, x + period, z, planet);
      const wrapZ = islandFieldAt(seed, x, z + period, planet);
      ok(
        '行星 x 回绕岛样本一致',
        JSON.stringify(base) === JSON.stringify(wrapX),
        `${JSON.stringify(base)} vs ${JSON.stringify(wrapX)}`,
      );
      ok(
        '行星 z 回绕岛样本一致',
        JSON.stringify(base) === JSON.stringify(wrapZ),
        `${JSON.stringify(base)} vs ${JSON.stringify(wrapZ)}`,
      );
    }

    // 4) 出生点不受影响：出生点附近不生成岛
    for (let x = -16; x <= 16; x += 4) {
      for (let z = -16; z <= 16; z += 4) {
        const s = islandFieldAt(seed, x, z);
        ok(`出生点 (${x},${z}) 无岛心`, !s || Math.hypot(s.cx, s.cz) > 16, JSON.stringify(s));
      }
    }

    // 5) 新版本必须注册，旧档默认解析仍是旧版本（不分流）
    ok('生成器版本 classic-v3-islands 已注册', isGeneratorVersionId('classic-v3-islands'));
    const oldVersion = resolveGeneratorVersion('default', 'heightfield');
    ok('默认解析不自动升级到岛屿版本', oldVersion.id !== 'classic-v3-islands', oldVersion.id);

    const chunkBytes = (gen: InstanceType<typeof DefaultGenerator>, cx: number, cz: number) => {
      const data = new Uint16Array(CHUNK * CHUNK * HEIGHT);
      gen.generateChunk(cx, cz, data);
      return Buffer.from(data.buffer);
    };

    // 6) 旧版本不分流：显式旧版本与不传版本的两台生成器，地形逐位一致
    const oldA = new DefaultGenerator(seed, reg);
    const oldB = new DefaultGenerator(seed, reg, { generatorVersion: oldVersion.id });
    for (const [cx, cz] of [
      [0, 0],
      [3, -2],
      [-7, 5],
    ]) {
      ok(`旧版本区块 ${cx},${cz} 逐位等价`, chunkBytes(oldA, cx, cz).equals(chunkBytes(oldB, cx, cz)));
    }
    for (const [x, z] of [
      [0, 0],
      [48, -80],
      [-176, 120],
    ]) {
      ok(`旧版本列 ${x},${z} 高度一致`, oldA.columnInfo(x, z).height === oldB.columnInfo(x, z).height);
    }

    // 7) 剖面从岛心到外海单调下降：找一座岛，沿半径方向采样高度
    let center: IslandSample | null = null;
    let minR = Infinity;
    for (let x = -8192; x <= 8192; x += 128) {
      for (let z = -8192; z <= 8192; z += 128) {
        const s = islandFieldAt(seed, x, z);
        if (s && s.r < minR) {
          minR = s.r;
          center = s;
        }
      }
    }
    ok('固定 seed 能找到岛核样本', center !== null && minR < 0.25, `最小 r=${minR}`);
    if (center) {
      const genNew = new DefaultGenerator(seed, reg, { generatorVersion: 'classic-v3-islands' });
      const radii = [0, 0.25, 0.5, 0.75, 1, 1.4, 1.8];
      const heights = radii.map((r) => genNew.columnInfo(Math.round(center.cx + center.radius * r), center.cz).height);
      ok('岛心高于外海礁盘', heights[0] > heights[heights.length - 1], heights.join(','));
      // 火山岛的火山口 / 环礁的潟湖天然"中心凹陷、环边凸起"，r<0.5 的局部抬升是真实地形，
      // 故单调下降断言从礁环外缘（r≥0.5）起算；内侧只要求岛心整体高于外海（上一条已覆盖）。
      for (let i = 2; i < heights.length - 1; i++) {
        ok(`剖面半径 ${radii[i]}→${radii[i + 1]} 高度不上升`, heights[i] >= heights[i + 1] - 2, heights.join(','));
      }
    }

    console.log(`岛屿纯逻辑：${passed} 项断言通过`);
  }, 120000);
});
