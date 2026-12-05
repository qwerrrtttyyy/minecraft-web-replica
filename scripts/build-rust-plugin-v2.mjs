/**
 * Rust 插件 V2：编译 → ABI 校验 → base64 内联（v1.6.x 实验性特性）。
 *
 * 两个 crate 各产出一个 .wasm，对应插件体系的两种 WASM 载体：
 *   - calc → wasm:module：零 import 纯计算（确定性矿脉场）
 *   - host → wasm:host ：白名单宿主导入（订阅 worldgen:column 写矿脉）
 *
 * 「WASM 注册服务」限定在编译层：native/rust-plugin-v2/services/manifest.json
 * 静态声明模块提供的服务，本脚本校验「清单声明 = 实际导出」并把清单一并内联；
 * 运行时只消费清单，不开放动态注册 ABI。
 *
 * 产物 src/plugins/rustV2/rustV2Binary.ts 提交进仓库，
 * 因此 CI / `npm run verify` 不需要 Rust 工具链（同 hostPluginFixtureBinary.ts 约定）。
 *
 * 用法：
 *   node scripts/build-rust-plugin-v2.mjs           # 编译 + 校验 + 生成
 *   node scripts/build-rust-plugin-v2.mjs --check   # 只校验已内联产物（不编译，CI 可跑）
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crateRoot = path.join(root, 'native', 'rust-plugin-v2');
const outTs = path.join(root, 'src', 'plugins', 'rustV2', 'rustV2Binary.ts');
const manifestPath = path.join(crateRoot, 'services', 'manifest.json');

/** 插件自定义模块的安全边界（与 src/wasm/protocol.ts MODULE_LIMITS 同步） */
const MODULE_LIMITS = { maxBytes: 256 * 1024, maxMemoryPages: 16, maxExports: 64 };

/**
 * 宿主导入白名单（与 src/services/plugins/carriers/hostABI.ts 的
 * HOST_IMPORT_PERMISSIONS 键同步；test/plugin-rust-v2.test.ts 会机械比对）。
 */
const HOST_IMPORTS = [
  'mc_log',
  'mc_now',
  'mc_rand',
  'mc_world_seed',
  'mc_world_get',
  'mc_world_height',
  'mc_world_set',
  'mc_wasm_call',
  'mc_ext_register',
  'mc_storage_get',
  'mc_storage_set',
];

const fail = (msg) => {
  console.error(`[rust-plugin-v2] ${msg}`);
  process.exit(1);
};

const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(s, 'base64');

/** 解析 WASM 模块的基础事实（不实例化，供结构校验） */
function inspect(bytes, label) {
  if (bytes.length > MODULE_LIMITS.maxBytes) fail(`${label}: ${bytes.length} 字节超过上限 ${MODULE_LIMITS.maxBytes}`);
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    fail(`${label}: 不是合法 WASM（magic 不匹配）`);
  }
  let mod;
  try {
    mod = new WebAssembly.Module(bytes);
  } catch (e) {
    fail(`${label}: 编译失败 ${e.message}`);
  }
  const imports = WebAssembly.Module.imports(mod);
  const exports = WebAssembly.Module.exports(mod);
  if (exports.length > MODULE_LIMITS.maxExports)
    fail(`${label}: 导出 ${exports.length} 超过上限 ${MODULE_LIMITS.maxExports}`);
  return { mod, imports, exports, names: exports.map((e) => e.name) };
}

/** wasm:module 硬约束：零 import（compilePluginModule 的 has-imports 门禁） */
function assertZeroImports(info, label) {
  if (info.imports.length !== 0) {
    fail(`${label}: wasm:module 必须零 import，实际 ${info.imports.map((i) => `${i.module}.${i.name}`).join(', ')}`);
  }
}

/** wasm:host 硬约束：import 全部落在 env.* 白名单 */
function assertHostImports(info, label) {
  for (const imp of info.imports) {
    if (imp.module !== 'env') fail(`${label}: 宿主导入必须属于 env 模块，实际 ${imp.module}.${imp.name}`);
    if (imp.kind !== 'function') fail(`${label}: 宿主导入 ${imp.name} 必须是函数`);
    if (!HOST_IMPORTS.includes(imp.name)) fail(`${label}: 白名单外宿主导入 env.${imp.name}`);
  }
}

/** 载体统一导出契约（对齐 carriers/hostABI.ts 与 C fixture） */
function assertHostExports(info, label) {
  for (const name of ['memory', 'mc_plugin_abi', '_start', 'mc_hook', '_dispose']) {
    if (!info.names.includes(name)) fail(`${label}: 缺少导出 ${name}`);
  }
}

/** 编译层服务清单校验：清单声明的每个方法必须真实存在于模块导出 */
function assertServiceManifest(manifest, modulesByName, label) {
  if (!Array.isArray(manifest.services)) fail(`${label}: services 必须是数组`);
  for (const svc of manifest.services) {
    if (typeof svc.id !== 'string' || !/^[a-z0-9][a-z0-9._:-]{1,63}$/i.test(svc.id)) {
      fail(`${label}: 非法服务 id ${String(svc.id)}`);
    }
    const mod = modulesByName.get(svc.moduleId);
    if (!mod) fail(`${label}: 服务 ${svc.id} 引用未知模块 ${svc.moduleId}`);
    if (!Array.isArray(svc.methods) || svc.methods.length === 0) fail(`${label}: 服务 ${svc.id} 未声明 methods`);
    const seen = new Set();
    for (const m of svc.methods) {
      if (typeof m.name !== 'string' || !/^[A-Za-z_][\w$]*$/.test(m.name))
        fail(`${label}: 服务 ${svc.id} 非法方法名 ${String(m.name)}`);
      if (seen.has(m.name)) fail(`${label}: 服务 ${svc.id} 方法重名 ${m.name}`);
      seen.add(m.name);
      if (!Number.isInteger(m.args) || m.args < 0 || m.args > 16)
        fail(`${label}: 服务 ${svc.id}.${m.name} 参数个数非法 ${m.args}`);
      if (!mod.names.includes(m.export))
        fail(`${label}: 服务 ${svc.id}.${m.name} 声明的导出 ${m.export} 不存在于 ${svc.moduleId}`);
    }
  }
}

/** 实例化探针：验证 ABI 数值契约（mc_plugin_abi=1 / 指纹 / 计算可调用） */
function smoke(label, bytes, { host }) {
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  let inst;
  if (host) {
    const env = {};
    for (const imp of imports) {
      env[imp.name] = () => {
        if (imp.name === 'mc_ext_register') return 1;
        if (imp.name === 'mc_rand') return 0.5;
        if (imp.name === 'mc_world_set') return 0;
        return undefined;
      };
    }
    inst = new WebAssembly.Instance(mod, { env });
    const abi = inst.exports.mc_plugin_abi();
    if (abi !== 1) fail(`${label}: mc_plugin_abi()=${abi}，期望 1`);
    inst.exports._start();
    inst.exports.mc_hook(1, 7, 9, 0, 0);
    inst.exports._dispose();
  } else {
    inst = new WebAssembly.Instance(mod, {});
    const fp = inst.exports.mc_rust_fingerprint();
    if (fp !== 0x52555354) fail(`${label}: 指纹 0x${fp.toString(16)}，期望 0x52555354（RUST）`);
    const h1 = inst.exports.mc_hash2(3, 7, 2026);
    const h2 = inst.exports.mc_hash2(3, 7, 2026);
    if (h1 !== h2) fail(`${label}: mc_hash2 不确定性`);
  }
  const pages = inst.exports.memory.buffer.byteLength / 65536;
  if (pages > MODULE_LIMITS.maxMemoryPages) fail(`${label}: 内存 ${pages} 页超过上限 ${MODULE_LIMITS.maxMemoryPages}`);
  return { pages };
}

// ---- 主流程 ----

const checkOnly = process.argv.includes('--check');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const crateName = (p) => p.replace(/-/g, '_');
const targets = [
  { crate: 'calc', wasm: `mc_${crateName('rust-v2-calc')}.wasm`, host: false },
  { crate: 'host', wasm: `mc_${crateName('rust-v2-host')}.wasm`, host: true },
];

if (!checkOnly) {
  try {
    execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], {
      cwd: crateRoot,
      stdio: 'inherit',
    });
  } catch (e) {
    fail(`cargo 编译失败：${e.message}`);
  }
}

/** label → { bytes, info } */
const built = new Map();
for (const t of targets) {
  const wasmPath = path.join(crateRoot, 'target', 'wasm32-unknown-unknown', 'release', t.wasm);
  let bytes;
  if (checkOnly) {
    // --check：从已内联 TS 反解 base64，不依赖 cargo
    const ts = readFileSync(outTs, 'utf8');
    const m = ts.match(
      new RegExp(`export const ${t.crate === 'calc' ? 'RUST_CALC' : 'RUST_HOST'}_BASE64 =\\s*'([^']+)'`),
    );
    if (!m) fail(`--check: rustV2Binary.ts 缺少 ${t.crate} 的 base64 常量`);
    bytes = unb64(m[1]);
  } else {
    if (!existsSync(wasmPath)) fail(`缺少产物 ${wasmPath}（cargo build 是否成功？）`);
    bytes = readFileSync(wasmPath);
  }
  const info = inspect(bytes, t.crate);
  if (t.host) {
    assertHostImports(info, t.crate);
    assertHostExports(info, t.crate);
  } else {
    assertZeroImports(info, t.crate);
  }
  const { pages } = smoke(t.crate, bytes, { host: t.host });
  built.set(`rust-v2:${t.crate}`, { bytes, info, pages });
  console.log(
    `[rust-plugin-v2] ${t.crate}: ${bytes.length} 字节 / ${info.imports.length} imports / ${info.exports.length} exports / ${pages} 页`,
  );
}

// 编译层服务清单 ↔ 实际导出
const modulesByName = new Map();
for (const svc of manifest.services) {
  const mod = built.get(svc.moduleId);
  if (mod) modulesByName.set(svc.moduleId, mod.info);
}
assertServiceManifest(manifest, modulesByName, 'manifest');

if (checkOnly) {
  // 清单内联副本也必须与源文件一致（防手工漂移）
  const ts = readFileSync(outTs, 'utf8');
  const embedded = ts.match(/export const RUST_V2_SERVICES = (\[[\s\S]*?\n\]) as const;/);
  if (!embedded) fail('--check: rustV2Binary.ts 缺少 RUST_V2_SERVICES');
  // 内联数组由 JSON.stringify 生成，是标准 JSON，直接 parse 即可（无需 eval）
  let fromTs;
  try {
    fromTs = JSON.parse(embedded[1]);
  } catch {
    fail('--check: RUST_V2_SERVICES 不是合法 JSON');
  }
  const norm = (v) => JSON.stringify(v, null, 2);
  if (norm(fromTs) !== norm(manifest.services))
    fail('--check: RUST_V2_SERVICES 与 native/rust-plugin-v2/services/manifest.json 不一致');
  console.log('[rust-plugin-v2] --check 通过：已内联产物与服务清单均合规');
  process.exit(0);
}

const calcB64 = b64(built.get('rust-v2:calc').bytes);
const hostB64 = b64(built.get('rust-v2:host').bytes);
const servicesLiteral = JSON.stringify(manifest.services, null, 2);

const ts = `/**
 * 自动生成：Rust 插件 V2 的 base64 内联与编译层服务清单（CI 不需要 Rust 工具链）。
 * 源：native/rust-plugin-v2/{calc,host} + native/rust-plugin-v2/services/manifest.json
 * 由 scripts/build-rust-plugin-v2.mjs 生成，请勿手工编辑。
 */
export const RUST_CALC_BASE64 =
  '${calcB64}';
export const RUST_HOST_BASE64 =
  '${hostB64}';

/** 编译层服务注册清单：WASM 提供的服务集合在构建期固定，运行时只消费不增改 */
// biome-ignore format: 内联清单保持 JSON 双引号格式，供 --check 用 JSON.parse 与源清单做结构比对
export const RUST_V2_SERVICES = ${servicesLiteral} as const;

export type RustV2ServiceMethod = (typeof RUST_V2_SERVICES)[number]['methods'][number];
export type RustV2ServiceDecl = (typeof RUST_V2_SERVICES)[number];
`;
writeFileSync(outTs, ts, 'utf8');
console.log(
  `[rust-plugin-v2] 已生成 src/plugins/rustV2/rustV2Binary.ts（calc ${calcB64.length} B64 / host ${hostB64.length} B64）`,
);
