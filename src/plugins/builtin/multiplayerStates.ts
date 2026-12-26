import type { MultiplayerLink, PlayerStateSample } from '../../services/replay/linkup';

/**
 * 远端玩家状态 HUD（v5）：把 link 的 per-peer 状态表画成右上角的一列小行。
 *
 * 只做表现层——不写世界、不参与权威；宿主侧显示各访客，访客侧显示宿主与其他访客。
 * 数值来自 PLAYER_STATE 帧，本端自己的生命 / 饥饿仍走原 HUD。
 */

interface Row {
  readonly root: HTMLElement;
  readonly value: HTMLElement;
}

/** 从链路成员表取名；宿主与未知 id 退回可读占位 */
function nameOf(link: MultiplayerLink, id: string): string {
  if (id === 'host') return '宿主';
  const member = link.status().members.find((m) => m.id === id);
  return member?.name || id;
}

export function createRemotePlayerStates(link: MultiplayerLink, anchor: HTMLElement): { dispose(): void } {
  const box = document.createElement('div');
  box.style.cssText = 'display:flex;flex-direction:column;gap:2px;pointer-events:none;text-shadow:0 1px 2px #000';
  const rows = new Map<string, Row>();

  const render = (id: string, state: PlayerStateSample): void => {
    let row = rows.get(id);
    if (!row) {
      const root = document.createElement('div');
      root.style.cssText = 'display:flex;justify-content:space-between;gap:8px';
      const label = document.createElement('span');
      label.textContent = nameOf(link, id);
      label.style.cssText = 'font-size:11px;opacity:.85';
      const value = document.createElement('span');
      value.style.cssText = 'font-size:11px;font-variant-numeric:tabular-nums';
      root.append(label, value);
      box.append(root);
      row = { root, value };
      rows.set(id, row);
    }
    row.value.textContent = `❤${state.hp}/20  🍗${state.food}/20  🛡${state.armor}/20`;
    box.style.display = 'flex';
  };

  for (const [id, state] of link.getPlayerStates()) render(id, state);

  // 掉线的 peer：状态表里已不存在，由定时器摘掉对应行（link 目前不发出「移除」事件）
  const timer = setInterval(() => {
    const alive = link.getPlayerStates();
    for (const [id, row] of [...rows]) {
      if (alive.has(id)) continue;
      row.root.remove();
      rows.delete(id);
    }
    if (rows.size === 0) box.style.display = 'none';
  }, 1000) as unknown as number;

  const offState = link.onPlayerState((id, state) => render(id, state));
  anchor.append(box);
  box.style.display = rows.size === 0 ? 'none' : 'flex';

  return {
    dispose: () => {
      clearInterval(timer);
      offState();
      box.remove();
      rows.clear();
    },
  };
}
