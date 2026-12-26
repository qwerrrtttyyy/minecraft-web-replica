/**
 * v3 PR-2 回归：网络扩展点（传输工厂 / 自定义消息类型）与插件门控。
 *
 * 覆盖：
 *  - NetRegistry 纯逻辑：注册 / 解析 / 保留类型段校验 / 解码失败计数；
 *  - scopeServices 放行与拒绝、按 net:transport / net:message 逐方法裁剪；
 *  - 端到端：两个 MultiplayerLink 经注册表解析同一传输，自定义帧双向到达订阅者；
 *  - 示例插件 demo:net-caps 走通完整链路。
 */

import { describe, expect, it } from 'vitest';

import type { CraftAPI } from '../src/api/CraftAPI';
import { netCapsPlugin } from '../src/plugins/example/netCaps';
import { TOKENS } from '../src/services';
import { EventService } from '../src/services/events/EventService';
import { jsonCodec, NET_CUSTOM_TYPE_MIN, NetRegistry } from '../src/services/net/NetRegistry';
import { NET_CAPABILITIES_TOKEN, type NetCapabilities } from '../src/services/plugins/netCapabilities';
import { PluginService } from '../src/services/plugins/PluginService';
import { MemoryPluginStorageProvider } from '../src/services/plugins/storage';
import { type LinkWorld, MultiplayerLink } from '../src/services/replay/linkup';
import { LoopbackBus, type NetTransport } from '../src/services/replay/transport';
import { ServiceContainer } from '../src/services/ServiceContainer';

/** 最小 CraftAPI 假实现：本用例只关心服务容器与权限 */
const fakeApi = () => ({ version: '0.0.0' }) as unknown as CraftAPI;

const makeService = (registry: NetRegistry) => {
  const ev = new EventService();
  const container = new ServiceContainer();
  container.provide(TOKENS.NetRegistry, registry);
  const caps: NetCapabilities = {
    registerTransport: (id, factory) => registry.registerTransport(id, factory),
    transports: () => registry.transports(),
    registerMessageType: (type, codec) => registry.registerMessageType(type, codec),
    messageTypes: () => registry.messageTypes(),
    sendCustom: (type, body) => registry.sendCustom(type, body),
    onCustomMessage: (handler) => registry.onCustomMessage(handler),
  };
  container.provide(NET_CAPABILITIES_TOKEN, caps);
  const ps = new PluginService(ev, container, fakeApi, {
    storage: new MemoryPluginStorageProvider(),
  });
  return { ev, container, registry, ps };
};

const stubWorld = (): LinkWorld => ({
  applyRemoteEdit: () => true,
});

const flush = async (rounds = 4): Promise<void> => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

describe('NetRegistry（v3 PR-2）', () => {
  it('传输工厂按 id 注册与解析；重复 id / 未注册 id 都抛错', () => {
    const reg = new NetRegistry();
    const factory = () => ({ selfId: 'x', send: () => {}, onMessage: () => {}, close: () => {} });
    reg.registerTransport('a', factory);
    expect(reg.transports()).toEqual(['a']);
    expect(() => reg.registerTransport('a', factory)).toThrow(/传输已注册/);
    expect(() => reg.createTransport('missing', { selfId: 'x', polite: false, peerId: 'y' })).toThrow(/未注册的传输/);
    const off = reg.registerTransport('b', factory);
    off();
    expect(reg.transports()).toEqual(['a']);
  });

  it('自定义消息类型只在保留段（≥ 0x80）内注册，且不可重复', () => {
    const reg = new NetRegistry();
    const codec = jsonCodec<{ n: number }>();
    expect(() => reg.registerMessageType(NET_CUSTOM_TYPE_MIN - 1, codec)).toThrow(/须在/);
    expect(() => reg.registerMessageType(256, codec)).toThrow(/须在/);
    reg.registerMessageType(0x90, codec);
    expect(reg.messageTypes()).toEqual([0x90]);
    expect(() => reg.registerMessageType(0x90, codec)).toThrow(/消息类型已注册/);
  });

  it('分发：有编解码器走解码，坏包计数；无编解码器仍投递原始 body', () => {
    const reg = new NetRegistry();
    reg.registerMessageType(0x91, jsonCodec<{ ok: boolean }>());
    const seen: unknown[] = [];
    reg.onCustomMessage((e) => seen.push(e));

    reg.dispatchCustom('host', 0x91, new TextEncoder().encode('{"ok":true}'));
    reg.dispatchCustom('host', 0x91, new TextEncoder().encode('not-json'));
    reg.dispatchCustom('host', 0x92, new Uint8Array([1, 2]));

    expect(seen).toHaveLength(3);
    expect((seen[0] as { value: unknown }).value).toEqual({ ok: true });
    expect((seen[1] as { value: unknown }).value).toBeNull();
    expect((seen[2] as { type: number }).type).toBe(0x92);
    expect(reg.droppedCustom).toBe(1);
  });

  it('订阅者异常被隔离，不影响其他订阅者与后续分发', () => {
    const reg = new NetRegistry();
    const got: number[] = [];
    reg.onCustomMessage(() => {
      throw new Error('boom');
    });
    reg.onCustomMessage((e) => got.push(e.type));
    reg.dispatchCustom('host', 0x93, new Uint8Array());
    expect(got).toEqual([0x93]);
  });

  it('没有活跃链路时 sendCustom 抛错；绑定后可用', () => {
    const reg = new NetRegistry();
    expect(() => reg.sendCustom(0x90, new Uint8Array())).toThrow(/没有活跃的联机链路/);
    const sent: [number, Uint8Array][] = [];
    const sender = { send: (type: number, body: Uint8Array) => sent.push([type, body]) };
    reg.attachSender(sender);
    reg.sendCustom(0x90, new Uint8Array([7]));
    expect(sent).toEqual([[0x90, new Uint8Array([7])]]);
    // 多条活跃链路（宿主 + 访客）都在同一进程时，广播给每条发送口
    const second: [number, Uint8Array][] = [];
    reg.attachSender({ send: (type, body) => second.push([type, body]) });
    reg.sendCustom(0x91, new Uint8Array([8]));
    expect(sent).toHaveLength(2);
    expect(second).toEqual([[0x91, new Uint8Array([8])]]);
    reg.detachSender(sender);
    // 还剩一条活跃发送口，因此仍可发
    expect(() => reg.sendCustom(0x90, new Uint8Array())).not.toThrow();
  });
});

describe('plugin net capabilities 门控（v3 PR-2）', () => {
  it('新权限名通过 manifest 校验', () => {
    const { ps } = makeService(new NetRegistry());
    ps.register({
      manifest: { id: 'demo:perm', permissions: ['net:transport', 'net:message'] },
      setup: () => {},
    });
    expect(() => ps.register({ manifest: { id: 'demo:bad', permissions: ['net:nope'] }, setup: () => {} })).toThrow(
      /未知权限/,
    );
  });

  it('未声明权限的第三方插件拿不到网络能力令牌', async () => {
    const { ps } = makeService(new NetRegistry());
    let svc: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:none' },
      setup(ctx) {
        svc = ctx.services;
      },
    });
    await ps.enable('demo:none');
    expect(svc!.has(NET_CAPABILITIES_TOKEN)).toBe(false);
    expect(svc!.optional(NET_CAPABILITIES_TOKEN)).toBeUndefined();
    expect(() => svc!.require(NET_CAPABILITIES_TOKEN)).toThrow(/无权访问服务/);
    expect(svc!.keys()).not.toContain(NET_CAPABILITIES_TOKEN.key);
  });

  it('部分授权：只有 net:message 时传输注册为 deny 桩，消息方法可用', async () => {
    const { registry, ps } = makeService(new NetRegistry());
    let svc: ServiceContainer | undefined;
    ps.register({
      manifest: { id: 'demo:msg-only', permissions: ['net:message'] },
      setup(ctx) {
        svc = ctx.services;
      },
    });
    await ps.enable('demo:msg-only');
    const caps = svc!.require(NET_CAPABILITIES_TOKEN);
    expect(() =>
      caps.registerTransport('x', () => ({ selfId: 'x', send: () => {}, onMessage: () => {}, close: () => {} })),
    ).toThrow(/缺少权限 net:transport/);
    expect(caps.transports()).toEqual([]);
    const off = caps.registerMessageType(0x95, jsonCodec());
    expect(registry.messageTypes()).toEqual([0x95]);
    off();
  });

  it('注册表本体仅可信内置插件可见（信任边界不变）', async () => {
    const { ps } = makeService(new NetRegistry());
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
    expect(() => thirdSvc!.require(TOKENS.NetRegistry)).toThrow(/无权访问服务/);
    expect(builtinSvc!.has(TOKENS.NetRegistry)).toBe(true);
    expect(builtinSvc!.require(TOKENS.NetRegistry)).toBeInstanceOf(NetRegistry);
  });

  it('示例插件 demo:net-caps 端到端启用 / 停用', async () => {
    const { registry, ps } = makeService(new NetRegistry());
    ps.register(netCapsPlugin);
    await ps.enable('demo:net-caps');
    expect(registry.transports()).toContain('demo:stub');
    expect(registry.messageTypes()).toContain(0x90);
    await ps.disable('demo:net-caps');
    expect(registry.transports()).not.toContain('demo:stub');
    expect(registry.messageTypes()).not.toContain(0x90);
  });
});

describe('自定义消息端到端（两个 link 经注册表解析同一传输）', () => {
  /**
   * 用 LoopbackBus 的星型拓扑伪造「宿主 + 一个访客」两端，注册成一条传输。
   * 编排层只看到 NetTransport，因此自定义帧与核心帧走同一条分发路径。
   */
  const makeRegisteredBus = (): { registry: NetRegistry; transportId: string } => {
    const bus = new LoopbackBus({ seed: 0x1234 });
    const { host, peers } = bus.star('host', ['guest']);
    const ends = new Map<string, NetTransport>([
      ['host', host],
      ['guest', peers[0]],
    ]);
    const registry = new NetRegistry();
    registry.registerTransport('test:star', (req) => ends.get(req.selfId)!);
    return { registry, transportId: 'test:star' };
  };

  it('宿主广播的自定义帧被访客侧订阅者收到并解码', async () => {
    const { registry, transportId } = makeRegisteredBus();
    const host = new MultiplayerLink({ registry, transport: transportId, pumpIntervalMs: 0, positionIntervalMs: 0 });
    const guest = new MultiplayerLink({ registry, transport: transportId, pumpIntervalMs: 0, positionIntervalMs: 0 });

    const received: { type: number; from: string; value: unknown }[] = [];
    const off = registry.onCustomMessage((e) => received.push(e));
    registry.registerMessageType(0x96, jsonCodec<{ hello: string }>());

    host.hostRoom(stubWorld());
    guest.joinRoom(stubWorld(), '');
    await flush();

    registry.sendCustom(0x96, new TextEncoder().encode('{"hello":"world"}'));
    await flush();

    // 两个端点在同一个进程里：宿主侧与访客侧各收到一次（另一端发来的那份）
    expect(received).toHaveLength(2);
    expect(received.map((e) => e.from).sort()).toEqual(['guest', 'host']);
    for (const e of received) {
      expect(e.type).toBe(0x96);
      expect(e.value).toEqual({ hello: 'world' });
    }

    off();
    host.dispose();
    guest.dispose();
    expect(registry.droppedCustom).toBe(0);
  });

  it('访客发出的自定义帧也会被对端收到（含未注册类型的原始 body）', async () => {
    const { registry, transportId } = makeRegisteredBus();
    const host = new MultiplayerLink({ registry, transport: transportId, pumpIntervalMs: 0, positionIntervalMs: 0 });
    const guest = new MultiplayerLink({ registry, transport: transportId, pumpIntervalMs: 0, positionIntervalMs: 0 });

    const received: { type: number; from: string; value: unknown; body: Uint8Array }[] = [];
    const off = registry.onCustomMessage((e) => received.push(e));

    host.hostRoom(stubWorld());
    guest.joinRoom(stubWorld(), '');
    await flush();

    // 未注册编解码器：两端都按原始 body 收（value 为 null）
    registry.sendCustom(0x97, new Uint8Array([1, 2, 3]));
    await flush();

    expect(received).toHaveLength(2);
    for (const e of received) {
      expect(e.type).toBe(0x97);
      expect(e.value).toBeNull();
      expect(Array.from(e.body)).toEqual([1, 2, 3]);
    }
    expect(received.map((e) => e.from).sort()).toEqual(['guest', 'host']);

    off();
    host.dispose();
    guest.dispose();
  });

  it('dispose 后发送口解绑，sendCustom 重新抛错', async () => {
    const { registry, transportId } = makeRegisteredBus();
    const link = new MultiplayerLink({ registry, transport: transportId, pumpIntervalMs: 0, positionIntervalMs: 0 });
    link.hostRoom(stubWorld());
    expect(() => registry.sendCustom(0x90, new Uint8Array())).not.toThrow();
    link.dispose();
    expect(() => registry.sendCustom(0x90, new Uint8Array())).toThrow(/没有活跃的联机链路/);
  });
});
