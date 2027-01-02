/**
 * 渲染后端工厂与启动接线回归（WebGPU 技术更新 · 阶段 1）。
 *
 * 与 test:webgpu（决策纯函数）互补：这里守的是**接缝契约**——
 * 材料门控解除后 WebGPU 决策必须拿到真实工厂、不满足前置条件仍倒向 WebGL、
 * 默认构建的 stub 立刻炸掉、以及 boot/base/engine 三处接线不漂移。
 * 纯逻辑 + 源码文本断言，不创建 WebGL / WebGPU 上下文。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canAutoPromote,
  clearWebGPURollback,
  describeRenderer,
  isWebGPURollbackActive,
  probeWebGPUCapability,
  resolveWithRollout,
  setWebGPURollback,
  WEBGPU_ROLLBACK_KEY,
} from '../src/gfx/renderBackend';
import {
  currentRendererEnvironment,
  installWebGPUMaterialBackend,
  selectRenderer,
  WEBGPU_L2_COMPLETE,
  WEBGPU_MATERIALS_READY,
} from '../src/gfx/rendererFactory';
import { WebGPURenderer as StubRenderer } from '../src/gfx/webgpu/stub';

const capable = { gpu: {}, secureContext: true };
const incapable = { secureContext: true };
const insecure = { gpu: {}, secureContext: false };

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** 内存存储替身：把持久化回滚做成可数值化验证的纯逻辑 */
const memStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};

describe('生产化 L3：灰度升格闸门与一键回滚', () => {
  it('L2 未全达成时闸门恒 false，canary/full 都不改变 auto 决策', () => {
    expect(WEBGPU_L2_COMPLETE).toBe(false);
    for (const stage of ['off', 'canary', 'full'] as const) {
      expect(canAutoPromote(stage, { webgpu: true, secureContext: true }, false)).toBe(false);
      expect(selectRenderer('', true, capable, stage).resolution).toEqual({
        kind: 'webgl',
        reason: 'auto-webgl',
        fellBack: false,
      });
    }
  });

  it('升格闸门真值表：仅 L2 达成 + 非 off 档 + 能力齐备才为真', () => {
    const cap = { webgpu: true, secureContext: true };
    expect(canAutoPromote('canary', cap, true)).toBe(true);
    expect(canAutoPromote('full', cap, true)).toBe(true);
    expect(canAutoPromote('off', cap, true)).toBe(false);
    expect(canAutoPromote('canary', { ...cap, webgpu: false }, true)).toBe(false);
    expect(canAutoPromote('canary', { ...cap, secureContext: false }, true)).toBe(false);
    expect(resolveWithRollout('auto', false, 'full', cap, true).reason).toBe('auto-webgl');
    expect(resolveWithRollout('auto', true, 'canary', cap, true)).toEqual({
      kind: 'webgpu',
      reason: 'webgpu-rollout',
      fellBack: false,
    });
    expect(resolveWithRollout('webgl', true, 'full', cap, true).reason).toBe('forced-webgl');
  });

  it('异步适配器探测：成功 / 返回 null / 抛异常 / 非安全上下文', async () => {
    expect(await probeWebGPUCapability({ gpu: { requestAdapter: async () => ({}) }, secureContext: true })).toEqual({
      webgpu: true,
      secureContext: true,
    });
    expect(await probeWebGPUCapability({ gpu: { requestAdapter: async () => null }, secureContext: true })).toEqual({
      webgpu: false,
      secureContext: true,
    });
    expect(
      await probeWebGPUCapability({
        gpu: {
          requestAdapter: async () => {
            throw new Error('no adapter');
          },
        },
        secureContext: true,
      }),
    ).toEqual({ webgpu: false, secureContext: true });
    expect(await probeWebGPUCapability({ gpu: {}, secureContext: false })).toEqual({
      webgpu: false,
      secureContext: false,
    });
  });

  it('持久化回滚：set / isActive / clear 闭环，且存储异常不抛', () => {
    const st = memStorage();
    expect(isWebGPURollbackActive(st)).toBe(false);
    setWebGPURollback(st);
    expect(st.getItem(WEBGPU_ROLLBACK_KEY)).toBe('1');
    expect(isWebGPURollbackActive(st)).toBe(true);
    clearWebGPURollback(st);
    expect(isWebGPURollbackActive(st)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {},
    };
    expect(() => setWebGPURollback(broken)).not.toThrow();
    expect(isWebGPURollbackActive(broken)).toBe(false);
  });

  it('一键回滚标记优先于显式请求与灰度档位：强制 WebGL 且不安装 TSL 后端', () => {
    const st = memStorage();
    setWebGPURollback(st);
    for (const search of ['?renderer=webgpu', '', '?renderer=auto']) {
      const sel = selectRenderer(search, true, capable, 'full', st);
      expect(sel.resolution).toEqual({ kind: 'webgl', reason: 'forced-webgl', fellBack: true });
      expect(sel.createRenderer).toBeNull();
      expect(sel.initRenderer).toBeNull();
      expect(sel.watchDeviceLost).toBeNull();
    }
  });

  it('自检修复 #2：resolveWithRollout 实验总闸关闭时绝不产出 WebGPU', () => {
    const cap = { webgpu: true, secureContext: true };
    for (const stage of ['off', 'canary', 'full'] as const) {
      for (const l2 of [false, true]) {
        expect(resolveWithRollout('webgpu', false, stage, cap, l2)).toEqual({
          kind: 'webgl',
          reason: 'experiment-off',
          fellBack: true,
        });
      }
    }
    expect(resolveWithRollout('auto', false, 'full', cap, true).reason).toBe('auto-webgl');
  });

  it('自检修复 #1：探测结果优先于静态快照传入决策', () => {
    // 有 navigator.gpu 但 requestAdapter 失败 → 显式请求也直接回退 WebGL，不创建后端
    const probed = { webgpu: false, secureContext: true };
    const sel = selectRenderer('?renderer=webgpu', true, capable, 'full', null, probed);
    expect(sel.resolution).toEqual({ kind: 'webgl', reason: 'webgpu-unavailable', fellBack: true });
    expect(sel.createRenderer).toBeNull();
    expect(selectRenderer('', true, capable, 'full', null, probed).resolution.reason).toBe('auto-webgl');
  });

  it('灰度升格文案与回滚标记常量', () => {
    expect(describeRenderer({ kind: 'webgpu', reason: 'webgpu-rollout', fellBack: false })).toContain('灰度升格');
    expect(WEBGPU_ROLLBACK_KEY).toBe('mc-ts-webgpu-rollback');
  });
});

describe('阶段 1 门控解除后的决策契约', () => {
  it('门控恒为 true（5 类 GLSL 注入已重写为 TSL 节点材质）', () => {
    expect(WEBGPU_MATERIALS_READY).toBe(true);
  });

  it('能力齐备 + 显式请求 → WebGPU，且工厂与 init 钩子都非 null', () => {
    const sel = selectRenderer('?renderer=webgpu', true, capable);
    expect(sel.resolution).toEqual({ kind: 'webgpu', reason: 'webgpu', fellBack: false });
    expect(sel.createRenderer).toBeTypeOf('function');
    expect(sel.initRenderer).toBeTypeOf('function');
  });

  it('实验性语义：能力齐备 + 实验开关开启 + 缺省 auto 仍走 WebGL', () => {
    expect(selectRenderer('', true, capable).resolution).toEqual({
      kind: 'webgl',
      reason: 'auto-webgl',
      fellBack: false,
    });
    expect(selectRenderer('', true, capable).createRenderer).toBeNull();
  });

  it('能力不足 / 非安全上下文 / 实验开关关闭 / 强制 webgl → 全部倒向 WebGL', () => {
    for (const env of [incapable, insecure]) {
      for (const search of ['', '?renderer=webgpu']) {
        expect(selectRenderer(search, true, env).resolution, `${search} env`).toMatchObject({ kind: 'webgl' });
      }
    }
    expect(selectRenderer('?renderer=webgpu', false, capable).resolution).toEqual({
      kind: 'webgl',
      reason: 'experiment-off',
      fellBack: true,
    });
    expect(selectRenderer('?renderer=webgl', true, capable).resolution).toEqual({
      kind: 'webgl',
      reason: 'forced-webgl',
      fellBack: false,
    });
  });

  it('回退决策的 createRenderer / initRenderer 恒为 null：Engine 走默认同步 WebGLRenderer', () => {
    for (const [search, exp, env] of [
      ['?renderer=webgl', true, capable],
      ['?renderer=webgpu', false, capable],
      ['?renderer=webgpu', true, incapable],
      ['', true, insecure],
    ] as const) {
      const sel = selectRenderer(search, exp, env);
      expect(sel.createRenderer, search).toBeNull();
      expect(sel.initRenderer, search).toBeNull();
    }
  });

  it('fellBack 只标记「请求 WebGPU 但未满足前置条件」', () => {
    expect(selectRenderer('?renderer=webgpu', false, capable).resolution.fellBack).toBe(true);
    expect(selectRenderer('?renderer=webgpu&x=1', true, incapable).resolution.fellBack).toBe(true);
    for (const search of ['', '?renderer=webgl', '?renderer=vulkan']) {
      expect(selectRenderer(search, true, capable).resolution.fellBack, search).toBe(false);
    }
    expect(selectRenderer('', true, incapable).resolution.fellBack).toBe(false);
    expect(selectRenderer('?renderer=webgpu', true, capable).resolution.fellBack).toBe(false);
  });

  it('F3 文案：WebGPU 直出 / 回退给出具体原因 / 旧 materials-pending 文案保留兼容', () => {
    expect(describeRenderer(selectRenderer('?renderer=webgpu', true, capable).resolution)).toBe('WebGPU');
    expect(describeRenderer(selectRenderer('?renderer=webgpu', false, capable).resolution)).toContain(
      '实验性内容未开启',
    );
    expect(describeRenderer({ kind: 'webgl', reason: 'materials-pending', fellBack: true })).toContain(
      'TSL 材质尚未就绪',
    );
  });

  it('默认构建的 stub 构造即抛错，且 TSL 工厂安装立刻炸掉（不会静默走错后端）', () => {
    expect(() => new StubRenderer()).toThrow(/WEBGPU=1/);
    // vitest 别名把 TSL 实现换成 stub：调用安装函数必须抛错，证明注册只在实验构建生效
    expect(() => installWebGPUMaterialBackend()).toThrow(/WEBGPU=1/);
  });
});

describe('能力与启动接线', () => {
  it('Node / Vitest 下环境快照安全退化为空对象', () => {
    expect(currentRendererEnvironment()).toEqual({});
    expect(() => selectRenderer('?renderer=webgpu', true)).not.toThrow();
  });

  it('boot 用 loadOptions() 预读 experimental 并透传 buildBase（与 launch 同源）', () => {
    const boot = src('src/bootstrap/boot.ts');
    expect(boot).toMatch(/const opts = loadOptions\(\)/);
    expect(boot).toMatch(/buildBase\(app, opts\.experimental, opts\.webgpuRollout, probedCapability\)/);
    expect(boot).toMatch(/await probeRendererCapability\(\)/);
  });

  it('buildBase 把 experimental 交给 selectRenderer，且选中 WebGPU 才装 TSL 工厂', () => {
    const base = src('src/bootstrap/base.ts');
    expect(base).toMatch(
      /selectRenderer\(location\.search, experimental, undefined, rollout, undefined, probedCapability\)/,
    );
    expect(base).toMatch(/if \(selection\.resolution\.kind === 'webgpu'\) installWebGPUMaterialBackend\(\)/);
    expect(base).toMatch(/backendKind: selection\.resolution\.kind/);
    expect(base).toMatch(/createRenderer: selection\.createRenderer/);
    expect(base).toMatch(/initRenderer: selection\.initRenderer/);
    expect(base).toMatch(/onRendererError:/);
  });

  it('基于现行 main 重做：只注入后端决策，不复活已移除的 PostFX / Governor 体系', () => {
    const base = src('src/bootstrap/base.ts');
    expect(base).toMatch(
      /selectRenderer\(location\.search, experimental, undefined, rollout, undefined, probedCapability\)/,
    );
    expect(base).toMatch(/if \(selection\.resolution\.kind === 'webgpu'\) installWebGPUMaterialBackend\(\)/);
    expect(base).not.toMatch(/new PostFX\(/);
    expect(base).not.toMatch(/new QualityGovernor\(/);
    expect(base).toMatch(/installGlobalErrorCapture|disposeObservability/);
  });

  it('同步构造失败与异步 init 失败共用同一块降级文案', () => {
    const base = src('src/bootstrap/base.ts');
    // 第三处是 L3 一键回滚的降级文案（写入持久化标记后提示刷新）
    expect(base.match(/showRendererFallback\(/g)).toHaveLength(3);
    expect(base).toMatch(/onRendererRollback:/);
    expect(base).toMatch(/setWebGPURollback\(localStorage\)/);
    expect(base).toMatch(/renderer=webgl 回退/);
  });

  it('Engine 一键回滚：重建失败不再反复撞适配器，写入持久化标记', () => {
    const engine = src('src/core/engine.ts');
    expect(engine).toMatch(/rollbackRenderer\(reason: 'device-lost' \| 'explicit' = 'explicit'\)/);
    expect(engine).toMatch(/this\.rollbackRenderer\('device-lost'\)/);
    expect(engine).toMatch(/deviceLostRollbacks\+\+/);
    expect(engine).toMatch(/onRendererRollback\?\.\(reason\)/);
  });

  it('Engine 显式处理 init() 的 rejection，不留未捕获 Promise 异常', () => {
    const engine = src('src/core/engine.ts');
    expect(engine).toMatch(/this\.rendererReady\.then\([\s\S]*?\(error\) => this\.onRendererError\(error\)/);
    expect(engine).toMatch(/onRendererError\?: \(error: unknown\) => void/);
  });

  it('构建轨道标志：vite define 注入，默认构建的能力快照屏蔽 WebGPU', () => {
    const vite = src('vite.config.ts');
    const vitest = src('vitest.config.ts');
    const flags = src('src/gfx/buildFlags.ts');
    const rf = src('src/gfx/rendererFactory.ts');
    expect(vite).toMatch(/define: \{ __WEBGPU_BUILD__: JSON\.stringify\(webgpuBuild\) \}/);
    expect(vitest).toMatch(/__WEBGPU_BUILD__: 'true'/);
    expect(flags).toMatch(/typeof __WEBGPU_BUILD__ === 'boolean' \? __WEBGPU_BUILD__ : true/);
    expect(rf).toMatch(/if \(!WEBGPU_BUILD\) return \{ secureContext \}/);
  });

  it('vite 默认构建把 three/webgpu 与 tsl-compute 别名到 stub，WEBGPU=1 才用真实现', () => {
    const vite = src('vite.config.ts');
    expect(vite).toMatch(/three\/webgpu/);
    expect(vite).toMatch(/webgpu\/stub\.ts/);
    expect(vite).toMatch(/webgpu\/tslComputeStub\.ts/);
    expect(vite).toMatch(/webgpu\/tslCompute\.ts/);
    expect(vite).toMatch(/find: 'tsl-compute'/);
    expect(vite).toMatch(/WEBGPU/);
  });
});
