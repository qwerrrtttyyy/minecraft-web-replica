/**
 * 「动态海洋与更真实的岛屿」洋流纯逻辑回归（实施契约 3.1）。
 *
 * currentAt(seed, x, z, time, planet?) → { dx, dz, strength }，strength ∈ [0, CURRENT_MAX]。
 * 行星世界必须过 planet.wrapGrid，环游一圈回到原点结果逐值一致。
 * 源码由 S1 在 src/world/current.ts 提供，本测试按固定签名直吃。
 */
import { describe, it } from 'vitest';
import { PlanetTopology } from '../src/world/planet';

interface CurrentSample {
  dx: number;
  dz: number;
  strength: number;
}
type CurrentAt = (seed: number, x: number, z: number, time: number, planet?: PlanetTopology) => CurrentSample;

describe('current', () => {
  it('确定性 / 强度范围 / 行星回绕连续', async () => {
    const assert = await import('node:assert');
    const { currentAt: imported } = await import('../src/world/current');
    const { OCEAN } = await import('../src/core/oceanTuning');
    const currentAt = imported as CurrentAt;

    let passed = 0;
    const ok = (label: string, cond: unknown, detail = '') => {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    };

    ok('洋流常量 CURRENT_MAX=0.35', OCEAN.CURRENT_MAX === 0.35);

    // 1) 确定性：同参数逐位一致
    const coords: [number, number][] = [
      [0, 0],
      [17, -43],
      [-512, 777],
      [4096, 8192],
    ];
    for (const seed of [1, 2026, 20261218]) {
      for (const [x, z] of coords) {
        for (const time of [0, 1.25, 75.5]) {
          const a = currentAt(seed, x, z, time);
          const b = currentAt(seed, x, z, time);
          ok(`currentAt(${seed},${x},${z},${time}) 确定性`, JSON.stringify(a) === JSON.stringify(b));
          // 2) 强度上下限
          ok(
            'strength ∈ [0, CURRENT_MAX]',
            Number.isFinite(a.strength) && a.strength >= 0 && a.strength <= OCEAN.CURRENT_MAX + 1e-9,
            `${a.strength}`,
          );
          ok('dx / dz 为有限数值', Number.isFinite(a.dx) && Number.isFinite(a.dz));
        }
      }
    }

    // 3) 行星回绕：沿 x / z 各绕一圈（sizeBlocks）后逐值一致。
    // 噪声经 wrapCoord 折回后结果在浮点尾数上可能有 ~1e-15 的差异，按 1e-9 容差比较。
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    const sameSample = (
      a: { dx: number; dz: number; strength: number },
      b: { dx: number; dz: number; strength: number },
    ) => near(a.dx, b.dx) && near(a.dz, b.dz) && near(a.strength, b.strength);
    const planet = new PlanetTopology({ type: 'planet', size: 13440 });
    const period = planet.sizeBlocks;
    for (const seed of [1, 2026]) {
      for (const [x, z] of [
        [0, 0],
        [123, -4567],
        [-3333, 9001],
      ]) {
        const base = currentAt(seed, x, z, 12.5, planet);
        const wrapX = currentAt(seed, x + period, z, 12.5, planet);
        const wrapZ = currentAt(seed, x, z + period, 12.5, planet);
        ok(
          `seed ${seed} 行星 x 回绕逐值一致`,
          sameSample(wrapX, base),
          `${JSON.stringify(wrapX)} vs ${JSON.stringify(base)}`,
        );
        ok(
          `seed ${seed} 行星 z 回绕逐值一致`,
          sameSample(wrapZ, base),
          `${JSON.stringify(wrapZ)} vs ${JSON.stringify(base)}`,
        );
      }
    }

    console.log(`洋流纯逻辑：${passed} 项断言通过`);
  }, 30000);
});
