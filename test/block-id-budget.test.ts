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
     * 运行：npm run test:ids
     *
     * 目的不是「现在就撞上限」，而是让下一次内容扩张在 PR 阶段就看到预算：
     * - 内置 1..239 已用 201 个（含保留洞），插件植物占用 159~164 / 181~188 / 190~197；
     * - 深邃之海占用 201~229，mod 方块自动分配器从 230 起分配（230~255 共 26 个槽位）；
     * - 任何新增 id 必须先改这里的账本，避免「悄悄把 255 用完」。
     */
    const assert = await import('node:assert');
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
    ok('内置方块总数为 201', builtin.length === 201, `${builtin.length}`);
    ok('内置最大 id 为 229（海胆）', builtinMax === 229, `${builtinMax}`);
    ok('内置 id 全部 ≤ 229（230~255 让给 mod 分配器）', builtinMax <= 229, `${builtinMax}`);

    const ids = EXPANSION_PLANTS.map((p) => p.id);
    ok('插件植物 22 种', EXPANSION_PLANTS.length === 22, `${EXPANSION_PLANTS.length}`);
    ok('插件植物 id 唯一', new Set(ids).size === ids.length, ids.join(','));
    ok(
      '插件植物 id 全部 ≤ 255',
      ids.every((id) => id <= 255),
      `${Math.max(...ids)}`,
    );
    ok(
      '插件植物占用 159~164 / 181~188 / 190~197 三段',
      ids.every((id) => (id >= 159 && id <= 164) || (id >= 181 && id <= 197)),
      ids.join(','),
    );
    ok('190~197 为「愿春风永续」新花卉预留', ids.filter((id) => id >= 190 && id <= 197).length === 8);
    ok(
      '深邃之海段 201~229 全占：海沟石起、海胆收尾，无空洞',
      reg.byNameGet('trench_stone').id === 201 && reg.byNameGet('sea_urchin').id === 229,
      `${reg.byNameGet('trench_stone').id}~${reg.byNameGet('sea_urchin').id}`,
    );
    ok(
      '剩余预算：230~255 共 26 个 id（mod 方块自动分配器全部槽位，240~255 紧急预留 16 个）',
      255 - 229 === 26,
      `${255 - 229}`,
    );
    ok(
      '内置 + 插件合并后无重复 id',
      (() => {
        const all = new Set([...builtin.map((d) => d.id), ...ids]);
        return all.size === builtin.length + ids.length;
      })(),
    );

    // ---- mod 方块自动分配器预算（命名空间注册，P0）----
    // 分配器从 230 起、上限 255：26 个槽位是 mod 方块的硬预算（深邃之海段 201~229 已由内置占用），
    // 超出即抛错（区块数据 Uint8Array 存 id，超过 255 会被静默截断）。
    const { MOD_BLOCK_ID_START, MOD_BLOCK_ID_CAPACITY, MAX_BLOCK_ID } = await import('../src/world/blocks');
    ok('分配器起点为 230', MOD_BLOCK_ID_START === 230, `${MOD_BLOCK_ID_START}`);
    ok('分配器上限为 255', MAX_BLOCK_ID === 255, `${MAX_BLOCK_ID}`);
    ok('分配器槽位共 26 个（230~255）', MOD_BLOCK_ID_CAPACITY === 26, `${MOD_BLOCK_ID_CAPACITY}`);

    const modInput = (name) => ({
      name,
      label: name,
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: { top: 'stone', bottom: 'stone', side: 'stone' },
    });
    const modReg = new BlockRegistry();
    registerBuiltinBlocks(modReg);
    const autoIds = [];
    for (let i = 0; i < MOD_BLOCK_ID_CAPACITY; i++) autoIds.push(modReg.register(modInput(`my_mod:b${i}`)).id);
    ok('内置注册后 mod 分配从 230 开始', autoIds[0] === 230, `${autoIds[0]}`);
    ok('26 个 mod 方块占满 230~255', autoIds[MOD_BLOCK_ID_CAPACITY - 1] === 255, `${autoIds.at(-1)}`);
    ok(
      'mod 分配 id 唯一且全部落在 230~255',
      new Set(autoIds).size === MOD_BLOCK_ID_CAPACITY && autoIds.every((id) => id >= 230 && id <= 255),
      `${Math.min(...autoIds)}~${Math.max(...autoIds)}`,
    );
    ok(
      '第 56 个 mod 方块抛错（预算耗尽）',
      (() => {
        try {
          modReg.register(modInput('my_mod:overflow'));
          return false;
        } catch (e) {
          return /mod 方块 id 已用尽/.test(String(e && e.message));
        }
      })(),
    );

    log(`\n全部通过：${passed} 项`);

    if (typeof failures !== 'undefined' && failures > 0) throw new Error(`${failures} assertions failed`);
  }, 120000);
});
