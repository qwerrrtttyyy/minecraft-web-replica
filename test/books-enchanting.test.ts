/**
 * 「生存模式更新」（v1.6.14）S1 纸书与附魔书闭环回归。
 *
 * 覆盖：附魔书编码键生成 / 解析、动态物品定义、铁砧「装备 + 附魔书」合并分支
 * （适用性校验、取最大等级、成本口径）、纸 / 书配方与书架掉落。
 */
import { describe, expect, it } from 'vitest';
import { CRAFTING_RECIPES, matchRecipe } from '../src/player/crafting';
import {
  ANVIL_MAX_COST,
  anvilPlan,
  EnchantState,
  enchantedBookName,
  enchantmentDef,
  isEnchantedBookItem,
  parseEnchantedBook,
} from '../src/player/enchanting';
import { itemDef } from '../src/player/survival';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';

const recipesOf = (...ids: string[]) => CRAFTING_RECIPES.filter((r) => ids.includes(r.id));

describe('附魔书编码键', () => {
  it('生成与解析往返一致，标签带附魔名与罗马等级', () => {
    const name = enchantedBookName('sharpness', 3);
    expect(name).toBe('enchanted_book:sharpness:3');
    const parsed = parseEnchantedBook(name);
    expect(parsed?.id).toBe('sharpness');
    expect(parsed?.level).toBe(3);
    expect(parsed?.label).toBe('锋利 III');
    expect(isEnchantedBookItem(name)).toBe(true);
  });

  it('非法格式一律解析为 null（基名「附魔书」本身不算编码键）', () => {
    expect(parseEnchantedBook('enchanted_book')).toBeNull();
    expect(parseEnchantedBook('enchanted_book:nope:1')).toBeNull();
    expect(parseEnchantedBook('enchanted_book:sharpness:0')).toBeNull();
    expect(parseEnchantedBook('enchanted_book:sharpness:x')).toBeNull();
    expect(parseEnchantedBook('book')).toBeNull();
    expect(isEnchantedBookItem('book')).toBe(false);
  });
});

describe('动态物品定义', () => {
  it('静态表新增纸 / 书 / 附魔书基名，编码键走动态解析', () => {
    expect(itemDef('paper')?.tile).toBe('paper');
    expect(itemDef('book')?.tile).toBe('book');
    expect(itemDef('enchanted_book')?.tile).toBe('enchanted_book');

    const book = itemDef('enchanted_book:efficiency:2');
    expect(book?.name).toBe('enchanted_book:efficiency:2');
    expect(book?.label).toContain('效率');
    expect(book?.tile).toBe('enchanted_book');
  });
});

describe('铁砧：装备 + 附魔书', () => {
  const sword = { key: 'i:iron_sword', id: 'iron_sword', durability: 100, enchants: {} as Record<string, number> };
  const book = (id: string, key?: string) => ({
    key: key ?? `i:${id}`,
    id,
    durability: 0,
    enchants: {},
  });

  it('适用的附魔书并入目标：耐久不变、成本 2 + 生效等级 + 惩罚', () => {
    const plan = anvilPlan({
      target: sword,
      sacrifice: book(enchantedBookName('sharpness', 3)),
      targetUses: 0,
    });
    expect(plan.kind).toBe('enchant');
    expect(plan.outputId).toBe('iron_sword');
    expect(plan.durability).toBe(100);
    expect(plan.enchants.sharpness).toBe(3);
    expect(plan.xpCost).toBe(2 + 3);
    expect(plan.materialCount).toBe(1);
    expect(plan.tooExpensive).toBe(false);
  });

  it('目标已有更高等级时取最大，不降级', () => {
    const plan = anvilPlan({
      target: { ...sword, enchants: { sharpness: 4 } },
      sacrifice: book(enchantedBookName('sharpness', 2)),
      targetUses: 0,
    });
    expect(plan.kind).toBe('enchant');
    expect(plan.enchants.sharpness).toBe(4);
    expect(plan.xpCost).toBe(2 + 4);
  });

  it('附魔不适用于目标装备类别时无效（保护不能上剑）', () => {
    const plan = anvilPlan({
      target: sword,
      sacrifice: book(enchantedBookName('protection', 2)),
      targetUses: 0,
    });
    expect(plan.kind).toBe('none');
    expect(plan.materialCount).toBe(0);
  });

  it('铁砧惩罚计入成本，且始终不超过「过于昂贵」上限', () => {
    const cheap = anvilPlan({ target: sword, sacrifice: book(enchantedBookName('sharpness', 1)), targetUses: 0 });
    const heavy = anvilPlan({ target: sword, sacrifice: book(enchantedBookName('sharpness', 5)), targetUses: 6 });
    expect(heavy.xpCost).toBeGreaterThan(cheap.xpCost);
    expect(heavy.tooExpensive).toBe(false);
    expect(ANVIL_MAX_COST).toBe(39);
  });

  it('合并结果可用 EnchantState.applyEnchant 落到背包键', () => {
    const state = new EnchantState(() => 0);
    const plan = anvilPlan({
      target: sword,
      sacrifice: book(enchantedBookName('unbreaking', 2)),
      targetUses: 0,
    });
    for (const [id, lvl] of Object.entries(plan.enchants)) {
      state.applyEnchant(sword.key, id as never, lvl);
    }
    expect(state.enchantMap(sword.key).unbreaking).toBe(2);
    expect(enchantmentDef('unbreaking')?.maxLevel).toBe(3);
  });
});

describe('纸 / 书配方与书架掉落', () => {
  it('3 甘蔗 → 3 纸（无序配方，网格 2×2 即可放下）', () => {
    const m = matchRecipe(['sugar_cane', 'sugar_cane', 'sugar_cane', null], 2, recipesOf('paper'));
    expect(m?.recipe.id).toBe('paper');
    expect(m?.result.count).toBe(3);
  });

  it('3 纸 + 1 皮革 → 1 书', () => {
    const grid = ['item:paper', 'item:paper', 'item:paper', 'item:leather'];
    const m = matchRecipe(grid, 2, recipesOf('book'));
    expect(m?.recipe.id).toBe('book');
    expect(m?.result.material).toBe('item:book');
  });

  it('附魔台配方要求 1 本书（替代原青金石位）', () => {
    const grid = ['obsidian', 'obsidian', 'obsidian', 'obsidian', 'item:diamond', 'item:diamond', 'item:book'];
    const m = matchRecipe(grid, 3, recipesOf('enchanting_table'));
    expect(m?.recipe.id).toBe('enchanting_table');
    expect(m?.result.material).toBe('enchanting_table');
  });

  it('书架掉落 3 本书', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    expect(reg.byNameGet('bookshelf')?.drops).toEqual([{ name: 'item:book', count: 3 }]);
  });
});
