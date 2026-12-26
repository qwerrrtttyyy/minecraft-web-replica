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
import { describeRenderer } from '../src/gfx/renderBackend';
import {
  currentRendererEnvironment,
  installWebGPUMaterialBackend,
  selectRenderer,
  WEBGPU_MATERIALS_READY,
} from '../src/gfx/rendererFactory';
import { WebGPURenderer as StubRenderer } from '../src/gfx/webgpu/stub';

const capable = { gpu: {}, secureContext: true };
const incapable = { secureContext: true };
const insecure = { gpu: {}, secureContext: false };

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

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
    expect(boot).toMatch(/loadOptions\(\)\.experimental/);
    expect(boot).toMatch(/buildBase\(app, loadOptions\(\)\.experimental\)/);
  });

  it('buildBase 把 experimental 交给 selectRenderer，且选中 WebGPU 才装 TSL 工厂', () => {
    const base = src('src/bootstrap/base.ts');
    expect(base).toMatch(/selectRenderer\(location\.search, experimental\)/);
    expect(base).toMatch(/if \(selection\.resolution\.kind === 'webgpu'\) installWebGPUMaterialBackend\(\)/);
    expect(base).toMatch(/backendKind: selection\.resolution\.kind/);
    expect(base).toMatch(/createRenderer: selection\.createRenderer/);
    expect(base).toMatch(/initRenderer: selection\.initRenderer/);
    expect(base).toMatch(/onRendererError:/);
  });

  it('阶段 2：WebGPU 后端把渲染器交给 PostFX 构造 TSL 节点后处理管线', () => {
    const base = src('src/bootstrap/base.ts');
    expect(base).toMatch(/new PostFX\(/);
    expect(base).toMatch(/engine\.webglRenderer \? null : engine\.renderer/);
    const postFx = src('src/gfx/postFx.ts');
    expect(postFx).toMatch(/getPostFxNodeFactory\(\)/);
    expect(postFx).toMatch(/this\.disabled = this\.nodePipeline === null && renderer === null/);
    expect(postFx).toMatch(/computePostFxFrame\(/);
    expect(postFx).toMatch(/this\.nodePipeline\.render\(dt\)/);
  });

  it('同步构造失败与异步 init 失败共用同一块降级文案', () => {
    const base = src('src/bootstrap/base.ts');
    expect(base.match(/showRendererFallback\(/g)).toHaveLength(2);
    expect(base).toMatch(/renderer=webgl 回退/);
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

  it('vite 默认构建把 three/webgpu 与 TSL 实现都别名到 stub，WEBGPU=1 才用真实现', () => {
    const vite = src('vite.config.ts');
    expect(vite).toMatch(/three\/webgpu/);
    expect(vite).toMatch(/webgpu\/stub\.ts/);
    expect(vite).toMatch(/webgpu\/tslMaterialsStub\.ts/);
    expect(vite).toMatch(/find: 'tsl-materials'/);
    expect(vite).toMatch(/find: 'tsl-post-fx'/);
    expect(vite).toMatch(/webgpu\/tslPostFxStub\.ts/);
    expect(vite).toMatch(/WEBGPU/);
  });
});
