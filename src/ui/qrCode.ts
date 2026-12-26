/**
 * 房间二维码（v1.7.1-alpha.1「独乐不如众乐」PR-5）。
 *
 * 生成器**按需动态 import**（`qr-creator`，MIT，gzip ≈ 4.75 KB）：房间码是小众
 * 低频功能，不值得进首屏常驻。库缺失、环境无 canvas 2D、文本超出 QR 容量时，
 * 容器内降级为文字提示——「复制文本房间码」始终是保底路径。
 */

/** QR byte-mode V40-L 容量 2953 字节，留一点余量 */
const MAX_ROOM_CODE_BYTES = 2800;

type QrCreatorClass = typeof import('qr-creator')['default'];

let loader: Promise<QrCreatorClass | null> | null = null;

/** 动态加载生成器（只加载一次；失败结果也缓存，避免每次刷新重试） */
function loadGenerator(): Promise<QrCreatorClass | null> {
  if (!loader) {
    loader = import('qr-creator').then((mod) => mod.default).catch(() => null);
  }
  return loader;
}

/** 当前环境能否真的画（jsdom 等无 2D 实现的环境返回 false） */
function canvasSupported(): boolean {
  try {
    return !!document.createElement('canvas').getContext('2d');
  } catch {
    return false;
  }
}

/**
 * 把房间码画进容器；返回是否成功。
 * 失败时容器内留一行降级提示，不抛异常（面板轮询里调用必须稳）。
 */
export async function renderRoomQr(container: HTMLElement, text: string): Promise<boolean> {
  const fail = (reason: string): boolean => {
    container.textContent = '';
    const note = document.createElement('span');
    note.className = 'cooking-note';
    note.textContent = `二维码不可用（${reason}）：请复制文本房间码`;
    container.appendChild(note);
    return false;
  };

  if (!text) return true; // 还没产生信令：留空即可，不算失败
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_ROOM_CODE_BYTES) return fail('房间码过长');
  if (!canvasSupported()) return fail('此环境无 canvas');
  const QrCreator = await loadGenerator();
  if (!QrCreator) return fail('组件加载失败');
  container.textContent = '';
  try {
    QrCreator.render(
      { text, ecLevel: 'M', size: 200, radius: 0, fill: '#000', background: '#fff', quiet: 2 },
      container,
    );
    return true;
  } catch {
    return fail('绘制失败');
  }
}
