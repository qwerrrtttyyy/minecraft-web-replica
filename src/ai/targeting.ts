import type { Vec3 } from './sensors';

/** 战斗目标候选。 */
export interface ThreatCandidate {
  id: number;
  pos: Vec3;
  distance: number;
  hp: number;
  maxHp: number;
  /** 当前是否真的看得见 */
  visible: boolean;
}

/** 目标选择权重。 */
export interface TargetWeights {
  /** 距离权重（越近越高） */
  distance?: number;
  /** 血量权重（血少的目标优先） */
  hp?: number;
  /** 可见性权重（看得见的优先） */
  visible?: number;
}

const DEFAULT_WEIGHTS: Required<TargetWeights> = { distance: 1, hp: 0.6, visible: 1.2 };

/**
 * 战斗目标选择。
 *
 * 综合「距离近 / 血量低 / 当前可见」三项打分；
 * 不可见的候选仍可参与（记忆中的位置），但显著降权。
 */
export function pickTarget(candidates: ThreatCandidate[], weights: TargetWeights = {}): ThreatCandidate | null {
  if (candidates.length === 0) return null;
  const w = { ...DEFAULT_WEIGHTS, ...weights };
  let best: ThreatCandidate | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const c of candidates) {
    const distScore = Math.max(0, 1 - c.distance / 32);
    const hpScore = c.maxHp > 0 ? Math.max(0, 1 - c.hp / c.maxHp) : 0.5;
    const visibleScore = c.visible ? 1 : 0.25;
    const score = w.distance * distScore + w.hp * hpScore + w.visible * visibleScore;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}
