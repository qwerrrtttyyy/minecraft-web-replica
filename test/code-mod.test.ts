/**
 * P3 代码 mod 契约回归。
 *
 * 本文件覆盖：
 * a. manifest 新字段（entry / dependencies / optionalDependencies / priority /
 *    timeoutMs / capabilities）的 TS 校验与 scripts/mod-schema.mjs 镜像一致
 */
import { describe, expect, it } from 'vitest';
import { generateModsSource } from '../scripts/generate-mods.mjs';
import { validateMods } from '../scripts/check-mods.mjs';
import { PERMISSIONS as PERMISSIONS_JS, validateModManifest as validateModManifestJs } from '../scripts/mod-schema.mjs';
import { validateModManifest } from '../src/core/modManifest';
import { PLUGIN_PERMISSIONS } from '../src/services/plugins/PluginContext';
const root = new URL('..', import.meta.url).pathname;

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

/** g. demo_code 代码 mod 集成 */
describe('g. demo_code 代码 mod 集成', () => {
  it('modPlugins/manifests 含 demo_code', () => {
    const { source } = generateModsSource(root + '/mods', { root });
    expect(source).toContain('"id": "demo_code"');
    expect(source).toContain('compileCodeMod(m, modEntry0)');
  });

  it('validateMods 通过 demo_code 的 entry import 边界检查', () => {
    const errors = validateMods(root + '/mods', { root });
    const demoErrors = errors.filter((e) => e.includes('demo_code'));
    expect(demoErrors).toEqual([]);
  });
});
