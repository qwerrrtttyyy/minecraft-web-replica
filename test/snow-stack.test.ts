/**
 * P5-13 薄雪多层堆叠 + 踩踏留痕回归（独立用例，不改 visual-check / hud-layout）。
 *
 * 覆盖：
 * 1. 层级家族纯函数：1↔8 边界、升级 / 降级 / 满层钳制；
 * 2. 变体注册账本：id 381..387 末位追加、hidden、仅满层实心、后续 mod 从 390 起；
 * 3. 网格化：几何高度 = level × 1/8，8 层与整格等价，Greedy 顶面合并；
 * 4. 生成衔接：地形仍只写基础 snow_layer，不产生任何变体；
 * 5. 融化逐层退降：高温 / 热源下一拍退一层直至清空，单调不跳层；
 * 6. 存档往返：变体 id 经 palette 名持久化，读档还原；
 * 7. 踩踏反馈：雪声增益 + 雪雾粒子 + 贴花写入；升级 / 降层交互；
 * 8. 贴花池：容量上限、左右脚交替、限时淡出（纯逻辑，无 DOM）。
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventService } from '../src/core/events';
import { SNOW_LAYER } from '../src/core/tuning';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import { SnowTrackPool } from '../src/gfx/snowTrackState';
import { Player } from '../src/player/player';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { DefaultGenerator } from '../src/world/generator';
import { meshChunk } from '../src/world/mesher';
import { buildMeshConfig } from '../src/world/meshSource';
import { SnapshotMeshSource } from '../src/world/snapshotSource';
import {
  isSnowLayerId,
  nextSnowLevelId,
  prevSnowLevelId,
  registerSnowLayerVariants,
  SNOW_LAYER_BASE_ID,
  snowLevelId,
  snowLevelOf,
} from '../src/world/snowLayer';
import { SnowMeltSystem } from '../src/world/snowMelt';
import { World } from '../src/world/world';

const CS = CHUNK_SIZE;
const W = CS + 2;
const snapAt = (lx: number, y: number, lz: number) => (y * W + lz) * W + lx;

function makeRegistry(withVariants = true): BlockRegistry {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  if (withVariants) registerSnowLayerVariants(reg);
  return reg;
}

describe('雪层层级 · 纯函数边界', () => {
  it('家族 id 区间与层级换算（380=1 层 … 387=8 层）', () => {
    expect(SNOW_LAYER_BASE_ID).toBe(380);
    expect(isSnowLayerId(379)).toBe(false);
    expect(isSnowLayerId(380)).toBe(true);
    expect(isSnowLayerId(387)).toBe(true);
    expect(isSnowLayerId(388)).toBe(false);
    expect(snowLevelOf(380)).toBe(1);
    expect(snowLevelOf(387)).toBe(8);
    expect(snowLevelId(1)).toBe(380);
    expect(snowLevelId(8)).toBe(387);
    // 越界钳制
    expect(snowLevelId(0)).toBe(380);
    expect(snowLevelId(99)).toBe(387);
  });

  it('升级链 1→8 单调，满层后返回 null；降级链 8→1 单调，1 层降为空气', () => {
    let id: number | null = 380;
    for (let lv = 2; lv <= 8; lv++) {
      id = nextSnowLevelId(id!);
      expect(id).toBe(379 + lv);
    }
    expect(nextSnowLevelId(id!)).toBeNull();
    expect(nextSnowLevelId(999)).toBeNull();
    for (let lv = 7; lv >= 1; lv--) {
      id = prevSnowLevelId(id!);
      expect(id).toBe(379 + lv);
    }
    expect(prevSnowLevelId(id!)).toBe(0);
    expect(prevSnowLevelId(0)).toBe(0);
    expect(prevSnowLevelId(999)).toBe(0);
  });
});

describe('雪层层级 · 登记账本', () => {
  it('变体占用 381..387；仅满 8 层实心；hidden；掉基础雪', () => {
    const reg = makeRegistry();
    for (let lv = 2; lv <= 8; lv++) {
      const d = reg.byNameGet(`snow_layer_${lv}`);
      expect(d).toBeDefined();
      expect(d!.id).toBe(379 + lv);
      expect(d!.shape).toBe('layer');
      expect(d!.layerLevel).toBe(lv);
      expect(d!.hidden).toBe(true);
      expect(d!.solid).toBe(lv === 8);
      expect(d!.drops).toEqual([{ name: 'snow_layer', count: 1 }]);
    }
    expect(reg.byNameGet('snow_layer')!.layerLevel).toBe(1);
    expect(reg.byNameGet('snow_layer')!.solid).toBe(false);
  });

  it('内置段输出不变（421），变体之后的 mod 分配从 465 起（末位追加语义）', () => {
    const bare = new BlockRegistry();
    registerBuiltinBlocks(bare);
    expect(bare.all().length).toBe(421);
    const modBare = bare.register({
      name: 'my_mod:first',
      label: '首个',
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: { top: 'stone', bottom: 'stone', side: 'stone' },
    });
    // 分配器常量起点已顺延到 465（雪层家族 380~387、潮涌核心 388、信标 389、行星式 390~425、溶洞 426~457 与流水 458~464 由历次内容更新占用）；
    // 此处裸表（仅内置）首个 mod 同样落在 426。
    expect(modBare.id).toBe(465);

    const reg = makeRegistry();
    const mod = reg.register({
      name: 'my_mod:after_snow_stack',
      label: '雪后',
      shape: 'cube',
      solid: true,
      opaque: true,
      liquid: false,
      transparentPass: false,
      lightEmission: 0,
      hardness: 1,
      sound: 'stone',
      tiles: { top: 'stone', bottom: 'stone', side: 'stone' },
    });
    expect(mod.id).toBe(465);
  });

  it('重复注册幂等（同注册表二次调用不抛错、不新增）', () => {
    const reg = makeRegistry();
    const n = reg.all().length;
    registerSnowLayerVariants(reg);
    expect(reg.all().length).toBe(n);
  });
});

describe('雪层层级 · 网格化', () => {
  function fakeAtlas() {
    const order = new Map<string, number>();
    return {
      uv(name: string): [number, number, number, number] {
        if (!order.has(name)) order.set(name, order.size);
        const i = order.get(name)!;
        const u0 = (i % 16) / 16;
        const v0 = Math.floor(i / 16) / 16;
        return [u0, v0, u0 + 1 / 16, v0 + 1 / 16];
      },
      hasTile() {
        return false;
      },
    };
  }

  function layerSnapshot(reg: BlockRegistry, level: number) {
    const grass = reg.byNameGet('grass')!.id;
    const id = snowLevelId(level);
    const data = new Uint16Array(W * W * WORLD_HEIGHT);
    const sky = new Uint8Array(W * W * WORLD_HEIGHT).fill(15);
    const block = new Uint8Array(W * W * WORLD_HEIGHT);
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        data[snapAt(lx + 1, 30, lz + 1)] = grass;
        if (lx >= 5 && lx <= 8 && lz >= 5 && lz <= 8) data[snapAt(lx + 1, 31, lz + 1)] = id;
      }
    }
    return { cx: 0, cz: 0, y0: 0, data, sky, block, known: null };
  }

  /** 收集 (5..8, ?, 5..8) 区域顶点，返回出现的 y 值集合 */
  function cellYs(mesh: ReturnType<typeof meshChunk>): number[] {
    const g = mesh.opaque!;
    const P = g.positions as number[];
    const ys = new Set<number>();
    for (let i = 0; i < P.length / 3; i++) {
      const x = P[i * 3];
      const z = P[i * 3 + 2];
      if (x >= 5 && x <= 9 && z >= 5 && z <= 9) ys.add(Math.round(P[i * 3 + 1] * 1000) / 1000);
    }
    return [...ys].sort((a, b) => a - b);
  }

  it('几何高度 = level × 1/8：2 层 31.25、5 层 31.625、8 层 32（整格）', () => {
    const reg = makeRegistry();
    for (const [level, top] of [
      [2, 31.25],
      [5, 31.625],
      [8, 32],
    ] as const) {
      const cfg = buildMeshConfig(reg, fakeAtlas() as never, false, 1);
      const out = meshChunk(new SnapshotMeshSource(cfg, layerSnapshot(reg, level)));
      const ys = cellYs(out);
      expect(ys).toContain(top);
      // 顶点不应超过该层顶面
      expect(Math.max(...ys)).toBeCloseTo(top, 6);
    }
  });

  it('Greedy 将 4×4 同层顶面合并为单个 quad', () => {
    const reg = makeRegistry();
    const snap = layerSnapshot(reg, 3);
    const out = meshChunk(new SnapshotMeshSource(buildMeshConfig(reg, fakeAtlas() as never, true, 1), snap));
    const g = out.opaque!;
    const P = g.positions as number[];
    const I = g.indices as number[];
    let quads = 0;
    for (let q = 0; q < I.length / 6; q++) {
      const b = q * 4;
      let allTop = true;
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
      for (let k = 0; k < 4; k++) {
        const y = P[(b + k) * 3 + 1];
        if (Math.abs(y - 31.375) > 1e-6) allTop = false;
        minX = Math.min(minX, P[(b + k) * 3]);
        maxX = Math.max(maxX, P[(b + k) * 3]);
        minZ = Math.min(minZ, P[(b + k) * 3 + 2]);
        maxZ = Math.max(maxZ, P[(b + k) * 3 + 2]);
      }
      if (allTop && minX >= 5 && maxX <= 9 && minZ >= 5 && maxZ <= 9) {
        quads++;
        expect([minX, maxX, minZ, maxZ]).toEqual([5, 9, 5, 9]);
      }
    }
    expect(quads).toBe(1);
  });
});

describe('雪层层级 · 生成与融化衔接', () => {
  it('地形生成仍只写基础 snow_layer（不出现任何层级变体）', () => {
    const reg = makeRegistry();
    const gen = new DefaultGenerator(20261129, reg);
    for (const [cx, cz] of [
      [0, 0],
      [3, -2],
      [-4, 5],
    ] as const) {
      const data = new Uint16Array(CS * CS * WORLD_HEIGHT);
      gen.generateChunk(cx, cz, data);
      for (let i = 0; i < data.length; i++) {
        // 只禁雪层变体（381~387）；1.6.12 起行星式内容更新（388+）也会合法生成
        if (data[i] > SNOW_LAYER_BASE_ID && data[i] <= SNOW_LAYER_BASE_ID + 7)
          throw new Error(`生成出现了变体 id ${data[i]}`);
      }
    }
  });

  it('热源旁逐层退降：5 层 → 4 → 3 → 2 → 1 → 清空，不跳层', () => {
    const reg = makeRegistry();
    const ground = 30;
    const gen = {
      seed: 1,
      generateChunk(_cx: number, _cz: number, data: Uint16Array) {
        const grass = reg.byNameGet('grass')!.id;
        for (let lz = 0; lz < CS; lz++) for (let lx = 0; lx < CS; lx++) data[(ground * CS + lz) * CS + lx] = grass;
      },
      surfaceHeight: () => ground,
      biomeAt: () => 'plains',
      columnInfo: (x: number, z: number) => ({
        x,
        z,
        height: ground,
        biome: 'plains' as const,
        temperature: 0.9,
        humidity: 0.5,
        slope: 0,
      }),
    };
    const world = new World(reg, gen as never, new EventService());
    world.ensureChunk(0, 0);
    world.setBlock(6, ground + 1, 5, reg.byNameGet('campfire')!.id);
    const startId = snowLevelId(5);
    world.setBlock(5, ground + 1, 5, startId);
    const melt = new SnowMeltSystem({ world, registry: reg, seed: 7, temperatureAt: () => 0.05, daylight: () => 1 });
    const seq: number[] = [world.getBlock(5, ground + 1, 5)];
    let meltedTotal = 0;
    for (let i = 0; i < 10 && seq[seq.length - 1] !== 0; i++) {
      melt.update(0.5, { x: 5, z: 5 });
      meltedTotal += melt.stats.melted;
      seq.push(world.getBlock(5, ground + 1, 5));
    }
    expect(seq).toEqual([startId, 383, 382, 381, 380, 0]);
    // stats.melted 是单拍计数（每拍清零），累计应为 5 层
    expect(meltedTotal).toBe(5);
  });
});

describe('雪层层级 · 存档往返', () => {
  it('变体 id 经 palette 名序列化并原样读回', () => {
    const reg = makeRegistry();
    const events = new EventService();
    const gen = { generateChunk() {}, surfaceHeight: () => 32, seed: 1, biomeAt: () => 'plains' };
    const src = new World(reg, gen as never, events);
    const id = snowLevelId(4);
    src.setBlock(5, 40, 5, id);
    const { palette, entries } = src.serializeEdits();
    expect(palette).toContain('snow_layer_4');

    const dst = new World(reg, gen as never, events);
    dst.stageEdits(palette, entries);
    expect(dst.commitStagedEdits()).toEqual({ resolved: 1, unresolved: 0 });
    const chunk = dst.ensureChunk(0, 0);
    expect(chunk.data[chunk.idx(5, 40, 5)]).toBe(id);
  });
});

describe('踩踏留痕 · 贴花池（纯逻辑）', () => {
  it('环形池容量上限 + 左右脚交替 + 定时淡出，全程确定性', () => {
    const life = 2;
    const a = new SnowTrackPool(4, life);
    const b = new SnowTrackPool(4, life);
    for (let i = 0; i < 6; i++) {
      a.add(i, 31, 0, 0.5);
      b.add(i, 31, 0, 0.5);
    }
    expect(a.activeCount).toBe(4);
    expect(a.slots.map((s) => s.side)).toEqual(b.slots.map((s) => s.side));
    expect(a.slots[0].side).toBe(0);
    expect(a.slots[1].side).toBe(1);
    // 新槽位全透明
    expect(a.alphaOf(0)).toBe(SNOW_LAYER.trackAlpha);
    // 推进到淡出区间再比较两池一致
    a.update(1.5);
    b.update(1.5);
    for (let i = 0; i < 4; i++) expect(a.alphaOf(i)).toBe(b.alphaOf(i));
    expect(a.alphaOf(0)).toBeLessThan(SNOW_LAYER.trackAlpha);
    // 寿命耗尽即停用、alpha 归零
    a.update(0.6);
    expect(a.activeCount).toBe(0);
    expect(a.alphaOf(0)).toBe(0);
  });
});

describe('踩踏与堆叠交互（Player 最小装配）', () => {
  interface Call {
    kind: string;
    args: unknown[];
  }

  function assemble(opts: { survival: boolean; withTracks?: boolean }) {
    const reg = makeRegistry();
    const cells = new Map<string, number>();
    const placed: { x: number; y: number; z: number; id: number }[] = [];
    const removed: { x: number; y: number; z: number }[] = [];
    const calls: Call[] = [];
    const drops: { name: string; count: number; x: number; y: number; z: number }[] = [];
    const trackAdds: { x: number; y: number; z: number; yaw: number }[] = [];
    const world = {
      getBlock(x: number, y: number, z: number) {
        return cells.get(`${x},${y},${z}`) ?? 0;
      },
      setBlock(x: number, y: number, z: number, id: number) {
        const key = `${x},${y},${z}`;
        if (cells.has(key)) removed.push({ x, y, z });
        cells.set(key, id);
        placed.push({ x, y, z, id });
        return true;
      },
      isSolidAt: () => true,
      getSkyLight: () => 15,
      generator: { seed: 1, biomeAt: () => 'plains' },
      registry: reg,
    };
    const sound = {
      step: (...args: unknown[]) => calls.push({ kind: 'step', args }),
      dig: (...args: unknown[]) => calls.push({ kind: 'dig', args }),
      place: (...args: unknown[]) => calls.push({ kind: 'place', args }),
      click: () => {},
    };
    const particles = {
      burst: (...args: unknown[]) => calls.push({ kind: 'burst', args }),
    };
    // Player 构造器会建 PlayerModel（需 DOM canvas），这里改为「原型 + 手工字段」装配：
    // 只调用被测的纯交互方法（升级 / 削层 / 踩踏反馈），不触碰渲染模型。
    const player = Object.create(Player.prototype) as Record<string, unknown>;
    const dropManager = {
      spawn: (name: string, count: number, x: number, y: number, z: number) => drops.push({ name, count, x, y, z }),
    };
    Object.assign(player, {
      target: null,
      registry: reg,
      world,
      pos: new THREE.Vector3(0, 40, 0),
      width: 0.6,
      height: 1.8,
      survival: { isSurvival: opts.survival },
      paintings: null,
      falling: null,
      botany: null,
      snowTracks: null,
      events: new EventService(),
      sound,
      particles,
      atlas: { avgColor: () => [1, 1, 1] },
      swingT: 1,
      mineHarvest: true,
      daylight: 1,
      yaw: 0,
      dropManager,
    });
    if (opts.withTracks) {
      player.snowTracks = {
        add: (x: number, y: number, z: number, yaw: number) => trackAdds.push({ x, y, z, yaw }),
        update: () => {},
      };
    }
    return { reg, player, calls, placed, removed, drops, trackAdds, dropManager, cells };
  }

  it('踩踏雪面：雪声增益 + 雪雾粒子 + 贴花各触发一次', () => {
    const ctx = assemble({ survival: true, withTracks: true });
    const p = ctx.player as unknown as { snowStepFeedback(id: number, cellY: number): void };
    p.snowStepFeedback(snowLevelId(3), 30);
    const steps = ctx.calls.filter((c) => c.kind === 'step');
    const bursts = ctx.calls.filter((c) => c.kind === 'burst');
    expect(steps).toHaveLength(1);
    expect(steps[0].args[0]).toBe('cloth');
    expect(steps[0].args[1]).toBe(SNOW_LAYER.stepGain);
    expect(bursts).toHaveLength(1);
    expect(bursts[0].args[4]).toBe(SNOW_LAYER.mistCount);
    expect(ctx.trackAdds).toHaveLength(1);
    // Player 传入的是雪面顶面高度；渲染层自行加 0.004 偏移避免 z-fighting。
    expect(ctx.trackAdds[0].y).toBeCloseTo(30 + 3 * SNOW_LAYER.heightStep, 6);
  });

  it('放置升级 1→8 循环：每次落下一层 id，满层后拒绝且不写库', () => {
    const ctx = assemble({ survival: false });
    const p = ctx.player as unknown as {
      target: unknown;
      placeBlockDef(def: unknown, stack: unknown): boolean;
    };
    const base = ctx.reg.byNameGet('snow_layer')!;
    const stack = { kind: 'block' as const, id: base.id };
    for (let lv = 1; lv <= 7; lv++) {
      p.target = { block: snowLevelId(lv), x: 1, y: 31, z: 1, nx: 0, ny: 1, nz: 0, dist: 1 };
      expect(p.placeBlockDef(base, stack)).toBe(true);
    }
    const ids = ctx.placed.map((r) => r.id);
    expect(ids).toEqual([381, 382, 383, 384, 385, 386, 387]);
    // 满层再放：不再原地升级，回退通用路径把新层放到整块上方（仍消耗物品）
    p.target = { block: snowLevelId(8), x: 1, y: 31, z: 1, nx: 0, ny: 1, nz: 0, dist: 1 };
    expect(p.placeBlockDef(base, stack)).toBe(true);
    expect(ctx.placed[ctx.placed.length - 1]).toEqual({ x: 1, y: 32, z: 1, id: base.id });
  });

  it('破坏降层：4 层削成 3 层并掉 1 个基础薄雪（生存）', () => {
    const ctx = assemble({ survival: true });
    const p = ctx.player as unknown as {
      target: unknown;
      breakBlock(): void;
      dropManager: unknown;
      mineHarvest: boolean;
    };
    p.dropManager = ctx.dropManager;
    p.mineHarvest = true;
    p.target = { block: snowLevelId(4), x: 2, y: 31, z: 2, nx: 0, ny: 1, nz: 0, dist: 1 };
    p.breakBlock();
    expect(ctx.cells.get('2,31,2')).toBe(snowLevelId(3));
    expect(ctx.drops).toEqual([{ name: 'snow_layer', count: 1, x: 2, y: 31, z: 2 }]);
  });
});
