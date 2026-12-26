/**
 * 箱子储物（纯逻辑层，不依赖 three.js / DOM / World）。
 *
 * 每个箱子是一个 27 格方块实体：槽位材料名沿用熔炉 / 汤锅口径（物品名或方块名，
 * 不带前缀），经 `serialize()` / `restore()` 随存档持久化；材料是否已注册由
 * `degradeUnknown` 在插件注册完成后兜底降级。
 */

/** 单箱格数（原版 27 格） */
export const CHEST_SLOTS = 27;
/** 单格堆叠上限（与背包堆叠上限 999 区分：箱内按原版 64 一叠） */
export const CHEST_STACK_LIMIT = 64;

/** 箱内一格：材料名 + 数量；空槽为 null */
export interface ChestSlot {
  material: string;
  count: number;
}

/** 单箱存档形态：槽位为 [材料名, 数量] 元组或 null */
export interface ChestSave {
  pos: [number, number, number];
  slots: ([string, number] | null)[];
  /**
   * P5-4：结构箱「已播种过初始战利品」标记。
   * 空箱默认不落盘，但结构箱必须留痕——否则玩家拿空后存档读档会再刷一次同样的战利品。
   */
  seeded?: boolean;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

const emptySlots = (): (ChestSlot | null)[] => Array.from({ length: CHEST_SLOTS }, () => null);

export class ChestStore {
  readonly cells = new Map<string, (ChestSlot | null)[]>();
  /** 结构箱播种痕迹（key 与 cells 同一口径）；空箱靠它避免读档重刷 */
  private readonly seededCells = new Set<string>();

  constructor(private readonly keyOf: (x: number, y: number, z: number) => string = cellKey) {}

  /** 该坐标的结构箱是否已经播种过初始战利品 */
  isSeeded(x: number, y: number, z: number): boolean {
    return this.seededCells.has(this.keyOf(x, y, z));
  }

  /** 标记结构箱已播种（幂等；内容由调用方写入） */
  markSeeded(x: number, y: number, z: number): void {
    this.seededCells.add(this.keyOf(x, y, z));
  }

  /** 取（必要时创建）某坐标箱子的 27 格槽位 */
  cell(x: number, y: number, z: number): (ChestSlot | null)[] {
    const key = this.keyOf(x, y, z);
    let c = this.cells.get(key);
    if (!c) {
      c = emptySlots();
      this.cells.set(key, c);
    }
    return c;
  }

  /** 只读查询：不存在时返回 null（不创建空箱） */
  peek(x: number, y: number, z: number): (ChestSlot | null)[] | null {
    return this.cells.get(this.keyOf(x, y, z)) ?? null;
  }

  /**
   * 存入材料：先并入同材料的未满槽，再占空槽；返回实际存入数量。
   * 非有限 / 非正数量返回 0。
   */
  put(x: number, y: number, z: number, material: string, count: number): number {
    if (!material || !Number.isFinite(count) || count <= 0) return 0;
    const slots = this.cell(x, y, z);
    let left = Math.floor(count);
    let moved = 0;
    // 先合并同类
    for (const slot of slots) {
      if (left <= 0) break;
      if (!slot || slot.material !== material || slot.count >= CHEST_STACK_LIMIT) continue;
      const n = Math.min(left, CHEST_STACK_LIMIT - slot.count);
      slot.count += n;
      left -= n;
      moved += n;
    }
    // 再占空槽
    for (let i = 0; i < slots.length && left > 0; i++) {
      if (slots[i]) continue;
      const n = Math.min(left, CHEST_STACK_LIMIT);
      slots[i] = { material, count: n };
      left -= n;
      moved += n;
    }
    return moved;
  }

  /** 取走指定槽位的整叠内容；空槽 / 越界返回 null */
  takeSlot(x: number, y: number, z: number, index: number): ChestSlot | null {
    if (!Number.isInteger(index) || index < 0 || index >= CHEST_SLOTS) return null;
    const slots = this.peek(x, y, z);
    if (!slots) return null;
    const slot = slots[index];
    if (!slot) return null;
    slots[index] = null;
    return slot;
  }

  /** 箱子被挖掉：释放该坐标状态并返回全部内容（供掉落） */
  takeAll(x: number, y: number, z: number): (ChestSlot | null)[] {
    const key = this.keyOf(x, y, z);
    const slots = this.cells.get(key);
    this.cells.delete(key);
    // 方块已被破坏，播种痕迹一并失效（该坐标若被重放箱子，编辑差分会拦住补货）
    this.seededCells.delete(key);
    return slots ?? [];
  }

  /**
   * 注册完成后的兜底：未注册材料清空（返回降级条数）。
   * 与熔炉 / 汤锅同口径：**必须在插件注册完成之后调用**。
   */
  degradeUnknown(isKnown: (material: string) => boolean, warnings: string[] = []): number {
    let degraded = 0;
    for (const [key, slots] of this.cells) {
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (!slot || isKnown(slot.material)) continue;
        warnings.push(`箱子 ${key} 第 ${i + 1} 格材料未注册：${slot.material}（已清空）`);
        slots[i] = null;
        degraded++;
      }
    }
    return degraded;
  }

  serialize(): ChestSave[] {
    const out: ChestSave[] = [];
    for (const [key, slots] of this.cells) {
      const seeded = this.seededCells.has(key);
      // 空箱默认不落盘；播种过的结构箱例外（留痕防读档重刷）
      if (!seeded && !slots.some((s) => s)) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      out.push({
        pos: [x, y, z],
        slots: slots.map((s) => (s ? [s.material, s.count] : null)),
        ...(seeded ? { seeded: true as const } : {}),
      });
    }
    return out;
  }

  restore(list: readonly ChestSave[]): void {
    for (const c of list) {
      const key = this.keyOf(c.pos[0], c.pos[1], c.pos[2]);
      const slots = emptySlots();
      for (let i = 0; i < Math.min(slots.length, c.slots.length); i++) {
        const s = c.slots[i];
        if (s) slots[i] = { material: s[0], count: s[1] };
      }
      this.cells.set(key, slots);
      if (c.seeded) this.seededCells.add(key);
    }
  }
}

/**
 * 载档时过滤箱子快照：只保留「该坐标在存档差分里仍是箱子」的条目。
 * 判据必须来自存档差分（`World.edits`），不能用 `world.getBlock`（载档时区块尚未生成）。
 */
export function filterChestSaves(
  cells: readonly ChestSave[],
  edits: ReadonlyMap<string, number>,
  chestId: number | undefined,
  keyOf: (x: number, y: number, z: number) => string = cellKey,
): ChestSave[] {
  return cells.filter((c) => {
    const id = edits.get(keyOf(c.pos[0], c.pos[1], c.pos[2]));
    return id === undefined || id === chestId;
  });
}
