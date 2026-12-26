/**
 * AIService 回归（1.6.10-alpha.1 心智觉醒）。
 *
 * 覆盖本次修掉的四个硬缺陷：
 * - P2 感知对象恒空 → 邻近实体注入
 * - P4 每帧重掷同一个随机数 → 持久随机流
 * - P5 AI 预算超支＝当帧丢弃实体 → 优先级调度 + 断点续跑
 * - 目标层与记忆层接线（目标写入黑板、威胁记忆落库）
 */
import { describe, expect, it } from 'vitest';
import { AIService } from '../src/ai/AIService';
import { Node, NodeStatus, type TickContext } from '../src/ai/Node';

const world = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 };
const events = { emit: () => undefined };

function makeService(
  options: {
    budgetMs?: number;
    entityProvider?: () => ReadonlyArray<{
      id: number;
      pos: { x: number; y: number; z: number };
      type: { id: string };
    }>;
    difficulty?: 'peaceful' | 'easy' | 'normal' | 'hard';
  } = {},
) {
  return new AIService(world, events as never, undefined, 42, options as never);
}

class ProbeNode extends Node {
  static ticked: Array<number> = [];
  constructor(config?: Record<string, unknown>) {
    super();
    void config;
  }
  tick(ctx: TickContext): NodeStatus {
    ProbeNode.ticked.push(ctx.entity.id);
    ctx.blackboard.set('probeRng', ctx.rng('probe'));
    return NodeStatus.Success;
  }
}

function attachProbe(service: AIService, id: number, typeId: string) {
  const entity = { id, pos: { x: id, y: 1, z: 0 }, type: { id: typeId } };
  service.attach(entity as never, 'probe');
  return entity;
}

describe('AIService · 随机流（修 P4）', () => {
  it('同一实体连续两帧拿到不同的随机数', () => {
    ProbeNode.ticked = [];
    const service = makeService();
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'probe');
    service.update(0.05);
    const first = (
      entity as never as { aiComponent: { blackboard: { get: (k: string) => number } } }
    ).aiComponent.blackboard.get('probeRng');
    service.update(0.05);
    const second = (
      entity as never as { aiComponent: { blackboard: { get: (k: string) => number } } }
    ).aiComponent.blackboard.get('probeRng');
    expect(first).not.toBe(second);
  });

  it('同 seed 重建服务后随机序列可复现', () => {
    const run = () => {
      ProbeNode.ticked = [];
      const service = makeService();
      service.registerNode('action:Probe', ProbeNode);
      service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
      const entity = attachProbe(service, 3, 'probe');
      service.update(0.05);
      return (
        entity as never as { aiComponent: { blackboard: { get: (k: string) => number } } }
      ).aiComponent.blackboard.get('probeRng');
    };
    expect(run()).toBe(run());
  });
});

describe('AIService · 优先级调度与断点续跑（修 P5）', () => {
  it('预算耗尽时敌对生物优先，被跳过的实体下一帧继续', () => {
    ProbeNode.ticked = [];
    const service = makeService({ budgetMs: 0 });
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    attachProbe(service, 1, 'zombie');
    attachProbe(service, 2, 'zombie');
    attachProbe(service, 3, 'pig');

    service.update(0.05);
    expect(ProbeNode.ticked).toEqual([1]);
    service.update(0.05);
    expect(ProbeNode.ticked).toEqual([1, 2]);
    service.update(0.05);
    expect(ProbeNode.ticked).toEqual([1, 2, 1]);
  });

  it('被动生物在敌对生物之后才被调度', () => {
    ProbeNode.ticked = [];
    const service = makeService({ budgetMs: 0 });
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    attachProbe(service, 10, 'pig');
    attachProbe(service, 11, 'zombie');
    service.update(0.05);
    expect(ProbeNode.ticked).toEqual([11]);
  });
});

describe('AIService · 感知注入与目标层接线（修 P2）', () => {
  it('邻近实体快照被注入感知层', () => {
    const service = makeService({
      entityProvider: () => [{ id: 99, pos: { x: 2, y: 1, z: 0 }, type: { id: 'pig' } }],
    });
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'pig');
    service.update(0.05);
    const comp = (entity as never as { aiComponent: { sensors: { nearby: unknown[] } } }).aiComponent;
    expect(comp.sensors.nearby.length).toBe(1);
  });

  it('看见玩家 → 写入战斗目标与威胁记忆', () => {
    const service = makeService();
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'zombie');
    service.update(0.05, { playerPos: { x: 4, y: 1, z: 0 }, daylight: 0.2, playerDead: false });
    const comp = (
      entity as never as {
        aiComponent: {
          blackboard: { get: (k: string) => unknown };
          memory: { recall: (k: string, key: string) => unknown };
        };
      }
    ).aiComponent;
    expect(comp.blackboard.get('goal')).toBe('attack');
    expect(comp.memory.recall('threat', 'player')).toBeDefined();
  });

  it('看不见玩家 → 不产生战斗目标', () => {
    const service = makeService();
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'zombie');
    service.update(0.05, { playerPos: { x: 200, y: 1, z: 0 }, daylight: 0.2, playerDead: false });
    const comp = (entity as never as { aiComponent: { blackboard: { get: (k: string) => unknown } } }).aiComponent;
    expect(comp.blackboard.get('goal')).not.toBe('attack');
  });

  it('和平难度 → 不产生战斗目标', () => {
    const service = makeService({ difficulty: 'peaceful' });
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'zombie');
    service.update(0.05, { playerPos: { x: 4, y: 1, z: 0 }, daylight: 0.2, playerDead: false });
    const comp = (entity as never as { aiComponent: { blackboard: { get: (k: string) => unknown } } }).aiComponent;
    expect(comp.blackboard.get('goal')).not.toBe('attack');
  });

  it('detach 后实体不再被调度', () => {
    ProbeNode.ticked = [];
    const service = makeService({ budgetMs: 100 });
    service.registerNode('action:Probe', ProbeNode);
    service.registerType('probe', { root: { type: 'action', nodeType: 'Probe' } });
    const entity = attachProbe(service, 1, 'pig');
    service.update(0.05);
    service.detach(entity as never);
    service.update(0.05);
    expect(ProbeNode.ticked.length).toBe(1);
  });
});
