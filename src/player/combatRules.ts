import { COMBAT } from '../core/tuning';
import { equipmentDef } from './equipment';

/**
 * 战斗核心规则（1.7.0-alpha.1「带上兵甲」PR-1，纯逻辑层）。
 *
 * 口径对齐 Java 版但简化数值：蓄力伤害系数、暴击条件、击退强度、横扫系数。
 * 玩家侧只调用这里，UI / 实体表现不参与计算。
 */

/** 蓄力完成度 p（0~1）→ 伤害系数：floor + (1-floor) * p^curve（Java 版二次曲线） */
export function chargeScale(charge: number): number {
  const p = Math.max(0, Math.min(1, charge));
  return COMBAT.chargeFloor + (1 - COMBAT.chargeFloor) * p ** COMBAT.chargeCurve;
}

/** 手持武器的完整攻击冷却（秒）；徒手 / 未知物品用基准值 */
export function attackTimeOf(toolId: string | null | undefined): number {
  if (!toolId) return COMBAT.baseAttackTime;
  return equipmentDef(toolId)?.attackTime ?? COMBAT.baseAttackTime;
}

/** 手持武器的近战击退倍率；徒手 / 非武器为 1 */
export function knockbackOf(toolId: string | null | undefined): number {
  if (!toolId) return 1;
  return equipmentDef(toolId)?.knockback ?? 1;
}

export interface CriticalContext {
  onGround: boolean;
  /** 竖直速度（y 分量），下落时为负 */
  velY: number;
  inWater: boolean;
  sneaking: boolean;
  flying: boolean;
}

/**
 * 暴击（会心一击）条件：空中下落、未入水、未潜行、未飞行。
 * Java 版还要求未骑乘 / 未失明，本项目暂无对应状态，留待后续机制补足。
 */
export function isCritical(c: CriticalContext): boolean {
  return !c.onGround && c.velY < 0 && !c.inWater && !c.sneaking && !c.flying;
}

/** 横扫伤害系数：0 级不触发；1 / 2 / 3 级对齐 Java 版 50% / 65% / 75% */
export function sweepMultiplier(level: number): number {
  if (level <= 0) return 0;
  if (level === 1) return 0.5;
  if (level === 2) return 0.65;
  return 0.75;
}

/**
 * 合并「装备基础横扫等级」与「横扫之刃附魔等级」（P5-5）。
 *
 * 与 P5-6（附魔接入伤害结算）的接口约定：
 * - 本函数只认一个非负整数入参，来源由调用方决定；
 * - Player 从 `EnchantState.enchantMap('i:' + toolId)['sweeping_edge']` 读取等级，缺省按 0；
 * - 两者取较大值（原版装备自带横扫时附魔为覆盖而非叠加；当前装备基础值均为 0）。
 * 非法 / 负数 / NaN 一律按 0 处理。
 */
export function resolveSweepLevel(
  baseLevel: number | null | undefined,
  enchantLevel: number | null | undefined,
): number {
  const base = Number.isFinite(baseLevel) ? Math.max(0, Math.floor(baseLevel as number)) : 0;
  const enchant = Number.isFinite(enchantLevel) ? Math.max(0, Math.floor(enchantLevel as number)) : 0;
  return Math.max(base, enchant);
}

/**
 * 一次攻击的横扫结算（P5-2）：把主目标周围的候选按「距离 + 竖直 + 面向」过滤，
 * 再按 `sweepMultiplier` 比例扣血。
 *
 * 语义（全部为纯几何，无随机、无时间）：
 * - 以**主目标**为中心取水平半径 / 竖直容差（Java 口径的「目标周围多实体」）；
 * - 候选必须落在玩家面向的前半球内（`origin` 是玩家位置，`facing*` 为水平单位向量）；
 * - 排除主目标本身；按 id 去重，一次攻击同一实体只命中一次；
 * - 死亡 / 不可被击中状态由调用方（Player）预先过滤，本函数不感知实体生命周期。
 */

/** 扫描几何只需要实体的稳定 id 与脚底坐标（规则层不感知 Entity / Vector3） */
export interface SweepCandidate {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 把实体列表投影成扫描用的轻量候选，并保留 id → 实体回查 */
export function sweepProbesOf<T extends { id: number; pos: { x: number; y: number; z: number } }>(
  list: readonly T[],
): { probes: SweepCandidate[]; byId: Map<number, T> } {
  const byId = new Map<number, T>();
  const probes: SweepCandidate[] = [];
  for (const item of list) {
    if (byId.has(item.id)) continue;
    byId.set(item.id, item);
    probes.push({ id: item.id, x: item.pos.x, y: item.pos.y, z: item.pos.z });
  }
  return { probes, byId };
}

export interface SweepFilterOptions {
  /** 主目标到候选的水平半径上限（格），含边界 */
  readonly radius: number;
  /** 与主目标的竖直距离上限（格），含边界 */
  readonly vertical: number;
  /** 玩家原点（水平坐标，供面向判定） */
  readonly originX: number;
  readonly originZ: number;
  /** 玩家水平朝向（单位向量，取 viewDirection 的 x/z） */
  readonly facingX: number;
  readonly facingZ: number;
  /** 面向阈值为 cos(半弧)：点积 ≥ arcCos 视为正面 */
  readonly arcCos: number;
}

const SWEEP_EPS = 1e-9;

/** 过滤出本次攻击实际会被横扫命中的实体（保持输入顺序，便于表现层复现） */
export function sweepTargets<T extends SweepCandidate>(
  main: SweepCandidate,
  candidates: readonly T[],
  opts: SweepFilterOptions,
): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  const faceLen = Math.hypot(opts.facingX, opts.facingZ);
  for (const c of candidates) {
    // 主目标只吃主伤害；重复 id 只结算一次
    if (c.id === main.id || seen.has(c.id)) continue;
    seen.add(c.id);

    const dx = c.x - main.x;
    const dz = c.z - main.z;
    if (Math.hypot(dx, dz) > opts.radius + SWEEP_EPS) continue;
    if (Math.abs(c.y - main.y) > opts.vertical + SWEEP_EPS) continue;

    const vx = c.x - opts.originX;
    const vz = c.z - opts.originZ;
    const vLen = Math.hypot(vx, vz);
    if (vLen <= SWEEP_EPS || faceLen <= SWEEP_EPS) continue;
    const dot = (vx * opts.facingX + vz * opts.facingZ) / (vLen * faceLen);
    if (dot < opts.arcCos - SWEEP_EPS) continue;

    out.push(c);
  }
  return out;
}

/** 横扫伤害 = 主伤害 × 系数；0 级返回 0（调用方据此跳过整个表现链） */
export function sweepDamage(mainDamage: number, level: number): number {
  const mult = sweepMultiplier(level);
  return mult <= 0 ? 0 : mainDamage * mult;
}
