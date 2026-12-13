/**
 * 厨房系统（纯逻辑层，不依赖 three.js 与 DOM）。
 *
 * 两个部分：
 * - 砧板：瞬时加工表（整颗食材 → 半成品），一次一份、不存状态；
 * - 汤锅：按坐标存一个 cell —— 食材（材料名 → 份数，总数不超过 POT_CAPACITY）+
 *   产出槽 + 烹煮进度；只有下方是热源（灶台 / 营火）时才推进。
 *
 * 菜谱匹配刻意严格：锅里的材料必须与菜谱用料**完全一致**（不多不少），
 * 多放一种不相干的材料就不该出菜 —— 与合成系统「多一个不相干材料就不匹配」同一口径。
 */

import { itemKey, type Stack, type SurvivalState } from './survival';

/** 砧板切配表：输入物品名 → 输出物品名 */
export const CUTTING_RECIPES: Record<string, string> = {
  tomato: 'diced_tomato',
  cabbage: 'shredded_cabbage',
  onion: 'sliced_onion',
  corn: 'corn_kernels',
  garlic: 'minced_garlic',
};

/** 可切配的食材 → 切出的半成品；不可切配返回 null */
export const cutOutputOf = (material: string): string | null => CUTTING_RECIPES[material] ?? null;

/** 汤锅最多容纳的食材份数（农夫盛宴用满 6 份） */
export const POT_CAPACITY = 6;
/** 烹煮一道菜所需秒数 */
export const COOK_SECONDS = 8;
/** 产出槽堆叠上限（与背包堆叠上限同口径） */
export const POT_OUTPUT_LIMIT = 999;

export interface CookingRecipe {
  /** 稳定 id，用于事件负载与测试断言 */
  id: string;
  /** 中文显示名 */
  label: string;
  /** 用料：物品名 → 份数 */
  ingredients: Record<string, number>;
  /** 产出物品名 */
  output: string;
}

/** 内置菜谱：用料越丰富，产出越顶饿（数值在 core/tuning.ts 的 FOOD_VALUES） */
export const COOKING_RECIPES: readonly CookingRecipe[] = [
  { id: 'tomato_soup', label: '番茄浓汤', ingredients: { diced_tomato: 2, sliced_onion: 1 }, output: 'tomato_soup' },
  {
    id: 'onion_omelette',
    label: '洋葱煎蛋',
    ingredients: { sliced_onion: 1, egg: 2 },
    output: 'onion_omelette',
  },
  {
    id: 'tomato_egg_stirfry',
    label: '番茄炒蛋',
    ingredients: { diced_tomato: 2, egg: 1 },
    output: 'tomato_egg_stirfry',
  },
  {
    id: 'garlic_cabbage',
    label: '蒜蓉卷心菜',
    ingredients: { shredded_cabbage: 2, minced_garlic: 1 },
    output: 'garlic_cabbage',
  },
  { id: 'corn_chowder', label: '玉米浓汤', ingredients: { corn_kernels: 2, diced_tomato: 1 }, output: 'corn_chowder' },
  {
    id: 'cabbage_roll',
    label: '卷心菜肉卷',
    ingredients: { shredded_cabbage: 2, porkchop: 1 },
    output: 'cabbage_roll',
  },
  { id: 'corn_porridge', label: '玉米粥', ingredients: { corn_kernels: 2, rice: 1 }, output: 'corn_porridge' },
  {
    id: 'country_stew',
    label: '农家炖菜',
    ingredients: { diced_tomato: 1, shredded_cabbage: 1, sliced_onion: 1, corn_kernels: 1 },
    output: 'country_stew',
  },
  {
    id: 'farmers_feast',
    label: '农夫盛宴',
    ingredients: {
      diced_tomato: 1,
      shredded_cabbage: 1,
      sliced_onion: 1,
      corn_kernels: 1,
      cooked_beef: 1,
      honey: 1,
    },
    output: 'farmers_feast',
  },
];

/** 锅内可接受的材料白名单：出现在任一菜谱用料里的物品 */
export const isKnownPotMaterial = (material: string): boolean => COOKING_RECIPES.some((r) => material in r.ingredients);

/** 产出白名单：任一菜谱的产出 */
export const isKnownDish = (material: string): boolean => COOKING_RECIPES.some((r) => r.output === material);

/**
 * 严格匹配：锅内材料与菜谱用料完全一致才出菜。
 * 份数为 0 的条目视为不存在（与 add 的写入约束同口径）。
 */
export function matchCookingRecipe(contents: ReadonlyMap<string, number>): CookingRecipe | null {
  for (const recipe of COOKING_RECIPES) {
    const need = Object.entries(recipe.ingredients);
    let size = 0;
    for (const count of contents.values()) if (count > 0) size++;
    if (need.length !== size) continue;
    let ok = true;
    for (const [material, count] of need) {
      if (contents.get(material) !== count) {
        ok = false;
        break;
      }
    }
    if (ok) return recipe;
  }
  return null;
}

/** 产出槽：物品名 + 份数 */
export interface PotOutput {
  material: string;
  count: number;
}

/** 单口汤锅的运行时状态 */
export interface PotCell {
  /** 食材：物品名 → 份数（总和 ≤ POT_CAPACITY） */
  readonly ingredients: Map<string, number>;
  output: PotOutput | null;
  /** 当前菜谱的烹煮进度（秒） */
  progress: number;
}

/** 存档形态：食材按 [物品名, 份数] 元组存，进度取整到 0.01s */
export interface PotSave {
  pos: [number, number, number];
  ingredients: [string, number][];
  output: [string, number] | null;
  progress: number;
}

/** 出锅回调负载 */
export interface CookedInfo {
  x: number;
  y: number;
  z: number;
  recipe: CookingRecipe;
  count: number;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

const totalOf = (cell: PotCell): number => {
  let n = 0;
  for (const count of cell.ingredients.values()) n += count;
  return n;
};

export class CookingPots {
  readonly cells = new Map<string, PotCell>();

  constructor(private readonly keyOf: (x: number, y: number, z: number) => string = cellKey) {}

  cell(x: number, y: number, z: number): PotCell {
    const key = this.keyOf(x, y, z);
    let c = this.cells.get(key);
    if (!c) {
      c = { ingredients: new Map(), output: null, progress: 0 };
      this.cells.set(key, c);
    }
    return c;
  }

  /** 锅内已有食材份数 */
  total(x: number, y: number, z: number): number {
    const c = this.cells.get(this.keyOf(x, y, z));
    return c ? totalOf(c) : 0;
  }

  /** 还能再放几份 */
  room(x: number, y: number, z: number): number {
    return POT_CAPACITY - this.total(x, y, z);
  }

  /** 释放某坐标的汤锅状态（方块被挖掉时调用，返回食材与产出供掉落） */
  take(x: number, y: number, z: number): PotOutput[] {
    const key = this.keyOf(x, y, z);
    const c = this.cells.get(key);
    this.cells.delete(key);
    if (!c) return [];
    const out: PotOutput[] = [...c.ingredients].map(([material, count]) => ({ material, count }));
    if (c.output) out.push({ ...c.output });
    return out;
  }

  /**
   * 统一校验 / 扣背包 / 入锅：把背包里 count 份食材移入汤锅。
   * 材料不在任何菜谱用料里、锅已满或背包不足时返回实际移入的份数（0 即失败）。
   */
  add(survival: SurvivalState, x: number, y: number, z: number, material: string, count: number, stack: Stack): number {
    if (count <= 0 || !isKnownPotMaterial(material)) return 0;
    const room = this.room(x, y, z);
    if (room <= 0) return 0;
    const have = survival.countStack(stack);
    const n = Math.min(count, have, room);
    if (n <= 0) return 0;
    if (!survival.consume(stack, n)) return 0;
    const cell = this.cell(x, y, z);
    cell.ingredients.set(material, (cell.ingredients.get(material) ?? 0) + n);
    return n;
  }

  /** 取走产出槽全部内容进背包；返回是否取到了东西 */
  takeOutput(survival: SurvivalState, x: number, y: number, z: number): boolean {
    const cell = this.cell(x, y, z);
    if (!cell.output) return false;
    const taken = survival.addItem(cell.output.material, cell.output.count);
    if (taken) cell.output = null;
    return taken;
  }

  /**
   * 推进全部汤锅：只有「用料成菜谱 + 下方有热源 + 产出槽放得下」才累计进度。
   * 未受热时**保留**已有进度（把锅端离灶台不会白煮），用料不成菜谱则进度归零。
   */
  tick(dt: number, isHeated: (x: number, y: number, z: number) => boolean, onCooked?: (info: CookedInfo) => void) {
    const step = Math.max(0, dt);
    for (const [key, cell] of this.cells) {
      if (cell.ingredients.size === 0) {
        cell.progress = 0;
        continue;
      }
      const recipe = matchCookingRecipe(cell.ingredients);
      if (!recipe) {
        cell.progress = 0;
        continue;
      }
      const outputHasRoom =
        !cell.output || (cell.output.material === recipe.output && cell.output.count < POT_OUTPUT_LIMIT);
      if (!outputHasRoom) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      if (!isHeated(x, y, z)) continue;
      cell.progress += step;
      if (cell.progress < COOK_SECONDS) continue;
      cell.progress = 0;
      cell.ingredients.clear();
      if (cell.output) cell.output.count += 1;
      else cell.output = { material: recipe.output, count: 1 };
      onCooked?.({ x, y, z, recipe, count: 1 });
    }
  }

  /** 注册完成后的兜底：丢弃未注册材料的食材与产出（返回降级数量） */
  degradeUnknown(warnings: string[] = []): number {
    let degraded = 0;
    for (const [key, cell] of this.cells) {
      for (const material of [...cell.ingredients.keys()]) {
        if (isKnownPotMaterial(material)) continue;
        warnings.push(`汤锅 ${key} 的食材未注册：${material}（已降级移除）`);
        cell.ingredients.delete(material);
        degraded++;
      }
      if (cell.output && !isKnownDish(cell.output.material)) {
        warnings.push(`汤锅 ${key} 的产出未注册：${cell.output.material}（已降级为空槽）`);
        cell.output = null;
        degraded++;
      }
    }
    return degraded;
  }

  serialize(): PotSave[] {
    const round = (n: number) => Math.round(n * 100) / 100;
    const out: PotSave[] = [];
    for (const [key, c] of this.cells) {
      if (c.ingredients.size === 0 && !c.output && c.progress <= 0) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      out.push({
        pos: [x, y, z],
        ingredients: [...c.ingredients].map(([material, count]) => [material, count]),
        output: c.output ? [c.output.material, c.output.count] : null,
        progress: round(c.progress),
      });
    }
    return out;
  }

  restore(list: readonly PotSave[]) {
    for (const p of list) {
      const key = this.keyOf(p.pos[0], p.pos[1], p.pos[2]);
      const ingredients = new Map<string, number>();
      for (const [material, count] of p.ingredients) {
        if (count > 0) ingredients.set(material, (ingredients.get(material) ?? 0) + count);
      }
      this.cells.set(key, {
        ingredients,
        output: p.output ? { material: p.output[0], count: p.output[1] } : null,
        progress: p.progress,
      });
    }
  }
}

/**
 * 载档时过滤汤锅快照：只保留「该坐标在存档差分里仍是汤锅」的条目。
 * 判据必须来自存档差分（`World.edits`）而不是 `world.getBlock`——载档时区块还没生成，
 * getBlock 一律返回 air，用它过滤会把所有汤锅都丢掉（锅里的食材直接丢档）。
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

// ---------- 玩家交互（纯逻辑；toast / 音效 / 事件由组装根的宿主补上） ----------

/** 物品格的物品名；方块格或空手里没有物品名 */
const itemNameOf = (stack: Stack | null): string | null =>
  stack && stack.kind === 'item' && typeof stack.id === 'string' ? stack.id : null;

/** 砧板交互结果 */
export type CutResult =
  | { ok: true; input: string; output: string }
  | { ok: false; reason: 'empty' | 'not-cuttable' | 'full' };

/**
 * 右键砧板：把手持的 1 份可切配食材换成对应半成品。
 * 空手 / 手持不可切配的东西 / 背包放不下时返回原因，由宿主提示玩家。
 */
export function useCuttingBoard(survival: SurvivalState, stack: Stack | null): CutResult {
  const name = itemNameOf(stack);
  if (!name || !stack) return { ok: false, reason: 'empty' };
  const output = cutOutputOf(name);
  if (!output) return { ok: false, reason: 'not-cuttable' };
  if (survival.countKey(itemKey(output)) + 1 > POT_OUTPUT_LIMIT) return { ok: false, reason: 'full' };
  if (!survival.consume(stack, 1)) return { ok: false, reason: 'empty' };
  survival.addItem(output, 1);
  return { ok: true, input: name, output };
}

/** 汤锅交互结果 */
export type PotResult =
  | { ok: true; action: 'add'; material: string; count: number }
  | { ok: true; action: 'take'; material: string; count: number }
  | { ok: true; action: 'return'; material: string; count: number }
  | { ok: false; reason: 'not-ingredient' | 'full' | 'nothing-to-take' };

/**
 * 右键汤锅：
 * 1. 锅里已有菜 → 先收菜（即使手里还拿着别的食材）；
 * 2. 手持可下锅的食材 → 放 1 份进去；
 * 3. 空手且锅里有食材 → 把最后放入的 1 份取回来。
 *
 * 第 3 条是严格匹配的必要配套：菜谱要求用料完全一致，放多了既不会出菜也没有别的出口，
 * 玩家必须能把多放的那份取回，否则只能把锅砸掉。
 */
export function useCookingPot(
  survival: SurvivalState,
  pots: CookingPots,
  x: number,
  y: number,
  z: number,
  stack: Stack | null,
): PotResult {
  const cell = pots.cell(x, y, z);
  const held = itemNameOf(stack);
  if (cell.output) {
    const { material, count } = cell.output;
    if (pots.takeOutput(survival, x, y, z)) return { ok: true, action: 'take', material, count };
    return { ok: false, reason: 'full' };
  }
  if (held && stack) {
    if (!isKnownPotMaterial(held)) return { ok: false, reason: 'not-ingredient' };
    const n = pots.add(survival, x, y, z, held, 1, stack);
    if (n > 0) return { ok: true, action: 'add', material: held, count: n };
    return { ok: false, reason: 'full' };
  }
  if (cell.ingredients.size > 0) {
    // Map 保插入顺序：最后放入的那类食材排在最后
    const keys = [...cell.ingredients.keys()];
    const material = keys[keys.length - 1];
    const have = material ? (cell.ingredients.get(material) ?? 0) : 0;
    if (!material || have <= 0) return { ok: false, reason: 'nothing-to-take' };
    if (survival.countKey(itemKey(material)) + 1 > POT_OUTPUT_LIMIT) return { ok: false, reason: 'full' };
    if (!survival.addItem(material, 1)) return { ok: false, reason: 'full' };
    if (have === 1) cell.ingredients.delete(material);
    else cell.ingredients.set(material, have - 1);
    cell.progress = 0;
    return { ok: true, action: 'return', material, count: 1 };
  }
  return { ok: false, reason: 'nothing-to-take' };
}

/**
 * 厨房宿主：玩家右键砧板 / 汤锅时调用，由组装根注入（纯逻辑之外的 toast / 音效 / 事件都在宿主里）。
 * 返回 true 表示这次右键已被厨房消费（不再走放置 / 进食）。
 */
export interface KitchenHost {
  use(kind: 'board' | 'pot', x: number, y: number, z: number, stack: Stack | null): boolean;
}
