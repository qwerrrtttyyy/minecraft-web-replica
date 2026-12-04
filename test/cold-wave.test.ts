/**
 * 迁移自 test/cold-wave-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('cold-wave', () => {
  it('全部断言', async () => {
    /**
     * 极寒寒潮纯逻辑回归（需先 npm run test:snapshot）。
     *
     * 覆盖：seed + 天数确定性派生、四阶段边界与强度曲线、周期推进、
     * ColdWaveSystem 事件边沿 / 总闸 / 强制钩子，以及 wave 参数对寒冷惩罚、
     * 冻伤节拍的单调影响与旧默认参数的逐值兼容。
     */
    const assert = await import('node:assert');
    const { coldWaveRoll, coldWaveAt, ColdWaveSystem } = await import('../src/world/coldWave');
    const { COLD, COLD_WAVE } = await import('../src/core/tuning');
    const { environmentPenalty, freezeDue } = await import('../src/world/cold');

    let passed = 0;
    const ok = (name, cond, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    console.log('极寒寒潮纯逻辑回归');

    const { periodDays, startOffsetDays, warningDays, activeDays, fadingDays } = COLD_WAVE;
    const warnAt = (cycle) => cycle * periodDays + startOffsetDays + warningDays * 0.5;
    const activeAt = (cycle) => cycle * periodDays + startOffsetDays + warningDays + activeDays * 0.5;
    const fadeAt = (cycle) => cycle * periodDays + startOffsetDays + warningDays + activeDays + fadingDays * 0.5;
    const calmAt = (cycle) => cycle * periodDays + startOffsetDays + warningDays + activeDays + fadingDays + 0.5;

    // 1) 确定性派生
    {
      const rollA = coldWaveRoll(2026, 3);
      const rollB = coldWaveRoll(2026, 3);
      ok('寒潮哈希确定', rollA === rollB);
      ok('寒潮哈希在 [0,1)', coldWaveRoll(2026, 3) >= 0 && coldWaveRoll(2026, 3) < 1);
      const a = coldWaveAt(2026, warnAt(1));
      const b = coldWaveAt(2026, warnAt(1));
      assert.deepStrictEqual(a, b);
      ok('同 seed/天数产出完全一致', true);
      ok('负天数按 0 处理', coldWaveAt(2026, -5).day === 0);
    }

    // 2) 四阶段与强度曲线
    {
      ok('开局处于平静（留喘息时间）', coldWaveAt(2026, 0).phase === 'calm' && coldWaveAt(2026, 0).intensity === 0);
      ok('起点的平静阶段强度为 0', coldWaveAt(2026, startOffsetDays - 0.01).intensity === 0);
      const w1 = coldWaveAt(2026, warnAt(1));
      const w2 = coldWaveAt(2026, warnAt(1) + warningDays * 0.3);
      ok(
        '预警阶段强度上升',
        w1.phase === 'warning' && w2.intensity > w1.intensity,
        `${w1.intensity} → ${w2.intensity}`,
      );
      const a1 = coldWaveAt(2026, activeAt(1));
      const a2 = coldWaveAt(2026, activeAt(1) + activeDays * 0.2);
      ok('极寒阶段强度保持本轮基础值', a1.phase === 'active' && a1.intensity === a2.intensity);
      ok('基础强度不低于下限', a1.intensity >= COLD_WAVE.minIntensity && a1.intensity <= 1, `${a1.intensity}`);
      const f1 = coldWaveAt(2026, fadeAt(1));
      const f2 = coldWaveAt(2026, fadeAt(1) + fadingDays * 0.3);
      ok('消退阶段强度下降', f1.phase === 'fading' && f2.intensity < f1.intensity, `${f1.intensity} → ${f2.intensity}`);
      ok(
        '消退结束后回到平静',
        coldWaveAt(2026, calmAt(1)).phase === 'calm' && coldWaveAt(2026, calmAt(1)).intensity === 0,
      );
    }

    // 3) 周期推进 / 边界 / seed 差异
    {
      ok('每轮周期推进 cycle', coldWaveAt(2026, activeAt(2)).cycle === 2);
      ok(
        '周期边界不重叠',
        coldWaveAt(2026, periodDays - 0.01).cycle === 0 && coldWaveAt(2026, periodDays + 0.01).cycle === 1,
      );
      let inRange = true;
      let hasWave = false;
      for (let d = 0; d <= periodDays * 8; d += 0.05) {
        const snap = coldWaveAt(2026, d);
        if (snap.intensity < 0 || snap.intensity > 1) inRange = false;
        if (snap.phase !== 'calm') hasWave = true;
      }
      ok('全周期强度始终在 [0,1]', inRange);
      ok('周期内有寒潮且会结束', hasWave && coldWaveAt(2026, calmAt(3)).phase === 'calm');
      const seedsDiffer = [1, 2, 3, 4, 5].some(
        (s) => coldWaveAt(s, activeAt(1)).intensity !== coldWaveAt(1, activeAt(1)).intensity,
      );
      ok('不同 seed 得到不同强度', seedsDiffer);
      ok(
        'untilDay 指向本轮结束日',
        Math.abs(
          coldWaveAt(2026, activeAt(1)).untilDay -
            (periodDays + startOffsetDays + warningDays + activeDays + fadingDays),
        ) < 1e-9,
      );
    }

    // 4) 事件边沿 / 总闸 / 强制钩子
    {
      const make = () => {
        const emitted = [];
        let day = 0;
        const sys = new ColdWaveSystem({
          seed: 2026,
          getTime: () => ({ dayCount: day }),
          events: { emit: (name, payload) => emitted.push({ name, payload }) },
        });
        return { sys, emitted, setDay: (v) => (day = v) };
      };
      const { sys, emitted, setDay } = make();
      setDay(warnAt(1));
      sys.update(1);
      ok(
        '预警阶段发 cold:wave:warning',
        emitted.some((e) => e.name === 'cold:wave:warning'),
      );
      setDay(activeAt(1));
      sys.update(1);
      ok(
        '来袭阶段发 cold:wave:start',
        emitted.some((e) => e.name === 'cold:wave:start'),
      );
      setDay(calmAt(1));
      sys.update(3);
      ok(
        '结束阶段发 cold:wave:end',
        emitted.some((e) => e.name === 'cold:wave:end'),
      );
      ok(
        '事件载荷带天数与强度',
        emitted.every((e) => Number.isFinite(e.payload.day) && Number.isFinite(e.payload.intensity)),
      );

      const forced = make();
      forced.sys.forced = 'active';
      forced.sys.update(2);
      ok('强制钩子覆盖阶段并给出强度', forced.sys.current.phase === 'active' && forced.sys.current.intensity > 0);

      const off = make();
      off.sys.enabled = false;
      off.setDay(activeAt(1));
      off.sys.update(2);
      off.sys.update(2);
      ok('总闸关闭后平滑回平静', off.sys.current.phase === 'calm' && off.sys.current.intensity < 0.01);
      ok('总闸关闭时不发寒潮事件', off.emitted.length === 0 || off.emitted.every((e) => e.name === 'cold:wave:end'));
    }

    // 5) wave 对寒冷惩罚 / 冻伤节拍的单调影响与旧参数兼容
    {
      const base = environmentPenalty('rain', 'spring', 0.8, false);
      ok('旧调用逐值不变（无 wave 参数）', base === COLD.rainPenalty);
      const boosted = environmentPenalty('rain', 'spring', 0.8, false, true, 1);
      ok('极寒期惩罚叠加', Math.abs(boosted - (COLD.rainPenalty + COLD_WAVE.penalty)) < 1e-9, `${boosted}`);
      const sheltered = environmentPenalty('rain', 'spring', 0.8, true, true, 1);
      ok('极寒惩罚同样受遮蔽衰减', Math.abs(sheltered - boosted * COLD.shelterMultiplier) < 1e-9);
      ok('总闸关闭后即使有 wave 也无惩罚', environmentPenalty('rain', 'spring', 0.8, false, false, 1) === 0);
      ok('默认 freezeDue 行为不变', freezeDue(10, COLD.damageInterval, base));
      const interval = COLD.damageInterval / COLD_WAVE.damageRateBoost;
      ok('极寒期冻伤间隔缩短', freezeDue(10, interval + 0.01, base, 1) && !freezeDue(10, interval - 0.01, base, 1));
      ok('wave=0 时冻伤节拍与原版一致', freezeDue(10, COLD.damageInterval - 0.01, base, 0) === false);
    }

    console.log(`\nPASS 极寒寒潮纯逻辑回归：${passed} 组断言全部通过`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
