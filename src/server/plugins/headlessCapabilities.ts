/**
 * Headless 插件宿主能力（v3 PR-1 的 Node 侧实现）。
 *
 * 浏览器里 `UiCapabilities` / `PanelHost` 的服务对象是 DOM：注册暂停菜单面板、
 * 取 HUD 锚点容器、装饰快捷栏格。Node CLI 没有 document，这些调用一律退化为
 * 「记录 + no-op」：
 * - 第三方插件声明 `ui:panel` / `ui:hud` 后仍能启用，但 UI 方法要么返回 null，
 *   要么只记账（幂等注销），不产生任何 DOM；
 * - `loop:frame` 是唯一有意义的逐帧入口，直接复用 services.scheduler，语义与
 *   浏览器完全一致（注册系统 / 返回注销函数）。
 *
 * 权限裁剪不在本文件：PluginService.scopeServices 会按 manifest.permissions
 * 把未授权的方法换成 deny 桩，本文件只提供「原始实现」。因此 UI 类插件即使
 * 被显式启用，未声明的权限照样抛错，不会因 headless 而放宽。
 */
import type { FrameScheduler } from '../../services/perf';
import type { UiCapabilities } from '../../services/plugins/capabilities';
import type { HudAnchor, PanelHostAdapter, PluginPanel, SlotDecorator } from '../../services/ui/PanelHost';
import { PanelHost } from '../../services/ui/PanelHost';

const noop = (): void => {};

/** Headless 的 PanelHost 适配器：所有方法存在但都是空操作；DOM 返回值一律 null */
class HeadlessPanelAdapter implements PanelHostAdapter {
  addMenuButton(): () => void {
    return noop;
  }

  showPanel(): void {}

  hidePanel(): void {}

  anchor(_name: HudAnchor): HTMLElement {
    // 无界面：没有 HUD 容器。类型上保持 HTMLElement，运行时明确为 null
    return null as unknown as HTMLElement;
  }

  addSlotDecorator(_fn: SlotDecorator): () => void {
    return noop;
  }

  enter(_from: 'game' | 'menu'): void {}

  leave(_from: 'game' | 'menu'): void {}

  isSurvival(): boolean {
    return false;
  }

  toast(_message: string): void {}
}

/**
 * Headless 版 PanelHost：继承真实 PanelHost（保持类型就是 TOKENS.PanelHost 的
 * 契约），仅把底层 adapter 全部换成空实现。
 *
 * 语义：「无界面」——register 仍会登记面板并返回幂等注销函数（重复 id 依旧抛错，
 * 与浏览器一致）；open/close 维护内部状态但不渲染；anchor 返回 null；
 * decorateSlot 直接丢弃。内置插件（core:armor / core:tools / core:logs）在
 * Node 下依赖的 d.panelHost 就是这个实例，UI 分支自然变成空转。
 */
export class HeadlessPanelHost extends PanelHost {
  constructor() {
    super(new HeadlessPanelAdapter());
  }
}

export interface HeadlessCapabilitiesOptions {
  panelHost: PanelHost;
  scheduler: FrameScheduler;
}

/**
 * Headless 版 UiCapabilities（对应浏览器 session.provideServices 里的 uiCapabilities）。
 *
 * registerPanel 委托给 HeadlessPanelHost：只登记、不建 DOM，返回的注销函数可用；
 * anchor / decorateSlot 是纯 no-op（无 DOM 可挂）；addFrameSystem 复用主调度器，
 * 与浏览器同一份 FrameScheduler.add / remove(name) 语义。
 */
export class HeadlessCapabilities implements UiCapabilities {
  constructor(private readonly opts: HeadlessCapabilitiesOptions) {}

  registerPanel(panel: PluginPanel): () => void {
    return this.opts.panelHost.register(panel);
  }

  anchor(_name: HudAnchor): HTMLElement {
    return null as unknown as HTMLElement;
  }

  decorateSlot(_fn: SlotDecorator): () => void {
    return noop;
  }

  addFrameSystem(spec: Parameters<FrameScheduler['add']>[0]): () => void {
    this.opts.scheduler.add(spec);
    return () => {
      this.opts.scheduler.remove(spec.name);
    };
  }
}
