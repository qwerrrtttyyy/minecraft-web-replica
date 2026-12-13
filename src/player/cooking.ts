import { type ContentRegistry, createRegistry } from '../core/registry';

/**
 * 厨房系统（农夫乐事）：砧板切配 + 厨锅炖煮，纯逻辑层，不依赖 three.js / DOM。
 *
 * 与 smelting.ts 同构：每口厨锅是一个「方块实体」（坐标 → 食材 / 出菜 / 进度），
 * 由游戏主循环 tick(dt) 驱动，状态经 serialize() / restore() 随存档持久化。
 *
 * - 砧板：无状态。手持食材右键，命中切配配方即把 1 份食材换成半成品。
 * - 厨锅：右键投入食材（最多 POT_CAPACITY 份），正下方的方块是热源（营火 / 灶台）
 *   且锅内食材**恰好**匹配某条菜谱时开始计时，到点出菜；空手或手持任意物品
 *   右键有出菜的锅即取走。
 */

export const POT_CAPACITY = 6;
/** 单道菜默认烹饪秒数 */
export const COOK_SECONDS = 8;
/** 能给厨锅加热的方块名（厨锅正下方） */
export const HEAT_SOURCE_BLOCKS: readonly string[] = ['campfire', 'stove'];
export const isHeatSourceName = (name: string): boolean => HEAT_SOURCE_BLOCKS.includes(name);

/** 切配配方：食材 → 半成品 */
export const CUTTING_RECIPES: Record<string, string> = {
  tomato: 'tomato_slices',
  cabbage: 'shredded_cabbage',
  onion: 'onion_slices',
  corn: 'corn_kernels',
  beef: 'minced_meat',
  porkchop: 'minced_meat',
  rabbit_meat: 'minced_meat',
};

/** 切配条目：`id` 是食材名，`output` 是半成品名 */
export interface CutEntry {
  id: string;
  output: string;
}

export const cutRegistry: ContentRegistry<CutEntry> = createRegistry<CutEntry>({
  kind: '切配配方',
  seed: Object.entries(CUTTING_RECIPES).map(([id, output]) => ({ id, output })),
});

export const cutOutputOf = (material: string): string | null => cutRegistry.get(material)?.output ?? null;

export interface CookRecipe {
  /** 稳定 id（菜名本身），用于事件负载与测试断言 */
  id: string;
  label: string;
  /** 食材物品名（不带 item: 前缀），重复出现表示需要多份 */
  ingredients: readonly string[];
  /** 产物物品名 */
  output: string;
  /** 烹饪秒数 */
  seconds: number;
}

const dish = (id: string, label: string, ingredients: string[], seconds = COOK_SECONDS): CookRecipe => ({
  id,
  label,
  ingredients,
  output: id,
  seconds,
});

/** 内置菜谱：食材必须**恰好**用完，多放一样不相干的食材就不会出菜 */
export const COOKING_RECIPES: CookRecipe[] = [
  dish('tomato_soup', '番茄浓汤', ['tomato_slices', 'tomato_slices', 'onion_slices']),
  dish('corn_chowder', '玉米浓汤', ['corn_kernels', 'corn_kernels', 'onion_slices', 'salt']),
  dish('cabbage_roll', '卷心菜卷', ['shredded_cabbage', 'shredded_cabbage', 'minced_meat', 'rice'], 10),
  dish('vegetable_stew', '蔬菜炖菜', ['cabbage', 'tomato', 'onion', 'corn']),
  dish('beef_stew', '炖牛肉', ['minced_meat', 'tomato_slices', 'onion_slices', 'chili'], 10),
  dish('fried_rice', '炒饭', ['rice', 'egg', 'onion_slices', 'corn_kernels']),
  dish('fish_stew', '炖鱼', ['cod', 'tomato_slices', 'onion_slices']),
];

export const cookRegistry: ContentRegistry<CookRecipe> = createRegistry<CookRecipe>({
  kind: '菜谱',
  seed: COOKING_RECIPES,
});

/** 某食材是否出现在任意一条菜谱里（决定能否投入锅中） */
export function isCookingIngredient(material: string): boolean {
  return cookRegistry.all().some((r) => r.ingredients.includes(material));
}

/**
 * 锅内食材 → 匹配的菜谱。匹配是严格多重集相等：种类与份数都必须正好，
 * 缺料或多料都返回 null（与合成系统的严格口径一致）。
 */
export function matchCooking(ingredients: ReadonlyMap<string, number>): CookRecipe | null {
  for (const recipe of cookRegistry.all()) {
    const need = new Map<string, number>();
    for (const name of recipe.ingredients) need.set(name, (need.get(name) ?? 0) + 1);
    if (need.size !== ingredients.size) continue;
    let ok = true;
    for (const [name, count] of need) {
      if (ingredients.get(name) !== count) {
        ok = false;
        break;
      }
    }
    if (ok) return recipe;
  }
  return null;
}

/** 锅内一份出菜 */
export interface PotOutput {
  material: string;
  count: number;
}

export interface PotCell {
  /** 食材名 → 份数 */
  ingredients: Map<string, number>;
  output: PotOutput | null;
  /** 当前菜谱的烹饪进度（秒） */
  progress: number;
}

/** 存档形态：食材按名字排序后落盘，保证同一状态序列化结果稳定 */
export interface PotSave {
  pos: [number, number, number];
  ingredients: [string, number][];
  output: [string, number] | null;
  progress: number;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;
const cloneOutput = (o: PotOutput | null): PotOutput | null => (o ? { ...o } : null);

export const potTotal = (cell: PotCell): number => {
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

  /** 这口锅现在能否再收 1 份该食材（非菜谱食材 / 锅里已有出菜 / 锅满都收不了） */
  canAdd(x: number, y: number, z: number, material: string): boolean {
    if (!isCookingIngredient(material)) return false;
    const cell = this.cell(x, y, z);
    if (cell.output) return false;
    return potTotal(cell) < POT_CAPACITY;
  }

  /** 投入 1 份食材：非菜谱食材 / 锅里已有出菜 / 锅满时返回 false（调用方不扣物品） */
  add(x: number, y: number, z: number, material: string): boolean {
    if (!this.canAdd(x, y, z, material)) return false;
    const cell = this.cell(x, y, z);
    cell.ingredients.set(material, (cell.ingredients.get(material) ?? 0) + 1);
    cell.progress = 0;
    return true;
  }

  /** 当前锅内食材能做的菜（没有匹配返回 null） */
  recipeOf(cell: PotCell): CookRecipe | null {
    return cell.output ? null : matchCooking(cell.ingredients);
  }

  /** 取走出菜（返回拷贝并清空出菜槽）；没有出菜返回 null */
  takeOutput(x: number, y: number, z: number): PotOutput | null {
    const cell = this.cell(x, y, z);
    const out = cell.output;
    if (!out) return null;
    cell.output = null;
    return { ...out };
  }

  /** 释放某坐标的厨锅状态（方块被挖掉时调用，返回食材与出菜供掉落） */
  take(x: number, y: number, z: number): { ingredients: [string, number][]; output: PotOutput | null } | null {
    const key = this.keyOf(x, y, z);
    const cell = this.cells.get(key);
    this.cells.delete(key);
    if (!cell) return null;
    const ingredients = [...cell.ingredients.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return { ingredients, output: cloneOutput(cell.output) };
  }

  /**
   * 推进全部厨锅：有热源且食材恰好成一道菜时累计进度，到点出菜；
   * 没热源 / 食材对不上菜谱时进度清零（不会攒「半熟」进度）。
   * `onCooked` 供组装根在出菜瞬间发事件 / 播粒子（纯逻辑层不依赖事件服务）。
   */
  tick(
    dt: number,
    isHeated: (x: number, y: number, z: number) => boolean,
    onCooked?: (x: number, y: number, z: number, recipe: CookRecipe) => void,
  ): void {
    const step = Math.max(0, dt);
    for (const [key, cell] of this.cells) {
      const recipe = this.recipeOf(cell);
      if (!recipe) {
        cell.progress = 0;
        continue;
      }
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      if (!isHeated(x, y, z)) {
        cell.progress = 0;
        continue;
      }
      cell.progress += step;
      if (cell.progress < recipe.seconds) continue;
      cell.ingredients.clear();
      cell.output = { material: recipe.output, count: 1 };
      cell.progress = 0;
      onCooked?.(x, y, z, recipe);
    }
  }

  /** 丢掉材料仍未注册的锅内食材（注册完成后的兜底），返回降级数量 */
  degradeUnknown(isKnown: (material: string) => boolean, warnings: string[] = []): number {
    let degraded = 0;
    for (const [key, cell] of this.cells) {
      for (const name of [...cell.ingredients.keys()]) {
        if (isKnown(name)) continue;
        warnings.push(`厨锅 ${key} 的食材未注册：${name}（已取出）`);
        cell.ingredients.delete(name);
        degraded++;
      }
      if (cell.output && !isKnown(cell.output.material)) {
        warnings.push(`厨锅 ${key} 的出菜未注册：${cell.output.material}（已取出）`);
        cell.output = null;
        degraded++;
      }
      cell.progress = 0;
    }
    return degraded;
  }

  serialize(): PotSave[] {
    const out: PotSave[] = [];
    for (const [key, cell] of this.cells) {
      if (cell.ingredients.size === 0 && !cell.output) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      const ingredients = [...cell.ingredients.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      out.push({
        pos: [x, y, z],
        ingredients,
        output: cell.output ? [cell.output.material, cell.output.count] : null,
        progress: Math.round(cell.progress * 100) / 100,
      });
    }
    return out;
  }

  restore(list: readonly PotSave[]): void {
    for (const p of list) {
      const cell: PotCell = {
        ingredients: new Map(p.ingredients.map(([name, count]) => [name, count])),
        output: p.output ? { material: p.output[0], count: p.output[1] } : null,
        progress: p.progress,
      };
      this.cells.set(this.keyOf(p.pos[0], p.pos[1], p.pos[2]), cell);
    }
  }
}

/**
 * 载档时过滤厨锅快照：只保留「该坐标在存档差分里仍是厨锅」的条目。
 * 口径与 filterFurnaceSaves 一致：判据来自 `World.edits`，差分里没有该坐标时保留。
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
