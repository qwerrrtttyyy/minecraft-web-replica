/**
 * 高度场光线追踪太阳阴影回归（1.6.10「光影重塑」收尾）。
 *
 * 覆盖：列顶面扫描（空 section 跳过 / 遮挡判定）、高度场填图（居中 / 裁剪 / 跨区块接缝）、
 * 阴影几何（墙后成影 / 墙上不阴影 / 场外无遮挡）、昼夜与太阳高度门控、填图 CPU 成本守卫。
 *
 * 这里的断言与 src/world/sunShadows.ts 的纯函数一一对应，GLSL 侧只镜像同一套公式
 * （常量由 TS 注入 shader，避免两处各写一份数值）。
 */

import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, WORLD_HEIGHT } from '../src/core/types';
import {
  columnTop,
  SHADOW_MARCH_STEPS,
  SHADOW_NO_DATA,
  SHADOW_SOFTNESS,
  SHADOW_TEXELS,
  type ShadowColumnSource,
  SunShadowField,
  smoothstep,
  sunShadowOccupancy,
  sunShadowStrength,
} from '../src/world/sunShadows';

interface FakeChunk extends ShadowColumnSource {
  set(lx: number, y: number, lz: number, id: number): void;
}

/** 假区块：16×256×16 的 id 缓冲 + 与 Chunk 同语义的 section 空判定 */
function makeChunk(): FakeChunk {
  const data = new Uint16Array(CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT);
  const counts = new Uint16Array(WORLD_HEIGHT / 16);
  return {
    data,
    isSectionEmpty: (sy: number) => counts[sy] === 0,
    set(lx: number, y: number, lz: number, id: number) {
      const i = (y * CHUNK_SIZE + lz) * CHUNK_SIZE + lx;
      const prev = data[i];
      if (prev === 0 && id !== 0) counts[y >> 4]++;
      else if (prev !== 0 && id === 0) counts[y >> 4]--;
      data[i] = id;
    },
  };
}

/** 地面 id=1，水域 id=2（由遮挡判定排除） */
const anySolid = (id: number) => id !== 0;
const noWater = (id: number) => id !== 0 && id !== 2;

const normalize = (x: number, y: number, z: number) => {
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
};

describe('columnTop', () => {
  it('整列空气返回 0（= 无数据 / 无遮挡）', () => {
    const c = makeChunk();
    expect(columnTop(c, 3, 7, anySolid)).toBe(SHADOW_NO_DATA);
  });

  it('返回最高方块 y + 1（顶面所在的世界 y）', () => {
    const c = makeChunk();
    c.set(3, 40, 7, 1);
    expect(columnTop(c, 3, 7, anySolid)).toBe(41);
  });

  it('只看本列，不受邻列影响', () => {
    const c = makeChunk();
    c.set(0, 60, 0, 1);
    expect(columnTop(c, 1, 0, anySolid)).toBe(0);
    expect(columnTop(c, 0, 0, anySolid)).toBe(61);
  });

  it('空 section 被跳过，不影响结果（含只在高处有一块的情形）', () => {
    const c = makeChunk();
    c.set(5, 200, 5, 1);
    c.set(5, 5, 5, 1);
    expect(columnTop(c, 5, 5, anySolid)).toBe(201);
  });

  it('遮挡判定排除液体与植物：只有水的一列不投影', () => {
    const c = makeChunk();
    c.set(2, 20, 2, 1);
    c.set(2, 30, 2, 2);
    expect(columnTop(c, 2, 2, anySolid)).toBe(31);
    expect(columnTop(c, 2, 2, noWater)).toBe(21);
  });

  it('世界顶层方块夹到 8 位上限以内', () => {
    const c = makeChunk();
    c.set(0, WORLD_HEIGHT - 1, 0, 1);
    const field = new SunShadowField();
    field.begin(0, 0);
    field.fillChunk(c, field.origin.x, field.origin.z, anySolid);
    expect(field.heightAt(0, 0)).toBe(255);
  });
});

describe('SunShadowField', () => {
  it('以玩家为中心：原点 = floor(中心) - 半跨度', () => {
    const field = new SunShadowField();
    field.begin(100.5, -40.2);
    expect(field.origin.x).toBe(100 - SHADOW_TEXELS / 2);
    expect(field.origin.z).toBe(-41 - SHADOW_TEXELS / 2);
    expect(field.uniforms.uShadowOrigin.value.x).toBe(field.origin.x);
    expect(field.uniforms.uShadowSpan.value).toBe(SHADOW_TEXELS);
  });

  it('重建前清空：上一帧的旧高度不会残留', () => {
    const c = makeChunk();
    c.set(0, 50, 0, 1);
    const field = new SunShadowField();
    field.begin(0.5, 0.5);
    field.fillChunk(c, field.origin.x, field.origin.z, anySolid);
    expect(field.heightAt(0, 0)).toBe(51);
    field.begin(0.5, 0.5);
    expect(field.heightAt(0, 0)).toBe(SHADOW_NO_DATA);
  });

  it('跨区块接缝连续：相邻两块各写各的列，交接处不错位', () => {
    const left = makeChunk();
    const right = makeChunk();
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      left.set(CHUNK_SIZE - 1, 30, lz, 1); // 左块最右列（x = ox+15）
      right.set(0, 40, lz, 1); // 右块最左列（x = ox+16）
    }
    const field = new SunShadowField();
    field.begin(0.5, 0.5);
    const ox = field.origin.x;
    field.fillChunk(left, ox, field.origin.z, anySolid);
    field.fillChunk(right, ox + CHUNK_SIZE, field.origin.z, anySolid);
    expect(field.heightAt(CHUNK_SIZE - 1, 0)).toBe(31);
    expect(field.heightAt(CHUNK_SIZE, 0)).toBe(41);
  });

  it('完全在场外的区块写入 0 列，越界区块被裁剪', () => {
    const c = makeChunk();
    c.set(1, 20, 0, 1);
    const field = new SunShadowField();
    field.begin(0.5, 0.5);
    expect(field.fillChunk(c, field.origin.x - 64, field.origin.z, anySolid)).toBe(0);
    // 只露出 1 列 x：lx = 1..15 → 15 × 16 = 240 列被裁剪后写入
    expect(field.fillChunk(c, field.origin.x - 1, field.origin.z, anySolid)).toBe(15 * CHUNK_SIZE);
    expect(field.heightAt(0, 0)).toBe(21);
  });

  it('填图成本守卫：9×9 区块（两万列级）min-of-5 < 50ms', () => {
    const chunks: FakeChunk[] = [];
    for (let i = 0; i < 81; i++) {
      const c = makeChunk();
      for (let lz = 0; lz < CHUNK_SIZE; lz++) {
        for (let lx = 0; lx < CHUNK_SIZE; lx++) c.set(lx, 40 + ((lx + lz) % 7), lz, 1);
      }
      chunks.push(c);
    }
    const field = new SunShadowField();
    const build = () => {
      field.begin(0.5, 0.5);
      for (let i = 0; i < chunks.length; i++) {
        field.fillChunk(
          chunks[i],
          field.origin.x + (i % 9) * CHUNK_SIZE,
          field.origin.z + Math.floor(i / 9) * CHUNK_SIZE,
          anySolid,
        );
      }
      field.end();
    };
    // TST-007：预热 + min-of-5 + 实测 10 倍以上阈值 + 环境变量覆盖；只防数量级退化
    // 本机实测约 1~3ms，默认阈值 50ms ≈ 实测的 10 倍以上；慢设备可调 MC_SUN_SHADOW_LIMIT_MS
    const LIMIT_MS = Number(process.env.MC_SUN_SHADOW_LIMIT_MS ?? 50);
    build();
    let best = Infinity;
    for (let round = 0; round < 5; round++) {
      const t0 = performance.now();
      build();
      best = Math.min(best, performance.now() - t0);
    }
    expect(
      best,
      `9×9 区块填图 min-of-5=${best.toFixed(2)}ms 超过 ${LIMIT_MS}ms（只防数量级退化，MC_SUN_SHADOW_LIMIT_MS 可覆盖）`,
    ).toBeLessThan(LIMIT_MS);
  });
});

describe('sunShadowOccupancy', () => {
  /** 半高墙：x ≤ 0 的列高 20，其余地面高 1 */
  const wall = (x: number) => (x <= 0 ? 20 : 1);
  /** 太阳在 +x 斜上方：光从右侧来，影子落在墙的左侧 */
  const sun = normalize(0.9, 0.44, 0);

  it('墙的背光侧成影，向阳侧不受影响', () => {
    expect(sunShadowOccupancy(wall, -5, 12, 0, sun)).toBeGreaterThan(0.9);
    expect(sunShadowOccupancy(wall, 5, 12, 0, sun)).toBe(0);
  });

  it('墙顶以上无遮挡', () => {
    expect(sunShadowOccupancy(wall, -5, 26, 0, sun)).toBe(0);
  });

  it('无地形（高度全 0）时恒无阴影', () => {
    const flat = () => 0;
    expect(sunShadowOccupancy(flat, 0, 4, 0, sun)).toBe(0);
  });

  it('站在地面上自己不投影（起始步长跳过自身列）', () => {
    const ground = () => 41; // 顶面 y = 41，站立方块顶面即 41
    expect(sunShadowOccupancy(ground, 0.5, 41, 0.5, sun)).toBe(0);
  });

  it('高差在软过渡区内按比例渐变（半影）', () => {
    // 顶面比射线高半个软过渡区：smoothstep 的中点 = 0.5，形成半影而非硬边
    const soft = (x: number) => (x >= 2 ? 10 + SHADOW_SOFTNESS / 2 : 0);
    const occ = sunShadowOccupancy(soft, 0, 10, 0, normalize(1, 0, 0));
    expect(occ).toBeCloseTo(smoothstep(0, SHADOW_SOFTNESS, SHADOW_SOFTNESS / 2), 5);
    expect(occ).toBeCloseTo(0.5, 5);
  });

  it('步进次数是有限预算（远山不会无限追踪）', () => {
    expect(SHADOW_MARCH_STEPS).toBeGreaterThan(0);
    expect(SHADOW_MARCH_STEPS).toBeLessThanOrEqual(8);
  });
});

describe('sunShadowStrength', () => {
  it('夜间 / 太阳在地平线下为 0', () => {
    expect(sunShadowStrength(-0.5, 0.16)).toBe(0);
    expect(sunShadowStrength(0, 0.3)).toBe(0);
  });

  it('太阳贴近地平线时淡入，正午为 1', () => {
    expect(sunShadowStrength(0.05, 1)).toBe(0);
    expect(sunShadowStrength(0.2, 1)).toBeGreaterThan(0);
    expect(sunShadowStrength(0.2, 1)).toBeLessThan(1);
    expect(sunShadowStrength(0.6, 1)).toBe(1);
  });

  it('阴雨（昼夜亮度被天气压暗）时阴影同步减弱', () => {
    expect(sunShadowStrength(0.6, 0.2)).toBeLessThan(0.5);
  });
});
