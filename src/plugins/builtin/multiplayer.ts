import { RemotePlayerRenderer } from '../../entity/remotePlayers';
import { TOKENS } from '../../services';
import type { PluginDefinition } from '../../services/plugins';
import { MultiplayerLink } from '../../services/replay/linkup';
import { MultiplayerPanel } from '../../ui/multiplayerPanel';

/**
 * 内置插件：联机（v1.6.0-beta.3 基础协作；v1.7.1-alpha.1「独乐不如众乐」多访客房间）。
 *
 * 定位是**可选模式**：不创建房间时，本插件不挂 editHook、不建连接，
 * 单机行为与未安装时逐项一致（沿用「卸载后无残留」的内置插件纪律）。
 *
 * 之所以做成内置而非按需安装：联机是「入口显式开启」的模式开关——
 * 暂停菜单里多一个按钮，比让用户先从插件市场装一遍更少摩擦。
 */
export const multiplayerPlugin: PluginDefinition = {
  manifest: {
    id: 'core:multiplayer',
    version: '1.7.1-alpha.1',
    description: '多访客房间：手工信令联机（剪贴板交换 SDP / ICE），可选模式',
    permissions: [],
  },
  setup(ctx) {
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    const panelHost = d.panelHost;
    const world = d.world;
    const link = new MultiplayerLink();
    const panel = new MultiplayerPanel({
      link,
      onHost: (capacity) => link.hostRoom(world, { capacity }),
      onJoin: (code) => link.joinRoom(world, code),
      onCopy: copyText,
      onPaste: pasteText,
    });

    const unregister = panelHost.register({
      id: 'multiplayer',
      label: '联机',
      root: panel.root,
      onShow: () => {
        link.tick();
        panel.show();
      },
      onHide: () => panel.hide(),
    });

    // 远端玩家渲染：只要还在房间里就随帧插值，与面板是否打开无关；
    // 位置源（Player 每帧的 pos/yaw/pitch）一併接入，未开房时采样泵不跑。
    const renderer = new RemotePlayerRenderer(d.scene, () => link.getRemotePositions());
    const removeFrameSystem = d.addFrameSystem({
      name: 'multiplayer.remote-players',
      phase: 'render',
      priority: 5,
      update: (dt) => renderer.update(dt),
    });
    link.setLocalPositionProvider(() => ({
      x: d.player.pos.x,
      y: d.player.pos.y,
      z: d.player.pos.z,
      yaw: d.player.yaw,
      pitch: d.player.pitch,
      moving: Math.hypot(d.player.vel.x, d.player.vel.z) > 0.6,
    }));

    ctx.onDispose(() => {
      unregister();
      removeFrameSystem();
      renderer.dispose();
      panel.dispose();
      link.dispose();
    });
  },
};

/** 写剪贴板；权限或协议不支持时抛错，交给面板降级为手动全选 */
async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('clipboard write unavailable');
  await navigator.clipboard.writeText(text);
}

/** 读剪贴板；不可用时返回 null（面板提示手动粘贴） */
async function pasteText(): Promise<string | null> {
  if (!navigator.clipboard?.readText) return null;
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
