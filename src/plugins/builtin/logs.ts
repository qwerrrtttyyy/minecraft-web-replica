import { TOKENS } from '../../services';
import type { PluginDefinition } from '../../services/plugins';
import { createLogsPanel } from './logsPanel';

/**
 * 内置插件：运行日志面板（暂停菜单「运行日志」）。
 *
 * 数据源是统一 LogService（环形缓冲）——插件日志（ctx.log）、联机链路通知等都会汇聚到这里。
 * 仅负责展示与过滤，不产生日志。
 */
export const logsPlugin: PluginDefinition = {
  manifest: {
    id: 'core:logs',
    version: '1.0.0',
    description: '统一运行日志面板（级别 / 作用域过滤、复制、清空）',
    permissions: [],
  },
  setup(ctx) {
    if (typeof document === 'undefined') return;
    const d = ctx.services.require(TOKENS.BuiltinDeps);
    const log = ctx.services.require(TOKENS.Log);
    const panel = createLogsPanel(log);
    const unregister = d.panelHost.register({
      id: 'logs',
      label: '运行日志',
      root: panel.root,
      onShow: () => panel.refresh(),
    });
    ctx.onDispose(() => {
      unregister();
      panel.dispose();
    });
  },
};
