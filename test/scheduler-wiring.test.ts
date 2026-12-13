/**
 * 调度接线静态回归：`main.ts` 的 gameplay 系统闭包里，实体推进只能有一份。
 *
 * 背景（1.6.7 集成事故）：`mode === 'playing'` 分支内先写了一份
 * `aiService.update` / `entities.update` / 篮球拾取 / `maintainPopulation`，
 * 紧接着 policy 门控块里又写了一遍 —— 宿主侧每帧实体 AI 与物理推进两次，
 * 移动速度、攻击冷却全部翻倍，而单测与冒烟都看不出来（画面正常，只是快）。
 *
 * 这类「同一系统被接两次」的问题只能靠结构断言兜住：直接读源码，钉住调用次数。
 * 调度项的阶段 / 优先级注册集中在 `src/bootstrap/frame.ts`，因此同时钉住「只注册一次」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'vitest';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const mainSrc = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const frameSrc = fs.readFileSync(path.join(root, 'src/bootstrap/frame.ts'), 'utf8');

/** 截出 main.ts 里 `gameplay` 系统闭包（到下一个系统闭包 `wind:` 为止） */
const gameplayBlock = (() => {
  const start = mainSrc.indexOf('gameplay: (dt');
  if (start < 0) return '';
  const end = mainSrc.indexOf('wind: (dt', start);
  if (end < 0) return '';
  return mainSrc.slice(start, end);
})();

describe('scheduler-wiring', () => {
  it('gameplay 调度项里每个系统只接一次', async () => {
    const assert = await import('node:assert');
    const count = (re) => (gameplayBlock.match(re) ?? []).length;

    assert.ok(gameplayBlock.length > 0, 'main.ts 必须存在 gameplay 系统闭包');
    assert.equal(
      (frameSrc.match(/name: 'gameplay'/g) ?? []).length,
      1,
      'frame.ts 必须且只能注册一次 name: gameplay 的调度项',
    );

    const aiCalls = count(/aiService\.update\(/g);
    const entityCalls = count(/entities\.update\(/g);
    const populationCalls = count(/maintainPopulation\(/g);

    assert.equal(
      aiCalls,
      1,
      `gameplay 里 aiService.update 应只出现 1 次，实际 ${aiCalls} 次（重复接线会让 AI 每帧跑两遍）`,
    );
    assert.equal(
      entityCalls,
      2,
      `gameplay 里 entities.update 应只出现 2 次（playing + title 各一），实际 ${entityCalls} 次`,
    );
    assert.equal(
      populationCalls,
      1,
      `gameplay 里 maintainPopulation 应只出现 1 次，实际 ${populationCalls} 次（重复接线会让刷怪速率翻倍）`,
    );
    // 蓄力条同步必须留在 playing 分支里（曾被「删重复块」连带误删过一次的风险点）
    assert.ok(
      gameplayBlock.includes('hud.setAttackCharge('),
      'gameplay 里必须保留 hud.setAttackCharge（攻击蓄力条每帧同步）',
    );
    console.log(
      `PASS  gameplay 接线唯一性 — ai=${aiCalls} entities=${entityCalls} population=${populationCalls} charge=1`,
    );
  });
});
