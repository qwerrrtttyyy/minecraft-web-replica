/**
 * 目标层回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：效用打分（战斗 / 避险 / 躲阴凉 / 搜索 / 觅食 / 游荡）、难度门禁、迟滞防抖。
 */
import { describe, expect, it } from 'vitest';
import { type GoalInput, scoreGoals, selectGoal } from '../src/ai/goals';

function input(over: Partial<GoalInput> = {}): GoalInput {
  return {
    mobType: 'zombie',
    difficulty: 'normal',
    hp: 10,
    maxHp: 10,
    playerDistance: 8,
    playerVisible: true,
    playerDead: false,
    heardPlayer: false,
    threatConfidence: 0,
    hazard: { hazardNear: false, fallRisk: 0, inWater: false },
    daylight: 0.2,
    nearbyCount: 0,
    ...over,
  };
}

describe('目标层 · 效用打分', () => {
  it('敌对生物看见玩家 → 战斗目标排在最前', () => {
    const goals = scoreGoals(input());
    expect(goals[0].kind).toBe('attack');
  });

  it('玩家死亡 → 不产生战斗目标', () => {
    const goals = scoreGoals(input({ playerDead: true }));
    expect(goals.some((g) => g.kind === 'attack')).toBe(false);
  });

  it('和平难度 → 不产生战斗与避险目标', () => {
    const goals = scoreGoals(input({ difficulty: 'peaceful' }));
    expect(goals.some((g) => g.kind === 'attack')).toBe(false);
    expect(goals.some((g) => g.kind === 'flee')).toBe(false);
  });

  it('血量过低 → 避险目标得分高', () => {
    const goals = scoreGoals(input({ hp: 2, maxHp: 10 }));
    const flee = goals.find((g) => g.kind === 'flee');
    expect(flee).toBeDefined();
    expect(flee?.score).toBeGreaterThan(40);
  });

  it('附近危险方块 → 避险目标出现', () => {
    const goals = scoreGoals(input({ hazard: { hazardNear: true, fallRisk: 0, inWater: false } }));
    expect(goals.some((g) => g.kind === 'flee')).toBe(true);
  });

  it('白天（daylight > 0.7）敌对生物 → 出现躲阴凉目标', () => {
    const goals = scoreGoals(input({ daylight: 0.9 }));
    expect(goals.some((g) => g.kind === 'shade')).toBe(true);
  });

  it('看不见但有威胁记忆 → 搜索目标带最后已知位置', () => {
    const goals = scoreGoals(
      input({ playerVisible: false, threatConfidence: 0.8, lastKnownPos: { x: 3, y: 1, z: 4 } }),
    );
    const search = goals.find((g) => g.kind === 'search');
    expect(search).toBeDefined();
    expect(search?.target?.x).toBe(3);
  });

  it('被动生物 → 没有战斗目标，但有觅食与游荡', () => {
    const goals = scoreGoals(input({ mobType: 'pig' }));
    expect(goals.some((g) => g.kind === 'attack')).toBe(false);
    expect(goals.some((g) => g.kind === 'forage')).toBe(true);
    expect(goals.some((g) => g.kind === 'wander')).toBe(true);
  });

  it('被动生物夜晚 → 回家目标出现', () => {
    const goals = scoreGoals(input({ mobType: 'sheep', daylight: 0.1 }));
    expect(goals.some((g) => g.kind === 'home')).toBe(true);
  });

  it('游荡目标永远存在（兜底）', () => {
    const goals = scoreGoals(input({ mobType: 'cod', playerVisible: false }));
    expect(goals.some((g) => g.kind === 'wander')).toBe(true);
  });
});

describe('目标层 · 迟滞防抖', () => {
  it('无当前目标时选最高分', () => {
    const goals = scoreGoals(input());
    expect(selectGoal(goals, null)?.kind).toBe('attack');
  });

  it('新目标分数未超过阈值 → 保持当前目标', () => {
    const current = { kind: 'wander' as const, score: 10, ttl: 1 };
    const scored = [{ kind: 'eat' as const, score: 11, ttl: 1 }];
    expect(selectGoal(scored, current)?.kind).toBe('wander');
  });

  it('新目标分数超过阈值 → 切换', () => {
    const current = { kind: 'wander' as const, score: 10, ttl: 1 };
    const scored = [{ kind: 'eat' as const, score: 12, ttl: 1 }];
    expect(selectGoal(scored, current)?.kind).toBe('eat');
  });

  it('目标类型相同 → 直接沿用（分数刷新）', () => {
    const current = { kind: 'attack' as const, score: 50, ttl: 1 };
    const scored = [{ kind: 'attack' as const, score: 60, ttl: 1 }];
    expect(selectGoal(scored, current)?.score).toBe(60);
  });

  it('候选为空 → 返回 null', () => {
    expect(selectGoal([], null)).toBeNull();
  });
});
