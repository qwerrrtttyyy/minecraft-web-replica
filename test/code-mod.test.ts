/**
 * P3 代码 mod 契约回归。
 *
 * 本文件覆盖：
 * a. manifest 新字段（entry / dependencies / optionalDependencies / priority /
 *    timeoutMs / capabilities）的 TS 校验与 scripts/mod-schema.mjs 镜像一致
 */
import { describe, expect, it, vi } from 'vitest';
import { PERMISSIONS as PERMISSIONS_JS, validateModManifest as validateModManifestJs } from '../scripts/mod-schema.mjs';
import type { CraftAPI } from '../src/api/CraftAPI';
import { type ModManifest, validateModManifest } from '../src/core/modManifest';
import { VERSION } from '../src/core/version';
import { compileCodeMod, composeTeardowns, orderMods } from '../src/plugins/codeMod';
import type { ModCode } from '../src/plugins/modApi';
import { EventService } from '../src/services/events/EventService';
import type { PluginContext, PluginDefinition } from '../src/services/plugins';
import { PLUGIN_PERMISSIONS } from '../src/services/plugins/PluginContext';
import { PluginService } from '../src/services/plugins/PluginService';
import { MemoryPluginStorageProvider } from '../src/services/plugins/storage';
import { ServiceContainer } from '../src/services/ServiceContainer';

describe('a. 代码 mod manifest 字段校验', () => {
  it('entry 只接受 mod 目录内 .ts 相对路径', () => {
    const ok = { id: 'probe', name: 'Probe', entry: 'src/index.ts' };
    expect(validateModManifest(ok, { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' })).toEqual([]);
    for (const entry of ['', '../a.ts', '/a.ts', 'a.js', 'a', 'a\\b.ts', './x/../a.ts', 'a b.ts', "a'b.ts", '.ts']) {
      const errors = validateModManifest({ ...ok, entry }, { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' });
      expect(
        errors.some((e) => e.startsWith('entry:')),
        `entry=${entry} → ${errors.join('|')}`,
      ).toBe(true);
    }
  });

  it('dependencies / optionalDependencies / priority / timeoutMs / capabilities 校验', () => {
    const base = { id: 'probe', name: 'Probe' };
    expect(
      validateModManifest(
        {
          ...base,
          dependencies: ['demo@^1.0.0'],
          optionalDependencies: ['xy'],
          priority: 10,
          timeoutMs: 5000,
          capabilities: ['a:b'],
        },
        { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' },
      ),
    ).toEqual([]);
    const bad = [
      { dependencies: 'demo' },
      { dependencies: [1] },
      { dependencies: ['demo@'] },
      { dependencies: ['Bad Id'] },
      { optionalDependencies: [{}] },
      { priority: Infinity },
      { priority: NaN },
      { timeoutMs: 49 },
      { timeoutMs: 120001 },
      { timeoutMs: 1.5 },
      { capabilities: 'a' },
      { capabilities: ['bad capability'] },
    ];
    for (const patch of bad) {
      const errorsJs = validateModManifestJs(
        { ...base, ...patch },
        { permissions: PERMISSIONS_JS, expectedId: 'probe' },
      );
      const errors = validateModManifest(
        { ...base, ...patch },
        { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' },
      );
      expect(errors.length, JSON.stringify(patch)).toBeGreaterThan(0);
      expect(errorsJs.length, `JS mirror: ${JSON.stringify(patch)}`).toBeGreaterThan(0);
    }
  });
});

/** 最小真实宿主：真实 PluginService + 最小 fake CraftAPI + 内存存储 */
function makePluginService(overrides: Record<string, unknown> = {}) {
  const ev = new EventService();
  const container = new ServiceContainer();
  const storage = new MemoryPluginStorageProvider();
  const calls = { blocks: [] as string[], recipes: [] as string[] };
  const api = {
    version: VERSION,
    registerBlock(input: { name?: string }) {
      calls.blocks.push(input.name ?? '');
      return { ...input, id: 1 };
    },
    registerTile() {},
    registerEntity() {},
    setGenerator() {},
    registerRecipe(recipe: { id?: string }) {
      calls.recipes.push(recipe.id ?? '');
    },
    registerSmelt() {},
    registerFuel() {},
    registerFood() {},
    registerFlammable() {},
    batch: (fn: () => unknown) => fn(),
    batchAsync: (fn: () => Promise<unknown>) => fn(),
    on: () => () => {},
    off() {},
    emit() {},
    events: {
      scope: () => ({ on: () => () => {}, off() {}, emit() {}, dispose() {} }),
      stats: () => ({}),
      onAny: () => () => {},
      waitFor: () => Promise.resolve(),
    },
    ...overrides,
  };
  const ps = new PluginService(ev, container, () => api as unknown as CraftAPI, { storage });
  return { ev, ps, storage, calls, api };
}

describe('b. compileCodeMod manifest 与组合顺序', () => {
  it('manifest 只从 mod.json 取字段且不含 entry', () => {
    const manifest: ModManifest = {
      id: 'probe',
      name: 'Probe',
      version: '1.0.0',
      permissions: ['recipes:register'],
      dependencies: ['demo'],
      optionalDependencies: ['opt'],
      priority: 2,
      timeoutMs: 1000,
      capabilities: ['cap:x'],
      entry: 'index.ts',
    };
    const def = compileCodeMod(manifest, { setup() {} });
    expect(def.manifest.id).toBe('probe');
    expect(def.manifest.version).toBe('1.0.0');
    expect(def.manifest.description).toBe('Probe');
    expect(def.manifest.permissions).toEqual(['recipes:register']);
    expect(def.manifest.dependencies).toEqual(['demo']);
    expect(def.manifest.optionalDependencies).toEqual(['opt']);
    expect(def.manifest.apiVersion).toBeUndefined();
    expect(def.manifest.priority).toBe(2);
    expect(def.manifest.timeoutMs).toBe(1000);
    expect(def.manifest.capabilities).toEqual(['cap:x']);
    expect('entry' in def.manifest).toBe(false);
    expect('name' in def.manifest).toBe(false);
    expect('overrides' in def.manifest).toBe(false);
  });

  it('声明数据先注册、code.setup 后执行，teardown 收集代码返回值', async () => {
    const order: string[] = [];
    const manifest: ModManifest = {
      id: 'combo',
      name: 'Combo',
      permissions: ['recipes:register'],
      recipes: [{ id: 'combo:r', shapeless: ['stone'], result: { material: 'combo:b', count: 1 } }],
    };
    const ctx = {
      api: {
        registerRecipe(recipe: { id: string }) {
          order.push(`recipe:${recipe.id}`);
        },
      },
    } as unknown as PluginContext;
    const def = compileCodeMod(manifest, {
      setup(c) {
        expect(c).toBe(ctx);
        order.push('code');
        return () => order.push('code-teardown');
      },
    });
    expect(order).toEqual([]);
    const teardown = await def.setup!(ctx);
    expect(order).toEqual(['recipe:combo:r', 'code']);
    expect(typeof teardown).toBe('function');
    (teardown as () => void)();
    expect(order).toEqual(['recipe:combo:r', 'code', 'code-teardown']);
  });

  it('composeTeardowns 逆序调用且单个抛错不阻断其余清理', () => {
    const order: string[] = [];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const composed = composeTeardowns([
        () => order.push('data'),
        () => {
          order.push('code');
          throw new Error('boom');
        },
      ]);
      expect(() => composed()).not.toThrow();
      expect(order).toEqual(['code', 'data']);
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('PluginService 中代码 setup 返回的 teardown 先于 ctx.onDispose 回调执行', async () => {
    const { ps } = makePluginService();
    const order: string[] = [];
    ps.register(
      compileCodeMod(
        { id: 'probe', name: 'Probe' },
        {
          setup(ctx) {
            ctx.onDispose(() => order.push('onDispose'));
            return () => order.push('code-teardown');
          },
        },
      ),
    );
    await ps.enable('probe');
    expect(ps.get('probe')!.state).toBe('enabled');
    ps.disable('probe');
    expect(order).toEqual(['code-teardown', 'onDispose']);
  });

  it('数据注册后 code.setup 抛错向上传播，PluginService 标 failed', async () => {
    const order: string[] = [];
    const manifest: ModManifest = {
      id: 'combo',
      name: 'Combo',
      permissions: ['recipes:register'],
      recipes: [{ id: 'combo:r', shapeless: ['stone'], result: { material: 'combo:b', count: 1 } }],
    };
    const code: ModCode = {
      setup() {
        order.push('code');
        throw new Error('code boom');
      },
    };
    const ctx = {
      api: {
        registerRecipe(recipe: { id: string }) {
          order.push(`recipe:${recipe.id}`);
        },
      },
    } as unknown as PluginContext;
    await expect(compileCodeMod(manifest, code).setup!(ctx)).rejects.toThrow('code boom');
    expect(order).toEqual(['recipe:combo:r', 'code']);

    const { ps, calls } = makePluginService();
    ps.register(compileCodeMod(manifest, code));
    await ps.enable('combo');
    expect(calls.recipes).toEqual(['combo:r']);
    const rec = ps.get('combo')!;
    expect(rec.state).toBe('failed');
    expect(rec.error).toMatch(/code boom/);
  });

  it('orderMods 按 priority 降序、同优先级 id 升序且不改原数组', () => {
    const defs: PluginDefinition[] = [
      { manifest: { id: 'b', priority: 0 }, setup() {} },
      { manifest: { id: 'a', priority: 0 }, setup() {} },
      { manifest: { id: 'c', priority: 5 }, setup() {} },
    ];
    const out = orderMods(defs);
    expect(out.map((d) => d.manifest.id)).toEqual(['c', 'a', 'b']);
    expect(defs.map((d) => d.manifest.id)).toEqual(['b', 'a', 'c']);
    expect(out).not.toBe(defs);
  });
});

describe('c. 权限裁剪与失败隔离', () => {
  it('无 blocks:register 权限调用 registerBlock 被拒且 failed；有权限则 enabled', async () => {
    const { ps } = makePluginService();
    ps.register(
      compileCodeMod(
        { id: 'noperm', name: 'NoPerm' },
        {
          setup(ctx) {
            ctx.api.registerBlock({ name: 'noperm:block' } as never);
          },
        },
      ),
    );
    await ps.enable('noperm');
    const denied = ps.get('noperm')!;
    expect(denied.state).toBe('failed');
    expect(denied.error).toMatch(/缺少权限 blocks:register/);

    ps.register(
      compileCodeMod(
        { id: 'withperm', name: 'WithPerm', permissions: ['blocks:register'] },
        {
          setup(ctx) {
            const def = ctx.api.registerBlock({ name: 'withperm:block' } as never);
            expect(def).toBeTruthy();
          },
        },
      ),
    );
    await ps.enable('withperm');
    expect(ps.get('withperm')!.state).toBe('enabled');
  });

  it('失败隔离 a：声明数据注册抛错时不进入 code.setup，其它 mod 正常启用', async () => {
    const codeCalls: string[] = [];
    const { ps } = makePluginService({
      registerBlock(input: { name?: string }) {
        if (input.name === 'bad:block') throw new Error('registerBlock 拒绝 bad:block');
        return { ...input, id: 1 };
      },
    });
    ps.register(
      compileCodeMod(
        {
          id: 'bad',
          name: 'Bad',
          permissions: ['blocks:register'],
          tiles: { 'bad:block': { base: '#808080' } },
          blocks: [{ name: 'bad:block', tiles: { top: 'bad:block' } }],
        },
        {
          setup() {
            codeCalls.push('bad');
          },
        },
      ),
    );
    ps.register(
      compileCodeMod(
        { id: 'good', name: 'Good' },
        {
          setup() {
            codeCalls.push('good');
          },
        },
      ),
    );
    await ps.enable('bad');
    await ps.enable('good');
    const bad = ps.get('bad')!;
    expect(bad.state).toBe('failed');
    expect(bad.error).toMatch(/registerBlock 拒绝/);
    expect(ps.get('good')!.state).toBe('enabled');
    expect(codeCalls).toEqual(['good']);
  });

  it('失败隔离 b：code.setup 注册 onDispose 后抛错仍清理，其它 mod 正常启用', async () => {
    let disposed = false;
    const { ps } = makePluginService();
    ps.register(
      compileCodeMod(
        { id: 'bad', name: 'Bad' },
        {
          setup(ctx) {
            ctx.onDispose(() => {
              disposed = true;
            });
            throw new Error('setup boom');
          },
        },
      ),
    );
    ps.register(compileCodeMod({ id: 'good', name: 'Good' }, { setup() {} }));
    await ps.enable('bad');
    await ps.enable('good');
    expect(ps.get('bad')!.state).toBe('failed');
    expect(disposed).toBe(true);
    expect(ps.get('good')!.state).toBe('enabled');
  });
});
