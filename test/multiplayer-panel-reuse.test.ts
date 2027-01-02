/**
 * 面板成员行复用（审查项）：300ms 刷新不应重建「移出」按钮节点，否则按下瞬间会被吞。
 */

// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vitest } from 'vitest';
import { MultiplayerLink } from '../src/services/replay/linkup';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';
import { MultiplayerPanel } from '../src/ui/multiplayerPanel';

class FakeTransport implements NetTransport {
  constructor(readonly selfId: string) {}
  send(): void {}
  onMessage(_handler: MessageHandler): void {}
  close(): void {}
}

interface PanelInternals {
  renderPeerStats: (
    ids: readonly (readonly [string, string])[],
    pings: ReadonlyMap<string, number>,
    canKick: boolean,
  ) => void;
}

describe('MultiplayerPanel 成员行复用', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  const makePanel = (): { panel: MultiplayerPanel; internals: PanelInternals; link: MultiplayerLink } => {
    const link = new MultiplayerLink({ transportFactory: () => new FakeTransport('host') });
    const panel = new MultiplayerPanel({
      link,
      onHost: () => {},
      onJoin: () => 0,
      onDeliver: () => 0,
      onCopy: async () => {},
      onPaste: async () => null,
    });
    document.body.append(panel.root); // 面板由宿主按需挂载；测试直接挂到 body 便于查询
    return { panel, internals: panel as unknown as PanelInternals, link };
  };

  it('多次刷新后按钮节点保持同一引用（点击不被重建吞掉）', () => {
    const { internals } = makePanel();
    internals.renderPeerStats([['g-1', '小明']], new Map(), true);
    const btn = document.querySelector<HTMLButtonElement>('.mp-peer-row button');
    expect(btn).not.toBeNull();

    internals.renderPeerStats([['g-1', '小明']], new Map([['g-1', 42]]), true);
    expect(document.querySelector<HTMLButtonElement>('.mp-peer-row button')).toBe(btn);
  });

  it('点击「移出 / 禁言」调用 link；访客侧不渲染按钮；离开成员的行被清掉', () => {
    const { internals, link } = makePanel();
    const kick = vitest.spyOn(link, 'kickPeer');
    const mute = vitest.spyOn(link, 'mutePeer');

    internals.renderPeerStats(
      [
        ['g-1', 'A'],
        ['g-2', 'B'],
      ],
      new Map(),
      true,
    );
    // v10：每位成员两个操作按钮（移出 + 禁言），顺序固定
    const buttons = document.querySelectorAll<HTMLButtonElement>('.mp-peer-row button');
    expect(buttons).toHaveLength(4);
    expect(buttons[0].textContent).toBe('移出');
    expect(buttons[1].textContent).toBe('禁言');
    buttons[0].click();
    expect(kick).toHaveBeenCalledWith('g-1');
    buttons[1].click();
    expect(mute).toHaveBeenCalledWith('g-1', true);
    kick.mockRestore();
    mute.mockRestore();

    // 访客视角（canKick=false）不出现按钮
    internals.renderPeerStats([['host', '宿主']], new Map(), false);
    expect(document.querySelector('.mp-peer-row button')).toBeNull();

    // 成员离开：只渲染 g-2 时，g-1 的行应被移除
    internals.renderPeerStats([['g-2', 'B']], new Map(), true);
    expect(document.querySelectorAll('.mp-peer-row')).toHaveLength(1);
  });
});
