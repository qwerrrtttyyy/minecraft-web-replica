/**
 * 记忆层回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：写入 / 读取 / TTL 过期 / 置信度衰减 / 类别隔离 / 跨实体隔离 / 不入档。
 */
import { describe, expect, it } from 'vitest';
import { Memory } from '../src/ai/memory';

describe('记忆层', () => {
  it('写入后可按类别与键读回', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 1, y: 2, z: 3 }, 10);
    const entry = m.recall('threat', 'player');
    expect(entry?.pos.x).toBe(1);
    expect(entry?.ttl).toBe(10);
    expect(entry?.confidence).toBe(1);
  });

  it('不存在的条目返回 undefined', () => {
    const m = new Memory();
    expect(m.recall('threat', 'player')).toBeUndefined();
  });

  it('ttl 归零即过期（和平难度记忆时长为 0）', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 0);
    expect(m.recall('threat', 'player')).toBeUndefined();
  });

  it('tick 推进后 ttl 减少、置信度下降', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 10);
    m.tick(2);
    const entry = m.recall('threat', 'player');
    expect(entry?.ttl).toBeCloseTo(8);
    expect(entry?.confidence).toBeLessThan(1);
    expect(entry?.confidence).toBeGreaterThan(0);
  });

  it('tick 超过 ttl 后条目被移除', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 3);
    m.tick(4);
    expect(m.recall('threat', 'player')).toBeUndefined();
    expect(m.size).toBe(0);
  });

  it('类别隔离：threat 与 interest 互不覆盖', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 1, y: 1, z: 1 }, 5);
    m.remember('interest', 'player', { x: 9, y: 1, z: 1 }, 5);
    expect(m.recall('threat', 'player')?.pos.x).toBe(1);
    expect(m.recall('interest', 'player')?.pos.x).toBe(9);
  });

  it('recallKind 按置信度降序返回同类条目', () => {
    const m = new Memory();
    m.remember('threat', 'a', { x: 0, y: 0, z: 0 }, 10);
    m.remember('threat', 'b', { x: 1, y: 0, z: 0 }, 4);
    m.tick(2);
    const list = m.recallKind('threat');
    expect(list.length).toBe(2);
    expect(list[0].confidence).toBeGreaterThanOrEqual(list[1].confidence);
  });

  it('forget 删除指定条目并返回结果', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 5);
    expect(m.forget('threat', 'player')).toBe(true);
    expect(m.forget('threat', 'player')).toBe(false);
  });

  it('clear 清空全部记忆', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 5);
    m.remember('interest', 'grass', { x: 0, y: 0, z: 0 }, 5);
    m.clear();
    expect(m.size).toBe(0);
  });

  it('实例之间互不影响（实体级记忆）', () => {
    const a = new Memory();
    const b = new Memory();
    a.remember('threat', 'player', { x: 0, y: 0, z: 0 }, 5);
    expect(b.recall('threat', 'player')).toBeUndefined();
  });

  it('snapshot 返回副本，外部修改不影响内部状态', () => {
    const m = new Memory();
    m.remember('threat', 'player', { x: 1, y: 2, z: 3 }, 5);
    const snap = m.snapshot();
    snap[0].pos.x = 999;
    expect(m.recall('threat', 'player')?.pos.x).toBe(1);
  });
});
