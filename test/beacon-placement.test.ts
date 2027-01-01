/**
 * PR #140 评审修复回归：
 * - 信标必须是「方块形态」：配方产物解析为 b:<id>，掉落拾取走方块入包，手持可右键放置；
 *   （旧实现产物是 item:beacon 且 ITEMS 登记同名物品，物品栈没有放置处理器 → 信标无法放置。）
 * - 潮涌核心物品仍可放进合法水格（且新增的玩家 AABB 自嵌保护不误伤相邻水格）；
 * - 潮涌气泡按真实时间周期触发（旧实现十几秒才冒一簇）；
 * - 信标选择经 Player.updateBeaconBuffs 真实授予 speed。
 *
 * Player 构造会建 three 模型并经 modelResources 取 canvas 纹理；node 环境用最小 2D 上下文桩。
 */

import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CHUNK_SIZE as CS } from '../src/core/types';
import { CRAFTING_RECIPES, materialToStack } from '../src/player/crafting';
import { Player } from '../src/player/player';
import { itemDef, SurvivalState } from '../src/player/survival';
import { EventService } from '../src/services/events/EventService';
import { BeaconStore } from '../src/world/beacon';
import { BlockRegistry, registerBuiltinBlocks } from '../src/world/blocks';
import { Buffs } from '../src/world/buffs';
import { World } from '../src/world/world';

beforeAll(() => {
  const noop = () => {};
  const ctx2d = new Proxy(
    {
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      getImageData: () => ({ data: [] }),
    },
    {
      get(t, p) {
        if (p in t) return (t as Record<string | symbol, unknown>)[p];
        return noop;
      },
      set: () => true,
    },
  );
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) =>
      tag === 'canvas'
        ? { width: 8, height: 8, style: {}, addEventListener: noop, getContext: () => ctx2d }
        : { style: {}, appendChild: noop, addEventListener: noop },
  };
});

function makePlayer() {
  const reg = new BlockRegistry();
  registerBuiltinBlocks(reg);
  const events = new EventService();
  const stone = reg.byNameGet('stone').id;
  const generator = {
    seed: 2026,
    surfaceHeight: () => 20,
    biomeAt: () => 'plains',
    generateChunk(_cx: number, _cz: number, data: Uint16Array) {
      const idx = (x: number, y: number, z: number) => (y * CS + z) * CS + x;
      for (let z = 0; z < CS; z++) {
        for (let x = 0; x < CS; x++) for (let y = 0; y <= 19; y++) data[idx(x, y, z)] = stone;
      }
    },
  };
  const world = new World(reg, generator as never, events);
  world.ensureChunk(0, 0);
  const survival = new SurvivalState(events, reg);
  survival.mode = 'survival';
  const hotbar: { slots: unknown[]; index: number } = { slots: [], index: 0 };
  const burst = vi.fn();
  const atlas = {
    texture: {},
    makeItemGeometry: () => new THREE.BufferGeometry(),
    makeBlockGeometry: () => new THREE.BufferGeometry(),
  };
  const player = new Player(
    world,
    { add() {} } as never,
    {} as never,
    reg,
    atlas as never,
    events,
    { place() {}, click() {} } as never,
    { burst } as never,
    survival,
    hotbar as never,
    {} as never,
    { add() {} } as never,
    false,
  );
  return { reg, world, events, survival, player, hotbar, burst };
}

type BuffDriver = {
  updateConduitBuffs: (dt: number) => void;
  updateBeaconBuffs: (dt: number) => void;
};
const driverOf = (p: Player): BuffDriver => p as unknown as BuffDriver;

describe('PR140 修复 · 信标物品形态与放置', () => {
  it('信标配方产物解析为方块栈，且 beacon 不再登记为物品（掉落走方块入包）', () => {
    const { reg, survival } = makePlayer();
    const recipe = CRAFTING_RECIPES.find((r) => r.id === 'beacon');
    expect(recipe).toBeTruthy();
    const stack = materialToStack(recipe!.result.material, reg);
    expect(stack?.kind).toBe('block');
    expect(stack && stack.kind === 'block' ? stack.id : -1).toBe(reg.byNameGet('beacon').id);
    // 同名物品定义必须移除：否则 addDrop 会因 itemDef 优先把掉落物路由成 i:beacon
    expect(itemDef('beacon')).toBeUndefined();

    const beaconId = reg.byNameGet('beacon').id;
    expect(survival.addDrop('beacon', 1)).toBe(true);
    expect(survival.countKey(`b:${beaconId}`)).toBe(1);
    expect(survival.countKey('i:beacon')).toBe(0);
  });

  it('手持信标方块栈右键石面：真实走 useSelected 放置到顶面格', () => {
    const { reg, world, survival, player, hotbar } = makePlayer();
    const beaconId = reg.byNameGet('beacon').id;
    survival.addBlock(beaconId, 1);
    hotbar.slots[0] = { kind: 'block', id: beaconId };
    hotbar.index = 0;
    player.setHeldStack(hotbar.slots[0] as never);
    player.target = {
      x: 8,
      y: 19,
      z: 8,
      nx: 0,
      ny: 1,
      nz: 0,
      block: reg.byNameGet('stone').id,
    } as never;

    player.useSelected();

    expect(world.getBlock(8, 20, 8)).toBe(beaconId);
    expect(survival.countKey(`b:${beaconId}`)).toBe(0); // 已消耗
  });

  it('潮涌核心物品仍可放进有实心底的水格（AABB 自嵌保护不误伤）', () => {
    const { reg, world, survival, player, hotbar } = makePlayer();
    const conduitId = reg.byNameGet('conduit').id;
    world.setBlock(9, 20, 9, reg.byNameGet('stone').id);
    world.setBlock(9, 21, 9, reg.byNameGet('water').id);
    survival.addItem('conduit', 1);
    hotbar.slots[0] = { kind: 'item', id: 'conduit' };
    hotbar.index = 0;
    player.setHeldStack(hotbar.slots[0] as never);
    // 站在水格南侧相邻位置，视线向北略向下
    player.pos.set(9.5, 20, 11.5);
    player.yaw = 0;
    player.pitch = -0.06;

    player.useSelected();

    expect(world.getBlock(9, 21, 9)).toBe(conduitId);
    expect(survival.countKey('i:conduit')).toBe(0);
  });
});

describe('PR140 修复 · 潮涌气泡节奏', () => {
  it('持续在核心旁水下：10 秒内触发多簇气泡并续期 buff', () => {
    const { reg, world, player, burst } = makePlayer();
    const conduitId = reg.byNameGet('conduit').id;
    world.setBlock(8, 21, 8, conduitId);
    let now = 0;
    player.buffs = new Buffs(() => now);
    player.inWater = true;
    player.pos.set(8.5, 21, 8.5);

    const d = driverOf(player);
    for (let i = 0; i < 100; i++) {
      now += 0.1;
      d.updateConduitBuffs(0.1);
    }
    // 首次扫描后约每 0.4s 一簇，10s 应远超旧实现的 ~1 簇 / 20s
    expect(burst.mock.calls.length).toBeGreaterThanOrEqual(10);
    expect(player.buffs.has('haste')).toBe(true);
    expect(player.buffs.has('waterBreathing')).toBe(true);
  });
});

describe('PR140 修复 · 信标效果接线', () => {
  it('范围内选择迅捷：updateBeaconBuffs 经仓库授予 speed', () => {
    const { reg, world, events, player } = makePlayer();
    const beaconId = reg.byNameGet('beacon').id;
    const copper = reg.byNameGet('copper_block').id;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) world.setBlock(8 + dx, 20, 8 + dz, copper);
    }
    world.setBlock(8, 21, 8, beaconId);
    const store = new BeaconStore(world, reg, events);
    events.emit('block:place', { x: 8, y: 21, z: 8, block: beaconId });
    expect(store.at(8, 21, 8)?.active).toBe(true);
    store.setSelection(8, 21, 8, { primary: 'speed', secondary: null });

    let now = 0;
    player.buffs = new Buffs(() => now);
    player.beacons = store;
    player.pos.set(8.5, 20, 8.5);

    const d = driverOf(player);
    for (let i = 0; i < 10; i++) {
      now += 0.016;
      d.updateBeaconBuffs(0.016);
    }
    expect(player.buffs.has('speed')).toBe(true);
  });
});
