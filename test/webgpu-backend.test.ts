/**
 * 渲染后端决策回归（WebGPU 技术更新 · 阶段 0）。
 * 纯逻辑：不创建 WebGL / WebGPU 上下文，不依赖 Chromium。
 */

import { describe, expect, it } from 'vitest';
import {
  describeRenderer,
  detectStaticCapability,
  parseRendererRequest,
  type RendererCapability,
  resolveRenderer,
  resolveRendererFromUrl,
} from '../src/gfx/renderBackend';

const capable: RendererCapability = { webgpu: true, secureContext: true };
const incapable: RendererCapability = { webgpu: false, secureContext: true };
const insecure: RendererCapability = { webgpu: true, secureContext: false };

describe('parseRendererRequest', () => {
  it('无参数 / 非法值一律 auto', () => {
    expect(parseRendererRequest('', true)).toBe('auto');
    expect(parseRendererRequest('?renderer=vulkan', true)).toBe('auto');
    expect(parseRendererRequest('?renderer=', true)).toBe('auto');
  });
  it('合法值原样保留，且不干扰其它查询参数', () => {
    expect(parseRendererRequest('?perf=off&renderer=webgpu', true)).toBe('webgpu');
    expect(parseRendererRequest('?renderer=webgl&bench=1', true)).toBe('webgl');
  });
  it('实验开关是总闸：关闭时 webgpu 降级为 auto', () => {
    expect(parseRendererRequest('?renderer=webgpu', false)).toBe('auto');
    expect(parseRendererRequest('?renderer=webgl', false)).toBe('webgl');
  });
});

describe('resolveRenderer', () => {
  it('强制 webgl 恒回 WebGL，不看能力', () => {
    expect(resolveRenderer('webgl', capable)).toEqual({ kind: 'webgl', reason: 'forced-webgl', fellBack: false });
  });
  it('auto 恒走 WebGL：实验性能力必须显式请求（能力齐备也不自动升格）', () => {
    for (const cap of [capable, incapable, insecure]) {
      expect(resolveRenderer('auto', cap)).toEqual({ kind: 'webgl', reason: 'auto-webgl', fellBack: false });
    }
  });
  it('显式请求 WebGPU：可用则启用，不可用分别给出回退原因', () => {
    expect(resolveRenderer('webgpu', capable)).toEqual({ kind: 'webgpu', reason: 'webgpu', fellBack: false });
    expect(resolveRenderer('webgpu', incapable)).toEqual({
      kind: 'webgl',
      reason: 'webgpu-unavailable',
      fellBack: true,
    });
    expect(resolveRenderer('webgpu', insecure)).toEqual({
      kind: 'webgl',
      reason: 'insecure-context',
      fellBack: true,
    });
  });
});

describe('resolveRendererFromUrl', () => {
  it('实验开关关闭时的显式请求给出 experiment-off 而非能力失败', () => {
    expect(resolveRendererFromUrl('?renderer=webgpu', false, capable)).toEqual({
      kind: 'webgl',
      reason: 'experiment-off',
      fellBack: true,
    });
    expect(describeRenderer(resolveRendererFromUrl('?renderer=webgpu', false, capable))).toContain('实验性内容');
  });
  it('开启实验后按能力走正常决策链', () => {
    expect(resolveRendererFromUrl('?renderer=webgpu', true, capable).kind).toBe('webgpu');
    expect(resolveRendererFromUrl('?renderer=webgpu', true, incapable).reason).toBe('webgpu-unavailable');
  });
  it('默认 URL + 实验开启 + 无 WebGPU = 与改造前一致的 WebGL 直出', () => {
    const r = resolveRendererFromUrl('', true, incapable);
    expect(r.kind).toBe('webgl');
    expect(r.fellBack).toBe(false);
  });
});

describe('detectStaticCapability', () => {
  it('gpu 存在即认为具备 WebGPU 特征，安全上下文缺省视为 true', () => {
    expect(detectStaticCapability({ gpu: {} })).toEqual({ webgpu: true, secureContext: true });
    expect(detectStaticCapability({})).toEqual({ webgpu: false, secureContext: true });
    expect(detectStaticCapability({ gpu: {}, secureContext: false })).toEqual({
      webgpu: true,
      secureContext: false,
    });
  });
});

describe('describeRenderer', () => {
  it('每种 reason 都有可读文案，且 WebGPU 只在真正启用时出现', () => {
    expect(describeRenderer(resolveRenderer('auto', capable))).toContain('WebGL');
    expect(describeRenderer(resolveRenderer('webgpu', capable))).toBe('WebGPU');
    for (const r of [
      resolveRenderer('auto', incapable),
      resolveRenderer('webgl', capable),
      resolveRenderer('webgpu', insecure),
      resolveRenderer('webgpu', incapable),
    ]) {
      expect(describeRenderer(r)).toContain('WebGL');
    }
  });
});
