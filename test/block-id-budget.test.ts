/**
 * 迁移自 test/block-id-budget-check.cjs（#54）：断言语义不变，直吃 src TS，无 CJS 快照依赖。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
void __dirname;

describe('block-id-budget', () => {
  it('全部断言', async () => {
    /**
     * 方块 id 预算守卫（评估报告 P2「方块 id 有 255 的硬上限」）。
     * 运行：node test/block-id-budget-check.cjs（需先 npm run test:snapshot）
     *
     * 目的不是「现在就撞上限」，而是让下一次内容扩张在 PR 阶段就看到预算：
     * - 内置 1..200 已用 172 个（含保留洞），插件植物占用 159~164 / 181~188 / 190~197；
     * - 201..239 预留给后续内置方块，240..255 为紧急预留；
     * - 任何新增 id 必须先改这里的账本，避免「悄悄把 255 用完」。
     */
    const assert = await import('node:assert');
    const { MAX_BLOCK_ID, ID_PLANNING_CEILING } = await import('../src/core/types');
    const { BlockRegistry, registerBuiltinBlocks } = await import('../src/world/blocks');
    const { EXPANSION_PLANTS } = await import('../src/plugins/builtin/botanyContent');

    const log = (...a) => console.log(...a);
    let passed = 0;
    function ok(name, cond, extra = '') {
      assert.ok(cond, `${name} ${extra}`);
      passed++;
      log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`);
    }

    log('方块 id 预算守卫');

    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    const builtin = reg.all();
    const builtinMax = Math.max(...builtin.map((d) => d.id));
    ok('16 位上限常量正确（MAX_BLOCK_ID=65535）', MAX_BLOCK_ID === 65535, `${MAX_BLOCK_ID}`);
    ok('规划软上限预留 2048~65535', ID_PLANNING_CEILING === 2047, `${ID_PLANNING_CEILING}`);
    ok('内置方块总数为 172', builtin.length === 172, `${builtin.length}`);
    ok('内置最大 id 为 200（蓝冰）', builtinMax === 200, `${builtinMax}`);
    ok('内置 id 全部 ≤ 规划软上限 2047', builtinMax <= ID_PLANNING_CEILING, `${builtinMax}`);

    const ids = EXPANSION_PLANTS.map((p) => p.id);
    ok('插件植物 22 种', EXPANSION_PLANTS.length === 22, `${EXPANSION_PLANTS.length}`);
    ok('插件植物 id 唯一', new Set(ids).size === ids.length, ids.join(','));
    ok(
      '插件植物 id 全部 ≤ MAX_BLOCK_ID(65535)',
      ids.every((id) => id <= MAX_BLOCK_ID),
      `${Math.max(...ids)}`,
    );
    ok(
      '插件植物占用 159~164 / 181~188 / 190~197 三段',
      ids.every((id) => (id >= 159 && id <= 164) || (id >= 181 && id <= 197)),
      ids.join(','),
    );
    ok('190~197 为「愿春风永续」新花卉预留', ids.filter((id) => id >= 190 && id <= 197).length === 8);
    ok(
      `规划预算：201~${ID_PLANNING_CEILING} 共 ${ID_PLANNING_CEILING - 200} 个 id（16 位后不再受 255 硬约束）`,
      ID_PLANNING_CEILING - 200 > 55,
      `${ID_PLANNING_CEILING - 200}`,
    );
    ok(
      '内置 + 插件合并后无重复 id',
      (() => {
        const all = new Set([...builtin.map((d) => d.id), ...ids]);
        return all.size === builtin.length + ids.length;
      })(),
    );

    // 16 位迁移的核心回归：注册一个 id>255 的方块必须成功且不被截断
    ok(
      '可注册 id>255 的方块（旧 Uint8Array 会静默截断）',
      (() => {
        const r = new BlockRegistry();
        r.register({
          id: 300,
          name: 'test_high_id',
          label: '高位方块',
          shape: 'cube',
          solid: true,
          opaque: true,
          liquid: false,
          transparentPass: false,
          lightEmission: 0,
          hardness: 1,
          sound: 'stone',
          tiles: { top: '', bottom: '', side: '' },
          drops: [],
        } as never);
        return r.get(300)?.id === 300 && r.get(300)?.name === 'test_high_id';
      })(),
    );

    log(`\n全部通过：${passed} 项`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
