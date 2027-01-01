/**
 * 调度接线静态回归：`bootstrap/sim.ts` 的 gameplay 调度项里，实体推进只能有一份；
 * 浏览器侧的表现接线必须完整接在 `bootstrap/frame.ts` 的 SimFx 实现里。
 *
 * 背景（1.6.7 集成事故）：`mode === 'playing'` 分支内先写了一份
 * `aiService.update` / `entities.update` / 篮球拾取 / `maintainPopulation`，
 * 紧接着 policy 门控块里又写了一遍 —— 宿主侧每帧实体 AI 与物理推进两次，
 * 移动速度、攻击冷却全部翻倍，而单测与冒烟都看不出来（画面正常，只是快）。
 *
 * P0 headless 重构后逻辑推进抽到 `sim.ts`（Node CLI 与浏览器共用），表现副作用
 * 经 SimFx 回灌；本测试改为同时钉住两侧：逻辑侧不得重复接线，表现侧不得漏接。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'vitest';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// 逻辑模拟注册在 bootstrap/sim.ts（P0 headless 重构后；装配根只做编排）
const simSrc = fs.readFileSync(path.join(root, 'src/bootstrap/sim.ts'), 'utf8');
const frameSrc = fs.readFileSync(path.join(root, 'src/bootstrap/frame.ts'), 'utf8');

/** 截出 `name: 'gameplay'` 那个 scheduler.add({...}) 项（到下一个 scheduler.add 为止） */
const gameplayBlock = (() => {
  const start = simSrc.indexOf("name: 'gameplay'");
  if (start < 0) return '';
  const end = simSrc.indexOf('scheduler.add(', start);
  // gameplay 恰好是最后一个调度项时 end < 0：此时截到文件尾是正确行为，
  // 但必须保证块内没有别的 scheduler.add —— 否则说明截取边界错了。
  const block = simSrc.slice(start, end < 0 ? undefined : end);
  if (block.includes('scheduler.add(')) return '';
  return block;
})();

describe('scheduler-wiring', () => {
  it('gameplay 调度项里每个系统只接一次', async () => {
    const assert = await import('node:assert');
    const count = (re) => (gameplayBlock.match(re) ?? []).length;

    assert.ok(gameplayBlock.length > 0, 'sim.ts 必须存在 name: gameplay 的调度项');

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
    // 蓄力条同步必须留在 playing 分支里（曾被「删重复块」连带误删过一次的风险点）；
    // 逻辑侧只发钩子，真实 HUD 写入必须出现在 frame.ts 的 SimFx 实现中。
    assert.ok(
      gameplayBlock.includes('fx.attackCharge?.('),
      'gameplay 里必须保留 fx.attackCharge（攻击蓄力条每帧同步）',
    );
    assert.ok(
      frameSrc.includes('attackCharge:') && frameSrc.includes('hud.setAttackCharge('),
      'frame.ts 的 SimFx 必须接线 attackCharge → hud.setAttackCharge（表现侧不得漏接）',
    );
    console.log(
      `PASS  gameplay 接线唯一性 — ai=${aiCalls} entities=${entityCalls} population=${populationCalls} charge=1`,
    );
  });
});
