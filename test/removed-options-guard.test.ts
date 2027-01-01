/**
 * 已移除渲染 / 画质选项负向守卫。
 *
 * 1.6.11 P1/P2/P3 已彻底移除：postFx 后处理、refinedShading 细腻着色、
 * dynamicResolution / qualityScale / frameTarget 动态分辨率、SSAA、legacyWater。
 * 本测试断言这些选项不会被重新引入 DEFAULT_OPTIONS，且相关模块 / API 不存在，
 * 防止后续改动误将已移除的渲染路径复活。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS } from '../src/core/options';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 1.6.11 已移除、禁止重新引入的选项键。 */
const REMOVED_OPTION_KEYS = [
  'postFx',
  'refinedShading',
  'dynamicResolution',
  'quality',
  'frameTarget',
  'legacyWater',
  'ssaa',
];

describe('已移除渲染 / 画质选项负向守卫', () => {
  it('DEFAULT_OPTIONS 不含已移除的选项键', () => {
    const keys = Object.keys(DEFAULT_OPTIONS);
    for (const k of REMOVED_OPTION_KEYS) {
      expect(keys).not.toContain(k);
    }
  });

  it('src/gfx/postFx.ts 已彻底移除，不应存在', () => {
    const postFxPath = path.resolve(__dirname, '../src/gfx/postFx.ts');
    expect(existsSync(postFxPath)).toBe(false);
  });

  it('Engine 不再暴露 setQualityScale / setPostFx', async () => {
    const { Engine } = await import('../src/core/engine');
    const proto = Engine.prototype as Record<string, unknown>;
    expect(typeof proto.setQualityScale).toBe('undefined');
    expect(typeof proto.setPostFx).toBe('undefined');
  });

  it('bench.ts 的 qualityScale 恒为 1，无动态分辨率 / 后处理残留', () => {
    const src = readFileSync(path.resolve(__dirname, '../src/diagnostics/bench.ts'), 'utf8');
    expect(src).toContain('qualityScale: 1');
    expect(src).not.toContain('setQualityScale');
    expect(src).not.toContain('dynamicResolution');
    expect(src).not.toMatch(/qualityScale\s*=\s*\d/);
  });
});
