import * as THREE from 'three';
import { mulberry32 } from '../core/types';
import type { BlockDefinition } from '../world/blocks';
import { FACES } from '../world/faces';
import { paintFromSpec, type TileSpec, validateTileSpec } from './tileSpec';

/**
 * 程序化像素纹理图集：所有方块纹理用 Canvas 逐像素绘制（16×16），
 * 零外部资源，风格贴近原版。扩展点：registerTile() 可注入自定义纹理。
 */

const TILE = 16;
/**
 * 64×64 = 4096 槽：16 位方块 id 落地后 id 不再是天花板，图集才是。
 * 历史：v1.7.0 从 16×16 扩到 32×32（1024 槽），16 位 id 迁移再扩到 64×64。
 * UV 尺寸由 GRID 推导、shader 走 uniform，扩容不需要改顶点布局。
 */
export const DEFAULT_GRID = 64;
/** 图集网格上限：再往上单张画布的内存与上传成本不划算（4096 tile 已是 1024²） */
export const MAX_GRID = 64;
const GRID = DEFAULT_GRID;

/** 图集容量（格数）。与 GRID 同源，供容量守卫断言 `tileCount + freeTiles === ATLAS_CAPACITY`。 */
export const ATLAS_CAPACITY = GRID * GRID;
/**
 * 最低剩余格数：低于此值即视为「图集快满了」，由 `test:texture-spec` 在 CI 里拦住，
 * 而不是等运行时抛「已满」。
 *
 * 取值保持「容量 25%」这条比例语义（1024 格 / 4096）：id 已是 16 位，图集才是真天花板，
 * 余量必须按「还能再塞一个内容 mod」来定 —— 1024 格 ≈ 357 个三面方块，
 * 是百方块级 mod（100 × 3 = 300 格）的 3.4 倍。写成 256 只剩 6.25%，守卫等于没守。
 */
export const ATLAS_MIN_FREE_TILES = 1024;

/**
 * tile 边缘内缩（**像素**）：防止图集渗色。
 * 32×32（512 画布）时代的内缩是 0.02 个 tile = 0.64 像素；扩容到 1024 画布后
 * 必须保持像素恒定，否则按 UV 比例算出来的内缩会随画布等比缩小，方块边缘出现缝隙。
 */
export const TILE_INSET_PX = 0.64;

/** 某档 GRID 下的 UV 内缩（由恒定像素值换算） */
export function tileInsetFor(grid: number): number {
  return TILE_INSET_PX / (TILE * grid);
}

/** 某档 GRID 下单个 tile 的 UV 尺寸 [du, dv]（内缩恒定 → 采样窗口恒定） */
export function tileUvSizeFor(grid: number): readonly [number, number] {
  const inset = tileInsetFor(grid);
  return [1 / grid - inset * 2, 1 / grid - inset * 2];
}

/** 默认档（GRID = 64）的内缩与 tile UV 尺寸 */
export const TILE_INSET = tileInsetFor(GRID);
/** 单个 tile 的 UV 尺寸 [du, dv]，同一图集内一致 —— 顶点只需存 tile 起点 */
export const TILE_UV_SIZE: readonly [number, number] = tileUvSizeFor(GRID);

/** 像素画布 */
class Px {
  readonly data = new Uint8ClampedArray(TILE * TILE * 4);
  set(x: number, y: number, hex: number, a = 255) {
    if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
    const i = (y * TILE + x) * 4;
    this.data[i] = (hex >> 16) & 255;
    this.data[i + 1] = (hex >> 8) & 255;
    this.data[i + 2] = hex & 255;
    this.data[i + 3] = a;
  }
  clear() {
    this.data.fill(0);
  }
}

type Painter = (p: Px, rng: () => number) => void;

/**
 * 一张 tile 的平均色（alpha < 128 的像素忽略），返回 0~1 浮点分量。
 *
 * 抽成模块函数是为了在**绘制时**就顺手算掉：`paintOne` 手上已经有整张 tile 的
 * 像素，再让 `avgColor` 去 `getImageData` 回读一次是没有必要的——从 4096² 主画布
 * 回读在软件渲染 / GPU 同步下会卡到数百毫秒（实测单帧 `getImageData` 峰值 254ms）。
 */
function averageColor(d: Uint8ClampedArray): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
    n++;
  }
  n = Math.max(1, n);
  return [r / n / 255, g / n / 255, b / n / 255];
}

/**
 * 对外（CraftAPI / 插件）的逐像素 painter 签名：只暴露 `setPixel` 而不是内部 `Px`，
 * 插件因此拿不到画布缓冲。`registerTile` 会把它包成内部 `Painter`。
 */
export type TilePainter = (
  setPixel: (x: number, y: number, hex: number, alpha?: number) => void,
  rng: () => number,
) => void;

const jitter = (hex: number, rng: () => number, v: number) => {
  const d = ((rng() * 2 - 1) * v) | 0;
  const r = Math.max(0, Math.min(255, ((hex >> 16) & 255) + d));
  const g = Math.max(0, Math.min(255, ((hex >> 8) & 255) + d));
  const b = Math.max(0, Math.min(255, (hex & 255) + d));
  return (r << 16) | (g << 8) | b;
};

/**
 * 转灰度（BT.601 亮度，jitter 后仍保持 r=g=b）。
 * 草 / 叶 / 藤蔓纹理在图集里画成灰度，区块 shader 按世界坐标噪声乘群系色
 * （chunkManager.injectLight 的 foliageTint）；亮度保留原纹理的明暗对比。
 */
const gray = (hex: number) => {
  const l = Math.round(0.299 * ((hex >> 16) & 255) + 0.587 * ((hex >> 8) & 255) + 0.114 * (hex & 255));
  return (l << 16) | (l << 8) | l;
};

const fillNoise = (p: Px, rng: () => number, hex: number, v: number) => {
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(hex, rng, v));
};

const rect = (p: Px, x0: number, y0: number, w: number, h: number, hex: number, a = 255) => {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) p.set(x, y, hex, a);
};

const blob = (p: Px, rng: () => number, hex: number, count: number, size: number) => {
  for (let i = 0; i < count; i++) {
    let x = (rng() * TILE) | 0;
    let y = (rng() * TILE) | 0;
    for (let j = 0; j < size; j++) {
      p.set(x, y, hex);
      x += ((rng() * 3) | 0) - 1;
      y += ((rng() * 3) | 0) - 1;
    }
  }
};

/** 3×5 像素字体（TNT 字样） */
const FONT: Record<string, string[]> = {
  T: ['111', '010', '010', '010', '010'],
  N: ['101', '111', '111', '101', '101'],
};
const drawText = (p: Px, text: string, x0: number, y0: number, hex: number) => {
  let cx = x0;
  for (const ch of text) {
    const glyph = FONT[ch];
    if (glyph) {
      for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (glyph[y][x] === '1') p.set(cx + x, y0 + y, hex);
    }
    cx += 4;
  }
};

/** 直立茎：从 y0（顶部）画到 y1（底部），可选左右摆动 */
const stem = (p: Px, x: number, y0: number, y1: number, hex: number) => {
  for (let y = y0; y <= y1; y++) p.set(x, y, hex);
};

/** 斜向茎，供藤蔓 / 南瓜藤使用 */
const curlStem = (p: Px, x: number, y0: number, y1: number, hex: number, rng: () => number) => {
  let cx = x;
  for (let y = y0; y <= y1; y++) {
    p.set(cx, y, jitter(hex, rng, 6));
    if (rng() < 0.28) cx += rng() < 0.5 ? -1 : 1;
  }
};

/** 两片对称小叶 */
const leaves = (p: Px, x: number, y: number, hex: number) => {
  p.set(x - 1, y, hex);
  p.set(x + 1, y, hex);
  p.set(x - 2, y + 1, hex);
  p.set(x + 2, y + 1, hex);
};

/** 树叶簇：与橡树叶同构，仅色调随树种变化（灰度画，shader 乘群系色） */
function leavesPainter(tones: number[]): Painter {
  const grays = tones.map(gray);
  return (p, rng) => {
    p.clear();
    for (let cy = 0; cy < 4; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        const base = grays[(rng() * grays.length) | 0];
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const edge = x === 0 || y === 0 || x === 3 || y === 3;
            if (edge && rng() < 0.1) continue;
            p.set(cx * 4 + x, cy * 4 + y, jitter(base, rng, 7));
          }
        }
      }
    }
    for (let i = 0; i < 5; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0, 0);
  };
}

/** 树干侧面：纵纹 + 少量深浅斑 */
function logSidePainter(base: number, dark: number, light: number, dashes = false): Painter {
  return (p, rng) => {
    fillNoise(p, rng, base, 7);
    for (const x of [0, 4, 8, 12, 15]) {
      for (let y = 0; y < TILE; y++) if (rng() < 0.8) p.set(x, y, jitter(dark, rng, 7));
    }
    blob(p, rng, light, 5, 4);
    if (dashes) {
      for (let i = 0; i < 5; i++) {
        const x = 1 + ((rng() * 12) | 0);
        const y = 1 + ((rng() * 13) | 0);
        p.set(x, y, jitter(dark, rng, 10));
        if (rng() < 0.7) p.set(x + 1, y, dark);
      }
    }
  };
}

/** 树干横截面：年轮 */
function logTopPainter(base: number, ring: number, bark: number): Painter {
  return (p, rng) => {
    fillNoise(p, rng, base, 6);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
        if (d >= 6.5) p.set(x, y, jitter(bark, rng, 6));
        else if ((d | 0) % 3 === 1) p.set(x, y, jitter(ring, rng, 5));
      }
    }
  };
}

/** 花：茎 + 两片叶 + 顶部花冠（kind 决定花冠造型） */
function flowerPainter(
  petal: number,
  light: number,
  center: number,
  kind: 'round' | 'cup' | 'bell' | 'daisy' | 'cluster' | 'sphere' | 'bluet' | 'spike',
  stemHex = 0x3e7a22,
  top = 3,
): Painter {
  return (p, rng) => {
    p.clear();
    stem(p, 7, top + 5, 15, stemHex);
    leaves(p, 7, 11 + ((rng() * 2) | 0), 0x4c8f2b);
    if (kind === 'round' || kind === 'cup' || kind === 'cluster') {
      const y0 = top,
        y1 = top + 4;
      for (let y = y0; y <= y1; y++) {
        const w = kind === 'cup' ? (y >= y1 - 1 ? 3 : 2) : y === y0 || y === y1 ? 1 : 2;
        for (let x = 7 - w; x <= 8 + w; x++) {
          const edge = x === 7 - w || x === 8 + w || y === y0 || y === y1;
          p.set(x, y, jitter(edge ? light : petal, rng, 7));
        }
      }
      p.set(7, y1 - 1, center);
      p.set(8, y1 - 1, center);
    } else if (kind === 'bell') {
      for (let y = top; y <= top + 3; y++) {
        const w = y === top ? 1 : 2;
        for (let x = 7 - w; x <= 8 + w; x++) p.set(x, y, jitter(y === top ? light : petal, rng, 7));
      }
      p.set(7, top + 4, 0x8a6a3a);
      p.set(8, top + 4, 0x8a6a3a);
    } else if (kind === 'daisy') {
      for (const [dx, dy] of [
        [0, 0],
        [-2, 1],
        [2, 1],
        [-1, -1],
        [1, -1],
        [-1, 2],
        [1, 2],
        [0, 3],
        [0, -2],
      ]) {
        p.set(8 + dx, top + 2 + dy, jitter(light, rng, 6));
      }
      for (let y = top + 1; y <= top + 2; y++) {
        for (let x = 7; x <= 8; x++) p.set(x, y, jitter(center, rng, 6));
      }
    } else if (kind === 'sphere') {
      for (let y = top; y <= top + 5; y++) {
        for (let x = 5; x <= 10; x++) {
          const dx = x - 7.5,
            dy = y - (top + 2.5);
          if (dx * dx + dy * dy > 7.5) continue;
          p.set(x, y, jitter(dx * dx + dy * dy > 4 ? petal : light, rng, 8));
        }
      }
    } else if (kind === 'bluet') {
      for (const [dx, dy] of [
        [0, 0],
        [-2, 0],
        [2, 0],
        [0, -2],
        [0, 2],
      ]) {
        p.set(8 + dx, top + 2 + dy, jitter(light, rng, 5));
      }
      p.set(8, top + 2, center);
    } else {
      // spike：向日葵 / 麦穗式的长条花冠
      for (let y = top; y <= top + 5; y++) {
        const w = y === top || y === top + 5 ? 1 : 2;
        for (let x = 7 - w; x <= 8 + w; x++) p.set(x, y, jitter(x === 7 - w ? light : petal, rng, 7));
      }
      for (let y = top + 1; y <= top + 4; y += 2) {
        p.set(7, y, center);
        p.set(8, y, center);
      }
    }
    // 右下压暗一层，花瓣与叶片的轮廓更有体积
    shadeEdges(p, 0.84);
  };
}

/** 灌木：底部叶团 + 若干花点 */
function bushPainter(leafHex: number, lightHex: number, flowerHex: number, flowerLight: number): Painter {
  return (p, rng) => {
    p.clear();
    stem(p, 7, 12, 15, 0x4a5a24);
    stem(p, 8, 12, 15, 0x4a5a24);
    for (let y = 5; y <= 12; y++) {
      const w = y <= 6 ? 3 : y <= 9 ? 5 : 4;
      for (let x = 7 - w; x <= 8 + w; x++) {
        if (rng() < 0.12) continue;
        p.set(x, y, jitter(rng() < 0.3 ? lightHex : leafHex, rng, 8));
      }
    }
    for (let i = 0; i < 7; i++) {
      const x = 3 + ((rng() * 10) | 0);
      const y = 4 + ((rng() * 8) | 0);
      const edge = rng() < 0.5 ? flowerLight : flowerHex;
      p.set(x, y, edge);
      if (rng() < 0.6) p.set(x + 1, y, flowerHex);
    }
    shadeEdges(p, 0.86);
  };
}

/** 作物 / 草叶：多根从底部向上的叶片，随成长阶段变高变黄 */
function cropPainter(bladeHex: number, tipHex: number, height: number, heads: boolean): Painter {
  return (p, rng) => {
    p.clear();
    for (let i = 0; i < 5; i++) {
      const x0 = 2 + i * 3;
      const h = height + ((rng() * 3) | 0);
      for (let k = 0; k < h; k++) {
        const y = 15 - k;
        const x = x0 + Math.round(Math.sin(k * 0.35 + i) * 0.8);
        p.set(x, y, jitter(k === h - 1 ? tipHex : bladeHex, rng, 7));
      }
      if (heads && i % 2 === 0) {
        const x = x0 + Math.round(Math.sin((h - 1) * 0.35 + i) * 0.8);
        for (let dy = 0; dy < 3; dy++) {
          p.set(x - 1, 15 - h + 1 - dy, jitter(0xd8b848, rng, 10));
          p.set(x, 15 - h + 1 - dy, jitter(0xf0d878, rng, 8));
          p.set(x + 1, 15 - h + 1 - dy, jitter(0xd8b848, rng, 10));
        }
      }
    }
  };
}

/** 树苗：纤细树干 + 顶部小叶团 */
function saplingPainter(leafHex: number, lightHex: number, trunkHex = 0x6b4a2a): Painter {
  return (p, rng) => {
    p.clear();
    stem(p, 7, 8, 15, trunkHex);
    stem(p, 8, 9, 15, trunkHex);
    for (let y = 3; y <= 9; y++) {
      const w = y >= 8 ? 2 : y >= 5 ? 3 : 2;
      for (let x = 7 - w; x <= 8 + w; x++) {
        if (rng() < 0.14) continue;
        p.set(x, y, jitter(rng() < 0.35 ? lightHex : leafHex, rng, 8));
      }
    }
  };
}

/** 右 / 下与透明相邻的像素压暗，给像素小图一层体块阴影（左上受光） */
const shadeEdges = (p: Px, factor = 0.82) => {
  const src = new Uint8ClampedArray(p.data);
  const alphaAt = (x: number, y: number) =>
    x < 0 || y < 0 || x >= TILE || y >= TILE ? 0 : src[(y * TILE + x) * 4 + 3];
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const i = (y * TILE + x) * 4;
      if (src[i + 3] === 0) continue;
      if (alphaAt(x + 1, y) !== 0 && alphaAt(x, y + 1) !== 0) continue;
      p.data[i] = src[i] * factor;
      p.data[i + 1] = src[i + 1] * factor;
      p.data[i + 2] = src[i + 2] * factor;
    }
  }
};

/** 实心椭圆：物品图标 / 果实 / 碗盘的通用体块（逐像素抖动，避免死色块） */
const ellipse = (p: Px, cx: number, cy: number, rx: number, ry: number, hex: number, rng: () => number, v = 6) => {
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy > 1) continue;
      p.set(x, y, jitter(hex, rng, v));
    }
  }
};

// ---- 农夫乐事（1.6.9）：作物 / 厨房方块 / 种子与菜肴图标 ----
type CropKind = 'tomato' | 'cabbage' | 'onion' | 'corn';
const CROP_STEM = 0x3e7a22;
const CROP_LEAF = 0x4c8f2b;
const CROP_LEAF_LIGHT = 0x6fb23f;

/** 叶片：中心 (cx,cy) 的小叶团，w 为半宽；上沿受光偏亮 */
const leafCluster = (p: Px, rng: () => number, cx: number, cy: number, w: number) => {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -w; dx <= w; dx++) {
      if (Math.abs(dx) === w && dy !== 0) continue;
      p.set(cx + dx, cy + dy, jitter(dy === -1 ? CROP_LEAF_LIGHT : CROP_LEAF, rng, 6));
    }
  }
};

/**
 * 四种蔬菜作物的三个生长阶段（十字面，背景透明）。
 * 阶段 0 只有嫩芽，阶段 1 长出茎叶，阶段 2 挂果 / 结球 / 抽穗。
 */
function farmCropPainter(kind: CropKind, stage: 0 | 1 | 2): Painter {
  return (p, rng) => {
    p.clear();
    if (kind === 'tomato') {
      // 番茄：直立茎 + 羽状叶，成熟后挂红果
      const top = stage === 0 ? 10 : stage === 1 ? 5 : 3;
      stem(p, 7, top, 15, CROP_STEM);
      stem(p, 8, top + 1, 15, jitter(CROP_STEM, rng, 5));
      for (let y = top + 2; y <= 13; y += 3) leafCluster(p, rng, 7, y, stage === 0 ? 2 : 3);
      if (stage === 0) leafCluster(p, rng, 7, 9, 2);
      if (stage >= 1) {
        const fruit = stage === 2 ? 0xd8342a : 0x86b044;
        const spots =
          stage === 2
            ? [
                [4, 9],
                [11, 6],
                [10, 12],
                [4, 4],
              ]
            : [
                [5, 9],
                [10, 8],
              ];
        for (const [cx, cy] of spots) {
          ellipse(p, cx, cy, 1.7, 1.7, fruit, rng, 8);
          p.set(cx - 1, cy - 1, stage === 2 ? 0xf07a6a : 0xa8cc60);
        }
      }
    } else if (kind === 'cabbage') {
      // 卷心菜：贴地莲座叶，成熟后中心结球
      const spread = stage === 0 ? 3 : stage === 1 ? 5 : 6;
      const cy = stage === 0 ? 13 : stage === 1 ? 12 : 11;
      for (let i = 0; i < 5; i++) {
        const dx = -spread + Math.round((i * spread * 2) / 4);
        ellipse(p, 7.5 + dx, cy + (i % 2), 2.2, 1.8, i % 2 === 0 ? CROP_LEAF : CROP_LEAF_LIGHT, rng, 7);
      }
      if (stage === 2) {
        ellipse(p, 7.5, 9, 3.6, 3.2, 0x9fd06a, rng, 6);
        ellipse(p, 7.5, 8.5, 2.2, 2, 0xc8e89a, rng, 5);
      } else if (stage === 1) {
        ellipse(p, 7.5, 11, 2.2, 2, 0x9fd06a, rng, 6);
      }
      for (let y = 14; y <= 15; y++)
        for (let x = 3; x <= 12; x++) if (rng() < 0.5) p.set(x, y, jitter(CROP_STEM, rng, 6));
    } else if (kind === 'onion') {
      // 洋葱：细长直立叶，成熟后基部露出球茎
      const h = stage === 0 ? 5 : stage === 1 ? 9 : 11;
      for (let i = 0; i < 6; i++) {
        const x0 = 4 + i * 1.6;
        for (let k = 0; k < h; k++) {
          const x = Math.round(x0 + Math.sin(k * 0.4 + i) * 0.8);
          p.set(x, 15 - k, jitter(k > h - 3 ? CROP_LEAF_LIGHT : CROP_LEAF, rng, 6));
        }
      }
      if (stage === 2) {
        ellipse(p, 7.5, 13, 3.2, 2.4, 0xc98a4a, rng, 7);
        ellipse(p, 7.5, 12.5, 2, 1.4, 0xe8b878, rng, 5);
      } else if (stage === 1) {
        ellipse(p, 7.5, 14, 2, 1.4, 0xc98a4a, rng, 7);
      }
    } else {
      // 玉米：粗壮直立秆 + 长叶，成熟后抽穗
      const top = stage === 0 ? 9 : stage === 1 ? 4 : 1;
      for (let y = top; y <= 15; y++) {
        p.set(7, y, jitter(CROP_STEM, rng, 5));
        p.set(8, y, jitter(CROP_LEAF, rng, 5));
      }
      for (let y = top + 2; y <= 14; y += 3) {
        for (let k = 1; k <= (stage === 0 ? 2 : 3); k++) {
          p.set(7 - k, y - (k >> 1), jitter(CROP_LEAF_LIGHT, rng, 6));
          p.set(8 + k, y - (k >> 1), jitter(CROP_LEAF_LIGHT, rng, 6));
        }
      }
      if (stage === 2) {
        for (const [cx, cy] of [
          [5, 6],
          [11, 8],
        ]) {
          ellipse(p, cx, cy, 1.5, 2.6, 0xf0d04a, rng, 7);
          p.set(cx, cy - 3, 0xd8b848);
        }
      } else if (stage === 1) {
        ellipse(p, 5, 8, 1.2, 1.8, 0xb8d06a, rng, 7);
      }
    }
  };
}

/** 沃土顶面：比泥土更黑更湿，带零星腐殖质亮点 */
const richSoilTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x5a3f2b, 10);
  blob(p, rng, 0x4a3222, 9, 5);
  blob(p, rng, 0x6b4c35, 6, 4);
  blob(p, rng, 0x7a8a3a, 3, 2);
};

/** 沃土侧面：泥土底 + 顶部一圈深色沃土层 */
const richSoilSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x866043, 13);
  blob(p, rng, 0x79553a, 8, 5);
  for (let x = 0; x < TILE; x++) {
    const depth = 3 + ((rng() * 3) | 0);
    for (let y = 0; y < depth; y++) p.set(x, y, jitter(y === depth - 1 ? 0x4a3222 : 0x5a3f2b, rng, 8));
  }
};

/** 灶台顶面：石台 + 中心炉圈与炉箅 */
const stoveTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x7c7f82, 8);
  blob(p, rng, 0x6a6d70, 6, 8);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d > 5.6) continue;
      p.set(x, y, jitter(d > 4.4 ? 0x3a3a3c : 0x1c1c1e, rng, 5));
    }
  }
  for (let x = 4; x <= 11; x++) {
    p.set(x, 6, 0x4a4a4e);
    p.set(x, 9, 0x4a4a4e);
  }
  for (let i = 0; i < 6; i++) p.set(5 + ((rng() * 6) | 0), 6 + ((rng() * 4) | 0), jitter(0xe86a2a, rng, 14));
};

/** 灶台侧面：砖石 + 炉口火光 */
const stoveSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x6c6f72, 8);
  blob(p, rng, 0x5a5d60, 6, 7);
  for (const y of [4, 9, 14]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x4a4d50, rng, 5));
  rect(p, 4, 8, 8, 6, 0x1e1a18);
  for (let y = 10; y <= 13; y++) {
    for (let x = 5; x <= 10; x++) {
      if (y === 10 && (x === 5 || x === 10)) continue;
      p.set(x, y, jitter(y >= 12 ? 0xe8541e : 0xf0a030, rng, 12));
    }
  }
  p.set(7, 9, 0xf8d070);
  p.set(8, 9, 0xf8d070);
};

/** 汤锅顶面：铁圈 + 锅内汤面 */
const potTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x2c2c30, 6);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d <= 3.6) p.set(x, y, jitter(0x8a5a2e, rng, 6));
      else if (d <= 5.2) p.set(x, y, jitter(0x4a4a52, rng, 5));
    }
  }
  for (let i = 0; i < 8; i++) p.set(5 + ((rng() * 6) | 0), 5 + ((rng() * 6) | 0), jitter(0xc9743a, rng, 10));
};

/** 汤锅底面：熏黑的铁底 */
const potBottomPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x24242a, 6);
  blob(p, rng, 0x18181c, 8, 5);
  blob(p, rng, 0x34343c, 4, 3);
};

/** 汤锅侧面：铁壁 + 两侧提耳 */
const potSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x3a3a40, 6);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 2, jitter(0x565660, rng, 6));
    p.set(x, 3, jitter(0x2a2a2e, rng, 5));
    if (rng() < 0.8) p.set(x, 13, jitter(0x24242a, rng, 5));
    if (rng() < 0.5) p.set(x, 14, jitter(0x24242a, rng, 5));
  }
  for (let y = 4; y <= 12; y++) {
    if (rng() < 0.7) p.set(3, y, jitter(0x565660, rng, 6));
    if (rng() < 0.7) p.set(12, y, jitter(0x565660, rng, 6));
  }
  rect(p, 0, 5, 2, 3, 0x1e1e22);
  rect(p, 14, 5, 2, 3, 0x1e1e22);
};

/** 砧板顶面：木纹 + 刀痕 + 边框 */
const boardTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xc09a62, 7);
  for (const y of [3, 7, 11]) for (let x = 1; x < TILE - 1; x++) p.set(x, y, jitter(0x8a6c3e, rng, 5));
  for (let i = 0; i < 6; i++) {
    const y = 2 + ((rng() * 12) | 0);
    const x0 = 2 + ((rng() * 8) | 0);
    for (let k = 0; k < 4; k++) p.set(x0 + k, y + (k >> 1), jitter(0xe8d0a0, rng, 6));
  }
  for (let i = 0; i < TILE; i++) {
    p.set(i, 0, 0x6b5533);
    p.set(i, 15, 0x6b5533);
    p.set(0, i, 0x6b5533);
    p.set(15, i, 0x6b5533);
  }
};

/** 砧板侧面：木板端面 */
const boardSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xa07c48, 7);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 0, jitter(0x6b5533, rng, 5));
    p.set(x, 15, jitter(0x5a4428, rng, 5));
  }
  for (const x of [5, 10]) for (let y = 1; y < 15; y++) if (rng() < 0.8) p.set(x, y, jitter(0x7a5c34, rng, 5));
};

/** 种子图标：8 粒 2×2 的种子散落（左上受光） */
const seedPainter =
  (hex: number, light: number): Painter =>
  (p, rng) => {
    p.clear();
    for (const [cx, cy] of [
      [4, 4],
      [9, 3],
      [12, 7],
      [5, 9],
      [10, 11],
      [3, 13],
      [8, 13],
      [13, 12],
    ]) {
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) p.set(cx + dx, cy + dy, jitter(dy === 0 && dx === 0 ? light : hex, rng, 6));
      }
    }
  };

/** 半成品：切配后的一小堆碎粒 */
const pilePainter =
  (hex: number, light: number, dark: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let y = 5; y <= 13; y++) {
      const w = Math.max(1, Math.min(6, 7 - Math.abs(y - 10)));
      for (let x = 7 - w; x <= 8 + w; x++) {
        if (rng() < 0.18) continue;
        const r = rng();
        p.set(x, y, jitter(r < 0.3 ? light : r < 0.8 ? hex : dark, rng, 6));
      }
    }
  };

/** 碗装汤 / 粥：碗身 + 汤面 + 配料碎粒 + 热气 */
const bowlPainter =
  (soup: number, bits: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let y = 8; y <= 13; y++) {
      const w = y >= 12 ? 3 : 5;
      for (let x = 7 - w; x <= 8 + w; x++) p.set(x, y, jitter(y === 8 ? 0xe8e0d0 : 0xb8a890, rng, 5));
    }
    rect(p, 5, 14, 6, 1, 0x8a7c68);
    for (let y = 6; y <= 8; y++) {
      const w = y === 6 ? 4 : 5;
      for (let x = 7 - w; x <= 8 + w; x++) p.set(x, y, jitter(soup, rng, 7));
    }
    for (let i = 0; i < 7; i++) p.set(4 + ((rng() * 8) | 0), 6 + ((rng() * 3) | 0), jitter(bits, rng, 8));
    for (const x of [5, 8, 11]) {
      p.set(x, 3, 0xe8e8e8);
      p.set(x + (x === 8 ? 1 : 0), 2, 0xd8d8d8);
      p.set(x, 1, 0xc8c8c8);
    }
  };

/** 盘装菜：椭圆盘 + 主菜堆 + 点缀 */
const platePainter =
  (main: number, accent: number, dark: number): Painter =>
  (p, rng) => {
    p.clear();
    ellipse(p, 7.5, 10.5, 6.5, 3.2, 0xdcd6cc, rng, 4);
    ellipse(p, 7.5, 10, 5.2, 2.4, 0xf4f0e8, rng, 3);
    ellipse(p, 7.5, 8.5, 4, 2.6, main, rng, 7);
    for (let i = 0; i < 8; i++) {
      p.set(4 + ((rng() * 8) | 0), 7 + ((rng() * 4) | 0), jitter(i % 2 ? accent : dark, rng, 8));
    }
  };

/** 番茄：红果 + 绿萼 */
const tomatoIcon: Painter = (p, rng) => {
  p.clear();
  ellipse(p, 7.5, 9.5, 5, 4.6, 0xd8342a, rng, 7);
  ellipse(p, 6, 8, 1.8, 1.5, 0xf07a6a, rng, 5);
  for (const [x, y] of [
    [7, 4],
    [8, 4],
    [6, 5],
    [9, 5],
    [7, 5],
    [8, 5],
    [5, 4],
    [10, 4],
  ]) {
    p.set(x, y, jitter(CROP_STEM, rng, 8));
  }
};

/** 卷心菜：浅绿球 + 外层叶脉 */
const cabbageIcon: Painter = (p, rng) => {
  p.clear();
  ellipse(p, 7.5, 9, 5.5, 5, 0x8fc65a, rng, 6);
  ellipse(p, 7.5, 8.5, 3.6, 3.2, 0xc4e89a, rng, 5);
  for (let y = 5; y <= 13; y++) if (rng() < 0.7) p.set(7, y, jitter(0x6aa83e, rng, 6));
  for (const [x, y] of [
    [4, 7],
    [5, 12],
    [11, 7],
    [10, 12],
  ])
    p.set(x, y, 0x6aa83e);
};

/** 洋葱：球茎 + 尖顶 */
const onionIcon: Painter = (p, rng) => {
  p.clear();
  ellipse(p, 7.5, 10, 4.6, 4.2, 0xc98a4a, rng, 6);
  ellipse(p, 7.5, 9.5, 2.6, 2.4, 0xe8b878, rng, 5);
  for (let y = 2; y <= 6; y++) {
    p.set(7, y, jitter(0xb8c48a, rng, 8));
    if (y > 3) p.set(8, y, jitter(0xa8b87a, rng, 8));
  }
  for (let y = 7; y <= 13; y++) if (rng() < 0.6) p.set(7, y, jitter(0xa86a34, rng, 6));
};

/** 玉米：黄色果穗 + 绿色苞叶 */
const cornIcon: Painter = (p, rng) => {
  p.clear();
  ellipse(p, 7.5, 8, 3, 5.4, 0xf0d04a, rng, 6);
  for (let y = 4; y <= 12; y += 2) for (let x = 5; x <= 10; x++) if (rng() < 0.7) p.set(x, y, jitter(0xd8b030, rng, 6));
  for (const [x, y] of [
    [4, 12],
    [5, 13],
    [6, 14],
    [7, 14],
    [8, 14],
    [9, 13],
    [10, 12],
    [5, 11],
    [10, 11],
  ]) {
    p.set(x, y, jitter(CROP_LEAF, rng, 8));
  }
};

/** 放射花冠参数：花瓣数、受光 / 背光色、花心与缺刻深度 */
interface BloomSpec {
  petal: number;
  light: number;
  dark: number;
  center: number;
  petals: number;
  radiusX: number;
  radiusY: number;
  top: number;
  leaf?: number;
  stem?: number;
  notch?: number;
}

/**
 * 放射花冠：按角度生成花瓣缺刻，左上受光、右下压暗，花心带高光。
 * 同一套算法换调色板即可画出雏菊 / 郁金香 / 龙胆等不同花型。
 */
const bloomPainter = (spec: BloomSpec): Painter => {
  const { petal, light, dark, center, petals, radiusX, radiusY, top } = spec;
  const leafHex = spec.leaf ?? 0x4c8f2b;
  const stemHex = spec.stem ?? 0x3e7a22;
  const notch = spec.notch ?? 0.7;
  return (p, rng) => {
    p.clear();
    stem(p, 7, top + 4, 15, stemHex);
    stem(p, 8, top + 5, 15, jitter(stemHex, rng, 8));
    leaves(p, 7, 12, jitter(leafHex, rng, 6));
    const cx = 7.5;
    const cy = top + radiusY - 0.5;
    for (let y = Math.floor(top - 1); y <= Math.ceil(top + radiusY * 2); y++) {
      for (let x = 0; x < TILE; x++) {
        const dx = (x - cx) / radiusX;
        const dy = (y - cy) / radiusY;
        const d = dx * dx + dy * dy;
        if (d > 1) continue;
        const ang = Math.atan2(dy, dx);
        const lobe = 0.6 + 0.4 * Math.cos(ang * petals);
        if (d > 0.3 && lobe < notch) continue;
        const lit = -dx * 0.7 - dy;
        let hex = petal;
        if (d > 0.74) hex = dark;
        else if (lit > 0.34) hex = light;
        p.set(x, y, jitter(hex, rng, 7));
      }
    }
    const iy = Math.round(cy);
    for (let y = iy - 1; y <= iy; y++) for (let x = 7; x <= 8; x++) p.set(x, y, jitter(center, rng, 5));
    p.set(7, iy - 1, jitter(light, rng, 10));
    shadeEdges(p, 0.84);
  };
};

/** 发光的放射花冠：在花冠周围撒一圈亮色微粒，用于洞穴 / 夜晚植物 */
const glowingBloomPainter = (spec: BloomSpec, glow: number): Painter => {
  const base = bloomPainter(spec);
  return (p, rng) => {
    base(p, rng);
    for (let i = 0; i < 9; i++) {
      p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 11) | 0), jitter(glow, rng, 12));
    }
  };
};

/** 穗状花序：薰衣草 / 风信子那种沿茎密生小花，wide 控制花穗宽度 */
const beadSpikePainter =
  (
    petal: number,
    light: number,
    dark: number,
    top: number,
    wide: boolean,
    stemHex = 0x3e7a22,
    leafHex = 0x4c8f2b,
  ): Painter =>
  (p, rng) => {
    p.clear();
    stem(p, 7, top + 3, 15, stemHex);
    stem(p, 8, top + 5, 15, jitter(stemHex, rng, 8));
    leaves(p, 7, 12, leafHex);
    const rows = wide ? 8 : 7;
    for (let row = 0; row < rows; row++) {
      const y = top + row;
      const t = row / rows;
      const half = wide ? (t < 0.25 ? 1 : t < 0.7 ? 2 : 1) : t < 0.3 ? 0 : t < 0.72 ? 1 : 0;
      const shift = row % 2 === 0 ? 0 : 1;
      for (let dx = -half; dx <= half; dx++) {
        const edge = Math.abs(dx) === half;
        p.set(7 + dx + shift, y, jitter(edge ? dark : y === top ? light : petal, rng, 7));
      }
      if (row % 2 === 0) p.set(7 + shift, y, jitter(light, rng, 9));
    }
    shadeEdges(p, 0.84);
  };

/** 伞形花序：勿忘我 / 野蒜的小碎花，三根花梗各顶一簇 */
const umbelPainter =
  (petal: number, light: number, center: number, stemHex = 0x3e7a22): Painter =>
  (p, rng) => {
    p.clear();
    stem(p, 7, 6, 15, stemHex);
    leaves(p, 7, 13, 0x4c8f2b);
    const tips: [number, number][] = [
      [4, 4],
      [8, 3],
      [11, 5],
    ];
    for (const [tx, ty] of tips) {
      const steps = Math.max(Math.abs(tx - 7), Math.abs(ty - 6));
      for (let s = 0; s <= steps; s++) {
        p.set(Math.round(7 + ((tx - 7) * s) / steps), Math.round(6 + ((ty - 6) * s) / steps), jitter(stemHex, rng, 6));
      }
      p.set(tx, ty - 1, light);
      p.set(tx - 1, ty, light);
      p.set(tx + 1, ty, light);
      p.set(tx, ty + 1, petal);
      p.set(tx, ty, center);
      if (rng() < 0.5) p.set(tx - 1, ty - 1, petal);
      if (rng() < 0.4) p.set(tx + 1, ty + 1, petal);
    }
    shadeEdges(p, 0.86);
  };

/** 毛地黄：沿茎一侧垂挂一串钟形花 */
const foxglovePainter =
  (petal: number, light: number, dark: number): Painter =>
  (p, rng) => {
    p.clear();
    stem(p, 7, 2, 15, 0x3e7a22);
    leaves(p, 7, 12, 0x4c8f2b);
    leaves(p, 7, 9, 0x5aa236);
    for (let i = 0; i < 5; i++) {
      const y = 2 + i * 2;
      const left = i % 2 === 0;
      const bx = left ? 3 : 8;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          const edge = dx === 3 || dy === 1;
          p.set(bx + dx, y + dy, jitter(edge ? dark : dy === 0 ? light : petal, rng, 6));
        }
      }
      p.set(left ? bx + 3 : bx, y + 1, 0xf6d8e8);
    }
    shadeEdges(p, 0.86);
  };

/** 蜀葵：高茎 + 沿轴分布的大轮花 */
const hollyhockPainter =
  (petal: number, light: number, dark: number, center: number): Painter =>
  (p, rng) => {
    p.clear();
    stem(p, 7, 1, 15, 0x3f6a24);
    stem(p, 8, 2, 15, 0x4a7a2a);
    leaves(p, 7, 13, 0x4f8f2c);
    leaves(p, 7, 10, 0x5aa236);
    for (const [bx, by] of [
      [3, 2],
      [9, 5],
      [2, 8],
    ] as const) {
      for (let y = by; y < by + 3; y++) {
        for (let x = bx; x < bx + 4; x++) {
          const edge = x === bx || y === by + 2;
          p.set(x, y, jitter(edge ? dark : y === by ? light : petal, rng, 7));
        }
      }
      p.set(bx + 1, by + 1, center);
      p.set(bx + 2, by + 1, center);
    }
    shadeEdges(p, 0.86);
  };

/** 常春藤：蜿蜒藤茎 + 交替的心形叶，适合垂挂成帘 */
const ivyPainter =
  (leaf: number, light: number, dark: number): Painter =>
  (p, rng) => {
    p.clear();
    let x = 7;
    for (let y = 0; y < TILE; y++) {
      p.set(x, y, jitter(y % 5 === 0 ? light : dark, rng, 6));
      if (rng() < 0.28) x += rng() < 0.5 ? -1 : 1;
      x = Math.max(2, Math.min(13, x));
      if (y % 4 === 1) {
        const side = y % 8 === 1 ? -1 : 1;
        const lx = x + side * 2;
        for (const [dx, dy] of [
          [0, 0],
          [-1, 0],
          [1, 0],
          [0, 1],
          [-1, 1],
          [1, 1],
        ] as const) {
          p.set(lx + dx, y + dy, jitter(dx + dy <= 0 ? light : leaf, rng, 7));
        }
        p.set(lx, y + 2, jitter(leaf, rng, 6));
      }
    }
    shadeEdges(p, 0.84);
  };

/** 雪滴花：拱形花茎末端垂一枚白色小铃 */
const snowdropPainter =
  (petal: number, light: number, sepal: number): Painter =>
  (p, rng) => {
    p.clear();
    let x = 7;
    for (let y = 15; y >= 4; y--) {
      p.set(x, y, 0x4a7a2a);
      if (y < 8) x += 1;
    }
    for (let y = 2; y <= 5; y++) {
      const w = y <= 3 ? 1 : 2;
      for (let dx = -w; dx <= w; dx++) {
        p.set(x + 1 + dx, y + 1, jitter(dx === -w ? light : petal, rng, 6));
      }
    }
    p.set(x + 1, 2, sepal);
    p.set(x, 2, sepal);
    p.set(x + 2, 2, sepal);
    leaves(p, 7, 12, 0x4c8f2b);
    shadeEdges(p, 0.9);
  };

/** 番红花：贴地小杯花，紫色花瓣 + 橙色花蕊 */
const crocusPainter =
  (petal: number, light: number, dark: number): Painter =>
  (p, rng) => {
    p.clear();
    stem(p, 7, 9, 15, 0x4f8f2c);
    for (const x0 of [3, 11]) {
      for (let k = 0; k < 6; k++) p.set((x0 + (x0 < 8 ? k * 0.4 : -k * 0.4)) | 0, 14 - k, 0x5a9a3a);
    }
    for (let y = 5; y <= 11; y++) {
      const w = y <= 6 ? 0 : y <= 8 ? 1 : 2;
      for (let x = 7 - w; x <= 8 + w; x++) {
        const edge = x === 7 - w || x === 8 + w;
        p.set(x, y, jitter(edge ? dark : y <= 6 ? light : petal, rng, 7));
      }
    }
    p.set(7, 7, 0xf0a030);
    p.set(8, 7, 0xf0c050);
    shadeEdges(p, 0.86);
  };

/** 丝兰：放射状硬叶莲座 + 中央高花穗 */
const yuccaPainter =
  (leaf: number, light: number, sand: number, bloom: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let i = 0; i < 9; i++) {
      const tx = 1 + i * 1.75;
      const steps = 8 + ((rng() * 4) | 0);
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        const x = Math.round(7.5 + (tx - 7.5) * t);
        const y = Math.round(15 - t * 9);
        p.set(x, y, jitter(k >= steps - 1.5 ? light : leaf, rng, 7));
      }
    }
    stem(p, 7, 5, 9, sand);
    for (let y = 0; y <= 5; y += 2) {
      const w = y <= 1 ? 2 : 3;
      for (let x = 7 - w; x <= 8 + w; x++) p.set(x, y, jitter(x === 7 - w ? bloom : 0xf2ead0, rng, 7));
    }
    shadeEdges(p, 0.84);
  };

/** 海石竹：低矮草垫上三团粉色球花 */
const cushionPainter =
  (petal: number, light: number, leaf: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let x = 1; x <= 14; x++) {
      const h = 3 + ((rng() * 3) | 0);
      for (let k = 0; k < h; k++) p.set(x, 15 - k, jitter(k === h - 1 ? 0x8fbe57 : leaf, rng, 7));
    }
    for (const [cx, cy] of [
      [4, 8],
      [8, 6],
      [11, 9],
    ] as const) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let x = cx - 1; x <= cx + 1; x++) {
          if (rng() < 0.12) continue;
          p.set(x, y, jitter((x + y) % 3 === 0 ? light : petal, rng, 7));
        }
      }
      p.set(cx, cy - 2, petal);
    }
    shadeEdges(p, 0.86);
  };

/** 海滩草：偏黄绿的风吹草叶 + 麦穗状种子 */
const beachGrassPainter =
  (blade: number, tip: number, head: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let i = 0; i < 6; i++) {
      const x0 = 2 + i * 2;
      const h = 7 + ((rng() * 7) | 0);
      for (let k = 0; k < h; k++) {
        const y = 15 - k;
        const x = x0 + Math.round(Math.sin(k * 0.4 + i) * 1.1);
        p.set(x, y, gray(k >= h - 2 ? tip : blade));
      }
      const tx = x0 + Math.round(Math.sin((h - 1) * 0.4 + i) * 1.1);
      if (i % 2 === 0) for (let d = 0; d < 3; d++) p.set(tx, 14 - h - d, gray(head));
    }
  };

/** 浮萍：几片小圆叶贴水面漂着，叶心一点深色 */
const padPainter =
  (leaf: number, light: number, flower: number): Painter =>
  (p, rng) => {
    p.clear();
    for (const [cx, cy] of [
      [4, 11],
      [9, 10],
      [7, 13],
      [12, 13],
      [2, 14],
    ] as const) {
      const r = 2 + (rng() < 0.35 ? 1 : 0);
      for (let y = cy - r; y <= cy + r; y++) {
        for (let x = cx - r; x <= cx + r; x++) {
          const dx = (x - cx) / (r + 0.4);
          const dy = (y - cy) / (r + 0.2);
          if (dx * dx + dy * dy > 1) continue;
          p.set(x, y, jitter((x + y) % 3 === 0 ? light : leaf, rng, 6));
        }
      }
      p.set(cx, cy, jitter(leaf, rng, 4));
    }
    p.set(8, 10, flower);
    p.set(9, 11, flower);
    shadeEdges(p, 0.9);
  };

/** 海葵：底座 + 向上放射的触手，触手顶端更亮 */
const anemonePainter =
  (tentacle: number, light: number, base: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let x = 3; x <= 12; x++) p.set(x, 15, jitter(base, rng, 6));
    for (let x = 5; x <= 10; x++) p.set(x, 14, jitter(base, rng, 6));
    for (let i = 0; i < 9; i++) {
      const ang = -Math.PI / 2 + (i - 4) * 0.3;
      let x = 7.5;
      const len = 7 + ((rng() * 4) | 0);
      for (let k = 0; k < len; k++) {
        p.set(Math.round(x), Math.round(13 - k), jitter(k > len - 3 ? light : tentacle, rng, 8));
        x += Math.cos(ang) * 0.9;
      }
    }
    shadeEdges(p, 0.9);
  };

/** 红藻：分叉的红色藻体 */
const algaePainter =
  (main: number, dark: number, light: number): Painter =>
  (p, rng) => {
    p.clear();
    for (const x0 of [4, 8, 11]) {
      let x = x0;
      for (let y = 15; y >= 1; y--) {
        p.set(x, y, jitter(y % 4 === 0 ? light : main, rng, 6));
        if (rng() < 0.3) x += rng() < 0.5 ? -1 : 1;
        if (y % 4 === 2) {
          p.set(x - 1, y, dark);
          p.set(x + 1, y, dark);
        }
      }
    }
    for (let i = 0; i < 6; i++) {
      const x = 2 + ((rng() * 12) | 0);
      const y = 3 + ((rng() * 11) | 0);
      const dir = rng() < 0.5 ? 1 : -1;
      for (let k = 0; k < 3; k++) p.set(x + k * dir, y - k, jitter(main, rng, 6));
    }
    shadeEdges(p, 0.86);
  };

/** 荧光苔：贴地苔垫 + 青色发光孢子 */
const glowMossPainter =
  (base: number, light: number, glow: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let x = 0; x < TILE; x++) {
      const h = 3 + ((rng() * 4) | 0);
      for (let k = 0; k < h; k++) p.set(x, 15 - k, jitter(k === h - 1 ? light : base, rng, 8));
    }
    for (let i = 0; i < 12; i++) p.set(1 + ((rng() * 14) | 0), 9 + ((rng() * 7) | 0), jitter(glow, rng, 10));
    shadeEdges(p, 0.9);
  };

/** 荧光蕨：蕨叶 + 沿叶脉的青色光点 */
const glowFernPainter =
  (leaf: number, light: number, glow: number): Painter =>
  (p, rng) => {
    p.clear();
    for (let i = 0; i < 5; i++) {
      const x0 = 2 + i * 3;
      const h = 8 + ((rng() * 7) | 0);
      for (let k = 0; k < h; k++) {
        const y = 15 - k;
        const x = x0 + Math.round(Math.sin(k * 0.5 + i) * 1.2);
        p.set(x, y, jitter(k === h - 1 ? glow : k % 3 === 0 ? light : leaf, rng, 7));
        if (k > 2 && k % 2 === 0) p.set(x + 1, y, jitter(leaf, rng, 6));
      }
    }
    for (let i = 0; i < 5; i++) p.set(2 + ((rng() * 12) | 0), 3 + ((rng() * 8) | 0), 0xbfffe0);
    shadeEdges(p, 0.9);
  };

function builtinPainters(): Record<string, Painter> {
  const dirt: Painter = (p, rng) => {
    fillNoise(p, rng, 0x866043, 13);
    blob(p, rng, 0x79553a, 8, 5);
    blob(p, rng, 0x966c4e, 6, 4);
  };
  const stoneBase: Painter = (p, rng) => {
    fillNoise(p, rng, 0x7c7f82, 9);
    blob(p, rng, 0x6a6d70, 7, 9);
    blob(p, rng, 0x8c8f92, 4, 5);
    // 几道短裂纹，避免大面积石墙过于均匀
    for (let i = 0; i < 3; i++) {
      let x = 2 + ((rng() * 12) | 0);
      let y = 2 + ((rng() * 10) | 0);
      for (let k = 0; k < 4; k++) {
        p.set(x, y, jitter(0x626568, rng, 5));
        x += ((rng() * 3) | 0) - 1;
        y += 1;
      }
    }
  };
  const redTnt = (p: Px, rng: () => number) => {
    fillNoise(p, rng, 0xd5451b, 8);
    blob(p, rng, 0xb83a14, 4, 4);
  };
  /** 恶地陶瓦：底色 + 暗斑 + 水平层理细纹 */
  const terracotta =
    (hex: number, dark: number): Painter =>
    (p, rng) => {
      fillNoise(p, rng, hex, 7);
      blob(p, rng, dark, 8, 4);
      for (let i = 0; i < 4; i++) {
        const y = 2 + ((rng() * 12) | 0);
        for (let x = 0; x < TILE; x++) if (rng() < 0.55) p.set(x, y, jitter(dark, rng, 6));
      }
    };
  return {
    basketball: (p, rng) => {
      // 橙色底 + 深色经纬分格线：与 3D 球模型共用同一套像素语言，零外部资源
      fillNoise(p, rng, 0xd2691e, 8);
      blob(p, rng, 0xb8551a, 6, 3);
      blob(p, rng, 0xe88a3c, 5, 2);
      for (let i = 0; i < TILE; i++) {
        p.set(7, i, 0x2b1408);
        p.set(8, i, 0x2b1408);
        p.set(i, 7, 0x2b1408);
        p.set(i, 8, 0x2b1408);
      }
      // 四角弧缝（像素阶梯）
      for (let i = 0; i < 4; i++) {
        p.set(2 + i, 2 + i, 0x2b1408);
        p.set(13 - i, 2 + i, 0x2b1408);
        p.set(2 + i, 13 - i, 0x2b1408);
        p.set(13 - i, 13 - i, 0x2b1408);
      }
      rect(p, 3, 3, 2, 2, 0xf2a35c); // 左上高光
      shadeEdges(p, 0.86);
    },
    grass_top: (p, rng) => {
      // 灰度画：群系色由 shader 按世界坐标噪声调制（chunkManager.injectLight）
      fillNoise(p, rng, gray(0x7ba848), 10);
      blob(p, rng, gray(0x6b9a3e), 10, 3);
      blob(p, rng, gray(0x8fbe57), 8, 3);
      // 短草叶，让大草地不至于只有噪声
      for (let i = 0; i < 18; i++) {
        const x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        p.set(x, y, jitter(gray(0x9ccb63), rng, 8));
        if (rng() < 0.5) p.set(x, y + 1, jitter(gray(0x76a646), rng, 7));
      }
    },
    dirt,
    grass_side: (p, rng) => {
      // 泥土保持彩色，顶部草条带画灰度：shader 的饱和度掩膜只染灰度部分
      dirt(p, rng);
      for (let x = 0; x < TILE; x++) {
        const depth = 2 + ((rng() * 3) | 0);
        for (let y = 0; y < depth; y++) p.set(x, y, jitter(gray(0x7ba848), rng, 10));
        if (rng() < 0.4) p.set(x, depth, jitter(gray(0x6b9a3e), rng, 8));
      }
    },
    // 草侧 overlay（P4-F）：叠在 grass_side 上的半透明草裙。顶部不透明，
    // 底沿逐列锯齿状淡出；像素画成灰度，由 shader 按群系色图染色，
    // 与草顶 / 草侧条带共用同一套灰阶语言。alpha=0 区域完全不参与混合。
    grass_side_overlay: (p, rng) => {
      for (let x = 0; x < TILE; x++) {
        const depth = 5 + ((rng() * 5) | 0); // 5..9：比底层条带垂得更深
        for (let y = 0; y < depth; y++) {
          const last = y === depth - 1;
          p.set(x, y, jitter(gray(0x7ba848), rng, 10), last ? 150 : 255);
        }
        // 边界像素半透明，底沿呈现锯齿状过渡而非一刀切
        if (rng() < 0.35) p.set(x, depth, jitter(gray(0x6b9a3e), rng, 8), 90);
        if (rng() < 0.5) p.set(x, 1, jitter(gray(0x8fbe57), rng, 8));
      }
    },
    stone: stoneBase,
    cobblestone: (p, rng) => {
      fillNoise(p, rng, 0x565656, 6);
      for (let cy = 0; cy < 3; cy++) {
        for (let cx = 0; cx < 3; cx++) {
          const x0 = cx * 5 + ((rng() * 2) | 0);
          const y0 = cy * 5 + ((rng() * 2) | 0);
          const w = 4 + ((rng() * 2) | 0);
          const h = 4 + ((rng() * 2) | 0);
          const base = jitter(0x7e7e7e, rng, 10);
          for (let y = y0; y < y0 + h; y++) {
            for (let x = x0; x < x0 + w; x++) {
              const corner = (x === x0 || x === x0 + w - 1) && (y === y0 || y === y0 + h - 1);
              if (!corner) p.set(x, y, jitter(base, rng, 6));
            }
          }
          for (let x = x0 + 1; x < x0 + w - 1; x++) p.set(x, y0, 0x909090);
        }
      }
    },
    sand: (p, rng) => {
      fillNoise(p, rng, 0xdbd3a0, 9);
      blob(p, rng, 0xc7be8b, 10, 2);
      blob(p, rng, 0xe8e2b4, 6, 2);
    },
    log_side: (p, rng) => {
      fillNoise(p, rng, 0x6b5330, 8);
      for (const x of [0, 3, 7, 10, 14]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.85) p.set(x, y, jitter(0x543f24, rng, 6));
      }
      blob(p, rng, 0x7c623c, 6, 4);
    },
    log_top: (p, rng) => {
      fillNoise(p, rng, 0xb8945f, 6);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          if (d >= 6.5) p.set(x, y, jitter(0x554126, rng, 6));
          else if ((d | 0) % 3 === 1) p.set(x, y, jitter(0x9c7f4e, rng, 5));
        }
      }
      p.set(7, 7, 0x8a6c3e);
      p.set(8, 8, 0x8a6c3e);
    },
    oak_planks: (p, rng) => {
      fillNoise(p, rng, 0x9c7f4e, 7);
      for (const y of [3, 7, 11, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x66502e, rng, 4));
      const joints = [4, 11, 2, 9];
      for (let r = 0; r < 4; r++) {
        for (let y = r * 4; y < r * 4 + 3; y++) p.set(joints[r], y, 0x6b5533);
      }
      for (let i = 0; i < 10; i++) {
        const y = (rng() * TILE) | 0;
        const x = (rng() * 12) | 0;
        const len = 3 + ((rng() * 4) | 0);
        for (let k = 0; k < len; k++) if (y % 4 !== 3) p.set(x + k, y, 0xab8d5a);
      }
    },
    oak_leaves: (p, rng) => {
      p.clear();
      // 灰度画：群系色由 shader 调制（tint 方块）
      const tones = [0x2f5f1c, 0x3f7a24, 0x4f8f2c, 0x5aa236].map(gray);
      // 4×4 的叶簇：同一簇内色调统一，边缘随机镂空，整体不再是椒盐噪声
      for (let cy = 0; cy < 4; cy++) {
        for (let cx = 0; cx < 4; cx++) {
          const base = tones[(rng() * tones.length) | 0];
          for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
              const edge = x === 0 || y === 0 || x === 3 || y === 3;
              if (edge && rng() < 0.1) continue;
              p.set(cx * 4 + x, cy * 4 + y, jitter(base, rng, 7));
            }
          }
          if (rng() < 0.55) {
            p.set(cx * 4 + 1 + ((rng() * 2) | 0), cy * 4 + 1 + ((rng() * 2) | 0), jitter(gray(0x6fb545), rng, 8));
          }
        }
      }
      // 少量透光孔与底部暗部
      for (let i = 0; i < 6; i++) {
        p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0, 0);
      }
      for (let x = 0; x < TILE; x++) {
        if (rng() < 0.35) p.set(x, 15, jitter(gray(0x2a5418), rng, 6));
      }
    },
    glass: (p) => {
      p.clear();
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xdceff2, 235);
        p.set(i, 15, 0xdceff2, 235);
        p.set(0, i, 0xdceff2, 235);
        p.set(15, i, 0xdceff2, 235);
      }
      p.set(11, 3, 0xffffff, 150);
      p.set(12, 4, 0xffffff, 130);
      p.set(13, 5, 0xffffff, 110);
      p.set(3, 10, 0xffffff, 120);
      p.set(4, 11, 0xffffff, 100);
    },
    bricks: (p, rng) => {
      fillNoise(p, rng, 0xbfb7ae, 4);
      for (let r = 0; r < 4; r++) {
        const y0 = r * 4;
        const off = (r % 2) * 4;
        for (let bx = -off; bx < TILE; bx += 8) {
          const base = jitter(0x9c5638, rng, 9);
          for (let y = y0; y < y0 + 3; y++) {
            for (let x = bx; x < bx + 7; x++) {
              if (x >= 0 && x < TILE) p.set(x, y, jitter(base, rng, 5));
            }
          }
        }
      }
    },
    water: (p, rng) => {
      fillNoise(p, rng, 0x3569d1, 7);
      for (let i = 0; i < 8; i++) {
        const y = (rng() * TILE) | 0;
        const x = (rng() * 10) | 0;
        const len = 4 + ((rng() * 5) | 0);
        for (let k = 0; k < len; k++) p.set(x + k, y, jitter(0x4b86e8, rng, 5));
      }
      for (let i = 0; i < 3; i++) {
        const y = 2 + ((rng() * 12) | 0);
        const x = 2 + ((rng() * 10) | 0);
        p.set(x, y, jitter(0x274f9f, rng, 4));
      }
    },
    bedrock: (p, rng) => {
      fillNoise(p, rng, 0x575757, 18);
      blob(p, rng, 0x333333, 10, 7);
      blob(p, rng, 0x777777, 8, 6);
    },
    glowstone: (p, rng) => {
      fillNoise(p, rng, 0x9c7440, 10);
      blob(p, rng, 0x6e5230, 5, 4);
      for (let i = 0; i < 11; i++) {
        const x = 1 + ((rng() * 13) | 0);
        const y = 1 + ((rng() * 13) | 0);
        p.set(x, y, 0xffc868);
        p.set(x + 1, y, 0xffc868);
        p.set(x, y + 1, 0xffc868);
        p.set(x + 1, y + 1, 0xffe9a8);
      }
    },
    snow: (p, rng) => {
      fillNoise(p, rng, 0xf2fafa, 3);
      blob(p, rng, 0xe4efef, 6, 2);
    },
    // 薄雪层（P4-G）：比雪块略亮、颗粒更细，让 1/8 薄壳在雪原上仍能读出「一层」
    snow_layer: (p, rng) => {
      fillNoise(p, rng, 0xf7fcfd, 2);
      blob(p, rng, 0xeaf4f6, 4, 2);
      for (let i = 0; i < 10; i++) {
        const x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        p.set(x, y, jitter(0xffffff, rng, 4));
      }
    },
    tnt_side: (p, rng) => {
      redTnt(p, rng);
      rect(p, 0, 3, TILE, 7, 0xe5dcc8);
      for (let x = 0; x < TILE; x++) {
        p.set(x, 3, jitter(0xcfc4ac, rng, 4));
        p.set(x, 9, jitter(0xcfc4ac, rng, 4));
      }
      drawText(p, 'TNT', 2, 4, 0x2b2b2b);
      for (let x = 0; x < TILE; x++) {
        p.set(x, 2, 0xa83512);
        p.set(x, 10, 0xa83512);
      }
    },
    tnt_top: (p, rng) => {
      redTnt(p, rng);
      rect(p, 3, 3, 10, 10, 0xc9c2b4);
      for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0xc9c2b4, rng, 5));
      rect(p, 6, 6, 4, 4, 0x4a4a4a);
      p.set(7, 7, 0x2b2b2b);
      p.set(8, 8, 0x2b2b2b);
    },
    tnt_bottom: (p, rng) => {
      redTnt(p, rng);
      rect(p, 3, 3, 10, 10, 0x8a8478);
      for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0x8a8478, rng, 5));
    },
    tall_grass: (p, rng) => {
      p.clear();
      for (let i = 0; i < 6; i++) {
        const x0 = 2 + i * 2 + (((rng() * 2) | 0) - 1);
        const h = 6 + ((rng() * 7) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.45 + i) * 0.9);
          p.set(x, y, gray(k === h - 1 ? 0x93c45e : i % 2 ? 0x6fa03e : 0x82b44e));
        }
      }
    },
    poppy: (p, rng) => {
      p.clear();
      for (let y = 8; y < 16; y++) p.set(7, y, 0x3e7a22);
      p.set(5, 12, 0x4c8f2b);
      p.set(6, 12, 0x4c8f2b);
      p.set(9, 11, 0x4c8f2b);
      for (let y = 3; y < 8; y++) for (let x = 5; x < 11; x++) p.set(x, y, jitter(0xd0342c, rng, 7));
      p.set(5, 3, 0);
      p.set(10, 3, 0);
      p.set(5, 7, 0);
      p.set(10, 7, 0);
      p.set(7, 4, 0x7a1f1a);
      p.set(8, 4, 0x7a1f1a);
      p.set(7, 5, 0x2b1a12);
      p.set(6, 3, 0xe8503f);
      p.set(9, 3, 0xe8503f);
    },
    dandelion: (p, rng) => {
      p.clear();
      for (let y = 9; y < 16; y++) p.set(7, y, 0x3e7a22);
      p.set(9, 12, 0x4c8f2b);
      p.set(5, 13, 0x4c8f2b);
      for (let y = 4; y < 8; y++) for (let x = 5; x < 10; x++) p.set(x, y, jitter(0xf7d442, rng, 6));
      p.set(5, 4, 0);
      p.set(9, 4, 0);
      p.set(5, 7, 0);
      p.set(9, 7, 0);
      p.set(7, 5, 0xe0a828);
      p.set(6, 4, 0xffe873);
    },
    // ---- 生存模式物品（透明底扁平精灵） ----
    apple: (p, rng) => {
      p.clear();
      for (let y = 4; y < 16; y++) {
        for (let x = 3; x < 14; x++) {
          const dx = x - 8,
            dy = (y - 10) * 0.92;
          const d = dx * dx + dy * dy;
          if (d > 22) continue;
          let hex = jitter(0xb5352c, rng, 10);
          if (dx * 0.6 + dy < -7) hex = jitter(0xd8524a, rng, 8);
          if (d > 16) hex = jitter(0x7e1d18, rng, 8);
          p.set(x, y, hex);
        }
      }
      p.set(6, 8, 0xf5b3a2);
      p.set(6, 9, 0xd98a76);
      p.set(8, 2, 0x5a3b1c);
      p.set(8, 3, 0x6b4823);
      p.set(9, 3, 0x5a3b1c);
      p.set(10, 2, 0x3f7a24);
      p.set(11, 2, 0x4d8f2c);
      p.set(11, 3, 0x3f7a24);
    },
    porkchop: (p, rng) => {
      p.clear();
      for (let y = 3; y < 16; y++) {
        for (let x = 3; x < 14; x++) {
          if (Math.abs(y - 9 - (x - 8) * 0.22) > 5.2) continue;
          p.set(x, y, jitter(0xe79aa0, rng, 9));
        }
      }
      for (let x = 4; x < 13; x++) {
        p.set(x, 4, 0xfbe3de);
        p.set(x, 5, 0xf3cdc8);
      }
      for (let i = 0; i < 5; i++) {
        const y = 6 + i * 2;
        for (let x = 4; x < 13; x++) if (rng() < 0.55) p.set(x, y, jitter(0xc96b73, rng, 6));
      }
      p.set(11, 12, 0xb05360);
      p.set(12, 12, 0xb05360);
      p.set(12, 13, 0x9a4652);
    },
    // 矿石：石头底纹 + 彩色矿斑。追加在末尾，不影响已有纹理的图集索引
    coal_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0x2a2a2a, 7, 5);
      blob(p, rng, 0x111111, 4, 3);
    },
    iron_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0xc4865a, 6, 5);
      blob(p, rng, 0xe0b183, 4, 3);
    },
    gold_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0xe8b93f, 6, 5);
      blob(p, rng, 0xffdc76, 4, 3);
    },
    diamond_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0x35b9c4, 6, 5);
      blob(p, rng, 0x8ff0ef, 4, 3);
    },
    // 光源方块：火把 / 南瓜灯
    torch: (p, rng) => {
      p.clear();
      // 4px 宽的木棍，远处和 48px 图标都能看清
      for (let y = 7; y < 16; y++) {
        p.set(6, y, 0x4a3018);
        p.set(7, y, 0x6b4a2a);
        p.set(8, y, 0x7d5a34);
        p.set(9, y, 0x4a3018);
      }
      // 火焰：下宽上窄
      for (let y = 4; y <= 7; y++) {
        const w = y <= 5 ? 1 : 2;
        for (let x = 7 - w; x <= 8 + w; x++) {
          p.set(x, y, jitter(y <= 5 ? 0xffd95e : 0xff9a2a, rng, 12));
        }
      }
      p.set(7, 4, 0xfff6d0);
      p.set(8, 4, 0xffe58a);
      p.set(7, 3, 0xffe58a);
      p.set(8, 3, 0xffb83a);
      p.set(6, 7, 0x8a4a12);
      p.set(9, 7, 0x8a4a12);
    },
    pumpkin_top: (p, rng) => {
      fillNoise(p, rng, 0xd97318, 10);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          if (d > 6.5) p.set(x, y, jitter(0xa9530d, rng, 6));
          else if ((d | 0) % 3 === 1) p.set(x, y, jitter(0xeb8b28, rng, 6));
        }
      }
      rect(p, 7, 6, 2, 3, 0x3f7a24);
      p.set(7, 5, 0x2f5c1b);
      p.set(8, 5, 0x2f5c1b);
    },
    pumpkin_bottom: (p, rng) => {
      fillNoise(p, rng, 0xc46714, 9);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          if (d > 6.5) p.set(x, y, jitter(0x9c4a0c, rng, 6));
          else if ((d | 0) % 4 === 2) p.set(x, y, jitter(0xd97a1e, rng, 6));
        }
      }
    },
    pumpkin_face: (p, rng) => {
      fillNoise(p, rng, 0xd97318, 10);
      for (const x of [2, 6, 10, 14]) {
        for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0xb85c10, rng, 5));
      }
      // 雕刻的眼睛与锯齿嘴（内部暖色表示灯光）
      rect(p, 3, 5, 3, 2, 0x2a1608);
      rect(p, 10, 5, 3, 2, 0x2a1608);
      p.set(4, 5, 0xffcc55);
      p.set(11, 5, 0xffcc55);
      for (let x = 3; x <= 12; x++) p.set(x, 10, 0x2a1608);
      p.set(4, 9, 0x2a1608);
      p.set(7, 9, 0x2a1608);
      p.set(10, 9, 0x2a1608);
      p.set(5, 11, 0x2a1608);
      p.set(8, 11, 0x2a1608);
      p.set(11, 11, 0x2a1608);
      p.set(4, 6, 0xffd166);
      p.set(11, 6, 0xffd166);
    },
    // ---- 追加建材 ----
    stone_bricks: (p, rng) => {
      fillNoise(p, rng, 0x5e5e61, 5); // 砖缝底色
      const brickRect = (x0: number, y0: number, w: number, h: number) => {
        for (let y = y0; y < y0 + h; y++) {
          for (let x = x0; x < x0 + w; x++) {
            if (x >= TILE || y >= TILE) continue;
            p.set(x, y, jitter(0x7a7a7e, rng, 7));
          }
        }
        // 顶边受光
        for (let x = x0; x < x0 + w && x < TILE; x++) p.set(x, y0, jitter(0x8d8d91, rng, 5));
      };
      // 上下两行砖，竖缝错开
      brickRect(0, 1, 7, 6);
      brickRect(9, 1, 7, 6);
      brickRect(0, 9, 3, 6);
      brickRect(5, 9, 6, 6);
      brickRect(13, 9, 3, 6);
    },
    mossy_cobblestone: (p, rng) => {
      // 先铺圆石，再盖苔藓
      fillNoise(p, rng, 0x565656, 6);
      for (let cy = 0; cy < 3; cy++) {
        for (let cx = 0; cx < 3; cx++) {
          const x0 = cx * 5 + ((rng() * 2) | 0);
          const y0 = cy * 5 + ((rng() * 2) | 0);
          const w = 4 + ((rng() * 2) | 0);
          const h = 4 + ((rng() * 2) | 0);
          const base = jitter(0x7e7e7e, rng, 10);
          for (let y = y0; y < y0 + h; y++) {
            for (let x = x0; x < x0 + w; x++) {
              if (x >= TILE || y >= TILE) continue;
              const corner = (x === x0 || x === x0 + w - 1) && (y === y0 || y === y0 + h - 1);
              if (!corner) p.set(x, y, jitter(base, rng, 6));
            }
          }
        }
      }
      blob(p, rng, 0x4e7a30, 10, 5);
      blob(p, rng, 0x6a9440, 7, 4);
      for (let i = 0; i < 14; i++) {
        p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x3f6a26, rng, 8));
      }
    },
    obsidian: (p, rng) => {
      fillNoise(p, rng, 0x17121f, 7);
      blob(p, rng, 0x0d0a14, 6, 7);
      // 紫色晶纹与亮点
      for (let i = 0; i < 5; i++) {
        let x = 2 + ((rng() * 11) | 0);
        let y = 1 + ((rng() * 12) | 0);
        for (let k = 0; k < 5; k++) {
          p.set(x, y, jitter(0x3b2b5e, rng, 8));
          p.set(x + 1, y, jitter(0x2a1f45, rng, 6));
          x += ((rng() * 3) | 0) - 1;
          y += ((rng() * 3) | 0) - 1;
        }
      }
      for (let i = 0; i < 6; i++) {
        p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), 0x6a5aa0);
      }
    },
    gravel: (p, rng) => {
      fillNoise(p, rng, 0x8b857c, 11);
      blob(p, rng, 0x6d675e, 9, 5);
      blob(p, rng, 0xa59e93, 7, 4);
      // 几颗分明的碎石子
      for (let i = 0; i < 6; i++) {
        const x = 1 + ((rng() * 13) | 0);
        const y = 1 + ((rng() * 13) | 0);
        const c = jitter(0x76705f, rng, 9);
        p.set(x, y, c);
        p.set(x + 1, y, c);
        p.set(x, y + 1, c);
        p.set(x + 1, y + 1, c);
      }
    },
    sandstone: (p, rng) => {
      fillNoise(p, rng, 0xdcd3a1, 6);
      blob(p, rng, 0xcfc48e, 6, 4);
      // 层理：横向浅色带 + 细缝
      for (const y of [0, 1, 5, 6, 12, 13]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.8) p.set(x, y, jitter(0xe6dfb5, rng, 5));
      }
      for (const y of [4, 11]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xbcb183, rng, 5));
      }
      for (let i = 0; i < 10; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xc9be86, rng, 6));
    },
    ice: (p, rng) => {
      p.clear();
      // 半透明冰体
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x9ecdf0, rng, 10), 205);
      }
      // 白色裂纹
      for (let i = 0; i < 4; i++) {
        let x = (rng() * 14) | 0;
        let y = (rng() * 14) | 0;
        for (let k = 0; k < 7; k++) {
          p.set(x, y, 0xeaf6ff, 245);
          x += ((rng() * 3) | 0) - 1;
          y += ((rng() * 3) | 0) - 1;
        }
      }
      for (let i = 0; i < 4; i++) {
        p.set(1 + ((rng() * 13) | 0), 1 + ((rng() * 13) | 0), 0xffffff, 235);
      }
    },
    spruce_planks: (p, rng) => {
      fillNoise(p, rng, 0x6b4f2e, 6);
      for (const y of [3, 7, 11, 15]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x4a361f, rng, 4));
      }
      const joints = [5, 12, 3, 9];
      for (let r = 0; r < 4; r++) {
        for (let y = r * 4; y < r * 4 + 3; y++) p.set(joints[r], y, 0x553f24);
      }
      for (let i = 0; i < 9; i++) {
        const y = (rng() * TILE) | 0;
        const x = (rng() * 13) | 0;
        const len = 2 + ((rng() * 4) | 0);
        for (let k = 0; k < len; k++) if (y % 4 !== 3) p.set(x + k, y, 0x7d5c37);
      }
    },
    birch_planks: (p, rng) => {
      fillNoise(p, rng, 0xd6c9a0, 6);
      for (const y of [3, 7, 11, 15]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xb3a478, rng, 4));
      }
      const joints = [9, 4, 13, 6];
      for (let r = 0; r < 4; r++) {
        for (let y = r * 4; y < r * 4 + 3; y++) p.set(joints[r], y, 0xa89a70);
      }
      // 白桦特有的深色小斑
      for (let i = 0; i < 5; i++) {
        const x = (rng() * 14) | 0;
        const y = (rng() * 14) | 0;
        p.set(x, y, 0x6e6350);
        p.set(x + 1, y, 0x6e6350);
      }
      for (let i = 0; i < 8; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0xefe6c6);
    },
    crafting_top: (p, rng) => {
      fillNoise(p, rng, 0x9c7f4e, 7);
      // 3×3 网格缝
      for (const g of [5, 10]) {
        for (let i = 0; i < TILE; i++) {
          p.set(g, i, 0x5f4a2a);
          p.set(i, g, 0x5f4a2a);
        }
      }
      for (const g of [6, 11]) {
        for (let i = 0; i < TILE; i++) {
          if (rng() < 0.7) {
            p.set(g, i, 0x74592f);
            p.set(i, g, 0x74592f);
          }
        }
      }
      // 每格内一点木纹
      for (let cy = 0; cy < 3; cy++) {
        for (let cx = 0; cx < 3; cx++) {
          const x = cx * 5 + 2;
          const y = cy * 5 + 2;
          p.set(x, y, 0xab8d5a);
          if (rng() < 0.6) p.set(x + 1, y + 1, 0x8a6f42);
        }
      }
    },
    crafting_side: (p, rng) => {
      fillNoise(p, rng, 0x9c7f4e, 7);
      for (const y of [3, 7]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x66502e, rng, 4));
      }
      // 下半是工具挂板
      rect(p, 0, 8, TILE, 8, 0x7d5f36);
      for (let x = 0; x < TILE; x++) p.set(x, 8, 0x5f4a2a);
      // 锤子（左）
      rect(p, 3, 10, 2, 4, 0xb7a98d);
      rect(p, 2, 10, 4, 1, 0x8f8471);
      // 锯（右）
      for (let i = 0; i < 5; i++) {
        p.set(9 + i, 10 + i, 0xc9c1b4);
        p.set(9 + i, 11 + i, 0x8f8471);
      }
      rect(p, 13, 9, 2, 2, 0x6e5a3a);
    },
    // ---- 追加植物 ----
    red_mushroom: (p, rng) => {
      p.clear();
      for (let y = 9; y < 16; y++) {
        p.set(7, y, 0xe8e2d2);
        p.set(8, y, 0xd8d2c0);
      }
      // 菌盖
      for (let y = 4; y <= 9; y++) {
        const w = y >= 8 ? 5 : y >= 6 ? 4 : 3;
        for (let x = 8 - w; x <= 7 + w; x++) {
          if (x < 0 || x >= TILE) continue;
          p.set(x, y, jitter(y <= 5 ? 0xd8483a : 0xc93a2e, rng, 8));
        }
      }
      for (let x = 3; x <= 12; x++) p.set(x, 9, 0xe8d8c8);
      // 白色斑点
      for (const [x, y] of [
        [5, 6],
        [9, 5],
        [11, 7],
        [4, 8],
      ]) {
        p.set(x, y, 0xf2f0e8);
        p.set(x + 1, y, 0xf2f0e8);
      }
    },
    brown_mushroom: (p, rng) => {
      p.clear();
      for (let y = 10; y < 16; y++) {
        p.set(7, y, 0xe8e2d2);
        p.set(8, y, 0xd8d2c0);
      }
      for (let y = 5; y <= 10; y++) {
        const w = y >= 9 ? 5 : y >= 7 ? 4 : 3;
        for (let x = 8 - w; x <= 7 + w; x++) {
          if (x < 0 || x >= TILE) continue;
          const edge = y >= 9 || x <= 8 - w || x >= 7 + w;
          p.set(x, y, jitter(edge ? 0xa87848 : 0x9c6b3f, rng, 7));
        }
      }
      for (let x = 4; x <= 11; x++) p.set(x, 10, 0xd8c8b0);
      for (const [x, y] of [
        [6, 7],
        [10, 6],
        [8, 8],
      ])
        p.set(x, y, 0xb98a55);
    },
    dead_bush: (p, rng) => {
      p.clear();
      // 主干
      for (let y = 8; y < 16; y++) p.set(7, y, 0x6b4a2a);
      p.set(8, 14, 0x6b4a2a);
      // 分叉细枝
      for (let i = 0; i < 7; i++) {
        let x = 7 + (((rng() * 3) | 0) - 1);
        let y = 8 + ((rng() * 5) | 0);
        const dx = rng() < 0.5 ? -1 : 1;
        for (let k = 0; k < 4 + ((rng() * 3) | 0); k++) {
          p.set(x, y, rng() < 0.7 ? 0x7d5732 : 0x5f411f);
          x += rng() < 0.65 ? dx : ((rng() * 3) | 0) - 1;
          y -= 1;
          if (x < 1 || x > 14 || y < 1) break;
        }
      }
      for (let i = 0; i < 3; i++) p.set(6 + ((rng() * 3) | 0), 7, 0x5f411f);
    },
    // ---- v1.4.0 追加矿石 / 地表 / 植物 ----
    copper_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0xb87333, 6, 5);
      blob(p, rng, 0xe08a4b, 4, 3);
    },
    emerald_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0x1fae62, 6, 5);
      blob(p, rng, 0x6ef0a8, 4, 3);
    },
    lapis_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0x2a52b8, 6, 5);
      blob(p, rng, 0x5c86e8, 4, 3);
    },
    redstone_ore: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0xb3271f, 7, 5);
      blob(p, rng, 0xe8554a, 5, 3);
    },
    clay: (p, rng) => {
      fillNoise(p, rng, 0xa2a6b4, 7);
      blob(p, rng, 0x8f93a2, 8, 4);
      blob(p, rng, 0xb6bac8, 6, 3);
      for (let y = 0; y < TILE; y += 5) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.5) p.set(x, y, jitter(0x969aa8, rng, 5));
      }
    },
    podzol_top: (p, rng) => {
      fillNoise(p, rng, 0x6b4a2c, 10);
      blob(p, rng, 0x8a5a2e, 9, 4);
      blob(p, rng, 0x9c6a38, 6, 3);
      blob(p, rng, 0x4f3720, 5, 3);
    },
    podzol_side: (p, rng) => {
      dirt(p, rng);
      for (let x = 0; x < TILE; x++) {
        const depth = 3 + ((rng() * 3) | 0);
        for (let y = 0; y < depth; y++) p.set(x, y, jitter(0x6b4a2c, rng, 8));
        if (rng() < 0.4) p.set(x, depth, jitter(0x5a3c22, rng, 6));
      }
    },
    granite: (p, rng) => {
      stoneBase(p, rng);
      blob(p, rng, 0x9a6b62, 10, 3);
      blob(p, rng, 0xb0867c, 6, 2);
      for (let i = 0; i < 10; i++) {
        p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x8a5a52, rng, 8));
      }
    },
    cactus: (p, rng) => {
      fillNoise(p, rng, 0x3f7a2f, 8);
      // 纵向棱线与浅色小刺
      for (const x of [0, 1, 7, 8, 14, 15]) {
        for (let y = 0; y < TILE; y++) {
          p.set(x, y, jitter(x % 7 === 0 ? 0x2c5a22 : 0x35682a, rng, 5));
        }
      }
      for (let i = 0; i < 12; i++) {
        const x = 2 + ((rng() * 12) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, 0xe8e8c8);
        if (rng() < 0.4) p.set(x, y - 1, 0xf5f5d8);
      }
    },
    sugar_cane: (p, rng) => {
      p.clear();
      for (const x0 of [3, 6, 10, 13]) {
        const top = 1 + ((rng() * 3) | 0);
        for (let y = top; y < TILE; y++) {
          const node = y % 5 === 0;
          p.set(x0, y, jitter(node ? 0xd8e8a0 : 0x9fd06a, rng, 7));
          p.set(x0 + 1, y, jitter(node ? 0xb8cc80 : 0x7fb04e, rng, 6));
        }
        // 一两片斜叶
        const ly = 4 + ((rng() * 8) | 0);
        p.set(x0 - 1, ly, 0x8fc45e);
        p.set(x0 + 2, ly + 2, 0x8fc45e);
      }
    },
    fern: (p, rng) => {
      p.clear();
      for (let i = 0; i < 5; i++) {
        const x0 = 3 + i * 2;
        const h = 5 + ((rng() * 8) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.6 + i) * 1.2);
          p.set(x, y, gray(k === h - 1 ? 0x8fbe57 : i % 2 ? 0x4f8f2c : 0x5aa236));
          if (k > 2 && k % 2 === 0) {
            p.set(x - 1, y, gray(0x3f7a24));
            p.set(x + 1, y, gray(0x3f7a24));
          }
        }
      }
    },
    // ---- v1.4.1 植物大扩充：花卉 ----
    bluebell: flowerPainter(0x4a5ad0, 0x8a9af0, 0xfff0a0, 'bell', 0x3e7a22, 2),
    allium: flowerPainter(0x9a4ac8, 0xd09af0, 0xfff0c0, 'sphere', 0x3e7a22, 1),
    azure_bluet: flowerPainter(0xeef0e6, 0xffffff, 0xe8c84a, 'bluet', 0x3e7a22, 4),
    oxeye_daisy: flowerPainter(0xf5f5ea, 0xffffff, 0xf0d24a, 'daisy', 0x3e7a22, 3),
    cornflower: flowerPainter(0x3f5fd0, 0x7a9af0, 0x2a3f9a, 'cluster', 0x3e7a22, 4),
    lily_of_the_valley: (p, rng) => {
      p.clear();
      // 拱形花茎，末端垂着几枚白色小铃
      let x = 4;
      for (let y = 15; y >= 5; y--) {
        p.set(x, y, 0x3e7a22);
        if (y < 11 && y % 2 === 0) x += 1;
      }
      for (const [bx, by] of [
        [5, 12],
        [7, 10],
        [9, 8],
        [11, 7],
      ]) {
        p.set(bx, by, 0xf2f5e8);
        p.set(bx + 1, by, 0xe0e8d0);
        p.set(bx, by + 1, 0xd8e0c8);
      }
      leaves(p, 6, 13, 0x4c8f2b);
      if (rng() < 0.5) p.set(10, 6, 0xffffff);
    },
    tulip_red: flowerPainter(0xd0342c, 0xf06a52, 0x7a1f1a, 'cup'),
    tulip_orange: flowerPainter(0xe8862a, 0xf8b05a, 0x9a4a12, 'cup'),
    tulip_white: flowerPainter(0xe8e6d8, 0xf8f8f0, 0xc8b878, 'cup'),
    tulip_pink: flowerPainter(0xe08ab0, 0xf8bcd4, 0xb0507a, 'cup'),
    sunflower: (p, rng) => {
      p.clear();
      // 高茎 + 两片大叶
      stem(p, 7, 7, 15, 0x4a7a2a);
      stem(p, 8, 8, 15, 0x3f6a24);
      leaves(p, 7, 12, 0x4f8f2c);
      leaves(p, 7, 9, 0x5aa236);
      // 花盘：外圈金黄花瓣 + 中央棕色籽盘
      for (let y = 1; y <= 8; y++) {
        for (let x = 3; x <= 12; x++) {
          const dx = (x - 7.5) / 4.6,
            dy = (y - 4.5) / 4;
          const d = dx * dx + dy * dy;
          if (d > 1) continue;
          p.set(x, y, jitter(d > 0.52 ? 0xf0c22a : 0x6b4220, rng, 9));
        }
      }
      p.set(7, 4, 0x8a5a2a);
      p.set(8, 5, 0x8a5a2a);
    },
    lilac: bushPainter(0x3f6a2f, 0x4f8a3a, 0xa070d0, 0xc49ae8),
    rose_bush: bushPainter(0x35682a, 0x4f8a3a, 0xc0342c, 0xf06a5a),
    peony: bushPainter(0x3f6a2f, 0x5a8a3a, 0xe08aa8, 0xf8bcd4),
    tall_fern: (p, rng) => {
      p.clear();
      for (let i = 0; i < 6; i++) {
        const x0 = 2 + i * 2;
        const h = 8 + ((rng() * 7) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.5 + i) * 1.3);
          p.set(x, y, gray(k === h - 1 ? 0x7aa84a : i % 2 ? 0x356822 : 0x447a2a));
          if (k > 2 && k % 2 === 0) {
            p.set(x - 1, y, gray(0x2a5418));
            p.set(x + 1, y, gray(0x2a5418));
          }
        }
      }
    },
    // ---- 攀爬 / 水生 / 洞穴植物 ----
    vine: (p, rng) => {
      p.clear();
      for (const x0 of [2, 5, 9, 12]) {
        let x = x0;
        const top = (rng() * 4) | 0;
        for (let y = top; y < TILE; y++) {
          p.set(x, y, jitter(gray(y % 4 === 0 ? 0x4f8f2c : 0x35682a), rng, 6));
          if (rng() < 0.22) x += rng() < 0.5 ? -1 : 1;
          if (y % 4 === 1) {
            p.set(x - 1, y, gray(0x3f7a24));
            p.set(x + 1, y, gray(0x4f8f2c));
          }
        }
      }
    },
    lily_pad: (p, rng) => {
      p.clear();
      // 扁圆叶片 + 右侧缺口
      for (let y = 8; y <= 14; y++) {
        for (let x = 1; x <= 14; x++) {
          const dx = (x - 7.5) / 6.2,
            dy = (y - 11.5) / 2.9;
          if (dx * dx + dy * dy > 1) continue;
          if (x >= 7 && x <= 8 && y >= 10) continue;
          p.set(x, y, jitter((x + y) % 3 === 0 ? 0x4f8f2c : 0x3f7a2f, rng, 6));
        }
      }
      // 一朵粉色睡莲花
      p.set(4, 7, 0xe8a0c0);
      p.set(5, 7, 0xf0c0d8);
      p.set(4, 6, 0xd080a8);
      p.set(6, 6, 0xe8a0c0);
    },
    seagrass: (p, rng) => {
      p.clear();
      for (let i = 0; i < 5; i++) {
        const x0 = 2 + i * 3;
        const h = 7 + ((rng() * 6) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          p.set(x0 + Math.round(Math.sin(k * 0.4 + i) * 0.9), y, jitter(k === h - 1 ? 0x6ad0a0 : 0x3f9a6a, rng, 7));
        }
      }
    },
    kelp: (p, rng) => {
      p.clear();
      for (const x0 of [3, 7, 11]) {
        let x = x0;
        for (let y = 15; y >= 0; y--) {
          p.set(x, y, jitter(y % 5 === 0 ? 0x8aa84a : 0x6a8a3a, rng, 7));
          p.set(x + 1, y, jitter(0x5a7a2f, rng, 6));
          if (rng() < 0.24) x += rng() < 0.5 ? -1 : 1;
          if (y % 6 === 3) {
            p.set(x - 1, y, 0x7a9a42);
            p.set(x + 2, y, 0x7a9a42);
          }
        }
      }
    },
    bamboo: (p, rng) => {
      p.clear();
      for (const x0 of [3, 7, 11]) {
        const top = 1 + ((rng() * 4) | 0);
        for (let y = top; y < TILE; y++) {
          const node = y % 5 === 0;
          p.set(x0, y, jitter(node ? 0xb8d878 : 0x7aa84a, rng, 8));
          p.set(x0 + 1, y, jitter(node ? 0x8fb05a : 0x5a8a34, rng, 6));
        }
        const ly = 3 + ((rng() * 5) | 0);
        p.set(x0 - 1, ly, 0x9ac860);
        p.set(x0 - 2, ly + 1, 0x7aa84a);
        p.set(x0 + 2, ly + 2, 0x9ac860);
      }
    },
    glow_lichen: (p, rng) => {
      p.clear();
      for (let i = 0; i < 22; i++) {
        let x = (rng() * TILE) | 0;
        let y = (rng() * TILE) | 0;
        const base = rng() < 0.4 ? 0x9ff0d8 : 0x4fd0b0;
        for (let k = 0; k < 3 + ((rng() * 4) | 0); k++) {
          p.set(x, y, jitter(base, rng, 10));
          x += ((rng() * 3) | 0) - 1;
          y += ((rng() * 3) | 0) - 1;
        }
      }
    },
    moss_carpet: (p, rng) => {
      p.clear();
      for (let i = 0; i < 9; i++) {
        const x0 = (rng() * 14) | 0;
        const w = 2 + ((rng() * 3) | 0);
        const h = 2 + ((rng() * 3) | 0);
        for (let y = 16 - h; y < TILE; y++) {
          for (let x = x0; x < x0 + w; x++) {
            if (rng() < 0.15) continue;
            p.set(x, y, jitter(rng() < 0.4 ? 0x7ab04a : 0x5a8f3a, rng, 8));
          }
        }
      }
    },
    // ---- 小麦与浆果：生长阶段用不同纹理表达 ----
    wheat_seedling: cropPainter(0x6fa03e, 0x93c45e, 4, false),
    wheat_growing: cropPainter(0x7fa84e, 0xb8d878, 8, false),
    wheat: cropPainter(0xc8a840, 0xf0d878, 12, true),
    sweet_berry_bush: bushPainter(0x3f6a2f, 0x4f8a3a, 0x6a9a4a, 0x8aba60),
    sweet_berry_bush_ripe: bushPainter(0x3f6a2f, 0x4f8a3a, 0xd03848, 0xf06a70),
    pumpkin_stem: (p, rng) => {
      p.clear();
      curlStem(p, 7, 3, 15, 0x4a7a2a, rng);
      for (const [x, y] of [
        [5, 8],
        [9, 10],
        [4, 12],
        [10, 6],
      ]) {
        p.set(x, y, 0x5aa236);
        p.set(x + 1, y, 0x3f7a24);
      }
    },
    // ---- 树苗与树种 ----
    oak_sapling: saplingPainter(0x3f7a24, 0x5aa236),
    birch_sapling: saplingPainter(0x6a8a34, 0x8ab04a, 0xd8d0b8),
    spruce_sapling: saplingPainter(0x2a5a32, 0x3f7a44),
    birch_log_side: logSidePainter(0xd8d0b8, 0x8a8068, 0xf0e8d0, true),
    birch_log_top: logTopPainter(0xd8c9a0, 0xb3a478, 0x8a8068),
    birch_leaves: leavesPainter([0x5a7a2a, 0x6a8a34, 0x7aa040, 0x8ab04a]),
    spruce_log_side: logSidePainter(0x4a3520, 0x2e1f12, 0x6a4a2a),
    spruce_log_top: logTopPainter(0x7a5a34, 0x5a3f24, 0x3a2a18),
    spruce_leaves: leavesPainter([0x1f4a2a, 0x2a5a32, 0x35683a, 0x3f7a44]),
    // ---- 种植物品 ----
    wheat_seeds: (p, rng) => {
      p.clear();
      for (const [x, y] of [
        [4, 9],
        [8, 7],
        [11, 10],
        [6, 12],
        [9, 12],
        [5, 7],
      ]) {
        p.set(x, y, jitter(0xc8a840, rng, 12));
        p.set(x + 1, y, jitter(0xe0c868, rng, 10));
        p.set(x, y + 1, 0xa88830);
      }
    },
    sweet_berries: (p, rng) => {
      p.clear();
      stem(p, 8, 2, 8, 0x4a6a2a);
      p.set(6, 4, 0x5aa236);
      p.set(10, 5, 0x5aa236);
      for (const [x, y] of [
        [5, 8],
        [9, 9],
        [7, 12],
        [11, 12],
        [4, 12],
      ]) {
        const c = jitter(0xd03848, rng, 14);
        p.set(x, y, c);
        p.set(x + 1, y, c);
        p.set(x, y + 1, jitter(0xa82838, rng, 10));
        p.set(x + 1, y + 1, jitter(0xa82838, rng, 10));
        p.set(x, y, 0xf06a70);
      }
    },
    // 花蜜：金色蜜滴，用于表现「蓄能开花」的直接收益
    nectar: (p, rng) => {
      p.clear();
      // 蜜滴主体：上窄下宽的水滴形
      for (let y = 4; y <= 15; y++) {
        const half = y < 6 ? 1 : y < 12 ? 3 : 4;
        for (let x = 8 - half; x <= 7 + half; x++) {
          const dx = (x - 7.5) / (half + 0.4);
          const dy = (y - 10.5) / 5.5;
          if (dx * dx + dy * dy > 1) continue;
          const edge = dx * dx + dy * dy > 0.62;
          p.set(x, y, jitter(edge ? 0xd89018 : 0xf6c94a, rng, 9));
        }
      }
      p.set(6, 9, 0xfff3b0);
      p.set(6, 10, 0xffe58a);
      p.set(7, 8, 0xfff8d8);
      // 顶部小高光
      p.set(8, 5, 0xfff8d8);
      p.set(9, 6, 0xffe58a);
    },
    // 蜂巢：琥珀色六边形巢脾，中心一滴蜜（愿春风永续）
    honeycomb: (p, rng) => {
      p.clear();
      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const hex = (x + (y % 2 === 0 ? 0 : 1)) % 4 < 2;
          const edge = x === 2 || x === 13 || y === 2 || y === 13;
          p.set(x, y, jitter(edge ? 0xa85a12 : hex ? 0xe8a01a : 0xf0b832, rng, 8));
        }
      }
      for (const [x, y] of [
        [5, 5],
        [10, 5],
        [5, 10],
        [10, 10],
      ] as const)
        p.set(x, y, 0xffe08a);
      p.set(7, 8, 0xfff0b0);
      p.set(8, 8, 0xffd060);
    },
    // 蜂蜜：玻璃罐装蜂蜜，顶部高光（愿春风永续）
    honey: (p, rng) => {
      p.clear();
      // 罐身
      for (let y = 3; y <= 14; y++) {
        for (let x = 4; x <= 11; x++) {
          const edge = x === 4 || x === 11 || y === 3 || y === 14;
          p.set(x, y, jitter(edge ? 0xd8d8c8 : 0xe8a818, rng, 6));
        }
      }
      // 罐盖
      for (let x = 5; x <= 10; x++) p.set(x, 2, 0xb08a4a);
      // 蜜面高光
      p.set(6, 5, 0xffe890);
      p.set(7, 5, 0xfff4b8);
      p.set(9, 8, 0xf6c040);
    },
    // ---- 群系扩充纹理（追加在末尾，既有 tile 索引不变） ----
    terracotta_red: terracotta(0xb5533c, 0x8a3a28),
    terracotta_orange: terracotta(0xc46a2a, 0x9a4d1c),
    terracotta_yellow: terracotta(0xd8b24a, 0xa8862e),
    terracotta_white: terracotta(0xd8d2c4, 0xb0a898),
    terracotta_blue: terracotta(0x5a6a9e, 0x3f4a78),
    red_sand: (p, rng) => {
      fillNoise(p, rng, 0xc46a42, 9);
      blob(p, rng, 0xa85430, 10, 2);
      blob(p, rng, 0xd88058, 6, 2);
    },
    mud: (p, rng) => {
      fillNoise(p, rng, 0x4a3a2c, 10);
      blob(p, rng, 0x3a2c20, 8, 5);
      blob(p, rng, 0x5a4836, 5, 4);
    },
    dry_grass_top: (p, rng) => {
      // 灰度画：群系色由 shader 调制（tint 方块），干草偏暖黄
      fillNoise(p, rng, gray(0xb0a44e), 10);
      blob(p, rng, gray(0x9c9040), 10, 3);
      blob(p, rng, gray(0xc4b85e), 8, 3);
      for (let i = 0; i < 18; i++) {
        const x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        p.set(x, y, jitter(gray(0xd0c470), rng, 8));
      }
    },
    dry_grass_side: (p, rng) => {
      dirt(p, rng);
      for (let x = 0; x < TILE; x++) {
        const depth = 2 + ((rng() * 3) | 0);
        for (let y = 0; y < depth; y++) p.set(x, y, jitter(gray(0xb0a44e), rng, 10));
        if (rng() < 0.4) p.set(x, depth, jitter(gray(0x9c9040), rng, 8));
      }
    },
    acacia_log_side: logSidePainter(0x6e6e6a, 0x4a4a46, 0x8a8a82, true),
    acacia_log_top: logTopPainter(0x9a9a90, 0x7a7a70, 0x5a5a52),
    acacia_leaves: leavesPainter([0x5f7a34, 0x6d8a3c, 0x7a9746, 0x88a552]),
    cherry_log_side: logSidePainter(0x5a3f34, 0x3a271f, 0x7a5a4a, true),
    cherry_log_top: logTopPainter(0x8a6a58, 0x6a4c3e, 0x4a3228),
    cherry_leaves: (p, rng) => {
      p.clear();
      const tones = [0xe8a0b8, 0xf0b4c8, 0xf6c8d8, 0xdd8aa6];
      for (let cy = 0; cy < 4; cy++) {
        for (let cx = 0; cx < 4; cx++) {
          const base = tones[(rng() * tones.length) | 0];
          for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
              const edge = x === 0 || y === 0 || x === 3 || y === 3;
              if (edge && rng() < 0.2) continue;
              p.set(cx * 4 + x, cy * 4 + y, jitter(base, rng, 7));
            }
          }
        }
      }
      for (let i = 0; i < 5; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0, 0);
    },
    // ---- v1.6.0 花海扩充：温带花甸 ----
    lavender: beadSpikePainter(0x9a6ad0, 0xcaa4f0, 0x6a3f9a, 2, false),
    buttercup: bloomPainter({
      petal: 0xf2c92a,
      light: 0xffe873,
      dark: 0xc99a18,
      center: 0xd08a18,
      petals: 5,
      radiusX: 3.4,
      radiusY: 3,
      top: 7,
    }),
    forget_me_not: umbelPainter(0x6a8ae8, 0xa8c4ff, 0xfff0a8),
    marigold: bloomPainter({
      petal: 0xe88a1a,
      light: 0xf8c05a,
      dark: 0xb85f10,
      center: 0x8a4a12,
      petals: 8,
      radiusX: 4,
      radiusY: 3.6,
      top: 5,
    }),
    foxglove: foxglovePainter(0xd06aa8, 0xf0a8d0, 0x8f3f72),
    hollyhock: hollyhockPainter(0xd05a96, 0xf09ac0, 0x9a2f68, 0xffe08a),
    violet: bloomPainter({
      petal: 0x7a4ac8,
      light: 0xa87ae8,
      dark: 0x4f2a8a,
      center: 0xf0e08a,
      petals: 5,
      radiusX: 3,
      radiusY: 2.8,
      top: 7,
    }),
    // ---- 林下阴湿 ----
    wood_anemone: bloomPainter({
      petal: 0xf2f2ea,
      light: 0xffffff,
      dark: 0xc8c8bc,
      center: 0xf0c840,
      petals: 6,
      radiusX: 3.6,
      radiusY: 3.2,
      top: 7,
    }),
    wild_garlic: umbelPainter(0xf2f5e8, 0xffffff, 0xd8e8c0),
    hyacinth: beadSpikePainter(0xd06aa8, 0xf0a8d0, 0x8f3f72, 1, true),
    ivy: ivyPainter(0x35682a, 0x5aa236, 0x244a1c),
    glow_moss: glowMossPainter(0x3f8f6a, 0x6ad0a8, 0x9ff0d8),
    // ---- 针叶林 / 高山 ----
    lingonberry_bush: bushPainter(0x2f5a2a, 0x3f7a34, 0xd03848, 0xf06a70),
    snowdrop: snowdropPainter(0xf2f5e8, 0xffffff, 0x6aa84a),
    edelweiss: bloomPainter({
      petal: 0xe8e8dc,
      light: 0xf8f8f0,
      dark: 0xbfbfb0,
      center: 0xe8c840,
      petals: 8,
      radiusX: 4.6,
      radiusY: 4.2,
      top: 3,
    }),
    snow_lily: bloomPainter({
      petal: 0xe8f0f8,
      light: 0xffffff,
      dark: 0xa8c0d8,
      center: 0xf0e8a0,
      petals: 6,
      radiusX: 4.4,
      radiusY: 4.6,
      top: 2,
    }),
    crocus: crocusPainter(0x8a5ad0, 0xb08ae8, 0x5a3a9a),
    gentian: bloomPainter({
      petal: 0x2a4fc0,
      light: 0x5a86e8,
      dark: 0x1a3080,
      center: 0xc8d8ff,
      petals: 5,
      radiusX: 4,
      radiusY: 3.4,
      top: 5,
    }),
    // ---- 沙漠 / 海岸 ----
    yucca: yuccaPainter(0x5a8a4a, 0x8fbe6a, 0x8a7a4a, 0xf2ead0),
    desert_marigold: bloomPainter({
      petal: 0xe8a020,
      light: 0xffd260,
      dark: 0xb06a10,
      center: 0x8a4a12,
      petals: 9,
      radiusX: 4.2,
      radiusY: 3.8,
      top: 4,
      leaf: 0x8a9a6a,
    }),
    ghost_flower: glowingBloomPainter(
      {
        petal: 0xd8c8f0,
        light: 0xf0e8ff,
        dark: 0xa088c8,
        center: 0xc8ffe0,
        petals: 6,
        radiusX: 4,
        radiusY: 3.6,
        top: 5,
      },
      0xd6b0ff,
    ),
    beach_grass: beachGrassPainter(0x9aae5a, 0xc8d878, 0xe0d8a0),
    sea_thrift: cushionPainter(0xe08ab0, 0xf8bcd4, 0x5a8f3a),
    // ---- 水域 / 洞穴 ----
    duckweed: padPainter(0x5a9a3a, 0x8fc45e, 0xf0e8a0),
    sea_anemone: anemonePainter(0xd06aaa, 0xf0a8d0, 0x8a4a6a),
    red_algae: algaePainter(0xb03a48, 0x7a2534, 0xe06a78),
    moonflower: glowingBloomPainter(
      {
        petal: 0xa8d8f0,
        light: 0xe8f8ff,
        dark: 0x6a98c0,
        center: 0xfff6b0,
        petals: 6,
        radiusX: 4.2,
        radiusY: 4,
        top: 3,
        leaf: 0x3f7a52,
        stem: 0x4a6a5a,
      },
      0xfff0a0,
    ),
    glow_fern: glowFernPainter(0x356822, 0x7aa84a, 0x8ff0d0),
    // ---- v1.7.0 内容植物扩充 ----
    cotton_bush: bushPainter(0x3f6a2f, 0x4f8a3a, 0xe8e8e0, 0xffffff),
    rice_plant: cropPainter(0x8fae4e, 0xd8c878, 13, true),
    grape_vine: bushPainter(0x35682a, 0x4f8a3a, 0x8a3ac8, 0xb06ae8),
    chili_bush: bushPainter(0x3f6a2f, 0x4f8a3a, 0xd03828, 0xf06a4a),
    lotus: bloomPainter({
      petal: 0xf0a8c0,
      light: 0xf8d0dc,
      dark: 0xc87894,
      center: 0xf0d878,
      petals: 7,
      radiusX: 4.2,
      radiusY: 3.6,
      top: 3,
      leaf: 0x3f7a52,
      stem: 0x4a6a5a,
    }),
    orchid: flowerPainter(0xb06ae8, 0xd8a0f8, 0xf0e060, 'cup'),
    sage: flowerPainter(0x6a8ac8, 0xa0b8e8, 0xe8e8f0, 'spike', 0x4a7a3a, 4),
    pitcher_plant: flowerPainter(0x8ac04a, 0xb8e070, 0x8a5a2a, 'bell', 0x4a7a3a, 3),
    glow_cordyceps: glowingBloomPainter(
      {
        petal: 0x8fd0a8,
        light: 0xc0f0d0,
        dark: 0x5a9a70,
        center: 0xd8ffe8,
        petals: 5,
        radiusX: 3.4,
        radiusY: 4.4,
        top: 4,
        leaf: 0x3f7a52,
        stem: 0x4a6a5a,
      },
      0x9ff0d8,
    ),
    cotton_block: ((p, rng) => {
      fillNoise(p, rng, 0xf0f0e8, 5);
      // 棉絮团块的柔和阴影，让建材面不至于一片白
      for (let i = 0; i < 9; i++) {
        const x = (rng() * 14) | 0;
        const y = (rng() * 14) | 0;
        rect(p, x, y, 3, 3, 0xdcd8cc);
        rect(p, x, y, 2, 2, 0xfafaf4);
      }
    }) as Painter,
    glow_torch: ((p, rng) => {
      fillNoise(p, rng, 0x4a3a2a, 8);
      // 中轴木杆 + 顶部荧光孢子团
      rect(p, 7, 6, 2, 10, 0x6a4a2a);
      for (let y = 1; y <= 5; y++) {
        for (let x = 5; x <= 10; x++) {
          const dx = x - 7.5,
            dy = y - 3;
          if (dx * dx + dy * dy * 1.4 > 8) continue;
          p.set(x, y, jitter(dx * dx + dy * dy > 3 ? 0x6ad0a8 : 0x9ff0d8, rng, 10));
        }
      }
      p.set(7, 3, 0xd8ffe8);
      p.set(8, 3, 0xd8ffe8);
    }) as Painter,
    // ---- 原版体验还原工程 PR-4：农作物阶段 / 瓜 / 收获物图标 ----
    carrot_seedling: cropPainter(0x5f9a3a, 0x86b854, 4, false),
    carrot: cropPainter(0x6fa03e, 0xe07820, 9, true),
    potato_seedling: cropPainter(0x5f9a3a, 0x7fb04a, 4, false),
    potato: cropPainter(0x6f9a40, 0xd8c080, 9, true),
    beetroot_seedling: cropPainter(0x5f9a3a, 0x7fb04a, 4, false),
    beetroot: cropPainter(0x5f8a3a, 0xa02838, 9, true),
    melon_stem: (p, rng) => {
      p.clear();
      curlStem(p, 7, 3, 15, 0x3f7a28, rng);
      for (const [x, y] of [
        [4, 9],
        [10, 11],
        [6, 6],
      ]) {
        p.set(x, y, 0x5aa236);
        p.set(x + 1, y, 0x3f7a24);
      }
    },
    melon_top: (p, rng) => {
      fillNoise(p, rng, 0x4f8a34, 7);
      for (const [x, y] of [
        [3, 3],
        [12, 3],
        [3, 12],
        [12, 12],
        [7, 7],
        [8, 8],
      ])
        p.set(x, y, jitter(0x2f6a1e, rng, 6));
    },
    melon_side: (p, rng) => {
      fillNoise(p, rng, 0x6aa848, 8);
      for (const x of [2, 6, 10, 14]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x2f6a1e, rng, 7));
      for (const y of [0, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x5a9a3c, rng, 6));
    },
    melon_bottom: (p, rng) => {
      fillNoise(p, rng, 0x4f8a34, 7);
      p.set(7, 7, 0x2f6a1e);
      p.set(8, 8, 0x2f6a1e);
    },
    // 收获物 / 种子图标
    carrot_item: (p, rng) => {
      p.clear();
      for (let i = 0; i < 7; i++) {
        const y = 4 + i;
        const w = 3 - Math.floor(i / 2.5);
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(i % 2 ? 0xe07820 : 0xc86018, rng, 8));
      }
      p.set(8, 2, 0x5aa236);
      p.set(7, 3, 0x6ab04a);
    },
    potato_item: (p, rng) => {
      p.clear();
      for (const [cx, cy, rx, ry] of [
        [7, 8, 4, 3],
        [10, 9, 3, 2],
      ] as const) {
        for (let y = -ry; y <= ry; y++)
          for (let x = -rx; x <= rx; x++)
            if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1) p.set(cx + x, cy + y, jitter(0xb08a50, rng, 10));
      }
      p.set(6, 7, 0x6a4a28);
      p.set(9, 9, 0x6a4a28);
    },
    baked_potato: (p, rng) => {
      p.clear();
      for (const [cx, cy, rx, ry] of [[7, 8, 4, 3]] as const) {
        for (let y = -ry; y <= ry; y++)
          for (let x = -rx; x <= rx; x++)
            if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1) p.set(cx + x, cy + y, jitter(0x8a5a2c, rng, 10));
      }
      // 烤裂口露出浅黄薯肉
      for (const [x, y] of [
        [6, 7],
        [7, 7],
        [8, 8],
        [9, 8],
        [10, 8],
      ]) {
        p.set(x, y, jitter(0xe8cf8a, rng, 8));
      }
    },
    beetroot_item: (p, rng) => {
      p.clear();
      for (let y = 6; y < 13; y++)
        for (let x = 5; x < 11; x++) if ((x - 8) ** 2 + (y - 9) ** 2 <= 9) p.set(x, y, jitter(0x8a2030, rng, 8));
      p.set(8, 4, 0x4f8a34);
      p.set(7, 5, 0x5aa236);
      p.set(9, 5, 0x3f7a24);
    },
    beetroot_seeds: (p, rng) => {
      p.clear();
      for (const [x, y] of [
        [5, 10],
        [9, 8],
        [11, 11],
        [7, 12],
      ]) {
        p.set(x, y, jitter(0x8a2030, rng, 8));
        p.set(x + 1, y, jitter(0xa83848, rng, 8));
      }
    },
    melon_slice: (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        const w = 6 - Math.abs(y - 8);
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0xd84048, rng, 8));
      }
      for (let x = 2; x < 14; x++) p.set(x, 13, jitter(0x4f8a34, rng, 6));
      for (const [x, y] of [
        [6, 6],
        [9, 8],
        [7, 10],
      ])
        p.set(x, y, 0x2a2a2a);
    },
    melon_seeds: (p, rng) => {
      p.clear();
      for (const [x, y] of [
        [5, 9],
        [9, 7],
        [11, 11],
        [6, 12],
      ]) {
        p.set(x, y, jitter(0x3a2a1a, rng, 6));
        p.set(x + 1, y, jitter(0x5a4028, rng, 6));
      }
    },
    // ---- 内容更新「灌木丛与草丛」：全部追加在末尾，既有 tile 索引保持不变（DATA-003）----
    // 灌木：底部叶团 + 果实点（与 rose_bush / sweet_berry_bush 同 painter，果实配色不同）
    hazel_bush: bushPainter(0x4a5a24, 0x6b7a34, 0xa86a2a, 0xc88a4a),
    currant_bush: bushPainter(0x3f6a2f, 0x5a8a3a, 0xd03848, 0xf06a70),
    gooseberry_bush: bushPainter(0x35682a, 0x4f8a3a, 0xd8e0c0, 0xf4f8e4),
    // 草丛：灰度叶丛（tint 方块，shader 按群系色相乘），与 tall_grass 同口径
    blue_fescue: (p, rng) => {
      p.clear();
      for (let i = 0; i < 5; i++) {
        const x0 = 3 + i * 2;
        const h = 5 + ((rng() * 6) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.5 + i) * 0.8);
          p.set(x, y, gray(k === h - 1 ? 0x9aa8b8 : i % 2 ? 0x6f8a9a : 0x7aa8b8));
        }
      }
    },
    tufted_hairgrass: (p, rng) => {
      p.clear();
      for (let i = 0; i < 6; i++) {
        const x0 = 2 + i * 2;
        const h = 6 + ((rng() * 7) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.45 + i) * 0.9);
          p.set(x, y, gray(k === h - 1 ? 0x93c45e : i % 2 ? 0x6fa03e : 0x82b44e));
        }
      }
    },
    fountain_grass: (p, rng) => {
      p.clear();
      // 优雅弧形叶丛 + 顶部花穗
      for (let i = 0; i < 5; i++) {
        const x0 = 3 + i * 2;
        const h = 7 + ((rng() * 6) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.5 + i) * 1.2);
          p.set(x, y, gray(k === h - 1 ? 0xa8b84e : i % 2 ? 0x8aa84e : 0x7a983e));
        }
      }
      for (const x of [6, 7, 8, 9]) {
        for (let y = 0; y <= 3; y++) p.set(x, y, gray(0x8a9a5a));
      }
    },
    clumping_grass: (p, rng) => {
      p.clear();
      for (let i = 0; i < 5; i++) {
        const x0 = 2 + i * 3;
        const h = 5 + ((rng() * 5) | 0);
        for (let k = 0; k < h; k++) {
          const y = 15 - k;
          const x = x0 + Math.round(Math.sin(k * 0.4 + i) * 0.7);
          p.set(x, y, gray(k === h - 1 ? 0x93c45e : i % 2 ? 0x6fa03e : 0x72a43e));
        }
      }
    },
    // 灌木果实物品图标（透明底扁平精灵）
    hazelnut: (p, rng) => {
      p.clear();
      for (let y = 5; y < 14; y++) {
        const w = y <= 6 || y >= 12 ? 2 : 3;
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0x9a6a3a, rng, 8));
      }
      p.set(7, 6, 0xc0905a);
      p.set(6, 8, 0xc0905a);
      p.set(8, 4, 0x6a4a2a);
      p.set(7, 4, 0x6a4a2a);
    },
    currant: (p, rng) => {
      p.clear();
      for (const [cx, cy] of [
        [6, 9],
        [10, 8],
        [8, 12],
      ] as const) {
        for (let y = -2; y <= 2; y++) {
          for (let x = -2; x <= 2; x++) {
            if (x * x + y * y > 5) continue;
            p.set(cx + x, cy + y, jitter(x < 0 && y < 0 ? 0xf06a70 : 0xd03848, rng, 8));
          }
        }
      }
      p.set(8, 4, 0x4f8a34);
      p.set(9, 4, 0x3f7a24);
    },
    gooseberry: (p, rng) => {
      p.clear();
      for (let y = 5; y < 14; y++) {
        const w = y <= 6 || y >= 12 ? 2 : 3;
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0xc8d8a0, rng, 7));
      }
      // 纵向浅色条纹 + 顶部果蒂
      p.set(7, 8, 0xe8f0d0);
      p.set(9, 9, 0xe8f0d0);
      p.set(8, 4, 0x4f8a34);
      p.set(8, 3, 0x3f7a24);
    },
  };
}

/**
 * 新增的两个方块侧面纹理。
 * 定义在此处、并在构造函数中放到全部既有纹理之后注册，是为了让既有 64 张 tile
 * 的图集索引保持 0..63 完全不变。图集格数与 UV 都按实例的 GRID 动态计算，
 * 新增两张不会触发扩容，也不影响任何既有纹理的渲染。
 */

/** 南瓜侧面：橙色底 + 纵向棱纹 + 顶部短梗，呼应 pumpkin_face / pumpkin_top */
const pumpkinSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xd97318, 10);
  // 暗色沟槽 + 相邻浅色高光，形成一条条纵向棱纹
  for (const x of [2, 6, 10, 14]) {
    for (let y = 0; y < TILE; y++) {
      p.set(x, y, jitter(0xb85c10, rng, 5));
      if (x + 1 < TILE && rng() < 0.75) p.set(x + 1, y, jitter(0xeb8b28, rng, 6));
    }
  }
  // 与 pumpkin_top 同色的顶部短梗
  rect(p, 7, 0, 2, 2, 0x3f7a24);
  p.set(7, 0, 0x2f5c1b);
  p.set(8, 0, 0x2f5c1b);
  p.set(7, 1, 0x4f8f2c);
};

/** 书架侧面：木质边框（横梁 + 立柱）+ 两排彩色书脊 */
const bookshelfSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x6b4f2e, 6);
  rect(p, 2, 2, 12, 12, 0x3a2a18); // 书架内格阴影
  const spines = [0x9c3b2e, 0x2f4f8a, 0x3f7a34, 0xb08028, 0x6a3f9e, 0xb0552a, 0x2f7a78, 0x8a2f44];
  for (const [yBase, yTop] of [
    [13, 9],
    [6, 2],
  ] as const) {
    let x = 2;
    while (x < 14) {
      const w = 2 + ((rng() * 2) | 0);
      const c = spines[(rng() * spines.length) | 0];
      const top = yTop + ((rng() * 2) | 0); // 书高参差
      for (let yy = top; yy <= yBase; yy++)
        for (let xx = x; xx < x + w && xx < 14; xx++) p.set(xx, yy, jitter(c, rng, 8));
      for (let yy = top; yy <= yBase; yy++) p.set(x, yy, 0x241809); // 书脊左缘暗线
      for (let xx = x; xx < x + w && xx < 14; xx++) p.set(xx, top, jitter(c, rng, 18)); // 书页/标题带
      x += w;
    }
  }
  const frame = 0x5f4a2a;
  rect(p, 0, 0, TILE, 2, frame);
  rect(p, 0, 7, TILE, 2, frame);
  rect(p, 0, 14, TILE, 2, frame);
  rect(p, 0, 0, 2, TILE, frame);
  rect(p, 14, 0, 2, TILE, frame);
  for (const y of [0, 7, 14]) for (let x = 2; x < 14; x++) if (rng() < 0.8) p.set(x, y, jitter(0x8a6a3e, rng, 5));
};

/** 木棍：合成产物，扁平精灵（透明底）。斜置木棒，棕色主体 + 左侧高光 + 两端切口 */
const stickPainter: Painter = (p, rng) => {
  p.clear();
  for (let i = 0; i < 11; i++) {
    const x = 3 + i;
    const y = 12 - i;
    p.set(x, y, jitter(0x9a6b3a, rng, 8));
    p.set(x, y - 1, jitter(0xb5824a, rng, 6));
    p.set(x + 1, y, jitter(0x7a5228, rng, 6));
  }
  p.set(3, 12, 0x6b4520);
  p.set(3, 11, 0xc79a5e);
  p.set(13, 3, 0x6b4520);
  p.set(14, 2, 0xc79a5e);
};

/** 有机肥：棕色土块 + 绿色亮点， signifies 可施肥 */
const fertilizerPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 5; y < 13; y++) {
    for (let x = 4; x < 12; x++) {
      if ((x === 4 || x === 11) && (y === 5 || y === 12)) continue;
      p.set(x, y, jitter(0x6b4a2a, rng, 10));
    }
  }
  for (const [x, y] of [
    [6, 7],
    [9, 8],
    [7, 10],
    [10, 6],
  ] as const) {
    p.set(x, y, 0x5fbf52);
    p.set(x + 1, y, 0x82d862);
  }
};

/** 骨粉：白色骨粒，冷色调区分于有机肥 */
const boneMealPainter: Painter = (p, rng) => {
  p.clear();
  p.set(8, 3, 0xf2f2e8);
  p.set(7, 4, 0xd8d8cc);
  p.set(9, 4, 0xd8d8cc);
  p.set(6, 6, 0xeaeae0);
  p.set(8, 6, 0xffffff);
  p.set(10, 6, 0xeaeae0);
  p.set(7, 8, 0xd8d8cc);
  p.set(9, 8, 0xf2f2e8);
  for (let i = 0; i < 4; i++) p.set(5 + ((rng() * 6) | 0), 10 + ((rng() * 3) | 0), 0xcfcfc4);
};

/** 煤炭：深色矿块 + 冷灰高光 */
const coalPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 3; y < 13; y++) {
    for (let x = 3; x < 13; x++) {
      if ((x === 3 || x === 12) && (y === 3 || y === 12)) continue;
      p.set(x, y, jitter(0x24262c, rng, 12));
    }
  }
  for (const [x, y] of [
    [5, 5],
    [9, 6],
    [6, 9],
    [10, 10],
  ] as const) {
    p.set(x, y, 0x4d5058);
    p.set(x + 1, y, 0x363941);
  }
};

/** 皮革：棕色兽皮 + 深色包边 */
const leatherPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 2; y < 14; y++) {
    for (let x = 2; x < 14; x++) {
      const edge = x === 2 || x === 13 || y === 2 || y === 13;
      p.set(x, y, jitter(edge ? 0x5d3c21 : 0x9b6839, rng, 9));
    }
  }
  for (let x = 4; x <= 11; x += 3) {
    p.set(x, 5, 0xbd8a56);
    p.set(x + 1, 10, 0x754c2c);
  }
};

/** 生牛肉：红色肉块 + 白色脂肪纹 */
const beefPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 3; y < 13; y++) {
    for (let x = 3; x < 13; x++) {
      const edge = x === 3 || x === 12 || y === 3 || y === 12;
      p.set(x, y, jitter(edge ? 0x8e2d33 : 0xc34a4d, rng, 10));
    }
  }
  for (const [x, y] of [
    [5, 5],
    [6, 5],
    [7, 6],
    [9, 8],
    [10, 9],
  ] as const) {
    p.set(x, y, 0xf0d8cc);
  }
};

/** 羽毛：透明底 + 浅灰羽片与羽轴 */
const featherPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 2; y < 14; y++) {
    const cx = 8 + Math.round(Math.sin(y * 0.45) * 1.5);
    p.set(cx, y, 0xbfc4c9);
    const w = y < 4 || y > 11 ? 1 : y < 8 ? 2 : 3;
    for (let d = 1; d <= w; d++) {
      p.set(cx - d, y - (d >> 1), jitter(0xe0e5e7, rng, 8));
      p.set(cx + d, y - (d >> 1), jitter(0xe0e5e7, rng, 8));
    }
  }
  p.set(8, 14, 0x9aa0a6);
};

/** 鸡蛋：米白椭圆 + 高光与底部阴影 */
const eggPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 2; y < 14; y++) {
    for (let x = 4; x < 12; x++) {
      const nx = (x - 8) / 4;
      const ny = (y - 8) / 6;
      if (nx * nx + ny * ny <= 1) p.set(x, y, jitter(0xf2e9d5, rng, 5));
    }
  }
  p.set(6, 5, 0xffffff);
  p.set(7, 4, 0xffffff);
  p.set(9, 11, 0xd8c7aa);
  p.set(10, 10, 0xd8c7aa);
};

/** 兔肉：粉色肉块 + 浅色脂肪纹 */
const rabbitMeatPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 4; y < 13; y++) {
    for (let x = 3; x < 13; x++) {
      const edge = x === 3 || x === 12 || y === 4 || y === 12;
      p.set(x, y, jitter(edge ? 0xb66771 : 0xe08f92, rng, 9));
    }
  }
  for (const [x, y] of [
    [5, 6],
    [6, 6],
    [8, 8],
    [9, 9],
    [10, 7],
  ] as const) {
    p.set(x, y, 0xf6dbd6);
  }
};

/** 熟牛肉（PR4）：烤成褐红的肉块 + 浅褐脂肪纹 */
const cookedBeefPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 3; y < 13; y++) {
    for (let x = 3; x < 13; x++) {
      const edge = x === 3 || x === 12 || y === 3 || y === 12;
      p.set(x, y, jitter(edge ? 0x5a2b1c : 0x8a4526, rng, 12));
    }
  }
  for (const [x, y] of [
    [5, 5],
    [6, 5],
    [7, 6],
    [9, 8],
    [10, 9],
  ] as const) {
    p.set(x, y, 0xd8b48a);
  }
};

/** 熟猪排（PR4）：金黄烤痕的扁平肉排 */
const cookedPorkchopPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 3; y < 16; y++) {
    for (let x = 3; x < 14; x++) {
      const edge = y === 3 || y === 15 || x === 3 || x === 13;
      p.set(x, y, jitter(edge ? 0x8a5a24 : 0xc98d43, rng, 10));
    }
  }
  for (let x = 4; x < 13; x++) {
    p.set(x, 6, 0x7a451c);
    p.set(x, 11, 0x9c6428);
  }
  p.set(10, 4, 0xe8c98a);
};

/** 熟兔肉（PR4）：烤成金褐的兔肉块 */
const cookedRabbitPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 4; y < 13; y++) {
    for (let x = 3; x < 13; x++) {
      const edge = x === 3 || x === 12 || y === 4 || y === 12;
      p.set(x, y, jitter(edge ? 0x7a4020 : 0xb06a35, rng, 11));
    }
  }
  for (const [x, y] of [
    [5, 6],
    [6, 6],
    [8, 8],
    [9, 9],
    [10, 7],
  ] as const) {
    p.set(x, y, 0xe0b088);
  }
};

/** 堆肥桶侧面：木条 + 横向铁皮箍 */
const composterSidePainter: Painter = (p, rng) => {
  p.clear();
  for (let x = 0; x < 16; x++) {
    for (let y = 0; y < 16; y++) p.set(x, y, jitter(0x8a5f33, rng, 12));
  }
  for (const y of [3, 12]) for (let x = 0; x < 16; x++) p.set(x, y, 0x5b5b62);
  for (let x = 2; x <= 13; x += 4) for (let y = 5; y <= 10; y++) p.set(x, y, 0x6b4526);
};

/** 堆肥桶顶面：木框 + 中间深色土 / 成熟度决定土色 */
function composterTopPainter(ready: boolean): Painter {
  return (p, rng) => {
    p.clear();
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) p.set(x, y, 0x6b4526);
    for (let x = 2; x < 14; x++)
      for (let y = 2; y < 14; y++) {
        p.set(x, y, ready ? jitter(0x5fbf52, rng, 12) : jitter(0x4a3420, rng, 14));
      }
  };
}

// ---- 火光地基纹理（PR1）----
// 营火：石圈 + 交叉木柴 + 中心火焰；灯笼：金属框 + 发光芯；蜡烛：白蜡 + 烛芯；
// 火焰：橙红渐变十字面；熔炉：石质 + 炉口（补齐 blocks.ts 早已引用但缺失的两张）。

/** 营火顶面：外圈石块、内圈灰烬、交叉木柴与中心火焰 */
const campfireTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x767676, 8);
  // 石圈
  for (let i = 0; i < TILE; i++) {
    for (const [x, y] of [
      [i, 0],
      [i, 15],
      [0, i],
      [15, i],
    ] as const) {
      p.set(x, y, jitter(0x8a8a8a, rng, 8));
    }
  }
  for (const [x, y] of [
    [0, 0],
    [15, 0],
    [0, 15],
    [15, 15],
  ] as const)
    p.set(x, y, 0x4a4a4a);
  // 灰烬
  for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) p.set(x, y, jitter(0x3a322c, rng, 10));
  // 交叉木柴
  for (let i = 0; i < 12; i++) {
    p.set(2 + i, 13 - i, jitter(0x6e4a28, rng, 12));
    p.set(13 - i, 13 - i, jitter(0x5f3f22, rng, 12));
  }
  // 火焰：外红 → 橙 → 黄白芯
  for (let y = 4; y < 12; y++) {
    for (let x = 4; x < 12; x++) {
      const dx = x - 7.5,
        dy = y - 8.5;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 4) continue;
      const hex = d > 3 ? 0xb82810 : d > 2 ? 0xe06818 : d > 1 ? 0xffa828 : 0xffe890;
      p.set(x, y, jitter(hex, rng, 12));
    }
  }
  p.set(7, 8, 0xfff6c0);
  p.set(8, 8, 0xfff6c0);
};

/** 营火底面：深色石 / 灰烬，底面极少露出 */
const campfireBottomPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x4a4038, 8);
  for (let i = 0; i < TILE; i++) {
    for (const [x, y] of [
      [i, 0],
      [i, 15],
      [0, i],
      [15, i],
    ] as const) {
      p.set(x, y, jitter(0x5c5248, rng, 8));
    }
  }
  for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0x332c26, rng, 8));
};

/** 营火侧面：半高板，自上而下火光 / 木柴 / 石底 */
const campfireSidePainter: Painter = (p, rng) => {
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < TILE; x++) {
      p.set(x, y, jitter(y < 2 ? 0xffc040 : 0xe07018, rng, 14));
    }
  for (let y = 4; y < 11; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6e4a28, rng, 14));
  for (const y of [4, 7, 10]) for (let x = 0; x < TILE; x++) p.set(x, y, 0x4a3018);
  for (let y = 11; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x767676, rng, 8));
  for (let x = 0; x < TILE; x++) p.set(x, 11, 0x4a4a4a);
};

/** 灯笼顶面：金属外框 + 十字肋 + 发光芯 */
const lanternTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x3a3a42, 6);
  for (let i = 0; i < TILE; i++) {
    for (const [x, y] of [
      [i, 0],
      [i, 15],
      [0, i],
      [15, i],
    ] as const) {
      p.set(x, y, jitter(0x8a8f9a, rng, 8));
    }
  }
  for (let y = 2; y < 14; y++) {
    for (let x = 2; x < 14; x++) {
      const dx = x - 7.5,
        dy = y - 8.5;
      const d = Math.sqrt(dx * dx + dy * dy);
      p.set(x, y, jitter(d > 4 ? 0xffb028 : 0xffe890, rng, 14));
    }
  }
  for (let i = 2; i < 14; i++) {
    p.set(i, 8, 0x6a6f78);
    p.set(8, i, 0x6a6f78);
  }
};

/** 灯笼底面：金属框 + 暗底，中心一点余光 */
const lanternBottomPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x33333a, 6);
  for (let i = 0; i < TILE; i++) {
    for (const [x, y] of [
      [i, 0],
      [i, 15],
      [0, i],
      [15, i],
    ] as const) {
      p.set(x, y, jitter(0x6a6f78, rng, 8));
    }
  }
  for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0x45454d, rng, 6));
  p.set(7, 7, 0xffc860);
  p.set(8, 7, 0xffc860);
  p.set(7, 8, 0xffc860);
  p.set(8, 8, 0xffc860);
};

/** 灯笼侧面：上下金属箍 + 竖框 + 发光窗 */
const lanternSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x3a3a42, 6);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 0, 0x8a8f9a);
    p.set(x, 1, 0x6a6f78);
    p.set(x, 14, 0x6a6f78);
    p.set(x, 15, 0x8a8f9a);
  }
  for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) p.set(x, y, jitter(0xffc040, rng, 14));
  for (let y = 0; y < TILE; y++) {
    p.set(1, y, 0x7a7f88);
    p.set(14, y, 0x7a7f88);
  }
  p.set(7, 7, 0xfff0b0);
  p.set(8, 8, 0xfff0b0);
};

/** 蜡烛：白蜡主体 + 受光高光 + 顶部熔边 + 烛芯（顶 / 底 / 侧共用） */
const candlePainter: Painter = (p, rng) => {
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xf0ead8, rng, 5));
  for (let y = 1; y < 15; y++) for (let x = 2; x < 4; x++) p.set(x, y, jitter(0xfffdf4, rng, 4));
  for (let y = 1; y < 15; y++) for (let x = 12; x < 14; x++) p.set(x, y, jitter(0xd8cfb4, rng, 5));
  for (let x = 3; x < 13; x++) p.set(x, 0, jitter(0xe4dcc8, rng, 5));
  // 烛芯
  for (let y = 0; y < 4; y++) {
    p.set(7, y, 0x2b2118);
    p.set(8, y, 0x2b2118);
  }
  p.set(7, 0, 0x1a140e);
  p.set(8, 0, 0x1a140e);
  // 芯根一点火光
  p.set(7, 4, 0xffc040);
  p.set(8, 4, 0xff8020);
};

/** 火焰：透明底橙红渐变，上窄下宽的火苗 */
const firePainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 0; y < TILE; y++) {
    const t = y / (TILE - 1);
    const half = Math.round(6.5 * (1 - t) + 1.5 * t) + ((rng() * 2) | 0);
    const cx = 8 + (((rng() * 3) | 0) - 1);
    for (let x = cx - half; x <= cx + half; x++) {
      if (x < 0 || x >= TILE) continue;
      const edge = Math.abs(x - cx) / (half + 1);
      const hex = y < 4 ? 0xfff0a0 : y < 8 ? 0xffc030 : y < 12 ? 0xf07018 : 0xc03010;
      p.set(x, y, jitter(edge > 0.7 ? 0xa82810 : hex, rng, 16));
    }
  }
  for (let x = 4; x < 12; x++) p.set(x, 15, jitter(0x8a2010, rng, 10));
};

/** 熔炉顶面：石质 + 炉口（补齐历史缺失纹理） */
const furnaceTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x7c7f82, 9);
  blob(p, rng, 0x6a6d70, 6, 6);
  for (let y = 3; y < 13; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0x2a2a2e, rng, 6));
  for (let i = 3; i < 13; i++) {
    p.set(i, 3, 0x9a9da0);
    p.set(i, 12, 0x9a9da0);
    p.set(3, i, 0x9a9da0);
    p.set(12, i, 0x9a9da0);
  }
  p.set(7, 7, 0x1a1a1e);
  p.set(8, 8, 0x1a1a1e);
};

/** 熔炉侧面：石质 + 炉口 + 底部火光微光（补齐历史缺失纹理） */
const furnaceSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x7c7f82, 9);
  blob(p, rng, 0x6a6d70, 6, 6);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 0, 0x9a9da0);
    p.set(x, 1, 0x626568);
    p.set(x, 15, 0x5a5d60);
  }
  for (let y = 4; y < 12; y++) for (let x = 3; x < 13; x++) p.set(x, y, jitter(0x2a2a2e, rng, 6));
  for (let i = 3; i < 13; i++) {
    p.set(i, 3, 0x9a9da0);
    p.set(i, 12, 0x9a9da0);
    p.set(3, i, 0x9a9da0);
    p.set(12, i, 0x9a9da0);
  }
  for (let x = 5; x < 11; x++) p.set(x, 11, jitter(0xd06018, rng, 10));
};

// ---- 原版体验还原工程：床（1.6.8-alpha.2）----
// 单格无方向床：顶面 = 木框 + 枕头 + 红被；侧面 = 被沿 + 床身 + 床腿；底面深色木板。

/** 床顶面：木框包边，一端枕头，其余红被与褶皱 */
const bedTopPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x8a5f33, 9);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 0, 0x6b4526);
    p.set(x, 15, 0x6b4526);
  }
  for (let y = 0; y < TILE; y++) {
    p.set(0, y, 0x6b4526);
    p.set(15, y, 0x6b4526);
  }
  // 枕头
  for (let y = 1; y < 5; y++) for (let x = 1; x < 15; x++) p.set(x, y, jitter(0xe9ecec, rng, 8));
  p.set(1, 1, 0xcfd4d8);
  p.set(14, 1, 0xcfd4d8);
  // 红被
  for (let y = 5; y < 15; y++) for (let x = 1; x < 15; x++) p.set(x, y, jitter(0xa82020, rng, 10));
  for (const y of [7, 10, 13]) for (let x = 1; x < 15; x++) p.set(x, y, jitter(0x7c1414, rng, 8));
};

/** 床侧面：被沿压顶、床身木板、底部床腿 */
const bedSidePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x8a5f33, 9);
  for (let x = 0; x < TILE; x++) {
    p.set(x, 0, jitter(0xa82020, rng, 8));
    p.set(x, 1, 0x7c1414);
  }
  for (let x = 0; x < TILE; x++) {
    p.set(x, 14, 0x5a3d22);
    p.set(x, 15, 0x4a3018);
  }
  for (const x of [1, 8]) for (let y = 11; y < 14; y++) p.set(x, y, jitter(0x4a3018, rng, 6));
};

/** 床底面：深色木板，几乎不露出 */
const bedBottomPainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0x5a3d22, 7);
  for (let x = 0; x < TILE; x++) p.set(x, 0, 0x4a3018);
  for (let y = 0; y < TILE; y++) p.set(0, y, 0x4a3018);
};

function woolPainter(hex: number): Painter {
  return (p, rng) => {
    fillNoise(p, rng, hex, 5);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        if (x % 4 === 0 || y % 4 === 0) {
          const i = (y * TILE + x) * 4;
          p.data[i] = Math.max(0, p.data[i] - 8);
          p.data[i + 1] = Math.max(0, p.data[i + 1] - 8);
          p.data[i + 2] = Math.max(0, p.data[i + 2] - 8);
        }
      }
    }
  };
}

// ---- 生物 / 弓箭内容更新：材料与装备纹理（追加在末尾，既有 tile 索引不变） ----
// 砂岩家族纹理：与既有 sandstone 同一色调，靠层理 / 切痕 / 雕纹区分
const smoothSandstonePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xe2d9a8, 4);
  for (const y of [5, 11]) {
    for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xd4ca96, rng, 3));
  }
};

const cutSandstonePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xe0d7a6, 5);
  for (let x = 0; x < TILE; x += 4) {
    for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0xc8bd8a, rng, 4));
  }
};

const chiseledSandstonePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xded5a3, 4);
  rect(p, 2, 2, 12, 12, 0xc8bd8a);
  rect(p, 3, 3, 10, 10, 0xe6ddaf);
  // 中心菱形徽记
  for (let y = 5; y <= 10; y++) {
    const w = y <= 7 ? y - 4 : 11 - y;
    for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0xb9ad7c, rng, 4));
  }
};

const redSandstonePainter: Painter = (p, rng) => {
  fillNoise(p, rng, 0xc97a56, 6);
  for (const y of [4, 11]) {
    for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xb56745, rng, 5));
  }
  blob(p, rng, 0xd98c68, 5, 3);
};

const gunpowderPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 5; y < 13; y++) {
    for (let x = 4; x < 13; x++) {
      if (rng() < 0.78) p.set(x, y, jitter(0x4a4a52, rng, 16));
    }
  }
  for (const [x, y] of [
    [6, 7],
    [10, 9],
    [8, 11],
  ] as const)
    p.set(x, y, 0x8a8a92);
};

const stringPainter: Painter = (p, rng) => {
  p.clear();
  for (let i = 0; i < 12; i++) {
    const x = 3 + i;
    const y = 12 - ((i * 2) % 5);
    p.set(x, y, jitter(0xe6dfc4, rng, 8));
    p.set(x, y + 1, jitter(0xbfb79a, rng, 6));
  }
  p.set(3, 12, 0xffffff);
};

const inkSacPainter: Painter = (p, rng) => {
  p.clear();
  for (let y = 4; y < 13; y++) {
    const r = Math.min(4, 1 + (y - 4) * 0.6);
    for (let x = 3; x < 14; x++) {
      if (Math.abs(x - 8) > r) continue;
      p.set(x, y, jitter(y < 7 ? 0x4b2f63 : 0x241830, rng, 8));
    }
  }
  p.set(7, 5, 0x7c5a95);
};

const flintPainter: Painter = (p, rng) => {
  p.clear();
  const shard = [
    [7, 3],
    [8, 3],
    [9, 4],
    [10, 6],
    [11, 9],
    [10, 11],
    [8, 13],
    [6, 12],
    [4, 9],
    [5, 6],
  ] as const;
  for (const [x, y] of shard) p.set(x, y, jitter(0x6f7480, rng, 10));
  for (let y = 6; y < 12; y++)
    for (let x = 6 + (y % 2); x < 10; x++) {
      if (rng() < 0.7) p.set(x, y, jitter(0x525761, rng, 8));
    }
  p.set(7, 6, 0x9aa0ac);
};

const bowPainter: Painter = (p, rng) => {
  p.clear();
  // 弓臂：右弯的像素弧
  const arc: [number, number][] = [
    [5, 2],
    [7, 3],
    [9, 5],
    [10, 8],
    [9, 11],
    [7, 13],
    [5, 14],
  ];
  for (const [x, y] of arc) {
    p.set(x, y, jitter(0x9a6b3a, rng, 8));
    p.set(x + 1, y, jitter(0x6b4520, rng, 6));
  }
  // 弓弦
  for (let y = 3; y <= 13; y++) p.set(4, y, jitter(0xe6dfc4, rng, 6));
  p.set(4, 2, 0xffffff);
  p.set(4, 14, 0xffffff);
};

const arrowPainter: Painter = (p, rng) => {
  p.clear();
  // 箭杆：左下到右上的斜线
  for (let i = 0; i < 10; i++) {
    const x = 4 + i;
    const y = 12 - i;
    p.set(x, y, jitter(0xa9743d, rng, 8));
    p.set(x, y + 1, jitter(0x7c5228, rng, 6));
  }
  // 箭头
  p.set(14, 2, 0xb9c0cc);
  p.set(13, 2, 0xd8dee8);
  p.set(14, 3, 0x8b939f);
  p.set(13, 4, 0xb9c0cc);
  p.set(12, 3, 0x8b939f);
  // 尾羽
  p.set(4, 12, 0xe9e4d6);
  p.set(3, 11, 0xc9c2b0);
  p.set(5, 13, 0xe9e4d6);
  p.set(4, 14, 0xc9c2b0);
};

/**
 * 等距盒绘制：顶面 + 左右两侧。w/h 为顶面尺寸（方块单位），hb 为高度（方块单位）。
 * cube 图标（w=h=hb=1）与原实现逐像素一致；slab / candle 复用同一投影。
 */
const drawIsoBox = (
  ctx: CanvasRenderingContext2D,
  top: HTMLCanvasElement,
  side: HTMLCanvasElement,
  w: number,
  h: number,
  hb: number,
  cx: number,
  y0: number,
  u: number,
) => {
  const d = 2 * u * hb;
  // 顶面
  ctx.setTransform(2 * u, u, -2 * u, u, cx, y0);
  ctx.drawImage(top, 0, 0, TILE, TILE, 0, 0, w, h);
  // 左面
  ctx.setTransform(2 * u, u, 0, d, cx - 2 * u * h, y0 + u * h);
  ctx.drawImage(side, 0, 0, TILE, TILE, 0, 0, w, 1);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(0, 0, w, 1);
  // 右面
  ctx.setTransform(2 * u, -u, 0, d, cx + 2 * u * w - 2 * u * h, y0 + u * w + u * h);
  ctx.drawImage(side, 0, 0, TILE, TILE, 0, 0, h, 1);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 0, h, 1);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
};

export class TextureAtlas {
  readonly texture: THREE.CanvasTexture;
  private painters = new Map<string, Painter>();
  private indices = new Map<string, number>();
  private canvas: HTMLCanvasElement;
  private tileCache = new Map<string, HTMLCanvasElement>();
  private avgCache = new Map<string, [number, number, number]>();
  /** 本实例的网格边长（tile 数）。默认 DEFAULT_GRID；测试可指定别的档位做等价对照 */
  readonly grid: number;
  /** 画布边长（像素）= TILE * grid */
  private readonly size: number;
  /** 本实例的 UV 内缩（像素恒定换算） */
  private readonly inset: number;
  /** 本实例单个 tile 的 UV 尺寸 [du, dv]（shader uniform 与 UV 计算共用） */
  readonly tileUvSize: readonly [number, number];

  constructor(opts: { grid?: number } = {}) {
    const grid = opts.grid ?? GRID;
    // 只接受 1..MAX_GRID 的 2 的幂：UV 换算与画布尺寸都按 2 的幂推导
    if (!Number.isInteger(grid) || grid < 1 || grid > MAX_GRID || (grid & (grid - 1)) !== 0) {
      throw new Error(`非法的图集 GRID: ${grid}（要求 1..${MAX_GRID} 之间的 2 的幂）`);
    }
    this.grid = grid;
    this.size = TILE * grid;
    this.inset = tileInsetFor(grid);
    this.tileUvSize = tileUvSizeFor(grid);
    const builtins = builtinPainters();
    for (const [name, fn] of Object.entries(builtins)) this.painters.set(name, fn);
    this.painters.set('white_wool', woolPainter(0xe9ecec));
    this.painters.set('red_wool', woolPainter(0xa12722));
    this.painters.set('blue_wool', woolPainter(0x35399d));
    this.painters.set('yellow_wool', woolPainter(0xf0af15));
    this.painters.set('orange_wool', woolPainter(0xd97b1f));
    this.painters.set('green_wool', woolPainter(0x3f7a2f));
    this.painters.set('purple_wool', woolPainter(0x7a3f9e));
    this.painters.set('black_wool', woolPainter(0x24242a));
    // 新增：放在全部既有纹理之后注册，既有 64 张 tile 的索引保持不变
    this.painters.set('pumpkin_side', pumpkinSidePainter);
    this.painters.set('bookshelf_side', bookshelfSidePainter);
    this.painters.set('stick', stickPainter);
    // v1.6：肥料 / 骨粉物品纹理，追加在末尾以保持既有 tile 索引不变
    this.painters.set('fertilizer', fertilizerPainter);
    this.painters.set('bone_meal', boneMealPainter);
    this.painters.set('composter_side', composterSidePainter);
    this.painters.set('composter_top', composterTopPainter(false));
    this.painters.set('composter_ready_top', composterTopPainter(true));
    this.painters.set('composter_bottom', composterSidePainter);
    // v1.7：内容植物产出物品纹理，追加在末尾以保持既有 tile 索引不变
    this.painters.set('cotton', (p, rng) => {
      p.clear();
      // 三团棉絮 + 两粒深色棉籽
      for (const [cx, cy, r] of [
        [6, 9, 2.2],
        [10, 8, 2.4],
        [8, 12, 2.0],
      ] as const) {
        for (let y = 0; y < 16; y++) {
          for (let x = 0; x < 16; x++) {
            const dx = x - cx,
              dy = y - cy;
            if (dx * dx + dy * dy > r * r) continue;
            p.set(x, y, jitter(dx * dx + dy * dy > 1 ? 0xf0f0e8 : 0xffffff, rng, 4));
          }
        }
      }
      p.set(7, 9, 0x8a6a3a);
      p.set(10, 11, 0x8a6a3a);
    });
    this.painters.set('rice', (p, rng) => {
      p.clear();
      // 一小把稻米粒：米白色椭圆粒叠放
      for (const [x, y] of [
        [6, 7],
        [9, 6],
        [7, 10],
        [10, 9],
        [5, 11],
        [8, 12],
        [11, 11],
      ]) {
        p.set(x, y, jitter(0xf4f0e0, rng, 4));
        p.set(x + 1, y, jitter(0xe0d8c0, rng, 4));
      }
      p.set(7, 8, 0xc0b898);
      p.set(10, 10, 0xc0b898);
    });
    this.painters.set('grapes', (p, rng) => {
      p.clear();
      // 紫葡萄串：上宽下窄的三角簇 + 顶部短梗与叶
      stem(p, 8, 1, 3, 0x4a6a2a);
      p.set(10, 2, 0x5aa236);
      for (const [x, y] of [
        [6, 5],
        [9, 5],
        [5, 8],
        [8, 8],
        [11, 8],
        [6, 11],
        [9, 11],
        [8, 13],
      ]) {
        const c = jitter(0x8a3ac8, rng, 12);
        p.set(x, y, c);
        p.set(x + 1, y, c);
        p.set(x, y + 1, jitter(0x6a2a9a, rng, 10));
      }
      p.set(6, 5, 0xb06ae8);
      p.set(9, 5, 0xb06ae8);
    });
    this.painters.set('chili', (p, rng) => {
      p.clear();
      // 一枚弯月形红辣椒 + 绿蒂
      for (let y = 4; y <= 13; y++) {
        const x0 = y < 8 ? 8 : 7 - ((y - 8) >> 1);
        p.set(x0, y, jitter(0xd03828, rng, 10));
        p.set(x0 + 1, y, jitter(0xf06a4a, rng, 10));
        p.set(x0 + 2, y, jitter(0xa82818, rng, 8));
      }
      p.set(9, 4, 0x4a7a2a);
      p.set(10, 3, 0x5a8a3a);
      p.set(8, 13, 0xf8a080);
    });
    this.painters.set('glow_spore', (p, rng) => {
      p.clear();
      // 发光孢子团：青绿光斑 + 中心亮点，呼应荧光植物配色
      for (let y = 3; y <= 13; y++) {
        for (let x = 3; x <= 12; x++) {
          const dx = x - 7.5,
            dy = y - 8;
          if (dx * dx + dy * dy > 14) continue;
          const d = dx * dx + dy * dy;
          p.set(x, y, jitter(d > 7 ? 0x3f8f6a : d > 2.5 ? 0x6ad0a8 : 0x9ff0d8, rng, 10));
        }
      }
      p.set(7, 8, 0xd8ffe8);
      p.set(8, 8, 0xd8ffe8);
    });
    // C01：新物品纹理，全部追加在既有 painter 之后，既有 tile 索引保持不变
    this.painters.set('coal', coalPainter);
    this.painters.set('leather', leatherPainter);
    this.painters.set('beef', beefPainter);
    this.painters.set('feather', featherPainter);
    this.painters.set('egg', eggPainter);
    this.painters.set('rabbit_meat', rabbitMeatPainter);
    // ---- 矿物→材料→熔炼闭环物品纹理：追加在末尾，既有 tile 索引不变 ----
    // 原矿：不规则的粗矿团块
    const rawOrePainter =
      (base: number, dark: number, light: number) =>
      (p: { clear(): void; set(x: number, y: number, c: number): void }, rng: () => number) => {
        p.clear();
        for (let y = 4; y < 13; y++) {
          for (let x = 3; x < 13; x++) {
            const dx = x - 8,
              dy = y - 8;
            if (dx * dx + dy * dy * 1.6 > 22) continue;
            p.set(x, y, jitter(base, rng, 14));
          }
        }
        for (const [x, y] of [
          [5, 6],
          [9, 5],
          [7, 9],
          [10, 10],
        ] as const) {
          p.set(x, y, light);
          p.set(x, y + 1, dark);
        }
      };
    this.painters.set('raw_iron', rawOrePainter(0xc79c7c, 0x8a6a52, 0xe8cdb8));
    this.painters.set('raw_gold', rawOrePainter(0xd9b53c, 0x93722a, 0xf5e37a));
    this.painters.set('raw_copper', rawOrePainter(0xa85b3d, 0x6e3a26, 0xd88a64));
    // 锭：平行四边形金属条
    const ingotPainter =
      (base: number, dark: number, light: number) =>
      (p: { clear(): void; set(x: number, y: number, c: number): void }, rng: () => number) => {
        p.clear();
        for (let y = 6; y < 11; y++) {
          const in0 = y - 6,
            off = 2 - in0;
          for (let x = 3 + off; x < 13 + off; x++) {
            p.set(x, y, jitter(x === 3 + off || y === 10 ? dark : base, rng, 8));
          }
        }
        for (let x = 5; x < 11; x++) p.set(x, 7, light);
        p.set(3, 10, dark);
        p.set(4, 10, dark);
      };
    this.painters.set('iron_ingot', ingotPainter(0xd8bfa8, 0x9c8472, 0xf2e2d4));
    this.painters.set('gold_ingot', ingotPainter(0xe8c23c, 0xa8871e, 0xf8e88a));
    this.painters.set('copper_ingot', ingotPainter(0xc46a45, 0x8a4426, 0xe8a37e));
    // 钻石：青色菱形宝石
    this.painters.set('diamond', (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        const w = y < 8 ? y - 3 : 12 - y;
        for (let x = 8 - w; x <= 8 + w; x++) {
          p.set(x, y, jitter(x <= 8 - w + 1 || y > 10 ? 0x2fb8a8 : 0x4aedd9, rng, 10));
        }
      }
      p.set(7, 5, 0xbdf8f0);
      p.set(8, 5, 0xbdf8f0);
    });
    // 青金石：深蓝石块 + 亮蓝斑点
    this.painters.set('lapis', (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        for (let x = 3; x < 13; x++) {
          if ((x === 3 || x === 12) && (y === 3 || y === 12)) continue;
          p.set(x, y, jitter(0x1e4bd8, rng, 16));
        }
      }
      for (const [x, y] of [
        [5, 5],
        [9, 6],
        [6, 9],
        [10, 10],
        [8, 4],
      ] as const) {
        p.set(x, y, 0x6a9af0);
      }
    });
    // 红石粉：散落的红色粉末堆
    this.painters.set('redstone', (p, rng) => {
      p.clear();
      for (let i = 0; i < 40; i++) {
        const x = 3 + ((rng() * 10) | 0);
        const y = 6 + ((rng() * 7) | 0);
        p.set(x, y, jitter(0xd41c1c, rng, 18));
      }
      for (let x = 5; x < 11; x++) p.set(x, 11, 0x8e1010);
    });
    // 绿宝石：绿色长六边形宝石
    this.painters.set('emerald', (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        const w = y < 5 || y > 10 ? 2 : 4;
        for (let x = 8 - w; x <= 8 + w; x++) {
          p.set(x, y, jitter(x <= 8 - w + 1 ? 0x0fa84a : 0x17dd62, rng, 10));
        }
      }
      p.set(7, 4, 0xa8f8c8);
      p.set(7, 5, 0xa8f8c8);
    });
    // 木炭：与煤炭同形但带木纹焦痕
    this.painters.set('charcoal', (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        for (let x = 3; x < 13; x++) {
          if ((x === 3 || x === 12) && (y === 3 || y === 12)) continue;
          p.set(x, y, jitter(0x1c1a16, rng, 10));
        }
      }
      for (const [x, y] of [
        [5, 6],
        [9, 8],
        [6, 10],
      ] as const) {
        p.set(x, y, 0x4a3c2c);
        p.set(x + 1, y, 0x6a563c);
      }
    });
    // 熟肉：棕色肉块 + 深色烤纹
    const cookedMeatPainter = (p: { clear(): void; set(x: number, y: number, c: number): void }, rng: () => number) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        for (let x = 3; x < 13; x++) {
          const edge = x === 3 || x === 12 || y === 3 || y === 12;
          p.set(x, y, jitter(edge ? 0x5c3818 : 0x9c6430, rng, 10));
        }
      }
      for (const [x, y] of [
        [5, 5],
        [6, 5],
        [9, 8],
        [10, 9],
        [7, 10],
      ] as const) {
        p.set(x, y, 0x6a4420);
      }
    };
    this.painters.set('cooked_porkchop', cookedMeatPainter);
    this.painters.set('cooked_beef', cookedMeatPainter);
    // v1.7：重点株特化产物纹理，追加在末尾以保持既有 tile 索引不变
    this.painters.set('garlic', (p, rng) => {
      p.clear();
      // 一整头蒜：球形蒜瓣 + 顶部短茎
      for (let y = 5; y <= 13; y++) {
        for (let x = 4; x <= 11; x++) {
          const dx = x - 7.5,
            dy = y - 9.5;
          if (dx * dx + dy * dy * 1.3 > 12) continue;
          p.set(x, y, jitter(dx * dx + dy * dy > 6 ? 0xe8e0c8 : 0xfaf6e8, rng, 5));
        }
      }
      for (const [x, y] of [
        [6, 3],
        [7, 2],
        [8, 3],
        [7, 4],
      ])
        p.set(x, y, jitter(0xb8c48a, rng, 8));
      // 蒜瓣分界线
      p.set(7, 8, 0xd8cfb4);
      p.set(8, 9, 0xd8cfb4);
      p.set(7, 11, 0xd8cfb4);
    });
    this.painters.set('rose_hips', (p, rng) => {
      p.clear();
      // 三枚橙红色玫瑰果，各带残留花萼
      for (const [cx, cy, r] of [
        [5, 9, 1.8],
        [10, 7, 2.0],
        [8, 12, 1.6],
      ] as const) {
        for (let y = 0; y < 16; y++) {
          for (let x = 0; x < 16; x++) {
            const dx = x - cx,
              dy = y - cy;
            if (dx * dx + dy * dy > r * r) continue;
            p.set(x, y, jitter(dx * dx + dy * dy > 1 ? 0xd06828 : 0xf08838, rng, 10));
          }
        }
        p.set(cx, cy - r - 1, 0x4a7a2a);
      }
    });
    this.painters.set('garlic_rice', (p, rng) => {
      p.clear();
      // 碗装蒜香米饭：白米饭堆 + 金色蒜粒点缀
      for (let y = 6; y <= 13; y++) {
        for (let x = 3; x <= 12; x++) {
          const dy = y - 10;
          if (((x - 7.5) * (x - 7.5)) / 36 + (dy * dy) / 16 > 1) continue;
          p.set(x, y, jitter(0xf4f0e0, rng, 5));
        }
      }
      for (const [x, y] of [
        [5, 9],
        [8, 8],
        [10, 10],
        [6, 11],
        [9, 12],
      ]) {
        p.set(x, y, jitter(0xd8b860, rng, 12));
      }
    });
    this.painters.set('rose_tea', (p, rng) => {
      p.clear();
      // 茶杯：杯体 + 玫瑰红色茶水与杯柄
      for (let y = 6; y <= 13; y++) {
        for (let x = 4; x <= 10; x++) {
          p.set(x, y, jitter(y > 6 ? 0xe8e8f0 : 0xd0d0dc, rng, 4));
        }
      }
      for (let x = 5; x <= 9; x++) p.set(x, 7, jitter(0xc04858, rng, 10));
      p.set(11, 8, 0xe8e8f0);
      p.set(11, 9, 0xe8e8f0);
      p.set(10, 9, 0xd0d0dc);
      // 杯口飘出的热气与一朵小花瓣
      p.set(7, 3, 0xf0d8dc);
      p.set(6, 2, 0xc04858);
      p.set(8, 4, 0xf0f0f8);
    });
    // ---- 铜与宝石工艺扩展：新纹理全部追加在末尾，既有 tile 索引不变 ----
    const contentPlank =
      (base: number, seam: number, highlight: number, joints: number[]): Painter =>
      (p, rng) => {
        fillNoise(p, rng, base, 7);
        for (const y of [3, 7, 11, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(seam, rng, 4));
        for (let r = 0; r < 4; r++) {
          for (let y = r * 4; y < r * 4 + 3; y++) p.set(joints[r], y, seam);
        }
        for (let i = 0; i < 10; i++) {
          const y = (rng() * TILE) | 0;
          const x = (rng() * 12) | 0;
          const len = 3 + ((rng() * 4) | 0);
          for (let k = 0; k < len; k++) if (y % 4 !== 3) p.set(x + k, y, jitter(highlight, rng, 5));
        }
      };
    this.painters.set('copper_block', (p, rng) => {
      fillNoise(p, rng, 0xb87333, 8);
      // 铜板拼接：暗缝 + 左上高光 + 右下阴影
      for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x7a4526, rng, 5));
      for (const x of [0, 5, 10, 15]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x7a4526, rng, 5));
      for (let by = 0; by < 3; by++) {
        for (let bx = 0; bx < 3; bx++) {
          const x0 = bx * 5 + 1,
            y0 = by * 5 + 1;
          rect(p, x0, y0, 2, 2, 0xe8a37e);
          rect(p, x0 + 2, y0 + 2, 2, 2, 0x8a4a26);
        }
      }
    });
    this.painters.set('acacia_planks', contentPlank(0xa86a3a, 0x6b4426, 0xc68a52, [5, 12, 3, 9]));
    this.painters.set('cherry_planks', contentPlank(0xd8b0a8, 0x9a7068, 0xf0d0cc, [4, 11, 2, 9]));
    this.painters.set('acacia_sapling', saplingPainter(0x5f7a34, 0x7a9746, 0x6e6e6a));
    this.painters.set('cherry_sapling', saplingPainter(0xe8a0b8, 0xf6c8d8, 0x5a3f34));
    this.painters.set('copper_hoe', (p, rng) => {
      p.clear();
      // 斜置木柄 + 铜制锄板
      for (let i = 0; i < 9; i++) {
        const x = 3 + i,
          y = 13 - i;
        p.set(x, y, jitter(0x8a5a2e, rng, 6));
        p.set(x + 1, y, 0x6b4426);
      }
      rect(p, 9, 2, 6, 2, 0xc46a45);
      rect(p, 9, 4, 4, 2, 0xe8a37e);
      p.set(14, 2, 0x8a4426);
      p.set(14, 3, 0x8a4426);
    });

    // 生物 / 弓箭内容更新：追加在全部既有纹理之后，保持既有 tile 索引不变
    this.painters.set('gunpowder', gunpowderPainter);
    this.painters.set('string', stringPainter);
    this.painters.set('ink_sac', inkSacPainter);
    this.painters.set('flint', flintPainter);
    this.painters.set('bow', bowPainter);
    this.painters.set('arrow', arrowPainter);
    this.painters.set('smooth_sandstone', smoothSandstonePainter);
    this.painters.set('cut_sandstone', cutSandstonePainter);
    this.painters.set('chiseled_sandstone', chiseledSandstonePainter);
    this.painters.set('red_sandstone', redSandstonePainter);
    // 火光地基（PR1）：追加在全部既有纹理之后，既有 tile 索引保持不变
    this.painters.set('campfire_top', campfireTopPainter);
    this.painters.set('campfire_bottom', campfireBottomPainter);
    this.painters.set('campfire_side', campfireSidePainter);
    this.painters.set('lantern_top', lanternTopPainter);
    this.painters.set('lantern_bottom', lanternBottomPainter);
    this.painters.set('lantern_side', lanternSidePainter);
    this.painters.set('candle', candlePainter);
    this.painters.set('fire', firePainter);
    // 熔炉两张补齐：blocks.ts 早已引用，此前缺失会回退到 slot 0
    this.painters.set('furnace_top', furnaceTopPainter);
    this.painters.set('furnace_side', furnaceSidePainter);
    // 原版体验还原工程（1.6.8-alpha.2）：床三张，追加在末尾，既有 tile 索引不变
    this.painters.set('bed_top', bedTopPainter);
    this.painters.set('bed_bottom', bedBottomPainter);
    this.painters.set('bed_side', bedSidePainter);
    // 熟食三张（PR4）：追加在全部既有纹理之后，既有 tile 索引保持不变
    this.painters.set('cooked_beef', cookedBeefPainter);
    this.painters.set('cooked_porkchop', cookedPorkchopPainter);
    this.painters.set('cooked_rabbit', cookedRabbitPainter);
    // ---- 矿产扩充纹理（8 张）：全部追加在末尾，既有 tile 索引保持不变 ----
    // 矿石方块：石头底纹 + 彩色矿斑（stoneBase 为 builtinPainters 局部函数，此处用模块级 helper 复刻）
    const oreBase: Painter = (p, rng) => {
      fillNoise(p, rng, 0x7c7f82, 9);
      blob(p, rng, 0x6a6d70, 7, 9);
      blob(p, rng, 0x8c8f92, 4, 5);
    };
    this.painters.set('silver_ore', (p, rng) => {
      oreBase(p, rng);
      blob(p, rng, 0xb9bec6, 6, 5);
      blob(p, rng, 0xe3e8ef, 4, 3);
    });
    this.painters.set('tin_ore', (p, rng) => {
      oreBase(p, rng);
      blob(p, rng, 0x8f9aa8, 6, 5);
      blob(p, rng, 0xc3cdd9, 4, 3);
    });
    this.painters.set('amethyst_ore', (p, rng) => {
      oreBase(p, rng);
      blob(p, rng, 0x7b4bbd, 6, 5);
      blob(p, rng, 0xc08bf0, 4, 3);
    });
    // 原矿 / 锭物品：复用构造函数内的 rawOrePainter / ingotPainter
    this.painters.set('raw_silver', rawOrePainter(0xb9bec6, 0x7d848e, 0xeef2f7));
    this.painters.set('raw_tin', rawOrePainter(0xa9b4c0, 0x707c8a, 0xdfe8f0));
    this.painters.set('silver_ingot', ingotPainter(0xcdd2d9, 0x9098a3, 0xf4f7fa));
    this.painters.set('tin_ingot', ingotPainter(0xbcc6d1, 0x838f9d, 0xe8eff6));
    // 紫水晶宝石：紫色菱形（仿 diamond painter）
    this.painters.set('amethyst', (p, rng) => {
      p.clear();
      for (let y = 3; y < 13; y++) {
        const w = y < 8 ? y - 3 : 12 - y;
        for (let x = 8 - w; x <= 8 + w; x++) {
          p.set(x, y, jitter(x <= 8 - w + 1 || y > 10 ? 0x7b3fbf : 0xb57be8, rng, 10));
        }
      }
      p.set(7, 5, 0xe6c4ff);
      p.set(8, 5, 0xe6c4ff);
    });
    // 花之森林签名纹理（末位追加，既有 tile 索引不变）：一簇多色小花
    this.painters.set('bloom_cluster', (p, rng) => {
      p.clear();
      // 绿色茎叶：几根从底部散开的细茎 + 散落叶片
      for (const x0 of [5, 7, 9, 11]) {
        const top = 6 + ((rng() * 4) | 0);
        for (let y = top; y < TILE; y++) {
          const x = x0 + Math.round(Math.sin((15 - y) * 0.4 + x0) * 0.8);
          p.set(x, y, jitter(y === top ? 0x66a84d : 0x4c8a3f, rng, 10));
        }
      }
      blob(p, rng, 0x66a84d, 6, 3);
      // 3~5 朵半径 2~3 的小花：粉 / 黄 / 白，花心用橙黄点缀
      const palette = [0xf48fb8, 0xffd65c, 0xf7f4ea];
      const count = 3 + ((rng() * 3) | 0);
      for (let i = 0; i < count; i++) {
        const cx = 3 + ((rng() * 10) | 0);
        const cy = 3 + ((rng() * 8) | 0);
        const color = palette[(rng() * palette.length) | 0];
        const r = 2 + ((rng() * 2) | 0);
        for (let y = cy - r; y <= cy + r; y++) {
          for (let x = cx - r; x <= cx + r; x++) {
            const dx = x - cx;
            const dy = y - cy;
            if (dx * dx + dy * dy > r * r + 0.5) continue;
            p.set(x, y, jitter(color, rng, 10));
          }
        }
        p.set(cx, cy, jitter(0xffb03a, rng, 10));
      }
      shadeEdges(p, 0.86);
    });
    // 1.6.1-alpha.1 极寒内容：霜冰 / 压实冰 / 蓝冰，追加在末尾以保持既有 tile 索引不变
    this.painters.set('frost_ice', (p, rng) => {
      fillNoise(p, rng, 0xbfe6f5, 10);
      blob(p, rng, 0x9fd0ea, 6, 4);
      blob(p, rng, 0xe2f6ff, 5, 3);
      for (let i = 0; i < 3; i++) {
        let x = 2 + ((rng() * 12) | 0);
        let y = 2 + ((rng() * 10) | 0);
        for (let k = 0; k < 5; k++) {
          p.set(x, y, jitter(0xf4fbff, rng, 5));
          x += ((rng() * 3) | 0) - 1;
          y += 1;
        }
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('packed_ice', (p, rng) => {
      fillNoise(p, rng, 0x9dc8dd, 9);
      for (let y = 0; y < TILE; y += 4) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.7) p.set(x, y, jitter(0x7faec4, rng, 5));
      }
      shadeEdges(p, 0.88);
    });
    this.painters.set('blue_ice', (p, rng) => {
      fillNoise(p, rng, 0x5f9fc4, 12);
      blob(p, rng, 0x3f7fa8, 7, 5);
      blob(p, rng, 0x8fc6e0, 5, 3);
      shadeEdges(p, 0.85);
    });
    // 1.6.2-alpha.1 深邃之海：海床 / 珊瑚 / 海晶系等，追加在末尾以保持既有 tile 索引不变
    const coralFan = (base: number, tip: number) => (p: Px, rng: () => number) => {
      p.clear();
      // 扇形枝桠：从底部节点向上分叉的三根枝条
      for (const dx of [-3, 0, 3]) {
        let x = 8 + dx;
        let y = 13;
        for (let k = 0; k < 11; k++) {
          p.set(x, y, jitter(base, rng, 12));
          if (k > 6) p.set(x + 1, y, jitter(tip, rng, 10));
          x += dx === 0 ? ((rng() * 3) | 0) - 1 : dx > 0 ? (rng() < 0.7 ? 1 : 0) : rng() < 0.7 ? -1 : 0;
          y -= 1;
          if (y < 1) break;
        }
      }
      p.set(8, 14, 0x8a6d4a); // 底部固着节点
    };
    this.painters.set('trench_stone', (p, rng) => {
      fillNoise(p, rng, 0x3e4a52, 7);
      blob(p, rng, 0x33404a, 7, 5);
      blob(p, rng, 0x4a585f, 6, 4);
      // 深海沉积层理与细裂缝
      for (const y of [5, 11]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.5) p.set(x, y, jitter(0x2c3842, rng, 4));
      }
      for (let i = 0; i < 6; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x51636b, rng, 5));
    });
    this.painters.set('deep_mud', (p, rng) => {
      fillNoise(p, rng, 0x3a3f4f, 6);
      blob(p, rng, 0x333848, 8, 5);
      blob(p, rng, 0x444a5c, 6, 4);
      // 湿泥的高光点
      for (let i = 0; i < 5; i++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0x4e5568, rng, 5));
    });
    const coralCube = (base: number, dark: number, tip: number) => (p: Px, rng: () => number) => {
      fillNoise(p, rng, base, 8);
      blob(p, rng, dark, 7, 5);
      // 珊瑚虫孔：成排小凹点
      for (let k = 0; k < 10; k++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, tip);
        p.set(x, y + 1, jitter(dark, rng, 5));
      }
      shadeEdges(p, 0.9);
    };
    this.painters.set('tube_coral', coralCube(0x0f5ea8, 0x0a4880, 0x63c8e8));
    this.painters.set('brain_coral', coralCube(0xd875a4, 0xa94e78, 0xf2b9d3));
    this.painters.set('bubble_coral', coralCube(0x9a5bc4, 0x7140a0, 0xd7a6ef));
    this.painters.set('fire_coral', coralCube(0xc23a3a, 0x8f2626, 0xf2907c));
    this.painters.set('horn_coral', coralCube(0xd1b23f, 0x9f852a, 0xf2e58e));
    this.painters.set('tube_coral_fan', coralFan(0x1a6fc0, 0x9fd8ef));
    this.painters.set('brain_coral_fan', coralFan(0xe084b0, 0xf7cddd));
    this.painters.set('bubble_coral_fan', coralFan(0xa665cf, 0xdfb3f2));
    this.painters.set('fire_coral_fan', coralFan(0xd04545, 0xf4a293));
    this.painters.set('horn_coral_fan', coralFan(0xddc14e, 0xf5ec9e));
    this.painters.set('prismarine', (p, rng) => {
      fillNoise(p, rng, 0x5e9c86, 8);
      // 海晶石纹：深浅交错的板块
      blob(p, rng, 0x4b8a74, 7, 5);
      blob(p, rng, 0x74b29a, 6, 4);
      for (let k = 0; k < 12; k++) {
        const x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        p.set(x, y, jitter(0x3d7462, rng, 5));
        p.set(x + 1, y, jitter(0x6ea892, rng, 5));
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('prismarine_bricks', (p, rng) => {
      fillNoise(p, rng, 0x63a48d, 6);
      // 砖缝：2×2 大砖布局
      for (const y of [0, 7, 8, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x3f7462, rng, 4));
      for (const y of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) {
        p.set(7, y, jitter(0x457a66, rng, 4));
        p.set(15, y, jitter(0x457a66, rng, 4));
        p.set(0, y, jitter(0x6fab95, rng, 5));
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('dark_prismarine', (p, rng) => {
      fillNoise(p, rng, 0x2f5446, 6);
      for (const y of [0, 7, 8, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x1f3d31, rng, 4));
      for (const y of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) {
        p.set(7, y, jitter(0x24453a, rng, 4));
        p.set(15, y, jitter(0x24453a, rng, 4));
      }
      for (let k = 0; k < 8; k++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x4a7c66, rng, 6));
      shadeEdges(p, 0.9);
    });
    this.painters.set('prismarine_pillar', (p, rng) => {
      fillNoise(p, rng, 0x66a890, 6);
      // 竖向棱纹
      for (const x of [1, 6, 9, 14]) {
        for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x4c8a72, rng, 5));
      }
      for (const x of [3, 12]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.6) p.set(x, y, jitter(0x7cbca3, rng, 5));
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('mossy_prismarine', (p, rng) => {
      fillNoise(p, rng, 0x56876f, 8);
      blob(p, rng, 0x436a58, 7, 5);
      // 苔斑：湿绿小簇
      for (let k = 0; k < 7; k++) {
        const x = 1 + ((rng() * 13) | 0);
        const y = 1 + ((rng() * 13) | 0);
        const c = jitter(0x6f9e4c, rng, 8);
        p.set(x, y, c);
        p.set(x + 1, y, jitter(0x7bae57, rng, 8));
        p.set(x, y + 1, jitter(0x628e42, rng, 8));
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('sea_lantern', (p, rng) => {
      fillNoise(p, rng, 0xb8dcc2, 6);
      // 海晶灯芯：发光核心 + 边框暗棱
      blob(p, rng, 0xd9f2e2, 6, 4);
      for (const y of [0, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x5e8a76, rng, 4));
      for (const x of [0, 15]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x5e8a76, rng, 4));
      for (let k = 0; k < 6; k++) p.set(2 + ((rng() * 12) | 0), 2 + ((rng() * 12) | 0), 0xf4fff8);
      shadeEdges(p, 0.95);
    });
    this.painters.set('sponge', (p, rng) => {
      fillNoise(p, rng, 0xc7b544, 8);
      // 海绵孔：密集暗色凹点
      for (let k = 0; k < 26; k++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(0x8f7f2a, rng, 6));
        if (rng() < 0.5) p.set(x + 1, y, jitter(0x9a8a32, rng, 6));
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('wet_sponge', (p, rng) => {
      fillNoise(p, rng, 0xa3a04a, 8);
      for (let k = 0; k < 26; k++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(0x5f7a56, rng, 6));
        if (rng() < 0.5) p.set(x + 1, y, jitter(0x6f8a60, rng, 6));
      }
      // 湿润高光
      for (let k = 0; k < 4; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), 0x7fa06e);
      shadeEdges(p, 0.92);
    });
    this.painters.set('bone_block', (p, rng) => {
      fillNoise(p, rng, 0xc9c1a3, 5);
      // 骨节：竖向分节与暗缝
      for (const y of [3, 4, 9, 10, 15]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x948c6f, rng, 4));
      }
      for (const x of [4, 11]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.4) p.set(x, y, jitter(0xb5ad8e, rng, 5));
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('kelp_block', (p, rng) => {
      fillNoise(p, rng, 0x3e5c30, 7);
      // 压实海带束：交叠叶条
      for (let k = 0; k < 14; k++) {
        let x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        const len = 3 + ((rng() * 5) | 0);
        for (let s = 0; s < len; s++) {
          p.set(x, y, jitter(0x517d3c, rng, 7));
          x += ((rng() * 3) | 0) - 1;
        }
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('bubble_column', (p, rng) => {
      p.clear();
      // 水柱体：竖向气泡串
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x3f6fd0, rng, 8), 190);
      for (const bx of [3, 8, 12]) {
        let y = 14 - ((rng() * 3) | 0);
        while (y > 0) {
          p.set(bx + (((rng() * 2) | 0) - 1), y, 0xd8ecff, 235);
          y -= 2 + ((rng() * 2) | 0);
        }
      }
    });
    this.painters.set('glow_algae', (p, rng) => {
      p.clear();
      // 发光藻丝：贴地蔓生的亮青丝带
      for (const dx of [2, 5, 9, 12]) {
        let y = 13;
        for (let k = 0; k < 5 + ((rng() * 4) | 0); k++) {
          p.set(dx + (((rng() * 2) | 0) - 1), y, jitter(0x7df2cf, rng, 10));
          y -= 1;
          if (y < 2) break;
        }
      }
      for (let k = 0; k < 5; k++) p.set(1 + ((rng() * 14) | 0), 12 + ((rng() * 3) | 0), jitter(0xa5ffe4, rng, 8));
    });
    this.painters.set('tall_seagrass', (p, rng) => {
      p.clear();
      // 高海草：更长的叶带
      for (const dx of [3, 5, 8, 10, 12]) {
        let x = dx;
        for (let y = 15; y > 1; y--) {
          p.set(x, y, jitter(0x3f8f52, rng, 9));
          if (rng() < 0.3) x += rng() < 0.5 ? -1 : 1;
          if (x < 0) x = 0;
          if (x > 15) x = 15;
        }
      }
    });
    this.painters.set('thin_ice', (p, rng) => {
      p.clear();
      // 薄冰：更透、裂纹更多
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xaad4ee, rng, 8), 150);
      for (let k = 0; k < 7; k++) {
        let x = (rng() * 14) | 0;
        let y = (rng() * 14) | 0;
        for (let s = 0; s < 6; s++) {
          p.set(x, y, 0xdff2ff, 225);
          x += ((rng() * 3) | 0) - 1;
          y += ((rng() * 3) | 0) - 1;
        }
      }
    });
    this.painters.set('shell_sand', (p, rng) => {
      fillNoise(p, rng, 0xd9cba6, 6);
      blob(p, rng, 0xcbbc94, 6, 4);
      // 贝壳碎：白 / 粉小片
      const shells = [0xf2ede2, 0xeec2cd, 0xdfe8f2];
      for (let k = 0; k < 9; k++) {
        const x = 1 + ((rng() * 13) | 0);
        const y = 1 + ((rng() * 13) | 0);
        const c = shells[(rng() * shells.length) | 0];
        p.set(x, y, c);
        p.set(x + 1, y, jitter(c, rng, 5));
      }
      shadeEdges(p, 0.94);
    });
    this.painters.set('starfish', (p, rng) => {
      p.clear();
      // 海星：五角星身 + 中心亮点
      const cx = 8;
      const cy = 8;
      for (let a = 0; a < 5; a++) {
        const ang = (a * 72 - 90) * (Math.PI / 180);
        for (let r = 1; r <= 6; r++) {
          const x = Math.round(cx + Math.cos(ang) * r);
          const y = Math.round(cy + Math.sin(ang) * r);
          p.set(x, y, jitter(0xe08a4a, rng, 8));
          if (r <= 3) {
            p.set(x + 1, y, jitter(0xd0763a, rng, 8));
            p.set(x, y + 1, jitter(0xd0763a, rng, 8));
          }
        }
      }
      p.set(cx, cy, 0xf2b97e);
    });
    this.painters.set('sea_urchin', (p, rng) => {
      p.clear();
      // 海胆：深色球体 + 放射尖刺
      blob(p, rng, 0x4a3550, 5, 4);
      for (let a = 0; a < 10; a++) {
        const ang = a * 36 * (Math.PI / 180);
        let x = 8 + Math.cos(ang) * 2;
        let y = 8 + Math.sin(ang) * 2;
        for (let r = 0; r < 4; r++) {
          p.set(Math.round(x), Math.round(y), jitter(0x2e2138, rng, 6));
          x += Math.cos(ang);
          y += Math.sin(ang);
        }
      }
      p.set(8, 8, 0x6a4f78);
    });
    // ---- 深邃之海：鱼肉物品图标，追加在末尾保持既有 tile 索引不变 ----
    // 鱼形图标工厂：横向鱼身 + 分叉尾 + 眼点；熟鱼加烤纹
    const fishIconPainter =
      (body: number, belly: number, fin: number, cooked = false): Painter =>
      (p, rng) => {
        p.clear();
        const bodyC = (x: number, y: number) => p.set(x, y, jitter(body, rng, 6));
        // 鱼身（横向纺锤，2~12 列）
        for (let x = 2; x <= 12; x++) {
          const half = x <= 4 || x >= 10 ? 1 : 2;
          for (let y = 8 - half; y <= 8 + half; y++) bodyC(x, y);
        }
        // 腹部
        for (let x = 4; x <= 11; x++) p.set(x, 10, jitter(belly, rng, 5));
        // 分叉尾
        for (const dy of [-2, -1, 0, 1, 2]) p.set(13, 8 + dy, jitter(fin, rng, 6));
        p.set(14, 6, jitter(fin, rng, 6));
        p.set(14, 10, jitter(fin, rng, 6));
        p.set(15, 5, jitter(fin, rng, 6));
        p.set(15, 11, jitter(fin, rng, 6));
        // 背鳍
        for (const x of [6, 7, 8]) p.set(x, 5, jitter(fin, rng, 6));
        // 眼点
        p.set(3, 7, 0xf4f0ea);
        p.set(3, 8, 0x141414);
        if (cooked) {
          // 烤纹：两道焦色斜杠
          for (const [x0, y0] of [
            [5, 6],
            [9, 6],
          ] as const) {
            for (let k = 0; k < 5; k++) p.set(x0 + k, Math.min(11, y0 + k), jitter(0x6a4a2a, rng, 5));
          }
        }
      };
    this.painters.set('cod', fishIconPainter(0x8a9a6a, 0xc9cba0, 0x5f7a4a));
    this.painters.set('salmon', fishIconPainter(0xa04a3e, 0xd8b09a, 0x7c352c));
    this.painters.set('tropical_fish', fishIconPainter(0xe88835, 0xf2c14e, 0xc25a1e));
    this.painters.set('pufferfish', (p, rng) => {
      p.clear();
      // 河豚图标：圆球 + 短刺
      for (let y = 4; y <= 12; y++) {
        for (let x = 4; x <= 12; x++) {
          if ((x === 4 || x === 12) && (y === 4 || y === 12)) continue;
          p.set(x, y, jitter(0xd8b04a, rng, 7));
        }
      }
      for (const [sx, sy] of [
        [3, 8],
        [13, 8],
        [8, 3],
        [8, 13],
        [5, 5],
        [11, 5],
        [5, 11],
        [11, 11],
      ] as const) {
        p.set(sx, sy, jitter(0x8a6a2a, rng, 5));
      }
      p.set(6, 7, 0xf4f0ea);
      p.set(6, 8, 0x141414);
      p.set(10, 7, 0xf4f0ea);
      p.set(10, 8, 0x141414);
    });
    this.painters.set('cooked_cod', fishIconPainter(0x9aa87e, 0xd8d8b0, 0x6a7a4a, true));
    this.painters.set('cooked_salmon', fishIconPainter(0xc0704f, 0xe8c0a0, 0x9a5038, true));
    // ---- 热带风光：蟹腿物品图标（生 / 熟），追加在末尾保持既有 tile 索引不变 ----
    const crabLegPainter =
      (shell: number, meat: number, cooked: boolean): Painter =>
      (p, rng) => {
        p.clear();
        // 斜置蟹腿：分段壳节 + 尖端；熟蟹腿加烤色
        for (let k = 0; k < 8; k++) {
          const x = 3 + k;
          const y = 12 - k;
          p.set(x, y, jitter(shell, rng, 6));
          p.set(x + 1, y, jitter(cooked ? 0xb06a30 : meat, rng, 6));
          if (k % 3 === 2) p.set(x, y + 1, jitter(cooked ? 0x8a4a1e : 0x8f3a30, rng, 5));
        }
        // 腿尖
        p.set(11, 4, jitter(meat, rng, 5));
        p.set(12, 3, jitter(meat, rng, 5));
        // 断口露肉
        p.set(3, 12, jitter(meat, rng, 4));
        p.set(4, 12, jitter(meat, rng, 4));
      };
    this.painters.set('crab_leg', crabLegPainter(0xc4453a, 0xf2e8dc, false));
    this.painters.set('cooked_crab_leg', crabLegPainter(0xb0543a, 0xf2ddb8, true));
    // ---- 1.6.4 热带风光：棕榈 / 椰子 / 红树林 / 火山 / 沙滩装饰，追加在末尾保持既有 tile 索引不变 ----
    // 棕榈原木：浅色木质 + 环状叶鞘节疤（侧面横带，区别于纵向纹的温带树）
    this.painters.set('palm_log_side', (p, rng) => {
      fillNoise(p, rng, 0xb9985e, 6);
      for (const y of [2, 7, 12]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x8f6f42, rng, 5));
      }
      blob(p, rng, 0xcbb078, 5, 4);
      shadeEdges(p, 0.92);
    });
    this.painters.set('palm_log_top', logTopPainter(0xc9a86e, 0xa8874e, 0x8f6f42));
    this.painters.set('palm_planks', contentPlank(0xc9a86e, 0x8f6f42, 0xe0c48e, [4, 11, 2, 9]));
    this.painters.set('palm_leaves', leavesPainter([0x4a7a2e, 0x5a8a38, 0x6a9a44, 0x7aaa50]));
    this.painters.set('palm_sapling', saplingPainter(0x4f8a34, 0x6fa84a, 0x8f6f42));
    this.painters.set('palm_wood', (p, rng) => {
      logSidePainter(0xb9985e, 0x8f6f42, 0xcbb078, true)(p, rng);
      // 全皮面：顶部也铺侧纹
      for (let x = 0; x < TILE; x++) p.set(x, 0, jitter(0x8f6f42, rng, 5));
    });
    // 茅草块：交错编织的干草束
    this.painters.set('thatch', (p, rng) => {
      fillNoise(p, rng, 0xc2a552, 8);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          if ((x + y) % 4 === 0) p.set(x, y, jitter(0x9a7f3a, rng, 6));
          else if ((x + y) % 4 === 2) p.set(x, y, jitter(0xd8bd6e, rng, 6));
        }
      }
      shadeEdges(p, 0.9);
    });
    // 椰子：棕色球壳三孔 / 椰碗：开口白瓤 / 椰棕：乱纤维
    this.painters.set('coconut', (p, rng) => {
      fillNoise(p, rng, 0x6f4e2e, 8);
      blob(p, rng, 0x5a3e22, 6, 4);
      blob(p, rng, 0x8a6840, 5, 3);
      // 顶部三孔
      for (const [hx, hy] of [
        [6, 5],
        [9, 5],
        [7, 8],
      ] as const) {
        p.set(hx, hy, 0x2e1f10);
        p.set(hx + 1, hy, jitter(0x3a2814, rng, 4));
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('split_coconut', (p, rng) => {
      fillNoise(p, rng, 0x6f4e2e, 8);
      // 开口：白色椰肉环
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          if (d < 3.5) p.set(x, y, jitter(0xf2ece0, rng, 5));
          else if (d < 4.5) p.set(x, y, jitter(0x8a6840, rng, 5));
        }
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('coconut_fiber', (p, rng) => {
      fillNoise(p, rng, 0x9a7448, 9);
      for (let k = 0; k < 16; k++) {
        let x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        const len = 3 + ((rng() * 5) | 0);
        for (let s = 0; s < len; s++) {
          p.set(x, y, jitter(0x7c5c34, rng, 7));
          x += rng() < 0.6 ? 1 : 0;
        }
      }
      shadeEdges(p, 0.92);
    });
    // 红树林：暗红木质 / 灰绿叶 / 交错气根 / 湿泥
    this.painters.set('mangrove_log_side', (p, rng) => {
      fillNoise(p, rng, 0x6e4a38, 7);
      for (const x of [0, 5, 10, 15]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.75) p.set(x, y, jitter(0x4c3024, rng, 6));
      }
      blob(p, rng, 0x8a6348, 5, 4);
      shadeEdges(p, 0.92);
    });
    this.painters.set('mangrove_log_top', logTopPainter(0x8a6348, 0x5c3e2e, 0x4c3024));
    this.painters.set('mangrove_leaves', leavesPainter([0x3a5a2a, 0x4a6a34, 0x5a7a3e, 0x6a8a48]));
    this.painters.set('mangrove_roots', (p, rng) => {
      fillNoise(p, rng, 0x5c3e2e, 8);
      // 交错气根：多股斜向盘绕的深色根条
      for (let k = 0; k < 7; k++) {
        let x = (rng() * TILE) | 0;
        let y = (rng() * TILE) | 0;
        for (let s = 0; s < 7; s++) {
          p.set(x, y, jitter(0x3a2618, rng, 6));
          x += ((rng() * 3) | 0) - 1;
          y += rng() < 0.7 ? 1 : 0;
          if (y >= TILE) break;
        }
      }
      blob(p, rng, 0x6e4a38, 5, 3);
      shadeEdges(p, 0.9);
    });
    this.painters.set('mangrove_mud', (p, rng) => {
      fillNoise(p, rng, 0x4a4034, 6);
      blob(p, rng, 0x3e3628, 7, 4);
      // 湿泥高光
      for (let k = 0; k < 5; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0x5c5040, rng, 5));
      shadeEdges(p, 0.92);
    });
    // 火山系：黑沙 / 火山岩 / 浮石（多孔）/ 硫磺（黄结晶）/ 熔岩壳（暗壳亮缝）
    this.painters.set('black_sand', (p, rng) => {
      fillNoise(p, rng, 0x2e2a28, 9);
      blob(p, rng, 0x242220, 7, 4);
      blob(p, rng, 0x3c3835, 6, 3);
      for (let k = 0; k < 6; k++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x4a4642, rng, 4));
    });
    this.painters.set('volcanic_rock', (p, rng) => {
      fillNoise(p, rng, 0x3e3a38, 8);
      blob(p, rng, 0x2e2b29, 7, 5);
      blob(p, rng, 0x4e4a47, 6, 4);
      for (let k = 0; k < 4; k++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x5a5552, rng, 4));
      shadeEdges(p, 0.9);
    });
    this.painters.set('volcanic_scoria', (p, rng) => {
      fillNoise(p, rng, 0x544a44, 8);
      // 浮石孔洞：密集暗色凹点
      for (let k = 0; k < 22; k++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(0x2e2824, rng, 5));
      }
      shadeEdges(p, 0.92);
    });
    this.painters.set('sulfur_block', (p, rng) => {
      fillNoise(p, rng, 0xd8b83a, 7);
      blob(p, rng, 0xb8982a, 6, 4);
      // 硫磺结晶：斜向亮黄短棱
      for (let k = 0; k < 6; k++) {
        let x = 1 + ((rng() * 13) | 0);
        let y = 1 + ((rng() * 13) | 0);
        for (let s = 0; s < 4; s++) {
          p.set(x, y, jitter(0xf2dc6a, rng, 6));
          x += 1;
          y += rng() < 0.5 ? 1 : 0;
        }
      }
      shadeEdges(p, 0.94);
    });
    this.painters.set('magma_crust', (p, rng) => {
      fillNoise(p, rng, 0x3a3028, 8);
      // 发光熔岩缝：暗壳之间透出橙红
      for (const y of [3, 8, 13]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.7) p.set(x, y, jitter(0xe86a2a, rng, 10));
      }
      for (const x of [5, 11]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.5) p.set(x, y, jitter(0xd8581e, rng, 10));
      }
      shadeEdges(p, 0.9);
    });
    // 海螺：螺旋纹贝壳 / 星砂：含星碎的浅砂 / 浮木：风化灰木
    this.painters.set('conch', (p, rng) => {
      fillNoise(p, rng, 0xe8b8a0, 6);
      // 螺旋纹：从中心向外的粉色环带
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.sqrt((x - 8) * (x - 8) + (y - 8) * (y - 8));
          if ((d | 0) % 4 === 1) p.set(x, y, jitter(0xc88a78, rng, 7));
        }
      }
      blob(p, rng, 0xf2d8c8, 5, 3);
      shadeEdges(p, 0.94);
    });
    this.painters.set('star_sand', (p, rng) => {
      fillNoise(p, rng, 0xe6d8ac, 6);
      blob(p, rng, 0xd8c89c, 6, 4);
      // 星星碎：四芒星点
      for (const [sx, sy] of [
        [4, 4],
        [11, 7],
        [6, 12],
        [13, 12],
      ] as const) {
        p.set(sx, sy, jitter(0xfff4d8, rng, 4));
        p.set(sx - 1, sy, jitter(0xe8d8a8, rng, 4));
        p.set(sx + 1, sy, jitter(0xe8d8a8, rng, 4));
        p.set(sx, sy - 1, jitter(0xe8d8a8, rng, 4));
        p.set(sx, sy + 1, jitter(0xe8d8a8, rng, 4));
      }
      shadeEdges(p, 0.95);
    });
    this.painters.set('driftwood', (p, rng) => {
      fillNoise(p, rng, 0x9a8a72, 7);
      // 风化木纹：灰调纵纹 + 海水褪色斑
      for (const x of [0, 5, 10, 15]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.7) p.set(x, y, jitter(0x6e604c, rng, 6));
      }
      blob(p, rng, 0xb0a088, 6, 4);
      shadeEdges(p, 0.92);
    });
    this.painters.set('tropical_grass', (p, rng) => {
      p.clear();
      // 热带草丛：更高的宽叶束（灰度，随群系染色）
      for (const dx of [2, 4, 6, 9, 11, 13]) {
        let x = dx;
        for (let y = 15; y > 3 + ((rng() * 3) | 0); y--) {
          p.set(x, y, jitter(0x9a9a9a, rng, 8));
          if (rng() < 0.25) x += rng() < 0.5 ? -1 : 1;
          if (x < 0) x = 0;
          if (x > 15) x = 15;
        }
      }
    });
    this.painters.set('palm_lantern', (p, rng) => {
      fillNoise(p, rng, 0xc9a86e, 6);
      // 灯芯：透光窗格
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) p.set(x, y, jitter(0xf8e8b0, rng, 5));
      }
      for (const y of [3, 12]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x8f6f42, rng, 5));
      shadeEdges(p, 0.94);
    });
    this.painters.set('volcano_vent', (p, rng) => {
      fillNoise(p, rng, 0x2e2b29, 7);
      blob(p, rng, 0x242220, 6, 4);
      // 喷气口：中央亮橙喷口
      for (let y = 6; y <= 9; y++) {
        for (let x = 6; x <= 9; x++) p.set(x, y, jitter(0xe86a2a, rng, 10));
      }
      p.set(7, 7, 0xf8b060);
      p.set(8, 8, 0xf8b060);
      shadeEdges(p, 0.9);
    });
    this.painters.set('tiki_torch', (p, rng) => {
      p.clear();
      // 提基火把：木柄 + 编织托座 + 顶部火焰
      for (let y = 6; y < TILE; y++) p.set(7, y, jitter(0x8f6f42, rng, 6));
      for (let y = 6; y < TILE; y++) p.set(8, y, jitter(0x7c5c34, rng, 6));
      for (const [tx, ty] of [
        [6, 6],
        [9, 6],
        [7, 5],
        [8, 5],
      ] as const) {
        p.set(tx, ty, jitter(0xc9a86e, rng, 6));
      }
      for (const [fx, fy, fc] of [
        [7, 4, 0xf2a83a],
        [8, 4, 0xf8c868],
        [7, 3, 0xf8c868],
        [8, 3, 0xf2a83a],
        [7, 2, 0xe87a2a],
        [8, 2, 0xe87a2a],
      ] as const) {
        p.set(fx, fy, fc);
      }
    });
    this.painters.set('mangrove_sapling', saplingPainter(0x4c6a34, 0x5f8a44, 0x6e4a38));
    // ---- 1.6.5 荒芜的大陆：干裂土 / 盐 / 骨 / 枯木 / 遗迹 / 鬼火，追加在末尾保持既有 tile 索引不变 ----
    // 干裂土：浅褐底 + 深色龟裂纹（斜向多边形裂缝，区别于普通泥土的均匀颗粒）
    this.painters.set('cracked_dirt', (p, rng) => {
      fillNoise(p, rng, 0x9a7a52, 7);
      // 龟裂纹：三段斜向主缝 + 支缝，缝色更深
      for (const [x0, y0, dx, dy, len] of [
        [2, 3, 1, 1, 6],
        [11, 1, 0, 1, 8],
        [4, 10, 1, 0, 7],
        [12, 9, -1, 1, 4],
        [1, 13, 1, 0, 5],
      ] as const) {
        let x = x0,
          y = y0;
        for (let k = 0; k < len; k++) {
          p.set(x, y, jitter(0x6a4e30, rng, 5));
          if (rng() < 0.3) p.set(x + 1, y, jitter(0x7a5a3a, rng, 5));
          x += dx;
          y += dy;
        }
      }
      blob(p, rng, 0x8a6a44, 4, 3);
      shadeEdges(p, 0.92);
    });
    // 枯败土：暗灰褐腐殖层 + 零星浅色腐斑（枯木林地表）
    this.painters.set('withered_soil', (p, rng) => {
      fillNoise(p, rng, 0x5c503c, 6);
      blob(p, rng, 0x4a4030, 6, 4);
      for (let k = 0; k < 8; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0x706250, rng, 6));
      shadeEdges(p, 0.92);
    });
    // 荒黏土：灰青底 + 深色干缩缝（干涸湖底的黏土层）
    this.painters.set('barren_clay', (p, rng) => {
      fillNoise(p, rng, 0x8a8272, 6);
      for (const y of [4, 9, 13]) for (let x = 0; x < TILE; x++) if (rng() < 0.6) p.set(x, y, jitter(0x6a6252, rng, 5));
      blob(p, rng, 0x9a9282, 5, 3);
      shadeEdges(p, 0.92);
    });
    // 粗岩：大颗粒碎屑岩，浅深石粒混杂（荒芜地下填充）
    this.painters.set('coarse_stone', (p, rng) => {
      fillNoise(p, rng, 0x7e7a74, 7);
      for (let k = 0; k < 26; k++) {
        const x = 1 + ((rng() * 14) | 0),
          y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(rng() < 0.5 ? 0x5a5650 : 0x9a968e, rng, 6));
        if (rng() < 0.5) p.set(x + 1, y, jitter(0x6a6660, rng, 6));
      }
      shadeEdges(p, 0.9);
    });
    // 灰沙：风吹细沙，浅灰带极细噪点（下落方块）
    this.painters.set('dust_sand', (p, rng) => {
      fillNoise(p, rng, 0xb0a48e, 5);
      blob(p, rng, 0xa0947e, 5, 4);
      blob(p, rng, 0xbcb09a, 6, 3);
    });
    // 灰烬层：火山灰般的中灰底 + 深灰絮斑
    this.painters.set('ash_layer', (p, rng) => {
      fillNoise(p, rng, 0x8e8a86, 6);
      blob(p, rng, 0x767270, 7, 4);
      blob(p, rng, 0x9e9a96, 5, 3);
      for (let k = 0; k < 6; k++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x646260, rng, 4));
    });
    // 焦土：深棕黑炭化底 + 未燃尽的橙红余点（遗迹地基用）
    this.painters.set('charred_soil', (p, rng) => {
      fillNoise(p, rng, 0x3a322c, 6);
      blob(p, rng, 0x2e2824, 7, 4);
      for (let k = 0; k < 5; k++) {
        const x = 1 + ((rng() * 14) | 0),
          y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(0x8a4a22, rng, 8));
        if (rng() < 0.5) p.set(x + 1, y, jitter(0xb05e2a, rng, 8));
      }
      shadeEdges(p, 0.9);
    });
    // 盐壳：近白底 + 灰白晶纹 + 浅青反光点（盐碱滩地表）
    this.painters.set('salt_crust', (p, rng) => {
      fillNoise(p, rng, 0xe6e2da, 4);
      for (const y of [5, 10]) for (let x = 0; x < TILE; x++) if (rng() < 0.55) p.set(x, y, jitter(0xd2cec6, rng, 4));
      for (let k = 0; k < 7; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0xb8d4d0, rng, 5));
      blob(p, rng, 0xdedad2, 4, 3);
    });
    // 盐块：压缩盐锭，白晶 + 斜向青灰晶棱
    this.painters.set('salt_block', (p, rng) => {
      fillNoise(p, rng, 0xeeeae2, 4);
      for (let k = 0; k < 5; k++) {
        let x = 1 + ((rng() * 12) | 0),
          y = 1 + ((rng() * 12) | 0);
        for (let s = 0; s < 4; s++) {
          p.set(x, y, jitter(0xc2d8d4, rng, 5));
          x += 1;
          y += rng() < 0.5 ? 1 : 0;
        }
      }
      shadeEdges(p, 0.94);
    });
    // 骨片：漂白骨面 + 骨小孔
    this.painters.set('bone_shard', (p, rng) => {
      fillNoise(p, rng, 0xd8d2c4, 5);
      blob(p, rng, 0xc8c2b4, 6, 4);
      for (const [hx, hy] of [
        [4, 4],
        [11, 6],
        [6, 11],
        [12, 12],
      ] as const) {
        p.set(hx, hy, jitter(0xa8a294, rng, 4));
        p.set(hx + 1, hy + 1, jitter(0x8a8474, rng, 4));
      }
      shadeEdges(p, 0.93);
    });
    // 枯木：灰褐扭曲木纹（纵向深纹 + 风化白斑）
    this.painters.set('dead_log_side', (p, rng) => {
      logSidePainter(0x6e6254, 0x4c4238, 0x8a7e6c, true)(p, rng);
      // 风化白斑：暴露的灰白色木质
      for (let k = 0; k < 7; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0xb0a894, rng, 6));
    });
    this.painters.set('dead_log_top', logTopPainter(0x8a7e6c, 0x6a5e50, 0x4c4238));
    // 枯木板：同色系板材（深缝 + 灰面）
    this.painters.set('dead_planks', contentPlank(0x8a7e6c, 0x5c5246, 0xa29884, [3, 10, 6, 13]));
    // 枯叶：4×4 棋盘枯棕斑块（不走 leavesPainter 的灰度映射——枯叶不染色，直接画棕色）
    this.painters.set('dead_leaves', (p, rng) => {
      p.clear();
      const tones = [0x8a7452, 0x7a6444, 0x9a845e, 0x6a5638];
      for (let cy = 0; cy < 4; cy++) {
        for (let cx = 0; cx < 4; cx++) {
          const base = tones[(rng() * tones.length) | 0];
          for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
              const edge = x === 0 || y === 0 || x === 3 || y === 3;
              if (edge && rng() < 0.1) continue;
              p.set(cx * 4 + x, cy * 4 + y, jitter(base, rng, 7));
            }
          }
        }
      }
      for (let i = 0; i < 5; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0, 0);
    });
    // 枯枝：贴地断枝，分叉裸枝
    this.painters.set('dead_branch', (p, rng) => {
      p.clear();
      let x = 7;
      for (let y = 15; y >= 6; y--) {
        p.set(x, y, jitter(0x5c5246, rng, 6));
        if (rng() < 0.22) x += rng() < 0.5 ? -1 : 1;
        x = Math.max(4, Math.min(11, x));
      }
      // 两根斜出的短叉
      for (const [bx, by, dx] of [
        [x, 9, -1],
        [x, 12, 1],
      ] as const) {
        let cx = bx,
          cy = by;
        for (let k = 0; k < 3; k++) {
          p.set(cx, cy, jitter(0x6a5e50, rng, 6));
          cx += dx;
          cy -= 1;
        }
      }
    });
    // 枯木苗：细杆 + 顶部一小撮灰叶
    this.painters.set('dead_sapling', saplingPainter(0x7e7264, 0x948874, 0x5c5246));
    // 风化砖：石砖 + 缺角 + 风蚀浅斑（遗迹墙体）
    this.painters.set('ruin_bricks', (p, rng) => {
      fillNoise(p, rng, 0x968e82, 6);
      // 砖缝：双横一竖的错缝砌法
      for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6a6258, rng, 5));
      for (const [x, y0, y1] of [
        [5, 1, 4],
        [11, 1, 4],
        [2, 6, 9],
        [8, 6, 9],
        [14, 6, 9],
        [5, 11, 14],
        [11, 11, 14],
      ] as const) {
        for (let y = y0; y <= y1; y++) p.set(x, y, jitter(0x6a6258, rng, 5));
      }
      // 风蚀浅斑 + 缺角
      for (let k = 0; k < 8; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0xa8a094, rng, 6));
      p.set(0, 0, 0x7e766a);
      p.set(15, 15, 0x7e766a);
      shadeEdges(p, 0.92);
    });
    // 苔纹风化砖：同款砖 + 青苔绿斑（时间感）
    this.painters.set('ruin_mossy', (p, rng) => {
      fillNoise(p, rng, 0x968e82, 6);
      for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6a6258, rng, 5));
      for (const [x, y0, y1] of [
        [5, 1, 4],
        [11, 1, 4],
        [2, 6, 9],
        [8, 6, 9],
        [5, 11, 14],
        [11, 11, 14],
      ] as const) {
        for (let y = y0; y <= y1; y++) p.set(x, y, jitter(0x6a6258, rng, 5));
      }
      // 青苔：下半与缝隙处成片苔绿
      for (let y = 8; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          if ((x + y) % 3 === 0 && rng() < 0.7) p.set(x, y, jitter(0x5c7048, rng, 7));
        }
      }
      for (let k = 0; k < 10; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0x6e8254, rng, 6));
      shadeEdges(p, 0.92);
    });
    // 远古石碑：侧面刻纹石柱（竖排刻痕 + 风化带）
    this.painters.set('ancient_idol_side', (p, rng) => {
      fillNoise(p, rng, 0x8a8478, 6);
      // 竖向刻痕：三列深色凹槽
      for (const x of [4, 7, 10]) {
        for (let y = 1; y < 15; y++) if (rng() < 0.8) p.set(x, y, jitter(0x625c50, rng, 5));
      }
      // 眼形刻印：中部一对同心刻痕
      p.set(3, 7, 0x4c463c);
      p.set(11, 7, 0x4c463c);
      p.set(7, 8, 0x4c463c);
      p.set(7, 6, 0x4c463c);
      // 风化带
      for (let k = 0; k < 9; k++) p.set(1 + ((rng() * 14) | 0), 1 + ((rng() * 14) | 0), jitter(0xa09a8c, rng, 6));
      shadeEdges(p, 0.9);
    });
    this.painters.set('ancient_idol_top', (p, rng) => {
      fillNoise(p, rng, 0x8a8478, 6);
      // 顶面：同心方刻环（祭坛顶）
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          if ((d | 0) % 3 === 1) p.set(x, y, jitter(0x6a6458, rng, 5));
        }
      }
      p.set(7, 7, 0x4c463c);
      p.set(8, 8, 0x4c463c);
      shadeEdges(p, 0.9);
    });
    // 枯草：灰度草束（群系染色后为枯黄）
    this.painters.set('dead_grass', (p, rng) => {
      p.clear();
      for (const dx of [3, 5, 7, 9, 11, 13]) {
        let x = dx;
        const top = 4 + ((rng() * 4) | 0);
        for (let y = 15; y > top; y--) {
          p.set(x, y, jitter(0x8a8a86, rng, 9));
          if (rng() < 0.3) x += rng() < 0.5 ? -1 : 1;
          x = Math.max(1, Math.min(14, x));
        }
        // 草尖弯垂
        p.set(x, top, 0x9a9a94);
      }
    });
    // 旱丛：贴地矮灌，深灰绿碎叶
    this.painters.set('dry_shrub', (p, rng) => {
      p.clear();
      for (let y = 9; y <= 15; y++) {
        const w = y <= 10 ? 2 : y <= 12 ? 4 : 3;
        for (let x = 7 - w; x <= 8 + w; x++) {
          if (rng() < 0.18) continue;
          p.set(x, y, jitter(rng() < 0.3 ? 0x7a7466 : 0x66604e, rng, 8));
        }
      }
      // 少量枯尖
      for (let k = 0; k < 6; k++) p.set(4 + ((rng() * 8) | 0), 8 + ((rng() * 5) | 0), 0x948c78);
    });
    // 凋零玫瑰：签名黑花——深灰茎 + 暗紫黑花瓣与灰心
    this.painters.set('wither_rose', (p, rng) => {
      p.clear();
      stem(p, 7, 6, 15, 0x4c463c);
      leaves(p, 7, 12, 0x5a5448);
      // 花冠：三圈暗色花瓣 + 灰白心
      for (let y = 2; y <= 6; y++) {
        const w = y === 2 || y === 6 ? 1 : 3;
        for (let x = 7 - w; x <= 8 + w; x++) {
          const edge = x === 7 - w || x === 8 + w;
          p.set(x, y, jitter(edge ? 0x3a3440 : 0x2a2430, rng, 6));
        }
      }
      p.set(7, 4, 0x8a8490);
      p.set(8, 4, 0x6a6470);
      shadeEdges(p, 0.88);
    });
    // 苍白百合：淡色喇叭花 + 灰茎（荒芜中的稀有白花）
    this.painters.set('pale_lily', (p, rng) => {
      p.clear();
      stem(p, 8, 7, 15, 0x7a7466);
      leaves(p, 8, 13, 0x86806e);
      // 花冠：外圈苍瓣、内芯杏黄
      for (let y = 2; y <= 6; y++) {
        const w = y === 2 ? 1 : y === 6 ? 2 : 3;
        for (let x = 8 - w; x <= 9 + w; x++) {
          const edge = x === 8 - w || x === 9 + w;
          p.set(x, y, jitter(edge ? 0xd0ccc2 : 0xe8e4dc, rng, 5));
        }
      }
      p.set(8, 5, 0xc8a86a);
      p.set(9, 5, 0xc8a86a);
      p.set(8, 4, 0xb0925a);
      shadeEdges(p, 0.9);
    });
    // 鬼火火把：枯木柄 + 顶部青蓝冷焰（荒芜大陆的照明）
    this.painters.set('wisp_torch', (p, rng) => {
      p.clear();
      for (let y = 6; y < TILE; y++) {
        p.set(7, y, jitter(0x5c5246, rng, 6));
        p.set(8, y, jitter(0x6a5e50, rng, 6));
      }
      // 冷焰：青蓝渐层，核心亮白青
      for (const [cx, cy, c] of [
        [7, 4, 0x6ad4d0],
        [8, 4, 0x6ad4d0],
        [7, 3, 0x8ce8e4],
        [8, 3, 0x8ce8e4],
        [7, 2, 0xaef2ee],
        [8, 2, 0xaef2ee],
        [6, 3, 0x4ab4b0],
        [9, 3, 0x4ab4b0],
        [7, 5, 0x4a9a96],
        [8, 5, 0x4a9a96],
      ] as const) {
        p.set(cx, cy, jitter(c, rng, 4));
      }
      p.set(7, 3, 0xd4f8f4);
      p.set(8, 2, 0xd4f8f4);
    });
    // 鬼火灯笼：石框灯笼 + 中央青焰窗
    this.painters.set('wisp_lantern', (p, rng) => {
      fillNoise(p, rng, 0x8a8478, 6);
      // 中央透光窗：青蓝冷光
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) p.set(x, y, jitter(0x7ad8d4, rng, 6));
      }
      for (let y = 5; y <= 10; y++) {
        for (let x = 5; x <= 10; x++) p.set(x, y, jitter(0xaef2ee, rng, 5));
      }
      // 石框格栅：十字框与四角
      for (const y of [3, 12]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6a6458, rng, 5));
      for (const x of [3, 12]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x6a6458, rng, 5));
      p.set(7, 7, 0xe4fcfa);
      p.set(8, 8, 0xe4fcfa);
      shadeEdges(p, 0.94);
    });
    // 余烬岩：暗岩底 + 缝隙间暗红余温微光
    this.painters.set('ember_rock', (p, rng) => {
      fillNoise(p, rng, 0x44403c, 7);
      blob(p, rng, 0x38342f, 6, 4);
      // 余温缝隙：暗红碎纹（与熔岩壳的亮橙区分：这里更暗、更像将熄）
      for (const y of [4, 9, 13]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.4) p.set(x, y, jitter(0x8a3420, rng, 10));
      }
      for (const x of [6, 11]) for (let y = 0; y < TILE; y++) if (rng() < 0.3) p.set(x, y, jitter(0x9a4428, rng, 10));
      p.set(7, 7, 0xb4562e);
      shadeEdges(p, 0.9);
    });
    // 盐粒（物品图标）：一小撮白色晶粒堆
    this.painters.set('salt', (p, rng) => {
      p.clear();
      // 锥形晶粒堆：自下而上收窄
      for (let y = 15; y >= 7; y--) {
        const w = Math.max(1, Math.floor((15 - y) / 2));
        for (let x = 8 - w; x <= 8 + w; x++) {
          if (rng() < 0.12) continue;
          p.set(x, y, jitter(rng() < 0.3 ? 0xc8d4d0 : 0xeeeae2, rng, 6));
        }
      }
      // 高光晶面与散落碎粒
      p.set(7, 9, 0xfcf8f4);
      p.set(8, 10, 0xfcf8f4);
      for (const [sx, sy] of [
        [4, 15],
        [12, 15],
        [5, 14],
        [11, 14],
      ] as const) {
        p.set(sx, sy, 0xd8e0dc);
      }
      shadeEdges(p, 0.86);
    });
    // ---- 沙漠与绿洲（1.6.6）：沙丘 / 风蚀 / 沙玻璃 / 绿洲植物 ----
    // 沙丘沙：暖沙底 + 风蚀横向沙纹
    this.painters.set('dune_sand', (p, rng) => {
      fillNoise(p, rng, 0xcbb88e, 8);
      blob(p, rng, 0xc2ae80, 5, 5);
      for (const y of [3, 7, 11, 14]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.5) p.set(x, y, jitter(0xbfa87c, rng, 6));
      }
      shadeEdges(p, 0.96);
    });
    // 风蚀岩：砂岩风蚀层理 + 竖向风蚀沟
    this.painters.set('wind_carved_rock', (p, rng) => {
      fillNoise(p, rng, 0xa89878, 7);
      for (const y of [2, 5, 8, 12]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.6) p.set(x, y, jitter(0x9a8a6a, rng, 6));
      }
      for (const x of [4, 10, 13]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.25) p.set(x, y, jitter(0x8a7c60, rng, 6));
      }
      for (let i = 0; i < 6; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xbfae8e, rng, 5));
      shadeEdges(p, 0.92);
    });
    // 沙玻璃：半透明淡青玻璃，带熔融流动纹（alpha 通道半透）
    this.painters.set('sand_glass', (p, rng) => {
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xd8e4e0, rng, 5), 190);
      }
      for (const y of [4, 10]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.4) p.set(x, y, jitter(0xe8f2ee, rng, 4), 200);
      }
      // 边框略深，暗示熔铸边缘
      for (let x = 0; x < TILE; x++) {
        p.set(x, 0, jitter(0xc2d2ce, rng, 4), 210);
        p.set(x, 15, jitter(0xc2d2ce, rng, 4), 210);
        p.set(0, x, jitter(0xc2d2ce, rng, 4), 210);
        p.set(15, x, jitter(0xc2d2ce, rng, 4), 210);
      }
      p.set(7, 7, 0xf4fcfa, 220);
    });
    // 绿洲棕榈树顶：年轮 + 中心芽点
    this.painters.set('oasis_palm_top', (p, rng) => {
      fillNoise(p, rng, 0x8f6f42, 6);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.hypot(x - 7.5, y - 7.5);
          if (d >= 6.5) p.set(x, y, jitter(0x6f5432, rng, 6));
          else if ((d | 0) % 3 === 1) p.set(x, y, jitter(0x7a5c38, rng, 5));
        }
      }
      p.set(7, 7, 0xa08258);
      p.set(8, 8, 0xa08258);
      shadeEdges(p, 0.94);
    });
    // 绿洲棕榈树干：纵纹 + 叶鞘横痕
    this.painters.set('oasis_palm_side', (p, rng) => {
      fillNoise(p, rng, 0x8f6f42, 7);
      for (const x of [0, 5, 10, 15]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.7) p.set(x, y, jitter(0x6f5432, rng, 6));
      }
      for (const y of [3, 8, 13]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.5) p.set(x, y, jitter(0x7a5c38, rng, 5));
      }
      shadeEdges(p, 0.93);
    });
    // 棕榈苗：一根短茎 + 两片初生叶
    this.painters.set('oasis_palm_sapling', (p, rng) => {
      p.clear();
      stem(p, 8, 9, 15, jitter(0x8f6f42, rng, 6));
      for (let i = 0; i < 5; i++) {
        p.set(8 - 1 - i, 9 - i, jitter(0x7a8a3a, rng, 8));
        p.set(8 + 1 + i, 9 - i, jitter(0x7a8a3a, rng, 8));
      }
      p.set(8, 8, 0x8a9a44);
      p.set(8, 7, 0x8a9a44);
    });
    // 芦苇：几根绿秆 + 灰穗
    this.painters.set('oasis_reed', (p, rng) => {
      p.clear();
      for (const [x, top] of [
        [3, 4],
        [8, 2],
        [12, 5],
      ] as const) {
        for (let y = top; y < TILE; y++) if (rng() < 0.92) p.set(x, y, jitter(0x5a8a38, rng, 7));
        for (let y = top; y < top + 3; y++) p.set(x, y, jitter(0x9a9a8a, rng, 6));
      }
      for (let i = 0; i < 4; i++) {
        const x = 4 + ((rng() * 8) | 0);
        const y = 6 + ((rng() * 8) | 0);
        p.set(x, y, jitter(0x6a9a44, rng, 7));
      }
    });
    // 椰枣丛顶：叶冠 + 一圈枣果
    this.painters.set('date_palm_top', (p, rng) => {
      fillNoise(p, rng, 0x6a9a44, 7);
      for (let i = 0; i < 9; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x5a8a38, rng, 6));
      for (const [x, y] of [
        [4, 4],
        [11, 5],
        [7, 11],
        [5, 12],
        [12, 11],
      ] as const) {
        p.set(x, y, jitter(0xb07a3a, rng, 6));
      }
      p.set(8, 8, 0x7a5c38);
      shadeEdges(p, 0.95);
    });
    // 椰枣丛树干：深棕纵纹（比棕榈更粗糙）
    this.painters.set('date_palm_side', (p, rng) => {
      fillNoise(p, rng, 0x8f6f42, 8);
      for (const x of [2, 7, 12]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.75) p.set(x, y, jitter(0x6a5030, rng, 6));
      }
      for (const y of [2, 6, 10, 14]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.55) p.set(x, y, jitter(0x5a4428, rng, 5));
      }
      shadeEdges(p, 0.92);
    });
    // 绿洲花：染色块画灰度（shader 按群系色乘），亮瓣深蕊
    this.painters.set('oasis_flower', (p, rng) => {
      p.clear();
      stem(p, 8, 9, 15, gray(0x5a8a38));
      p.set(7, 11, gray(0x5a8a38));
      for (const [x, y] of [
        [8, 5],
        [8, 7],
        [6, 6],
        [10, 6],
        [7, 5],
        [9, 5],
      ] as const) {
        p.set(x, y, jitter(gray(0xe8e8e8), rng, 6));
      }
      p.set(8, 6, gray(0xd8d040));
    });
    // 沙漠仙人掌：高株柱茎 + 竖棱 + 亮刺
    this.painters.set('desert_cactus', (p, rng) => {
      p.clear();
      for (let y = 1; y < TILE; y++) {
        for (let x = 5; x <= 10; x++) p.set(x, y, jitter(0x4a7a3a, rng, 7));
      }
      for (const x of [6, 9]) {
        for (let y = 1; y < TILE; y++) p.set(x, y, jitter(0x5a8a44, rng, 6));
      }
      for (let i = 0; i < 8; i++) {
        const y = 2 + ((rng() * 13) | 0);
        p.set(rng() < 0.5 ? 4 : 11, y, jitter(0xd8d0b0, rng, 6));
      }
      p.set(7, 0, jitter(0x5a8a44, rng, 5));
      p.set(8, 0, jitter(0x5a8a44, rng, 5));
    });
    // 夜开仙人掌：矮株 + 顶部冷光花（冷青花瓣 + 亮白花蕊，发光走 lightEmission）
    this.painters.set('night_blooming_cactus', (p, rng) => {
      p.clear();
      for (let y = 6; y < TILE; y++) {
        for (let x = 6; x <= 9; x++) p.set(x, y, jitter(0x4a7a3a, rng, 7));
      }
      for (let y = 6; y < TILE; y++) p.set(7, y, jitter(0x5a8a44, rng, 6));
      // 顶部花冠
      for (const [x, y] of [
        [7, 2],
        [8, 2],
        [6, 3],
        [9, 3],
        [7, 4],
        [8, 4],
      ] as const) {
        p.set(x, y, jitter(0xaef2ee, rng, 5));
      }
      p.set(7, 3, 0xe4fcfa);
      p.set(8, 3, 0xe4fcfa);
    });
    // 椰枣（物品）：一小把椭圆枣果
    this.painters.set('date_palm_item', (p, rng) => {
      p.clear();
      for (const [cx, cy] of [
        [6, 7],
        [10, 6],
        [8, 10],
        [5, 11],
        [11, 10],
      ] as const) {
        p.set(cx, cy, jitter(0xb07a3a, rng, 6));
        p.set(cx, cy + 1, jitter(0x9a6430, rng, 6));
        p.set(cx, cy - 1, 0xd8a464);
      }
      stem(p, 8, 3, 5, jitter(0x8f6f42, rng, 5));
      shadeEdges(p, 0.9);
    });
    // 仙人掌刺（物品）：几根细刺
    this.painters.set('cactus_spine', (p, rng) => {
      p.clear();
      for (const [x0, y0, x1, y1] of [
        [4, 12, 7, 5],
        [8, 13, 9, 6],
        [11, 12, 8, 4],
      ] as const) {
        const n = 8;
        for (let i = 0; i <= n; i++) {
          p.set(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), jitter(0xd8d0b0, rng, 6));
        }
      }
      shadeEdges(p, 0.9);
    });
    // 月光花（物品）：冷青花瓣 + 亮白花蕊
    this.painters.set('moonlight_flower', (p, rng) => {
      p.clear();
      stem(p, 8, 10, 15, gray(0x4a7a3a));
      for (const [x, y] of [
        [8, 4],
        [8, 8],
        [5, 6],
        [11, 6],
        [6, 4],
        [10, 4],
        [6, 8],
        [10, 8],
      ] as const) {
        p.set(x, y, jitter(0xaef2ee, rng, 5));
      }
      p.set(8, 6, 0xe4fcfa);
      p.set(7, 6, 0xd8f4f0);
      p.set(9, 6, 0xd8f4f0);
    });
    // ---- 草原生态（1.6.7）：银草 / 草甸蓟 / 金菊 / 干草捆（追加在末尾，保持既有 tile 索引不变） ----
    // 注：`thistle` 是插件蓟的既有 tile（botanyContent 自带 paint，注册时覆盖本格）；
    // 内置草甸蓟与插件 `thistle` 同名会撞注册，故另起 meadow_thistle 之名各占一格。
    this.painters.set('silvergrass', (p, rng) => {
      p.clear();
      // 银草：偏灰绿的高草束，比 tall_grass 更疏更高，营造草原因风起伏的层次
      for (let i = 0; i < 7; i++) {
        const x0 = 1 + i * 2 + (((rng() * 2) | 0) - 1);
        const h = 7 + ((rng() * 6) | 0);
        for (let k = 0; k < h; k++) p.set(x0, 15 - k, jitter(0xb6b4a2, rng, 9));
      }
      shadeEdges(p, 0.88);
    });
    this.painters.set('thistle', flowerPainter(0x8a5ab8, 0xc4a4e8, 0x543a78, 'sphere', 0x4f6a35, 4));
    // 内置草甸蓟：与插件蓟同科但色相略偏亮、花球更多，便于玩家区分两个来源
    this.painters.set('meadow_thistle', flowerPainter(0x9a6ac0, 0xd2b4f0, 0x5e4482, 'sphere', 0x4a7040, 5));
    this.painters.set('goldenrod', flowerPainter(0xe0b020, 0xf6dc68, 0xa87818, 'cluster', 0x4a6a2a, 3));
    this.painters.set('hay_bale', (p, rng) => {
      fillNoise(p, rng, 0xd8b860, 10);
      // 横向草茎纹理
      for (const y of [3, 7, 11]) {
        for (let x = 0; x < TILE; x++) if (rng() < 0.8) p.set(x, y, jitter(0xb89848, rng, 7));
      }
      // 两道捆绳
      for (const x of [3, 11]) {
        for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x8a6a3a, rng, 6));
      }
      shadeEdges(p, 0.92);
    });
    // ---- 1.6.5 山地之王：雪峰山岩 / 冰晶 / 高山植物，追加在末尾保持既有 tile 索引不变 ----
    // 片麻岩：交替明暗条带模拟变质岩片麻纹理
    this.painters.set('gneiss', (p, rng) => {
      fillNoise(p, rng, 0x8a8a90, 8);
      for (let y = 0; y < TILE; y++) {
        const band = Math.sin(y * 0.9) * 0.5 + 0.5;
        if (band > 0.66) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xa8a6ac, rng, 6));
        else if (band < 0.3) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6e6d74, rng, 6));
      }
      blob(p, rng, 0xb8b6bc, 5, 3);
      shadeEdges(p, 0.9);
    });
    // 片岩：深灰绿片理层理
    this.painters.set('schist', (p, rng) => {
      fillNoise(p, rng, 0x6a7370, 7);
      for (const y of [1, 4, 8, 12]) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x515a58, rng, 5));
      }
      blob(p, rng, 0x86908a, 5, 3);
      shadeEdges(p, 0.9);
    });
    // 霜岩：冷灰蓝岩体 + 白色霜斑
    this.painters.set('frost_stone', (p, rng) => {
      fillNoise(p, rng, 0x8fa2b4, 7);
      blob(p, rng, 0x6f8296, 6, 4);
      blob(p, rng, 0xeaf2ff, 7, 2);
      shadeEdges(p, 0.9);
    });
    // 霜岩砖：交错砖缝
    this.painters.set('frost_bricks', (p, rng) => {
      fillNoise(p, rng, 0x9aacbe, 6);
      for (const y of [4, 8, 12]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6d7f91, rng, 5));
      for (const [x0, y0] of [
        [8, 0],
        [0, 4],
        [8, 8],
        [0, 12],
      ] as const) {
        for (let y = y0; y < y0 + 4; y++) p.set(x0, y, jitter(0x6d7f91, rng, 5));
      }
      shadeEdges(p, 0.92);
    });
    // 冰晶块：半透明冰蓝 + 明亮晶棱
    this.painters.set('ice_crystal_block', (p, rng) => {
      p.clear();
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x9fd8ef, rng, 8), 210);
      for (let k = 0; k < 6; k++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, 0xeafaff);
        p.set(Math.min(15, x + 1), y, 0xd0f0ff);
        p.set(x, Math.min(15, y + 1), 0xd0f0ff);
      }
      shadeEdges(p, 0.9);
    });
    // 冰晶灯：明亮蓝白晶核
    this.painters.set('ice_crystal_lamp', (p, rng) => {
      fillNoise(p, rng, 0xbfeaff, 6);
      for (let y = 4; y <= 11; y++) for (let x = 4; x <= 11; x++) p.set(x, y, jitter(0xeafaff, rng, 6));
      for (const [x, y] of [
        [7, 7],
        [8, 8],
        [7, 8],
        [8, 7],
      ] as const) {
        p.set(x, y, 0xffffff);
      }
      for (const [x, y] of [
        [2, 3],
        [13, 4],
        [3, 12],
        [12, 11],
      ] as const) {
        p.set(x, y, jitter(0xd8f4ff, rng, 5));
      }
      shadeEdges(p, 0.94);
    });
    // 雪峰花：淡蓝白五瓣花
    this.painters.set('snowpeak_flower', (p, rng) => {
      p.clear();
      for (let y = 8; y < TILE; y++) p.set(7, y, jitter(0x3e7a22, rng, 6));
      p.set(6, 12, 0x4c8f2b);
      p.set(5, 13, 0x4c8f2b);
      p.set(8, 11, 0x4c8f2b);
      const cx = 7.5;
      const cy = 6;
      for (let y = 2; y <= 10; y++) {
        for (let x = 3; x <= 12; x++) {
          const dx = (x - cx) / 3.2;
          const dy = (y - cy) / 3.2;
          const d = dx * dx + dy * dy;
          if (d > 1) continue;
          const ang = Math.atan2(dy, dx);
          const lobe = 0.62 + 0.38 * Math.cos(ang * 5);
          if (d > 0.32 && lobe < 0.62) continue;
          let hex = 0xdfeaf7;
          if (d > 0.72) hex = 0x9fc0e0;
          else if (-dx * 0.7 - dy > 0.32) hex = 0xffffff;
          p.set(x, y, jitter(hex, rng, 6));
        }
      }
      p.set(7, 6, jitter(0xf2d24a, rng, 5));
      p.set(8, 6, jitter(0xf2d24a, rng, 5));
    });
    // 霜茅：带霜尖的草叶
    this.painters.set('frost_grass', (p, rng) => {
      p.clear();
      for (let b = 0; b < 5; b++) {
        const bx = 2 + b * 3;
        const top = 6 + ((rng() * 4) | 0);
        for (let y = top; y < TILE; y++) p.set(bx, y, jitter(0x8fae6a, rng, 8));
        p.set(bx, top, 0xeaf4ff);
        p.set(bx, top + 1, jitter(0xbcd2e6, rng, 6));
      }
      for (let x = 2; x < 14; x++) p.set(x, 15, jitter(0x5c7048, rng, 6));
      shadeEdges(p, 0.9);
    });
    // ---- 1.6.6 遥远的地平线：远山脊岩 / 石南 / 礁砂 / 礁珊瑚，追加在末尾保持既有 tile 索引不变 ----
    this.painters.set('ridge_stone', (p, rng) => {
      fillNoise(p, rng, 0x8b8378, 8);
      for (let y = 0; y < TILE; y++) {
        if (y % 4 === 0) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6f675c, rng, 5));
      }
      blob(p, rng, 0xa39a8c, 5, 3);
      blob(p, rng, 0x594f45, 4, 3);
      shadeEdges(p, 0.9);
    });
    this.painters.set('ridge_heather', (p, rng) => {
      p.clear();
      for (let b = 0; b < 4; b++) {
        const bx = 3 + b * 3;
        const top = 8 + ((rng() * 3) | 0);
        for (let y = top; y < 15; y++) p.set(bx, y, jitter(0x4c6a34, rng, 7));
        for (let k = 0; k < 4; k++) p.set(bx - 1 + (k % 2), top - 1 + (k >> 1), jitter(0x9a5fb0, rng, 8));
        p.set(bx, top, jitter(0xc98fd8, rng, 6));
      }
      for (let x = 2; x < 14; x++) p.set(x, 15, jitter(0x3e5a2a, rng, 6));
    });
    this.painters.set('skerry_sand', (p, rng) => {
      fillNoise(p, rng, 0xe8dcc0, 7);
      blob(p, rng, 0xd8c9a4, 6, 3);
      for (let i = 0; i < 10; i++) p.set((rng() * 16) | 0, (rng() * 16) | 0, jitter(0xfff6e6, rng, 6));
      shadeEdges(p, 0.94);
    });
    this.painters.set('skerry_coral', (p, rng) => {
      fillNoise(p, rng, 0xd9726a, 8);
      blob(p, rng, 0xe88a7a, 6, 4);
      blob(p, rng, 0xb64f4a, 5, 3);
      for (let i = 0; i < 8; i++) p.set((rng() * 16) | 0, (rng() * 16) | 0, 0x7a2f2c);
      shadeEdges(p, 0.9);
    });
    // ---- 1.7.0 大陆：7 张物品图标，追加在末尾，既有 tile 索引不变 ----
    const continentMeat =
      (raw: number, fat: number): Painter =>
      (p, rng) => {
        beefPainter(p, rng);
        for (let y = 3; y < 13; y++) {
          for (let x = 3; x < 13; x++) {
            if ((x + y) % 5 === 0) p.set(x, y, jitter(raw, rng, 7));
          }
        }
        for (const [x, y] of [
          [5, 6],
          [9, 5],
          [8, 10],
        ])
          p.set(x, y, fat);
      };
    this.painters.set('venison', continentMeat(0x8e3f46, 0xe8c8b8));
    this.painters.set('cooked_venison', cookedBeefPainter);
    this.painters.set('bison_meat', continentMeat(0x71332f, 0xd8b8a0));
    this.painters.set('cooked_bison_meat', cookedBeefPainter);
    this.painters.set('fur', (p, rng) => {
      p.clear();
      for (let y = 3; y < 14; y++) {
        for (let x = 3; x < 13; x++) {
          const edge = x === 3 || x === 12 || y === 3 || y === 13;
          p.set(x, y, jitter(edge ? 0x5a4434 : (x + y) % 3 === 0 ? 0xb09a7e : 0x82684e, rng, 10));
        }
      }
      for (let x = 5; x < 12; x += 3) p.set(x, 5 + ((x * 3) % 6), 0xd0bca0);
    });
    this.painters.set('horn', (p, rng) => {
      p.clear();
      for (let i = 0; i < 9; i++) {
        const x = 4 + (i >> 1);
        const y = 13 - i;
        p.set(x, y, jitter(i % 3 === 0 ? 0xd8c8a8 : 0xa89470, rng, 5));
        p.set(x + 1, y, 0x78664c);
      }
      p.set(8, 4, 0xf0e4c8);
    });
    this.painters.set('eagle_talon', (p) => {
      p.clear();
      for (let k = 0; k < 3; k++) {
        const x = 5 + k * 2;
        p.set(x, 5, 0xd8c28a);
        p.set(x, 6, 0xc0a868);
        p.set(x + (k === 2 ? 0 : 1), 7, 0xa89058);
        p.set(x + 1, 8, 0x3c3830);
        p.set(x + 1, 9, 0x24221e);
      }
    });
    // ---- 铜矿工艺与青铜时代（1.6.8）：铜的氧化 / 切制 / 涂蜡 / 铜灯 / 格栅 + 青铜建材 + 孔雀石 ----
    // 铜的四个氧化阶段：铜色底 + 铜板拼接缝，铜绿覆盖度随阶段递增
    const copperStage =
      (base: number, dark: number, patina: number, patinaDark: number, cover: number): Painter =>
      (p, rng) => {
        fillNoise(p, rng, base, 8);
        for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(dark, rng, 5));
        for (const x of [0, 5, 10, 15]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(dark, rng, 5));
        for (let by = 0; by < 3; by++) {
          for (let bx = 0; bx < 3; bx++) {
            const x0 = bx * 5 + 1;
            const y0 = by * 5 + 1;
            rect(p, x0, y0, 2, 2, base);
            rect(p, x0 + 2, y0 + 2, 2, 2, dark);
          }
        }
        // 铜绿：沿板缝成片扩散，cover 越大绿斑越密
        for (let i = 0; i < cover; i++) {
          const cx = (rng() * TILE) | 0;
          const cy = (rng() * TILE) | 0;
          const r = 1 + ((rng() * 3) | 0);
          for (let y = cy - r; y <= cy + r; y++) {
            for (let x = cx - r; x <= cx + r; x++) {
              if (x < 0 || y < 0 || x >= TILE || y >= TILE) continue;
              if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) continue;
              p.set(x, y, jitter(rng() < 0.3 ? patinaDark : patina, rng, 8));
            }
          }
        }
        shadeEdges(p, 0.94);
      };
    this.painters.set('exposed_copper', copperStage(0xb87333, 0x7a4526, 0x74b08a, 0x4f8a68, 3));
    this.painters.set('weathered_copper', copperStage(0xa86838, 0x6e3f26, 0x5f9e7c, 0x3f7a5c, 6));
    this.painters.set('oxidized_copper', copperStage(0x8f7a58, 0x5e4a34, 0x4f8f78, 0x2f6e58, 10));
    // 涂蜡：在对应阶段的纹理上叠一层浅色蜡光
    const waxedCopper =
      (stage: Painter): Painter =>
      (p, rng) => {
        stage(p, rng);
        for (let i = 0; i < 12; i++) {
          const x = 2 + ((rng() * 12) | 0);
          const y = 2 + ((rng() * 12) | 0);
          p.set(x, y, jitter(0xf0e4c8, rng, 4));
          p.set(x + 1, y + 1, 0xdcc8a4);
        }
        // 蜡层封边：四边一圈浅色，和未涂蜡的铜材一眼可分
        for (let i = 1; i < TILE - 1; i++) {
          p.set(i, 1, jitter(0xe8dcc0, rng, 4));
          p.set(i, TILE - 2, jitter(0xd8c8a8, rng, 4));
          p.set(1, i, jitter(0xe0d4b8, rng, 4));
          p.set(TILE - 2, i, jitter(0xd8c8a8, rng, 4));
        }
      };
    this.painters.set('waxed_copper_block', waxedCopper(copperStage(0xb87333, 0x7a4526, 0x74b08a, 0x4f8a68, 3)));
    this.painters.set('waxed_exposed_copper', waxedCopper(copperStage(0xb87333, 0x7a4526, 0x74b08a, 0x4f8a68, 3)));
    this.painters.set('waxed_weathered_copper', waxedCopper(copperStage(0xa86838, 0x6e3f26, 0x5f9e7c, 0x3f7a5c, 6)));
    this.painters.set('waxed_oxidized_copper', waxedCopper(copperStage(0x8f7a58, 0x5e4a34, 0x4f8f78, 0x2f6e58, 10)));
    // 切制铜：4×4 斜缝板材，氧化阶段同样用铜绿覆盖度区分
    const cutCopper =
      (base: number, dark: number, patina: number, cover: number): Painter =>
      (p, rng) => {
        fillNoise(p, rng, base, 7);
        for (let y = 0; y < TILE; y++) {
          for (let x = 0; x < TILE; x++) {
            if ((x + y) % 8 === 0 || (x - y + TILE) % 8 === 0) p.set(x, y, jitter(dark, rng, 4));
          }
        }
        for (let by = 0; by < 4; by++) {
          for (let bx = 0; bx < 4; bx++) rect(p, bx * 4 + 1, by * 4 + 1, 2, 2, jitter(base, rng, 5));
        }
        for (let i = 0; i < cover; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(patina, rng, 8));
        shadeEdges(p, 0.94);
      };
    this.painters.set('cut_copper', cutCopper(0xb87333, 0x7a4526, 0x74b08a, 0));
    this.painters.set('exposed_cut_copper', cutCopper(0xb87333, 0x7a4526, 0x74b08a, 4));
    this.painters.set('weathered_cut_copper', cutCopper(0xa86838, 0x6e3f26, 0x5f9e7c, 8));
    this.painters.set('oxidized_cut_copper', cutCopper(0x8f7a58, 0x5e4a34, 0x4f8f78, 12));
    // 铜格栅：只画外框与井字铜条，孔洞保持透明（alphaTest 剔除）
    this.painters.set('copper_grate', (p, rng) => {
      p.clear();
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, jitter(0xb87333, rng, 6));
        p.set(i, 1, jitter(0x9a5a2e, rng, 6));
        p.set(i, 14, jitter(0x9a5a2e, rng, 6));
        p.set(i, 15, jitter(0xb87333, rng, 6));
        p.set(0, i, jitter(0xb87333, rng, 6));
        p.set(1, i, jitter(0x9a5a2e, rng, 6));
        p.set(14, i, jitter(0x9a5a2e, rng, 6));
        p.set(15, i, jitter(0xb87333, rng, 6));
      }
      for (const c of [5, 10]) {
        for (let i = 2; i < 14; i++) {
          p.set(i, c, jitter(0x8a4a26, rng, 5));
          p.set(c, i, jitter(0x8a4a26, rng, 5));
        }
      }
      for (let i = 0; i < 6; i++) {
        const x = 2 + ((rng() * 12) | 0);
        const y = 2 + ((rng() * 12) | 0);
        if (x % 5 !== 0 && y % 5 !== 0) p.set(x, y, 0x74b08a);
      }
    });
    // 铜灯：铜壳 + 中央萤石光芯
    this.painters.set('copper_bulb', (p, rng) => {
      fillNoise(p, rng, 0xb87333, 8);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x7a4526);
        p.set(i, 15, 0x7a4526);
        p.set(0, i, 0x7a4526);
        p.set(15, i, 0x7a4526);
      }
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) {
          const d = (x - 7.5) * (x - 7.5) + (y - 7.5) * (y - 7.5);
          if (d > 14) continue;
          p.set(x, y, jitter(d < 3 ? 0xfff0b0 : 0xf0c860, rng, 6));
        }
      }
      p.set(7, 7, 0xfff8d8);
      p.set(8, 8, 0xfff8d8);
      shadeEdges(p, 0.9);
    });
    // 錾制铜：同心圆刻纹 + 四角铆钉
    this.painters.set('chiseled_copper', (p, rng) => {
      fillNoise(p, rng, 0xb87333, 8);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.hypot(x - 7.5, y - 7.5);
          if (d > 5.5 && d < 6.5) p.set(x, y, jitter(0x8a4a26, rng, 4));
          if (d < 2.5) p.set(x, y, jitter(0xe0a070, rng, 5));
        }
      }
      for (const [x, y] of [
        [2, 2],
        [13, 2],
        [2, 13],
        [13, 13],
      ] as const) {
        p.set(x, y, 0x6e3f26);
      }
      shadeEdges(p, 0.92);
    });
    // 青铜建材：比铜更沉稳的金褐色，硬度更高
    const bronzePanel =
      (base: number, dark: number, light: number): Painter =>
      (p, rng) => {
        fillNoise(p, rng, base, 7);
        for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(dark, rng, 4));
        for (const x of [0, 5, 10, 15]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(dark, rng, 4));
        for (let by = 0; by < 3; by++) {
          for (let bx = 0; bx < 3; bx++) {
            const x0 = bx * 5 + 1;
            const y0 = by * 5 + 1;
            rect(p, x0, y0, 2, 2, light);
            rect(p, x0 + 2, y0 + 2, 2, 2, dark);
          }
        }
        shadeEdges(p, 0.94);
      };
    this.painters.set('bronze_block', bronzePanel(0xb08d57, 0x74562e, 0xd8b878));
    this.painters.set('cut_bronze', cutCopper(0xb08d57, 0x74562e, 0x8a6a3a, 0));
    this.painters.set('chiseled_bronze', (p, rng) => {
      fillNoise(p, rng, 0xb08d57, 7);
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const d = Math.hypot(x - 7.5, y - 7.5);
          if (d > 5.5 && d < 6.5) p.set(x, y, jitter(0x74562e, rng, 4));
          if (d < 2.5) p.set(x, y, jitter(0xe8cf96, rng, 5));
        }
      }
      for (const [x, y] of [
        [2, 2],
        [13, 2],
        [2, 13],
        [13, 13],
      ] as const) {
        p.set(x, y, 0x5e4424);
      }
      shadeEdges(p, 0.92);
    });
    // 孔雀石矿石：石底 + 同心条带的绿色矿斑（铜的伴生矿）
    this.painters.set('malachite_ore', (p, rng) => {
      oreBase(p, rng);
      for (const [cx, cy] of [
        [4, 5],
        [10, 4],
        [6, 10],
        [12, 11],
        [3, 12],
      ] as const) {
        for (let r = 3; r >= 1; r--) {
          for (let y = cy - r; y <= cy + r; y++) {
            for (let x = cx - r; x <= cx + r; x++) {
              if (x < 0 || y < 0 || x >= TILE || y >= TILE) continue;
              const d = Math.hypot(x - cx, y - cy);
              if (d > r || d < r - 1) continue;
              p.set(x, y, jitter(r % 2 === 0 ? 0x3f9e6a : 0x5fc48a, rng, 8));
            }
          }
        }
        p.set(cx, cy, 0x8fe0b0);
      }
      shadeEdges(p, 0.92);
    });
    // ---- 村民职业与工作站（1.6.8-alpha.2）：共用底面 + 6 组顶面 / 侧面 + 6 个职业徽标 ----
    // 工作站底面共用一张木台底；顶面 / 侧面各画职业标识；徽标供交易面板渲染职业图标。
    this.painters.set('station_base', (p, rng) => {
      fillNoise(p, rng, 0x7a5a36, 6);
      for (const y of [0, 5, 10, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x5e4426, rng, 4));
      shadeEdges(p, 0.92);
    });
    const stationFrame = (p: Px, rng: () => number, body: number, dark: number) => {
      fillNoise(p, rng, body, 6);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, jitter(dark, rng, 4));
        p.set(i, 15, jitter(dark, rng, 4));
        p.set(0, i, jitter(dark, rng, 4));
        p.set(15, i, jitter(dark, rng, 4));
      }
    };
    const stationTop =
      (body: number, dark: number, work: (p: Px, rng: () => number) => void): Painter =>
      (p, rng) => {
        stationFrame(p, rng, body, dark);
        work(p, rng);
        shadeEdges(p, 0.94);
      };
    const stationSide =
      (body: number, dark: number, emblem: (p: Px, rng: () => number) => void): Painter =>
      (p, rng) => {
        stationFrame(p, rng, body, dark);
        emblem(p, rng);
        shadeEdges(p, 0.92);
      };
    // 农具台：台面摆麦束，侧面挂农具
    this.painters.set(
      'farmer_station_top',
      stationTop(0x8a6a3c, 0x5e4426, (p, rng) => {
        for (const x of [4, 7, 10]) {
          for (let y = 4; y <= 11; y++) p.set(x, y, jitter(y < 7 ? 0xe2c15a : 0xb8922f, rng, 5));
          p.set(x, 12, 0x6b4a2f);
        }
      }),
    );
    this.painters.set(
      'farmer_station_side',
      stationSide(0x7a5a36, 0x4f3920, (p, rng) => {
        for (let y = 5; y <= 10; y++) {
          p.set(6, y, jitter(0xe2c15a, rng, 5));
          p.set(9, y, jitter(0xe2c15a, rng, 5));
        }
        rect(p, 5, 11, 6, 1, 0x6b4a2f);
      }),
    );
    // 铁砧：亮色工作面 + 锤痕，侧面底部带炉火余温
    this.painters.set(
      'smith_station_top',
      stationTop(0x4a4a52, 0x2c2c33, (p, rng) => {
        rect(p, 3, 5, 10, 6, jitter(0x8a8a94, rng, 4));
        rect(p, 5, 7, 6, 2, 0xb8b8c2);
        p.set(6, 6, 0x2c2c33);
        p.set(9, 9, 0x2c2c33);
      }),
    );
    this.painters.set(
      'smith_station_side',
      stationSide(0x3a3a42, 0x22222a, (p, rng) => {
        rect(p, 4, 5, 8, 4, jitter(0x8a8a94, rng, 4));
        for (let x = 2; x < 14; x++) {
          p.set(x, 12, jitter(0xc24a1a, rng, 8));
          p.set(x, 13, jitter(0xff7a2a, rng, 10));
        }
      }),
    );
    // 晒鱼架：台面两条银蓝小鱼，侧面挂鱼
    this.painters.set(
      'fisher_station_top',
      stationTop(0x8a6f48, 0x5e4a2e, (p, rng) => {
        for (const y of [5, 10]) {
          for (let x = 3; x <= 11; x++) p.set(x, y, jitter(0x9cc8dc, rng, 6));
          p.set(12, y, 0x6f9fb6);
          p.set(13, y - 1, 0x6f9fb6);
          p.set(13, y + 1, 0x6f9fb6);
        }
      }),
    );
    this.painters.set(
      'fisher_station_side',
      stationSide(0x7a6240, 0x4f3f26, (p, rng) => {
        for (const x of [5, 10]) {
          for (let y = 4; y <= 11; y++) p.set(x, y, jitter(0x9cc8dc, rng, 6));
          p.set(x, 3, 0x4f3f26);
        }
      }),
    );
    // 熏肉炉：炉箅 + 腌肉，侧面底部带炭火
    this.painters.set(
      'butcher_station_top',
      stationTop(0x7a3b34, 0x4f2420, (p, rng) => {
        for (const x of [3, 6, 9, 12]) for (let y = 3; y <= 12; y++) p.set(x, y, jitter(0x2c2424, rng, 4));
        rect(p, 4, 5, 4, 2, 0xc85a4a);
        rect(p, 8, 9, 4, 2, 0xb04a3c);
      }),
    );
    this.painters.set(
      'butcher_station_side',
      stationSide(0x6b352f, 0x451f1c, (p, rng) => {
        rect(p, 4, 5, 8, 3, jitter(0xc85a4a, rng, 6));
        rect(p, 5, 6, 6, 1, 0xe08a7a);
        for (let x = 2; x < 14; x++) p.set(x, 13, jitter(0xff7a2a, rng, 10));
      }),
    );
    // 讲台：摊开的书，侧面是书脊
    this.painters.set(
      'librarian_station_top',
      stationTop(0x6b4a2f, 0x45301d, (p, rng) => {
        rect(p, 3, 4, 5, 8, jitter(0xefe6d0, rng, 4));
        rect(p, 8, 4, 5, 8, jitter(0xe2d8bf, rng, 4));
        for (let y = 4; y <= 11; y++) p.set(7, y, 0x5a3d24);
        for (const y of [6, 8, 10]) {
          p.set(4, y, 0x8a7f6a);
          p.set(9, y, 0x8a7f6a);
        }
      }),
    );
    this.painters.set(
      'librarian_station_side',
      stationSide(0x5e4129, 0x3d2a19, (p, rng) => {
        rect(p, 5, 4, 6, 8, jitter(0x7a4f8c, rng, 5));
        rect(p, 6, 5, 4, 1, 0xe8d9a0);
      }),
    );
    // 制图台：摊开的地图 + 红色标记，侧面是罗盘
    this.painters.set(
      'cartographer_station_top',
      stationTop(0x7a5f3a, 0x4f3c22, (p, rng) => {
        rect(p, 2, 3, 12, 10, jitter(0xe8dcc0, rng, 4));
        for (let i = 0; i < 6; i++) p.set(4 + i, 9 - (i % 3), 0x6f6248);
        p.set(11, 5, 0xc0392b);
        p.set(12, 5, 0xc0392b);
      }),
    );
    this.painters.set(
      'cartographer_station_side',
      stationSide(0x6b5232, 0x45351e, (p, rng) => {
        for (let y = 4; y <= 11; y++) {
          for (let x = 4; x <= 11; x++) {
            const d = Math.hypot(x - 7.5, y - 7.5);
            if (d > 3.2 && d < 4.2) p.set(x, y, jitter(0x6fd0c0, rng, 5));
          }
        }
        p.set(7, 7, 0xc0392b);
        p.set(8, 8, 0xefe6d0);
      }),
    );
    // 职业徽标：圆底 + 职业色描边，供交易面板与 HUD 渲染
    const badgeDisc = (p: Px, rng: () => number, fill: number) => {
      for (let y = 1; y < 15; y++) {
        for (let x = 1; x < 15; x++) {
          const d = Math.hypot(x - 7.5, y - 7.5);
          if (d <= 6.8) p.set(x, y, jitter(d > 5.8 ? 0x2a2a2a : fill, rng, 4));
        }
      }
    };
    const badge =
      (draw: (p: Px, rng: () => number) => void): Painter =>
      (p, rng) => {
        p.clear();
        draw(p, rng);
        shadeEdges(p, 0.9);
      };
    this.painters.set(
      'badge_farmer',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x6f7f35);
        for (let y = 4; y <= 11; y++) {
          p.set(7, y, 0xe2c15a);
          p.set(8, y, 0xb8922f);
        }
        p.set(6, 5, 0xe2c15a);
        p.set(9, 6, 0xe2c15a);
      }),
    );
    this.painters.set(
      'badge_smith',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x4a4a52);
        rect(p, 4, 6, 8, 2, 0xb8b8c2);
        rect(p, 6, 8, 4, 3, 0x8a8a94);
        p.set(7, 4, 0xff8a3c);
        p.set(8, 5, 0xff8a3c);
      }),
    );
    this.painters.set(
      'badge_fisher',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x3f6f86);
        for (let x = 4; x <= 10; x++) {
          p.set(x, 7, 0x9cc8dc);
          p.set(x, 8, 0x6f9fb6);
        }
        p.set(11, 6, 0x9cc8dc);
        p.set(11, 9, 0x9cc8dc);
        p.set(12, 7, 0x9cc8dc);
        p.set(12, 8, 0x9cc8dc);
      }),
    );
    this.painters.set(
      'badge_butcher',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x8c3b34);
        rect(p, 5, 5, 6, 4, 0xf2e6dc);
        p.set(7, 9, 0xf2e6dc);
        p.set(8, 9, 0xf2e6dc);
        p.set(7, 10, 0xc85a4a);
      }),
    );
    this.painters.set(
      'badge_librarian',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x7a4f8c);
        rect(p, 4, 5, 4, 6, 0xefe6d0);
        rect(p, 8, 5, 4, 6, 0xe2d8bf);
        for (let y = 5; y <= 10; y++) p.set(7, y, 0x5a3d24);
      }),
    );
    this.painters.set(
      'badge_cartographer',
      badge((p, rng) => {
        badgeDisc(p, rng, 0x8a6b3f);
        for (let y = 4; y <= 11; y++) {
          for (let x = 4; x <= 11; x++) {
            const d = Math.hypot(x - 7.5, y - 7.5);
            if (d > 3 && d < 4) p.set(x, y, 0x6fd0c0);
          }
        }
        p.set(7, 6, 0xc0392b);
        p.set(7, 7, 0xc0392b);
        p.set(8, 8, 0xefe6d0);
        p.set(8, 9, 0xefe6d0);
      }),
    );
    // 青铜锭：铜锡合金的金褐色金属条
    this.painters.set('bronze_ingot', ingotPainter(0xc9a15a, 0x8a6a34, 0xe8cf96));
    // 铜 / 青铜工具图标：斜置木柄 + 金属工作端，补上既有装备缺失的物品贴图
    const metalTools = (metal: number, dark: number, light: number, prefix: string, withHoe: boolean) => {
      this.painters.set(`${prefix}_sword`, (p, rng) => {
        p.clear();
        for (let i = 0; i < 9; i++) {
          const x = 4 + i;
          const y = 12 - i;
          p.set(x, y, jitter(light, rng, 5));
          p.set(x + 1, y, jitter(metal, rng, 5));
          p.set(x + 2, y, dark);
        }
        for (const [x, y] of [
          [5, 11],
          [6, 12],
          [4, 10],
        ] as const) {
          p.set(x, y, 0x6e4a24);
          p.set(x + 1, y - 1, 0x8a5a2e);
        }
        for (let i = 0; i < 3; i++) p.set(3 - i, 13 + i, 0x5a3a1e);
        shadeEdges(p, 0.9);
      });
      this.painters.set(`${prefix}_pickaxe`, (p, rng) => {
        p.clear();
        for (let i = 0; i < 10; i++) p.set(3 + i, 13 - i, jitter(0x8a5a2e, rng, 5));
        for (let x = 3; x <= 12; x++) {
          const y = x < 7 ? 3 + (x - 3) : 3 + (12 - x);
          p.set(x, y, jitter(metal, rng, 5));
          p.set(x, y + 1, dark);
        }
        p.set(7, 2, light);
        p.set(8, 2, light);
        shadeEdges(p, 0.9);
      });
      this.painters.set(`${prefix}_axe`, (p, rng) => {
        p.clear();
        for (let i = 0; i < 10; i++) p.set(3 + i, 13 - i, jitter(0x8a5a2e, rng, 5));
        for (let y = 2; y <= 7; y++) {
          for (let x = 5; x <= 10; x++) {
            if (x + y > 14 || x + y < 9) continue;
            p.set(x, y, jitter(metal, rng, 5));
          }
        }
        p.set(9, 3, light);
        p.set(8, 4, light);
        shadeEdges(p, 0.9);
      });
      this.painters.set(`${prefix}_shovel`, (p, rng) => {
        p.clear();
        for (let i = 0; i < 9; i++) p.set(3 + i, 13 - i, jitter(0x8a5a2e, rng, 5));
        for (let y = 2; y <= 7; y++) {
          for (let x = 9; x <= 13; x++) {
            const d = Math.hypot(x - 11.5, y - 4.5);
            if (d > 3.4) continue;
            p.set(x, y, jitter(d < 1.5 ? light : metal, rng, 5));
          }
        }
        shadeEdges(p, 0.9);
      });
      if (withHoe) {
        this.painters.set(`${prefix}_hoe`, (p, rng) => {
          p.clear();
          for (let i = 0; i < 9; i++) {
            const x = 3 + i;
            const y = 13 - i;
            p.set(x, y, jitter(0x8a5a2e, rng, 6));
            p.set(x + 1, y, 0x6b4426);
          }
          rect(p, 9, 2, 6, 2, metal);
          rect(p, 9, 4, 4, 2, light);
          p.set(14, 2, dark);
          p.set(14, 3, dark);
          shadeEdges(p, 0.9);
        });
      }
    };
    metalTools(0xc46a45, 0x8a4426, 0xe8a37e, 'copper', false);
    metalTools(0xc9a15a, 0x8a6a34, 0xe8cf96, 'bronze', true);
    // ---- 行星式内容更新（1.6.12）：星铁材料 / 星礁掉落物图标 + 星铁工具图标 ----
    this.painters.set('raw_star_iron', (p, rng) => {
      p.clear();
      for (let i = 0; i < 30; i++) p.set(3 + ((rng() * 10) | 0), 4 + ((rng() * 9) | 0), jitter(0x6d6a64, rng, 8));
      for (const [x, y] of [
        [6, 6],
        [9, 8],
        [7, 10],
      ] as const) {
        p.set(x, y, 0xbfe3ef);
        p.set(x + 1, y, 0x8fb4c4);
      }
    });
    this.painters.set('star_ingot', ingotPainter(0xbfe3ef, 0x7fa8b8, 0xe8f7fc));
    this.painters.set('star_dust', (p, rng) => {
      p.clear();
      for (let i = 0; i < 22; i++) p.set(4 + ((rng() * 8) | 0), 5 + ((rng() * 7) | 0), jitter(0xfff6d8, rng, 12));
      p.set(7, 8, 0xffffff);
      p.set(9, 7, 0xf0e2b8);
    });
    this.painters.set('aurora_shard', (p, rng) => {
      p.clear();
      for (let i = 0; i < 7; i++) p.set(5 + i, 12 - i, jitter(0x9fe8d8, rng, 8));
      for (let i = 0; i < 4; i++) {
        p.set(6 + i, 11 - i, jitter(0x6cc8b0, rng, 8));
        p.set(8 + i, 10 - i, jitter(0xc9f2e4, rng, 8));
      }
      p.set(11, 4, 0xeafaf4);
    });
    this.painters.set('starberry', (p, rng) => {
      p.clear();
      ellipse(p, 8, 8, 3.2, 3.4, 0x5f8fd8, rng, 8);
      p.set(7, 6, 0xa8ccf0);
      p.set(9, 9, 0x3d6aac);
      p.set(8, 4, 0x4c8f2b);
    });
    this.painters.set('star_pearl', (p, rng) => {
      p.clear();
      ellipse(p, 8, 9, 3, 3, 0xe8ecf0, rng, 5);
      p.set(6, 7, 0xffffff);
      p.set(9, 10, 0xbfc8d0);
    });
    // 星铁工具图标：冷青金属端；锹由既有 tier 未覆盖，单独补
    metalTools(0xbfe3ef, 0x7fa8b8, 0xe8f7fc, 'star', false);
    this.painters.set('star_shovel', (p, rng) => {
      p.clear();
      for (let i = 0; i < 10; i++) p.set(3 + i, 13 - i, jitter(0x8a5a2e, rng, 5));
      rect(p, 9, 2, 5, 5, 0xbfe3ef);
      rect(p, 10, 3, 3, 2, 0xe8f7fc);
      p.set(13, 6, 0x7fa8b8);
    });
    // ---- 行星式内容更新（1.6.12）：陨星 / 星辉 / 极光 / 星礁方块纹理，全部程序化、确定性 ----
    // 陨渣块：深灰炉渣底 + 锈斑
    this.painters.set('meteor_slag', (p, rng) => {
      fillNoise(p, rng, 0x3d4048, 5);
      blob(p, rng, 0x2e3138, 6, 3);
      for (let i = 0; i < 8; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x6e4a34, rng, 8));
    });
    // 陨星岩：褐灰岩面 + 暗坑
    this.painters.set('meteorite_rock', (p, rng) => {
      fillNoise(p, rng, 0x6d6a64, 6);
      blob(p, rng, 0x5a5751, 5, 3);
      blob(p, rng, 0x7d7a72, 4, 2);
      for (let i = 0; i < 5; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0x3a3d44);
    });
    // 陨铁矿石：陨星岩底 + 星铁晶斑
    this.painters.set('meteorite_iron_ore', (p, rng) => {
      fillNoise(p, rng, 0x66625c, 6);
      blob(p, rng, 0x54514b, 4, 3);
      for (const [x, y] of [
        [4, 4],
        [10, 3],
        [6, 9],
        [11, 10],
        [3, 11],
        [9, 6],
      ] as const) {
        p.set(x, y, 0xbfe3ef);
        p.set(x + 1, y, jitter(0x9cc4d4, rng, 6));
        p.set(x, y + 1, jitter(0x8fb4c4, rng, 6));
      }
    });
    // 陨星砖：暗色砖排（错缝）
    this.painters.set('meteorite_bricks', (p, rng) => {
      fillNoise(p, rng, 0x5d626c, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x474c55, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, jitter(0x474c55, rng, 4));
      for (let y = 6; y < 11; y++) {
        p.set(2, y, jitter(0x474c55, rng, 4));
        p.set(12, y, jitter(0x474c55, rng, 4));
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, jitter(0x474c55, rng, 4));
    });
    // 錾制陨星岩：砖底 + 边框刻纹
    this.painters.set('chiseled_meteorite', (p, rng) => {
      fillNoise(p, rng, 0x666b76, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x3a3f48);
        p.set(i, 15, 0x3a3f48);
        p.set(0, i, 0x3a3f48);
        p.set(15, i, 0x3a3f48);
      }
      rect(p, 4, 4, 8, 8, 0x4c515b);
      rect(p, 6, 6, 4, 4, 0x7d8590);
      p.set(7, 7, 0x9aa4b0);
    });
    // 星铁块：冷青金属板 + 铆钉
    this.painters.set('star_iron_block', (p, rng) => {
      fillNoise(p, rng, 0xa8cfdd, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x8fb4c4);
        p.set(i, 15, 0x7fa4b4);
        p.set(0, i, 0x9cc4d4);
        p.set(15, i, 0x8fb4c4);
      }
      for (const [x, y] of [
        [3, 3],
        [12, 3],
        [3, 12],
        [12, 12],
        [7, 7],
        [8, 8],
      ] as const) {
        p.set(x, y, 0xe8f7fc);
        p.set(x + 1, y, 0x7fa8b8);
      }
    });
    // 陨击玻璃：烟色玻璃 + 放射裂痕
    this.painters.set('crater_glass', (p, rng) => {
      fillNoise(p, rng, 0x2c3440, 3);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        for (let r = 2; r < 8; r++)
          p.set(8 + Math.round(Math.cos(a) * r), 8 + Math.round(Math.sin(a) * r), jitter(0x4c5a6c, rng, 6));
      }
      p.set(8, 8, 0x9fc8d8);
    });
    // 陨星柱：竖向棱纹
    this.painters.set('meteorite_pillar', (p, rng) => {
      fillNoise(p, rng, 0x66625c, 4);
      for (const x of [3, 8, 12]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x54514b, rng, 4));
      for (let y = 0; y < TILE; y++) {
        p.set(0, y, 0x4a4742);
        p.set(15, y, 0x4a4742);
      }
    });
    // 星砂：淡紫砂面 + 星点
    this.painters.set('starry_sand', (p, rng) => {
      fillNoise(p, rng, 0xcfd0e2, 5);
      blob(p, rng, 0xc0c2d8, 5, 3);
      for (const [x, y] of [
        [4, 3],
        [11, 5],
        [7, 9],
        [3, 12],
        [12, 12],
        [9, 7],
      ] as const)
        p.set(x, y, 0xf7f3ff);
    });
    // 星璃：微光玻璃 + 星芒
    this.painters.set('star_glass', (p, rng) => {
      fillNoise(p, rng, 0xd7ecf5, 3);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xbcd8e6);
        p.set(i, 15, 0xbcd8e6);
        p.set(0, i, 0xbcd8e6);
        p.set(15, i, 0xbcd8e6);
      }
      for (const [x, y] of [
        [5, 4],
        [10, 8],
        [6, 11],
      ] as const) {
        p.set(x, y, 0xffffff);
        p.set(x + 1, y + 1, 0xeef8fc);
      }
    });
    // 星灯：暗色灯框 + 亮芯
    this.painters.set('star_lamp', (p, rng) => {
      fillNoise(p, rng, 0x2b2f3a, 3);
      rect(p, 3, 3, 10, 10, 0x3a3f4c);
      rect(p, 4, 4, 8, 8, 0xfff6d8);
      rect(p, 6, 6, 4, 4, 0xffffff);
    });
    // 极光灯：暗框 + 青绿极光芯
    this.painters.set('aurora_lantern', (p, rng) => {
      fillNoise(p, rng, 0x24303a, 3);
      rect(p, 3, 3, 10, 10, 0x39444e);
      rect(p, 4, 4, 8, 8, 0x9fe8c8);
      rect(p, 6, 6, 4, 4, 0xd8f8ea);
    });
    // 观星台顶：星图刻盘
    this.painters.set('astronomy_table_top', (p, rng) => {
      fillNoise(p, rng, 0x2a2d3d, 3);
      rect(p, 1, 1, 14, 14, 0x333750);
      rect(p, 3, 3, 10, 10, 0x272b40);
      for (const [x, y] of [
        [4, 4],
        [7, 5],
        [10, 4],
        [5, 8],
        [9, 8],
        [11, 9],
        [6, 11],
        [10, 11],
      ] as const)
        p.set(x, y, 0xcfe8f5);
      p.set(8, 8, 0xffffff);
    });
    // 观星台侧：石基 + 弧形刻线
    this.painters.set('astronomy_table_side', (p, rng) => {
      fillNoise(p, rng, 0x4c515b, 4);
      rect(p, 0, 10, 16, 6, 0x3a3f48);
      for (let x = 3; x <= 12; x++) p.set(x, 6 - Math.round(Math.sin(((x - 3) / 9) * Math.PI) * 2), 0x9fd0e0);
      for (const [x, y] of [
        [2, 12],
        [13, 12],
      ] as const)
        p.set(x, y, 0x8fb4c4);
    });
    // 永冻土：灰蓝冻土
    this.painters.set('permafrost', (p, rng) => {
      fillNoise(p, rng, 0x8d94a2, 5);
      blob(p, rng, 0x7c8391, 5, 3);
      blob(p, rng, 0x9aa2b0, 4, 2);
    });
    // 极光冰：青冰底 + 绿紫光带
    this.painters.set('aurora_ice', (p, rng) => {
      fillNoise(p, rng, 0xa9e4ef, 4);
      for (const y of [3, 7, 11])
        for (let x = 0; x < TILE; x++) if ((x + y) % 3) p.set(x, y, jitter(y % 2 ? 0x8fd8b8 : 0xb9a6ef, rng, 8));
    });
    // 极光苔：短苔丛（青绿荧光）
    this.painters.set('aurora_moss', (p, rng) => {
      p.clear();
      for (let i = 0; i < 14; i++) p.set(3 + ((rng() * 10) | 0), 11 + ((rng() * 4) | 0), jitter(0x86d9b8, rng, 8));
      p.set(7, 10, 0xaef2d8);
    });
    // 霜地衣：苍白地衣斑
    this.painters.set('frost_lichen', (p, rng) => {
      p.clear();
      for (let i = 0; i < 12; i++) p.set(4 + ((rng() * 8) | 0), 10 + ((rng() * 5) | 0), jitter(0xd8e6dc, rng, 6));
      p.set(8, 11, 0xf2faf4);
    });
    // 极光晶簇：青绿 / 紫晶尖
    this.painters.set('aurora_crystal', (p, rng) => {
      p.clear();
      for (const [x, c] of [
        [4, 0xc9a6ef],
        [6, 0x9fe8d8],
        [8, 0xc9a6ef],
        [10, 0x9fe8d8],
        [12, 0xb8c8ef],
      ] as const) {
        const h = 4 + ((rng() * 4) | 0);
        for (let y = 15 - h; y <= 15; y++) p.set(x, y, jitter(c, rng, 8));
      }
      p.set(7, 6, 0xeafaf4);
    });
    // 极地蕨：苍白蕨叶
    this.painters.set('polar_fern', (p, rng) => {
      p.clear();
      stem(p, 7, 9, 15, 0x5f7d6b);
      for (const [x, y] of [
        [4, 10],
        [5, 9],
        [9, 9],
        [10, 10],
        [4, 12],
        [10, 12],
        [5, 13],
        [9, 13],
      ] as const)
        p.set(x, y, jitter(0x8fb2a0, rng, 6));
      leaves(p, 7, 11, 0x6f9884);
    });
    // 冰晶丛：直立冰尖
    this.painters.set('ice_shards', (p, rng) => {
      p.clear();
      for (const [cx, h] of [
        [5, 7],
        [8, 10],
        [11, 6],
      ] as const)
        for (let i = 0; i < h; i++) p.set(cx + (i > h / 2 ? 1 : 0), 15 - i, jitter(0xcfeef5, rng, 6));
      p.set(8, 4, 0xffffff);
    });
    // 荧光草：柔光草丛
    this.painters.set('glow_grass', (p, rng) => {
      p.clear();
      for (const [x0, h] of [
        [4, 5],
        [7, 8],
        [10, 6],
        [12, 4],
      ] as const)
        for (let i = 0; i < h; i++) p.set(x0 + (i >> 1), 15 - i, jitter(0xbfe8a8, rng, 10));
    });
    // 星辰花 / 月见菊：白金花盘
    this.painters.set('starwort', flowerPainter(0xf5f0d8, 0xffffff, 0x7fd8e8, 'round'));
    this.painters.set('moon_daisy', flowerPainter(0xeef0f4, 0xffffff, 0xf0c040, 'daisy'));
    // 星莓丛：暗绿灌丛 + 青莓
    this.painters.set('starberry_bush', bushPainter(0x2e4a3a, 0x3d5f4c, 0x7fd8e8, 0xaef2f5));
    // 星辉晶簇：蓝白晶尖
    this.painters.set('star_crystal', (p, rng) => {
      p.clear();
      for (const [cx, h, c] of [
        [4, 6, 0xbfe0f5],
        [8, 9, 0xd8ecf8],
        [12, 5, 0xa8ccdf],
      ] as const)
        for (let i = 0; i < h; i++) p.set(cx + (i > h - 3 ? 1 : 0), 15 - i, jitter(c, rng, 6));
      p.set(8, 5, 0xffffff);
    });
    // 月华石 / 磨制月华石 / 月华砖：月白石材三件
    this.painters.set('moonlit_stone', (p, rng) => {
      fillNoise(p, rng, 0x9aa6b5, 5);
      blob(p, rng, 0x8a96a6, 5, 3);
      blob(p, rng, 0xaab6c4, 4, 2);
    });
    this.painters.set('polished_moonlit', (p, rng) => {
      fillNoise(p, rng, 0x9fb0c0, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x8a9aac);
        p.set(i, 15, 0x8a9aac);
        p.set(0, i, 0x8a9aac);
        p.set(15, i, 0x8a9aac);
      }
      rect(p, 3, 3, 10, 10, 0x9fb4c4);
    });
    this.painters.set('moonlit_bricks', (p, rng) => {
      fillNoise(p, rng, 0x9fb0c0, 4);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x8494a6, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, jitter(0x8494a6, rng, 4));
      for (let y = 6; y < 11; y++) {
        p.set(2, y, jitter(0x8494a6, rng, 4));
        p.set(12, y, jitter(0x8494a6, rng, 4));
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, jitter(0x8494a6, rng, 4));
    });
    // 星辉珊瑚 / 珊瑚扇：紫珊瑚 + 荧光点
    this.painters.set('star_coral', (p, rng) => {
      fillNoise(p, rng, 0x9a6fd0, 6);
      blob(p, rng, 0x845ab8, 4, 3);
      for (const [x, y] of [
        [3, 4],
        [9, 3],
        [12, 8],
        [5, 10],
        [11, 12],
        [7, 7],
      ] as const) {
        p.set(x, y, 0xe8d8ff);
        p.set(x, y + 1, jitter(0xb892e0, rng, 6));
      }
    });
    this.painters.set('star_coral_fan', (p, rng) => {
      p.clear();
      stem(p, 7, 11, 15, 0x7a55a8);
      for (const [dx, len] of [
        [-4, 4],
        [-2, 6],
        [0, 7],
        [2, 6],
        [4, 4],
      ] as const)
        for (let i = 0; i <= len; i++) p.set(7 + Math.round((dx * i) / len), 9 - i, jitter(0xa985dd, rng, 8));
    });
    // 荧光海葵：青绿触手
    this.painters.set('glow_anemone', (p, rng) => {
      p.clear();
      stem(p, 7, 11, 15, 0x3a6a68);
      for (const [dx, h] of [
        [-3, 3],
        [-1, 5],
        [1, 5],
        [3, 3],
        [0, 6],
      ] as const)
        for (let i = 0; i < h; i++) p.set(7 + dx + (i % 2), 10 - i, jitter(0x7fe8d0, rng, 8));
      p.set(7, 10, 0xd8fff2);
    });
    // 星珠块：贝母底 + 珠光
    this.painters.set('star_pearl_block', (p, rng) => {
      fillNoise(p, rng, 0xe2ddd0, 4);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xcac4b4, rng, 4));
      for (const [x, y] of [
        [4, 3],
        [11, 3],
        [7, 7],
        [3, 9],
        [12, 9],
        [8, 13],
      ] as const) {
        p.set(x, y, 0xf8f4ec);
        p.set(x + 1, y, 0xd8d2c4);
      }
    });
    // 极光晶砖 / 星辉石砖 / 錾制星辉石：星辉建材三件
    this.painters.set('aurora_tile', (p, rng) => {
      fillNoise(p, rng, 0x86d9c8, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x6cb8a8);
        p.set(i, 15, 0x6cb8a8);
        p.set(0, i, 0x6cb8a8);
        p.set(15, i, 0x6cb8a8);
      }
      rect(p, 5, 5, 6, 6, 0xaef2dd);
      p.set(7, 7, 0xd8fff0);
    });
    this.painters.set('starstone_bricks', (p, rng) => {
      fillNoise(p, rng, 0x3d4460, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x2e3448, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, jitter(0x2e3448, rng, 4));
      for (let y = 6; y < 11; y++) {
        p.set(2, y, jitter(0x2e3448, rng, 4));
        p.set(12, y, jitter(0x2e3448, rng, 4));
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, jitter(0x2e3448, rng, 4));
      for (const [x, y] of [
        [4, 2],
        [10, 8],
        [6, 13],
      ] as const)
        p.set(x, y, 0x9fb8e8);
    });
    this.painters.set('chiseled_starstone', (p, rng) => {
      fillNoise(p, rng, 0x465073, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x2e3448);
        p.set(i, 15, 0x2e3448);
        p.set(0, i, 0x2e3448);
        p.set(15, i, 0x2e3448);
      }
      rect(p, 4, 4, 8, 8, 0x39415c);
      for (const [x, y] of [
        [6, 6],
        [9, 6],
        [6, 9],
        [9, 9],
        [7, 7],
        [8, 8],
      ] as const)
        p.set(x, y, 0xaec4ef);
    });
    // 熔渣堆：渣块堆叠
    this.painters.set('slag_pile', (p, rng) => {
      p.clear();
      for (let i = 0; i < 26; i++) p.set(2 + ((rng() * 12) | 0), 8 + ((rng() * 8) | 0), jitter(0x4a4d55, rng, 8));
      blob(p, rng, 0x3d4048, 3, 2);
      for (const [x, y] of [
        [5, 8],
        [10, 9],
        [7, 12],
      ] as const)
        p.set(x, y, 0x6e6a62);
    });
    // ---- 溶洞更新（1.6.13）：溶洞材料 / 掉落物图标 ----
    this.painters.set('calcite_shard', (p, rng) => {
      p.clear();
      for (let i = 0; i < 12; i++) p.set(4 + ((rng() * 8) | 0), 5 + ((rng() * 7) | 0), jitter(0xe6e8e2, rng, 10));
      for (let i = 0; i < 5; i++) p.set(6 + i, 11 - i, jitter(0xb8c0ba, rng, 8));
      p.set(9, 6, 0xffffff);
    });
    this.painters.set('cave_pearl', (p, rng) => {
      p.clear();
      ellipse(p, 8, 8, 3.2, 3.2, 0xdce8e4, rng, 5);
      p.set(6, 6, 0xffffff);
      p.set(10, 10, 0x9fb8b0);
      p.set(7, 10, 0xc2d6d0);
    });
    this.painters.set('glowcap', (p) => {
      p.clear();
      rect(p, 6, 7, 4, 3, 0x7fd8c8);
      rect(p, 5, 5, 6, 2, 0x9fe8d8);
      p.set(7, 4, 0xc9f6ea);
      p.set(8, 4, 0xc9f6ea);
      p.set(7, 10, 0xd8d0b8);
      p.set(8, 10, 0xd8d0b8);
      p.set(8, 11, 0xd8d0b8);
    });
    this.painters.set('bat_wing', (p, rng) => {
      p.clear();
      for (let i = 0; i < 8; i++) {
        p.set(4 + i, 5 + ((i / 2) | 0), jitter(0x4a3f38, rng, 8));
        p.set(4 + i, 10 - ((i / 2) | 0), jitter(0x3a312c, rng, 8));
      }
      p.set(7, 8, 0x2a221e);
      p.set(8, 8, 0x2a221e);
    });
    this.painters.set('beetle_shell', (p, rng) => {
      p.clear();
      ellipse(p, 8, 8, 4, 3.4, 0x5a4a3a, rng, 8);
      for (let x = 5; x <= 11; x++) p.set(x, 8, 0x332a20);
      p.set(6, 6, 0x8a745c);
      p.set(10, 10, 0x3f3428);
    });
    // ---- 溶洞更新（1.6.13）：石灰岩 / 钙华 / 滴石 / 暗河 / 溶洞生态方块纹理，全部程序化、确定性 ----
    // 石灰岩：灰白岩面 + 细纹
    this.painters.set('limestone', (p, rng) => {
      fillNoise(p, rng, 0xcfd0c6, 6);
      for (let y = 3; y < TILE; y += 5) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xb4b6aa, rng, 5));
      blob(p, rng, 0xdedfd4, 4, 2);
    });
    // 磨制石灰岩：平滑 + 边框
    this.painters.set('polished_limestone', (p, rng) => {
      fillNoise(p, rng, 0xd8d9ce, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xb4b6aa);
        p.set(i, 15, 0xa8aa9e);
        p.set(0, i, 0xc2c4b8);
        p.set(15, i, 0xb4b6aa);
      }
    });
    // 石灰岩砖：错缝砖排
    this.painters.set('limestone_bricks', (p, rng) => {
      fillNoise(p, rng, 0xc6c8bc, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x9ea294, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, 0x9ea294);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0x9ea294);
        p.set(12, y, 0x9ea294);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0x9ea294);
    });
    // 錾制石灰岩：砖底 + 方框刻纹
    this.painters.set('chiseled_limestone', (p, rng) => {
      fillNoise(p, rng, 0xc8cabf, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x9ea294);
        p.set(i, 15, 0x9ea294);
        p.set(0, i, 0x9ea294);
        p.set(15, i, 0x9ea294);
      }
      rect(p, 4, 4, 8, 8, 0xb0b2a6);
      rect(p, 6, 6, 4, 4, 0xdee0d4);
      p.set(7, 7, 0xf0f2e6);
    });
    // 石灰岩柱：竖向凹槽
    this.painters.set('limestone_pillar', (p, rng) => {
      fillNoise(p, rng, 0xcccec2, 5);
      for (const x of [2, 5, 8, 11, 14]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0xa6a89a, rng, 4));
    });
    // 钙华：暖米色沉积层
    this.painters.set('travertine', (p, rng) => {
      fillNoise(p, rng, 0xe2d6bc, 6);
      for (let y = 2; y < TILE; y += 4) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xcab894, rng, 5));
      blob(p, rng, 0xf0e6d0, 4, 2);
    });
    // 磨制钙华
    this.painters.set('polished_travertine', (p, rng) => {
      fillNoise(p, rng, 0xe8dcc4, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xc8b694);
        p.set(i, 15, 0xbcaa88);
        p.set(0, i, 0xd6c8a8);
        p.set(15, i, 0xc8b694);
      }
    });
    // 钙华砖
    this.painters.set('travertine_bricks', (p, rng) => {
      fillNoise(p, rng, 0xdcd0b6, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xb8a684, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, 0xb8a684);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0xb8a684);
        p.set(12, y, 0xb8a684);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0xb8a684);
    });
    // 滴石岩：深褐滴石纹
    this.painters.set('dripstone_block', (p, rng) => {
      fillNoise(p, rng, 0x9a8a74, 6);
      for (let x = 1; x < TILE; x += 4) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x7a6c58, rng, 5));
      blob(p, rng, 0xb4a48c, 4, 2);
    });
    // 方解石：乳白结晶面
    this.painters.set('calcite', (p, rng) => {
      fillNoise(p, rng, 0xeef0ea, 5);
      for (let i = 0; i < 6; i++) {
        const x = 2 + ((rng() * 12) | 0);
        const y = 2 + ((rng() * 12) | 0);
        p.set(x, y, 0xffffff);
        p.set(x + 1, y, 0xd2d8d0);
        p.set(x, y + 1, 0xd2d8d0);
      }
    });
    // 方解石砖
    this.painters.set('calcite_bricks', (p, rng) => {
      fillNoise(p, rng, 0xe4e8e0, 4);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0xbcc4ba, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, 0xbcc4ba);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0xbcc4ba);
        p.set(12, y, 0xbcc4ba);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0xbcc4ba);
    });
    // 暗河石：深青灰水蚀面
    this.painters.set('river_stone', (p, rng) => {
      fillNoise(p, rng, 0x5a6e72, 6);
      blob(p, rng, 0x465a5e, 5, 3);
      for (let i = 0; i < 6; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, 0x7e9498);
    });
    // 方解石矿石：石灰岩底 + 乳白晶斑
    this.painters.set('calcite_ore', (p, rng) => {
      fillNoise(p, rng, 0xc6c8bc, 5);
      for (const [x, y] of [
        [4, 4],
        [10, 3],
        [6, 9],
        [11, 10],
        [3, 11],
        [9, 6],
      ] as const) {
        p.set(x, y, 0xf4f6f0);
        p.set(x + 1, y, jitter(0xd0d8d0, rng, 6));
        p.set(x, y + 1, jitter(0xb8c2ba, rng, 6));
      }
    });
    // 溶洞晶块：深灰底 + 冷青晶格
    this.painters.set('cave_crystal_block', (p, rng) => {
      fillNoise(p, rng, 0x3e4a4e, 4);
      for (let i = 0; i < 5; i++) {
        const x = 2 + ((rng() * 10) | 0);
        const y = 2 + ((rng() * 10) | 0);
        rect(p, x, y, 2, 2, jitter(0x8fe8d4, rng, 8));
        p.set(x, y, 0xe0fff4);
      }
    });
    // 溶洞晶簇：透明底 + 三根冷青晶柱
    this.painters.set('karst_crystal', (p, rng) => {
      p.clear();
      for (const [x0, h] of [
        [5, 7],
        [8, 10],
        [11, 6],
      ] as const) {
        for (let i = 0; i < h; i++) {
          const y = 14 - i;
          p.set(x0, y, jitter(0x8fe8d4, rng, 8));
          p.set(x0 + 1, y, jitter(0x5fc8b4, rng, 8));
          if (i > 1) p.set(x0, y, jitter(0xc9fff0, rng, 6));
        }
        p.set(x0, 14 - h, 0xe8fff8);
      }
    });
    // 溶洞苔块：暗绿苔被 + 荧光点
    this.painters.set('cave_moss_block', (p, rng) => {
      fillNoise(p, rng, 0x3a5a48, 6);
      for (let i = 0; i < 10; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x7fd8a8, rng, 12));
      blob(p, rng, 0x2e4838, 4, 2);
    });
    // 溶洞苔：贴地薄苔（透明底）
    this.painters.set('cave_moss', (p, rng) => {
      p.clear();
      for (let i = 0; i < 20; i++) p.set(2 + ((rng() * 12) | 0), 11 + ((rng() * 4) | 0), jitter(0x5aa87a, rng, 12));
      for (const [x, y] of [
        [5, 9],
        [8, 8],
        [11, 10],
      ] as const)
        p.set(x, y, 0x9fe8c0);
    });
    // 洞穴蕨：羽状叶
    this.painters.set('cave_fern', (p, rng) => {
      p.clear();
      for (let i = 0; i < 10; i++) {
        p.set(8, 14 - i, jitter(0x4a8a5a, rng, 8));
        if (i > 1) {
          p.set(8 - (i >> 1), 14 - i, jitter(0x6aa87a, rng, 8));
          p.set(8 + (i >> 1), 14 - i, jitter(0x6aa87a, rng, 8));
        }
      }
      p.set(8, 4, 0xa8d8b0);
    });
    // 洞穴菇：青色菌盖 + 浅色菌柄
    this.painters.set('cave_mushroom', (p, rng) => {
      p.clear();
      rect(p, 7, 8, 2, 6, 0xd0c8b0);
      ellipse(p, 8, 7, 4, 2.4, 0x6fc8b8, rng, 10);
      p.set(6, 5, 0xc9fff0);
      p.set(9, 6, 0x4aa898);
    });
    // 菇盖块：青绿菇盖斑块
    this.painters.set('mushroom_cap_block', (p, rng) => {
      fillNoise(p, rng, 0x4a8a7a, 5);
      for (const [x, y] of [
        [4, 4],
        [10, 5],
        [6, 10],
        [11, 11],
      ] as const) {
        p.set(x, y, 0xb4f0e0);
        p.set(x + 1, y, 0x8fd8c4);
      }
    });
    // 钟乳石：透明底 + 下垂锥形
    this.painters.set('stalactite', (p, rng) => {
      p.clear();
      for (let y = 0; y < 11; y++) {
        const w = Math.max(1, 3 - ((y / 3) | 0));
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0xc6c8bc, rng, 8));
      }
      p.set(8, 11, 0xa6a89a);
    });
    // 石笋：透明底 + 上尖锥形
    this.painters.set('stalagmite', (p, rng) => {
      p.clear();
      for (let y = 4; y < 15; y++) {
        const w = Math.min(3, ((y - 4) / 3) | 0);
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0xcaccc0, rng, 8));
      }
      p.set(8, 4, 0xe8eade);
    });
    // 滴藤：透明底 + 垂藤水珠
    this.painters.set('drip_vine', (p, rng) => {
      p.clear();
      for (let y = 0; y < 12; y++) {
        p.set(6, y, jitter(0x4a8a6a, rng, 8));
        p.set(10, y, jitter(0x4a8a6a, rng, 8));
        if (y % 3 === 0) {
          p.set(5, y, 0x8fd8c4);
          p.set(11, y, 0x8fd8c4);
        }
      }
      p.set(6, 12, 0xbfe8e0);
      p.set(10, 12, 0xbfe8e0);
    });
    // 盲苇：透明底 + 暗绿苇叶
    this.painters.set('blind_reed', (p, rng) => {
      p.clear();
      for (const x of [5, 8, 11]) {
        for (let y = 3; y < 15; y++) p.set(x, y, jitter(0x4a7a5a, rng, 8));
        p.set(x, 3, 0x8ab890);
      }
    });
    // 溶洞灯：石框 + 青白灯芯
    this.painters.set('cave_lantern', (p, rng) => {
      fillNoise(p, rng, 0x6a6e66, 4);
      rect(p, 3, 3, 10, 10, 0x8fd8c8);
      rect(p, 5, 5, 6, 6, 0xd8fff4);
      p.set(7, 7, 0xffffff);
      p.set(8, 8, 0xffffff);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x4a4e48);
        p.set(i, 15, 0x4a4e48);
        p.set(0, i, 0x4a4e48);
        p.set(15, i, 0x4a4e48);
      }
    });
    // 荧光灯：乳白灯面 + 冷青芯
    this.painters.set('glow_lamp', (p, rng) => {
      fillNoise(p, rng, 0xd8f0e8, 4);
      rect(p, 4, 4, 8, 8, 0x9fe8d8);
      rect(p, 6, 6, 4, 4, 0xffffff);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xa8c8c0);
        p.set(i, 15, 0xa8c8c0);
        p.set(0, i, 0xb8d8d0);
        p.set(15, i, 0xa8c8c0);
      }
    });
    // 滴石砖
    this.painters.set('dripstone_bricks', (p, rng) => {
      fillNoise(p, rng, 0xa4947e, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x7e7060, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, 0x7e7060);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0x7e7060);
        p.set(12, y, 0x7e7060);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0x7e7060);
    });
    // 錾制滴石
    this.painters.set('chiseled_dripstone', (p, rng) => {
      fillNoise(p, rng, 0xa89882, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x7e7060);
        p.set(i, 15, 0x7e7060);
        p.set(0, i, 0x7e7060);
        p.set(15, i, 0x7e7060);
      }
      rect(p, 4, 4, 8, 8, 0x8e7e6a);
      rect(p, 6, 6, 4, 4, 0xc4b49c);
    });
    // 滴石柱
    this.painters.set('dripstone_pillar', (p, rng) => {
      fillNoise(p, rng, 0xa89882, 5);
      for (const x of [2, 5, 8, 11, 14]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x7e7060, rng, 4));
    });
    // 磨制暗河石
    this.painters.set('polished_river_stone', (p, rng) => {
      fillNoise(p, rng, 0x62787c, 4);
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0x465a5e);
        p.set(i, 15, 0x3e5054);
        p.set(0, i, 0x52686c);
        p.set(15, i, 0x465a5e);
      }
      p.set(5, 5, 0x8aa4a8);
      p.set(6, 5, 0x7e9498);
    });
    // 暗河石砖
    this.painters.set('river_stone_bricks', (p, rng) => {
      fillNoise(p, rng, 0x5c7276, 5);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x42565a, rng, 4));
      for (let y = 0; y < 5; y++) p.set(7, y, 0x42565a);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0x42565a);
        p.set(12, y, 0x42565a);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0x42565a);
    });
    // 溶洞珍珠块：暗底 + 珠光点
    this.painters.set('cave_pearl_block', (p, rng) => {
      fillNoise(p, rng, 0x6a7a78, 5);
      for (const [x, y] of [
        [4, 4],
        [10, 5],
        [6, 10],
        [11, 11],
        [8, 7],
      ] as const) {
        p.set(x, y, 0xf0f8f4);
        p.set(x + 1, y, 0xc2d6d0);
      }
    });
    // ---- 岩浆湖洞与熔岩喷涌（1.6.14）：8 方块面 + 3 物品图标，末位追加 ----
    // 岩浆三面分明：顶面亮橙 / 侧面暗流 / 底面深红，液体通道走 transparentPass。
    this.painters.set('lava_side', (p, rng) => {
      fillNoise(p, rng, 0xb93a12, 7);
      for (let i = 0; i < 10; i++) {
        const x = (rng() * TILE) | 0;
        const y = 2 + ((rng() * 11) | 0);
        for (let k = 0; k < 3; k++)
          p.set(Math.min(TILE - 1, x + ((rng() * 2) | 0) - 1), Math.min(TILE - 1, y + k), jitter(0xf07a2a, rng, 10));
      }
      for (let i = 0; i < TILE; i++) {
        p.set(i, 0, 0xe86a22);
        p.set(i, 15, 0x7a2410);
      }
      shadeEdges(p, 0.9);
    });
    this.painters.set('lava_top', (p, rng) => {
      fillNoise(p, rng, 0xd94f18, 6);
      for (let i = 0; i < 14; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xffb066, rng, 12));
      for (let i = 0; i < 6; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x7a2410, rng, 12));
    });
    this.painters.set('lava_bottom', (p, rng) => {
      fillNoise(p, rng, 0x7a2410, 8);
      for (let i = 0; i < 6; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xb93a12, rng, 10));
    });
    // 岩浆块：黑色玄武岩底 + 橙红裂纹
    this.painters.set('magma_block', (p, rng) => {
      fillNoise(p, rng, 0x2a2024, 9);
      blob(p, rng, 0x3a2b30, 8, 6);
      for (let i = 0; i < 12; i++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        for (let k = 0; k < 3; k++)
          p.set(Math.min(TILE - 1, x + ((rng() * 2) | 0) - 1), Math.min(TILE - 1, y + k), jitter(0xff7a2a, rng, 12));
      }
      shadeEdges(p, 0.92);
    });
    // 熔岩石：暗石 + 橙色熔气斑
    this.painters.set('lava_stone', (p, rng) => {
      fillNoise(p, rng, 0x3a3238, 8);
      blob(p, rng, 0x2a2428, 7, 6);
      for (let i = 0; i < 8; i++) {
        const x = 2 + ((rng() * 12) | 0);
        const y = 2 + ((rng() * 12) | 0);
        p.set(x, y, jitter(0xff8a3a, rng, 14));
        p.set(x + 1, y, 0xc24a18);
      }
      shadeEdges(p, 0.9);
    });
    // 熔岩砖：橙红砂浆 + 黑色砖缝
    this.painters.set('lava_bricks', (p, rng) => {
      fillNoise(p, rng, 0xb9452a, 7);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x5c2418, rng, 6));
      for (let y = 0; y < 5; y++) p.set(7, y, 0x5c2418);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0x5c2418);
        p.set(12, y, 0x5c2418);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0x5c2418);
      for (let i = 0; i < 8; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xff9a4a, rng, 10));
      shadeEdges(p, 0.9);
    });
    // 岩浆砖：深色砖 + 暖核发光
    this.painters.set('magma_bricks', (p, rng) => {
      fillNoise(p, rng, 0x3a2a30, 8);
      for (const y of [5, 11]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x241a20, rng, 6));
      for (let y = 0; y < 5; y++) p.set(7, y, 0x241a20);
      for (let y = 6; y < 11; y++) {
        p.set(2, y, 0x241a20);
        p.set(12, y, 0x241a20);
      }
      for (let y = 12; y < TILE; y++) p.set(7, y, 0x241a20);
      for (let i = 0; i < 7; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xff7a2a, rng, 12));
      shadeEdges(p, 0.92);
    });
    // 熔岩喷涌口：黑色基座 + 中央发光喷口
    this.painters.set('lava_fountain', (p, rng) => {
      fillNoise(p, rng, 0x2a2024, 9);
      for (let y = 0; y < 10; y++) {
        const w = y < 3 ? 13 : y < 8 ? 11 : 9;
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0x3a2b30, rng, 6));
      }
      for (let y = 10; y < 16; y++) {
        const w = 7 - Math.floor((y - 10) / 2);
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(0x2a2024, rng, 6));
      }
      for (let y = 5; y <= 13; y++) {
        const w = y < 9 ? 3 : 2;
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(y < 8 ? 0xffb066 : 0xff6a2a, rng, 12));
      }
      p.set(7, 4, 0xffe0b0);
      p.set(8, 4, 0xffe0b0);
      shadeEdges(p, 0.92);
    });
    // 岩浆晶簇：暗底 + 紫红晶尖
    this.painters.set('magma_crystal', (p, rng) => {
      fillNoise(p, rng, 0x2a1a24, 8);
      for (const [cx, cy, h, w] of [
        [6, 12, 9, 3],
        [10, 13, 7, 2],
        [4, 13, 6, 2],
      ] as const) {
        for (let y = cy - h; y <= cy; y++) {
          for (let x = cx - w; x <= cx + w; x++) {
            const d = Math.abs(x - cx) + Math.abs(y - (cy - h)) * 1.4;
            if (d > w + 1) continue;
            p.set(x, y, jitter(d < w - 1 ? 0xe86a8a : 0x8a3a5a, rng, 10));
          }
        }
      }
      p.set(6, 2, 0xffd0e0);
      p.set(10, 6, 0xffb0c8);
      p.set(4, 8, 0xff8aa8);
      shadeEdges(p, 0.9);
    });
    // 黑石：近黑 + 冷灰斑
    this.painters.set('blackstone', (p, rng) => {
      fillNoise(p, rng, 0x1e1c22, 10);
      blob(p, rng, 0x2a2730, 8, 6);
      for (let i = 0; i < 10; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x3a3742, rng, 8));
      shadeEdges(p, 0.94);
    });
    // 物品图标
    this.painters.set('magma_clump', pilePainter(0xc25a2a, 0xffb066, 0x6a2a18));
    this.painters.set('lava_shard', pilePainter(0xe86a2a, 0xffd0a0, 0x8a3a18));
    this.painters.set('lava_pearl', (p, rng) => {
      p.clear();
      for (let y = 4; y <= 12; y++) {
        const w = y < 7 ? 3 : y < 11 ? 5 : 3;
        for (let x = 8 - w; x <= 8 + w; x++) p.set(x, y, jitter(y === 4 ? 0xfff0d8 : 0xffb066, rng, 10));
      }
      p.set(7, 5, 0xffffff);
      p.set(8, 6, 0xffe0b0);
      shadeEdges(p, 0.95);
    });
    // 青铜盔甲图标：头盔 / 胸甲 / 护腿 / 靴子
    this.painters.set('bronze_helmet', (p, rng) => {
      p.clear();
      for (let y = 3; y <= 10; y++) {
        for (let x = 4; x <= 11; x++) {
          const d = Math.hypot(x - 7.5, y - 8);
          if (d > 4.6) continue;
          p.set(x, y, jitter(y < 6 ? 0xe8cf96 : 0xc9a15a, rng, 6));
        }
      }
      rect(p, 6, 10, 4, 2, 0x8a6a34);
      p.set(7, 11, 0x8a6a34);
      p.set(8, 11, 0x8a6a34);
      shadeEdges(p, 0.9);
    });
    this.painters.set('bronze_chestplate', (p, rng) => {
      p.clear();
      for (let y = 3; y <= 12; y++) {
        for (let x = 4; x <= 11; x++) {
          const inset = y >= 10 ? 1 : 0;
          if (x < 4 + inset || x > 11 - inset) continue;
          if (y < 5 && (x === 4 || x === 11)) continue;
          p.set(x, y, jitter((x + y) % 4 === 0 ? 0x8a6a34 : 0xc9a15a, rng, 6));
        }
      }
      rect(p, 7, 3, 2, 1, 0xe8cf96);
      shadeEdges(p, 0.9);
    });
    this.painters.set('bronze_leggings', (p, rng) => {
      p.clear();
      rect(p, 4, 3, 8, 2, 0x8a6a34);
      for (const x0 of [5, 9]) {
        for (let y = 5; y <= 12; y++) {
          for (let x = x0; x < x0 + 2; x++) p.set(x, y, jitter(0xc9a15a, rng, 6));
        }
      }
      rect(p, 7, 5, 2, 8, 0x3a2a18);
      shadeEdges(p, 0.9);
    });
    this.painters.set('bronze_boots', (p, rng) => {
      p.clear();
      for (const x0 of [4, 9]) {
        for (let y = 8; y <= 12; y++) {
          for (let x = x0; x < x0 + 3; x++) p.set(x, y, jitter(0xc9a15a, rng, 6));
        }
        rect(p, x0 === 4 ? 3 : 8, 13, 4, 2, 0x8a6a34);
      }
      shadeEdges(p, 0.9);
    });
    // ---- 农夫乐事（1.6.9）：21 张方块面 + 22 个物品图标 ----
    // 必须末位追加：tile 索引按注册顺序分配，前面任何插入都会让既有 tile 换位
    this.painters.set('rich_soil_top', richSoilTopPainter);
    this.painters.set('rich_soil_side', richSoilSidePainter);
    for (const kind of ['tomato', 'cabbage', 'onion', 'corn'] as const) {
      for (const stage of [0, 1, 2] as const) {
        this.painters.set(`${kind}_stage${stage}`, farmCropPainter(kind, stage));
      }
    }
    this.painters.set('stove_top', stoveTopPainter);
    this.painters.set('stove_side', stoveSidePainter);
    this.painters.set('cooking_pot_top', potTopPainter);
    this.painters.set('cooking_pot_bottom', potBottomPainter);
    this.painters.set('cooking_pot_side', potSidePainter);
    this.painters.set('cutting_board_top', boardTopPainter);
    this.painters.set('cutting_board_side', boardSidePainter);
    this.painters.set('tomato_seeds', seedPainter(0xb83a2a, 0xe0705a));
    this.painters.set('cabbage_seeds', seedPainter(0x5a8a34, 0x8cc05a));
    this.painters.set('onion_seeds', seedPainter(0x8a6a3a, 0xc0a070));
    this.painters.set('corn_seeds', seedPainter(0xd8a828, 0xf4d860));
    this.painters.set('tomato', tomatoIcon);
    this.painters.set('cabbage', cabbageIcon);
    this.painters.set('onion', onionIcon);
    this.painters.set('corn', cornIcon);
    this.painters.set('diced_tomato', pilePainter(0xd8342a, 0xf07a6a, 0xa8241c));
    this.painters.set('shredded_cabbage', pilePainter(0x9fd06a, 0xc8e89a, 0x6aa83e));
    this.painters.set('sliced_onion', pilePainter(0xe8d8c0, 0xfaf4e8, 0xb878a8));
    this.painters.set('corn_kernels', pilePainter(0xf0d04a, 0xf8e880, 0xc89a28));
    this.painters.set('minced_garlic', pilePainter(0xf0e8c8, 0xfaf8ec, 0xc8b888));
    this.painters.set('tomato_soup', bowlPainter(0xd8482e, 0xf0a070));
    this.painters.set('onion_omelette', platePainter(0xf0c850, 0xfaf0c0, 0xc89a30));
    this.painters.set('tomato_egg_stirfry', platePainter(0xe8502e, 0xf8d860, 0xb8381e));
    this.painters.set('garlic_cabbage', platePainter(0x9fd06a, 0xf4f0d8, 0x6aa83e));
    this.painters.set('corn_chowder', bowlPainter(0xf0d890, 0xf0b030));
    this.painters.set('cabbage_roll', platePainter(0xa8d070, 0xc98a4a, 0x7aa83a));
    this.painters.set('corn_porridge', bowlPainter(0xf4e4a0, 0xe8c860));
    this.painters.set('country_stew', bowlPainter(0x9a5a30, 0xe8a050));
    this.painters.set('farmers_feast', platePainter(0xc8702e, 0xf0d04a, 0x8a3a1e));
    // ---- 绘画台与画（1.6.9）：追加在全部既有纹理之后，既有 tile 索引不变 ----
    this.painters.set('painting_table_top', (p, rng) => {
      // 木桌面：深色包边 + 木纹，桌上铺着一张画布
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x === 0 || y === 0 || x === 15 || y === 15;
          p.set(x, y, jitter(edge ? 0x6b4a2b : y % 5 === 0 ? 0x9a6f42 : 0xb07f4c, rng, 6));
        }
      }
      rect(p, 3, 3, 10, 8, 0xece6d6);
      rect(p, 3, 10, 10, 1, 0xc9c1ad);
      // 画布上的几笔颜料
      p.set(5, 5, 0xb13e3e);
      p.set(6, 5, 0xb13e3e);
      p.set(6, 6, 0xf2d04b);
      p.set(8, 6, 0x3f7fd9);
      p.set(9, 6, 0x3f7fd9);
      p.set(9, 7, 0x58a33f);
      p.set(11, 5, 0x1b1b1f);
      // 调色盘 + 一支斜放的画笔
      rect(p, 3, 12, 4, 2, 0x8a5a33);
      p.set(4, 12, 0xb13e3e);
      p.set(5, 13, 0x3f7fd9);
      p.set(6, 12, 0xf2d04b);
      for (let k = 0; k < 5; k++) p.set(10 + k, 13 - k, k === 4 ? 0x1b1b1f : 0x8a5a33);
    });
    this.painters.set('painting_table_side', (p, rng) => {
      // 桌腿 + 桌面横梁 + 工具搁板；桌下是压暗的木色
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const leg = x <= 1 || x >= 14;
          const beam = y <= 2;
          const shelf = y === 11 || y === 12;
          let hex = 0x5c4028;
          if (leg) hex = 0x7a5433;
          else if (beam) hex = y === 2 ? 0x6b4a2b : 0xa37548;
          else if (shelf) hex = 0x8a5a33;
          else if ((x + y) % 4 === 0) hex = 0x4f3620;
          p.set(x, y, jitter(hex, rng, 5));
        }
      }
      // 搁板上的颜料罐
      p.set(4, 10, 0xb13e3e);
      p.set(5, 10, 0xb13e3e);
      p.set(7, 10, 0x3f7fd9);
      p.set(8, 10, 0x3f7fd9);
      p.set(10, 10, 0xf2d04b);
      p.set(11, 10, 0xf2d04b);
    });
    this.painters.set('canvas', (p, rng) => {
      p.clear();
      // 木框 + 空白画布（物品图标，四周透明）
      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const frame = x === 2 || y === 2 || x === 13 || y === 13;
          p.set(x, y, jitter(frame ? 0x8a5a33 : 0xefe9da, rng, frame ? 6 : 4));
        }
      }
      // 织纹：让空白画布不是一块死白
      for (let y = 3; y < 13; y++) {
        for (let x = 3; x < 13; x++) if ((x + y) % 4 === 0) p.set(x, y, 0xd8d0bc);
      }
    });
    this.painters.set('painting_item', (p, rng) => {
      p.clear();
      // 带框小风景：画物品的通用图标（真实画面由 HUD 按像素单独绘制）
      for (let y = 1; y < 15; y++) {
        for (let x = 1; x < 15; x++) {
          const frame = x <= 2 || y <= 2 || x >= 13 || y >= 13;
          if (frame) {
            p.set(x, y, jitter(x === 1 || y === 1 || x === 14 || y === 14 ? 0x6b4426 : 0x8a5a33, rng, 5));
            continue;
          }
          const t = (y - 3) / 9;
          const sky = t < 0.5 ? 0x3f7fd9 : 0x9fd0f0;
          p.set(x, y, jitter(y >= 9 ? (y >= 11 ? 0x2f6b4f : 0x58a33f) : sky, rng, 4));
        }
      }
      p.set(10, 5, 0xf2d04b);
      p.set(11, 5, 0xf2d04b);
      p.set(10, 6, 0xf2d04b);
      p.set(11, 6, 0xf2d04b);
    });
    // P6 展示框物品图标：皮革包边 + 空背板（与画物品同风格，中心留白表示可放任意物）
    this.painters.set('item_frame', (p, rng) => {
      p.clear();
      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const border = x === 2 || y === 2 || x === 13 || y === 13;
          let hex = 0xefe6cf;
          if (border) hex = x === 2 || y === 2 ? 0x8a5f38 : 0x5e3f22;
          else if ((x + y) % 4 === 0) hex = 0xd8c9a3;
          p.set(x, y, jitter(hex, rng, border ? 5 : 3));
        }
      }
      // 四角铆钉
      for (const [x, y] of [
        [3, 3],
        [12, 3],
        [3, 12],
        [12, 12],
      ]) {
        p.set(x, y, 0xc9b48a);
      }
    });
    // P6 盔甲架物品图标：石座 + 木架小人（透明底，与展示框同风格）
    this.painters.set('armor_stand', (p) => {
      p.clear();
      const wood = 0xc9a26a;
      const woodDark = 0x8a5f38;
      // 底座
      for (let x = 4; x < 12; x++) {
        p.set(x, 12, 0x8d8d8d);
        p.set(x, 13, 0x6f6f6f);
      }
      // 双腿 + 躯干（整根立柱）
      for (let y = 4; y < 12; y++) {
        p.set(7, y, wood);
        p.set(8, y, wood);
      }
      // 横臂
      for (let x = 3; x < 13; x++) {
        if (x % 2 === 0) p.set(x, 6, woodDark);
      }
      // 头
      for (let y = 2; y < 4; y++) {
        for (let x = 6; x < 10; x++) p.set(x, y, wood);
      }
    });
    // P7-2 潮涌核心：深海底 + 青色宝珠 + 四辐条（方块六面同图）
    this.painters.set('conduit', (p, rng) => {
      const base = 0x1c4f5e;
      const rim = 0x12323d;
      const spoke = 0x2f8f9e;
      const pearl = 0x8ff0dd;
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x <= 1 || y <= 1 || x >= 14 || y >= 14;
          p.set(x, y, jitter(edge ? rim : base, rng, 5));
        }
      }
      // 四向辐条
      for (let i = 2; i <= 13; i++) {
        p.set(i, 7, spoke);
        p.set(i, 8, spoke);
        p.set(7, i, spoke);
        p.set(8, i, spoke);
      }
      // 中心宝珠（半径 3 圆盘 + 高光）
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) {
          const dx = x - 7.5;
          const dy = y - 7.5;
          if (dx * dx + dy * dy > 9.5) continue;
          const hi = dx * dx + dy * dy < 2.5;
          p.set(x, y, jitter(hi ? 0xd8fff2 : pearl, rng, 5));
        }
      }
    });
    // P8-A 信标：玻璃罩壳 + 中央能量柱（深蓝底、青白光芯），六面同图
    this.painters.set('beacon', (p, rng) => {
      const shell = 0x245f7a;
      const shellDark = 0x16394d;
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x <= 1 || y <= 1 || x >= 14 || y >= 14;
          p.set(x, y, jitter(edge ? shellDark : shell, rng, 6));
        }
      }
      // 四向骨架（与潮涌核心同风格的辐条语言）
      const rib = 0x3b8fb0;
      for (let i = 2; i <= 13; i++) {
        p.set(i, 7, rib);
        p.set(i, 8, rib);
        p.set(7, i, rib);
        p.set(8, i, rib);
      }
      // 中心光芯（半径 4 圆盘 + 高亮内核）
      for (let y = 3; y <= 12; y++) {
        for (let x = 3; x <= 12; x++) {
          const dx = x - 7.5;
          const dy = y - 7.5;
          const d2 = dx * dx + dy * dy;
          if (d2 > 16) continue;
          const core = d2 <= 4;
          p.set(x, y, jitter(core ? 0xeafcff : 0x9fe8ff, rng, 6));
        }
      }
    });
    // ---- 基础体验还原工程 第二轮（1.6.10-alpha.2）：箱子 2 张 + 钓鱼竿 1 张，末位追加 ----
    this.painters.set('chest_top', (p, rng) => {
      // 木板底纹 + 深色包边 + 金属角钉
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x <= 1 || y <= 1 || x >= 14 || y >= 14;
          const plank = y % 5 === 0;
          let hex = edge ? 0x4a321c : plank ? 0x6b4a2b : 0xa37548;
          if (!edge && (x + y * 3) % 7 === 0) hex = 0x8a5f38;
          p.set(x, y, jitter(hex, rng, 6));
        }
      }
      for (const [x, y] of [
        [3, 3],
        [12, 3],
        [3, 12],
        [12, 12],
      ]) {
        p.set(x, y, 0xc9b48a);
        p.set(x + 1, y, 0x8a7a58);
      }
    });
    this.painters.set('chest_side', (p, rng) => {
      // 木板箱身 + 中部横向铁箍 + 正面锁扣
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x <= 1 || y <= 1 || x >= 14 || y >= 14;
          const band = y === 6 || y === 7;
          const plank = y % 5 === 0;
          let hex = edge ? 0x4a321c : plank ? 0x6b4a2b : 0xa37548;
          if (band) hex = y === 6 ? 0x9aa0ac : 0x70767f;
          if (!edge && (x + y * 3) % 7 === 0) hex = 0x8a5f38;
          p.set(x, y, jitter(hex, rng, 6));
        }
      }
      rect(p, 7, 6, 2, 4, 0xd8c890);
      p.set(7, 9, 0x8a7a58);
      p.set(8, 9, 0x8a7a58);
      shadeEdges(p, 0.9);
    });
    this.painters.set('fishing_rod', (p, rng) => {
      p.clear();
      // 斜置竹木竿身 + 竿梢下垂的钓线
      for (let k = 0; k < 11; k++) {
        const x = 3 + k;
        const y = 13 - k;
        p.set(x, y, jitter(0x9a6b3a, rng, 8));
        p.set(x, y + 1, jitter(0x6b4520, rng, 6));
      }
      p.set(14, 2, 0xd8d0bc);
      // 钓线：从竿梢垂到水面
      for (let y = 3; y <= 11; y++) p.set(14, y, jitter(0xe6dfc4, rng, 5));
      // 浮漂：红白两节
      p.set(14, 12, 0xd84a3a);
      p.set(14, 13, 0xf0f0f0);
      // 握把
      rect(p, 2, 13, 3, 2, 0x4a321c);
    });
    // ---- 动态海洋与更真实的岛屿：新方块纹理（追加在全部既有 painter 之后，tile 索引只追加） ----
    // 石质底纹（与 builtinPainters 内的 stoneBase 同构，但作用域仅在本构造函数）
    const islandStoneBase: Painter = (p, r) => {
      fillNoise(p, r, 0x7c7f82, 9);
      blob(p, r, 0x6a6d70, 7, 9);
      blob(p, r, 0x8c8f92, 4, 5);
    };
    // 湿沙：比干沙更暗、带水渍斑点
    this.painters.set('wet_sand', (p, rng) => {
      fillNoise(p, rng, 0xb9a878, 8);
      blob(p, rng, 0x9c8c60, 11, 3);
      blob(p, rng, 0x8a7a52, 6, 2);
      for (let i = 0; i < 12; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xd6c89a, rng, 6));
    });
    // 潮池：半透明浅水，横向波纹 + 深色池底
    this.painters.set('tide_pool', (p, rng) => {
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x4a8fb0, rng, 8), 225);
      }
      for (let i = 0; i < 8; i++) {
        const y = 1 + ((rng() * 14) | 0);
        const x0 = (rng() * 8) | 0;
        for (let k = 0; k < 6; k++) p.set(x0 + k, y, jitter(0x7fc4dc, rng, 8), 235);
      }
      blob(p, rng, 0x2f6b86, 6, 4);
    });
    // 藤壶岩：灰岩底 + 一圈圈白色藤壶壳
    this.painters.set('barnacle_rock', (p, rng) => {
      islandStoneBase(p, rng);
      for (let i = 0; i < 12; i++) {
        const x = 1 + ((rng() * 14) | 0);
        const y = 1 + ((rng() * 14) | 0);
        p.set(x, y, jitter(0xe8e4d6, rng, 8));
        p.set(x + 1, y, jitter(0xd0cabc, rng, 8));
        p.set(x, y + 1, jitter(0xc0b8a8, rng, 8));
        p.set(x + 1, y + 1, jitter(0x6a6258, rng, 8));
      }
    });
    // 贻贝床：密集的青黑贝壳，带高光边
    this.painters.set('mussel_bed', (p, rng) => {
      fillNoise(p, rng, 0x4a4d52, 6);
      for (const [cx, cy] of [
        [4, 5],
        [11, 4],
        [7, 10],
        [13, 11],
        [2, 12],
      ] as const) {
        ellipse(p, cx, cy, 2.4, 1.5, 0x2f3540, rng, 7);
        p.set(cx - 1, cy - 1, jitter(0x7a8998, rng, 8));
        p.set(cx, cy - 1, jitter(0x9aa8b4, rng, 8));
      }
    });
    // 玄武岩：深灰细粒 + 柱状节理竖纹
    this.painters.set('basalt', (p, rng) => {
      fillNoise(p, rng, 0x3a3b3e, 8);
      blob(p, rng, 0x2a2b2e, 8, 5);
      for (const x of [2, 6, 10, 14]) {
        for (let y = 0; y < TILE; y++) if (rng() < 0.85) p.set(x, y, jitter(0x4a4b4e, rng, 6));
      }
      for (let i = 0; i < 5; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0x5a5b5e, rng, 6));
    });
    // 浮石：浅灰多孔，密布气孔
    this.painters.set('pumice', (p, rng) => {
      fillNoise(p, rng, 0x8e8d88, 9);
      blob(p, rng, 0xa6a59f, 6, 4);
      for (let i = 0; i < 26; i++) {
        const x = (rng() * TILE) | 0;
        const y = (rng() * TILE) | 0;
        p.set(x, y, jitter(0x4a4944, rng, 10));
        if (rng() < 0.4) p.set(x + 1, y, 0x3a3934);
      }
    });
    // 鸟粪岩：岩面上覆白黄结晶层
    this.painters.set('guano_rock', (p, rng) => {
      islandStoneBase(p, rng);
      blob(p, rng, 0xdcd6b0, 12, 4);
      blob(p, rng, 0xbfc084, 8, 3);
      for (let i = 0; i < 10; i++) p.set((rng() * TILE) | 0, (rng() * TILE) | 0, jitter(0xf2edd0, rng, 8));
    });
    // 珊瑚碎屑：砂岩底 + 粉橙色珊瑚断枝
    this.painters.set('coral_rubble', (p, rng) => {
      fillNoise(p, rng, 0xc9bfa0, 8);
      blob(p, rng, 0xb3a888, 7, 4);
      for (const [cx, cy, hex] of [
        [4, 5, 0xe98a86],
        [11, 8, 0xf0a878],
        [7, 12, 0xd8748a],
        [13, 3, 0xe8a0a0],
      ] as const) {
        ellipse(p, cx, cy, 2, 1.6, hex, rng, 9);
        p.set(cx, cy - 2, jitter(hex, rng, 8));
        p.set(cx + 1, cy - 2, jitter(hex, rng, 8));
      }
    });
    // 灯塔灯：深色铜框 + 中央暖白灯芯
    this.painters.set('lighthouse_lamp', (p, rng) => {
      fillNoise(p, rng, 0x4a4030, 6);
      for (const x of [0, 15]) for (let y = 0; y < TILE; y++) p.set(x, y, jitter(0x6b5840, rng, 6));
      for (const y of [0, 15]) for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x6b5840, rng, 6));
      for (let y = 4; y <= 11; y++) {
        for (let x = 4; x <= 11; x++) p.set(x, y, jitter(y <= 7 ? 0xffeeb0 : 0xf6c860, rng, 10));
      }
      p.set(7, 6, 0xfffbe8);
      p.set(8, 6, 0xfffbe8);
      p.set(7, 7, 0xfffbe8);
      p.set(8, 7, 0xfffbe8);
    });
    // 棕榈叶：十字面，主脉 + 两侧放射小叶
    this.painters.set('palm_frond', (p, rng) => {
      p.clear();
      for (let y = 15; y >= 1; y--) {
        const x = 8 + ((Math.sin(y * 0.35) * 1.2) | 0);
        p.set(x, y, jitter(0x4e8a34, rng, 7));
        if (y % 2 === 0) {
          const w = 2 + ((rng() * 3) | 0);
          for (let k = 1; k <= w; k++) {
            p.set(x - k, y - (k >> 1), jitter(0x6fa844, rng, 8));
            p.set(x + k, y - (k >> 1), jitter(0x6fa844, rng, 8));
          }
        }
      }
      shadeEdges(p, 0.88);
    });
    // 海玻璃：磨砂青绿 + 高光
    this.painters.set('sea_glass', (p, rng) => {
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) p.set(x, y, jitter(0x8fd8c8, rng, 9), 215);
      }
      for (const [x, y] of [
        [5, 4],
        [6, 4],
        [5, 5],
        [4, 6],
      ] as const)
        p.set(x, y, 0xf4fffa, 235);
      blob(p, rng, 0x6ab8b0, 5, 3);
    });
    // 贝壳堆：暖白/米色底 + 数枚扇形贝壳纹（潮间带可采集）
    this.painters.set('seashell', (p, rng) => {
      fillNoise(p, rng, 0xd9c9a8, 7);
      for (const [cx, cy] of [
        [5, 6],
        [11, 9],
        [7, 12],
      ] as const) {
        for (let k = 0; k <= 4; k++) {
          const y = cy - k;
          const half = k >> 1;
          for (let x = cx - half; x <= cx + half; x++) p.set(x, y, jitter(k % 2 ? 0xf6ead6 : 0xe8d6ba, rng, 6));
        }
        p.set(cx, cy - 4, 0xfffaf0);
      }
      shadeEdges(p, 0.9);
    });

    // ---- 附魔台与铁砧（1.6.11-alpha.1 P5-3）：5 张，追加在全部既有纹理之后，tile 索引只追加 ----
    // 附魔台顶面：黑曜石包边 + 红布台面 + 摊开的魔导书
    this.painters.set('enchanting_table_top', (p, rng) => {
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const edge = x <= 1 || y <= 1 || x >= 14 || y >= 14;
          p.set(x, y, jitter(edge ? 0x241a2e : 0x8c2f39, rng, edge ? 8 : 10));
        }
      }
      // 摊开的书：左右两页 + 书脊
      rect(p, 4, 4, 4, 7, 0xf0e6cc);
      rect(p, 9, 4, 4, 7, 0xe8dcbd);
      rect(p, 7, 4, 2, 7, 0xb89b62);
      for (let y = 6; y <= 9; y++) {
        p.set(5, y, 0x8a7a58);
        p.set(6, y, 0x9aa0ac);
        p.set(10, y, 0x8a7a58);
        p.set(11, y, 0x9aa0ac);
      }
      // 四角铆钉
      for (const [x, y] of [
        [2, 2],
        [13, 2],
        [2, 13],
        [13, 13],
      ] as const)
        p.set(x, y, 0x6a5a8a);
    });
    // 附魔台侧面：黑曜石体 + 上部红布垂边 + 青色符文点
    this.painters.set('enchanting_table_side', (p, rng) => {
      fillNoise(p, rng, 0x2c2138, 9);
      blob(p, rng, 0x1e1626, 8, 4);
      rect(p, 0, 0, TILE, 3, 0x8c2f39);
      for (let x = 0; x < TILE; x += 3) p.set(x, 2, 0x5c1f28);
      for (const [x, y] of [
        [3, 8],
        [8, 6],
        [12, 10],
        [5, 12],
      ] as const)
        p.set(x, y, 0x6fd8e0);
      shadeEdges(p, 0.92);
    });
    // 铁砧顶面：亮钢工作台 + 右侧尖角
    this.painters.set('anvil_top', (p, rng) => {
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const horn = x >= 12 && y >= 4 && y <= 11;
          const hex = horn ? 0x9aa2ae : x <= 1 || y <= 1 || x >= 14 || y >= 14 ? 0x565e6a : 0x8b95a2;
          p.set(x, y, jitter(hex, rng, 7));
        }
      }
      rect(p, 2, 2, 12, 12, 0xaab4c0);
      rect(p, 2, 2, 12, 2, 0xc6d0dc);
      shadeEdges(p, 0.9);
    });
    // 铁砧底座：梯形座 + 深色脚
    this.painters.set('anvil_base', (p, rng) => {
      fillNoise(p, rng, 0x6a727e, 8);
      for (let y = 0; y < TILE; y++) {
        const inset = y >= 6 ? (y >= 11 ? 3 : 1) : 0;
        for (let x = inset; x < TILE - inset; x++) p.set(x, y, jitter(0x7d8592, rng, 7));
      }
      rect(p, 0, 14, TILE, 2, 0x4a515c);
      shadeEdges(p, 0.9);
    });
    // 铁砧侧面：经典轮廓（顶板 / 收腰 / 底座）
    this.painters.set('anvil_side', (p, rng) => {
      fillNoise(p, rng, 0x565e6a, 8);
      rect(p, 0, 1, TILE, 4, 0x9aa2ae);
      rect(p, 4, 5, 8, 5, 0x7d8592);
      rect(p, 2, 10, 12, 4, 0x6a727e);
      rect(p, 1, 14, 14, 2, 0x4a515c);
      rect(p, 0, 1, TILE, 1, 0xc6d0dc);
      shadeEdges(p, 0.92);
    });
    // 盾牌（P5-5）：木面 + 铁包边 + 中央铁凸台，末位追加的自绘 tile。
    // 形状取经典 16×16 盾形：上宽下尖；不做复杂建模，手持复用既有物品平面渲染。
    this.painters.set('shield', (p, rng) => {
      p.clear();
      const rows: [number, number, number][] = [
        [0, 5, 10],
        [1, 3, 12],
        [2, 2, 13],
        [3, 2, 13],
        [4, 2, 13],
        [5, 2, 13],
        [6, 2, 13],
        [7, 2, 13],
        [8, 2, 13],
        [9, 2, 13],
        [10, 3, 12],
        [11, 4, 11],
        [12, 5, 10],
        [13, 6, 9],
        [14, 7, 8],
      ];
      for (const [y, x0, x1] of rows) {
        for (let x = x0 + 1; x < x1; x++) {
          // 竖向木板 + 板缝，横向明暗交错出一点手工感
          const seam = x % 4 === 2;
          const base = seam ? 0x6e451f : y % 3 === 1 ? 0x96642f : 0x8a5a2b;
          p.set(x, y, jitter(base, rng, 6));
        }
        // 左右铁包边
        p.set(x0, y, jitter(0xb9c0cc, rng, 8));
        p.set(x1, y, jitter(0x9aa2ae, rng, 8));
      }
      // 顶边与底尖封口
      rect(p, 5, 0, 6, 1, 0xb9c0cc);
      p.set(7, 14, 0x9aa2ae);
      p.set(8, 14, 0xb9c0cc);
      // 中央铁凸台：外圈深色、芯部亮色
      for (let y = 5; y <= 9; y++) {
        const xs = y === 5 || y === 9 ? [7, 8] : [6, 7, 8, 9];
        for (const x of xs) {
          const core = y >= 6 && y <= 8 && (x === 7 || x === 8);
          p.set(x, y, jitter(core ? 0xe6ebf2 : 0x8b939f, rng, 8));
        }
      }
      shadeEdges(p, 0.94);
    });

    // 铁桶三件套（生存模式更新 v1.6.14）：只末位追加，绝不改动既有 tile 顺序。
    // 统一 16×16 梯形铁桶身 + 提手 + 顶口液色（空桶深铁内腔 / 水桶蓝 / 奶桶乳白），手持复用物品平面渲染。
    const paintBucketIcon = (p: Px, rng: () => number, fill: 'empty' | 'water' | 'milk') => {
      p.clear();
      // 提手：对称拱形像素
      const handle: [number, number][] = [
        [4, 4],
        [5, 3],
        [6, 2],
        [7, 2],
        [8, 2],
        [9, 2],
        [10, 3],
        [11, 4],
      ];
      for (const [hx, hy] of handle) p.set(hx, hy, jitter(0xd2dae4, rng, 6));
      // 桶身：y=5 顶口宽 12（x=2..13）向下收窄至 y=14 底宽 8（x=4..11）
      for (let y = 5; y <= 14; y++) {
        const left = y <= 5 ? 2 : y <= 8 ? 3 : 4;
        const right = 15 - left;
        for (let x = left; x <= right; x++) {
          let base = 0x98a2b0;
          if (x === left) base = 0xd0d8e2;
          else if (x === right || x === right - 1) base = 0x68717e;
          else if (y === 5 || y === 14) base = 0x7e8896;
          p.set(x, y, jitter(base, rng, 6));
        }
        // 顶口内侧：空桶画暗铁内腔，水 / 奶画顶口液面色带（y=6..8）
        if (y >= 6 && y <= 8) {
          for (let x = left + 1; x < right; x++) {
            if (fill === 'empty') {
              p.set(x, y, jitter(y === 6 ? 0x4a525d : 0x5c6572, rng, 4));
            } else if (fill === 'water') {
              p.set(x, y, jitter(x <= left + 3 ? 0x5aa4f2 : 0x2c68c8, rng, 6));
            } else {
              p.set(x, y, jitter(x <= left + 3 ? 0xffffff : 0xece8da, rng, 4));
            }
          }
        }
      }
      // 底边铁箍加亮一道
      for (let x = 5; x <= 10; x++) p.set(x, 13, jitter(0xb4beca, rng, 4));
      shadeEdges(p, 0.95);
    };
    this.painters.set('bucket', (p, rng) => paintBucketIcon(p, rng, 'empty'));
    this.painters.set('water_bucket', (p, rng) => paintBucketIcon(p, rng, 'water'));
    this.painters.set('milk_bucket', (p, rng) => paintBucketIcon(p, rng, 'milk'));

    // ---- v1.6.14 生存模式更新：纸 / 书 / 附魔书物品图标，追加在末尾保持既有 tile 索引不变 ----
    // 纸：米白页 + 横向文字行 + 右下角折角
    this.painters.set('paper', (p, rng) => {
      p.clear();
      rect(p, 3, 2, 10, 12, 0xf2ecd8);
      for (let x = 3; x <= 12; x++) {
        p.set(x, 2, jitter(0xd8cfae, rng, 5));
        p.set(x, 13, jitter(0xd8cfae, rng, 5));
      }
      for (const y of [4, 6, 8, 10]) {
        const end = y === 10 ? 10 : 12;
        for (let x = 4; x <= end; x++) p.set(x, y, jitter(0x9a927a, rng, 6));
      }
      // 折角
      p.set(12, 13, 0xcabf9c);
      p.set(11, 13, 0xe4dcc2);
      shadeEdges(p, 0.94);
    });
    // 书：红色硬壳封面 + 米色书页带 + 书脊压条（与书架侧面同色系，便于辨认）
    this.painters.set('book', (p, rng) => {
      p.clear();
      rect(p, 3, 2, 10, 12, 0x8a2f2a);
      // 右侧露出的书页
      rect(p, 11, 3, 2, 10, 0xf2ecd8);
      for (let y = 3; y <= 12; y++) p.set(12, y, jitter(0xded4b4, rng, 4));
      // 左侧书脊
      for (let y = 2; y <= 13; y++) {
        p.set(3, y, jitter(0x5e1e1a, rng, 5));
        p.set(4, y, jitter(0xa8433a, rng, 5));
      }
      // 封面中央浅色饰块
      rect(p, 6, 6, 4, 4, 0xc4a24a);
      p.set(7, 7, jitter(0xe8d482, rng, 4));
      shadeEdges(p, 0.94);
    });
    // 附魔书：紫晶封面 + 四角镶边 + 中央符文亮纹（与同批附魔台主题色一致）
    this.painters.set('enchanted_book', (p, rng) => {
      p.clear();
      rect(p, 3, 2, 10, 12, 0x4a2a72);
      rect(p, 11, 3, 2, 10, 0xefe6ff);
      for (let y = 3; y <= 12; y++) p.set(12, y, jitter(0xcdbbe8, rng, 4));
      for (let y = 2; y <= 13; y++) {
        p.set(3, y, jitter(0x2e1748, rng, 5));
        p.set(4, y, jitter(0x63399a, rng, 5));
      }
      // 四角镶边
      for (const [cx, cy] of [
        [6, 5],
        [10, 5],
        [6, 11],
        [10, 11],
      ] as const) {
        p.set(cx, cy, jitter(0xb98df2, rng, 5));
      }
      // 中央竖排符文亮纹（确定性位置，不依赖随机形状）
      for (const [cx, cy] of [
        [8, 4],
        [8, 6],
        [7, 8],
        [9, 8],
        [8, 10],
        [8, 12],
      ] as const) {
        p.set(cx, cy, jitter(0xdcc8ff, rng, 5));
      }
      shadeEdges(p, 0.94);
    });

    let i = 0;
    for (const name of this.painters.keys()) this.indices.set(name, i++);

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    this.paintAll();
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
  }

  private paintAll() {
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.size, this.size);
    // 先清缓存再重画：paintOne 会把每张 tile 的平均色重新填回来
    this.tileCache.clear();
    this.avgCache.clear();
    for (const name of this.painters.keys()) this.paintOne(name);
  }

  /**
   * 只重绘一张 tile。`registerTile` 以前每注册一张就 `paintAll()` 全量重绘 256 格，
   * 插件启动时 22 张纹理会触发 22 次全图集上传（评估报告 P2「图集全量重绘」）。
   * 现在单张注册只画单格，只有 resetTiles / 构造时才全量。
   */
  private paintOne(name: string) {
    const idx = this.indices.get(name);
    const painter = this.painters.get(name);
    if (idx === undefined || !painter) return;
    const ctx = this.canvas.getContext('2d')!;
    const p = new Px();
    painter(p, mulberry32(hashStr(name)));
    const img = new ImageData(p.data, TILE, TILE);
    ctx.putImageData(img, (idx % this.grid) * TILE, ((idx / this.grid) | 0) * TILE);
    this.tileCache.delete(name);
    // 像素就在手上，顺手把平均色算掉，后续 avgColor 不再回读主画布
    this.avgCache.set(name, averageColor(p.data));
  }

  /**
   * 扩展点：注册自定义纹理并重绘图集。
   *
   * 两种入参：
   * - 函数：逐像素 painter（内置方块与老插件用）；
   * - 对象：`TileSpec` 参数化描述（mod 数据包用），先整份校验再包成 painter，
   *   校验不过**抛错且不占格位**（格位在 `indices` 里，注册失败不会推进）。
   *
   * 名字支持命名空间（`my_mod:ruby_block`），规则与方块注册表一致。
   */
  registerTile(name: string, painterOrSpec: TilePainter | TileSpec) {
    const painter = typeof painterOrSpec === 'function' ? painterOrSpec : specToPainter(name, painterOrSpec);
    if (!this.painters.has(name)) {
      if (this.indices.size >= this.grid * this.grid) {
        throw new Error(`纹理图集已满（${this.grid * this.grid} 格），无法注册 ${name}`);
      }
      this.indices.set(name, this.indices.size);
    }
    this.painters.set(name, (p, rng) => painter((x, y, hex, a) => p.set(x, y, hex, a), rng));
    this.paintOne(name);
    this.texture.needsUpdate = true;
  }

  /** 已占用的图集格数（内置 + 插件 + 运行时注册的 mod tile） */
  get tileCount(): number {
    return this.indices.size;
  }

  /** 剩余格数（容量守卫用：`tileCount + freeTiles === ATLAS_CAPACITY`） */
  get freeTiles(): number {
    return GRID * GRID - this.indices.size;
  }

  hasTile(name: string) {
    return this.painters.has(name);
  }

  /** 带像素内缩的 UV，防止图集渗色（内缩量按 GRID 换算，像素值恒定） */
  uv(name: string): [number, number, number, number] {
    const idx = this.indices.get(name) ?? 0;
    const u0 = (idx % this.grid) / this.grid + this.inset;
    const v0 = 1 - (((idx / this.grid) | 0) + 1) / this.grid + this.inset;
    return [u0, v0, u0 + this.tileUvSize[0], v0 + this.tileUvSize[1]];
  }

  tileNames(): string[] {
    return [...this.painters.keys()];
  }

  tileImageData(name: string): ImageData | null {
    const idx = this.indices.get(name);
    if (idx === undefined) return null;
    const ctx = this.canvas.getContext('2d')!;
    return ctx.getImageData((idx % this.grid) * TILE, ((idx / this.grid) | 0) * TILE, TILE, TILE);
  }

  applyTileImages(images: ReadonlyMap<string, ImageData>): number {
    const ctx = this.canvas.getContext('2d')!;
    let applied = 0;
    for (const [name, image] of images) {
      const idx = this.indices.get(name);
      if (idx === undefined || image.width !== TILE || image.height !== TILE) continue;
      ctx.putImageData(image, (idx % this.grid) * TILE, ((idx / this.grid) | 0) * TILE);
      applied++;
    }
    if (applied > 0) {
      this.tileCache.clear();
      this.avgCache.clear();
      // 换过像素的 tile 平均色按新数据重算，别让调用方再回读主画布
      for (const [name, image] of images) {
        if (this.indices.get(name) === undefined || image.width !== TILE || image.height !== TILE) continue;
        this.avgCache.set(name, averageColor(image.data));
      }
      this.texture.needsUpdate = true;
    }
    return applied;
  }

  resetTiles(): void {
    this.paintAll();
    this.texture.needsUpdate = true;
  }

  tileCanvas(name: string): HTMLCanvasElement {
    let c = this.tileCache.get(name);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = TILE;
    c.height = TILE;
    const ctx = c.getContext('2d')!;
    const idx = this.indices.get(name) ?? 0;
    ctx.drawImage(this.canvas, (idx % this.grid) * TILE, ((idx / this.grid) | 0) * TILE, TILE, TILE, 0, 0, TILE, TILE);
    this.tileCache.set(name, c);
    return c;
  }

  dataURL(name: string, scale = 4): string {
    const c = document.createElement('canvas');
    c.width = TILE * scale;
    c.height = TILE * scale;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.tileCanvas(name), 0, 0, c.width, c.height);
    return c.toDataURL();
  }

  avgColor(name: string): [number, number, number] {
    let v = this.avgCache.get(name);
    if (v) return v;
    // 正常路径已在 paintOne / applyTileImages 里预算好；只有「注册了但还没重绘」
    // 才会落到这里。直接按格位读主画布，不再经 tileCanvas() 新建小 canvas 再
    // drawImage 搬一次（那一步是软件渲染下的同步读回热点）。
    const idx = this.indices.get(name) ?? 0;
    const ctx = this.canvas.getContext('2d')!;
    const d = ctx.getImageData((idx % this.grid) * TILE, ((idx / this.grid) | 0) * TILE, TILE, TILE).data;
    v = averageColor(d);
    this.avgCache.set(name, v);
    return v;
  }

  /** 等距方块图标（物品栏 / 方块库） */
  icon(def: BlockDefinition, size = 48): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    if (def.shape === 'cross') {
      ctx.drawImage(this.tileCanvas(def.tiles.side), size * 0.1, size * 0.1, size * 0.8, size * 0.8);
      return c;
    }
    const top = this.tileCanvas(def.tiles.top);
    const side = this.tileCanvas(def.tiles.side);
    const u = size / 4.6;
    const cx = size / 2;
    const y0 = size * 0.06;
    if (def.shape === 'slab') {
      // 半高盒：顶面 + 两侧，高度为整盒一半
      drawIsoBox(ctx, top, side, 1, 1, 0.5, cx, y0, u);
    } else if (def.shape === 'candle') {
      // 细柱：窄盒，略微下移让整体居中
      drawIsoBox(ctx, top, side, 0.375, 0.375, 0.5, cx, y0 + u * 0.5, u);
    } else if (def.shape === 'layer') {
      // 薄雪层（P5-13）：高度随层级放大，图标按地平线对齐（8 层 = 满格）。
      const lh = Math.min((def.layerLevel ?? 1) * 0.125, 1);
      drawIsoBox(ctx, top, side, 1, 1, lh, cx, y0 + u * (1 - lh), u);
    } else {
      drawIsoBox(ctx, top, side, 1, 1, 1, cx, y0, u);
    }
    return c;
  }

  /** 扁平物品图标（物品栏 / 快捷栏） */
  itemIcon(tile: string, size = 48): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.tileCanvas(tile), size * 0.06, size * 0.06, size * 0.88, size * 0.88);
    return c;
  }

  /** 手持物品的扁平几何体（前后双面片，避免背面不可见） */
  makeItemGeometry(tile: string): THREE.BufferGeometry {
    const [u0, v0, u1, v1] = this.uv(tile);
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const hw = 0.33;
    const zz = 0.02;
    for (const [z, dir] of [
      [zz, 1],
      [-zz, -1],
    ] as const) {
      const base = pos.length / 3;
      const quad = [
        [-hw, -hw, u0, v0],
        [hw, -hw, u1, v0],
        [hw, hw, u1, v1],
        [-hw, hw, u0, v1],
      ];
      for (const [x, y, u, v] of quad) {
        pos.push(x, y, z);
        nor.push(0, 0, dir);
        uv.push(u, v);
        col.push(1, 1, 1);
      }
      if (dir === 1) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    return g;
  }

  /** 单个方块的小几何体（手持物品 / TNT 实体用） */
  makeBlockGeometry(def: BlockDefinition): THREE.BufferGeometry {
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    if (def.shape === 'cross') {
      const [u0, v0, u1, v1] = this.uv(def.tiles.side);
      // 与放置后的十字面几何保持一致：手持矮花不会突然变成整格高
      const ch = Math.max(0.1, Math.min(1, def.crossHeight ?? 1));
      const quads = [
        [
          [0.15, 0, 0.15],
          [0.85, 0, 0.85],
          [0.85, ch, 0.85],
          [0.15, ch, 0.15],
        ],
        [
          [0.85, 0, 0.15],
          [0.15, 0, 0.85],
          [0.15, ch, 0.85],
          [0.85, ch, 0.15],
        ],
      ];
      for (const q of quads) {
        for (const dir of [1, -1]) {
          const base = pos.length / 3;
          const order = dir === 1 ? [0, 1, 2, 3] : [3, 2, 1, 0];
          const uvs = [
            [u0, v0],
            [u1, v0],
            [u1, v1],
            [u0, v1],
          ];
          order.forEach((k, i) => {
            pos.push(...q[k]);
            nor.push(0, 1, 0);
            uv.push(...uvs[i]);
            col.push(1, 1, 1);
          });
          idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    } else if (def.shape === 'slab' || def.shape === 'candle' || def.shape === 'layer') {
      // 子盒几何：按 bounds 缩放六个面，再整体居中（与 cube 的手持朝向一致）
      const b =
        def.shape === 'slab'
          ? [0, 0, 0, 1, 0.5, 1]
          : def.shape === 'layer'
            ? [0, 0, 0, 1, Math.min((def.layerLevel ?? 1) * 0.125, 1), 1]
            : [0.3125, 0, 0.3125, 0.6875, 0.5, 0.6875];
      const ctr = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
      for (const face of FACES) {
        const tileName = face.axis === 1 ? (face.sign > 0 ? def.tiles.top : def.tiles.bottom) : def.tiles.side;
        const [u0, v0, u1, v1] = this.uv(tileName);
        const base = pos.length / 3;
        for (const [x, y, z, u, v] of face.corners) {
          pos.push(
            b[0] + (b[3] - b[0]) * x - ctr[0],
            b[1] + (b[4] - b[1]) * y - ctr[1],
            b[2] + (b[5] - b[2]) * z - ctr[2],
          );
          nor.push(...face.normal);
          uv.push(u0 + (u1 - u0) * u, v0 + (v1 - v0) * v);
          col.push(face.shade, face.shade, face.shade);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    } else {
      for (const face of FACES) {
        const tileName = face.axis === 1 ? (face.sign > 0 ? def.tiles.top : def.tiles.bottom) : def.tiles.side;
        const [u0, v0, u1, v1] = this.uv(tileName);
        const base = pos.length / 3;
        for (const [x, y, z, u, v] of face.corners) {
          pos.push(x - 0.5, y - 0.5, z - 0.5);
          nor.push(...face.normal);
          uv.push(u0 + (u1 - u0) * u, v0 + (v1 - v0) * v);
          col.push(face.shade, face.shade, face.shade);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    return g;
  }
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** `<modid>:<name>` 两段字符白名单，与 `src/world/blocks.ts` 的 mod 方块名规则保持一致。 */
const TILE_NAME_SEGMENT_RE = /^[a-z0-9_.-]+$/i;

/**
 * 校验 tile 名：裸名（内置风格）直接放行；含 `:` 时按 mod 命名空间规则校验
 * （冒号恰好一个、两段非空、字符白名单）。名字本身就是图集里的唯一键。
 */
function assertTileName(name: string): void {
  if (!name.includes(':')) {
    if (!name) throw new Error('非法的纹理名：不能为空');
    return;
  }
  const parts = name.split(':');
  if (parts.length !== 2) throw new Error(`非法的纹理名: ${name}（格式 <modid>:<name>，冒号只能出现一次）`);
  const [modId, local] = parts;
  if (!modId) throw new Error(`非法的纹理名: ${name}（modid 段不能为空）`);
  if (!local) throw new Error(`非法的纹理名: ${name}（name 段不能为空）`);
  if (!TILE_NAME_SEGMENT_RE.test(modId)) throw new Error(`非法的纹理名: ${name}（modid 段含非法字符）`);
  if (!TILE_NAME_SEGMENT_RE.test(local)) throw new Error(`非法的纹理名: ${name}（name 段含非法字符）`);
}

/**
 * `TileSpec` → painter：先整份校验（报出全部错误项），再交给通用 painter。
 * 校验放在这里而不是绘制里，是为了让 `registerTile` 在**占格之前**失败。
 */
function specToPainter(name: string, spec: TileSpec): TilePainter {
  assertTileName(name);
  const errors = validateTileSpec(spec);
  if (errors.length > 0) {
    throw new Error(`非法的纹理 spec「${name}」（${errors.length} 项）：\n  - ${errors.join('\n  - ')}`);
  }
  const paint = paintFromSpec(spec);
  // 通用 painter 只认 `PixelSink.set`；对外签名是裸函数，这里做一层适配
  return (setPixel, rng) => paint({ set: (x, y, hex, a) => setPixel(x, y, hex, a) }, rng);
}
