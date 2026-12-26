/**
 * Rust 插件 V2（v1.6.3 实验性）回归：直吃内联 base64，CI 不需要 Rust 工具链。
 *
 * 覆盖：
 *  1. 内联 WASM 产物的结构契约（module 零 import / host import 全在白名单 / ABI 导出）；
 *  2. 两种载体经 PluginService 端到端启用（calc 注册模块、host 订阅扩展点写方块）；
 *  3. 编译层服务清单：声明 = 实际导出、服务门面方法参数校验与 callModule 转发；
 *  4. 实验门控：非实验模式启用 wasm 载体被拒；
 *  5. 构建脚本白名单与 hostABI 真源机械比对（防漂移）。
 */
import { describe, expect, it } from 'vitest';

const unb64 = (s: string) => Buffer.from(s, 'base64');

describe('rust-plugin-v2', () => {
  it('内联产物通过 WASM 结构校验', async () => {
    const { RUST_CALC_BASE64, RUST_HOST_BASE64, RUST_V2_SERVICES } = await import('../src/plugins/rustV2/rustV2Binary');
    const { HOST_IMPORT_NAMES } = await import('../src/services/plugins/carriers/hostABI');

    // calc → wasm:module：零 import
    const calc = new WebAssembly.Module(unb64(RUST_CALC_BASE64));
    const calcImports = WebAssembly.Module.imports(calc);
    expect(calcImports).toHaveLength(0);
    const calcExports = WebAssembly.Module.exports(calc).map((e) => e.name);
    for (const name of ['memory', 'mc_hash2', 'mc_ore_vein', 'mc_ore_depth', 'mc_rust_fingerprint']) {
      expect(calcExports).toContain(name);
    }

    // host → wasm:host：导入全在 hostABI 白名单，载体导出齐全
    const host = new WebAssembly.Module(unb64(RUST_HOST_BASE64));
    const hostImports = WebAssembly.Module.imports(host);
    for (const imp of hostImports) {
      expect(imp.module).toBe('env');
      expect(imp.kind).toBe('function');
      expect(HOST_IMPORT_NAMES).toContain(imp.name);
    }
    const hostExports = WebAssembly.Module.exports(host).map((e) => e.name);
    for (const name of ['memory', 'mc_plugin_abi', '_start', 'mc_hook', '_dispose']) {
      expect(hostExports).toContain(name);
    }

    // 服务清单声明的每个导出都必须真实存在
    const calcSet = new Set(calcExports);
    for (const svc of RUST_V2_SERVICES) {
      for (const m of svc.methods) {
        expect(calcSet.has(m.export), `服务 ${svc.id}.${m.name} 的导出 ${m.export} 不存在`).toBe(true);
      }
    }
  });

  it('calc 计算确定性，Rust 指纹正确', async () => {
    const { RUST_CALC_BASE64 } = await import('../src/plugins/rustV2/rustV2Binary');
    const inst = new WebAssembly.Instance(new WebAssembly.Module(unb64(RUST_CALC_BASE64)), {});
    const ex = inst.exports as Record<string, (...a: number[]) => number>;
    expect(ex.mc_rust_fingerprint()).toBe(0x52555354); // "RUST"
    expect(ex.mc_hash2(3, 7, 2026)).toBe(ex.mc_hash2(3, 7, 2026));
    expect(ex.mc_hash2(3, 7, 2026)).not.toBe(ex.mc_hash2(4, 7, 2026));
    // 矿脉判定与厚度在值域内
    for (let x = 0; x < 32; x++) {
      expect([0, 1]).toContain(ex.mc_ore_vein(x, 11, 2026, 8000));
      const d = ex.mc_ore_depth(x, 11, 2026);
      // calc 与 host 契约对齐：矿脉厚度 1..=8
      expect(d).toBeGreaterThanOrEqual(1);
      expect(d).toBeLessThanOrEqual(8);
    }
    // 内存页不超 16
    expect((ex.memory as unknown as WebAssembly.Memory).buffer.byteLength / 65536).toBeLessThanOrEqual(16);
  });

  it('两种载体经 PluginService 端到端启用', async () => {
    const { PluginService } = await import('../src/services/plugins/PluginService');
    const { ExtensionRegistry, EXTENSION_POINTS } = await import('../src/services/plugins/extensions');
    const { ServiceContainer, token } = await import('../src/services/ServiceContainer');
    const { EventService } = await import('../src/services/events/EventService');
    const { WasmRuntime } = await import('../src/wasm/runtime');
    const { KERNEL_BASE64 } = await import('../src/wasm/kernelBinary');
    const { rustV2Plugins } = await import('../src/plugins/rustV2');

    const container = new ServiceContainer();
    const events = new EventService();
    const extensions = new ExtensionRegistry();
    const wasm = new WasmRuntime({ enabled: true });
    // 内核 + wasm 运行时注入容器（与组装根一致）
    container.provide(token<WasmRuntime>('wasm'), wasm);
    wasm.init();
    // 直接用真实内核字节加载（WasmRuntime 构造时未带 kernel，这里显式注册）
    wasm.registerModule('kernel', unb64(KERNEL_BASE64));

    const plugins = new PluginService(events, container, () => ({}), {
      extensions,
      wasmHost: {
        registerModule: (id, bytes) => wasm.registerModule(id, bytes),
        unregisterModule: (id) => wasm.unregisterModule(id),
        callKernel: (name, args) => wasm.callKernel(name, args),
      },
    });
    plugins.setExperimental(true);

    for (const def of rustV2Plugins) plugins.registerBuiltin(def);
    await Promise.all(rustV2Plugins.map((p) => plugins.enable(p.manifest.id)));

    for (const def of rustV2Plugins) {
      expect(plugins.get(def.manifest.id)?.state).toBe('enabled');
    }
    // calc 模块已注册到 wasm 运行时，可被调用
    expect(() => wasm.callModule('rust-v2:calc', 'mc_rust_fingerprint', [])).not.toThrow();
    expect(wasm.callModule('rust-v2:calc', 'mc_rust_fingerprint', [])).toBe(0x52555354);

    // host 插件注册了 worldgen:column 扩展点
    const info = extensions.list().filter((e) => e.owner === 'rust-v2:worldgen');
    expect(info.some((e) => e.point === EXTENSION_POINTS.WORLDGEN_COLUMN)).toBe(true);

    // 卸载后扩展点归属被清理
    for (const def of [...rustV2Plugins].reverse()) plugins.unload(def.manifest.id, true);
    expect(extensions.list().some((e) => e.owner === 'rust-v2:worldgen')).toBe(false);
    expect(() => wasm.callModule('rust-v2:calc', 'mc_rust_fingerprint', [])).toThrow();
  });

  it('编译层服务门面按清单转发并校验参数', async () => {
    const { RUST_CALC_BASE64, RUST_V2_SERVICES } = await import('../src/plugins/rustV2/rustV2Binary');
    const { createRustV2Services } = await import('../src/plugins/rustV2');
    const { WasmRuntime } = await import('../src/wasm/runtime');
    const { KERNEL_BASE64 } = await import('../src/wasm/kernelBinary');

    const wasm = new WasmRuntime({ enabled: true });
    wasm.init();
    wasm.registerModule('kernel', unb64(KERNEL_BASE64));
    wasm.registerModule('rust-v2:calc', unb64(RUST_CALC_BASE64));

    const svc = createRustV2Services((id, fn, args) => wasm.callModule(id, fn, args));
    const oreField = svc['rust-v2:ore-field'];
    expect(oreField).toBeDefined();
    expect(oreField.fingerprint()).toBe(0x52555354);
    expect(oreField.hash2(3, 7, 2026)).toBe(oreField.hash2(3, 7, 2026));
    expect(oreField.oreVein(3, 7, 2026, 8000)).toBe(0);

    // 清单：方法集合冻结、参数个数/类型校验
    expect(Object.isFrozen(oreField)).toBe(true);
    const decl = RUST_V2_SERVICES[0];
    expect(() => oreField.hash2(1, 2)).toThrow(/期望 3 个参数/);
    expect(() => oreField.hash2(1, 2, Number.NaN)).toThrow(/有限数值/);
    expect(decl.methods.map((m) => m.name)).toEqual(['hash2', 'oreVein', 'oreDepth', 'fingerprint']);
  });

  it('非实验模式拒绝启用 wasm 载体', async () => {
    const { PluginService } = await import('../src/services/plugins/PluginService');
    const { ExtensionRegistry } = await import('../src/services/plugins/extensions');
    const { ServiceContainer, token } = await import('../src/services/ServiceContainer');
    const { EventService } = await import('../src/services/events/EventService');
    const { WasmRuntime } = await import('../src/wasm/runtime');
    const { KERNEL_BASE64 } = await import('../src/wasm/kernelBinary');
    const { rustV2Plugins } = await import('../src/plugins/rustV2');

    const container = new ServiceContainer();
    const wasm = new WasmRuntime({ enabled: false });
    container.provide(token<WasmRuntime>('wasm'), wasm);
    wasm.init();
    wasm.registerModule('kernel', unb64(KERNEL_BASE64));

    const plugins = new PluginService(new EventService(), container, () => ({}), {
      extensions: new ExtensionRegistry(),
      experimental: false, // PluginService 单测默认为 true，此处显式关闭以测门控
      wasmHost: {
        registerModule: (id, bytes) => wasm.registerModule(id, bytes),
        unregisterModule: (id) => wasm.unregisterModule(id),
        callKernel: (name, args) => wasm.callKernel(name, args),
      },
    });
    // 非实验模式：先注册再启用应被载体门控拒绝
    for (const def of rustV2Plugins) plugins.registerBuiltin(def);
    await plugins.enable(rustV2Plugins[0].manifest.id);
    expect(plugins.get(rustV2Plugins[0].manifest.id)?.state).toBe('failed');
  });

  it('构建脚本白名单与 hostABI 真源一致', async () => {
    const { readFileSync } = await import('node:fs');
    const { HOST_IMPORT_NAMES } = await import('../src/services/plugins/carriers/hostABI');
    const script = readFileSync('scripts/build-rust-plugin-v2.mjs', 'utf8');
    const match = script.match(/const HOST_IMPORTS = \[([^\]]+)\]/);
    expect(match).not.toBeNull();
    const parsed = [...match![1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(parsed).toEqual([...HOST_IMPORT_NAMES].sort());
  });
});
