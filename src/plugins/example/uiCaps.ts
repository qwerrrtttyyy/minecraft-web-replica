import { TOKENS } from '../../services';
import type { PluginDefinition } from '../../services/plugins';

/**
 * 示例插件（默认不启用）：演示第三方插件使用 v3 开放的公开宿主能力。
 *
 * 与内置插件的 `TOKENS.BuiltinDeps`（可信专属）不同，这里走权限门控的
 * `ctx.services.require(TOKENS.UiCapabilities)`：manifest 必须声明
 * `ui:panel` / `ui:hud` / `loop:frame`，未声明的部分会被替换为抛错桩。
 *
 * 控制台里可以这样启用：
 * ```js
 * CraftAPI.plugins.register(uiCapsPlugin);
 * await CraftAPI.plugins.enable('demo:ui-caps');
 * ```
 */
export const uiCapsPlugin: PluginDefinition = {
  manifest: {
    id: 'demo:ui-caps',
    version: '1.0.0',
    description: '用公开能力挂面板、装饰快捷栏并注册逐帧系统',
    permissions: ['ui:panel', 'ui:hud', 'loop:frame'],
  },
  setup(ctx) {
    const caps = ctx.services.require(TOKENS.UiCapabilities);

    // 1) 暂停菜单面板（ui:panel）
    const root = document.createElement('div');
    root.style.padding = '12px';
    root.textContent = '第三方插件也能挂面板（v3 PR-1）';
    const offPanel = caps.registerPanel({ id: 'demo-ui', label: '演示能力', root });

    // 2) 快捷栏装饰（ui:hud）——装饰器须幂等，这里只挂一个标记节点
    const badge = document.createElement('span');
    badge.textContent = 'demo';
    let decorated = false;
    const offSlot = caps.decorateSlot((slot) => {
      if (decorated) return;
      decorated = true;
      slot.appendChild(badge);
    });

    // 3) 逐帧系统（loop:frame）
    let ticks = 0;
    const offFrame = caps.addFrameSystem({
      name: 'demo:ui-caps',
      update: () => {
        ticks++;
      },
    });

    ctx.onDispose(() => {
      offFrame();
      offSlot();
      offPanel();
      ctx.log('演示插件已停用', { ticks });
    });
  },
};
