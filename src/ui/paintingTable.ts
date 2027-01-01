import {
  clearPixels,
  clonePixels,
  floodFill,
  PAINTING_PALETTE,
  PAINTING_SIZE,
  paintLine,
  paintPixel,
} from '../world/paintings';
import { toggleLayer } from './transitions';

/**
 * 绘画台面板：16×16 像素画板 + 16 色调色板 + 铅笔 / 填充 / 橡皮 / 清空 / 撤销 / 重做 / 网格。
 *
 * 性能口径：
 * - 画板是一张 16×16 的 canvas，CSS 放大并 `image-rendering: pixelated`，不按屏幕分辨率重绘；
 * - 指针事件只改 256 字节的工作缓冲并标记脏矩形，真正写 canvas 合并到下一帧 rAF
 *   （`putImageData` 的脏矩形形式只上传被改动的那一块）；
 * - 撤销 / 重做用整幅快照（256 字节 / 步，上限 64 步），不做逐像素日志。
 */

const h = (tag: string, cls?: string, text?: string): HTMLElement => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

const hex6 = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;

/** 撤销栈上限：16×16 的画 64 步足够，超过就丢最旧的 */
const HISTORY_LIMIT = 64;

export interface PaintingTableHost {
  /** 把工作缓冲写回画仓库；返回是否成功（失败时面板保持打开，避免丢画） */
  commit(id: number, pixels: Uint8Array): boolean;
  /** 用户关闭界面（已完成提交或主动放弃） */
  onClose(): void;
}

type Tool = 'pencil' | 'fill' | 'eraser';

const PANEL_CSS = `
.pt-panel{display:flex;flex-direction:column;gap:12px;max-width:min(92vw,720px);max-height:92vh;overflow:auto}
.pt-body{display:flex;gap:14px;flex-wrap:wrap;justify-content:center}
.pt-canvas-wrap{position:relative;line-height:0;border:3px solid #6b4426;box-shadow:0 0 0 2px #1a1a1a;background:#efe9da}
.pt-canvas{width:min(64vw,352px);height:min(64vw,352px);image-rendering:pixelated;touch-action:none;cursor:crosshair;display:block}
.pt-grid{position:absolute;inset:0;pointer-events:none;background-image:linear-gradient(rgba(0,0,0,.18) 1px,transparent 1px),linear-gradient(90deg,rgba(0,0,0,.18) 1px,transparent 1px);background-size:calc(100% / 16) calc(100% / 16)}
.pt-side{display:flex;flex-direction:column;gap:10px;min-width:168px}
.pt-palette{display:grid;grid-template-columns:repeat(4,34px);gap:5px}
.pt-swatch{width:34px;height:34px;border:2px solid #1a1a1a;cursor:pointer;padding:0}
.pt-swatch.selected{border-color:#fff;box-shadow:0 0 0 2px #f2d04b}
.pt-swatch.eraser{background-color:#efe9da;background-image:linear-gradient(45deg,#b9b3a4 25%,transparent 25%,transparent 75%,#b9b3a4 75%),linear-gradient(45deg,#b9b3a4 25%,transparent 25%,transparent 75%,#b9b3a4 75%);background-size:10px 10px;background-position:0 0,5px 5px}
.pt-tools{display:grid;grid-template-columns:repeat(2,1fr);gap:5px}
.pt-tool.on{background:linear-gradient(#6a8a3a,#55722e);color:#fff}
.pt-foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.pt-note{font-size:12px;color:#b9b9b9;text-align:center}
`;

export class PaintingTablePanel {
  readonly root: HTMLElement;
  /** 逻辑开合状态：与 DOM 显隐解耦（退场动画期间元素仍在屏幕上，但业务上已经关了） */
  private openFlag = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly gridEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly swatches: HTMLButtonElement[] = [];
  private readonly toolBtns = new Map<Tool, HTMLButtonElement>();
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;

  private paintingId = 0;
  /** 工作缓冲：提交前不碰仓库里的像素 */
  private work: Uint8Array = new Uint8Array(PAINTING_SIZE * PAINTING_SIZE);
  /** 打开时的原始像素：用于「放弃修改」 */
  private original: Uint8Array = new Uint8Array(PAINTING_SIZE * PAINTING_SIZE);
  private undoStack: Uint8Array[] = [];
  private redoStack: Uint8Array[] = [];
  private tool: Tool = 'pencil';
  private color = 1;
  private drawing = false;
  private lastX = 0;
  private lastY = 0;
  /** 脏矩形（闭区间）：下一帧 rAF 只重传这一块 */
  private dirty = false;
  private dirtyX0 = PAINTING_SIZE;
  private dirtyY0 = PAINTING_SIZE;
  private dirtyX1 = -1;
  private dirtyY1 = -1;
  private raf = 0;

  constructor(private readonly host: PaintingTableHost) {
    if (!document.getElementById('painting-table-css')) {
      const style = document.createElement('style');
      style.id = 'painting-table-css';
      style.textContent = PANEL_CSS;
      document.head.appendChild(style);
    }
    this.root = h('div', 'overlay crafting-overlay');
    const panel = h('div', 'mc-panel pt-panel');

    const head = h('div', 'crafting-head');
    this.titleEl = h('div', 'panel-title', '绘画台');
    const close = h('button', 'mc-btn-small crafting-close', '✕') as HTMLButtonElement;
    close.addEventListener('pointerdown', (e) => e.stopPropagation());
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      this.finish();
    });
    head.append(this.titleEl, close);
    panel.appendChild(head);

    const body = h('div', 'pt-body');
    const wrap = h('div', 'pt-canvas-wrap');
    this.canvas = document.createElement('canvas');
    this.canvas.width = PAINTING_SIZE;
    this.canvas.height = PAINTING_SIZE;
    this.canvas.className = 'pt-canvas';
    this.ctx = this.canvas.getContext('2d')!;
    this.image = this.ctx.createImageData(PAINTING_SIZE, PAINTING_SIZE);
    this.gridEl = h('div', 'pt-grid');
    wrap.append(this.canvas, this.gridEl);
    body.appendChild(wrap);

    const side = h('div', 'pt-side');
    side.appendChild(h('div', 'crafting-bag-title', '调色板'));
    const palette = h('div', 'pt-palette');
    for (let i = 0; i < PAINTING_PALETTE.length; i++) {
      const b = h('button', i === 0 ? 'pt-swatch eraser' : 'pt-swatch') as HTMLButtonElement;
      b.title = i === 0 ? '透明（橡皮）' : `颜料 ${i}`;
      if (i > 0) b.style.backgroundColor = hex6(PAINTING_PALETTE[i]);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.color = i;
        // 选颜料时自动切回铅笔；选透明等于橡皮
        this.setTool(i === 0 ? 'eraser' : this.tool === 'eraser' ? 'pencil' : this.tool);
        this.refreshSelection();
      });
      this.swatches.push(b);
      palette.appendChild(b);
    }
    side.appendChild(palette);

    side.appendChild(h('div', 'crafting-bag-title', '工具'));
    const tools = h('div', 'pt-tools');
    const addTool = (tool: Tool, label: string) => {
      const b = h('button', 'mc-btn-small pt-tool', label) as HTMLButtonElement;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setTool(tool);
        this.refreshSelection();
      });
      this.toolBtns.set(tool, b);
      tools.appendChild(b);
    };
    addTool('pencil', '铅笔');
    addTool('fill', '填充');
    addTool('eraser', '橡皮');
    const clearBtn = h('button', 'mc-btn-small', '清空') as HTMLButtonElement;
    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const before = clonePixels(this.work);
      if (clearPixels(this.work)) {
        this.pushHistory(before);
        this.markDirty(0, 0, PAINTING_SIZE - 1, PAINTING_SIZE - 1);
      }
    });
    tools.appendChild(clearBtn);
    this.undoBtn = h('button', 'mc-btn-small', '撤销') as HTMLButtonElement;
    this.undoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.undo();
    });
    this.redoBtn = h('button', 'mc-btn-small', '重做') as HTMLButtonElement;
    this.redoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.redo();
    });
    tools.append(this.undoBtn, this.redoBtn);
    const gridBtn = h('button', 'mc-btn-small', '网格') as HTMLButtonElement;
    gridBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.gridEl.style.display = this.gridEl.style.display === 'none' ? '' : 'none';
    });
    tools.appendChild(gridBtn);
    side.appendChild(tools);

    const foot = h('div', 'pt-foot');
    const discard = h('button', 'mc-btn-small', '放弃修改') as HTMLButtonElement;
    discard.addEventListener('click', (e) => {
      e.stopPropagation();
      this.discard();
    });
    const done = h('button', 'mc-btn-small', '完成') as HTMLButtonElement;
    done.addEventListener('click', (e) => {
      e.stopPropagation();
      this.finish();
    });
    foot.append(discard, done);
    side.appendChild(foot);
    body.appendChild(side);
    panel.appendChild(body);
    panel.appendChild(h('div', 'pt-note', '拖动绘制 · 右键 / 橡皮擦除 · 关闭时自动保存'));

    this.root.appendChild(panel);
    this.root.style.display = 'none';
    this.bindPointer();
    this.refreshSelection();
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  /** 打开面板并载入指定画的像素（面板内部复制一份工作缓冲，提交前不写仓库） */
  show(id: number, pixels: Uint8Array, label: string) {
    this.paintingId = id;
    this.work = clonePixels(pixels);
    this.original = clonePixels(pixels);
    this.undoStack = [];
    this.redoStack = [];
    this.drawing = false;
    this.titleEl.textContent = `绘画台 · ${label}`;
    this.openFlag = true;
    toggleLayer(this.root, true);
    this.markDirty(0, 0, PAINTING_SIZE - 1, PAINTING_SIZE - 1);
    this.flush();
    this.refreshSelection();
  }

  hide() {
    this.openFlag = false;
    toggleLayer(this.root, false);
    this.drawing = false;
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private setTool(tool: Tool) {
    this.tool = tool;
  }

  private refreshSelection() {
    const active = this.tool === 'eraser' ? 0 : this.color;
    this.swatches.forEach((b, i) => {
      b.classList.toggle('selected', i === active);
    });
    for (const [tool, b] of this.toolBtns) b.classList.toggle('on', tool === this.tool);
    this.undoBtn.disabled = this.undoStack.length === 0;
    this.redoBtn.disabled = this.redoStack.length === 0;
  }

  // ---------- 绘制 ----------

  private markDirty(x0: number, y0: number, x1: number, y1: number) {
    if (x0 < this.dirtyX0) this.dirtyX0 = x0;
    if (y0 < this.dirtyY0) this.dirtyY0 = y0;
    if (x1 > this.dirtyX1) this.dirtyX1 = x1;
    if (y1 > this.dirtyY1) this.dirtyY1 = y1;
    this.dirty = true;
    if (!this.raf) {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.flush();
      });
    }
  }

  /** 把工作缓冲写进 ImageData，并只上传脏矩形那一块 */
  private flush() {
    if (!this.dirty) return;
    const data = this.image.data;
    for (let i = 0; i < this.work.length; i++) {
      const hex = PAINTING_PALETTE[this.work[i]] ?? 0;
      const o = i * 4;
      data[o] = (hex >> 16) & 255;
      data[o + 1] = (hex >> 8) & 255;
      data[o + 2] = hex & 255;
      data[o + 3] = this.work[i] === 0 ? 0 : 255;
    }
    const w = this.dirtyX1 - this.dirtyX0 + 1;
    const hgt = this.dirtyY1 - this.dirtyY0 + 1;
    // 脏矩形形式：只把被改动的那一小块交给合成器
    this.ctx.putImageData(this.image, 0, 0, this.dirtyX0, this.dirtyY0, w, hgt);
    this.dirty = false;
    this.dirtyX0 = PAINTING_SIZE;
    this.dirtyY0 = PAINTING_SIZE;
    this.dirtyX1 = -1;
    this.dirtyY1 = -1;
  }

  private cellOf(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * PAINTING_SIZE);
    const y = Math.floor(((e.clientY - r.top) / r.height) * PAINTING_SIZE);
    return [Math.max(0, Math.min(PAINTING_SIZE - 1, x)), Math.max(0, Math.min(PAINTING_SIZE - 1, y))];
  }

  private bindPointer() {
    const el = this.canvas;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const [x, y] = this.cellOf(e);
      // 右键 = 临时橡皮
      const erasing = e.button === 2;
      const color = erasing ? 0 : this.tool === 'eraser' ? 0 : this.color;
      this.drawing = true;
      this.lastX = x;
      this.lastY = y;
      // 撤销要回到「这一笔之前」，所以先存改动前的画面
      const before = clonePixels(this.work);
      const changed =
        this.tool === 'fill' && !erasing ? floodFill(this.work, x, y, color) : paintPixel(this.work, x, y, color);
      if (changed) {
        this.markDirty(x, y, x, y);
        this.pushHistory(before);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.drawing || this.tool === 'fill') return;
      e.preventDefault();
      const [x, y] = this.cellOf(e);
      if (x === this.lastX && y === this.lastY) return;
      const color = e.buttons === 2 || this.tool === 'eraser' ? 0 : this.color;
      // 补上两帧之间的连线，快速拖动不会断笔
      if (paintLine(this.work, this.lastX, this.lastY, x, y, color)) {
        this.markDirty(
          Math.min(this.lastX, x),
          Math.min(this.lastY, y),
          Math.max(this.lastX, x),
          Math.max(this.lastY, y),
        );
      }
      this.lastX = x;
      this.lastY = y;
    });
    const end = (e: PointerEvent) => {
      if (!this.drawing) return;
      this.drawing = false;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ---------- 历史 ----------

  /** 记录一步撤销快照（一笔 = 一步；清空 / 填充同样各算一步）。入参是**改动前**的画面 */
  private pushHistory(before: Uint8Array) {
    this.undoStack.push(before);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.refreshSelection();
  }

  private undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(clonePixels(this.work));
    this.work = prev;
    this.markDirty(0, 0, PAINTING_SIZE - 1, PAINTING_SIZE - 1);
    this.refreshSelection();
  }

  private redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(clonePixels(this.work));
    this.work = next;
    this.markDirty(0, 0, PAINTING_SIZE - 1, PAINTING_SIZE - 1);
    this.refreshSelection();
  }

  // ---------- 提交 ----------

  /** 完成 / 关闭：提交当前画面；提交失败时保持打开，不丢玩家的画 */
  private finish() {
    if (this.host.commit(this.paintingId, this.work)) this.host.onClose();
  }

  /** 放弃修改：还原到打开时的画面并关闭（不提交改动） */
  private discard() {
    this.work = clonePixels(this.original);
    if (this.host.commit(this.paintingId, this.work)) this.host.onClose();
  }
}
