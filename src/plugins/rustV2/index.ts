/**
 * Rust 插件 V2（v1.6.x 实验性特性）——两种 WASM 载体 + 编译层服务清单。
 *
 *  - `rust-v2:calc`（wasm:module）：零 import 纯计算模块，提供确定性矿脉场；
 *  - `rust-v2:worldgen`（wasm:host）：宿主导入插件，订阅 worldgen:column 写矿脉。
 *
 * 「WASM 注册服务」限定在编译层：服务集合由 native/rust-plugin-v2/services/manifest.json
 * 在构建期固定（见 rustV2Binary.ts 的 RUST_V2_SERVICES），组装根按清单把服务 provide
 * 进 ServiceContainer；运行时不开放动态注册 ABI，插件也不能在 setup 期间任意 provide。
 *
 * 二进制由 native/rust-plugin-v2 编译，base64 内联在 rustV2Binary.ts（CI 不需要 Rust）。
 * 仅在设置页「实验性内容」开启时由组装根注册并启用。
 */
import type { PluginDefinition } from '../../services/plugins';
import { RUST_CALC_BASE64, RUST_HOST_BASE64, RUST_V2_SERVICES, type RustV2ServiceDecl } from './rustV2Binary';

export const rustV2CalcPlugin: PluginDefinition = {
  manifest: {
    id: 'rust-v2:calc',
    version: '0.1.0',
    description: 'Rust 编译的 wasm:module 纯计算模块（确定性矿脉场，实验性）',
    apiVersion: '^2.1.0',
    // wasm:module 载体等价于注册自定义模块，必须声明 wasm:use（PluginService 强制）
    permissions: ['wasm:use'],
    capabilities: ['rust-v2.ore-field'],
    priority: -30,
  },
  carrier: {
    kind: 'wasm:module',
    bytes: RUST_CALC_BASE64,
    moduleId: 'rust-v2:calc',
  },
};

export const rustV2WorldgenPlugin: PluginDefinition = {
  manifest: {
    id: 'rust-v2:worldgen',
    version: '0.1.0',
    description: 'Rust 编译的 wasm:host 插件：worldgen:column 矿脉扩展（实验性）',
    apiVersion: '^2.1.0',
    permissions: ['world:write'],
    capabilities: ['rust-v2.worldgen-ore'],
    priority: -25,
  },
  carrier: {
    kind: 'wasm:host',
    bytes: RUST_HOST_BASE64,
    abi: 1,
    hostImports: ['mc_log', 'mc_ext_register', 'mc_world_set', 'mc_rand', 'mc_storage_set'],
  },
};

/** 组装根按实验性开关整组启用；顺序即依赖顺序（calc 先注册模块，worldgen 后订阅扩展点） */
export const rustV2Plugins: PluginDefinition[] = [rustV2CalcPlugin, rustV2WorldgenPlugin];

// ---- 编译层服务清单 → 服务门面 ----

export type WasmServiceFn = (...args: number[]) => number;
export type WasmService = Readonly<Record<string, WasmServiceFn>>;
export type RustV2ServiceMap = Readonly<Record<string, WasmService>>;

/**
 * 按编译层清单把 WASM 导出包装成服务对象（每个方法经 callModule 转发到模块导出）。
 *
 * 这是「用 WASM 注册服务」的唯一物化入口：方法集合完全由 RUST_V2_SERVICES 决定，
 * 运行时无法增改。模块未注册时调用会抛错（callModule 的 module-not-found），语义清晰。
 */
export function createRustV2Services(
  callModule: (moduleId: string, fn: string, args: readonly number[]) => number,
  services: readonly RustV2ServiceDecl[] = RUST_V2_SERVICES,
): RustV2ServiceMap {
  const out: Record<string, WasmService> = {};
  for (const decl of services) {
    const svc: Record<string, WasmServiceFn> = {};
    for (const m of decl.methods) {
      svc[m.name] = (...args: number[]): number => {
        if (args.length !== m.args) {
          throw new Error(`[rust-v2] ${decl.id}.${m.name} 期望 ${m.args} 个参数，实际 ${args.length}`);
        }
        for (const a of args) {
          if (typeof a !== 'number' || !Number.isFinite(a)) {
            throw new Error(`[rust-v2] ${decl.id}.${m.name} 参数必须是有限数值`);
          }
        }
        return callModule(decl.moduleId, m.export, args);
      };
    }
    out[decl.id] = Object.freeze(svc);
  }
  return Object.freeze(out);
}
