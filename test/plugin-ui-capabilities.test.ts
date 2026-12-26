// @vitest-environment jsdom
/**
 * v3 PR-1 回归：第三方插件经公开通道使用宿主 UI / 帧能力。
 *
 * 覆盖：权限声明校验、scopeServices 放行 / 拒绝、按权限裁剪（未授权方法为 deny 桩）、
 * BuiltinDeps 仍仅可信内置可见、示例插件 demo:ui-caps 走通完整链路。
 */

import { describe, expect, it } from 'vitest';

import type { CraftAPI } from '../src/api/CraftAPI';
import { VERSION } from '../src/core/version';
import { uiCapsPlugin } from '../src/plugins/example/uiCaps';
import { TOKENS } from '../src/services';
import { EventService } from '../src/services/events/EventService';
import { UI_CAPABILITIES_TOKEN, type UiCapabilities } from '../src/services/plugins/capabilities';
import { PluginService } from '../src/services/plugins/PluginService';
import { MemoryPluginStorageProvider } from '../src/services/plugins/storage';
import { ServiceContainer } from '../src/services/ServiceContainer';

/** 最小 CraftAPI 假实现：本用例只关心服务容器与权限，不触碰 API 成员 */
const fakeApi = () => ({ version: VERSION }) as unknown as CraftAPI;

interface CapsSpy {
  caps: UiCapabilities;
  panels: unknown[];
  slots: number;
  frames: string[];
  disposedFrames: string[];
}

/** 构造一个记录调用的能力实现（无 DOM，元素一律用空对象冒充） */
const makeCapsSpy = (): CapsSpy => {
  const spy: CapsSpy = {
    panels: [],
    slots: 0,
    frames: [],
    disposedFrames: [],
    caps: {
      registerPanel: (panel) => {
        spy.panels.push(panel);
        return () => {
          spy.panels.splice(spy.panels.indexOf(panel), 1);
        };
      },
      anchor: () => ({}) as HTMLElement,
      decorateSlot: () => {
        spy.slots++;
        return () => {};
      },
      addFrameSystem: (spec) => {
        spy.frames.push(spec.name);
        return () => {
          spy.disposedFrames.push(spec.name);
        };
      },
    },
  };
  return spy;
};

const makeService = (spy: CapsSpy) => {
  const ev = new EventService();
  const container = new ServiceContainer();
  container.provide(UI_CAPABILITIES_TOKEN, spy.caps);
  const ps = new PluginService(ev, container, fakeApi, {
    storage: new MemoryPluginStorageProvider(),
  });
  return { ev, container, ps };
};

describe('plugin ui capabilities（v3 PR-1）', () => {
  it('新权限名通过 manifest 校验', () => {
    const { ps } = makeService(makeCapsSpy());
    const rec = ps.register({
      manifest: {
        id: 'demo:perm',
        permissions: ['ui:panel', 'ui:hud', 'loop:frame'],
      },
      setup: () => {},
    });
    expect(rec.manifest.permissions).toEqual(['ui:panel', 'ui:hud', 'loop:frame']);
    expect(() => ps.register({ manifest: { id: 'demo:bad', permissions: ['ui:nope'] }, setup: () => {} })).toThrow(
      /未知权限/,
    );
  });

  it('未声明权限的第三方插件拿不到能力令牌', async () => {
    const { ps } = makeService(makeCapsSpy());
    let ctxServices: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:none' },
      setup(ctx) {
        ctxServices = ctx.services;
      },
    });
    await ps.enable('demo:none');
    const svc = ctxServices!;
    expect(svc.has(UI_CAPABILITIES_TOKEN)).toBe(false);
    expect(svc.optional(UI_CAPABILITIES_TOKEN)).toBeUndefined();
    expect(() => svc.require(UI_CAPABILITIES_TOKEN)).toThrow(/无权访问服务/);
    expect(svc.keys()).not.toContain(UI_CAPABILITIES_TOKEN.key);
  });

  it('部分授权：仅 loop:frame 可用，其余方法为 deny 桩', async () => {
    const spy = makeCapsSpy();
    const { ps } = makeService(spy);
    let svc: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:frame-only', permissions: ['loop:frame'] },
      setup(ctx) {
        svc = ctx.services;
      },
    });
    await ps.enable('demo:frame-only');
    const s = svc!;
    expect(s.has(UI_CAPABILITIES_TOKEN)).toBe(true);
    expect(s.keys()).toContain(UI_CAPABILITIES_TOKEN.key);

    const caps = s.require(UI_CAPABILITIES_TOKEN);
    const off = caps.addFrameSystem({ name: 'demo:sys', update: () => {} });
    expect(spy.frames).toContain('demo:sys');
    off();
    expect(spy.disposedFrames).toContain('demo:sys');

    expect(() => caps.registerPanel({ id: 'x', label: 'x', root: {} as HTMLElement })).toThrow(/缺少权限 ui:panel/);
    expect(() => caps.anchor('above-hotbar-left')).toThrow(/缺少权限 ui:hud/);
    expect(() => caps.decorateSlot(() => {})).toThrow(/缺少权限 ui:hud/);
  });

  it('全授权：四个能力全部委托到宿主实现', async () => {
    const spy = makeCapsSpy();
    const { ps } = makeService(spy);
    let svc: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:full', permissions: ['ui:panel', 'ui:hud', 'loop:frame'] },
      setup(ctx) {
        svc = ctx.services;
      },
    });
    await ps.enable('demo:full');
    const caps = svc!.require(UI_CAPABILITIES_TOKEN);
    const panel = { id: 'p', label: '面板', root: {} as HTMLElement };
    caps.registerPanel(panel);
    caps.decorateSlot(() => {});
    caps.addFrameSystem({ name: 'full:sys', update: () => {} });
    expect(spy.panels).toContain(panel);
    expect(spy.slots).toBe(1);
    expect(spy.frames).toContain('full:sys');
  });

  it('builtin-deps 仍仅可信内置可见（信任边界未被放宽）', async () => {
    const { container, ps } = makeService(makeCapsSpy());
    container.provide(TOKENS.BuiltinDeps, { marker: true });
    let thirdSvc: ServiceContainer | undefined;
    let builtinSvc: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:third' },
      setup(ctx) {
        thirdSvc = ctx.services;
      },
    });
    ps.registerBuiltin({
      manifest: { id: 'core:fake' },
      setup(ctx) {
        builtinSvc = ctx.services;
      },
    });
    await ps.enable('demo:third');
    await ps.enable('core:fake');
    expect(() => thirdSvc!.require(TOKENS.BuiltinDeps)).toThrow(/无权访问服务/);
    expect(builtinSvc!.require(TOKENS.BuiltinDeps)).toEqual({ marker: true });
  });

  it('示例插件 demo:ui-caps 端到端启用（面板 / 装饰 / 逐帧系统全部落地）', async () => {
    const spy = makeCapsSpy();
    const { ps } = makeService(spy);
    ps.register(uiCapsPlugin);
    await ps.enable('demo:ui-caps');
    expect(spy.panels).toHaveLength(1);
    expect((spy.panels[0] as { id: string }).id).toBe('demo-ui');
    expect(spy.slots).toBe(1);
    expect(spy.frames).toContain('demo:ui-caps');
    await ps.disable('demo:ui-caps');
    expect(spy.panels).toHaveLength(0);
    expect(spy.disposedFrames).toContain('demo:ui-caps');
  });
});
