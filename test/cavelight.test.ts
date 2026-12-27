/**
 * 深岩之脉 P2：彩色光源色表与 shader 注入回归。
 *
 * 纯数据 / 纯字符串，无 three、无 WebGL：验证 CPU 色表与注入 GLSL 常量同源、
 * 关闭时逐字符不变、开启后只在 blockTint 锚点之后追加混合块。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAVE_TINT_BLEND,
  CAVE_TINT_BOTTOM,
  CAVE_TINT_TOP,
  caveBlockTint,
  caveLightGlslConstants,
  caveLightShaderParts,
  caveLightShaderPrefix,
  caveTintAt,
  caveTintWeights,
  dominantCaveTintId,
  injectCaveLightBlock,
  legacyBlockTint,
} from '../src/gfx/caveLightTint';
import { CAVE_LAYERS } from '../src/world/caveLayers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chunkSrc = readFileSync(path.join(__dirname, '../src/world/chunkManager.ts'), 'utf8');
const bootSrc = readFileSync(path.join(__dirname, '../src/bootstrap/world.ts'), 'utf8');

const ANCHOR = 'vec3 blockTint = mix(vec3(1.10, 0.97, 0.82), vec3(1.0), clamp(uDaylight * 1.1, 0.0, 1.0));';

describe('cavelight · 彩色光源色表与注入', () => {
  it('色表与 CAVE_LAYERS 同源：GLSL 常量逐值一致', () => {
    const glsl = caveLightGlslConstants();
    expect(CAVE_LAYERS).toHaveLength(3);
    for (const l of CAVE_LAYERS) {
      const rgb = l.tint.map((n) => n.toFixed(2)).join(', ');
      expect(glsl).toContain(`vec3(${rgb})`);
    }
    expect(glsl).toContain(`CAVE_EDGE_DRIP = ${CAVE_LAYERS[0].minY.toFixed(1)}`);
    expect(glsl).toContain(`CAVE_EDGE_FUNGAL = ${CAVE_LAYERS[1].minY.toFixed(1)}`);
    expect(glsl).toContain(`CAVE_TINT_BLEND = ${CAVE_TINT_BLEND.toFixed(1)}`);
    expect(CAVE_TINT_TOP).toBe(CAVE_LAYERS[0].maxY);
    expect(CAVE_TINT_BOTTOM).toBe(CAVE_LAYERS[2].minY);
    expect(JSON.parse(JSON.stringify(caveTintAt(16)))).toEqual(caveTintAt(16));
  });

  it('带权重：恒为 [0,1]、和为 1、相邻过渡带不重叠', () => {
    for (let y = 0; y <= 64; y += 0.25) {
      const w = caveTintWeights(y);
      expect(w).toHaveLength(3);
      for (const v of w) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(w[0] + w[1] + w[2]).toBeCloseTo(1, 6);
      expect(w[0] * w[2]).toBeCloseTo(0, 6);
    }
    // 边界间距 ≥ 8，过渡半宽 1.5，两段权重不会同时非零
    expect(CAVE_LAYERS[0].minY - CAVE_LAYERS[1].minY).toBeGreaterThan(2 * CAVE_TINT_BLEND);
  });

  it('带中心色等于配置表 tint，边界连续', () => {
    expect(caveTintAt(40).map((v) => +v.toFixed(3))).toEqual(CAVE_LAYERS[0].tint);
    expect(caveTintAt(16).map((v) => +v.toFixed(3))).toEqual(CAVE_LAYERS[1].tint);
    expect(caveTintAt(4).map((v) => +v.toFixed(3))).toEqual(CAVE_LAYERS[2].tint);
    let maxStep = 0;
    for (let y = CAVE_TINT_BOTTOM + 1; y < CAVE_TINT_TOP; y++) {
      const a = caveTintAt(y - 1);
      const b = caveTintAt(y);
      maxStep = Math.max(maxStep, ...a.map((v, i) => Math.abs(v - b[i])));
    }
    // 1.5 格过渡宽度下，相邻 1 格的色差不应出现硬接缝
    expect(maxStep).toBeLessThan(0.25);
    expect(dominantCaveTintId(40)).toBe('dripstone');
    expect(dominantCaveTintId(16)).toBe('fungal');
    expect(dominantCaveTintId(4)).toBe('core');
  });

  it('原基色口径：夜里暖、白天中性，与 shader 常量一致', () => {
    expect(legacyBlockTint(0)).toEqual([1.1, 0.97, 0.82]);
    expect(legacyBlockTint(1)).toEqual([1, 1, 1]);
    expect(chunkSrc).toContain(ANCHOR);
  });

  it('开关关闭时逐位等价原路径；开启后夜里偏离、白天回中性', () => {
    for (const daylight of [0, 0.3, 0.7, 1]) {
      for (let y = 1; y <= 60; y += 3) {
        expect(caveBlockTint(y, daylight, false)).toEqual(legacyBlockTint(daylight));
      }
    }
    expect(caveBlockTint(40, 0, true)).not.toEqual(caveBlockTint(40, 0, false));
    expect(caveBlockTint(4, 0, true)).not.toEqual(caveBlockTint(4, 0, false));
    // 白天 uDaylight=1 → caveNight=0，逐位回到中性
    for (let y = 1; y <= 60; y += 3) {
      expect(caveBlockTint(y, 1, true)).toEqual(legacyBlockTint(1));
    }
    // 三带色相分离：冷蓝 / 青绿 / 暖橙
    const d = caveBlockTint(40, 0, true);
    const f = caveBlockTint(16, 0, true);
    const c = caveBlockTint(4, 0, true);
    expect(d[2]).toBeGreaterThan(d[0]);
    expect(f[1]).toBeGreaterThan(f[0]);
    expect(c[0]).toBeGreaterThan(c[2]);
  });

  it('shader 注入：关闭时零改动，开启时只追加在 blockTint 之后', () => {
    const off = caveLightShaderParts(false);
    expect(off.decl).toBe('');
    expect(off.block).toBe('');
    expect(caveLightShaderPrefix(false)).toBe('');
    const src = `#include <color_fragment>\n${ANCHOR}\nvec3 lightTint = mix(skyTint, blockTint, blockLit);`;
    expect(injectCaveLightBlock(src, false)).toBe(src);
    const on = caveLightShaderParts(true);
    expect(on.decl).toContain('uniform float uCaveLight;');
    expect(on.block).toContain('blockTint *= mix(vec3(1.0), caveTint');
    expect(on.block).toContain('vFolPos.y');
    const injected = injectCaveLightBlock(src, true);
    expect(injected.indexOf(ANCHOR)).toBeLessThan(injected.indexOf('uCaveLight > 0.001'));
    expect(injected).toContain('vec3 lightTint = mix(skyTint, blockTint, blockLit);');
    // 前缀含 uniform 与全部 GLSL 常量
    const prefix = caveLightShaderPrefix(true);
    expect(prefix).toContain('uniform float uCaveLight;');
    expect(prefix).toContain('CAVE_TINT_DRIP');
    expect(prefix).toContain('CAVE_TINT_FUNGAL');
    expect(prefix).toContain('CAVE_TINT_CORE');
    expect(() => injectCaveLightBlock('no anchor here', true)).toThrow();
  });

  it('接线静态断言：默认不注入 uniform，缓存键与 URL 开关登记', () => {
    expect(chunkSrc).toContain('caveLightShaderPrefix(caveOn)');
    expect(chunkSrc).toContain('if (caveLight) shader.uniforms.uCaveLight = caveLight;');
    expect(chunkSrc).toContain("this.caveLightUniform = options.caveLight ? { value: 1 } : null;");
    expect(chunkSrc).toContain("this.caveLightUniform ? '-cavelight' : ''");
    expect(chunkSrc).not.toContain("shader.uniforms.uCaveLight = 0");
    expect(bootSrc).toContain("caveLight: qs.get('cavelight') === '1'");
  });

  it('成本守卫：min-of-N + 宽松阈值（TST-007，只拦结构退化）', () => {
    const run = () => {
      let acc = 0;
      for (let i = 0; i < 4096; i++) {
        const t = caveBlockTint(i % 64, 0, true);
        acc += t[0] + t[1] * 2 + t[2] * 3;
      }
      return acc;
    };
    const base = run();
    let min = Infinity;
    for (let n = 0; n < 5; n++) {
      const t = performance.now();
      expect(run()).toBe(base);
      min = Math.min(min, performance.now() - t);
    }
    expect(min).toBeLessThan(500);
  });
});
