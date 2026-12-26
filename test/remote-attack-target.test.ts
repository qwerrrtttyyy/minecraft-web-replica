/**
 * 访客准星目标解析（v6）：远端玩家 / 远端实体的命中挑选。
 * 纯函数，无 DOM / three 依赖。
 */

import { describe, expect, it } from 'vitest';

import { pickRemoteTarget, type RemoteAimInput } from '../src/plugins/builtin/remoteAttackTarget';

const base: RemoteAimInput = {
  role: 'guest',
  isActive: true,
  eye: { x: 0, y: 1.6, z: 0 },
  dir: { x: 0, y: 0, z: -1 },
  players: new Map(),
  forEachMob: () => {},
};

describe('pickRemoteTarget（访客攻击目标准星）', () => {
  it('非访客或链路未激活一律返回 null', () => {
    expect(pickRemoteTarget({ ...base, role: 'host' })).toBeNull();
    expect(pickRemoteTarget({ ...base, isActive: false })).toBeNull();
  });

  /** 把 Map 包成回调，模拟 RemoteEntityPool.eachTarget 的调用形态 */
  const mobSource = (entries: Record<string, { x: number; y: number; z: number }>) => {
    return (fn: (id: string, pos: { x: number; y: number; z: number }) => void): void => {
      for (const [id, pos] of Object.entries(entries)) fn(id, pos);
    };
  };

  it('正前方的远端玩家被选中（含垂直判定）', () => {
    const got = pickRemoteTarget({
      ...base,
      players: new Map([['g-9', { x: 0, y: 0, z: -3 }]]),
    });
    expect(got).toEqual({ kind: 'player', id: 'g-9', x: 0, z: -3 });
  });

  it('取沿视线最近的目标（实体优先于更远的玩家）', () => {
    const got = pickRemoteTarget({
      ...base,
      players: new Map([['g-far', { x: 0, y: 0, z: -4 }]]),
      forEachMob: mobSource({ 'm-near': { x: 0, y: 0, z: -2 } }),
    });
    expect(got?.kind).toBe('mob');
    expect(got?.id).toBe('m-near');
  });

  it('超出触及距离 / 在背后 / 偏离轴线都算未命中', () => {
    expect(pickRemoteTarget({ ...base, players: new Map([['a', { x: 0, y: 0, z: -9 }]]) })).toBeNull();
    expect(pickRemoteTarget({ ...base, players: new Map([['b', { x: 0, y: 0, z: 3 }]]) })).toBeNull();
    expect(pickRemoteTarget({ ...base, players: new Map([['c', { x: 4, y: 0, z: -3 }]]) })).toBeNull();
  });
});
