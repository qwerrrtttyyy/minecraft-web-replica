/**
 * 参数化纹理 DSL：mod 用**声明式数据**描述 16×16 像素纹理，引擎内置通用 painter
 * 按参数逐像素绘制。
 *
 * 为什么不是 painter 函数、也不是 PNG：
 * - mod 是数据包（作者只写数据，不写代码），函数没法进 manifest；
 * - PNG 在 `file://` 下要处理图片加载，还要把任意尺寸归一化到 16×16。
 *
 * 本文件是**纯逻辑**：不 import three、不碰 DOM、不读图集状态。
 * 因此既能被图集（registerTile）调用，也能给 P2 的 manifest 静态校验复用。
 */

import { mulberry32 } from '../core/types';

/** 纹理边长（像素）。图集与 DSL 共用 16×16 约定，超出不画。 */
export const TILE_SPEC_SIZE = 16;

/** 叠加在底色之上的图案层，按数组顺序绘制（后面的盖住前面的）。 */
export type TilePattern =
  | { type: 'ore'; color: string; density: number; seed?: number }
  | { type: 'speckle'; color: string; density: number; seed?: number }
  | { type: 'border'; color: string; width: number }
  | { type: 'stripes'; color: string; horizontal?: boolean; width?: number }
  | { type: 'gradient'; from: string; to: string; vertical?: boolean }
  | { type: 'brick'; color: string; mortar: string; rows?: number }
  | { type: 'checker'; color: string; size?: number };

/** mod 声明的一张方块纹理。 */
export interface TileSpec {
  /** 底色，`#rrggbb` */
  base: string;
  /** 0..1，底色的明暗抖动强度（0 = 纯色） */
  noise?: number;
  /** 叠加的图案层，按顺序绘制 */
  patterns?: TilePattern[];
}

/** 绘制落点：图集传 `Px`，测试可传收集器。 */
export interface PixelSink {
  set(x: number, y: number, hex: number, alpha?: number): void;
}

/** 通用 painter 的签名，与 `atlas.ts` 的 `Painter` 结构一致。 */
export type SpecPainter = (sink: PixelSink, rng?: () => number) => void;

const TILE = TILE_SPEC_SIZE;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const KNOWN_TYPES = ['ore', 'speckle', 'border', 'stripes', 'gradient', 'brick', 'checker'] as const;

/** `#rrggbb` → 0xrrggbb。非法输入返回 0（校验由 validateTileSpec 负责）。 */
export function parseHexColor(hex: string): number {
  if (typeof hex !== 'string' || !HEX_RE.test(hex)) return 0;
  return Number.parseInt(hex.slice(1), 16);
}

/**
 * 校验 spec，返回**全部**错误（空数组 = 合法）。
 *
 * 纯函数：只读入参，不依赖图集 / DOM，可在 manifest 静态校验阶段直接调用。
 * 错误串格式 `<路径>: <原因>`，路径用 `patterns[1].density` 这种点号索引，
 * 方便 mod 作者定位。
 */
export function validateTileSpec(spec: unknown): string[] {
  const errors: string[] = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return ['spec: 必须是对象'];
  }
  const s = spec as Partial<TileSpec>;

  if (!('base' in s)) errors.push('base: 缺少必填字段（底色 #rrggbb）');
  else checkColor(errors, 'base', s.base);

  if ('noise' in s && s.noise !== undefined) checkUnit(errors, 'noise', s.noise);

  if ('patterns' in s && s.patterns !== undefined) {
    if (!Array.isArray(s.patterns)) errors.push('patterns: 必须是数组');
    else {
      for (let i = 0; i < s.patterns.length; i++) validatePattern(errors, `patterns[${i}]`, s.patterns[i]);
    }
  }

  return errors;
}

function validatePattern(errors: string[], path: string, pattern: unknown): void {
  if (!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) {
    errors.push(`${path}: 必须是对象`);
    return;
  }
  const p = pattern as Record<string, unknown>;
  const type = p.type;
  if (typeof type !== 'string') {
    errors.push(`${path}.type: 缺少必填字段（支持 ${KNOWN_TYPES.join(' / ')}）`);
    return;
  }
  if (!(KNOWN_TYPES as readonly string[]).includes(type)) {
    errors.push(`${path}.type: 未知图案类型 "${type}"（支持 ${KNOWN_TYPES.join(' / ')}）`);
    return;
  }

  switch (type) {
    case 'ore':
    case 'speckle':
      checkColor(errors, `${path}.color`, p.color);
      checkUnit(errors, `${path}.density`, p.density);
      if ('seed' in p && p.seed !== undefined) checkSeed(errors, `${path}.seed`, p.seed);
      break;
    case 'border':
      checkColor(errors, `${path}.color`, p.color);
      checkPositiveInt(errors, `${path}.width`, p.width);
      break;
    case 'stripes':
      checkColor(errors, `${path}.color`, p.color);
      if ('width' in p && p.width !== undefined) checkPositiveInt(errors, `${path}.width`, p.width);
      if ('horizontal' in p && p.horizontal !== undefined && typeof p.horizontal !== 'boolean') {
        errors.push(`${path}.horizontal: 必须是布尔值`);
      }
      break;
    case 'gradient':
      checkColor(errors, `${path}.from`, p.from);
      checkColor(errors, `${path}.to`, p.to);
      if ('vertical' in p && p.vertical !== undefined && typeof p.vertical !== 'boolean') {
        errors.push(`${path}.vertical: 必须是布尔值`);
      }
      break;
    case 'brick':
      checkColor(errors, `${path}.color`, p.color);
      checkColor(errors, `${path}.mortar`, p.mortar);
      if ('rows' in p && p.rows !== undefined) checkPositiveInt(errors, `${path}.rows`, p.rows);
      break;
    case 'checker':
      checkColor(errors, `${path}.color`, p.color);
      if ('size' in p && p.size !== undefined) checkPositiveInt(errors, `${path}.size`, p.size);
      break;
  }
}

function checkColor(errors: string[], path: string, value: unknown): void {
  if (value === undefined) {
    errors.push(`${path}: 缺少必填字段（颜色 #rrggbb）`);
    return;
  }
  if (typeof value !== 'string') {
    errors.push(`${path}: 必须是 #rrggbb 字符串`);
    return;
  }
  if (!HEX_RE.test(value)) errors.push(`${path}: 颜色格式必须是 #rrggbb，实际 "${value}"`);
}

function checkUnit(errors: string[], path: string, value: unknown): void {
  if (value === undefined) {
    errors.push(`${path}: 缺少必填字段（0..1 的数值）`);
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`${path}: 必须是数值`);
    return;
  }
  if (value < 0 || value > 1) errors.push(`${path}: 必须在 0..1 之间，实际 ${value}`);
}

function checkPositiveInt(errors: string[], path: string, value: unknown): void {
  if (value === undefined) {
    errors.push(`${path}: 缺少必填字段（正整数）`);
    return;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    errors.push(`${path}: 必须是正整数，实际 ${String(value)}`);
  }
}

function checkSeed(errors: string[], path: string, value: unknown): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) errors.push(`${path}: 必须是数值`);
}

/**
 * spec → 通用 painter。
 *
 * **确定性**：种子由 spec 内容派生（`canonicalJson` 的 FNV-1a 哈希），
 * 每次调用都新建 mulberry32，因此同一 spec 无论画多少次、按什么顺序画、
 * 叫什么名字，输出逐像素一致；与图集传入的 `rng`（按 tile 名播种）无关。
 */
export function paintFromSpec(spec: TileSpec): SpecPainter {
  const seed = specSeed(spec);
  const patterns = Array.isArray(spec.patterns) ? spec.patterns : [];
  const baseHex = parseHexColor(spec.base);
  const amp = Math.round(clamp01(spec.noise ?? 0) * 48);

  return (sink) => {
    const baseRng = mulberry32(seed);
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) sink.set(x, y, jitter(baseHex, baseRng, amp));
    }
    patterns.forEach((pattern, i) => {
      // 每层独立播种：某一层增删不影响其它层的纹理
      const layerSeed = seed ^ fnv1a(`#${i}:${pattern.type}`) ^ patternSeed(pattern);
      paintPattern(sink, pattern, mulberry32(layerSeed));
    });
  };
}

/** 由 spec 内容派生的稳定种子（不依赖 `Math.random` / 调用顺序）。 */
export function specSeed(spec: TileSpec): number {
  return fnv1a(canonicalJson(spec));
}

function paintPattern(sink: PixelSink, pattern: TilePattern, rng: () => number): void {
  const put = (x: number, y: number, hex: number) => {
    // 16×16 硬约束：越界直接丢弃，不依赖 sink 自己裁剪
    if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
    sink.set(x, y, hex);
  };

  switch (pattern.type) {
    case 'ore': {
      // 不规则团块：随机游走 + 偶尔加宽，像矿石露头而不是均匀撒点
      const color = parseHexColor(pattern.color);
      const clusters = 1 + Math.round(clamp01(pattern.density) * 6);
      for (let c = 0; c < clusters; c++) {
        let x = 1 + ((rng() * (TILE - 2)) | 0);
        let y = 1 + ((rng() * (TILE - 2)) | 0);
        const steps = 3 + ((rng() * 4) | 0);
        for (let k = 0; k < steps; k++) {
          put(x, y, k === 0 ? color : jitter(color, rng, 10));
          if (rng() < 0.35) put(x + 1, y, jitter(color, rng, 10));
          x += ((rng() * 3) | 0) - 1;
          y += ((rng() * 3) | 0) - 1;
          if (x < 0 || y < 0 || x >= TILE || y >= TILE) break;
        }
      }
      break;
    }
    case 'speckle': {
      // 细碎杂点：单像素、均匀分布，密度 1 时约 3/8 覆盖率
      const color = parseHexColor(pattern.color);
      const dots = Math.round(clamp01(pattern.density) * 96);
      for (let i = 0; i < dots; i++) put((rng() * TILE) | 0, (rng() * TILE) | 0, color);
      break;
    }
    case 'border': {
      const color = parseHexColor(pattern.color);
      const w = Math.max(1, Math.round(pattern.width));
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          if (x < w || y < w || x >= TILE - w || y >= TILE - w) put(x, y, color);
        }
      }
      break;
    }
    case 'stripes': {
      const color = parseHexColor(pattern.color);
      const w = Math.max(1, Math.round(pattern.width ?? 2));
      const horizontal = pattern.horizontal !== false;
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const t = horizontal ? y : x;
          if (Math.floor(t / w) % 2 === 0) put(x, y, color);
        }
      }
      break;
    }
    case 'gradient': {
      const from = parseHexColor(pattern.from);
      const to = parseHexColor(pattern.to);
      const vertical = pattern.vertical !== false;
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          const t = (vertical ? y : x) / (TILE - 1);
          put(x, y, mixColor(from, to, t));
        }
      }
      break;
    }
    case 'brick': {
      // 错缝砖：每行高 bh，竖向砖缝按行偏移半块宽
      const color = parseHexColor(pattern.color);
      const mortar = parseHexColor(pattern.mortar);
      const rows = Math.max(1, Math.round(pattern.rows ?? 4));
      const bh = Math.max(2, Math.floor(TILE / rows));
      const bw = 8;
      for (let y = 0; y < TILE; y++) {
        const row = Math.floor(y / bh);
        const offset = (row % 2) * (bw >> 1);
        for (let x = 0; x < TILE; x++) {
          const horizontalJoint = y % bh === 0;
          const verticalJoint = (x + offset) % bw === 0;
          put(x, y, horizontalJoint || verticalJoint ? mortar : color);
        }
      }
      break;
    }
    case 'checker': {
      const color = parseHexColor(pattern.color);
      const size = Math.max(1, Math.round(pattern.size ?? 4));
      for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
          if ((Math.floor(x / size) + Math.floor(y / size)) % 2 === 0) put(x, y, color);
        }
      }
      break;
    }
  }
}

function patternSeed(pattern: TilePattern): number {
  const seed = (pattern as { seed?: number }).seed;
  return typeof seed === 'number' && Number.isFinite(seed) ? Math.round(seed) >>> 0 : 0;
}

const clamp01 = (v: number) => Math.max(0, Math.min(v, 1));

const jitter = (hex: number, rng: () => number, v: number) => {
  if (v <= 0) return hex;
  const d = ((rng() * 2 - 1) * v) | 0;
  const r = Math.max(0, Math.min(255, ((hex >> 16) & 255) + d));
  const g = Math.max(0, Math.min(255, ((hex >> 8) & 255) + d));
  const b = Math.max(0, Math.min(255, (hex & 255) + d));
  return (r << 16) | (g << 8) | b;
};

const mixColor = (from: number, to: number, t: number) => {
  const ch = (shift: number) => {
    const a = (from >> shift) & 255;
    const b = (to >> shift) & 255;
    return Math.round(a + (b - a) * t) << shift;
  };
  return ch(16) | ch(8) | ch(0);
};

/** 稳定哈希（FNV-1a 32 位），与 `atlas.ts` 的 hashStr 同算法但各自独立。 */
function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 键序归一化的 JSON：保证同内容 spec 得到同一串（对象字面量顺序不影响种子）。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
