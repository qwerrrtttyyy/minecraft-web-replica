/**
 * 帧系统层：把已绑定闭包按 phase/priority/tier 注册到 scheduler。
 *
 * 每个系统的 update 闭包由 `main.ts` 的 `const systems = {...}` 构建（此时全部 parts 已就绪，
 * 可安全交叉引用），经 `wire.ts` 的 `registerFrameSystems` 传入；frame.ts 只负责调度时序与
 * `engine.addSystem({name:'frame'})`，与 main.ts 原顺序完全一致。
 * 自身不触及 player/hud/chunks 等字段，避免循环依赖与类型脆弱。
 */

import type { BaseParts } from './base';
import type { BootstrapCtx } from './ctx';

export interface FrameBuildInput {
  scheduler: {
    add(spec: {
      name: string;
      phase?: string;
      priority?: number;
      tier?: string;
      maxDeferFrames?: number;
      update(dt: number, t?: number): void;
    }): void;
  };
  /** 已绑定闭包，key 与 main.ts 原 scheduler.add 的 name 一致 */
  systems: {
    edges: (dt: number) => void;
    photo: (dt: number) => void;
    sky: (dt: number, t: number) => void;
    weather: (dt: number, t: number) => void;
    light: (dt: number) => void;
    coldWave: (dt: number) => void;
    geology: (dt: number) => void;
    chunks: (dt: number) => void;
    gameplay: (dt: number, t: number) => void;
    wind: (dt: number) => void;
    botany: (dt: number) => void;
    particles: (dt: number) => void;
    flowerParticles: (dt: number) => void;
    weatherParticles: (dt: number) => void;
    fire: (dt: number) => void;
    warmth: (dt: number) => void;
    cold: (dt: number) => void;
    ui: (dt: number) => void;
    farplane: (dt: number) => void;
    quality: (dt: number) => void;
    postFx: (dt: number) => void;
  };
  /** 每帧驱动 scheduler 的顶层系统闭包（由 main.ts 提供） */
  frame: (dt: number, t: number) => void;
}

export function registerFrameSystems(ctx: BootstrapCtx, base: BaseParts, input: FrameBuildInput): void {
  const { scheduler } = base.services;
  const { systems, frame } = input;
  void ctx;

  scheduler.add({ name: 'edges', phase: 'input', priority: 0, update: systems.edges });
  scheduler.add({ name: 'photo', phase: 'input', priority: 10, update: systems.photo });
  scheduler.add({ name: 'sky', phase: 'simulate', priority: 0, update: systems.sky });
  scheduler.add({ name: 'weather', phase: 'simulate', priority: 1, update: systems.weather });
  scheduler.add({ name: 'light', phase: 'simulate', priority: 2, update: systems.light });
  scheduler.add({ name: 'coldWave', phase: 'simulate', priority: 6, update: systems.coldWave });
  scheduler.add({ name: 'geology', phase: 'simulate', priority: 6, update: systems.geology });
  scheduler.add({ name: 'chunks', phase: 'simulate', priority: 2, update: systems.chunks });
  scheduler.add({ name: 'gameplay', phase: 'simulate', priority: 3, update: systems.gameplay });
  scheduler.add({ name: 'wind', phase: 'simulate', priority: 0, update: systems.wind });
  scheduler.add({ name: 'botany', phase: 'simulate', priority: 4, update: systems.botany });
  scheduler.add({
    name: 'particles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: systems.particles,
  });
  scheduler.add({
    name: 'flowerParticles',
    phase: 'simulate',
    priority: 5,
    tier: 'background',
    maxDeferFrames: 2,
    update: systems.flowerParticles,
  });
  scheduler.add({
    name: 'weatherParticles',
    phase: 'simulate',
    priority: 6,
    tier: 'background',
    maxDeferFrames: 2,
    update: systems.weatherParticles,
  });
  scheduler.add({ name: 'fire', phase: 'simulate', priority: 7, update: systems.fire });
  scheduler.add({ name: 'warmth', phase: 'simulate', priority: 8, update: systems.warmth });
  scheduler.add({ name: 'cold', phase: 'simulate', priority: 9, update: systems.cold });
  scheduler.add({ name: 'ui', phase: 'post', priority: 0, update: systems.ui });
  scheduler.add({ name: 'farplane', phase: 'post', priority: 1, update: systems.farplane });
  scheduler.add({ name: 'quality', phase: 'post', priority: 2, update: systems.quality });
  scheduler.add({ name: 'post-fx', phase: 'post', priority: 9, update: systems.postFx });

  base.engine.addSystem({ name: 'frame', update: frame });
}
