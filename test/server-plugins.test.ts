/**
 * Headless 插件宿主回归。
 *
 * 钉住四件事：
 * 1. 缺省 / 显式名单启用可用且幂等（重复调用不重跑 setup）；
 * 2. teardown / dispose 后插件状态收敛到非 enabled；
 * 3. 权限语义不放宽：未声明的 UiCapabilities 能力在插件上下文里抛错，
 *    插件被隔离为 failed 并发 plugin:error（不拖垮宿主）；
 * 4. 启用插件（含 worldgen 扩展点）后世界仍正常推进，快照完整可序列化。
 */
import { describe, expect, it } from 'vitest';
import { welcomePlugin } from '../src/plugins/example/welcome';
import { createHost } from '../src/server/host';
import { HEADLESS_DEFAULT_PLUGIN_IDS, UI_CLASS_BUILTIN_IDS } from '../src/server/plugins/hostPlugins';
import { collectSnapshot } from '../src/server/state';
import { TOKENS } from '../src/services';
import type { PluginDefinition } from '../src/services/plugins';

const DT = 1 / 30;

function makeHost(seed = 42) {
  return createHost({ seed, radius: 4 });
}

describe('headless plugins', () => {
  it('缺省启用内置非 UI 集合，UI 类被排除，重复调用幂等', async () => {
    const host = makeHost();
    const first = await host.enablePlugins();
    expect(first.skipped).toEqual([]);
    expect(first.enabled).toEqual([...HEADLESS_DEFAULT_PLUGIN_IDS]);
    for (const id of UI_CLASS_BUILTIN_IDS) expect(first.enabled).not.toContain(id);
    for (const id of first.enabled) expect(host.services.plugins.get(id)?.state).toBe('enabled');

    // 幂等：第二次结果一致，且每个插件的 durationMs 不变（setup 未重跑）
    const durations = new Map(first.enabled.map((id) => [id, host.services.plugins.get(id)?.durationMs]));
    const second = await host.enablePlugins();
    expect(second).toEqual(first);
    for (const [id, ms] of durations) expect(host.services.plugins.get(id)?.durationMs).toBe(ms);
  });

  it('显式名单启用第三方示例插件（blocks:register 生效），重复调用幂等', async () => {
    const host = makeHost();
    host.services.plugins.register(welcomePlugin);
    const first = await host.enablePlugins(['demo:welcome']);
    expect(first).toEqual({ enabled: ['demo:welcome'], skipped: [] });
    expect(host.registry.byNameGet('demo_glow')).toBeTruthy();

    const second = await host.enablePlugins(['demo:welcome']);
    expect(second).toEqual(first);
  });

  it('未知 id 进 skipped；teardown / dispose 后状态收敛', async () => {
    const host = makeHost();
    const { enabled } = await host.enablePlugins();
    expect(enabled.length).toBeGreaterThan(0);

    const unknown = await host.enablePlugins(['nope:missing']);
    expect(unknown.enabled).toEqual([]);
    expect(unknown.skipped).toEqual(['nope:missing']);

    const victim = enabled[0];
    host.services.plugins.disable(victim);
    expect(host.services.plugins.get(victim)?.state).toBe('disabled');

    host.services.plugins.dispose();
    expect(host.services.plugins.stats().enabled).toBe(0);
    for (const rec of host.services.plugins.list()) expect(rec.state).not.toBe('enabled');
  });

  it('未授权能力在插件上下文里抛错（headless 不放宽权限）', async () => {
    const host = makeHost();
    const errors: string[] = [];
    host.services.events.on('plugin:error', ({ error }) => {
      errors.push(error);
    });

    // 有 ui:panel、没有 ui:hud：scopedUiCapabilities 应把 anchor 换成 deny 桩
    const noHud: PluginDefinition = {
      manifest: { id: 'test:no-hud', version: '1.0.0', permissions: ['ui:panel'] },
      setup(ctx) {
        ctx.services.require(TOKENS.UiCapabilities).anchor('above-hotbar-left');
      },
    };
    // 完全没有 UI 权限：连令牌都不给取
    const noToken: PluginDefinition = {
      manifest: { id: 'test:no-token', version: '1.0.0', permissions: [] },
      setup(ctx) {
        ctx.services.require(TOKENS.UiCapabilities);
      },
    };
    host.services.plugins.register(noHud);
    host.services.plugins.register(noToken);

    const result = await host.enablePlugins(['test:no-hud', 'test:no-token']);
    expect(result.enabled).toEqual([]);
    expect(result.skipped).toEqual(['test:no-hud', 'test:no-token']);
    expect(host.services.plugins.get('test:no-hud')?.state).toBe('failed');
    expect(host.services.plugins.get('test:no-token')?.state).toBe('failed');

    const all = errors.join('\n');
    expect(all).toMatch(/缺少权限 ui:hud/);
    expect(all).toMatch(/无权访问服务 ui-capabilities/);
  });

  it('启用插件（含 worldgen 扩展点）后世界仍推进，快照完整', async () => {
    const host = makeHost(7);
    await host.enablePlugins();
    host.preload();
    for (let i = 0; i < 120; i++) host.step(DT);

    const snap = collectSnapshot(host, 120);
    expect(snap.seed).toBe(7);
    expect(snap.time.play).toBeGreaterThan(0);
    expect(snap.world.generatedChunks).toBeGreaterThan(0);
    expect(snap.player.health).toBeGreaterThan(0);
    expect(Number.isFinite(snap.player.x)).toBe(true);
    const text = JSON.stringify(snap);
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('undefined');
  });
});
