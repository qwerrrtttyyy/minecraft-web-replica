/**
 * v1.2.0 服务层纯逻辑回归（Vitest 迁移自 services-check.cjs，issue #53）。
 * 直接消费 src TS 源码，断言语义与原 cjs 版逐条对应；无浏览器 / 无 three。
 */
import { describe, expect, it } from 'vitest';
import { type APIDeps, type CraftAPI, createCraftAPI } from '../src/api/CraftAPI';
import * as shim from '../src/core/events';
import { WORLD_HEIGHT } from '../src/core/types';
import { recipeRegistry } from '../src/player/crafting';
import { LocalStorageProvider, normalizeSave, sanitizeFurnaceSlots, validateSave } from '../src/save/save';
import { EventChannel } from '../src/services/events/EventChannel';
import { EventService } from '../src/services/events/EventService';
import type { PluginContext, PluginDefinition } from '../src/services/plugins/PluginContext';
import { PluginService, scopeAPI } from '../src/services/plugins/PluginService';
import { ServiceContainer, token } from '../src/services/ServiceContainer';
import { MAX_BLOCK_ID } from '../src/world/blocks';

interface SaveLike {
  version: number;
  palette?: string[];
  seed?: number;
  mode?: string;
  edits?: unknown[];
  player?: unknown;
  survival?: unknown;
  dayCount?: number;
  botany?: { plants: unknown[][]; soil: unknown[][]; strains: unknown[][] };
  furnaces?: { v: number; cells: unknown[] };
}

interface BlockDef {
  id: number;
  name: string;
  drops?: { name: string }[];
}

const throws = (fn: () => unknown, re?: RegExp) => {
  let msg = '';
  let threw = false;
  try {
    fn();
  } catch (e) {
    threw = true;
    msg = (e as Error).message;
  }
  expect(threw, '期望抛出异常但没有').toBe(true);
  if (re) expect(msg).toMatch(re);
};
const notThrows = (fn: () => unknown) => expect(fn).not.toThrow();

describe('服务容器', () => {
  it('容器 provide/require 往返', () => {
    const c = new ServiceContainer();
    const t = token('a');
    const v = { n: 1 };
    expect(c.provide(t, v)).toBe(v);
    expect(c.require(t)).toBe(v);
  });

  it('容器 optional / has / keys', () => {
    const c = new ServiceContainer();
    const a = token('a');
    const b = token('b');
    c.provide(a, 1);
    expect(c.optional(b)).toBeUndefined();
    expect(c.has(a)).toBe(true);
    expect(c.keys()).toEqual(['a']);
  });

  it('容器拒绝重复注册', () => {
    const c = new ServiceContainer();
    const t = token('a');
    c.provide(t, 1);
    throws(() => c.provide(t, 2), /重复注册/);
  });

  it('容器 require 未注册服务直接抛错', () => {
    const c = new ServiceContainer();
    throws(() => c.require(token('missing')), /未注册/);
  });

  it('容器逆序 dispose', () => {
    const c = new ServiceContainer();
    const order: string[] = [];
    c.provide(token('first'), { dispose: () => order.push('first') });
    c.provide(token('second'), { dispose: () => order.push('second') });
    c.dispose();
    expect(order).toEqual(['second', 'first']);
    throws(() => c.provide(token('x'), 1), /已销毁/);
  });
});

describe('事件服务', () => {
  it('on/emit 派发', () => {
    const ev = new EventService();
    let got: { seed: number } | null = null;
    ev.on('game:start', (p) => {
      got = p;
    });
    ev.emit('game:start', { seed: 42 });
    expect((got as { seed: number }).seed).toBe(42);
  });

  it('off 取消订阅', () => {
    const ev = new EventService();
    let n = 0;
    const fn = () => n++;
    ev.on('game:pause', fn);
    ev.off('game:pause', fn);
    ev.emit('game:pause', { paused: true });
    expect(n).toBe(0);
  });

  it('M11 过期 off() 不抹掉后续同类型订阅', () => {
    const ev = new EventService();
    let a = 0;
    let b = 0;
    const fnA = () => a++;
    const fnB = () => b++;
    const offA = ev.on('game:start', fnA);
    ev.off('game:start', fnA); // 先把 fnA 直接移除，offA 变为 stale
    ev.on('game:start', fnB); // 新订阅复用同 key
    offA(); // 旧 unsubscribe 应该不误删 fnB
    ev.emit('game:start', { seed: 1 });
    expect(a).toBe(0);
    expect(b).toBe(1);
  });

  it('同一事件多个订阅者均收到', () => {
    const ev = new EventService();
    let a = 0;
    let b = 0;
    ev.on('game:start', () => a++);
    ev.on('game:start', () => b++);
    ev.emit('game:start', { seed: 1 });
    expect(a + b).toBe(2);
  });

  it('订阅者抛错被隔离，不阻断其他订阅者', () => {
    const ev = new EventService();
    const errors: { label: string }[] = [];
    ev.setErrorHandler((i) => errors.push(i));
    let survived = 0;
    ev.on(
      'block:break',
      () => {
        throw new Error('插件炸了');
      },
      'bad-plugin',
    );
    ev.on(
      'block:break',
      () => {
        survived++;
      },
      'good-plugin',
    );
    ev.emit('block:break', { x: 0, y: 1, z: 0, block: 1 });
    expect(survived).toBe(1);
    expect(errors.length).toBe(1);
    expect(errors[0].label).toBe('bad-plugin');
  });

  it('stats 记录派发次数与订阅数', () => {
    const ev = new EventService();
    const off = ev.on('game:start', () => {});
    ev.emit('game:start', { seed: 1 });
    ev.emit('game:start', { seed: 2 });
    const s = ev.stats();
    expect(s.emitted['game:start']).toBe(2);
    expect(s.subscribers).toBe(1);
    off();
    expect(ev.stats().subscribers).toBe(0);
  });

  it('onAny 全局观测', () => {
    const ev = new EventService();
    const seen: string[] = [];
    const off = ev.onAny((t) => seen.push(t));
    ev.emit('save:done', { bytes: 10 });
    off();
    ev.emit('save:done', { bytes: 11 });
    expect(seen).toEqual(['save:done']);
  });

  it('once 只触发一次', () => {
    const ev = new EventService();
    let n = 0;
    ev.once('game:start', () => n++);
    ev.emit('game:start', { seed: 1 });
    ev.emit('game:start', { seed: 2 });
    expect(n).toBe(1);
  });

  it('EventChannel 作用域订阅可一次性清理', () => {
    const ev = new EventService();
    const ch = new EventChannel(ev, 'demo:plugin');
    ch.on('block:place', () => {});
    ch.on('block:break', () => {});
    expect(ev.stats().subscribers).toBe(2);
    expect(ev.stats().channels.includes('demo:plugin')).toBe(true);
    ch.dispose();
    expect(ev.stats().subscribers).toBe(0);
    expect(!ev.stats().channels.includes('demo:plugin')).toBe(true);
    throws(() => ch.on('block:place', () => {}), /已关闭/);
  });

  it('事件环深度保护', () => {
    const ev = new EventService();
    const errors: { error: unknown }[] = [];
    ev.setErrorHandler((i) => errors.push(i));
    let n = 0;
    ev.on('game:pause', () => {
      n++;
      ev.emit('game:pause', { paused: true });
    });
    ev.emit('game:pause', { paused: true });
    expect(n).toBeLessThanOrEqual(17);
    expect(errors.some((e) => String(e.error).includes('深度'))).toBe(true);
  });

  it('dispose 后不再派发', () => {
    const ev = new EventService();
    let n = 0;
    ev.on('game:start', () => n++);
    ev.dispose();
    ev.emit('game:start', { seed: 1 });
    expect(n).toBe(0);
  });

  it('兼容垫片仍导出 EventBus 别名', () => {
    expect((shim as unknown as Record<string, unknown>).EventBus).toBe(
      (shim as unknown as Record<string, unknown>).EventService,
    );
    expect(typeof (shim as unknown as Record<string, unknown>).EventChannel).toBe('function');
  });

  it('waitFor 收到事件后 resolve', async () => {
    const ev = new EventService();
    const p = ev.waitFor('game:start', 1000);
    ev.emit('game:start', { seed: 7 });
    expect((await p).seed).toBe(7);
  });

  it('waitFor 超时 reject', async () => {
    const ev = new EventService();
    await expect(ev.waitFor('game:start', 25)).rejects.toThrow(/超时/);
  });
});

// ---------- 插件服务 ----------
const makeFakeApi = () => {
  const registeredById = new Map<number, BlockDef>();
  const registeredByName = new Map<string, BlockDef>();
  // 预注册内置方块 id 1~91，模拟 registerBuiltinBlocks 的效果
  for (let i = 1; i <= 91; i++) {
    registeredById.set(i, { id: i, name: `builtin:${i}` });
    registeredByName.set(`builtin:${i}`, { id: i });
  }
  return {
    version: '1.2.0',
    world: { setBlock: () => true, getBlock: () => 0 },
    player: { teleport() {}, setFly() {}, break() {}, place() {}, setCamera() {} },
    save: { import() {}, setProvider() {} },
    blocks: {
      register() {},
      get: (id: number) => id,
    },
    tnt: { ignite() {} },
    entities: { spawn() {}, list: () => [] },
    // 引擎只读诊断视图（真实 Engine 的这几个字段是实例属性；句柄不列入）
    engine: { isMobile: false, fps: 60, elapsed: 0, basePixelRatio: 1, aaMode: 'off' },
    survival: { setMode() {}, respawn() {}, give() {}, damage() {}, heal() {} },
    time: { set() {}, setDayLength() {} },
    settings: { renderDistance() {}, sensitivity() {}, fov() {}, sound() {} },
    plugins: {
      register() {},
      enable() {},
      disable() {},
      unload() {},
      reload() {},
      enableAll() {},
      install() {},
      list: () => [],
    },
    registerBlock(input: BlockDef) {
      if (registeredByName.has(input.name)) throw new Error(`方块名重复: ${input.name}`);
      const id = input.id ?? 200;
      if (id < 1 || id > MAX_BLOCK_ID) throw new Error(`方块 id 超出 1~${MAX_BLOCK_ID}: ${id}`);
      if (registeredById.has(id)) throw new Error(`方块 id 重复: ${id}`);
      const def = { ...input, id, drops: input.drops ?? [{ name: 'self' }] };
      registeredById.set(id, def);
      registeredByName.set(def.name, def);
      return def;
    },
    registerTile() {},
    registerEntity() {},
    setGenerator() {},
    // 透传注册事务（真实实现见 src/api/CraftAPI.ts）
    batch: (fn: () => unknown) => fn(),
    batchAsync: (fn: () => Promise<unknown>) => fn(),
    on() {
      return () => {};
    },
    off() {},
    emit() {},
    events: {
      scope(ns: string, options?: unknown) {
        return { ns, options };
      },
      stats: () => ({ emitted: {}, subscribers: 0, channels: [] }),
      onAny() {
        return () => {};
      },
      waitFor() {
        return Promise.resolve();
      },
    },
  };
};
const makePluginService = () => {
  const ev = new EventService();
  const c = new ServiceContainer();
  const base = makeFakeApi();
  const ps = new PluginService(ev, c, () => base as unknown as CraftAPI);
  return { ev, c, ps, base };
};

describe('插件服务', () => {
  it('插件注册与启用发出生命周期事件', async () => {
    const { ev, ps } = makePluginService();
    const seen: string[] = [];
    ev.on('plugin:registered', () => seen.push('registered'));
    ev.on('plugin:enabled', () => seen.push('enabled'));
    let setup = 0;
    ps.register({
      manifest: { id: 'demo:a', version: '1.0.0' },
      setup() {
        setup++;
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:a');
    expect(setup).toBe(1);
    expect(seen).toEqual(['registered', 'enabled']);
    expect(ps.get('demo:a')!.state).toBe('enabled');
  });

  it('插件拒绝非法 id 与重复注册', () => {
    const { ps } = makePluginService();
    throws(() => ps.register({ manifest: { id: '' }, setup() {} } as unknown as PluginDefinition), /非法/);
    ps.register({ manifest: { id: 'demo:a' }, setup() {} } as unknown as PluginDefinition);
    throws(() => ps.register({ manifest: { id: 'demo:a' }, setup() {} } as unknown as PluginDefinition), /重复注册/);
  });

  it('插件依赖递归启用', async () => {
    const { ps } = makePluginService();
    const order: string[] = [];
    ps.register({
      manifest: { id: 'demo:base' },
      setup() {
        order.push('base');
      },
    } as unknown as PluginDefinition);
    ps.register({
      manifest: { id: 'demo:child', dependencies: ['demo:base'] },
      setup() {
        order.push('child');
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:child');
    expect(order).toEqual(['base', 'child']);
  });

  it('循环依赖被拦截且不冒泡', async () => {
    const { ps } = makePluginService();
    ps.register({ manifest: { id: 'demo:a', dependencies: ['demo:b'] }, setup() {} } as unknown as PluginDefinition);
    ps.register({ manifest: { id: 'demo:b', dependencies: ['demo:a'] }, setup() {} } as unknown as PluginDefinition);
    await ps.enable('demo:a');
    expect(['failed', 'disabled'].includes(ps.get('demo:a')!.state)).toBe(true);
  });

  it('setup 抛错被隔离为 failed 并发出 plugin:error', async () => {
    const { ev, ps } = makePluginService();
    const errs: { error: string }[] = [];
    ev.on('plugin:error', (p) => errs.push(p as { error: string }));
    ps.register({
      manifest: { id: 'demo:boom' },
      setup() {
        throw new Error('init failed');
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:boom');
    expect(ps.get('demo:boom')!.state).toBe('failed');
    expect(errs.length).toBe(1);
    expect(errs[0].error.includes('init failed')).toBe(true);
  });

  it('插件停用后订阅与 teardown 自动清理', async () => {
    const { ev, ps } = makePluginService();
    let teardown = 0;
    ps.register({
      manifest: { id: 'demo:scope' },
      setup(ctx: PluginContext) {
        ctx.events.on('block:break', () => {});
        ctx.onDispose(() => teardown++);
        return () => teardown++;
      },
    } as unknown as PluginDefinition);
    const before = ev.stats().subscribers;
    await ps.enable('demo:scope');
    expect(ev.stats().subscribers).toBe(before + 1);
    ps.disable('demo:scope');
    expect(ev.stats().subscribers).toBe(before);
    expect(teardown).toBe(2);
    expect(ps.get('demo:scope')!.state).toBe('disabled');
  });

  it('插件 unload 后从注册表移除', async () => {
    const { ps } = makePluginService();
    ps.register({ manifest: { id: 'demo:temp' }, setup() {} } as unknown as PluginDefinition);
    await ps.enable('demo:temp');
    ps.unload('demo:temp');
    expect(ps.get('demo:temp')).toBeUndefined();
  });

  it('并发启用依赖插件不再误报循环依赖（child 先）', async () => {
    const { ps } = makePluginService();
    ps.register({
      manifest: { id: 'demo:base' },
      setup: async () => {
        await new Promise((r) => setTimeout(r, 20));
      },
    } as unknown as PluginDefinition);
    ps.register({
      manifest: { id: 'demo:child', dependencies: ['demo:base'] },
      setup() {},
    } as unknown as PluginDefinition);
    await Promise.all([ps.enable('demo:child'), ps.enable('demo:base')]);
    expect(ps.get('demo:base')!.state).toBe('enabled');
    expect(ps.get('demo:child')!.state).toBe('enabled');
  });

  it('并发启用依赖插件不再误报循环依赖（base 先）', async () => {
    const { ps } = makePluginService();
    ps.register({
      manifest: { id: 'demo:base' },
      setup: async () => {
        await new Promise((r) => setTimeout(r, 20));
      },
    } as unknown as PluginDefinition);
    ps.register({
      manifest: { id: 'demo:child', dependencies: ['demo:base'] },
      setup() {},
    } as unknown as PluginDefinition);
    await Promise.all([ps.enable('demo:base'), ps.enable('demo:child')]);
    expect(ps.get('demo:base')!.state).toBe('enabled');
    expect(ps.get('demo:child')!.state).toBe('enabled');
  });

  it('同一插件并发 enable 只初始化一次', async () => {
    const { ps } = makePluginService();
    let setups = 0;
    ps.register({
      manifest: { id: 'demo:once' },
      setup: async () => {
        setups++;
        await new Promise((r) => setTimeout(r, 10));
      },
    } as unknown as PluginDefinition);
    await Promise.all([ps.enable('demo:once'), ps.enable('demo:once'), ps.enable('demo:once')]);
    expect(setups).toBe(1);
    expect(ps.get('demo:once')!.state).toBe('enabled');
  });

  it('初始化中 disable 不会回写 enabled 且会清理 teardown', async () => {
    const { ps } = makePluginService();
    let teardown = 0;
    ps.register({
      manifest: { id: 'demo:slow' },
      setup: async (ctx: PluginContext) => {
        await new Promise((r) => setTimeout(r, 20));
        ctx.onDispose(() => teardown++);
        return () => teardown++;
      },
    } as unknown as PluginDefinition);
    const p = ps.enable('demo:slow');
    ps.disable('demo:slow');
    await p;
    expect(ps.get('demo:slow')!.state).toBe('disabled');
    expect(teardown).toBe(2);
  });

  it('EventChannel.waitFor 在 dispose 时撤销订阅并 reject', async () => {
    const ev = new EventService();
    const ch = ev.scope('demo:wait');
    const before = ev.stats().subscribers;
    const p = ch.waitFor('game:start', 5000);
    expect(ev.stats().subscribers).toBe(before + 1);
    ch.dispose();
    expect(ev.stats().subscribers).toBe(before);
    await expect(p).rejects.toThrow(/已关闭/);
  });

  it('EventChannel.waitFor 收到事件后自动退订', async () => {
    const ev = new EventService();
    const ch = ev.scope('demo:wait-ok');
    const before = ev.stats().subscribers;
    const p = ch.waitFor('game:start', 5000);
    ev.emit('game:start', { seed: 9 });
    expect((await p).seed).toBe(9);
    expect(ev.stats().subscribers).toBe(before);
    ch.dispose();
  });

  it('EventChannel.fork 子通道随父通道销毁且继承 emit 门禁', () => {
    const ev = new EventService();
    const parent = ev.scope('demo:parent', { canEmit: false });
    const child = parent.fork('demo:child');
    child.on('game:start', () => {});
    expect(ev.stats().subscribers).toBe(1);
    expect(ev.stats().channels.includes('demo:child')).toBe(true);
    throws(() => child.emit('game:start', { seed: 1 }), /未授权发送事件/);
    parent.dispose();
    expect(ev.stats().subscribers).toBe(0);
    expect(!ev.stats().channels.includes('demo:child')).toBe(true);
  });

  it('EventChannel.onAny 归属通道，dispose 时撤销', () => {
    const ev = new EventService();
    const ch = ev.scope('demo:any');
    let seen = 0;
    ch.onAny(() => seen++);
    ev.emit('game:start', { seed: 1 });
    expect(seen).toBe(1);
    ch.dispose();
    ev.emit('game:start', { seed: 2 });
    expect(seen).toBe(1);
  });

  it('register 校验 setup / 未知权限 / 自依赖', () => {
    const { ps } = makePluginService();
    throws(() => ps.register({ manifest: { id: 'demo:a' } } as unknown as PluginDefinition), /setup/);
    throws(
      () =>
        ps.register({
          manifest: { id: 'demo:b', permissions: ['world:writ'] },
          setup() {},
        } as unknown as PluginDefinition),
      /未知权限/,
    );
    throws(
      () =>
        ps.register({
          manifest: { id: 'demo:c', dependencies: ['demo:c'] },
          setup() {},
        } as unknown as PluginDefinition),
      /自己/,
    );
  });

  it('停用依赖插件会级联停用下游（依赖方先 teardown）', async () => {
    const { ps } = makePluginService();
    const order: string[] = [];
    ps.register({
      manifest: { id: 'demo:base' },
      setup() {
        order.push('base-setup');
        return () => order.push('base-teardown');
      },
    } as unknown as PluginDefinition);
    ps.register({
      manifest: { id: 'demo:mid', dependencies: ['demo:base'] },
      setup() {
        order.push('mid-setup');
        return () => order.push('mid-teardown');
      },
    } as unknown as PluginDefinition);
    ps.register({
      manifest: { id: 'demo:leaf', dependencies: ['demo:mid'] },
      setup() {
        order.push('leaf-setup');
        return () => order.push('leaf-teardown');
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:leaf');
    expect(order).toEqual(['base-setup', 'mid-setup', 'leaf-setup']);
    // v2：默认启用反向依赖保护，级联停用需显式 force=true
    ps.disable('demo:base', true);
    expect(ps.get('demo:leaf')!.state).toBe('disabled');
    expect(ps.get('demo:mid')!.state).toBe('disabled');
    expect(ps.get('demo:base')!.state).toBe('disabled');
    expect(order).toEqual(['base-setup', 'mid-setup', 'leaf-setup', 'leaf-teardown', 'mid-teardown', 'base-teardown']);
  });

  it('插件 dispose 停用全部插件', () => {
    const { ps } = makePluginService();
    ps.register({ manifest: { id: 'demo:x' }, setup() {} } as unknown as PluginDefinition);
    ps.register({ manifest: { id: 'demo:y' }, setup() {} } as unknown as PluginDefinition);
    ps.dispose();
    expect(ps.list().length).toBe(2);
    expect(ps.list().every((p) => p.state === 'disabled')).toBe(true);
  });

  it('api:emit 同时约束 ctx.events.emit 与 api.events.scope 子通道', async () => {
    const { ev, ps } = makePluginService();
    let denied: string | null = null;
    let scopedDenied: string | null = null;
    ps.register({
      manifest: { id: 'demo:emit' },
      setup(ctx: PluginContext) {
        try {
          ctx.events.emit('game:start', { seed: 1 });
        } catch (e) {
          denied = (e as Error).message;
        }
        try {
          ctx.api.events.scope('demo:child').emit('game:start', { seed: 1 });
        } catch (e) {
          scopedDenied = (e as Error).message;
        }
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:emit');
    expect(denied).toMatch(/api:emit/);
    expect(scopedDenied).toMatch(/api:emit/);
    expect(ev.stats().channels.includes('demo:child')).toBe(true);

    let emitted = 0;
    ev.on('game:start', () => emitted++);
    ps.register({
      manifest: { id: 'demo:emit-ok', permissions: ['api:emit'] },
      setup(ctx: PluginContext) {
        ctx.events.emit('game:start', { seed: 2 });
        ctx.api.events.scope('demo:child-ok').emit('game:start', { seed: 3 });
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:emit-ok');
    expect(emitted).toBe(2);
    expect(ev.stats().channels.includes('demo:child-ok')).toBe(true);
    ps.disable('demo:emit-ok');
    expect(!ev.stats().channels.includes('demo:child-ok')).toBe(true);
  });

  it('api.on / api.events.waitFor 归属插件通道，disable 后清理', async () => {
    const { ev, ps } = makePluginService();
    ps.register({
      manifest: { id: 'demo:scoped-subs' },
      setup(ctx: PluginContext) {
        ctx.api.on('block:break', () => {});
        ctx.api.events.waitFor('game:start', 5000).catch(() => {});
      },
    } as unknown as PluginDefinition);
    const before = ev.stats().subscribers;
    await ps.enable('demo:scoped-subs');
    expect(ev.stats().subscribers).toBe(before + 2);
    ps.disable('demo:scoped-subs');
    expect(ev.stats().subscribers).toBe(before);
  });

  it('list()/get() 的 manifest 是副本，改写无法自我提权', async () => {
    const { ps } = makePluginService();
    let denied = false;
    ps.register({
      manifest: { id: 'demo:tamper', permissions: [] },
      setup(ctx: PluginContext) {
        try {
          ctx.api.world.setBlock(0, 0, 0, 1);
        } catch (e) {
          denied = /world:write/.test((e as Error).message);
        }
      },
    } as unknown as PluginDefinition);
    ps.list()[0].manifest.permissions.push('world:write');
    ps.get('demo:tamper')!.manifest.permissions.push('world:write');
    await ps.enable('demo:tamper');
    expect(denied).toBe(true);
    expect(ps.get('demo:tamper')!.manifest.permissions).toEqual([]);
  });
});

describe('权限裁剪', () => {
  it('scoped API 不冻结且只暴露命名空间白名单成员', () => {
    const base = makeFakeApi();
    base.__privateTop = () => 'secret';
    base.world.__privateMember = () => 'secret';
    const scoped = scopeAPI(base, []);
    expect(Object.isFrozen(scoped)).toBe(false);
    expect(Object.isFrozen(scoped.world)).toBe(false);
    expect(Object.isFrozen(scoped.blocks)).toBe(false);
    expect('__privateTop' in scoped).toBe(false);
    expect('__privateMember' in scoped.world).toBe(false);
    expect(Object.getPrototypeOf(scoped.world)).toBe(Object.prototype);
  });

  it('未声明 world:write 时 setBlock 抛错', () => {
    const base = makeFakeApi();
    const scoped = scopeAPI(base, []);
    throws(() => scoped.world.setBlock(1, 2, 3, 4), /缺少权限 world:write/);
    throws(() => scoped.registerBlock({}), /缺少权限 blocks:register/);
    throws(() => scoped.save.import({}), /缺少权限 save:write/);
    expect(scoped.world.getBlock(1, 2, 3)).toBe(0); // 读能力保留
  });

  it('声明后写能力放行', () => {
    const base = makeFakeApi();
    const scoped = scopeAPI(base, ['world:write', 'blocks:register', 'api:emit']);
    expect(scoped.world.setBlock(1, 2, 3, 4)).toBe(true);
    notThrows(() => scoped.registerBlock({}));
    notThrows(() => scoped.emit('game:start', { seed: 1 }));
  });

  it('blocks 只读代理与 tnt / entities / survival 写入口', () => {
    const base = makeFakeApi();
    const scoped = scopeAPI(base, []);
    // 旧 22 项直接暴露 BlockRegistry；register 必须被拦截，读能力保留
    throws(() => scoped.blocks.register({}), /缺少权限 blocks:register/);
    expect(scoped.blocks.get(7)).toBe(7);
    throws(() => scoped.tnt.ignite(0, 0, 0), /缺少权限 world:write/);
    throws(() => scoped.entities.spawn('pig', 0, 0, 0), /缺少权限 world:write/);
    throws(() => scoped.survival.give('apple'), /缺少权限 player:write/);
    throws(() => scoped.survival.setMode('creative'), /缺少权限 player:write/);
    // 声明权限后，blocks.register 仍必须走门面（真实环境会触发配置刷新）
    const allowed = scopeAPI(makeFakeApi(), ['blocks:register']);
    notThrows(() => allowed.blocks.register({}));
  });

  it('engine 只暴露只读诊断视图：句柄与写入口不可见，读数是活值', () => {
    const base = makeFakeApi();
    base.engine.fps = 42;
    const scoped = scopeAPI(base, []);
    // 活值转发：不是 scopeAPI 调用时刻的快照
    expect(scoped.engine.fps).toBe(42);
    expect(scoped.engine.isMobile).toBe(false);
    // 零权限也不得触及引擎句柄 / 写入口（旧实现整段暴露 Engine）
    const hidden = [
      'dispose',
      'start',
      'setQualityScale',
      'resize',
      'onRawFrame',
      'onAfterRender',
      'cameraOwner',
      'scene',
      'renderer',
      'camera',
      'systems',
      'paused',
      'qualityScale',
    ];
    const view = scoped.engine as unknown as Record<string, unknown>;
    for (const k of hidden) expect(view[k]).toBeUndefined();
  });

  it('M09 块 ID/名称冲突治理：重复 id / 名称 / 越界抛错', () => {
    const base = makeFakeApi();
    const scoped = scopeAPI(base, ['blocks:register']);
    const def1 = scoped.registerBlock({
      name: 'test:block_a',
      id: 200,
      tiles: { top: 'test', bottom: 'test', side: 'test' },
    });
    expect(def1.id).toBe(200);
    // 同 id 再次注册 → 抛错
    throws(
      () =>
        scoped.registerBlock({ name: 'test:block_b', id: 200, tiles: { top: 'test', bottom: 'test', side: 'test' } }),
      /方块 id 重复: 200/,
    );
    // 同 name 再次注册 → 抛错（即使 id 不同）
    throws(
      () =>
        scoped.registerBlock({ name: 'test:block_a', id: 201, tiles: { top: 'test', bottom: 'test', side: 'test' } }),
      /方块名重复: test:block_a/,
    );
    // 内置方块 id（如 1=stone）不可覆盖
    throws(
      () =>
        scoped.registerBlock({
          name: 'test:override_stone',
          id: 1,
          tiles: { top: 'test', bottom: 'test', side: 'test' },
        }),
      /方块 id 重复: 1/,
    );
    // id 超出 1~65535 → 抛错（300 在 16 位范围内，已合法）
    throws(
      () =>
        scoped.registerBlock({
          name: 'test:outrange',
          id: 65536,
          tiles: { top: 'test', bottom: 'test', side: 'test' },
        }),
      /方块 id 超出 1~65535/,
    );
    throws(
      () => scoped.registerBlock({ name: 'test:neg', id: 0, tiles: { top: 'test', bottom: 'test', side: 'test' } }),
      /方块 id 超出 1~65535/,
    );
  });

  it('plugins 管理面 reload / enableAll / install 同受 plugins:manage 约束', () => {
    const scoped = scopeAPI(makeFakeApi(), []);
    throws(() => scoped.plugins.reload('demo:x'), /缺少权限 plugins:manage/);
    throws(() => scoped.plugins.enableAll(), /缺少权限 plugins:manage/);
    throws(() => scoped.plugins.install(''), /缺少权限 plugins:manage/);
    const allowed = scopeAPI(makeFakeApi(), ['plugins:manage']);
    notThrows(() => allowed.plugins.reload('demo:missing'));
    notThrows(() => allowed.plugins.enableAll());
    notThrows(() => allowed.plugins.install(''));
  });

  it('time / settings / plugins 写入口默认拒绝', () => {
    const scoped = scopeAPI(makeFakeApi(), []);
    throws(() => scoped.time.set(0.5), /缺少权限 time:write/);
    throws(() => scoped.time.setDayLength(100), /缺少权限 time:write/);
    throws(() => scoped.settings.sound(false), /缺少权限 settings:write/);
    throws(() => scoped.settings.fov(80), /缺少权限 settings:write/);
    throws(() => scoped.plugins.register({}), /缺少权限 plugins:manage/);
    throws(() => scoped.plugins.enable('demo:x'), /缺少权限 plugins:manage/);
    throws(() => scoped.plugins.disable('demo:x'), /缺少权限 plugins:manage/);
    throws(() => scoped.plugins.unload('demo:x'), /缺少权限 plugins:manage/);
    notThrows(() => scoped.plugins.list()); // 读能力保留
  });

  it('声明 time / settings / plugins:manage 后放行', () => {
    const scoped = scopeAPI(makeFakeApi(), ['time:write', 'settings:write', 'plugins:manage']);
    notThrows(() => scoped.time.set(0.5));
    notThrows(() => scoped.settings.fov(80));
    notThrows(() => scoped.plugins.disable('demo:x'));
  });

  it('player.setCamera 归 player:write 管', () => {
    const scoped = scopeAPI(makeFakeApi(), []);
    throws(() => scoped.player.setCamera(1), /缺少权限 player:write/);
    notThrows(() => scopeAPI(makeFakeApi(), ['player:write']).player.setCamera(1));
  });
});

describe('注册事务（api.batch）', () => {
  // 真实门面 + 计数桩：只触碰两个刷新回调，其余成员不会被触及
  const makeApi = () => {
    let blocks = 0;
    let content = 0;
    const api = createCraftAPI({
      atlas: { hasTile: () => true, registerTile() {} },
      onBlockRegistered: () => {
        blocks++;
      },
      rebuildContentIndex: () => {
        content++;
      },
    } as unknown as APIDeps);
    return { api, counts: () => ({ blocks, content }) };
  };
  const recipe = (id: string) => ({
    id,
    label: id,
    shapeless: [`item:${id}_in`],
    result: { material: `item:${id}_out`, count: 1 },
  });

  it('非批处理基线：每次注册各自刷新（旧行为不变）', () => {
    const { api, counts } = makeApi();
    api.registerRecipe(recipe('test:batch_base_a'));
    api.registerRecipe(recipe('test:batch_base_b'));
    api.registerTile('test:batch_tile_base', () => {});
    expect(counts()).toEqual({ blocks: 1, content: 2 });
  });

  it('批次内多类注册只各刷一次，返回值透传', () => {
    const { api, counts } = makeApi();
    const ret = api.batch(() => {
      api.registerRecipe(recipe('test:batch_mix_a'));
      api.registerTile('test:batch_tile_mix', () => {});
      api.registerRecipe(recipe('test:batch_mix_b'));
      return 'done';
    });
    expect(ret).toBe('done');
    expect(counts()).toEqual({ blocks: 1, content: 1 });
    // 注册表写入不受批次影响（同步生效）
    expect(recipeRegistry.has('test:batch_mix_b')).toBe(true);
  });

  it('嵌套批次只在最外层结束时刷新', () => {
    const { api, counts } = makeApi();
    api.batch(() => {
      api.registerTile('test:batch_outer', () => {});
      api.batch(() => {
        api.registerRecipe(recipe('test:batch_inner'));
      });
      expect(counts()).toEqual({ blocks: 0, content: 0 });
    });
    expect(counts()).toEqual({ blocks: 1, content: 1 });
  });

  it('steps 抛错也刷新已执行的注册（finally 语义）', () => {
    const { api, counts } = makeApi();
    throws(
      () =>
        api.batch(() => {
          api.registerRecipe(recipe('test:batch_throw'));
          throw new Error('boom');
        }),
      /boom/,
    );
    expect(counts()).toEqual({ blocks: 0, content: 1 });
  });

  it('batch 对插件可见，内部权限逐项生效', () => {
    const { api } = makeApi();
    const scoped = scopeAPI(api, ['recipes:register']);
    expect(typeof scoped.batch).toBe('function');
    notThrows(() => scoped.batch(() => scoped.registerRecipe(recipe('test:batch_perm_ok'))));
    throws(
      () => scoped.batch(() => scoped.registerFood({ id: 'test:batch_perm_food', food: 1, saturation: 0.5 })),
      /缺少权限 tuning:register/,
    );
  });

  it('插件启用过程自动套用注册事务（同步 setup，存量插件零改动受益）', async () => {
    const ev = new EventService();
    const c = new ServiceContainer();
    const base = makeFakeApi();
    let batches = 0;
    const passthrough = base.batchAsync as (fn: () => Promise<unknown>) => Promise<unknown>;
    base.batchAsync = (fn: () => Promise<unknown>) => {
      batches++;
      return passthrough(fn);
    };
    const ps = new PluginService(ev, c, () => base as unknown as CraftAPI);
    ps.register({
      manifest: { id: 'demo:bulk' },
      setup() {},
    } as unknown as PluginDefinition);
    await ps.enable('demo:bulk');
    expect(batches).toBe(1);
    expect(ps.get('demo:bulk')!.state).toBe('enabled');
  });

  it('插件启用异步 setup 时改用 batchAsync，批次持续到 setup settle', async () => {
    const ev = new EventService();
    const c = new ServiceContainer();
    const base = makeFakeApi();
    let batches = 0;
    const passthrough = base.batchAsync as (fn: () => Promise<unknown>) => Promise<unknown>;
    base.batchAsync = (fn: () => Promise<unknown>) => {
      batches++;
      return passthrough(fn);
    };
    const ps = new PluginService(ev, c, () => base as unknown as CraftAPI);
    ps.register({
      manifest: { id: 'demo:bulk-async' },
      async setup() {
        await Promise.resolve();
      },
    } as unknown as PluginDefinition);
    await ps.enable('demo:bulk-async');
    expect(batches).toBe(1);
    expect(ps.get('demo:bulk-async')!.state).toBe('enabled');
  });

  it('batchAsync 覆盖 await 之后的注册；reject 也刷新已执行部分', async () => {
    const { api, counts } = makeApi();
    const ret = await api.batchAsync(async () => {
      api.registerRecipe(recipe('test:batch_async_a'));
      await Promise.resolve();
      api.registerTile('test:batch_tile_async', () => {});
      return 'ok';
    });
    expect(ret).toBe('ok');
    expect(counts()).toEqual({ blocks: 1, content: 1 });

    const failing = makeApi();
    await expect(
      failing.api.batchAsync(async () => {
        failing.api.registerRecipe(recipe('test:batch_async_rej'));
        throw new Error('async-boom');
      }),
    ).rejects.toThrow('async-boom');
    expect(failing.counts()).toEqual({ blocks: 0, content: 1 });
  });

  it('batchAsync 的 steps 同步抛错同样刷新（async/await 实现，非 then/finally）', async () => {
    const { api, counts } = makeApi();
    await expect(
      api.batchAsync(() => {
        api.registerTile('test:batch_tile_sync_throw', () => {});
        throw new Error('sync-boom');
      }),
    ).rejects.toThrow('sync-boom');
    expect(counts()).toEqual({ blocks: 1, content: 0 });
  });

  it('batchAsync 对插件可见', () => {
    const { api } = makeApi();
    const scoped = scopeAPI(api, ['recipes:register']);
    expect(typeof scoped.batchAsync).toBe('function');
  });
});

// ---------- 存档校验 ----------
const validSave = (): SaveLike => ({
  version: 3,
  palette: ['stone'],
  seed: 12345,
  mode: 'survival',
  edits: [['1,2,3', 0]],
  player: { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, fly: false },
  survival: {
    health: 20,
    hunger: 20,
    saturation: 20,
    breath: 15,
    inventory: [['i:apple', 2]],
    spawn: { x: 1, y: 2, z: 3 },
  },
  dayTime: 0.32,
  hotbar: Array.from({ length: 9 }, () => null),
  slot: 0,
  settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
  savedAt: 1700000000000,
});

describe('存档校验', () => {
  it('validateSave 接受合法档', () => {
    expect(validateSave(validSave())).toBe(true);
  });

  it('validateSave 接受含可选生态字段的新档', () => {
    const d = validSave();
    d.dayCount = 5;
    d.botany = { v: 1, plants: [[3, 21, 4, 60, 88, 1]], soil: [[3, 20, 4, 64]] };
    expect(validateSave(d)).toBe(true);
    expect(normalizeSave(d)!.botany!.plants.length).toBe(1);
    // 世界支持负坐标，生态存档必须接受
    d.botany.plants.push([-17, 21, -9, 60, 40, 0]);
    d.botany.soil.push([-17, 20, -9, 30]);
    expect(validateSave(d)).toBe(true);
  });

  it('生态存档接受 256 格高度内的高原坐标，拒绝 y=256', () => {
    const high = validSave();
    high.botany = {
      v: 2,
      plants: [[3, 180, 4, 60, 88, 1]],
      soil: [[3, 179, 4, 64]],
      strains: [[3, 181, 4, 0]],
    };
    expect(validateSave(high)).toBe(true);

    for (const mutate of [
      (d: SaveLike) => {
        d.botany.plants[0][1] = 256;
      },
      (d: SaveLike) => {
        d.botany.soil[0][1] = 256;
      },
      (d: SaveLike) => {
        d.botany.strains[0][1] = 256;
      },
    ]) {
      const bad = validSave();
      bad.botany = structuredClone(high.botany);
      mutate(bad);
      expect(validateSave(bad)).toBe(false);
    }
  });

  it('validateSave 拒绝损坏的生态字段', () => {
    const bad: ((d: SaveLike) => void)[] = [
      (d) => {
        d.dayCount = -1;
      },
      (d) => {
        d.dayCount = NaN;
      },
      (d) => {
        // 春风内容升级后 v2 合法（isBotanySave 接受 v1 | v2），v3 才是坏档
        d.botany = { v: 3, plants: [], soil: [] };
      },
      (d) => {
        d.botany = { v: 1, plants: 'x', soil: [] };
      },
      (d) => {
        d.botany = { v: 1, plants: [[1.5, 2, 3, 4, 5, 0]], soil: [] };
      },
      (d) => {
        d.botany = { v: 1, plants: [], soil: [[1, 2, 3, 500]] };
      },
    ];
    for (const mutate of bad) {
      const d = validSave();
      mutate(d);
      expect(validateSave(d), `应拒绝生态坏档：${mutate.toString().slice(0, 50)}`).toBe(false);
    }
  });

  it('饱和度为可选字段：缺失放行、越界拒绝', () => {
    const noSat = validSave();
    delete noSat.survival.saturation;
    expect(validateSave(noSat), '旧档缺 saturation 应放行').toBe(true);
    const bad = validSave();
    bad.survival.saturation = 1e6;
    expect(validateSave(bad), 'saturation 越界应拒绝').toBe(false);
    const neg = validSave();
    neg.survival.saturation = -1;
    expect(validateSave(neg), 'saturation 负值应拒绝').toBe(false);
  });

  it('旧档缺生态字段仍通过校验并补默认值', () => {
    const d = validSave();
    const normalized = normalizeSave(d)!;
    expect(normalized.dayCount).toBe(0);
    expect(normalized.botany).toBeUndefined();
  });

  it('validateSave 接受含熔炉字段的存档并保留', () => {
    const d = validSave();
    d.furnaces = {
      v: 1,
      cells: [
        {
          pos: [1, 2, 3],
          input: ['beef', 3],
          fuel: ['coal', 2],
          output: ['cooked_beef', 1],
          burn: 12.5,
          burnMax: 80,
          progress: 4.2,
        },
        { pos: [-17, 21, -9], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
      ],
    };
    expect(validateSave(d)).toBe(true);
    expect(normalizeSave(d)!.furnaces!.cells.length).toBe(2);
  });

  it('validateSave 拒绝结构损坏的熔炉字段', () => {
    const bad: ((d: SaveLike) => void)[] = [
      (d) => {
        d.furnaces = { v: 2, cells: [] };
      },
      (d) => {
        d.furnaces = { v: 1, cells: 'x' };
      },
      (d) => {
        d.furnaces = { v: 1, cells: [{ input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }] };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1.5, 2, 3], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, -1, 3], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [
            { pos: [1, WORLD_HEIGHT + 1, 3], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
          ],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2, 3], input: ['beef', 0], fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [
            { pos: [1, 2, 3], input: ['beef', 1000], fuel: null, output: null, burn: 0, burnMax: 0, progress: 0 },
          ],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2, 3], input: null, fuel: null, output: null, burn: -1, burnMax: 0, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2, 3], input: null, fuel: null, output: null, burn: 0, burnMax: -1, progress: 0 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2, 3], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: -0.5 }],
        };
      },
      (d) => {
        d.furnaces = {
          v: 1,
          cells: [{ pos: [1, 2, 3], input: null, fuel: null, output: null, burn: 0, burnMax: 0, progress: 61 }],
        };
      },
    ];
    for (const mutate of bad) {
      const d = validSave();
      mutate(d);
      expect(validateSave(d), `应拒绝熔炉坏档：${mutate.toString().slice(0, 50)}`).toBe(false);
    }
  });

  it('未注册材料的熔炉槽降级为空槽而非整档判坏', () => {
    const d = validSave();
    d.furnaces = {
      v: 1,
      cells: [
        {
          pos: [1, 2, 3],
          // 未安装的 mod 材料：输入 / 燃料都取不到注册表，产物是内置的
          input: ['my_mod:unknown_ore', 3],
          fuel: ['my_mod:unknown_fuel', 2],
          output: ['cooked_beef', 1],
          burn: 12.5,
          burnMax: 80,
          progress: 4.2,
        },
      ],
    };
    // 结构合法：不再因为材料未注册把整份存档判坏
    expect(validateSave(d)).toBe(true);
    // 载档只做结构校验：材料原样保留（mod 可能还没注册）
    const out = normalizeSave(d)!;
    expect(out).not.toBeNull();
    expect(out.furnaces!.cells[0].input).toEqual(['my_mod:unknown_ore', 3]);
    // 注册完成后的降级由组装根调用，行为与之前一致
    const warnings: string[] = [];
    expect(sanitizeFurnaceSlots(out.furnaces!, warnings)).toBe(2);
    expect(out.furnaces!.cells[0].input).toBeNull();
    expect(out.furnaces!.cells[0].fuel).toBeNull();
    // 已注册的槽位与其余存档内容原样保留
    expect(out.furnaces!.cells[0].output).toEqual(['cooked_beef', 1]);
    expect(out.furnaces!.cells[0].progress).toBe(4.2);
    expect(out.survival.hunger).toBe(20);
    expect(warnings).toHaveLength(2);
  });

  it('旧档缺熔炉字段仍通过校验', () => {
    const d = validSave();
    expect(d.furnaces).toBeUndefined();
    expect(validateSave(d)).toBe(true);
    expect(normalizeSave(d)!.furnaces).toBeUndefined();
  });

  it('validateSave 拒绝各类坏档', () => {
    const bad: ((d: SaveLike) => void)[] = [
      (d) => {
        d.version = 1;
      },
      (d) => {
        d.seed = 'abc';
      },
      (d) => {
        d.mode = 'hardcore';
      },
      (d) => {
        d.edits = 'oops';
      },
      (d) => {
        d.edits = [['1,2,3', 'x']];
      },
      (d) => {
        d.edits = [['1,2', 3]];
      },
      (d) => {
        d.edits = [['1,2,3', 256]];
      },
      // v3 palette：必须是字符串数组，且 edits 索引必须落在范围内
      (d) => {
        d.palette = 'oops';
      },
      (d) => {
        d.palette = [''];
      },
      (d) => {
        d.palette = [5];
      },
      (d) => {
        d.edits = [['1,2,3', 1]];
      },
      (d) => {
        d.edits = [['1.5,2,3', 3]];
      },
      (d) => {
        d.dayTime = 1.5;
      },
      (d) => {
        // 方块 stack 的 id 上限是 16 位全表 MAX_BLOCK_ID，超过才判坏档
        d.survival.inventory = [['b:65536', 1]];
      },
      (d) => {
        d.survival.inventory = [['i:apple', 0]];
      },
      (d) => {
        d.survival.inventory = [['x:apple', 1]];
      },
      (d) => {
        delete d.player.pitch;
      },
      (d) => {
        d.player.fly = 'yes';
      },
      (d) => {
        d.survival.inventory = [['i:apple']];
      },
      (d) => {
        d.survival.spawn = null;
      },
      (d) => {
        d.hotbar = Array.from({ length: 8 }, () => null);
      },
      (d) => {
        d.hotbar[0] = { kind: 'block', id: 'x' };
      },
      (d) => {
        d.slot = 12;
      },
      (d) => {
        d.settings.fov = 'wide';
      },
      (d) => {
        delete d.savedAt;
      },
      (d) => {
        d.dayTime = NaN;
      },
      // 坐标 / 生存数值必须有范围：1e308 这类值会撑爆区块生成或 UI
      (d) => {
        d.player.x = 1e308;
      },
      (d) => {
        d.player.z = -1e308;
      },
      (d) => {
        d.survival.spawn.y = 1e308;
      },
      (d) => {
        d.survival.health = 1e6;
      },
      (d) => {
        d.survival.saturation = 1e6;
      },
      (d) => {
        d.survival.saturation = -1;
      },
      (d) => {
        d.survival.breath = -1;
      },
    ];
    for (const mutate of bad) {
      const d = validSave();
      mutate(d);
      expect(validateSave(d), `应拒绝：${mutate.toString().slice(0, 60)}`).toBe(false);
    }
    expect(validateSave(null)).toBe(false);
    expect(validateSave('{}')).toBe(false);
  });

  it('v1 / v2 旧存档不再兼容（v3 只认 palette 格式）', async () => {
    const store: Record<string, string> = {};
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    };
    const legacy = {
      version: 1,
      seed: 7,
      edits: [],
      player: { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, fly: false },
      dayTime: 0.3,
      hotbar: [1, 2, 3],
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      savedAt: 1,
    };
    store['minecraft-ts-save-v1'] = JSON.stringify(legacy);
    expect(await new LocalStorageProvider().load(), 'v1 旧档应判为不可用').toBeNull();
    expect(normalizeSave(legacy)).toBeNull();
    // v2（数字 id 的 edits）同样拒绝：无法与 palette 索引混用
    expect(normalizeSave({ ...validSave(), version: 2 })).toBeNull();
  });

  it('M10 v3 存档缺失 mode 字段应拒绝（防静默模式切换）', () => {
    const v3NoMode = {
      version: 3,
      palette: [],
      seed: 7,
      mode: undefined,
      edits: [],
      player: { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, fly: false },
      survival: { health: 20, hunger: 20, saturation: 20, breath: 15, inventory: [], spawn: { x: 1, y: 2, z: 3 } },
      dayTime: 0.3,
      hotbar: Array(9).fill(null),
      slot: 0,
      settings: { sound: true, renderDistance: 5, sensitivity: 1, fov: 72 },
      savedAt: 1,
    };
    expect(validateSave(v3NoMode)).toBe(false);
    expect(normalizeSave(v3NoMode)).toBeNull();
  });
});
