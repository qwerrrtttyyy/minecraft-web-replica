/**
 * 「地脉苏醒」纯逻辑回归（集成版 1.6.7；分支开发期为 1.7.0-alpha.2）。
 *
 * 直吃 src TS，无 CJS 快照依赖。覆盖：
 *  - 应力轴确定性、四阶段曲线、周期边界、seed 差异；
 *  - 联动阈值：低强度只地震，火山带 / 海域达阈值才升级；
 *  - 事件边沿 / 总闸 / 强制钩子；
 *  - 灾害改写：record 口径（持久 vs 瞬时）、材料分层、分帧队列预算；
 *  - 状态派生（火山 / 波前）与「版本不快进」守卫。
 */

import { describe, it } from 'vitest';

describe('geology', () => {
  it('全部断言', async () => {
    const assert = await import('node:assert');
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { geoRoll, geoEpicenter, geoBaseIntensity, geoKindFor, geoAt, GeologySystem } = await import(
      '../src/world/geology'
    );
    const {
      classifyZone,
      faultStrength,
      quakeWrites,
      eruptionWrites,
      tsunamiWrites,
      clearTransientWrites,
      GeoWriteQueue,
      volcanoPhaseFor,
      tsunamiProgressFor,
    } = await import('../src/world/geoHazards');
    const { GEO } = await import('../src/core/tuning');

    let passed = 0;
    const ok = (name: string, cond: boolean, extra = '') => {
      assert.ok(cond, `${name}${extra ? ' — ' + extra : ''}`);
      passed++;
      console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    };

    console.log('地脉苏醒纯逻辑回归');

    const { periodDays, startOffsetDays, warningDays, activeDays, fadingDays } = GEO;
    const warnAt = (cycle: number) => cycle * periodDays + startOffsetDays + warningDays * 0.5;
    const activeAt = (cycle: number) => cycle * periodDays + startOffsetDays + warningDays + activeDays * 0.5;
    const fadeAt = (cycle: number) =>
      cycle * periodDays + startOffsetDays + warningDays + activeDays + fadingDays * 0.5;
    const calmAt = (cycle: number) =>
      cycle * periodDays + startOffsetDays + warningDays + activeDays + fadingDays + 0.5;
    const surfaceAt = () => 34;

    // 1) 确定性派生
    {
      const rollA = geoRoll(2026, 3);
      const rollB = geoRoll(2026, 3);
      ok('应力哈希确定', rollA === rollB);
      ok('应力哈希在 [0,1)', geoRoll(2026, 3) >= 0 && geoRoll(2026, 3) < 1);
      const a = geoAt(2026, warnAt(1), 12, -8, 'ocean');
      const b = geoAt(2026, warnAt(1), 12, -8, 'ocean');
      assert.deepStrictEqual(a, b);
      ok('同 seed / 天数 / focus / zone 产出完全一致', true);
      ok('负天数按 0 处理', geoAt(2026, -5).day === 0);
      ok(
        '震中相对 focus 有界',
        (() => {
          const p = geoEpicenter(2026, 3, 100, 100);
          return Math.hypot(p.x - 100, p.z - 100) <= GEO.epicenterRadius + 1;
        })(),
      );
      ok(
        '震中同参数逐次一致',
        (() => {
          const p = geoEpicenter(2026, 3, 100, 100);
          const q = geoEpicenter(2026, 3, 100, 100);
          return p.x === q.x && p.z === q.z;
        })(),
      );
      ok(
        '基础强度在 [min,1]',
        (() => {
          const v = geoBaseIntensity(2026, 1);
          return v >= GEO.minIntensity && v <= 1;
        })(),
      );
    }

    // 2) 四阶段与强度曲线
    {
      ok('开局平静', geoAt(2026, 0).phase === 'calm' && geoAt(2026, 0).intensity === 0);
      const w1 = geoAt(2026, warnAt(1));
      const w2 = geoAt(2026, warnAt(1) + warningDays * 0.3);
      ok('预警阶段强度上升', w1.phase === 'warning' && w2.intensity > w1.intensity);
      const a1 = geoAt(2026, activeAt(1));
      const a2 = geoAt(2026, activeAt(1) + activeDays * 0.2);
      ok('活跃阶段强度保持本轮基础值', a1.phase === 'active' && a1.intensity === a2.intensity);
      const f1 = geoAt(2026, fadeAt(1));
      const f2 = geoAt(2026, fadeAt(1) + fadingDays * 0.3);
      ok('消退阶段强度下降', f1.phase === 'fading' && f2.intensity < f1.intensity);
      ok('消退后回到平静', geoAt(2026, calmAt(1)).phase === 'calm' && geoAt(2026, calmAt(1)).kind === 'none');
      ok('每轮周期推进 cycle', geoAt(2026, activeAt(2)).cycle === 2);
      ok('周期边界不重叠', geoAt(2026, periodDays - 0.01).cycle === 0 && geoAt(2026, periodDays + 0.01).cycle === 1);
      let inRange = true;
      let hasWave = false;
      for (let d = 0; d <= periodDays * 8; d += 0.05) {
        const s = geoAt(2026, d);
        if (s.intensity < 0 || s.intensity > 1) inRange = false;
        if (s.phase !== 'calm') hasWave = true;
      }
      ok('全周期强度在 [0,1]', inRange);
      ok('周期内有灾害且会结束', hasWave && geoAt(2026, calmAt(3)).phase === 'calm');
      ok(
        '不同 seed 得到不同强度',
        [1, 2, 3, 4, 5].some((s) => geoAt(s, activeAt(1)).intensity !== geoAt(1, activeAt(1)).intensity),
      );
      ok(
        'untilDay 指向本轮结束日',
        Math.abs(
          geoAt(2026, activeAt(1)).untilDay - (periodDays + startOffsetDays + warningDays + activeDays + fadingDays),
        ) < 1e-9,
      );
      ok(
        '整轮 kind 稳定（不随渐变强度抖动）',
        (() => {
          const s = geoAt(2026, activeAt(1), 0, 0, 'volcano');
          const e = geoAt(2026, fadeAt(1), 0, 0, 'volcano');
          return s.kind === e.kind && s.kind === 'eruption';
        })(),
      );
    }
    ok('平静期无灾害', geoKindFor('volcano', 1, 'calm') === 'none');
    ok('陆地带只地震', geoKindFor('land', 1, 'active') === 'quake');
    ok('火山带达阈值唤醒火山', geoKindFor('volcano', 0.9, 'active') === 'eruption');
    ok('海域达阈值推海啸', geoKindFor('ocean', 0.9, 'active') === 'tsunami');
    ok('低强度不升级为火山', geoKindFor('volcano', 0.1, 'active') === 'quake');
    ok('低强度不升级为海啸', geoKindFor('ocean', 0.1, 'active') === 'quake');
    ok('volcano 映射火山带', classifyZone('volcano') === 'volcano');
    ok(
      '海洋细分群系映射海域',
      ['ocean', 'deep_ocean', 'coral_reef', 'kelp_forest', 'frozen_ocean', 'beach'].every(
        (b) => classifyZone(b) === 'ocean',
      ),
    );
    ok('普通群系映射陆地', classifyZone('forest') === 'land' && classifyZone('plains') === 'land');
    ok(
      '联动阈值高于 minIntensity（否则每轮必定升级，层次失效）',
      GEO.eruptionThreshold > GEO.minIntensity && GEO.tsunamiThreshold > GEO.minIntensity,
    );
    ok('海啸阈值高于火山阈值', GEO.tsunamiThreshold > GEO.eruptionThreshold);

    // 4) 事件边沿 / 总闸 / 强制钩子
    {
      const make = (zone: 'land' | 'volcano' | 'ocean' = 'land') => {
        const emitted: Array<{ name: string; payload: unknown }> = [];
        let day = 0;
        const sys = new GeologySystem({
          seed: 2026,
          getTime: () => ({ dayCount: day }),
          getFocus: () => ({ x: 0, z: 0 }),
          classify: () => zone,
          events: { emit: (name: string, payload: unknown) => emitted.push({ name, payload }) },
        });
        return { sys, emitted, setDay: (v: number) => (day = v) };
      };
      const { sys, emitted, setDay } = make();
      setDay(warnAt(1));
      sys.update(1);
      ok(
        '预警阶段发 geo:quake:warning',
        emitted.some((e) => e.name === 'geo:quake:warning'),
      );
      setDay(activeAt(1));
      sys.update(1);
      ok(
        '活跃阶段发 geo:quake:start',
        emitted.some((e) => e.name === 'geo:quake:start'),
      );
      setDay(calmAt(1));
      sys.update(3);
      ok(
        '平息阶段发 geo:quake:end',
        emitted.some((e) => e.name === 'geo:quake:end'),
      );
      ok(
        '轮次切换发 geo:stress',
        emitted.some((e) => e.name === 'geo:stress'),
      );
      ok(
        '地震事件载荷带天数 / 强度 / 震中 / 类型',
        emitted
          .filter((e) => e.name.startsWith('geo:quake'))
          .every((e) => {
            const p = e.payload as Record<string, unknown>;
            return (
              Number.isFinite(p.day) &&
              Number.isFinite(p.intensity) &&
              typeof p.epicenter === 'object' &&
              typeof p.kind === 'string'
            );
          }),
      );

      const ocean = make('ocean');
      ocean.setDay(warnAt(1));
      ocean.sys.update(1);
      ok(
        '海域达阈值时预警带 geo:tsunami:warning',
        ocean.emitted.some((e) => e.name === 'geo:tsunami:warning'),
      );
      ocean.setDay(activeAt(1));
      ocean.sys.update(1);
      ok(
        '海域活跃阶段带 geo:tsunami:landfall',
        ocean.emitted.some((e) => e.name === 'geo:tsunami:landfall'),
      );

      const volcano = make('volcano');
      volcano.setDay(warnAt(1));
      volcano.sys.update(1);
      ok(
        '火山带预警带 geo:eruption:start',
        volcano.emitted.some((e) => e.name === 'geo:eruption:start'),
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
      ok(
        '总闸关闭时不发预警 / 主震事件',
        off.emitted.every((e) => e.name !== 'geo:quake:warning' && e.name !== 'geo:quake:start'),
      );
    }

    // 4b) 震中锁定与读档不重放（两条最容易翻车的运行时约束）
    {
      const makeMoving = (restore = false) => {
        const emitted: Array<{ name: string; payload: unknown }> = [];
        let day = activeAt(1);
        let px = 0;
        const sys = new GeologySystem({
          seed: 2026,
          getTime: () => ({ dayCount: day }),
          getFocus: () => ({ x: px, z: 0 }),
          classify: () => 'land',
          restoreFromSave: restore,
          events: { emit: (name: string, payload: unknown) => emitted.push({ name, payload }) },
        });
        return { sys, emitted, move: (x: number) => (px = x), setDay: (v: number) => (day = v) };
      };

      const moving = makeMoving();
      moving.sys.update(1);
      const locked = { ...moving.sys.current.epicenter };
      const lockedKind = moving.sys.current.kind;
      for (let x = 1; x <= 120; x += 6) {
        moving.move(x);
        moving.sys.update(0.5);
      }
      ok(
        '玩家移动 120 格震中不漂移',
        moving.sys.current.epicenter.x === locked.x && moving.sys.current.epicenter.z === locked.z,
      );
      ok('震中锁定后整轮 kind 稳定', moving.sys.current.kind === lockedKind);
      ok('系统暴露只读锁定震中', moving.sys.epicenter.x === locked.x);

      const restored = makeMoving(true);
      restored.sys.update(1);
      ok(
        '读档首帧只对齐阶段，不发 geo:quake:start',
        restored.sys.current.phase === 'active' &&
          restored.emitted.every((e) => e.name !== 'geo:quake:start' && e.name !== 'geo:quake:warning'),
      );
      ok('读档首帧对齐 kind（后续 end 事件不会丢类型）', restored.sys.current.kind === 'quake');
      restored.setDay(calmAt(1));
      restored.sys.update(1);
      ok(
        '读档后阶段推进仍正常发 end 事件',
        restored.emitted.some((e) => e.name === 'geo:quake:end'),
      );

      const { geoAtEpicenter } = await import('../src/world/geology');
      const ep = geoEpicenter(2026, 1, 40, -20);
      assert.deepStrictEqual(
        geoAtEpicenter(2026, activeAt(1), ep, 'ocean'),
        geoAt(2026, activeAt(1), 40, -20, 'ocean'),
      );
      ok('geoAtEpicenter 与 geoAt 在同源震中下逐位等价', true);
    }

    // 5) 断层强度场（独立低频噪声，不碰群系谓词）
    {
      ok(
        '断层强度在 [0,1)',
        (() => {
          for (let x = -40; x <= 40; x += 7) {
            for (let z = -40; z <= 40; z += 7) {
              const v = faultStrength(2026, x, z);
              if (v < 0 || v >= 1) return false;
            }
          }
          return true;
        })(),
      );
      const faultA = faultStrength(2026, 13, -7);
      const faultB = faultStrength(2026, 13, -7);
      ok('断层强度确定', faultA === faultB);
      ok(
        '断层场空间连续（相邻格差值 < 0.2）',
        (() => {
          for (let x = -20; x <= 20; x += 3) {
            if (Math.abs(faultStrength(2026, x, 5) - faultStrength(2026, x + 1, 5)) >= 0.2) return false;
          }
          return true;
        })(),
      );
    }

    // 6) 灾害改写与 record 口径
    {
      // 断层场是低频噪声，个别 seed / 震中可能整条线都不开裂；换候选取一个有效样本
      let quakeSeed = 2026;
      let quakeCenter = { x: 0, z: 0 };
      let q = quakeWrites(quakeSeed, quakeCenter, 0.9, surfaceAt);
      for (let s = 1; q.length === 0 && s < 24; s++) {
        quakeSeed = 2026 + s * 17;
        quakeCenter = { x: s * 3, z: -s * 2 };
        q = quakeWrites(quakeSeed, quakeCenter, 0.9, surfaceAt);
      }
      ok('地震产出有限条目', q.length > 0 && q.length <= GEO.maxWritesPerEvent, `${q.length}`);
      ok(
        '地震破坏全部持久（record=true）',
        q.every((w) => w.record === true),
      );
      ok(
        '地震含裂缝 air',
        q.some((w) => w.material === 'air'),
      );
      ok(
        '地震坐标确定性',
        (() => {
          const a = quakeWrites(quakeSeed, quakeCenter, 0.9, surfaceAt);
          assert.deepStrictEqual(a, q);
          return true;
        })(),
      );

      const e = eruptionWrites(2026, { x: 0, z: 0 }, 0.9, surfaceAt);
      ok('火山产出有限条目', e.length > 0 && e.length <= GEO.maxWritesPerEvent, `${e.length}`);
      ok(
        '火山改写全部持久',
        e.every((w) => w.record === true),
      );
      ok(
        '火山复用既有火山方块且按半径分层',
        e.every((w) => ['magma_crust', 'volcanic_rock', 'black_sand'].includes(w.material)) &&
          e.some((w) => w.material === 'magma_crust') &&
          e.some((w) => w.material === 'black_sand'),
      );

      const t = tsunamiWrites(2026, { x: 0, z: 0 }, 1, 0.9, surfaceAt);
      ok('海啸波前与冲刷都有条目', t.persistent.length > 0 && t.transient.length > 0);
      ok(
        '波前水面瞬时（record=false）且不进存档',
        t.transient.every((w) => w.record === false && w.material === 'water'),
      );
      ok(
        '冲刷沉积持久（record=true）',
        t.persistent.every((w) => w.record === true),
      );
      const cleared = clearTransientWrites(t.transient);
      ok(
        '消退条目与波前一一对位写回 air',
        cleared.length === t.transient.length &&
          cleared.every((w, i) => {
            const src = t.transient[i];
            return (
              src !== undefined &&
              w.x === src.x &&
              w.y === src.y &&
              w.z === src.z &&
              w.material === 'air' &&
              w.record === false
            );
          }),
      );
      ok(
        '状态可推导 ≠ 结果可重放：瞬时条目不进 edits',
        [...t.transient, ...cleared].every((w) => w.record === false),
      );
      // 高地守卫：高于「海平面 + 波高」的陆地不该出现悬空水块
      const highGround = tsunamiWrites(2026, { x: 0, z: 0 }, 1, 1, () => 60);
      ok('高地不产生波前水块', highGround.transient.length === 0 && highGround.persistent.length === 0);
      const lowGround = tsunamiWrites(2026, { x: 0, z: 0 }, 1, 1, () => 29);
      ok(
        '低地波前贴合地表而非固定在海平面',
        lowGround.transient.length > 0 && lowGround.transient.every((w) => w.y > 29 && w.y < 40),
      );
    }

    // 7) 分帧写入队列
    {
      const queue = new GeoWriteQueue();
      const writes = quakeWrites(2026, { x: 0, z: 0 }, 1, surfaceAt);
      queue.enqueue(writes);
      ok('入队后长度正确', queue.length === writes.length);
      const consumed: number[] = [];
      const first = queue.step(GEO.writesPerFrame, () => consumed.push(1));
      ok('每帧不超过预算', first <= GEO.writesPerFrame && first === consumed.length);
      ok('剩余条目顺延而非丢弃', queue.length === writes.length - first);
      let guard = 0;
      while (queue.length > 0 && guard++ < 100) queue.step(GEO.writesPerFrame, () => consumed.push(1));
      ok('分帧可排空全部条目', queue.length === 0 && consumed.length === writes.length);
      ok(
        '零预算不消费',
        (() => {
          const q2 = new GeoWriteQueue();
          q2.enqueue(writes);
          return q2.step(0, () => {}) === 0 && q2.length === writes.length;
        })(),
      );
      ok(
        'clear 清空队列',
        (() => {
          const q3 = new GeoWriteQueue();
          q3.enqueue(writes);
          q3.clear();
          return q3.length === 0 && q3.peek().length === 0;
        })(),
      );
    }

    // 8) 状态派生
    {
      const calm = geoAt(2026, 0, 0, 0, 'volcano');
      const warn = geoAt(2026, warnAt(1), 0, 0, 'volcano');
      const active = geoAt(2026, activeAt(1), 0, 0, 'volcano');
      const fade = geoAt(2026, fadeAt(1), 0, 0, 'volcano');
      ok('平静期火山休眠', volcanoPhaseFor(calm) === 'dormant');
      ok('预警期火山苏醒', volcanoPhaseFor(warn) === 'stirring');
      ok('活跃期火山喷发', volcanoPhaseFor(active) === 'eruption');
      ok('消退期火山冷却', volcanoPhaseFor(fade) === 'cooling');
      ok('非火山轮次波前进度为 0', tsunamiProgressFor(active) === 0);
      const tw = geoAt(2026, warnAt(1), 0, 0, 'ocean');
      const ta = geoAt(2026, activeAt(1), 0, 0, 'ocean');
      ok('海啸波前随阶段推进', tsunamiProgressFor(tw) < tsunamiProgressFor(ta));
      ok('波前进度在 [0,1]', tsunamiProgressFor(ta) >= 0 && tsunamiProgressFor(ta) <= 1);
    }

    // 9) 版本不快进守卫：RELEASE 不动，VERSION 只在同一 X.Y.Z 轨道内推进预发布序号
    {
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
      const verSrc = readFileSync(path.join(root, 'src/core/version.ts'), 'utf8');
      const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
      const version = verSrc.match(/export const VERSION\s*=\s*'([^']+)'/)?.[1] ?? '';
      const release = verSrc.match(/export const RELEASE\s*=\s*'([^']+)'/)?.[1] ?? '';
      const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
      ok('RELEASE 正式里程碑保持 v1', release === 'v1');
      ok('VERSION 与 package.json 一致', version === pkg.version);
      ok('VERSION 仍在 1.6.x 迭代轨道（未快进到下一 minor）', version.startsWith('1.6.'));
      ok('VERSION 为合法的迭代 / 预发布版', /^1\.6\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version));
      ok('CHANGELOG 已记录当前版本', changelog.includes(`[${version}]`));
    }

    console.log(`\nPASS 地脉苏醒纯逻辑回归：${passed} 组断言全部通过`);
  }, 120000);
});
