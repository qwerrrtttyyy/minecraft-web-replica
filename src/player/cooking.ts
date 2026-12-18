/**
 * 农夫乐事 · 厨房纯逻辑层（不依赖 three.js / DOM / World）。
 *
 * 两件套：
 * - 砧板：手持食材右键 → 切成半成品（`CUTTING_RECIPES`）；
 * - 汤锅：把材料下锅，正下方是灶台 / 营火时受热，材料多重集**严格相等**才出菜
 *   （`COOKING_RECIPES`）。多一份不相干材料就不成菜 —— 与合成匹配的严格口径一致。
 *
 * 汤锅状态由主循环 `tick(dt, isHeated, onCooked)` 推进，经 `serialize()` / `restore()`
 * 随存档持久化；材料 / 菜名是否已注册由 `degradeUnknown` 在插件注册完成后兜底降级。
 */

import { itemKey, type Stack } from './survival';

/** 砧板切配：食材 → 半成品（材料名均为物品名，不带 'item:' 前缀） */
export const CUTTING_RECIPES: Record<string, string> = {
  tomato: 'diced_tomato',
  cabbage: 'shredded_cabbage',
  onion: 'sliced_onion',
  corn: 'corn_kernels',
  garlic: 'minced_garlic',
};

/** 切配产物；不可切的材料返回 null */
export const cutOutputOf = (material: string): string | null => CUTTING_RECIPES[material] ?? null;

/** 汤锅最多容纳的材料份数（四种半成品 + 熟牛肉 + 蜂蜜刚好是「农夫盛宴」的 6 份） */
export const POT_CAPACITY = 6;
/** 一道菜的烹饪秒数 */
export const COOK_SECONDS = 8;
/** 产出槽堆叠上限（与背包堆叠上限一致） */
export const POT_OUTPUT_LIMIT = 999;

/** 菜谱：材料多重集必须与锅内完全一致才出菜 */
export interface CookingRecipe {
  /** 菜名（物品名，不带前缀） */
  output: string;
  label: string;
  /** 材料多重集：[材料名, 份数][] */
  needs: [string, number][];
}

export const COOKING_RECIPES: CookingRecipe[] = [
  {
    output: 'tomato_soup',
    label: '番茄汤',
    needs: [
      ['diced_tomato', 2],
      ['sliced_onion', 1],
    ],
  },
  {
    output: 'onion_omelette',
    label: '洋葱煎蛋',
    needs: [
      ['sliced_onion', 1],
      ['egg', 2],
    ],
  },
  {
    output: 'tomato_egg_stirfry',
    label: '番茄炒蛋',
    needs: [
      ['diced_tomato', 2],
      ['egg', 1],
    ],
  },
  {
    output: 'garlic_cabbage',
    label: '蒜蓉卷心菜',
    needs: [
      ['shredded_cabbage', 2],
      ['minced_garlic', 1],
    ],
  },
  {
    output: 'corn_chowder',
    label: '玉米浓汤',
    needs: [
      ['corn_kernels', 2],
      ['diced_tomato', 1],
    ],
  },
  {
    output: 'cabbage_roll',
    label: '卷心菜卷',
    needs: [
      ['shredded_cabbage', 2],
      ['porkchop', 1],
    ],
  },
  {
    output: 'corn_porridge',
    label: '玉米粥',
    needs: [
      ['corn_kernels', 2],
      ['rice', 1],
    ],
  },
  {
    output: 'country_stew',
    label: '农家炖菜',
    needs: [
      ['diced_tomato', 1],
      ['shredded_cabbage', 1],
      ['sliced_onion', 1],
      ['corn_kernels', 1],
    ],
  },
  {
    output: 'farmers_feast',
    label: '农夫盛宴',
    needs: [
      ['diced_tomato', 1],
      ['shredded_cabbage', 1],
      ['sliced_onion', 1],
      ['corn_kernels', 1],
      ['cooked_beef', 1],
      ['honey', 1],
    ],
  },
];

/** 可下锅材料白名单：出现在任一菜谱里的材料（存档校验 / 降级用） */
export const isKnownPotMaterial = (material: string): boolean =>
  COOKING_RECIPES.some((r) => r.needs.some(([name]) => name === material));

/** 已知菜名（产出槽降级用） */
export const isKnownDish = (name: string): boolean => COOKING_RECIPES.some((r) => r.output === name);

/** 锅内的一份材料：材料名 + 份数 */
export interface PotIngredient {
  material: string;
  count: number;
}

/**
 * 严格多重集匹配：锅内材料与菜谱需求**完全相等**才命中。
 * 多一份不相干材料、缺一份、少一份都返回 null —— 放错料就该不成菜，而不是静默取子集。
 */
export function matchCookingRecipe(ingredients: readonly PotIngredient[]): CookingRecipe | null {
  const have = new Map<string, number>();
  let total = 0;
  for (const ing of ingredients) {
    if (ing.count <= 0) continue;
    have.set(ing.material, (have.get(ing.material) ?? 0) + ing.count);
    total += ing.count;
  }
  for (const recipe of COOKING_RECIPES) {
    let needed = 0;
    let ok = true;
    for (const [name, count] of recipe.needs) {
      needed += count;
      if (have.get(name) !== count) {
        ok = false;
        break;
      }
    }
    // 材料种类数也要相等：菜谱没有的材料不能留在锅里
    if (ok && needed === total && have.size === recipe.needs.length) return recipe;
  }
  return null;
}

/** 单口汤锅的运行时状态 */
export interface PotCell {
  /** 按放入顺序排列的材料；最后一次放入的材料排在末尾（空手可取回） */
  ingredients: PotIngredient[];
  output: PotIngredient | null;
  /** 当前菜谱的烹饪进度（秒） */
  progress: number;
}

/** 汤锅存档形态：材料 / 产出均为 [材料名, 份数] 元组 */
export interface PotSave {
  pos: [number, number, number];
  ingredients: [string, number][];
  output: [string, number] | null;
  progress: number;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** 汤锅被挖掉时返回的内容（供掉落） */
export interface PotContents {
  ingredients: PotIngredient[];
  output: PotIngredient | null;
}

export class CookingPots {
  readonly cells = new Map<string, PotCell>();

  constructor(private readonly keyOf: (x: number, y: number, z: number) => string = cellKey) {}

  cell(x: number, y: number, z: number): PotCell {
    const key = this.keyOf(x, y, z);
    let c = this.cells.get(key);
    if (!c) {
      c = { ingredients: [], output: null, progress: 0 };
      this.cells.set(key, c);
    }
    return c;
  }

  /** 锅内材料总份数 */
  total(x: number, y: number, z: number): number {
    return this.cell(x, y, z).ingredients.reduce((sum, ing) => sum + ing.count, 0);
  }

  /** 还能下多少份 */
  room(x: number, y: number, z: number): number {
    return Math.max(0, POT_CAPACITY - this.total(x, y, z));
  }

  /** 下锅：返回实际放入的份数（容量不足时只放得下多少放多少） */
  add(x: number, y: number, z: number, material: string, count: number): number {
    if (count <= 0 || !isKnownPotMaterial(material)) return 0;
    const n = Math.min(count, this.room(x, y, z));
    if (n <= 0) return 0;
    const cell = this.cell(x, y, z);
    // 同名材料合并后移到末尾：保证「最后放入的一份」始终可取回
    const idx = cell.ingredients.findIndex((ing) => ing.material === material);
    if (idx >= 0) {
      const [ing] = cell.ingredients.splice(idx, 1);
      ing.count += n;
      cell.ingredients.push(ing);
    } else {
      cell.ingredients.push({ material, count: n });
    }
    return n;
  }

  /** 取回最后放入的一份材料（严格匹配的兜底：放错料不至于卡死整口锅） */
  takeLast(x: number, y: number, z: number): PotIngredient | null {
    const cell = this.cell(x, y, z);
    const last = cell.ingredients[cell.ingredients.length - 1];
    if (!last) return null;
    last.count -= 1;
    if (last.count <= 0) cell.ingredients.pop();
    return { material: last.material, count: 1 };
  }

  /** 取走产出槽全部内容 */
  takeOutput(x: number, y: number, z: number): PotIngredient | null {
    const cell = this.cell(x, y, z);
    const out = cell.output;
    cell.output = null;
    return out;
  }

  /** 汤锅被挖掉：释放该坐标状态并返回全部内容 */
  take(x: number, y: number, z: number): PotContents {
    const key = this.keyOf(x, y, z);
    const cell = this.cells.get(key);
    this.cells.delete(key);
    return cell ? { ingredients: cell.ingredients, output: cell.output } : { ingredients: [], output: null };
  }

  /**
   * 推进全部汤锅。
   * - 材料不成菜谱：进度归零（放错料立即作废）；
   * - 产出槽已满或堆着别的菜：暂停；
   * - 未受热：保留进度不推进（挪开灶台再放回来不会丢进度）。
   */
  tick(
    dt: number,
    isHeated: (x: number, y: number, z: number) => boolean,
    onCooked?: (x: number, y: number, z: number, recipe: CookingRecipe) => void,
  ): void {
    const step = Math.max(0, dt);
    for (const [key, cell] of this.cells) {
      const recipe = matchCookingRecipe(cell.ingredients);
      if (!recipe) {
        cell.progress = 0;
        continue;
      }
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      const outputHasRoom =
        !cell.output || (cell.output.material === recipe.output && cell.output.count < POT_OUTPUT_LIMIT);
      if (!outputHasRoom) continue;
      if (!isHeated(x, y, z)) continue;
      cell.progress += step;
      if (cell.progress < COOK_SECONDS) continue;
      cell.progress = 0;
      cell.ingredients = [];
      if (cell.output) cell.output.count += 1;
      else cell.output = { material: recipe.output, count: 1 };
      onCooked?.(x, y, z, recipe);
    }
  }

  /**
   * 注册完成后的兜底：未注册的材料 / 菜名降级为空（返回降级条数）。
   * 与熔炉同口径：**必须在插件注册完成之后调用**，否则 mod 材料会被误判成未知。
   */
  degradeUnknown(warnings: string[] = []): number {
    let degraded = 0;
    for (const [key, cell] of this.cells) {
      const kept = cell.ingredients.filter((ing) => {
        if (isKnownPotMaterial(ing.material)) return true;
        warnings.push(`汤锅 ${key} 的材料未注册：${ing.material}（已降级移除）`);
        return false;
      });
      degraded += cell.ingredients.length - kept.length;
      cell.ingredients = kept;
      if (cell.output && !isKnownDish(cell.output.material)) {
        warnings.push(`汤锅 ${key} 的产出未注册：${cell.output.material}（已降级为空）`);
        cell.output = null;
        degraded++;
      }
      if (!kept.length && !cell.output) cell.progress = 0;
    }
    return degraded;
  }

  serialize(): PotSave[] {
    const round = (n: number) => Math.round(n * 100) / 100;
    const out: PotSave[] = [];
    for (const [key, c] of this.cells) {
      if (!c.ingredients.length && !c.output && c.progress <= 0) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      out.push({
        pos: [x, y, z],
        ingredients: c.ingredients.map((ing) => [ing.material, ing.count]),
        output: c.output ? [c.output.material, c.output.count] : null,
        progress: round(c.progress),
      });
    }
    return out;
  }

  restore(list: readonly PotSave[]): void {
    for (const p of list) {
      const key = this.keyOf(p.pos[0], p.pos[1], p.pos[2]);
      this.cells.set(key, {
        ingredients: p.ingredients.map(([material, count]) => ({ material, count })),
        output: p.output ? { material: p.output[0], count: p.output[1] } : null,
        progress: p.progress,
      });
    }
  }
}

/**
 * 载档时过滤汤锅快照：只保留「该坐标在存档差分里仍是汤锅」的条目。
 * 判据必须来自存档差分（`World.edits`），不能用 `world.getBlock`——载档时区块还没生成，
 * getBlock 一律返回 air，用它过滤会把所有汤锅都丢掉（锅里的材料直接丢档）。
 */
export function filterPotSaves(
  cells: readonly PotSave[],
  edits: ReadonlyMap<string, number>,
  potId: number | undefined,
  keyOf: (x: number, y: number, z: number) => string = cellKey,
): PotSave[] {
  return cells.filter((p) => {
    const id = edits.get(keyOf(p.pos[0], p.pos[1], p.pos[2]));
    return id === undefined || id === potId;
  });
}

/** 背包侧的最小接口（`SurvivalState` 结构上满足，测试可用轻量替身） */
export interface KitchenInventory {
  countKey(key: string): number;
  countStack(stack: Stack): number;
  consume(stack: Stack, n: number): boolean;
  addDrop(name: string, count: number): boolean;
}

/** 砧板一次右键的结果（携带材料名，宿主据此发事件 / 提示） */
export type BoardUse =
  | { result: 'empty' }
  | { result: 'not-cuttable' }
  | { result: 'full'; output: string }
  | { result: 'cut'; input: string; output: string };

/** 手持物品名（方块 / 空手返回 null） */
const heldItem = (stack: Stack | null): string | null => (stack && stack.kind === 'item' ? String(stack.id) : null);

/**
 * 砧板交互：空手 → empty；不可切 → not-cuttable；产出已堆满 999 → full；否则切一份。
 * 「先查满再扣料」是硬约束：背包 addKey 会把数量钳到 999，静默吞掉超出部分。
 */
export function useCuttingBoard(inv: KitchenInventory, stack: Stack | null): BoardUse {
  const input = heldItem(stack);
  if (!stack || input === null) return { result: 'empty' };
  const output = cutOutputOf(input);
  if (!output) return { result: 'not-cuttable' };
  if (inv.countKey(itemKey(output)) >= 999) return { result: 'full', output };
  if (inv.countStack(stack) < 1 || !inv.consume(stack, 1)) return { result: 'empty' };
  inv.addDrop(`item:${output}`, 1);
  return { result: 'cut', input, output };
}

/** 汤锅一次右键的结果（携带材料名与份数，宿主据此发事件 / 提示） */
export type PotUse =
  | { result: 'empty' }
  | { result: 'not-ingredient' }
  | { result: 'full' }
  | { result: 'took-output'; material: string; count: number }
  | { result: 'added'; material: string; count: number }
  | { result: 'returned'; material: string; count: number };

/**
 * 汤锅交互：
 * 1. 有产出 → 先取菜（背包放不下则 full，不清空产出槽）；
 * 2. 手持可下锅材料 → 下锅（容量不足 → full）；
 * 3. 空手且锅里有料 → 取回最后放入的一份（严格匹配的兜底）；
 * 4. 其余 → empty。
 */
export function useCookingPot(
  pots: CookingPots,
  inv: KitchenInventory,
  x: number,
  y: number,
  z: number,
  stack: Stack | null,
): PotUse {
  const cell = pots.cell(x, y, z);
  if (cell.output) {
    if (inv.countKey(itemKey(cell.output.material)) + cell.output.count > 999) return { result: 'full' };
    const out = pots.takeOutput(x, y, z);
    if (!out) return { result: 'empty' };
    inv.addDrop(`item:${out.material}`, out.count);
    return { result: 'took-output', material: out.material, count: out.count };
  }
  const held = heldItem(stack);
  if (stack && held !== null) {
    if (!isKnownPotMaterial(held)) return { result: 'not-ingredient' };
    const room = pots.room(x, y, z);
    if (room <= 0) return { result: 'full' };
    const n = Math.min(inv.countStack(stack), room);
    if (n <= 0 || !inv.consume(stack, n)) return { result: 'empty' };
    const added = pots.add(x, y, z, held, n);
    return { result: 'added', material: held, count: added };
  }
  if (!stack && cell.ingredients.length) {
    const last = pots.takeLast(x, y, z);
    if (!last) return { result: 'empty' };
    inv.addDrop(`item:${last.material}`, 1);
    return { result: 'returned', material: last.material, count: 1 };
  }
  return { result: 'empty' };
}

/** 玩家右键厨房方块时交给的宿主（由组装根实现：toast / 音效 / 事件 / 脏标记） */
export interface KitchenHost {
  use(kind: 'board' | 'pot', x: number, y: number, z: number, stack: Stack | null): boolean;
}

/** 汤锅受热判据用到的热源方块名 */
export const HEAT_SOURCE_BLOCKS: ReadonlySet<string> = new Set(['stove', 'campfire']);

/** 正下方方块名是否是热源（纯逻辑，宿主把 world 查询接到这里） */
export const isHeatSource = (belowName: string): boolean => HEAT_SOURCE_BLOCKS.has(belowName);
