/**
 * 1.6.14「岩浆湖洞与熔岩喷涌」专项：方块/物品账本、13 日喷涌调度、
 * LavaSystem 的灼伤 / 引燃 / 喷涌与瞬时清理。纯逻辑 + 最小 fake world，不依赖渲染。
 */

import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { flammableChanceOf, LAVA } from '../src/core/tuning';
import type { ParticlesLike } from '../src/server/view/particles';
import type { EventService } from '../src/services/events';
import { AIR, BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { LavaSystem } from '../src/world/lava';
import {
  LAVA_PERIOD_DAYS,
  LAVA_WINDOW_END,
  LAVA_WINDOW_PEAK,
  LAVA_WINDOW_START,
  lavaEruptionAt,
  lavaVentErupts,
} from '../src/world/lavaEruption';
import type { World } from '../src/world/world';

const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
const player = (x: number, y: number, z: number) => ({ x, y, z }) as unknown as THREE.Vector3;

function makeWorld(blocks: Map<string, number>): World {
  return {
    getBlock: (x: number, y: number, z: number) => blocks.get(key(x, y, z)) ?? AIR,
    setBlock: (x: number, y: number, z: number, id: number) => {
      blocks.set(key(x, y, z), id);
      return true;
    },
  } as unknown as World;
}

function makeSystem(blocks: Map<string, number>, over: Partial<ConstructorParameters<typeof LavaSystem>[0]> = {}) {
  const registry = new BlockRegistry();
  registerBuiltinBlocks(registry);
  const emitted: Array<[string, unknown]> = [];
  const bursts: unknown[][] = [];
  const events = {
    emit: (name: string, data: unknown) => emitted.push([name, data]),
  } as unknown as EventService;
  const particles = {
    enabled: true,
    burst: (...args: unknown[]) => bursts.push(args),
  } as unknown as ParticlesLike;
  const system = new LavaSystem({
    world: makeWorld(blocks),
    registry,
    events,
    particles,
    hurtPlayer: () => false,
    getEntities: () => [],
    getDay: () => 0,
    seed: 0x1a5e,
    ...over,
  });
  return { system, registry, emitted, bursts, blocks };
}

describe('1.6.14 岩浆湖洞与熔岩喷涌', () => {
  it('方块 / 物品账本：458~465 末位追加（流水 466~472、灌木丛与草丛 473~479 随后），mod 起点顺延到 480', () => {
    const reg = new BlockRegistry();
    registerBuiltinBlocks(reg);
    expect(reg.all().length).toBe(436);
    expect(Math.max(...reg.all().map((b) => b.id))).toBe(479);
    expect(reg.byNameGet('lava')?.id).toBe(458);
    expect(reg.byNameGet('magma_block')?.id).toBe(459);
    expect(reg.byNameGet('lava_stone')?.id).toBe(460);
    expect(reg.byNameGet('lava_bricks')?.id).toBe(461);
    expect(reg.byNameGet('magma_bricks')?.id).toBe(462);
    expect(reg.byNameGet('lava_fountain')?.id).toBe(463);
    expect(reg.byNameGet('magma_crystal')?.id).toBe(464);
    expect(reg.byNameGet('blackstone')?.id).toBe(465);

    const lava = reg.byNameGet('lava')!;
    expect(lava.liquid).toBe(true);
    expect(lava.lightEmission).toBe(15);
    expect(lava.drops).toEqual([]);
    expect(reg.byNameGet('magma_block')?.lightEmission).toBe(4);
    expect(reg.byNameGet('lava_fountain')?.lightEmission).toBe(12);
    expect(reg.byNameGet('magma_crystal')?.lightEmission).toBe(12);
    expect(reg.byNameGet('magma_block')?.drops.some((d) => d.name.includes('magma_clump'))).toBe(true);
    expect(reg.byNameGet('magma_crystal')?.drops.some((d) => d.name.includes('lava_shard'))).toBe(true);
  });

  it('喷涌调度：每 13 日窗口 9~11、峰值 10，且逐口相位确定', () => {
    for (const seed of [1, 42, 0x1a5e, 20261225]) {
      for (let day = 0; day < LAVA_PERIOD_DAYS * 4; day++) {
        const p = lavaEruptionAt(seed, day);
        expect(p.active).toBe(day % LAVA_PERIOD_DAYS >= LAVA_WINDOW_START && day % LAVA_PERIOD_DAYS <= LAVA_WINDOW_END);
        expect(lavaEruptionAt(seed, day)).toEqual(p);
        if (p.active) {
          expect(p.phase).toBe(day % LAVA_PERIOD_DAYS);
          expect(p.intensity).toBeGreaterThan(0);
          expect(p.intensity).toBeLessThanOrEqual(1);
        }
      }
      expect(lavaEruptionAt(seed, 10).phase).toBe(LAVA_WINDOW_PEAK);
      expect(lavaEruptionAt(seed, 9).phase).toBe(LAVA_WINDOW_START);
      expect(lavaEruptionAt(seed, 11).phase).toBe(LAVA_WINDOW_END);
    }

    const coords = Array.from({ length: 40 }, (_, i) => [i % 17, Math.floor(i / 17), (i * 7) % 19] as const);
    for (const seed of [1, 7, 42, 999]) {
      for (const [x, y, z] of coords) {
        const phases = Array.from({ length: LAVA_PERIOD_DAYS }, (_, day) => lavaVentErupts(seed, x, y, z, day));
        expect(phases.filter((p) => p.active)).toHaveLength(3);
        expect(
          phases.filter((p) => p.active).every((p) => p.phase >= LAVA_WINDOW_START && p.phase <= LAVA_WINDOW_END),
        ).toBe(true);
        expect(lavaVentErupts(seed, x, y, z, 5)).toEqual(phases[5]);
        expect(phases.every((p) => p.offset >= 0 && p.offset < LAVA_PERIOD_DAYS)).toBe(true);
      }
    }
  });

  it('LavaSystem：岩浆 4 伤 / 岩浆块 1 伤，并走确定性引燃', () => {
    const blocks = new Map<string, number>();
    const hits: Array<[number, string]> = [];
    const { system, registry } = makeSystem(blocks, {
      hurtPlayer: (amount, cause) => {
        hits.push([amount, cause]);
        return true;
      },
    });
    const lavaId = registry.byNameGet('lava')!.id;
    const magmaId = registry.byNameGet('magma_block')!.id;
    blocks.set(key(5, 5, 5), lavaId);
    system.update(1, player(5, 5, 5));
    expect(hits).toContainEqual([LAVA.damage, '岩浆']);

    blocks.set(key(5, 5, 5), magmaId);
    hits.length = 0;
    system.update(1, player(5, 5, 5));
    expect(hits).toContainEqual([LAVA.magmaDamage, '岩浆块']);

    // 引燃：岩浆旁的草 / 树苗类可燃方块在足够 tick 内必然点火（确定性哈希，非 Math.random）
    const fireId = registry.byNameGet('fire')!.id;
    const grassId = registry.byNameGet('grass')!.id;
    expect(flammableChanceOf('grass')).toBe(0.5);
    blocks.set(key(5, 5, 5), lavaId);
    blocks.set(key(6, 5, 5), grassId);
    let ignited = false;
    for (let i = 0; i < 600 && !ignited; i++) {
      system.update(0.25, player(5, 5, 5));
      ignited = blocks.get(key(6, 5, 5)) === fireId;
    }
    expect(ignited).toBe(true);
  });

  it('LavaSystem：离开岩浆 / 岩浆块后伤害状态回落，停止扣血', () => {
    const blocks = new Map<string, number>();
    const hits: Array<[number, string]> = [];
    const { system, registry } = makeSystem(blocks, {
      hurtPlayer: (amount, cause) => {
        hits.push([amount, cause]);
        return true;
      },
    });
    const lavaId = registry.byNameGet('lava')!.id;
    blocks.set(key(5, 5, 5), lavaId);
    system.update(1, player(5, 5, 5));
    expect(hits.length).toBeGreaterThan(0);

    blocks.delete(key(5, 5, 5));
    hits.length = 0;
    system.update(1, player(20, 20, 20));
    expect(hits).toHaveLength(0);
  });

  it('LavaSystem：扫描范围内但未接触不扣血，脚下岩浆块生效，总闸关闭跳过伤害', () => {
    const blocks = new Map<string, number>();
    const hits: Array<[number, string]> = [];
    const { system, registry } = makeSystem(blocks, {
      hurtPlayer: (amount, cause) => {
        hits.push([amount, cause]);
        return true;
      },
    });
    const lavaId = registry.byNameGet('lava')!.id;
    const magmaId = registry.byNameGet('magma_block')!.id;

    // 距玩家 4 格：仍在扫描 / 引燃范围内，但没有实际接触，不能造成灼伤。
    blocks.set(key(9, 5, 5), lavaId);
    system.update(1, player(5, 5, 5));
    expect(hits).toHaveLength(0);

    // 岩浆块是实心地面：玩家脚下方块也应造成 1 点伤害。
    blocks.set(key(5, 4, 5), magmaId);
    system.update(1, player(5, 5, 5));
    expect(hits).toContainEqual([LAVA.magmaDamage, '岩浆块']);

    // 天气 / 季节总闸关闭后，即使岩浆就在脚部也不产生伤害。
    system.enabled = false;
    hits.length = 0;
    blocks.set(key(5, 5, 5), lavaId);
    system.update(1, player(5, 5, 5));
    expect(hits).toHaveLength(0);
  });

  it('LavaSystem：喷涌口写入瞬时 lava 并在到期后回落 air', () => {
    const seed = 20261225;
    const day = 10;
    let fx = -1;
    const fy = 20;
    let fz = -1;
    for (let x = 0; x < 300 && fx < 0; x++) {
      for (let z = 0; z < 300; z++) {
        if (lavaVentErupts(seed, x, fy, z, day).active) {
          fx = x;
          fz = z;
          break;
        }
      }
    }
    expect(fx).toBeGreaterThanOrEqual(0);

    const blocks = new Map<string, number>();
    const { system, registry, emitted } = makeSystem(blocks, { getDay: () => day, seed });
    const fountainId = registry.byNameGet('lava_fountain')!.id;
    blocks.set(key(fx, fy, fz), fountainId);

    system.update(1, player(fx, fy, fz));
    expect(system.transientCount).toBeGreaterThan(0);
    const eruptionEvents = () => emitted.filter(([name]) => name === 'lava:vent:eruption').length;
    expect(eruptionEvents()).toBe(1);
    expect([...blocks.values()].some((id) => id === fountainId)).toBe(true);

    system.update(100, player(fx, fy, fz));
    expect(system.transientCount).toBe(0);
    expect(eruptionEvents()).toBe(1);
    for (const [k, id] of blocks) {
      if (k === key(fx, fy, fz)) continue;
      expect(id).not.toBe(registry.byNameGet('lava')!.id);
    }
  });
});
