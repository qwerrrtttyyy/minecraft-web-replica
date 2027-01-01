/**
 * 联机面板（v1.6.0-beta.3 M3；v1.7.1-alpha.1「独乐不如众乐」多访客房间 +
 * PR-5 局域网开放流程的 Web 仿真）。
 *
 * 形态对齐 Java「对局域网开放」：宿主开房 → 拿房间码（文本 + 二维码）发给同伴；
 * 同伴粘贴加入；此后每收到对方一批回传信令就「投递」回去，双向各一次即可连通。
 * 浏览器没有 UDP 监听 / mDNS 自动发现——底层仍是 WebRTC + 人工信令，文案如实说明。
 *
 * 面板本身不含协议逻辑，全部委托给 `MultiplayerLink`（可单测）与剪贴板动作。
 * 视觉沿用既有 `.plugin-panel` / `.mc-textarea` / `.opt-row` 规范，不新增样式。
 */
import type { LinkStatus, MultiplayerLink } from '../services/replay/linkup';
import { roomShortCode } from '../services/replay/roomCode';
import { renderRoomQr } from './qrCode';

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export interface MultiplayerPanelOptions {
  readonly link: MultiplayerLink;
  /** 对局域网开放（宿主）；参数为人数上限 */
  readonly onHost: (capacity: number) => void;
  /** 加入房间（访客，未连接时）；返回投递的信令条数 */
  readonly onJoin: (code: string) => number;
  /**
   * 投递对方回传的这串（已连接时）：宿主按 peer 标签路由，访客投给房主。
   * 装配层负责在未连接时退回加入语义。
   */
  readonly onDeliver: (code: string) => number;
  /** 把文本写进剪贴板（失败时抛错，由面板提示降级方案） */
  readonly onCopy: (text: string) => Promise<void>;
  /** 从剪贴板读文本；不支持时返回 null */
  readonly onPaste: () => Promise<string | null>;
  /** v10：访客断线后重新发起续传（重新举手并产出待搬运信令） */
  readonly onReconnect?: () => void;
}

export class MultiplayerPanel {
  readonly root: HTMLElement;
  private readonly link: MultiplayerLink;
  private readonly opts: MultiplayerPanelOptions;
  private hostCode!: HTMLTextAreaElement;
  private guestCode!: HTMLTextAreaElement;
  private returnCode!: HTMLTextAreaElement;
  private returnLabel!: HTMLElement;
  private deliverBtn!: HTMLButtonElement;
  private statusEl!: HTMLElement;
  private logEl!: HTMLElement;
  private memberEl!: HTMLElement;
  /** 成员状态行（生命 / 饥饿 / 护甲 / RTT），随 PLAYER_STATE 刷新 */
  private statsEl!: HTMLElement;
  /** 复用的行节点：避免每 300ms 重建导致「移出 / 禁言」按钮被吞点击 */
  private readonly peerRows = new Map<
    string,
    { row: HTMLElement; label: HTMLElement; btn: HTMLButtonElement | null; muteBtn: HTMLButtonElement | null }
  >();
  private shortCodeEl!: HTMLElement;
  private qrBox!: HTMLElement;
  /** 多访客：每位访客一份待发信令（避免把 A 的 answer 发给了 B） */
  private peerBox!: HTMLElement;
  private peerAreas: { peerId: string; textarea: HTMLTextAreaElement }[] = [];
  private peerKey = '';
  /** 上次画出二维码的房间码载荷；不变不重绘（300ms 轮询下省掉重复绘制） */
  private lastQrPayload = '';
  private capacityInput!: HTMLInputElement;
  /** v10：房间聊天 UI 与重连按钮 */
  private chatLogEl!: HTMLElement;
  private chatInput!: HTMLInputElement;
  private lastChatSig = '';
  private reconnectBtn!: HTMLButtonElement;
  private timer = 0;

  constructor(opts: MultiplayerPanelOptions) {
    this.opts = opts;
    this.link = opts.link;
    this.root = h('div', 'plugin-panel mp-panel');

    const actions = h('div', 'mp-actions');
    const hostBtn = h('button', 'mc-btn mc-btn-small', '对局域网开放') as HTMLButtonElement;
    hostBtn.addEventListener('click', () => this.onHostClick());
    const joinBtn = h('button', 'mc-btn mc-btn-small', '加入房间') as HTMLButtonElement;
    joinBtn.addEventListener('click', () => this.onJoinClick());
    const pasteBtn = h('button', 'mc-btn mc-btn-small', '粘贴') as HTMLButtonElement;
    pasteBtn.addEventListener('click', () => void this.onPasteClick());
    this.reconnectBtn = h('button', 'mc-btn mc-btn-small', '重新连接') as HTMLButtonElement;
    this.reconnectBtn.disabled = true;
    this.reconnectBtn.addEventListener('click', () => this.onReconnectClick());
    actions.append(hostBtn, joinBtn, pasteBtn, this.reconnectBtn);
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

    this.shortCodeEl = h('div', 'cooking-note', '');
    this.root.appendChild(this.shortCodeEl);

    this.root.appendChild(h('div', 'mp-label', '① 把这串发给同伴（或让他们扫二维码）'));
    this.hostCode = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
    this.hostCode.readOnly = true;
    this.hostCode.placeholder = '点击「对局域网开放」后生成';
    const copyBtn = h('button', 'mc-btn mc-btn-small', '复制这串') as HTMLButtonElement;
    copyBtn.addEventListener('click', () => void this.onCopyClick());
    this.root.append(this.hostCode, copyBtn);
    this.qrBox = h('div', 'mp-qr');
    this.root.appendChild(this.qrBox);

    this.root.appendChild(h('div', 'mp-label', '② 粘贴对方发来的房间码'));
    this.guestCode = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
    this.guestCode.placeholder = '对方那串完整粘贴到这里（扫码得到的那串也行），再点「加入房间」';
    this.root.appendChild(this.guestCode);

    this.returnLabel = h('div', 'mp-label', '③ 同伴回传的这串（粘进来投递）');
    this.root.appendChild(this.returnLabel);
    this.returnCode = h('textarea', 'mc-textarea mp-code') as HTMLTextAreaElement;
    this.returnCode.placeholder = '每收到对方一批新信令就粘到这里，点「投递」';
    const pasteReturnBtn = h('button', 'mc-btn mc-btn-small', '粘贴') as HTMLButtonElement;
    pasteReturnBtn.addEventListener('click', () => void this.onPasteReturnClick());
    this.deliverBtn = h('button', 'mc-btn mc-btn-small', '投递') as HTMLButtonElement;
    this.deliverBtn.disabled = true;
    this.deliverBtn.addEventListener('click', () => this.onDeliverClick());
    this.root.append(this.returnCode, pasteReturnBtn, this.deliverBtn);

    this.statusEl = h('div', 'cooking-note', '');
    this.logEl = h('div', 'mp-log', '');
    this.memberEl = h('div', 'cooking-note', '');
    this.statsEl = h('div', 'mp-peer-stats', '');
    this.statsEl.style.cssText = 'display:flex;flex-direction:column;gap:2px;font-size:11px';
    this.peerBox = h('div', 'mp-peers');
    this.root.append(this.statusEl, this.memberEl, this.statsEl);
    // v10：房间聊天（宿主与访客通用；未开房时禁用输入）
    this.root.appendChild(h('div', 'mp-label', '房间聊天'));
    this.chatLogEl = h('div', 'mp-log mp-chat-log', '');
    this.chatInput = h('input', 'mc-input mp-chat-input') as HTMLInputElement;
    this.chatInput.placeholder = '说点什么…（回车发送）';
    this.chatInput.maxLength = 200;
    this.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.onChatSend();
      }
    });
    const chatSendBtn = h('button', 'mc-btn mc-btn-small', '发送') as HTMLButtonElement;
    chatSendBtn.addEventListener('click', () => this.onChatSend());
    const chatRow = h('div', 'mp-chat-row');
    chatRow.append(this.chatInput, chatSendBtn);
    this.root.append(this.chatLogEl, chatRow, this.logEl, this.peerBox);

    this.root.appendChild(
      h(
        'div',
        'cooking-note',
        '同一网络下：点「对局域网开放」当宿主，或粘贴对方的房间码「加入房间」，之后各自把对方回传的这串「投递」回来。浏览器没有 Java 那种局域网自动发现，需要手工搬运一次信令（可扫码），详见联机面板说明。',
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
    for (const entry of this.peerRows.values()) entry.row.remove();
    this.peerRows.clear();
  }

  private onHostClick(): void {
    const raw = Number.parseInt(this.capacityInput.value, 10);
    const capacity = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, 32) : 8;
    this.opts.onHost(capacity);
    this.refresh();
  }

  private onJoinClick(): void {
    const n = this.opts.onJoin(this.guestCode.value);
    this.refresh();
    if (n === 0) this.flash('没解析到有效信令：请确认粘贴的是对方完整的那一串');
    else this.flash(`已投递 ${n} 条信令，等待通道建立…`);
  }

  private onDeliverClick(): void {
    const n = this.opts.onDeliver(this.returnCode.value);
    this.refresh();
    if (n === 0) this.flash('没解析到有效信令：请确认粘贴的是对方完整的那一串');
    else this.flash(`已投递 ${n} 条信令`);
  }

  /** v10：访客重新发起续传；宿主侧按钮禁用 */
  private onReconnectClick(): void {
    this.opts.onReconnect?.();
    this.refresh();
    this.flash('已生成重连信令：把 ① 这串发给宿主，再把宿主新回传的粘到 ③ 投递');
  }

  /** v10：发送聊天输入框内容 */
  private onChatSend(): void {
    if (this.link.sendChat(this.chatInput.value)) {
      this.chatInput.value = '';
    }
    this.refresh();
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
    await this.fillFromClipboard(this.guestCode, '对方那串');
  }

  private async onPasteReturnClick(): Promise<void> {
    await this.fillFromClipboard(this.returnCode, '回传的这串');
  }

  private async fillFromClipboard(target: HTMLTextAreaElement, what: string): Promise<void> {
    const text = await this.opts.onPaste();
    if (text === null) {
      this.flash(`剪贴板不可读：请直接粘贴到输入框（${what}）`);
      return;
    }
    target.value = text;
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
    this.renderRoomHeader(s);
    this.renderReturn(s);
    this.renderChat(s);
    void this.renderQr(s);
  }

  /** v10：聊天史只在变化时重绘（避免 300ms 轮询重建 DOM / 丢输入焦点） */
  private renderChat(s: LinkStatus): void {
    const active = s.role !== 'none';
    const muted = active && s.selfMuted;
    this.chatInput.disabled = !active || muted;
    this.chatInput.placeholder = muted ? '你已被房主禁言' : '说点什么…（回车发送）';
    const log = this.link.getChatLog();
    // 热路径优化：只比较「条数 + 末条 mid/文本」判断是否有新消息，避免每 300ms 拼接整份聊天史
    const last = log[log.length - 1];
    const sig = `${log.length}|${last?.mid ?? ''}|${last?.text ?? ''}`;
    if (sig === this.lastChatSig) return;
    this.lastChatSig = sig;
    this.chatLogEl.textContent = log.map((m) => `${m.name}：${m.text}`).join('\n');
    this.chatLogEl.scrollTop = this.chatLogEl.scrollHeight;
  }

  private renderStatus(s: LinkStatus): void {
    // 出站带宽与慢 peer 直接摆出来：排查「卡顿 / 掉线」时不用再翻控制台
    const ob = s.outbound;
    const dropsTotal = ob ? ob.drops.resync + ob.drops.position + ob.drops.entity : 0;
    const outboundText = ob
      ? ` · 出站 ${(ob.sentBytes / 1024).toFixed(1)}KiB` + (dropsTotal > 0 ? `（超预算丢 ${dropsTotal}）` : '')
      : '';
    const slowText = s.slowPeers.length > 0 ? ` · 慢连接 ${s.slowPeers.join('、')}` : '';
    const reconnText = s.reconnecting.length > 0 ? ` · 重连中 ${s.reconnecting.length}` : '';
    const muteText = s.selfMuted ? ' · 已禁言' : '';
    this.statusEl.textContent =
      `${s.roleName} · 信令 ${s.signaling} · 连接 ${s.connection} · 通道 ${s.channel}` +
      (s.role === 'none' ? '' : ` · 进度 #${s.progress}${outboundText}${slowText}${reconnText}${muteText}`) +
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
    // v7：带上每人的 RTT（毫秒）；未测到的不显示，避免 0ms 误导
    const pings = this.link.getPings();
    const names =
      s.members.length > 0
        ? s.members
            .map((m) => {
              const rtt = pings.get(m.id);
              const base = m.connected === false ? `${m.name}（重连中）` : m.name;
              const label = m.muted ? `${base}（已禁言）` : base;
              return rtt === undefined ? label : `${label} ${Math.round(rtt)}ms`;
            })
            .join('、')
        : '暂无访客';
    if (s.role === 'guest') {
      // 访客侧的成员表只有宿主：单独显示宿主的 RTT，避免「房间里 0 人」的误导
      const hostRtt = pings.get('host');
      this.memberEl.textContent = hostRtt === undefined ? '' : `宿主 ${Math.round(hostRtt)}ms`;
      this.renderPeerStats([['host', '宿主']], pings, false);
      return;
    }
    this.memberEl.textContent = `在线 ${s.members.length}${cap} 人：${names}`;
    this.renderPeerStats(
      s.members.map((m) => {
        const base = m.connected === false ? `${m.name}（重连中）` : m.name;
        return [m.id, m.muted ? `${base}（已禁言）` : base] as const;
      }),
      pings,
      true,
    );
  }

  /**
   * 每人一行：名字 + 三围 + RTT；房主额外给「移出」按钮（v9 权限只在宿主侧出现）。
   * 行节点与按钮跨刷新复用，只更新文本——否则 300ms 一重建会吞掉按下瞬间的点击。
   */
  private renderPeerStats(
    ids: readonly (readonly [string, string])[],
    pings: ReadonlyMap<string, number>,
    canKick: boolean,
  ): void {
    const states = this.link.getPlayerStates();
    const mutedIds = new Set(
      this.link
        .status()
        .members.filter((m) => m.muted)
        .map((m) => m.id),
    );
    const wanted = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const [id, name] of ids) {
      wanted.add(id);
      let entry = this.peerRows.get(id);
      if (!entry) {
        const row = document.createElement('div');
        row.className = 'mp-peer-row';
        const label = document.createElement('span');
        row.append(label);
        entry = { row, label, btn: null, muteBtn: null };
        this.peerRows.set(id, entry);
      }
      const st = states.get(id);
      const rtt = pings.get(id);
      const vital = st ? ` ❤${st.hp}/20 🍗${st.food}/20 🛡${st.armor}/20` : '';
      const ping = rtt === undefined ? '' : ` · ${Math.round(rtt)}ms`;
      entry.label.textContent = `${name}${vital}${ping}`;
      if (canKick && !entry.btn) {
        const btn = document.createElement('button');
        btn.className = 'mp-btn';
        btn.textContent = '移出';
        btn.onclick = () => this.link.kickPeer(id);
        entry.row.append(btn);
        entry.btn = btn;
      } else if (!canKick && entry.btn) {
        entry.btn.remove();
        entry.btn = null;
      }
      if (canKick && !entry.muteBtn) {
        const muteBtn = document.createElement('button');
        muteBtn.className = 'mp-btn';
        muteBtn.onclick = () => this.link.mutePeer(id, !this.link.isPeerMuted(id));
        entry.row.append(muteBtn);
        entry.muteBtn = muteBtn;
      } else if (!canKick && entry.muteBtn) {
        entry.muteBtn.remove();
        entry.muteBtn = null;
      }
      if (entry.muteBtn) entry.muteBtn.textContent = mutedIds.has(id) ? '解除' : '禁言';
      ordered.push(entry.row);
    }
    // 已离开的成员：清掉行节点，避免残留
    for (const [id, entry] of [...this.peerRows]) {
      if (wanted.has(id)) continue;
      entry.row.remove();
      this.peerRows.delete(id);
    }
    this.statsEl.replaceChildren(...ordered);
  }

  /** 宿主：房间短码（口头核对用）。访客：留空 */
  private renderRoomHeader(s: LinkStatus): void {
    if (s.role !== 'host') {
      this.shortCodeEl.textContent = '';
      return;
    }
    const code = this.link.code();
    this.shortCodeEl.textContent = code
      ? `房间短码 ${roomShortCode(code)}（口头核对用，不参与连接）`
      : '房间已开放：等你把房间码发给第一位同伴';
  }

  /** 回传区：只有已连接（任一角色）才可投递 */
  private renderReturn(s: LinkStatus): void {
    const active = s.role !== 'none';
    this.deliverBtn.disabled = !active;
    this.reconnectBtn.disabled = s.role !== 'guest';
    this.returnLabel.textContent =
      s.role === 'guest' ? '③ 把宿主的后续信令粘进来投回去' : '③ 同伴回传的这串（粘进来投递）';
  }

  /**
   * 宿主二维码：房间码是累积串，握手期间会持续变长，只在载荷变化时重绘。
   * 画不了（无 canvas / 超长 / 库加载失败）时容器内留文字降级。
   */
  private renderQr(s: LinkStatus): Promise<boolean> {
    if (s.role !== 'host') {
      if (this.lastQrPayload !== '') {
        this.lastQrPayload = '';
        this.qrBox.textContent = '';
      }
      return Promise.resolve(true);
    }
    const payload = this.link.code();
    if (payload === '' || payload === this.lastQrPayload) return Promise.resolve(true);
    this.lastQrPayload = payload;
    return renderRoomQr(this.qrBox, payload);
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
