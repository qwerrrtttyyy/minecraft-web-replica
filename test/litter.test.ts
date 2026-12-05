/**
 * 迁移自 test/litter-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('litter', () => {
  it('全部断言', async () => {
    /**
     * 凋落物循环回归（v1.6.0-beta.4）。
     * 运行：node test/litter-check.cjs（需先 npm run test:snapshot）
     *
     * 只测 src/world/litter.ts 的纯函数：沉积合并 / 上限、按拍分解、回田回调、
     * 单格推进与不可变性。不依赖 World，也不触发植物随机刻。
     */
    const assert = await import('node:assert');
    const {
      LITTER_DECAY_TICKS,
      LITTER_NUTRIENT_PER_UNIT,
      LITTER_MAX_AMOUNT,
      emptyLitter,
      addLitter,
      tickLitter,
      tickLitterAt,
      cycleLitterAt,
      litterCount,
      litterAmountAt,
    } = await import('../src/world/litter');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('\n[1] 沉积、合并与上限');
    {
      const empty = emptyLitter();
      ok('空田计数为 0', litterCount(empty) === 0);
      let field = addLitter(empty, 5, 20, 5, 'thistle');
      ok('一次沉积产生一堆', litterCount(field) === 1 && litterAmountAt(field, 5, 20, 5) === 1);
      ok('原字段未被修改（纯函数）', litterCount(empty) === 0);
      field = addLitter(field, 5, 20, 5, 'thistle', 3);
      ok(
        '同格同来源合并且年龄不重置',
        litterCount(field) === 1 && litterAmountAt(field, 5, 20, 5) === 4 && field.deposits[0].age === 0,
      );
      field = addLitter(field, 5, 20, 5, 'thistle', 100);
      ok('堆积上限截断', litterAmountAt(field, 5, 20, 5) === LITTER_MAX_AMOUNT);
      field = addLitter(field, 5, 20, 5, 'mint_herb');
      ok('不同来源独立堆积', litterCount(field) === 2 && litterAmountAt(field, 5, 20, 5) === LITTER_MAX_AMOUNT + 1);
      const zero = addLitter(emptyLitter(), 0, 0, 0, 'x', 0);
      ok('非正数量不沉积', litterCount(zero) === 0);
    }

    log('\n[2] 分解、回田与定向推进');
    {
      const source = addLitter(emptyLitter(), 1, 2, 3, 'mint_herb', 2);
      let result = tickLitter(source, LITTER_DECAY_TICKS - 1);
      ok('未到阈值不分解', result.ripened.length === 0 && result.field.deposits[0].age === LITTER_DECAY_TICKS - 1);
      result = tickLitter(result.field, 1);
      ok(
        '到期产生养分并移除堆积',
        result.ripened.length === 1 &&
          result.ripened[0].nutrient === 2 * LITTER_NUTRIENT_PER_UNIT &&
          litterCount(result.field) === 0,
      );
      ok('入参未被修改', source.deposits[0].age === 0);

      let field = addLitter(emptyLitter(), 9, 20, 9, 'thistle', 2);
      field = addLitter(field, 10, 20, 10, 'mint_herb', 3);
      const only = tickLitterAt(field, 9, 20, 9, LITTER_DECAY_TICKS);
      ok(
        'tickLitterAt 只推进指定格',
        only.ripened.length === 1 &&
          only.ripened[0].x === 9 &&
          litterCount(only.field) === 1 &&
          only.field.deposits[0].source === 'mint_herb',
      );

      const enriched = [];
      let cycled = addLitter(emptyLitter(), 3, 20, 3, 'nectar_star', 2);
      cycled = cycleLitterAt(cycled, 3, 20, 3, (n) => enriched.push(n), LITTER_DECAY_TICKS);
      ok(
        'cycleLitterAt 回调回田并清空该格',
        enriched.length === 1 && enriched[0] === 2 * LITTER_NUTRIENT_PER_UNIT && litterCount(cycled) === 0,
      );

      const noop = tickLitter(field, 0);
      ok('ticks=0 为恒等操作', noop.field === field && noop.ripened.length === 0);
    }

    log(`\nPASS 凋落物循环：${passed} 组断言全部通过\n`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
