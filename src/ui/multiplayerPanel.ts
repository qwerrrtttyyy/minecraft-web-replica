/**
 * 联机面板（v1.6.0-beta.3 M3）。
 *
 * 只做「人工搬运信令」这一步：创建房间 → 复制 base64 文本 → 发给对方；
 * 加入房间 → 粘贴对方文本。没有服务器、没有账号，双方各复制一次即可连通。
 *
 * 面板本身不含协议逻辑，全部委托给 `MultiplayerLink`（可单测）与两个剪贴板动作。
 * 视觉沿用既有 `.plugin-panel` / `.mc-textarea` / `.opt-row` 规范，不新增样式。
 */
import type { LinkStatus, MultiplayerLink } from '../services/replay/linkup';

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export interface MultiplayerPanelOptions {
  readonly link: MultiplayerLink;
  /** 创建房间（宿主） */
  readonly onHost: () => void;
  /** 加入房间（访客），返回投递的信令条数 */
  readonly onJoin: (code: string) => number;
  /** 把文本写进剪贴板（失败时抛错，由面板提示降级方案） */
  readonly onCopy: (text: string) => Promise<void>;
  /** 从剪贴板读文本；不支持时返回 null */
  readonly onPaste: () => Promise<string | null>;
}

export class MultiplayerPanel {
  readonly root: HTMLElement;
  private readonly link: MultiplayerLink;
  private readonly opts: MultiplayerPanelOptions;
  private hostCode!: HTMLTextAreaElement;
  private guestCode!: HTMLTextAreaElement;
  private statusEl!: HTMLElement;
  private logEl!: HTMLElement;
  private timer = 0;

  constructor(opts: MultiplayerPanelOptions) {
    this.opts = opts;
    this.link = opts.link;
    this.root = h('div', 'plugin-panel mp-panel');

    const actions = h('div', 'mp-actions');
    const hostBtn = h('button', 'mc-btn mc-btn-small', '创建房间') as HTMLButtonElement;
    hostBtn.addEventListener('click', () => this.onHostClick());
    const joinBtn = h('button', 'mc-btn mc-btn-small', '加入房间') as HTMLButtonElement;
    joinBtn.addEventListener('click', () => this.onJoinClick());
    const pasteBtn = h('button', 'mc-btn mc-btn-small', '粘贴') as HTMLButtonElement;
    pasteBtn.addEventListener('click', () => void this.onPasteClick());
    actions.append(hostBtn, joinBtn, pasteBtn);
    this.root.appendChild(actions);

    this.root.appendChild(h('div', 'mp-label', '① 把这串发给对方（宿主）'));
    this.hostCode = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
    this.hostCode.readOnly = true;
    this.hostCode.placeholder = '点击「创建房间」后生成';
    const copyBtn = h('button', 'mc-btn mc-btn-small', '复制这串') as HTMLButtonElement;
    copyBtn.addEventListener('click', () => void this.onCopyClick());
    this.root.append(this.hostCode, copyBtn);

    this.root.appendChild(h('div', 'mp-label', '② 粘贴对方发来的内容（访客）'));
    this.guestCode = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
    this.guestCode.placeholder = '把对方那串完整粘贴到这里，再点「加入房间」';
    this.root.appendChild(this.guestCode);

    this.statusEl = h('div', 'cooking-note', '');
    this.logEl = h('div', 'mp-log', '');
    this.root.append(this.statusEl, this.logEl);

    this.root.appendChild(
      h(
        'div',
        'cooking-note',
        '联机是可选模式：不创建房间时，游戏与未安装本功能时完全一致。当前为点对点，仅支持 1 名访客。',
      ),
    );

    // 定时器不常驻：仅在面板可见时跑（避免未开房也每 300ms 刷状态）
    this.refresh();
  }

  /** 面板打开：启动轮询 */
  show(): void {
    if (this.timer !== 0) return;
    this.timer = window.setInterval(() => this.refresh(), 300);
    this.refresh();
  }

  /** 面板关闭：停掉轮询 */
  hide(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  dispose(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  private onHostClick(): void {
    this.opts.onHost();
    this.refresh();
  }

  private onJoinClick(): void {
    const code = this.guestCode.value;
    const n = this.opts.onJoin(code);
    this.refresh();
    if (n === 0) this.flash('没解析到有效信令：请确认粘贴的是对方完整的那一串');
    else this.flash(`已投递 ${n} 条信令，等待通道建立…`);
  }

  private async onCopyClick(): Promise<void> {
    const text = this.link.code();
    try {
      await this.opts.onCopy(text);
      this.flash('已复制，发给对方');
    } catch {
      this.hostCode.select();
      this.flash('剪贴板不可用：请手动全选复制');
    }
  }

  private async onPasteClick(): Promise<void> {
    const text = await this.opts.onPaste();
    if (text === null) {
      this.flash('剪贴板不可读：请直接粘贴到输入框');
      return;
    }
    this.guestCode.value = text;
  }

  private flash(text: string): void {
    this.statusEl.textContent = text;
  }

  private refresh(): void {
    const s = this.link.status();
    this.hostCode.value = this.link.code();
    this.renderStatus(s);
  }

  private renderStatus(s: LinkStatus): void {
    this.statusEl.textContent =
      `${s.roleName} · 信令 ${s.signaling} · 连接 ${s.connection} · 通道 ${s.channel}` +
      (s.role === 'none' ? '' : ` · 进度 #${s.progress}`) +
      // 持续出现通常意味着两端协议版本不一致——摆在状态栏上省得猜
      (s.rejected > 0 ? ` · 丢弃帧 ${s.rejected}` : '');
    this.logEl.textContent = s.logs.join('\n');
  }
}
