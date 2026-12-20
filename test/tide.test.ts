/**
 * 「动态海洋与更真实的岛屿」潮汐纯逻辑回归（实施契约 3.1）。
 *
 * 只依赖 seed + day + dayTime + weather，不读系统时间、不 import three / DOM / World。
 * 视觉位移必须夹在 [-0.12, +0.5]（决策②：看得出但不穿模），phase 为四态枚举。
 * 源码由 S1 在 src/world/tide.ts / src/core/oceanTuning.ts 提供，本测试按固定签名直吃。
 */
import { describe, it } from 'vitest';

type TidePhase = 'rising' | 'falling' | 'high' | 'low';
interface TideSample {
  level: number;
  visualOffset: number;
  phase: TidePhase;
}
type TideAt = (seed: number, day: number, dayTime: number, weather?: number) => TideSample;

describe('tide', () => {
  it('确定性 / 半日周期 / 视觉包络 / phase 四态 / 不读系统时间', async () => {
    const assert = await import('node:assert');
    const { tideAt: imported } = await import('../src/world/tide');
    const { OCEAN } = await import('../src/core/oceanTuning');
    const tideAt = imported as TideAt;

    let passed = 0;
    const ok = (label: string, cond: unknown, detail = '') => {
      assert.ok(cond, `${label}${detail ? ` — ${detail}` : ''}`);
      passed++;
    };

    // 契约数值：半日潮 + 视觉幅度上限 0.5 格
    ok(
      '潮汐常量：TIDE_AMPLITUDE=0.5 / TIDE_PERIOD_DAYS=0.5',
      OCEAN.TIDE_AMPLITUDE === 0.5 && OCEAN.TIDE_PERIOD_DAYS === 0.5,
    );

    // 1) 确定性：同参数逐位一致
    const seeds = [1, 7, 20261218];
    const days = [0, 3, 17];
    const times = [0, 0.13, 0.37, 0.5, 0.75, 0.99];
    const weathers = [undefined, 0, 0.6, 1];
    let samples = 0;
    for (const seed of seeds) {
      for (const day of days) {
        for (const t of times) {
          for (const w of weathers) {
            const a = tideAt(seed, day, t, w);
            const b = tideAt(seed, day, t, w);
            ok(`tideAt(${seed},${day},${t},${w}) 确定性`, JSON.stringify(a) === JSON.stringify(b));
            ok('潮位归一化落在 [-1,1]', a.level >= -1 && a.level <= 1, `${a.level}`);
            // 2) 视觉位移包络：[-0.12, +0.5]，绝不允许越过方块顶面
            ok(
              'visualOffset 夹在 [-0.12,0.5]',
              a.visualOffset >= -0.12 - 1e-9 && a.visualOffset <= 0.5 + 1e-9,
              `${a.visualOffset}`,
            );
            ok('phase 为四态之一', ['rising', 'falling', 'high', 'low'].includes(a.phase), a.phase);
            samples++;
          }
        }
      }
    }
    ok('采样点数量正常', samples === seeds.length * days.length * times.length * weathers.length, `${samples}`);

    // 3) 半日周期：周期 0.5 天，dayTime+0.5 回到同一潮位相位（大潮包络只缓慢漂移）
    let totalDiff = 0;
    let periodSamples = 0;
    for (const seed of [1, 2026]) {
      for (const day of [0, 5]) {
        for (let i = 0; i < 16; i++) {
          const t = i / 16;
          totalDiff += Math.abs(tideAt(seed, day, t).level - tideAt(seed, day, t + 0.5).level);
          periodSamples++;
        }
      }
    }
    const avgDiff = totalDiff / periodSamples;
    ok('半日潮周期：dayTime+0.5 潮位回到同一相位', avgDiff < 0.2, `平均偏差 ${avgDiff.toFixed(4)}`);

    // 4) phase 四态都能在一个完整周期内取到
    const phases = new Set<TidePhase>();
    for (let i = 0; i < 400; i++) phases.add(tideAt(20261218, 0, i / 400).phase);
    ok(
      'phase 命中 rising / falling / high / low 四态',
      (['rising', 'falling', 'high', 'low'] as TidePhase[]).every((p) => phases.has(p)),
      [...phases].join(','),
    );

    // 5) 不依赖系统时间：隔一小段时间用同参数调用，结果必须逐位一致
    const before = tideAt(20261218, 3, 0.42, 0.5);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = tideAt(20261218, 3, 0.42, 0.5);
    ok('结果不读系统时间（间隔后仍逐位一致）', JSON.stringify(before) === JSON.stringify(after));

    console.log(`潮汐纯逻辑：${passed} 项断言通过`);
  }, 30000);
});
