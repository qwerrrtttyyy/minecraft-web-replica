/**
 * 界面层：HUD、熔炉/交易/营火面板、摄影模式、触控、面板宿主、JEI、裂纹/高亮。
 *
 * 本版先放出 UIParts 接口与占位 build（hud 为 null），仅供 systems 构建时
 * 读取 `hud.campfireOpen`（isPlayerBusy）。真实 HUD 与全部面板在下一版补全，
 * 并由 wire.ts 重绑 hud.opts 的 on* 回调到真实系统实例。
 */

export interface UIParts {
  /** 占位：下一版替换为真实 HUD 实例 */
  hud: { campfireOpen: boolean; opts: Record<string, unknown> } | null;
  furnacePanel: unknown;
  tradePanel: unknown;
  photo: unknown;
  touch: unknown;
  panelHost: unknown;
  jeiPanel: unknown;
  crackOverlay: unknown;
  highlight: unknown;
}

export function buildUI(): UIParts {
  return {
    hud: null,
    furnacePanel: null,
    tradePanel: null,
    photo: null,
    touch: null,
    panelHost: null,
    jeiPanel: null,
    crackOverlay: null,
    highlight: null,
  };
}
