/**
 * AI 帧预算守卫（1.6.10-alpha.1 心智觉醒）。
 *
 * 目的：守住「AI 总成本不随实体数量爆炸」——旧实现每 tick 重建 Perception、
 * 每帧 O(N²) 查邻近实体，新实现必须靠节流与优先级调度把成本压平。
 *
 * 判据：同屏 60 个实体连续更新 60 帧，取 min-of-5 的单帧均值 ≤ 10ms。
 */
import { describe, expect, it } from 'vitest';
import { AIService } from '../src/ai/AIService';
import { Node, NodeStatus, type TickContext } from '../src/ai/Node';

const world = { getBlock: () => 0, isSolidAt: () => false, surfaceHeight: () => 0 };
const events = { emit: () => undefined };

class IdleNode extends Node {
  constructor(config?: Record<string, unknown>) {
    super();
    void config;
  }
  tick(ctx: TickContext): NodeStatus {
    ctx.blackboard.set('moving', true);
    ctx.blackboard.set('moveSpeed', 1);
    return NodeStatus.Success;
  }
}

function buildService(count: number, providers: number) {
  const service = new AIService(world, events as never, undefined, 9, {
    budgetMs: 1000,
    entityProvider: () =>
      Array.from({ length: providers }, (_, i) => ({
        id: 1000 + i,
        pos: { x: i % 10, y: 1, z: Math.floor(i / 10) },
        type: { id: 'pig' },
      })),
  } as never);
  service.registerNode('action:Idle', IdleNode);
  service.registerType('zombie', { root: { type: 'action', nodeType: 'Idle' } });
  for (let i = 0; i < count; i++) {
    service.attach(
      { id: i, pos: { x: i % 10, y: 1, z: Math.floor(i / 10) }, type: { id: 'zombie' } } as never,
      'zombie',
    );
  }
  return service;
}

describe('AI 帧预算守卫', () => {
  it('60 个敌对实体同屏时单帧 AI 成本 ≤ 10ms（min-of-5 均值）', () => {
    const service = buildService(60, 60);
    const frame = { playerPos: { x: 0, y: 1, z: 0 }, daylight: 0.2, playerDead: false };
    const samples: number[] = [];
    for (let round = 0; round < 5; round++) {
      const start = performance.now();
      for (let i = 0; i < 60; i++) service.update(0.016, frame);
      samples.push((performance.now() - start) / 60);
    }
    const best = Math.min(...samples);
    expect(best).toBeLessThanOrEqual(10);
  });

  it('邻近实体快照按节流频率刷新（不是每帧全量遍历）', () => {
    let calls = 0;
    const service = new AIService(world, events as never, undefined, 9, {
      budgetMs: 1000,
      entityProvider: () => {
        calls++;
        return [];
      },
    } as never);
    service.registerNode('action:Idle', IdleNode);
    service.registerType('zombie', { root: { type: 'action', nodeType: 'Idle' } });
    service.attach({ id: 1, pos: { x: 0, y: 1, z: 0 }, type: { id: 'zombie' } } as never, 'zombie');
    for (let i = 0; i < 16; i++)
      service.update(0.016, { playerPos: { x: 0, y: 1, z: 0 }, daylight: 1, playerDead: false });
    // 16 帧 / 每 4 帧一次刷新 → 4 次（含第 1 帧）
    expect(calls).toBeLessThanOrEqual(5);
  });
});
