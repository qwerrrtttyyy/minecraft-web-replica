/**
 * 凋落物循环（v1.6.0-beta.4）——纯数据 + 纯函数，不依赖 World / DOM / three.js。
 *
 * 生态闭环：植物生长 / 凋零 → 脚下土壤沉积凋落物 → 经过若干拍分解 → 养分回田。
 * 调用方（插件）订阅 plant:grow 事件沉积，并在植物随机刻里推进分解；
 * 本模块只负责状态转移，绝不触碰世界或存档，因此可被快照编译后直接用 Node 回归。
 *
 * 全部操作返回新对象，不修改入参：插件与测试都能安全地保留上一拍快照做对照。
 */

import { LITTER } from '../core/tuning';

export interface LitterDeposit {
  /** 凋落物所在土壤格（植物脚下的 y-1） */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 来源方块注册名，便于调试 / 区分来源 */
  readonly source: string;
  /** 当前堆积量，1 ~ LITTER_MAX_AMOUNT */
  readonly amount: number;
  /** 已经历的分解拍数 */
  readonly age: number;
}

export interface LitterField {
  readonly deposits: readonly LitterDeposit[];
}

export interface RipenedLitter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 本批分解完成的养分总量 */
  readonly nutrient: number;
}

export interface LitterTickResult {
  readonly field: LitterField;
  readonly ripened: readonly RipenedLitter[];
}

/** 分解所需拍数（插件每拍推进一次） */
export const LITTER_DECAY_TICKS = LITTER.decayTicks;
/** 每单位凋落物归还的养分 */
export const LITTER_NUTRIENT_PER_UNIT = LITTER.nutrientPerUnit;
/** 同一格 + 同一来源的堆积上限，防止长期不分解时无限增长 */
export const LITTER_MAX_AMOUNT = LITTER.maxAmount;

export function emptyLitter(): LitterField {
  return { deposits: [] };
}

/** 沉积凋落物；同格同来源合并（上限截断），不同来源各自独立腐败 */
export function addLitter(
  field: LitterField,
  x: number,
  y: number,
  z: number,
  source: string,
  amount = 1,
): LitterField {
  if (!Number.isFinite(amount) || amount <= 0) return field;
  const idx = field.deposits.findIndex((d) => d.x === x && d.y === y && d.z === z && d.source === source);
  if (idx < 0) {
    return {
      deposits: [...field.deposits, { x, y, z, source, amount: Math.min(LITTER_MAX_AMOUNT, amount), age: 0 }],
    };
  }
  const deposits = field.deposits.slice();
  const d = deposits[idx];
  deposits[idx] = {
    ...d,
    amount: Math.min(LITTER_MAX_AMOUNT, d.amount + amount),
    // age 不重置：持续生长不会让旧凋落物永远不分解
  };
  return { deposits };
}

/** 推进全部凋落物若干拍；分解完成的批次进入 ripened 并从田里移除 */
export function tickLitter(field: LitterField, ticks = 1): LitterTickResult {
  return advance(field, ticks, () => true);
}

/** 只推进指定土壤格的凋落物（插件规则按植物所在格调用） */
export function tickLitterAt(field: LitterField, x: number, y: number, z: number, ticks = 1): LitterTickResult {
  return advance(field, ticks, (d) => d.x === x && d.y === y && d.z === z);
}

function advance(field: LitterField, ticks: number, match: (d: LitterDeposit) => boolean): LitterTickResult {
  if (!Number.isFinite(ticks) || ticks <= 0) return { field, ripened: [] };
  const deposits: LitterDeposit[] = [];
  const ripened: RipenedLitter[] = [];
  for (const d of field.deposits) {
    if (!match(d)) {
      deposits.push(d);
      continue;
    }
    const age = d.age + ticks;
    if (age >= LITTER_DECAY_TICKS) {
      ripened.push({ x: d.x, y: d.y, z: d.z, nutrient: d.amount * LITTER_NUTRIENT_PER_UNIT });
    } else {
      deposits.push({ ...d, age });
    }
  }
  return { field: { deposits }, ripened };
}

/**
 * 单格循环一步：推进分解并把成熟批次交给 enrich 回调回田。
 * 插件把它包成 PlantRule 时 enrich 即 PlantRuleContext.enrichSoil。
 */
export function cycleLitterAt(
  field: LitterField,
  x: number,
  y: number,
  z: number,
  enrich: (nutrient: number) => void,
  ticks = 1,
): LitterField {
  const result = tickLitterAt(field, x, y, z, ticks);
  for (const r of result.ripened) enrich(r.nutrient);
  return result.field;
}

export function litterCount(field: LitterField): number {
  return field.deposits.length;
}

export function litterAmountAt(field: LitterField, x: number, y: number, z: number): number {
  let total = 0;
  for (const d of field.deposits) {
    if (d.x === x && d.y === y && d.z === z) total += d.amount;
  }
  return total;
}
