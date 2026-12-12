import type { SystemSpec } from '../perf';
import { type ServiceToken, token } from '../ServiceContainer';
import type { HudAnchor, PluginPanel, SlotDecorator } from '../ui/PanelHost';
import type { PluginPermission } from './PluginContext';

/**
 * 第三方插件可经 `ctx.services.require(TOKENS.UiCapabilities)` 取用的宿主能力。
 *
 * 与 `TOKENS.BuiltinDeps`（仅组装根标记的可信内置插件）相对：本对象按
 * manifest.permissions 裁剪——授权的方法 bind 回原始实现（私有字段仍有效），
 * 未授权的方法替换为抛错桩，语义与 `WRITE_CAPABILITIES` 的 denyPath 一致。
 */
export interface UiCapabilities {
  /** ui:panel：注册暂停菜单面板（入口按钮 + 暂停态开合），返回注销函数 */
  registerPanel(panel: PluginPanel): () => void;
  /** ui:hud：取 HUD 锚点容器（'above-hotbar-left' / 'above-hotbar-right'） */
  anchor(name: HudAnchor): HTMLElement;
  /** ui:hud：装饰快捷栏格；装饰器须幂等（每次重绘后回调，先清掉自己上次加的元素） */
  decorateSlot(fn: SlotDecorator): () => void;
  /** loop:frame：注册逐帧系统（复用主调度器），返回注销函数 */
  addFrameSystem(spec: SystemSpec): () => void;
}

/** 能力方法 → 所需权限；`PluginService.scopeServices` 据此裁剪出插件专属视图 */
export const UI_CAPABILITY_PERMISSIONS: Readonly<Record<string, PluginPermission>> = {
  registerPanel: 'ui:panel',
  anchor: 'ui:hud',
  decorateSlot: 'ui:hud',
  addFrameSystem: 'loop:frame',
};

/**
 * 服务令牌（组装根 provide，`scopeServices` 按权限放行）。
 * 定义在此处而非 services/index，避免 PluginService ↔ services/index 的循环依赖。
 */
export const UI_CAPABILITIES_TOKEN: ServiceToken<UiCapabilities> = token<UiCapabilities>('ui-capabilities');
