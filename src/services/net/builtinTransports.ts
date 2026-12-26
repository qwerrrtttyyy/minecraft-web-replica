/**
 * 内置传输注册（v3 PR-2）。
 *
 * 把原先写死在 `MultiplayerLink` / `HostTransport` 里的 `RtcTransport` 构造
 * 收敛成一条可注册的 `'rtc'` 工厂：编排层不再 import 具体传输，只按 id 解析。
 * 第三方插件只要注册自己的传输 id，就能在开房时选择它（或替换默认值）。
 */

import { ManualSignaling, RtcTransport } from '../replay/rtcTransport';
import { DEFAULT_TRANSPORT_ID, type NetRegistry } from './NetRegistry';

export function registerBuiltinTransports(registry: NetRegistry): void {
  registry.registerTransport(DEFAULT_TRANSPORT_ID, (req) => {
    // 手工信令阶段不做 STUN 打洞：同网段 host candidate 足够（沿用原装配口径）
    return new RtcTransport({
      selfId: req.selfId,
      peerId: req.peerId,
      polite: req.polite,
      signaling: req.signaling ?? new ManualSignaling(),
      tag: req.tag,
      config: { iceServers: [] },
      log: req.log,
    });
  });
}
