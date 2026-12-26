// @vitest-environment jsdom
/**
 * PR-5 房间码与面板用例：短码派生（纯逻辑）、局域网开放流程的面板形态、
 * 二维码封装在无 canvas / 超长输入下的降级。面板只接回调与 link 状态，
 * 协议往返仍由既有联机套件覆盖。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BlockId } from '../src/core/types';
import { type LinkWorld, MultiplayerLink, type TransportFactory } from '../src/services/replay/linkup';
import { ROOM_CODE_LENGTH, roomShortCode } from '../src/services/replay/roomCode';
import { encodeSignals, type ManualSignaling, type SignalMessage } from '../src/services/replay/rtcTransport';
import type { MessageHandler, NetTransport } from '../src/services/replay/transport';
import { MultiplayerPanel } from '../src/ui/multiplayerPanel';
import { renderRoomQr } from '../src/ui/qrCode';

// jsdom 未装 node-canvas：全文件统一把 getContext 置空，避开它的 not-implemented
// 虚拟控制台报错，也让二维码用例稳定走「无 canvas」降级路径。
beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

/** 收信的假传输：不做任何投递，只保证装配能建起来 */
class FakeTransport implements NetTransport {
  readonly selfId = 'host';
  handler: MessageHandler | null = null;
  closed = false;

  constructor(readonly signaling: ManualSignaling | undefined) {}

  send(_data: Uint8Array): void {}
  sendTo(_peerId: string, _data: Uint8Array): void {}
  onMessage(handler: MessageHandler): void {
    this.handler = handler;
  }
  close(): void {
    this.closed = true;
  }
}

const stubWorld = (): LinkWorld => ({
  applyRemoteEdit: (_k: string, _id: BlockId): boolean => true,
});

const flush = async (rounds = 3): Promise<void> => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const HEX_RE = /^[0-9a-f]+$/;

describe('房间短码', () => {
  const sample = encodeSignals([
    { description: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' } as RTCSessionDescriptionInit },
  ]);

  it('空输入产出空串；非空产出定长十六进制', () => {
    expect(roomShortCode('')).toBe('');
    const code = roomShortCode(sample);
    expect(code).toHaveLength(ROOM_CODE_LENGTH);
    expect(HEX_RE.test(code)).toBe(true);
  });

  it('确定性：同输入同结果，且锁定当前指纹防漂移', () => {
    expect(roomShortCode(sample)).toBe(roomShortCode(sample));
    // FNV-1a 已知值（实现细节锚定，换算法时必须同步更新）
    expect(roomShortCode('abc')).toBe('1a47e9');
  });

  it('不同输入指纹不同（用于口头核对才有意义）', () => {
    const other = encodeSignals([{ description: { type: 'answer', sdp: 'v=0\r\n' } as RTCSessionDescriptionInit }]);
    expect(roomShortCode(sample)).not.toBe(roomShortCode(other));
  });
});

describe('局域网开放面板（jsdom）', () => {
  const disposers: (() => void)[] = [];
  afterEach(() => {
    for (const d of disposers.splice(0)) d();
    document.body.textContent = '';
  });

  interface Harness {
    readonly link: MultiplayerLink;
    readonly panel: MultiplayerPanel;
    readonly signaling: ManualSignaling;
    hosted: number;
    joined: string;
    delivered: string;
  }

  const make = (
    mutate?: (h: { signaling: ManualSignaling | undefined; push: (m: SignalMessage) => void }) => void,
  ): Harness => {
    let signaling: ManualSignaling | undefined;
    const factory: TransportFactory = (_self, _polite, _peer, sig) => {
      signaling = sig;
      return new FakeTransport(sig);
    };
    const link = new MultiplayerLink({
      transportFactory: factory,
      pumpIntervalMs: 0,
      positionIntervalMs: 0,
    });
    const h: Harness = {
      link,
      panel: null as unknown as MultiplayerPanel,
      get signaling() {
        return signaling as ManualSignaling;
      },
      hosted: 0,
      joined: '',
      delivered: '',
    };
    const panel = new MultiplayerPanel({
      link,
      onHost: (capacity) => {
        h.hosted = capacity;
        link.hostRoom(stubWorld(), { capacity });
      },
      onJoin: (code) => {
        h.joined = code;
        return code ? 1 : 0;
      },
      onDeliver: (code) => {
        h.delivered = code;
        return code ? 1 : 0;
      },
      onCopy: async () => {},
      onPaste: async () => null,
    });
    h.panel = panel;
    mutate?.({ signaling, push: (m) => signaling?.produce(m) });
    disposers.push(() => {
      panel.dispose();
      link.dispose();
    });
    return h;
  };

  const buttons = (root: HTMLElement, text: string): HTMLButtonElement[] =>
    [...root.querySelectorAll('button')].filter((b) => b.textContent === text) as HTMLButtonElement[];

  it('按钮文案与初始状态：未连接时投递禁用、无短码、有二维码容器', () => {
    const h = make();
    document.body.appendChild(h.panel.root);
    expect(buttons(h.panel.root, '对局域网开放')).toHaveLength(1);
    expect(buttons(h.panel.root, '加入房间')).toHaveLength(1);
    const notes = [...h.panel.root.querySelectorAll('.cooking-note')].map((el) => el.textContent ?? '');
    expect(notes.some((t) => t.includes('浏览器没有 Java 那种局域网自动发现'))).toBe(true);
    expect(buttons(h.panel.root, '投递')[0].disabled).toBe(true);
    expect(h.panel.root.querySelector('.mp-qr')).not.toBeNull();
    expect(h.hosted).toBe(0);
  });

  it('点「对局域网开放」→ 回调拿到人数上限；出码后短码可见、投递可用、二维码降级不崩', async () => {
    const h = make(({ signaling, push }) => {
      push({ description: { type: 'offer', sdp: 'v=0\r\n' } as RTCSessionDescriptionInit });
      void signaling;
    });
    document.body.appendChild(h.panel.root);

    buttons(h.panel.root, '对局域网开放')[0].click();
    expect(h.hosted).toBe(8);
    // 面板 refresh 已随点击执行：host 角色、投递按钮解锁
    const notes = [...h.panel.root.querySelectorAll('.cooking-note')].map((el) => el.textContent ?? '');
    expect(notes.some((t) => t.includes('房间短码') && HEX_RE.test(t.match(/[0-9a-f]{6}/)?.[0] ?? ''))).toBe(true);
    expect(buttons(h.panel.root, '投递')[0].disabled).toBe(false);

    // 信令变化 → 轮询刷新画出（jsdom 无 canvas → 容器内文字降级）
    await flush();
    const qr = h.panel.root.querySelector('.mp-qr');
    expect(qr?.textContent ?? '').toContain('二维码不可用');

    // 回传区投递：点了就把输入框内容交给 onDeliver
    const returnBox = [...h.panel.root.querySelectorAll('textarea')].find((t) =>
      (t as HTMLTextAreaElement).placeholder?.includes('新信令'),
    ) as HTMLTextAreaElement | undefined;
    expect(returnBox).toBeDefined();
    returnBox!.value = 'peer-echo';
    buttons(h.panel.root, '投递')[0].click();
    expect(h.delivered).toBe('peer-echo');
  });

  it('点「加入房间」→ 把②输入框内容交给 onJoin（访客路径）', () => {
    const h = make();
    document.body.appendChild(h.panel.root);
    const guestBox = [...h.panel.root.querySelectorAll('textarea')].find((t) =>
      (t as HTMLTextAreaElement).placeholder?.includes('完整粘贴'),
    ) as HTMLTextAreaElement | undefined;
    expect(guestBox).toBeDefined();
    guestBox!.value = 'room-code-from-peer';
    buttons(h.panel.root, '加入房间')[0].click();
    expect(h.joined).toBe('room-code-from-peer');
  });
});

describe('二维码封装降级（jsdom 无 canvas 2D）', () => {
  it('空载荷不算失败；超长文本与无 canvas 都留文字提示、不抛异常', async () => {
    const empty = document.createElement('div');
    expect(await renderRoomQr(empty, '')).toBe(true);
    expect(empty.textContent).toBe('');

    const long = 'A'.repeat(2900);
    const box1 = document.createElement('div');
    expect(await renderRoomQr(box1, long)).toBe(false);
    expect(box1.textContent).toContain('二维码不可用');

    const box2 = document.createElement('div');
    expect(await renderRoomQr(box2, 'a'.repeat(64))).toBe(false);
    expect(box2.textContent).toContain('无 canvas');
  });
});
