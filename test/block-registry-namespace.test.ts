/**
 * 方块注册表：命名空间解析 + mod 方块 id 自动分配。
 *
 * 背景：存档 v3 的 edits 走 palette 存方块名，数字 id 可跨版本重排；因此 mod 方块
 * 不再硬编码 id，改由注册表从 295 起按注册调用顺序分配。同一构建内顺序稳定，
 * 多人联机的 `id|0x10000` 位打包（id 占低 16 位）才不会两端错位。
 */

import { describe, expect, it } from 'vitest';
import {
  type BlockInput,
  BlockRegistry,
  MAX_BLOCK_ID,
  MOD_BLOCK_ID_CAPACITY,
  MOD_BLOCK_ID_START,
  registerBuiltinBlocks,
} from '../src/world/blocks';

/** 最小合法方块入参（注册表不校验纹理，tile 校验在 CraftAPI 门面） */
function modBlock(name: string, extra: Partial<BlockInput> = {}): BlockInput {
  return {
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
    ...extra,
  };
}

/** 带内置方块的注册表（真实启动顺序：先内置，后 mod） */
function builtinRegistry(): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  return reg;
}

/**
 * 纯分配语义测试用：热带风光占满 230~255、荒芜的大陆占 256~280、沙漠与绿洲占 281~290、草原生态占 291~294、
 * 山地段 295~306、床 349（农夫乐事 333~348 之后）、绘画台 358、村民职业与工作站 359~364、动态海洋 365~376、箱子 377、附魔台与铁砧 378~379、薄雪层家族 380~387、灌木丛与草丛 388~394 后，mod 分配器起点后移到 395；
 * 分配器自身的顺序 / 上限 / 确定性语义改在「无内置」的注册表上验证（空表 395~65535 全空闲）。
 */
function emptyRegistry(): BlockRegistry {
  return new BlockRegistry();
}

describe('block-registry-namespace', () => {
  it('a. mod 方块不传 id：从 MOD_BLOCK_ID_START 起按注册顺序递增', () => {
    const reg = emptyRegistry();
    const first = reg.register(modBlock('my_mod:ruby_block'));
    const second = reg.register(modBlock('my_mod:sapphire_block'));
    const third = reg.register(modBlock('other_mod:tin_block'));

    expect(MOD_BLOCK_ID_START).toBe(395);
    expect(first.id).toBe(MOD_BLOCK_ID_START);
    expect(second.id).toBe(MOD_BLOCK_ID_START + 1);
    expect(third.id).toBe(MOD_BLOCK_ID_START + 2);
    // 名字（含命名空间）即唯一键，byNameGet 精确匹配
    expect(reg.byNameGet('my_mod:ruby_block')).toBe(first);
    expect(reg.get(MOD_BLOCK_ID_START)).toBe(first);
    expect(reg.get(MOD_BLOCK_ID_START + 1).name).toBe('my_mod:sapphire_block');
  });

  it('b. mod 方块传了 id：抛错并提示由注册表分配', () => {
    const reg = emptyRegistry();
    expect(() => reg.register(modBlock('my_mod:ruby_block', { id: 210 }))).toThrow(
      /mod 方块由注册表分配 id，不要在 manifest 里硬编码: my_mod:ruby_block（收到 id=210）/,
    );
    // 抛错后不占用 id，也不落名字
    expect(reg.byNameGet('my_mod:ruby_block')).toBeUndefined();
    expect(reg.get(MOD_BLOCK_ID_START).name).toBe('air');
  });

  it('c. 不含 `:` 且不传 id：走原有内置自增路径', () => {
    const reg = new BlockRegistry();
    const a = reg.register(modBlock('alpha_block'));
    const b = reg.register(modBlock('beta_block'));
    expect(a.id).toBe(1);
    expect(b.id).toBe(2);
    // 内置路径仍允许显式 id，且自增位随之推进
    const c = reg.register(modBlock('gamma_block', { id: 100 }));
    expect(c.id).toBe(100);
    expect(reg.register(modBlock('delta_block')).id).toBe(101);
    // mod 分配器与内置自增互不干扰
    expect(reg.register(modBlock('my_mod:x')).id).toBe(MOD_BLOCK_ID_START);
  });

  it('d. 名字格式非法：空 modid / 空 name / 多个冒号 / 非法字符', () => {
    const reg = emptyRegistry();
    expect(() => reg.register(modBlock(':ruby'))).toThrow(/modid 段不能为空/);
    expect(() => reg.register(modBlock('my_mod:'))).toThrow(/name 段不能为空/);
    expect(() => reg.register(modBlock('a:b:c'))).toThrow(/冒号只能出现一次/);
    expect(() => reg.register(modBlock('my mod:ruby'))).toThrow(/modid 段含非法字符/);
    expect(() => reg.register(modBlock('my_mod:ruby block'))).toThrow(/name 段含非法字符/);
    expect(reg.get(MOD_BLOCK_ID_START).name).toBe('air');
  });

  it('e. 分配器到上限后抛明确错误（不靠真注册满 65141 个）', () => {
    const reg = builtinRegistry();
    // 16 位 id 把槽位从 26 个扩到 65141 个（395~65535）：逐个注册到满会让本用例随容量
    // 线性变慢（实测 4s+，全量并行时超 5s 超时），而边界行为只需要「游标在上限前一格」。
    // 注册表没有反注销、分配游标单调递增，因此把游标推到 MAX_BLOCK_ID 后注册一个，
    // 走的正是「最后一个槽位 + 下一个必抛错」的真实路径。
    (reg as unknown as { nextModId: number }).nextModId = MAX_BLOCK_ID;
    expect(reg.register(modBlock('my_mod:last_slot')).id).toBe(MAX_BLOCK_ID);
    expect(() => reg.register(modBlock('my_mod:one_too_many'))).toThrow(
      new RegExp(
        `mod 方块 id 已用尽: my_mod:one_too_many 无法分配（${MOD_BLOCK_ID_START}~${MAX_BLOCK_ID} 共 ${MOD_BLOCK_ID_CAPACITY} 个槽位，mod 方块总数上限 ${MOD_BLOCK_ID_CAPACITY}）`,
      ),
    );
    // 账本自洽：容量 = 上限 − 起点 + 1
    expect(MOD_BLOCK_ID_CAPACITY).toBe(MAX_BLOCK_ID - MOD_BLOCK_ID_START + 1);
    expect(MOD_BLOCK_ID_START).toBe(395);
  });

  it('f. 同一命名空间重复注册抛错；不同命名空间同名 local 可分配', () => {
    const reg = builtinRegistry();
    reg.register(modBlock('my_mod:ruby_block'));
    expect(() => reg.register(modBlock('my_mod:ruby_block'))).toThrow(/方块名重复: my_mod:ruby_block/);
    // 不同命名空间同名 local 段是合法的
    expect(reg.register(modBlock('other_mod:ruby_block')).id).toBe(MOD_BLOCK_ID_START + 1);
  });

  it('g. 确定性：同一组注册顺序跑两次，分配结果完全一致', () => {
    const order = ['alpha_mod:ore', 'beta_mod:ore', 'alpha_mod:block', 'gamma_mod:flower', 'beta_mod:block'];
    const runOnce = () => {
      const reg = emptyRegistry();
      return order.map((name) => [name, reg.register(modBlock(name)).id] as const);
    };
    const first = runOnce();
    const second = runOnce();
    expect(second).toEqual(first);
    expect(first.map(([, id]) => id)).toEqual(Array.from({ length: 5 }, (_, i) => MOD_BLOCK_ID_START + i));
  });

  it('h. 内置占满 1~394 后：带内置的注册表上 mod 方块从 395 起分配', () => {
    const reg = builtinRegistry();
    expect(reg.register(modBlock('my_mod:ruby_block')).id).toBe(MOD_BLOCK_ID_START);
  });
});
