/**
 * 行为树 v2 回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖：v1 / v2 双 schema 编译、目标选择器、13 份 JSON 行为配置、
 *       插件自定义节点注册。
 */
import { describe, expect, it } from 'vitest';
import { makeTickContext } from '../src/ai/AIContext';
import { AIService } from '../src/ai/AIService';
import { BehaviorTree } from '../src/ai/BehaviorTree';
import {
  beeBehavior,
  crabBehavior,
  creeperBehavior,
  fishBehavior,
  parrotBehavior,
  pigBehavior,
  sheepBehavior,
  skeletonBehavior,
  spiderBehavior,
  squidBehavior,
  traderBehavior,
  villagerBehavior,
  zombieBehavior,
} from '../src/ai/behaviors';
import { Node, NodeStatus, type TickContext } from '../src/ai/Node';

const allBehaviors: Array<[string, { root: unknown }]> = [
  ['pig', pigBehavior],
  ['sheep', sheepBehavior],
  ['zombie', zombieBehavior],
  ['skeleton', skeletonBehavior],
  ['creeper', creeperBehavior],
  ['spider', spiderBehavior],
  ['squid', squidBehavior],
  ['bee', beeBehavior],
  ['crab', crabBehavior],
  ['parrot', parrotBehavior],
  ['villager', villagerBehavior],
  ['trader', traderBehavior],
  ['fish', fishBehavior(1.2)],
];

function ctx(): TickContext {
  const c = makeTickContext({ worldSeed: 3, entityId: 5 });
  c.entity.pos = { x: 0, y: 1, z: 0 };
  c.playerPos = { x: 4, y: 1, z: 0 };
  c.daylight = 0.2;
  c.dt = 0.05;
  return c;
}

describe('行为树 v2 · 双 schema', () => {
  it('v1 JSON（无 schemaVersion）继续可编译（向后兼容）', () => {
    const tree = BehaviorTree.fromJSON({
      root: { type: 'selector', children: [{ type: 'condition', nodeType: 'IsDay' }] },
    });
    expect(tree.tick(ctx())).toBe(NodeStatus.Failure);
  });

  it('v2 目标选择器：按黑板 goal 选分支', () => {
    const tree = BehaviorTree.fromJSON({
      schemaVersion: 2,
      root: {
        type: 'goalSelector',
        goals: {
          attack: { type: 'action', nodeType: 'SetBlackboard', key: 'branch', value: 'attack' },
          wander: { type: 'action', nodeType: 'SetBlackboard', key: 'branch', value: 'wander' },
        },
        fallback: { type: 'action', nodeType: 'SetBlackboard', key: 'branch', value: 'fallback' },
      },
    });
    const c = ctx();
    c.blackboard.set('goal', 'attack');
    tree.tick(c);
    expect(c.blackboard.get('branch')).toBe('attack');
    const c2 = ctx();
    c2.blackboard.set('goal', 'wander');
    tree.tick(c2);
    expect(c2.blackboard.get('branch')).toBe('wander');
    const c3 = ctx();
    c3.blackboard.set('goal', 'unknown');
    tree.tick(c3);
    expect(c3.blackboard.get('branch')).toBe('fallback');
  });

  it('未知 nodeType 仍抛错', () => {
    expect(() => BehaviorTree.fromJSON({ root: { type: 'action', nodeType: 'NoSuchNode' } })).toThrow();
  });

  it('缺少 type 仍抛错', () => {
    expect(() => BehaviorTree.fromJSON({ root: { name: 'x' } as never })).toThrow();
  });
});

describe('行为树 v2 · 13 种生物行为配置', () => {
  for (const [name, json] of allBehaviors) {
    it(`${name} 行为配置可编译且 tick 不抛错`, () => {
      const tree = BehaviorTree.fromJSON(json as never);
      const c = ctx();
      c.blackboard.set('goal', 'wander');
      expect(() => tree.tick(c)).not.toThrow();
    });
  }

  it('僵尸行为包含战斗 / 避险 / 躲阴凉 / 搜索四类目标', () => {
    const goals = (zombieBehavior as { goals: Record<string, unknown> }).goals;
    expect(Object.keys(goals)).toEqual(expect.arrayContaining(['attack', 'flee', 'shade', 'search', 'wander']));
  });

  it('骷髅行为用远程射击而不是近战追击', () => {
    const goals = (skeletonBehavior as { goals: Record<string, { children?: unknown[] }> }).goals;
    const text = JSON.stringify(goals.attack);
    expect(text).toContain('ShootArrow');
    expect(text).not.toContain('AttackPlayer');
  });

  it('猪羊行为包含觅食（吃草）目标', () => {
    const pigGoals = (pigBehavior as { goals: Record<string, unknown> }).goals;
    const sheepGoals = (sheepBehavior as { goals: Record<string, unknown> }).goals;
    expect(JSON.stringify(pigGoals)).toContain('EatGrass');
    expect(JSON.stringify(sheepGoals)).toContain('EatGrass');
  });

  it('v2 目标分组与 v1 行为树并存：root 仍是 v1 树，goals 是并列分组', () => {
    const pig = pigBehavior as unknown as { root: { nodeType?: string }; goals: Record<string, unknown> };
    expect(pig.root.nodeType).toBe('Wander');
    expect(Object.keys(pig.goals)).toEqual(expect.arrayContaining(['forage', 'wander']));
  });
});

describe('行为树 v2 · 插件自定义节点', () => {
  it('registerNode 注册的节点可被行为树使用', () => {
    const service = new AIService(
      { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 },
      { emit: () => undefined },
      undefined,
      1,
    );
    let ticked = 0;
    class ProbeNode extends Node {
      constructor(config?: Record<string, unknown>) {
        super();
        void config;
      }
      tick(): NodeStatus {
        ticked++;
        return NodeStatus.Success;
      }
    }
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = { id: 1, pos: { x: 0, y: 1, z: 0 }, type: { id: 'probe' } };
    service.attach(entity, 'probe');
    service.update(0.05);
    expect(ticked).toBe(1);
  });

  it('未注册的节点类型仍抛错（不放宽编译契约）', () => {
    const service = new AIService(
      { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 },
      { emit: () => undefined },
      undefined,
      1,
    );
    expect(() => service.registerType('bad', { root: { type: 'action', nodeType: 'Nope' } })).toThrow();
  });
});
