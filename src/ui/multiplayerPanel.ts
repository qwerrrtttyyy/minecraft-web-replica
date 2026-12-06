/**
 * 联机面板（v1.6.0-beta.3 M3；v1.7.1-alpha.1「独乐不如众乐」扩展为多访客房间）。
 *
 * 只做「人工搬运信令」这一步：创建房间 → 复制 base64 文本 → 发给对方；
 * 加入房间 → 粘贴对方文本。没有服务器、没有账号，双方各复制一次即可连通。
 * 多访客下宿主的每位访客各占一条通道、各自一份待发信令（面板按 peer 分槽展示）。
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
  /** 创建房间（宿主）；参数为人数上限 */
  readonly onHost: (capacity: number) => void;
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
  private memberEl!: HTMLElement;
  /** 多访客：每位访客一份待发信令（避免把 A 的 answer 发给了 B） */
  private peerBox!: HTMLElement;
  private peerAreas: { peerId: string; textarea: HTMLTextAreaElement }[] = [];
  private peerKey = '';
  private capacityInput!: HTMLInputElement;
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
    // 人数上限：仅宿主开房时生效，默认与会话层一致（8）
    const capLabel = h('label', 'mp-cap', '人数上限 ') as HTMLLabelElement;
    this.capacityInput = h('input', 'mc-input') as HTMLInputElement;
    this.capacityInput.type = 'number';
    this.capacityInput.min = '1';
    this.capacityInput.max = '32';
    this.capacityInput.step = '1';
    this.capacityInput.value = '8';
    capLabel.appendChild(this.capacityInput);
    actions.appendChild(capLabel);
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
    this.memberEl = h('div', 'cooking-note', '');
    this.peerBox = h('div', 'mp-peers');
    this.root.append(this.statusEl, this.memberEl, this.logEl, this.peerBox);

    this.root.appendChild(
      h(
        'div',
        'cooking-note',
        '联机是可选模式：不创建房间时，游戏与未安装本功能时完全一致。同一网络下把信令发给对方即可加入，人数上限可在创建房间时设定。',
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
    const raw = Number.parseInt(this.capacityInput.value, 10);
    const capacity = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, 32) : 8;
    this.opts.onHost(capacity);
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
    await this.copyText(this.link.code(), this.hostCode);
  }

  /** 复制指定文本；剪贴板不可用时退回手动全选 */
  private async copyText(text: string, fallback: HTMLTextAreaElement): Promise<void> {
    try {
      await this.opts.onCopy(text);
      this.flash('已复制，发给对方');
    } catch {
      fallback.select();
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
    this.renderMembers(s);
    this.renderPeerSlots(s);
  }

  private renderStatus(s: LinkStatus): void {
    this.statusEl.textContent =
      `${s.roleName} · 信令 ${s.signaling} · 连接 ${s.connection} · 通道 ${s.channel}` +
      (s.role === 'none' ? '' : ` · 进度 #${s.progress}`) +
      // 持续出现通常意味着两端协议版本不一致——摆在状态栏上省得猜
      (s.rejected > 0 ? ` · 丢弃帧 ${s.rejected}` : '');
    this.logEl.textContent = s.logs.join('\n');
  }

  /** 房间成员（多访客）：未开房时不显示 */
  private renderMembers(s: LinkStatus): void {
    if (s.role === 'none') {
      this.memberEl.textContent = '';
      return;
    }
    const cap = s.capacity > 0 ? `/${s.capacity}` : '';
    const names = s.members.length > 0 ? s.members.map((m) => m.name).join('、') : '暂无访客';
    this.memberEl.textContent =
      s.role === 'host'
        ? `在线 ${s.members.length}${cap} 人：${names}`
        : `房间里 ${s.members.length}${cap} 人：${names}`;
  }

  /**
   * 多访客下每位访客一份待发信令。只有成员名单变化时才重建 DOM，
   * 其余时候只更新文本框内容（避免 300ms 轮询整块重建）。
   */
  private renderPeerSlots(s: LinkStatus): void {
    if (s.role !== 'host' || s.peers.length <= 1) {
      this.peerBox.textContent = '';
      this.peerAreas = [];
      this.peerKey = '';
      return;
    }
    const key = s.peers.join(',');
    if (key !== this.peerKey) {
      this.peerKey = key;
      this.peerBox.textContent = '';
      this.peerAreas = s.peers.map((peerId) => {
        const row = h('div', 'mp-peer');
        row.appendChild(h('div', 'mp-label', `发给 ${peerId} 的那串`));
        const textarea = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
        textarea.readOnly = true;
        const btn = h('button', 'mc-btn mc-btn-small', '复制这份') as HTMLButtonElement;
        btn.addEventListener('click', () => void this.copyText(this.link.code(peerId), textarea));
        row.append(textarea, btn);
        this.peerBox.appendChild(row);
        return { peerId, textarea };
      });
      this.peerBox.prepend(h('div', 'mp-label', '多位访客：请分别复制各自那串'));
    }
    for (const area of this.peerAreas) area.textarea.value = this.link.code(area.peerId);
  }
}
