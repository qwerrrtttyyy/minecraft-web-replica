import type { Difficulty } from '../core/tuning';

/** 目标类型。 */
export type GoalKind =
  | 'attack'
  | 'shade'
  | 'flee'
  | 'search'
  | 'eat'
  | 'forage'
  | 'home'
  | 'sleep'
  | 'social'
  | 'follow'
  | 'wander'
  | 'custom';

/** 一个目标。 */
export interface Goal {
  kind: GoalKind;
  /** 效用分：越高越优先 */
  score: number;
  /** 目标点（如最后已知位置 / 家 / 食物） */
  target?: { x: number; y: number; z: number };
  /** 目标有效期（秒），到期后重新评估 */
  ttl: number;
}

/** 打分输入（由感知 + 记忆 + 实体状态汇总）。 */
export interface GoalInput {
  mobType: string;
  difficulty: Difficulty;
  hp: number;
  maxHp: number;
  playerDistance: number;
  playerVisible: boolean;
  playerDead: boolean;
  heardPlayer: boolean;
  /** 威胁记忆置信度 0~1 */
  threatConfidence: number;
  lastKnownPos?: { x: number; y: number; z: number };
  hazard: { hazardNear: boolean; fallRisk: number; inWater: boolean };
  daylight: number;
  nearbyCount: number;
  /** 饥饿度 0（饱）~1（饿），没有该机制时留空 */
  hunger?: number;
  /** 是否幼体：被动幼崽优先跟随成年同类（P5-10） */
  baby?: boolean;
}

/** 敌对生物类型：这些类型才有战斗 / 避险目标。 */
const HOSTILE_TYPES = new Set(['zombie', 'skeleton', 'creeper', 'spider']);

/**
 * 目标效用打分。
 *
 * 返回按分数降序排列的目标列表；调用方用 selectGoal 做带迟滞的选择。
 */
export function scoreGoals(input: GoalInput): Goal[] {
  const goals: Goal[] = [];
  const hostile = HOSTILE_TYPES.has(input.mobType);
  const peaceful = input.difficulty === 'peaceful';
  const hpRatio = input.maxHp > 0 ? input.hp / input.maxHp : 1;

  // 战斗：看得见才打；听得见也能触发「朝声源靠近」
  if (hostile && !peaceful && !input.playerDead) {
    let attack = 0;
    if (input.playerVisible) {
      attack = 55 + 35 * Math.max(0, 1 - input.playerDistance / 32);
    } else if (input.heardPlayer && input.playerDistance < 24) {
      attack = 20;
    }
    if (attack > 0) goals.push({ kind: 'attack', score: attack, ttl: 0.5 });
  }

  // 避险：血量低 / 附近危险 / 脚下悬空
  if (hostile && !peaceful) {
    let flee = 0;
    if (hpRatio < 0.35) flee += 55;
    if (input.hazard.hazardNear) flee += 45;
    if (input.hazard.fallRisk > 0.5) flee += 20;
    if (flee > 0 && (input.playerVisible || input.playerDistance < 20)) {
      goals.push({ kind: 'flee', score: flee, ttl: 0.4 });
    }
  }

  // 白天躲阴凉：敌对生物在烈日下会燃烧，白天不再贴脸追击
  if (hostile && !peaceful && input.daylight > 0.7) {
    goals.push({ kind: 'shade', score: 45, ttl: 2 });
  }

  // 搜索：看得见但记不住 → 去最后已知位置找
  if (hostile && !peaceful && !input.playerVisible && input.threatConfidence > 0 && input.lastKnownPos) {
    goals.push({
      kind: 'search',
      score: 30 + 30 * input.threatConfidence,
      target: input.lastKnownPos,
      ttl: 2,
    });
  }

  // 进食 / 觅食：被动生物
  if (!hostile) {
    const hunger = input.hunger ?? 0;
    if (hunger > 0.2) {
      goals.push({ kind: 'eat', score: 25 + 40 * hunger, ttl: 4 });
      goals.push({ kind: 'forage', score: 20 + 30 * hunger, ttl: 4 });
    } else {
      goals.push({ kind: 'forage', score: 12, ttl: 4 });
    }
    // 夜晚回家、白天休息
    const night = input.daylight < 0.35;
    if (night) {
      goals.push({ kind: 'home', score: 30, ttl: 6 });
      goals.push({ kind: 'sleep', score: 18, ttl: 6 });
    } else {
      goals.push({ kind: 'sleep', score: 12, ttl: 6 });
    }
    // 群体社交
    goals.push({ kind: 'social', score: input.nearbyCount > 0 ? 15 + 5 * Math.min(input.nearbyCount, 3) : 5, ttl: 4 });
    // 幼崽跟随：压过觅食 / 回家 / 社交，幼崽先认亲再干活
    if (input.baby) goals.push({ kind: 'follow', score: 40, ttl: 1 });
  }

  // 游荡：兜底目标，永远存在
  goals.push({ kind: 'wander', score: 10, ttl: 1 });

  goals.sort((a, b) => b.score - a.score);
  return goals;
}

/**
 * 带迟滞的目标选择。
 *
 * 新目标的分数必须超过当前目标的 hysteresis 倍才切换，
 * 避免两个分数接近的目标让生物来回抖动。
 */
export function selectGoal(scored: Goal[], current: Goal | null, hysteresis = 1.15): Goal | null {
  if (scored.length === 0) return null;
  const best = scored[0];
  if (!current) return best;
  if (best.kind === current.kind) return best;
  if (best.score > current.score * hysteresis) return best;
  return current;
}
