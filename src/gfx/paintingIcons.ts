import { PAINTING_PALETTE, PAINTING_SIZE, type PaintingStore, paintingIdOf } from '../world/paintings';

/**
 * 画物品的图标：按像素实时绘制「带框小画」，供快捷栏 / 方块库使用。
 *
 * 缓存键带像素版本（`Painting.rev`）：画作提交后图标自动失效重建，
 * 平时命中缓存不会重复 `toDataURL`（那是主线程上最贵的一步）。
 */
export class PaintingIcons {
  private readonly cache = new Map<string, string>();
  /** 临时 16×16 画布：把调色板索引展开成 RGBA 再放大到目标尺寸 */
  private readonly scratch: HTMLCanvasElement;
  private readonly scratchCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;

  constructor(private readonly store: PaintingStore) {
    this.scratch = document.createElement('canvas');
    this.scratch.width = PAINTING_SIZE;
    this.scratch.height = PAINTING_SIZE;
    this.scratchCtx = this.scratch.getContext('2d')!;
    this.image = this.scratchCtx.createImageData(PAINTING_SIZE, PAINTING_SIZE);
  }

  /** 物品名 → 图标 data URL；不是画 / 画不存在返回 null（调用方回退到静态图标） */
  url(name: string, size = 48): string | null {
    const id = paintingIdOf(name);
    if (id === null) return null;
    const painting = this.store.get(id);
    if (!painting) return null;
    const key = `${id}:${painting.rev}:${size}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const url = this.render(painting.pixels, size);
    // 容量上限：反复改画不该让缓存无界增长
    if (this.cache.size > 256) this.cache.clear();
    this.cache.set(key, url);
    return url;
  }

  private render(pixels: Uint8Array, size: number): string {
    const data = this.image.data;
    for (let i = 0; i < pixels.length; i++) {
      const hex = PAINTING_PALETTE[pixels[i]] ?? 0;
      const o = i * 4;
      data[o] = (hex >> 16) & 255;
      data[o + 1] = (hex >> 8) & 255;
      data[o + 2] = hex & 255;
      data[o + 3] = pixels[i] === 0 ? 0 : 255;
    }
    this.scratchCtx.putImageData(this.image, 0, 0);

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    const frame = Math.max(2, Math.round(size / 12));
    // 木画框
    ctx.fillStyle = '#6b4426';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#8a5a33';
    ctx.fillRect(frame / 2, frame / 2, size - frame, size - frame);
    // 画面：透明像素露出画布底色（未画的部分是一块浅色画布）
    ctx.fillStyle = '#efe9da';
    ctx.fillRect(frame, frame, size - frame * 2, size - frame * 2);
    ctx.drawImage(this.scratch, frame, frame, size - frame * 2, size - frame * 2);
    return canvas.toDataURL();
  }
}
