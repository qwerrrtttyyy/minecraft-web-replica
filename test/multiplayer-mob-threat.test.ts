/**
 * v6 生物 → 远端玩家威胁扫描（宿主侧周期结算的纯函数部分）。
 */

import { describe, expect, it } from 'vitest';

import { collectMobAttacks, type RemoteVictim, type ThreatMob } from '../src/plugins/builtin/mobThreat';

const zombie = (netId: string, x = 0, z = 0): ThreatMob => ({
  netId,
  hostile: true,
  pos: { x, y: 0, z },
  type: { id: 'zombie', label: '僵尸', damage: 3, attackRange: 1.8 },
});

const victim = (id: string, x: number, y = 0, z = number): RemoteVictim => ({ id, x, y, z });

describe('collectMobAttacks（生物 → 远端玩家）', () => {
  it('攻击范围内的远端玩家被选中并产出攻击', () => {
    const { attacks, touched } = collectMobAttacks([zombie('m-1')], [victim('g-1', 1, 0, 0)], new Map(), 10);
    expect(attacks).toEqual([{ netId: 'm-1', target: 'g-1', amount: 3, source: '僵尸的攻击' }]);
    expect(touched).toEqual(['m-1:g-1']);
  });

  it('冷却期内不重复结算；冷却结束再放行', () => {
    const cooldowns = new Map([['m-1:g-1', 10.5]]);
    // now < ready：仍在冷却窗口内，不结算
    const blocked = collectMobAttacks([zombie('m-1')], [victim('g-1', 1, 0, 0)], cooldowns, 10.4);
    expect(blocked.attacks).toHaveLength(0);
    // now >= ready：冷却结束，再次放行
    const allowed = collectMobAttacks([zombie('m-1')], [victim('g-1', 1, 0, 0)], cooldowns, 10.5);
    expect(allowed.attacks).toHaveLength(1);
  });

  it('非敌对 / 无攻击力的生物跳过', () => {
    const passive: ThreatMob = {
      netId: 'sheep',
      hostile: false,
      pos: { x: 0, y: 0, z: 0 },
      type: { id: 'sheep', label: '羊', damage: 0 },
    };
    const noDamage = { ...zombie('m-2'), type: { ...zombie('m-2').type, damage: undefined } };
    const { attacks } = collectMobAttacks([passive, noDamage], [victim('g-1', 0.5, 0, 0)], new Map(), 0);
    expect(attacks).toHaveLength(0);
  });

  it('多个受害者取最近；超出距离或垂直容差不计', () => {
    const { attacks } = collectMobAttacks(
      [zombie('m-1')],
      [victim('far', 1.7, 0, 0), victim('near', 0.9, 0, 0)],
      new Map(),
      0,
    );
    expect(attacks).toHaveLength(1);
    expect(attacks[0].target).toBe('near');

    const out = collectMobAttacks([zombie('m-1')], [victim('g-1', 5, 0, 0)], new Map(), 0);
    expect(out.attacks).toHaveLength(0);

    const high = collectMobAttacks([zombie('m-1')], [victim('g-1', 1, 3, 0)], new Map(), 0);
    expect(high.attacks).toHaveLength(0);
  });

  it('没有远端玩家时直接空结果', () => {
    expect(collectMobAttacks([zombie('m-1')], [], new Map(), 0).attacks).toHaveLength(0);
  });
});
