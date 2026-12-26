import { jsonCodec, TOKENS } from '../../services';
import type { PluginDefinition } from '../../services/plugins';

/** 自定义消息类型：保留段（≥ 0x80）内取一个，避开核心帧号 */
const MSG_DEMO_PING = 0x90;

/**
 * 示例插件（默认不启用）：演示第三方插件使用 v3（PR-2）开放的网络能力。
 *
 * 与内置联机插件直连 `MultiplayerLink` 不同，这里只经权限门控的
 * `ctx.services.require(TOKENS.NetCapabilities)`：
 *  - 注册一条自己的传输（net:transport）——开房时把 transport 换成它即可整体替换通道；
 *  - 注册自定义消息类型并订阅（net:message）。
 *
 * 控制台里可以这样启用：
 * ```js
 * CraftAPI.plugins.register(netCapsPlugin);
 * await CraftAPI.plugins.enable('demo:net-caps');
 * ```
 */
export const netCapsPlugin: PluginDefinition = {
  manifest: {
    id: 'demo:net-caps',
    version: '1.0.0',
    description: '用公开网络能力注册传输工厂与自定义消息类型',
    permissions: ['net:transport', 'net:message'],
  },
  setup(ctx) {
    const caps = ctx.services.require(TOKENS.NetCapabilities);

    // 1) 注册传输工厂（net:transport）：这里返回一个「只记录不出网」的占位实现，
    //    真实插件可换成 WebSocket / 中继信令等任意 NetTransport。
    const offTransport = caps.registerTransport('demo:stub', () => ({
      selfId: 'demo',
      send: () => {},
      onMessage: () => {},
      close: () => {},
    }));
    ctx.log('已注册传输', caps.transports());

    // 2) 注册自定义消息类型（net:message）：JSON 编解码，收到即打印
    const offType = caps.registerMessageType(MSG_DEMO_PING, jsonCodec<{ at: number }>());
    const offMessage = caps.onCustomMessage((event) => {
      if (event.type !== MSG_DEMO_PING) return;
      ctx.log('收到自定义消息', { from: event.from, value: event.value });
    });

    // 3) 链路激活后才能发；未开房时明确抛错，这里降级成日志而不是打断插件
    const sendPing = (): void => {
      try {
        caps.sendCustom(MSG_DEMO_PING, jsonCodec<{ at: number }>().encode({ at: 1 }));
      } catch (e) {
        ctx.log('发送自定义消息失败（未在联机链路内）', String(e));
      }
    };

    ctx.onDispose(() => {
      sendPing();
      offMessage();
      offType();
      offTransport();
      ctx.log('演示网络插件已停用');
    });
  },
};
