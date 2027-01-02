/**
 * 熔炉烧炼系统（纯逻辑层，不依赖 three.js 与 DOM）。
 *
 * 每台熔炉是一个「方块实体」：输入 / 燃料 / 输出三槽 + 剩余燃料与烧炼进度，
 * 由游戏主循环 tick(dt) 驱动，状态经 serialize()/restore() 随存档持久化。
 * 数值与原版对齐：每件物品烧炼 10 秒；煤 / 木炭可烧 8 件，木板 / 原木 1.5 件，木棍 0.5 件。
 */

import { type ContentRegistry, createRegistry } from '../core/registry';
import type { Stack, SurvivalState } from './survival';

/** 烧炼一件物品所需秒数（原版 10s） */
export const SMELT_SECONDS = 10;

/** 烧炼配方：输入材料名（方块名或物品名）→ 输出材料名（物品名或方块名，经 addDrop 解析） */
export const SMELT_RECIPES: Record<string, string> = {
  raw_iron: 'iron_ingot',
  raw_gold: 'gold_ingot',
  raw_copper: 'copper_ingot',
  raw_silver: 'silver_ingot',
  raw_tin: 'tin_ingot',
  // 铜矿工艺：孔雀石矿石可直接入炉炼铜（原矿路线的补充，产出与粗铜一致）
  malachite_ore: 'copper_ingot',
  sand: 'glass',
  // 沙漠与绿洲：沙丘沙熔铸成沙玻璃（半透明透光建材）
  dune_sand: 'sand_glass',
  sandstone: 'smooth_sandstone',
  oak_log: 'charcoal',
  birch_log: 'charcoal',
  spruce_log: 'charcoal',
  acacia_log: 'charcoal',
  cherry_log: 'charcoal',
  porkchop: 'cooked_porkchop',
  beef: 'cooked_beef',
  cobblestone: 'stone',
  rabbit_meat: 'cooked_rabbit',
  // 深邃之海：鱼肉可烤；海带块作燃料（压实海藻，燃烧效率高于单株）
  cod: 'cooked_cod',
  salmon: 'cooked_salmon',
  // 热带风光：蟹腿可烤
  crab_leg: 'cooked_crab_leg',
  // 荒芜的大陆：枯木烧成木炭（荒芜大陆的燃料闭环）；骨片磨成骨粉
  dead_log: 'charcoal',
  bone_shard: 'bone_meal',
  // 1.7.0 大陆：鹿肉 / 野牛肉可烤熟
  venison: 'cooked_venison',
  bison_meat: 'cooked_bison_meat',
  // 原版体验还原工程 PR-5：土豆烤熟（营火「直接烤」共用同一张表）
  potato: 'baked_potato',
  // 1.6.12 行星式内容更新：粗星铁炼成星铁锭；星砂熔成星璃；陨渣烧出陨击玻璃
  raw_star_iron: 'star_ingot',
  starry_sand: 'star_glass',
  meteor_slag: 'crater_glass',
  // 1.6.13 溶洞更新：石灰岩煅烧成方解石；钙华磨光；滴石岩烧成钙华
  limestone: 'calcite',
  travertine: 'polished_travertine',
  dripstone_block: 'travertine',
  // 「生存模式更新」（v1.6.14）：湿海绵入炉复原为干海绵，形成可复用吸水链
  wet_sponge: 'sponge',
  // 1.6.14 岩浆湖洞与熔岩喷涌：熔岩石冷却成黑石
  lava_stone: 'blackstone',
};

/** 燃料表：燃料可烧炼的物品件数（原版比例） */
export const FUEL_UNITS: Record<string, number> = {
  coal: 8,
  charcoal: 8,
  oak_planks: 1.5,
  spruce_planks: 1.5,
  birch_planks: 1.5,
  acacia_planks: 1.5,
  oak_log: 1.5,
  birch_log: 1.5,
  spruce_log: 1.5,
  acacia_log: 1.5,
  cherry_log: 1.5,
  crafting_table: 1.5,
  bookshelf: 1.5,
  stick: 0.5,
  kelp_block: 2,
  // 荒芜的大陆：枯木同温带木材质燃效率
  dead_log: 1.5,
  dead_planks: 1.5,
};

/** 熔炼条目：`id` 是输入材料名，`output` 是产物材料名 */
export interface SmeltEntry {
  id: string;
  output: string;
}

/** 燃料条目：`id` 是燃料材料名，`units` 是可烧炼的物品件数 */
export interface FuelEntry {
  id: string;
  units: number;
}

/**
 * 熔炼 / 燃料注册表。内置表在模块加载时登记，mod 经 CraftAPI.registerSmelt /
 * registerFuel 追加；查询一律走注册表，不再读模块加载期的静态快照——
 * 否则 mod 材料永远进不了白名单。
 */
export const smeltRegistry: ContentRegistry<SmeltEntry> = createRegistry<SmeltEntry>({
  kind: '熔炼配方',
  seed: Object.entries(SMELT_RECIPES).map(([id, output]) => ({ id, output })),
});

export const fuelRegistry: ContentRegistry<FuelEntry> = createRegistry<FuelEntry>({
  kind: '燃料',
  seed: Object.entries(FUEL_UNITS).map(([id, units]) => ({ id, units })),
});

export const smeltOutputOf = (material: string): string | null => smeltRegistry.get(material)?.output ?? null;
export const fuelUnitsOf = (material: string): number => fuelRegistry.get(material)?.units ?? 0;

/**
 * 槽位材料白名单（存档校验用）：可作输入 / 燃料的材料，以及任何熔炼产物。
 * 运行时查询注册表，mod 注册的条目立刻生效。
 */
export const isKnownMaterial = (material: string): boolean => {
  if (smeltRegistry.has(material) || fuelRegistry.has(material)) return true;
  for (const entry of smeltRegistry.all()) if (entry.output === material) return true;
  return false;
};

/** 三槽结构：熔炉运行时 cell 与存档 cell 共用这一段形状 */
export interface FurnaceSlots {
  input: Slot | null;
  fuel: Slot | null;
  output: Slot | null;
}

/**
 * 把未注册材料的槽位降级为空槽，返回降级数量。
 *
 * 调用时机是硬约束：**必须等插件注册完成之后**。载档时 registry 里还没有 mod 条目，
 * 此时调用会把 mod 材料误判成未知并清空，随后的自动保存会把清空固化进存档（丢档）。
 * 组装根的做法是：载档只做结构校验 → 注册完成 → 再跑一次降级。
 */
export function dropUnknownSlots(slots: FurnaceSlots, label: string, warnings: string[] = []): number {
  let degraded = 0;
  for (const key of ['input', 'fuel', 'output'] as const) {
    const slot = slots[key];
    if (!slot || isKnownMaterial(slot.material)) continue;
    warnings.push(`${label} 的 ${key} 槽材料未注册：${slot.material}（已降级为空槽）`);
    slots[key] = null;
    degraded++;
  }
  return degraded;
}

/** 三槽中的一格：材料名 + 数量；空槽为 null */
export interface Slot {
  material: string;
  count: number;
}

/** 单台熔炉的运行时状态（进度 / 燃烧用秒计量） */
export interface FurnaceCell {
  input: Slot | null;
  fuel: Slot | null;
  output: Slot | null;
  /** 剩余燃烧秒数 */
  burn: number;
  /** 本次点燃的总秒数（用于 UI 火焰比例） */
  burnMax: number;
  /** 当前输入的烧炼进度秒数 */
  progress: number;
}

const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** 存档形态：进度等连续值取整到 0.01s，输出材料名加 i: / b: 前缀由调用方还原 */
export interface FurnaceSave {
  pos: [number, number, number];
  input: [string, number] | null;
  fuel: [string, number] | null;
  output: [string, number] | null;
  burn: number;
  burnMax: number;
  progress: number;
}

const cloneSlot = (s: Slot | null): Slot | null => (s ? { ...s } : null);

export class Smelting {
  readonly cells = new Map<string, FurnaceCell>();

  constructor(private readonly keyOf: (x: number, y: number, z: number) => string = cellKey) {}

  cell(x: number, y: number, z: number): FurnaceCell {
    const key = this.keyOf(x, y, z);
    let c = this.cells.get(key);
    if (!c) {
      c = { input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 };
      this.cells.set(key, c);
    }
    return c;
  }

  /**
   * 只读探测：该坐标的熔炉是否正在燃烧（不创建也不缓存 cell）。
   *
   * 与 `cell()` 的关键区别是**不写入**：`cell()` 缺省会创建空 cell 并插入 `cells`。
   * 逐格热源探测（温暖系统的立方扫描）若误用 `cell()`，会让 `cells` 随扫描坐标无限膨胀，
   * 且每格多一次字符串键与对象分配——这正是温暖系统尖峰的来源。
   */
  heatAt(x: number, y: number, z: number): boolean {
    const c = this.cells.get(this.keyOf(x, y, z));
    return c !== undefined && c.burn > 0;
  }

  /** 是否存在任意正在燃烧的熔炉（供逐格热源探测做廉价预筛：无炉在烧时直接跳过查表） */
  get hasBurning(): boolean {
    if (this.cells.size === 0) return false;
    for (const c of this.cells.values()) if (c.burn > 0) return true;
    return false;
  }

  /** 释放某坐标的熔炉状态（方块被挖掉时调用，返回其三槽内容供掉落） */
  take(x: number, y: number, z: number): (Slot | null)[] {
    const key = this.keyOf(x, y, z);
    const c = this.cells.get(key);
    this.cells.delete(key);
    return c ? [c.input, c.fuel, c.output] : [null, null, null];
  }

  /**
   * 统一校验 / 扣背包 / 加燃料：把背包里 count 个燃料移入燃料槽。
   * material 为燃料的材料名（木板 / 原木等方块燃料由调用方先解析出对应 Stack）。
   * 返回实际移入的数量；非燃料物品返回 0。
   */
  putFuelFrom(
    survival: SurvivalState,
    x: number,
    y: number,
    z: number,
    material: string,
    count: number,
    stack: Stack,
  ): number {
    const units = fuelUnitsOf(material);
    if (units <= 0 || count <= 0) return 0;
    const have = survival.countStack(stack);
    if (have <= 0) return 0;
    const n = Math.min(count, have);
    const cell = this.cell(x, y, z);
    if (cell.fuel && cell.fuel.material !== material) return 0;
    if (!survival.consume(stack, n)) return 0;
    if (cell.fuel) cell.fuel.count += n;
    else cell.fuel = { material, count: n };
    return n;
  }

  /**
   * 把 count 个材料移入输入槽（需是可烧炼材料）。
   * material 形如 'item:raw_iron'（物品）或方块名（沙子 / 原木）；
   * 方块在背包按数字 id 存，调用方须先经 materialToStack 解析出对应 Stack。
   */
  putInput(
    survival: SurvivalState,
    x: number,
    y: number,
    z: number,
    material: string,
    count: number,
    stack: Stack,
  ): number {
    if (smeltOutputOf(material) === null || count <= 0) return 0;
    const have = survival.countStack(stack);
    if (have <= 0) return 0;
    const n = Math.min(count, have);
    const cell = this.cell(x, y, z);
    if (cell.input && cell.input.material !== material) return 0;
    if (!survival.consume(stack, n)) return 0;
    if (cell.input) cell.input.count += n;
    else cell.input = { material, count: n };
    return n;
  }

  /**
   * 注册完成后的兜底：丢弃材料仍未注册的槽位（返回降级数量）。
   * 必须由组装根在插件注册之后调用，不能在载档时调用。
   */
  degradeUnknownSlots(warnings: string[] = []): number {
    let degraded = 0;
    for (const [key, cell] of this.cells) degraded += dropUnknownSlots(cell, `熔炉 ${key}`, warnings);
    return degraded;
  }

  /** 取走输出槽全部内容进背包；返回是否取到了东西 */
  takeOutput(survival: SurvivalState, x: number, y: number, z: number): boolean {
    const cell = this.cell(x, y, z);
    if (!cell.output) return false;
    // addDrop 统一解析：item 名走 addItem，方块名（glass 等）走 addBlock
    const taken = survival.addDrop(cell.output.material, cell.output.count);
    if (taken) cell.output = null;
    return taken;
  }

  /** 推进全部熔炉：燃烧消耗、进度推进、产出结算 */
  tick(dt: number) {
    const step = Math.max(0, dt);
    for (const cell of this.cells.values()) this.tickCell(cell, step);
  }

  private tickCell(cell: FurnaceCell, dt: number) {
    const outMaterial = cell.input ? smeltOutputOf(cell.input.material) : null;
    // 输出槽已满（999 与背包堆叠上限一致）或已堆异型产物时暂停烧炼，燃料照烧
    const outputHasRoom = !cell.output || (cell.output.material === outMaterial && cell.output.count < 999);
    const canSmelt = !!outMaterial && outputHasRoom;
    if (canSmelt && cell.burn <= 0 && cell.fuel) {
      // 点燃：消耗 1 个燃料，按其可烧件数换算燃烧秒数
      const units = fuelUnitsOf(cell.fuel.material);
      cell.fuel.count -= 1;
      if (cell.fuel.count <= 0) cell.fuel = null;
      cell.burn = units * SMELT_SECONDS;
      cell.burnMax = cell.burn;
    }
    if (cell.burn > 0) {
      cell.burn = Math.max(0, cell.burn - dt);
      if (canSmelt && outMaterial) {
        cell.progress += dt;
        if (cell.progress >= SMELT_SECONDS) {
          cell.progress = 0;
          cell.input!.count -= 1;
          if (cell.input!.count <= 0) cell.input = null;
          if (cell.output) cell.output.count += 1;
          else cell.output = { material: outMaterial, count: 1 };
        }
      } else {
        // 空烧（无可烧输入）：进度归零，燃料照烧
        cell.progress = 0;
      }
    } else {
      cell.progress = 0;
    }
  }

  serialize(): FurnaceSave[] {
    const round = (n: number) => Math.round(n * 100) / 100;
    const slot = (s: Slot | null): [string, number] | null => (s ? [s.material, s.count] : null);
    const out: FurnaceSave[] = [];
    for (const [key, c] of this.cells) {
      if (!c.input && !c.fuel && !c.output && c.burn <= 0) continue;
      const [x, y, z] = key.split(',').map(Number) as [number, number, number];
      out.push({
        pos: [x, y, z],
        input: slot(c.input),
        fuel: slot(c.fuel),
        output: slot(c.output),
        burn: round(c.burn),
        burnMax: round(c.burnMax),
        progress: round(c.progress),
      });
    }
    return out;
  }

  restore(list: FurnaceSave[]) {
    for (const f of list) {
      const key = this.keyOf(f.pos[0], f.pos[1], f.pos[2]);
      const slotOf = (s: [string, number] | null): Slot | null => (s ? { material: s[0], count: s[1] } : null);
      this.cells.set(key, {
        input: slotOf(f.input),
        fuel: slotOf(f.fuel),
        output: slotOf(f.output),
        burn: f.burn,
        burnMax: f.burnMax,
        progress: f.progress,
      });
    }
  }
}

export const slotClone = cloneSlot;

/**
 * 载档时过滤熔炉快照：只保留「该坐标在存档差分里仍是熔炉」的条目。
 *
 * 判据必须来自存档差分（`World.edits`），不能用 `world.getBlock`——载档时区块还没生成，
 * getBlock 一律返回 air，用它过滤会把所有熔炉都丢掉（槽位内容直接丢档）。
 * 差分里没有该坐标（插件 decorate 放的炉子等）时保留，宁可留一个无害的幽灵炉，
 * 也不静默吞掉玩家物品。
 */
export function filterFurnaceSaves(
  cells: readonly FurnaceSave[],
  edits: ReadonlyMap<string, number>,
  furnaceId: number | undefined,
  keyOf: (x: number, y: number, z: number) => string = cellKey,
): FurnaceSave[] {
  return cells.filter((f) => {
    const id = edits.get(keyOf(f.pos[0], f.pos[1], f.pos[2]));
    return id === undefined || id === furnaceId;
  });
}
