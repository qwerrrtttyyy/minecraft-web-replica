/**
 * 难度系统回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：四档系数、normal 档对齐旧基线、设置项持久化与校验、敌对数量上限缩放。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OPTIONS,
  DIFFICULTIES,
  difficultyLabel,
  hostileCapOf,
  isDifficulty,
  normalizeOptions,
} from '../src/core/options';
import { AI_DIFFICULTY, POPULATION } from '../src/core/tuning';

describe('难度系统 · 数值中心', () => {
  it('四档齐备', () => {
    expect(Object.keys(AI_DIFFICULTY).sort()).toEqual(['easy', 'hard', 'normal', 'peaceful']);
    expect(DIFFICULTIES.length).toBe(4);
  });

  it('normal 档对齐升级前基线：敌对上限 = 旧 POPULATION.hostileCap', () => {
    expect(AI_DIFFICULTY.normal.hostileCap).toBe(POPULATION.hostileCap);
    expect(AI_DIFFICULTY.normal.damage).toBe(1);
    expect(AI_DIFFICULTY.normal.attackCooldown).toBe(1);
  });

  it('难度越高感知越远、伤害越高、敌对越多、记忆越长', () => {
    const easy = AI_DIFFICULTY.easy;
    const normal = AI_DIFFICULTY.normal;
    const hard = AI_DIFFICULTY.hard;
    expect(easy.vision).toBeLessThan(normal.vision);
    expect(normal.vision).toBeLessThan(hard.vision);
    expect(easy.damage).toBeLessThan(normal.damage);
    expect(normal.damage).toBeLessThan(hard.damage);
    expect(easy.hostileCap).toBeLessThan(normal.hostileCap);
    expect(normal.hostileCap).toBeLessThan(hard.hostileCap);
    expect(easy.memoryTtl).toBeLessThan(normal.memoryTtl);
    expect(normal.memoryTtl).toBeLessThan(hard.memoryTtl);
  });

  it('和平难度：视觉与听觉为 0、伤害为 0、不刷敌对', () => {
    expect(AI_DIFFICULTY.peaceful.vision).toBe(0);
    expect(AI_DIFFICULTY.peaceful.hearing).toBe(0);
    expect(AI_DIFFICULTY.peaceful.damage).toBe(0);
    expect(AI_DIFFICULTY.peaceful.hostileCap).toBe(0);
    expect(AI_DIFFICULTY.peaceful.memoryTtl).toBe(0);
  });

  it('hostileCapOf 与数值中心一致', () => {
    expect(hostileCapOf('hard')).toBe(AI_DIFFICULTY.hard.hostileCap);
    expect(hostileCapOf('peaceful')).toBe(0);
  });
});

describe('难度系统 · 设置项', () => {
  it('默认难度为 normal', () => {
    expect(DEFAULT_OPTIONS.difficulty).toBe('normal');
  });

  it('isDifficulty 校验合法值', () => {
    expect(isDifficulty('hard')).toBe(true);
    expect(isDifficulty('nonsense')).toBe(false);
  });

  it('normalizeOptions 保留合法难度、剔除非法值', () => {
    expect(normalizeOptions({ difficulty: 'hard' }).difficulty).toBe('hard');
    expect(normalizeOptions({ difficulty: 'x' as never }).difficulty).toBe('normal');
  });

  it('difficultyLabel 有中文标签', () => {
    expect(difficultyLabel('peaceful')).toBe('和平');
    expect(difficultyLabel('hard')).toBe('困难');
  });
});
