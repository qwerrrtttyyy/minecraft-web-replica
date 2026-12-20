/**
 * P3 代码 mod 契约回归。
 *
 * 本文件覆盖：
 * a. manifest 新字段（entry / dependencies / optionalDependencies / priority /
 *    timeoutMs / capabilities）的 TS 校验与 scripts/mod-schema.mjs 镜像一致
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateModEntryImports, validateMods } from '../scripts/check-mods.mjs';
import { generateModsSource } from '../scripts/generate-mods.mjs';
import { PERMISSIONS as PERMISSIONS_JS, validateModManifest as validateModManifestJs } from '../scripts/mod-schema.mjs';
import type { CraftAPI } from '../src/api/CraftAPI';
import { type ModManifest, validateModManifest } from '../src/core/modManifest';
import { VERSION } from '../src/core/version';
import { compileCodeMod, composeTeardowns, enableMods, orderMods } from '../src/plugins/codeMod';
import type { ModCode } from '../src/plugins/modApi';
import { EventService } from '../src/services/events/EventService';
import type { PluginContext, PluginDefinition } from '../src/services/plugins';
import { PLUGIN_PERMISSIONS } from '../src/services/plugins/PluginContext';
import { PluginService } from '../src/services/plugins/PluginService';
import { MemoryPluginStorageProvider } from '../src/services/plugins/storage';
import { ServiceContainer } from '../src/services/ServiceContainer';

const root = new URL('..', import.meta.url).pathname;

describe('a. 代码 mod manifest 字段校验', () => {
  it('entry 只接受 mod 目录内 .ts 相对路径', () => {
    const ok = { id: 'probe', name: 'Probe', entry: 'src/index.ts' };
    expect(validateModManifest(ok, { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' })).toEqual([]);
    for (const entry of ['index.ts', 'src/index.ts']) {
      const errors = validateModManifest({ ...ok, entry }, { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' });
      expect(errors, `entry=${entry}`).toEqual([]);
    }
    for (const entry of [
      '',
      '../a.ts',
      '/a.ts',
      'a.js',
      'a',
      'a\\b.ts',
      './x/../a.ts',
      'a b.ts',
      "a'b.ts",
      '.ts',
      '..ts',
      '...ts',
      'a/..ts',
      'a/...ts',
    ]) {
      const errors = validateModManifest({ ...ok, entry }, { permissions: PLUGIN_PERMISSIONS, expectedId: 'probe' });
      const label = `TS entry=${entry} → ${errors.join('|')}`;
      expect(
        errors.some((e) => e.startsWith('entry:')),
        label,
      ).toBe(true);
      const jsErrors = validateModManifestJs({ ...ok, entry }, { permissions: PERMISSIONS_JS, expectedId: 'probe' });
      expect(
        jsErrors.some((e) => e.startsWith('entry:')),
        `JS entry=${entry} → ${jsErrors.join('|')}`,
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

const tempDirs: string[] = [];

function makeProject(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-code-mod-'));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const PROBE_MANIFEST = { id: 'probe', name: 'Probe', entry: 'src/index.ts' };
const VALID_ENTRY_SOURCE = `import type { ModCode } from '../../../src/plugins/modApi';
export default { setup() {} } satisfies ModCode;
`;

describe('d. 生成器静态 import 与入口边界', () => {
  it('合法 entry 生成静态 import、幂等，validateMods 检测同步', () => {
    const dir = makeProject({
      'mods/probe/mod.json': JSON.stringify(PROBE_MANIFEST, null, 2),
      'mods/probe/src/index.ts': VALID_ENTRY_SOURCE,
      'src/plugins/modApi.ts': 'export interface ModCode { setup(): void | (() => void) }\n',
    });
    const modsDir = path.join(dir, 'mods');
    const first = generateModsSource(modsDir, { root: dir });
    expect(first.errors).toEqual([]);
    expect(first.source).toContain("import modEntry0 from '../../mods/probe/src/index';");
    expect(first.source).toContain('compileCodeMod(m, modEntry0)');
    expect(first.source).toContain('运行时启用 / 方块 id 分配按 priority 降序、同优先级 id 升序');
    const second = generateModsSource(modsDir, { root: dir });
    expect(second.source).toBe(first.source);

    const generated = path.join(dir, 'src', 'plugins', 'generated.ts');
    writeFileSync(generated, first.source, 'utf8');
    expect(validateMods(modsDir, { root: dir })).toEqual([]);

    writeFileSync(generated, `${first.source}\n// 手改\n`, 'utf8');
    expect(validateMods(modsDir, { root: dir }).some((e: string) => e.includes('不同步'))).toBe(true);
  });

  it('多条代码 mod 按 entries 顺序递增编号，数据 mod 回退 compileDataMod', () => {
    const dir = makeProject({
      'mods/a_data/mod.json': JSON.stringify({ id: 'a_data', name: 'A' }),
      'mods/b_code/mod.json': JSON.stringify({ id: 'b_code', name: 'B', entry: 'src/entry.ts' }),
      'mods/b_code/src/entry.ts': "import type { ModCode } from '../../../src/plugins/modApi';\n",
      'mods/c_code/mod.json': JSON.stringify({ id: 'c_code', name: 'C', entry: 'index.ts' }),
      'mods/c_code/index.ts': "import type { ModCode } from '../../src/plugins/modApi';\n",
      'src/plugins/modApi.ts': 'export interface ModCode {}\n',
    });
    const { source, errors } = generateModsSource(path.join(dir, 'mods'), { root: dir });
    expect(errors).toEqual([]);
    expect(source).toContain("import modEntry0 from '../../mods/b_code/src/entry';");
    expect(source).toContain("import modEntry1 from '../../mods/c_code/index';");
    expect(source.indexOf('modEntry0')).toBeLessThan(source.indexOf('modEntry1'));
    expect(source).toContain('compileCodeMod(m, modEntry0)');
    expect(source).toContain('compileCodeMod(m, modEntry1)');
    expect(source).toContain('compileDataMod(m)');
    expect(source).not.toContain('import modEntry2');
    const codeCases = [...source.matchAll(/case (\d+):\s+return compileCodeMod\(m, (modEntry\d+)\);/g)].map((match) => [
      match[1],
      match[2],
    ]);
    expect(codeCases).toEqual([
      ['1', 'modEntry0'],
      ['2', 'modEntry1'],
    ]);
    expect(source).not.toMatch(/case 0:\s+return compileCodeMod/);
  });

  it('非法 / 缺失 / 目录 entry 扫描报错且不生成 modEntry import', () => {
    const cases: { label: string; entry: string; setup?: (dir: string) => void }[] = [
      { label: '路径逃逸', entry: '../escape.ts' },
      { label: '非 .ts', entry: 'index.js' },
      { label: '无扩展名', entry: 'index' },
      { label: '绝对路径', entry: '/abs.ts' },
      { label: '空白路径', entry: 'a b.ts' },
      { label: '文件不存在', entry: 'src/missing.ts' },
      {
        label: '指向目录',
        entry: 'dir.ts',
        setup: (dir) => mkdirSync(path.join(dir, 'mods', 'probe', 'dir.ts'), { recursive: true }),
      },
      {
        label: '去掉 .ts 后为 .',
        entry: '..ts',
        setup: (dir) => writeFileSync(path.join(dir, 'mods', 'probe', '..ts'), 'export default {};\n', 'utf8'),
      },
      {
        label: '去掉 .ts 后为 ..',
        entry: 'a/...ts',
        setup: (dir) => {
          mkdirSync(path.join(dir, 'mods', 'probe', 'a'), { recursive: true });
          writeFileSync(path.join(dir, 'mods', 'probe', 'a', '...ts'), 'export default {};\n', 'utf8');
        },
      },
    ];
    for (const c of cases) {
      const dir = makeProject({
        'mods/probe/mod.json': JSON.stringify({ id: 'probe', name: 'Probe', entry: c.entry }),
        'src/plugins/modApi.ts': 'export interface ModCode {}\n',
      });
      c.setup?.(dir);
      const modsDir = path.join(dir, 'mods');
      const { source, errors, entries } = generateModsSource(modsDir, { root: dir });
      expect(errors.length, `${c.label} 应报错`).toBeGreaterThan(0);
      expect(entries[0].entryPath, `${c.label} 不应记录 entryPath`).toBeUndefined();
      expect(source, `${c.label} 不应生成 modEntry`).not.toContain('modEntry');
      writeFileSync(path.join(dir, 'src', 'plugins', 'generated.ts'), source, 'utf8');
      const validateErrors = validateMods(modsDir, { root: dir });
      expect(validateErrors.length, `${c.label} validateMods 应报错`).toBeGreaterThan(0);
    }
  });
});

describe('e. validateModEntryImports 边界扫描', () => {
  const entryRel = 'mods/probe/src/index.ts';
  const writeEntry = (dir: string, source: string) => {
    const file = path.join(dir, entryRel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source, 'utf8');
    return file;
  };

  it('允许解析到 src/plugins/modApi 的 import type（无扩展名 / .ts / .tsx）', () => {
    const dir = makeProject();
    const file = writeEntry(dir, VALID_ENTRY_SOURCE);
    expect(validateModEntryImports(file, dir)).toEqual([]);
    writeFileSync(file, "import type { ModCode } from '../../../src/plugins/modApi.ts';\n", 'utf8');
    expect(validateModEntryImports(file, dir)).toEqual([]);
    writeFileSync(file, "import type { ModCode } from '../../../src/plugins/modApi.tsx';\n", 'utf8');
    expect(validateModEntryImports(file, dir)).toEqual([]);
  });

  it('解析到其它路径 / 非相对路径都报错', () => {
    const dir = makeProject();
    const file = writeEntry(dir, "import type { ModCode } from '../../../../src/plugins/modApi';\n");
    expect(validateModEntryImports(file, dir).length).toBeGreaterThan(0);
    writeFileSync(file, "import type { ModCode } from '../../../src/plugins/modApiX';\n", 'utf8');
    expect(validateModEntryImports(file, dir).length).toBeGreaterThan(0);
  });

  it('坏样本逐条报错', () => {
    const dir = makeProject();
    const file = writeEntry(dir, '');
    const badSamples: [string, string, string][] = [
      ['其它源码 import', "import { x } from '../../../src/world/blocks';", 'import'],
      ['三方包 import type', "import type { X } from 'three';", 'modApi'],
      ['副作用导入', "import '../../../src/plugins/modApi';", '副作用'],
      ['花括号 type 说明符', "import { type ModCode } from '../../../src/plugins/modApi';", 'import type'],
      ['export ... from', "export type { X } from '../../../src/plugins/modApi';", 'export'],
      ['动态 import', "const x = import('../../../src/world/blocks');", '动态 import'],
      ['require', "const y = require('fs');", 'require'],
      ['默认导入', "import ModCode from '../../../src/plugins/modApi';", 'import type'],
      ['错误深度', "import type { ModCode } from '../../../../src/plugins/modApi';", 'modApi'],
    ];
    for (const [label, source, needle] of badSamples) {
      writeFileSync(file, source, 'utf8');
      const errors = validateModEntryImports(file, dir);
      expect(errors.length, `${label} 应报错`).toBeGreaterThan(0);
      expect(errors.join('\n'), `${label} 错误信息`).toContain(needle);
    }
  });

  it('注释、字符串、模板字符串中的 import( / require( 不误报，import.meta 不报', () => {
    const dir = makeProject();
    const file = writeEntry(
      dir,
      `// import('x')
/* require('fs') */
import type { ModCode } from '../../../src/plugins/modApi';
const a = "require('fs')";
const b = 'import("x")';
const c = \`require('tpl') import('tpl')\`;
const meta = import.meta.url;
export default {} as ModCode;
`,
    );
    expect(validateModEntryImports(file, dir)).toEqual([]);
  });

  it('读取失败返回错误串', () => {
    const dir = makeProject();
    const errors = validateModEntryImports(path.join(dir, 'mods/probe/src/missing.ts'), dir);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('f. 组装根按确定性顺序启用 mod', () => {
  it('enableMods 按 priority 降序、同优先级 id 升序启用', async () => {
    const { ps } = makePluginService();
    const order: string[] = [];
    const defs = [
      { manifest: { id: 'zplug', name: 'Z', priority: 5 }, setup: () => order.push('zplug') },
      { manifest: { id: 'aplug', name: 'A', priority: 0 }, setup: () => order.push('aplug') },
      { manifest: { id: 'bplug', name: 'B', priority: 0 }, setup: () => order.push('bplug') },
    ];
    await enableMods(ps, defs);
    expect(order).toEqual(['zplug', 'aplug', 'bplug']);
    expect([ps.get('zplug')!.state, ps.get('aplug')!.state, ps.get('bplug')!.state]).toEqual([
      'enabled',
      'enabled',
      'enabled',
    ]);
  });

  it('方块注册顺序随优先级降序', async () => {
    const { ps, calls } = makePluginService();
    const defs = [
      {
        manifest: { id: 'low', name: 'Low', priority: 0, permissions: ['blocks:register'] },
        setup(c: PluginContext) {
          c.api.registerBlock({ name: 'low' });
        },
      },
      {
        manifest: { id: 'high', name: 'High', priority: 5, permissions: ['blocks:register'] },
        setup(c: PluginContext) {
          c.api.registerBlock({ name: 'high' });
        },
      },
    ];
    await enableMods(ps, defs);
    expect(calls.blocks).toEqual(['high', 'low']);
    expect(ps.get('high')!.state).toBe('enabled');
    expect(ps.get('low')!.state).toBe('enabled');
  });

  it('先全部 register、再逐个顺序 enable，下一个等上一个完成', async () => {
    const started: string[] = [];
    const finished: string[] = [];
    let releaseB: (() => void) | undefined;
    let releaseA: (() => void) | undefined;
    const plugins = {
      register: (def: { manifest: { id: string } }) => {
        started.push(`reg:${def.manifest.id}`);
      },
      enable: async (id: string) => {
        started.push(`en:${id}`);
        await new Promise<void>((resolve) => {
          if (id === 'b') releaseB = resolve;
          else releaseA = resolve;
        });
        finished.push(id);
      },
    } as unknown as Pick<PluginService, 'register' | 'enable'>;

    const defs = [
      { manifest: { id: 'a', name: 'A', priority: 0 }, setup() {} },
      { manifest: { id: 'b', name: 'B', priority: 5 }, setup() {} },
    ];
    const p = enableMods(plugins, defs);
    // 同步注册全部，再按 priority 启用：b 优先级高先启动并阻塞
    await Promise.resolve();
    expect(started.filter((s) => s.startsWith('reg:'))).toEqual(['reg:a', 'reg:b']);
    expect(started.filter((s) => s.startsWith('en:'))).toEqual(['en:b']);
    expect(finished).toEqual([]);

    releaseB!();
    // 宏任务刷新全部微任务：b 续体完成、enableMods 续体启动 a 并阻塞
    await new Promise((r) => setTimeout(r, 0));
    // b 完成后才启动 a
    expect(started.filter((s) => s.startsWith('en:'))).toEqual(['en:b', 'en:a']);
    expect(finished).toEqual(['b']);

    releaseA!();
    await p;
    expect(finished).toEqual(['b', 'a']);
  });

  it('依赖更高优先级的 mod 时先递归启用依赖', async () => {
    const { ps } = makePluginService();
    const order: string[] = [];
    // user 优先级更高会被先 enable，但其依赖 dep 优先级更低、会被 PluginService 先递归启用
    await enableMods(ps, [
      { manifest: { id: 'dep', name: 'Dep', priority: 0, dependencies: [] }, setup: () => order.push('dep') },
      {
        manifest: { id: 'user', name: 'User', priority: 5, dependencies: ['dep'] },
        setup: () => order.push('user'),
      },
    ]);
    expect(order).toEqual(['dep', 'user']);
    expect(ps.get('dep')!.state).toBe('enabled');
    expect(ps.get('user')!.state).toBe('enabled');
  });
});

describe('g. demo_code 代码 mod 集成', () => {
  it('modPlugins/manifests 含 demo_code', () => {
    const { source } = generateModsSource(path.join(root, 'mods'), { root });
    expect(source).toContain('"id": "demo_code"');
    expect(source).toContain('compileCodeMod(m, modEntry0)');
  });

  it('validateMods 通过 demo_code 的 entry import 边界检查', () => {
    const errors = validateMods(path.join(root, 'mods'), { root });
    const demoErrors = errors.filter((e) => e.includes('demo_code'));
    expect(demoErrors).toEqual([]);
  });
});
