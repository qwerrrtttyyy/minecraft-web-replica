#!/usr/bin/env node
/**
 * 权限表一致性机械校验（H14，v1.6.6 起全量）：
 *
 * 1. WRITE_CAPABILITIES 里列出的每个 namespace.method 必须真实存在于
 *    src/api/CraftAPI.ts 的 interface —— 防止改名/删除后表格悄悄过期；
 * 2. 全部命名空间的每个白名单方法必须**显式分类**为 write / readonly：
 *    - write 必须被对应权限项覆盖，readonly 不得入表；
 *    - 未分类直接失败 —— 新增 API 方法时静默漏权会立刻被 CI 拦下
 *      （blocks 是唯一例外：不透明整段复制，register 单独门禁）。
 * 3. 顶层方法同样分类：受 WRITE_CAPABILITIES 覆盖，或列入 SAFE_TOP_LEVEL
 *    （无副作用 / 纯读，显式清单）。
 * 4. engine 视图：ENGINE_VIEW_KEYS 必须与 CraftAPI.EngineView 成员一致——
 *    引擎句柄（scene/renderer/camera/systems）与写入口一旦被加进视图会失败。
 *
 * 纯静态文本解析，无任何依赖；接入 npm run verify 后缺项即 CI 失败。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const craftSrc = fs.readFileSync(path.join(root, 'src/api/CraftAPI.ts'), 'utf8');
const pluginSrc = fs.readFileSync(path.join(root, 'src/services/plugins/PluginService.ts'), 'utf8');

const fails = [];

// ---- 解析 CraftAPI interface：namespace → 方法名集合（逐行，遇 } 回退到顶层） ----
const apiMembers = new Map(); // ns 字符串或 null（顶层）→ Set(方法名)
function parseInterface(src, startMarker) {
  const members = new Map();
  const start = src.indexOf(startMarker);
  if (start < 0) return null;
  let ns = null;
  for (const line of src.slice(start).split('\n')) {
    const nsStart = line.match(/^\s{2}([A-Za-z_$][\w$]*)\s*[?:]?\s*:\s*\{/);
    const topMethod = line.match(/^\s{2}([A-Za-z_$][\w$]*)\s*[?:]?\s*[<(:]/);
    const nsMethod = line.match(/^\s{4}([A-Za-z_$][\w$]*)\s*[?:]?\s*[<(:]/);
    const nsEnd = /^\s{2}\};?,?\s*$/;
    if (nsStart) {
      ns = nsStart[1];
      if (!members.has(ns)) members.set(ns, new Set());
      // 单行命名空间（如 `tnt: { ignite(...): void };`）：同行 `{` 后的成员也算
      for (const m of line.slice(line.indexOf('{') + 1).matchAll(/([A-Za-z_$][\w$]*)\s*[?:]?\s*[<(]/g)) {
        members.get(ns).add(m[1]);
      }
    } else if (nsEnd.test(line)) {
      ns = null;
    } else if (ns !== null && nsMethod) {
      members.get(ns).add(nsMethod[1]);
    } else if (ns === null && topMethod) {
      if (!members.has(null)) members.set(null, new Set());
      members.get(null).add(topMethod[1]);
    }
    if (line.startsWith('}') && !nsEnd.test(line)) break;
  }
  return members;
}
const parsed = parseInterface(craftSrc, 'export interface CraftAPI {');
if (!parsed) {
  console.error('FAIL：未找到 export interface CraftAPI');
  process.exit(1);
}
for (const [k, v] of parsed) apiMembers.set(k, v);

// ---- 解析 EngineView interface 成员（只读标量字段；成员是 4 空格缩进的 readonly 属性）----
const evStart = craftSrc.indexOf('export interface EngineView {');
const evEnd = evStart >= 0 ? craftSrc.indexOf('\n}', evStart) : -1;
if (evStart < 0 || evEnd < 0) {
  console.error('FAIL：未找到 export interface EngineView');
  process.exit(1);
}
const engineViewMembers = new Set();
for (const line of craftSrc.slice(evStart, evEnd).split('\n')) {
  const m = line.match(/^\s*readonly\s+([A-Za-z_$][\w$]*)\s*:/);
  if (m) engineViewMembers.add(m[1]);
}

// ---- 解析 WRITE_CAPABILITIES：permission → [ns|null, method] 路径（支持单元素顶层路径）----
const tableStart = pluginSrc.indexOf('WRITE_CAPABILITIES');
const tableEnd = pluginSrc.indexOf('\n};', tableStart);
if (tableStart < 0 || tableEnd < 0) {
  console.error('FAIL：未找到 WRITE_CAPABILITIES');
  process.exit(1);
}
const listed = new Map(); // permission → paths
let currentPerm = null;
for (const line of pluginSrc.slice(tableStart, tableEnd).split('\n')) {
  const perm = line.match(/^\s*'([\w:]+)'\s*:\s*\[/);
  if (perm) currentPerm = perm[1];
  if (!currentPerm) continue;
  for (const m of line.matchAll(/\[\s*'([A-Za-z_$][\w$]*)'(?:\s*,\s*'([A-Za-z_$][\w$]*)')?\s*\]/g)) {
    // ['a','b'] = 命名空间 a 的方法 b；['x'] = 顶层方法 x
    const arr = listed.get(currentPerm) ?? [];
    arr.push(m[2] ? [m[1], m[2]] : [null, m[1]]);
    listed.set(currentPerm, arr);
  }
}

// ---- 解析数组常量字面量（API_TOP_LEVEL / SAFE_TOP_LEVEL）----
function parseStringArray(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return null;
  const end = src.indexOf(']', start);
  if (end < 0) return null;
  return [...src.slice(start, end).matchAll(/'([^']+)'/g)].map((m) => m[1]);
}
const topLevel = parseStringArray(pluginSrc, 'const API_TOP_LEVEL = [');
const safeTop = parseStringArray(pluginSrc, 'const SAFE_TOP_LEVEL = [');
const engineKeys = parseStringArray(pluginSrc, 'const ENGINE_VIEW_KEYS = [');
if (!topLevel || !safeTop || !engineKeys) {
  console.error('FAIL：未找到 API_TOP_LEVEL / SAFE_TOP_LEVEL / ENGINE_VIEW_KEYS');
  process.exit(1);
}

// ---- 校验 1：表里的每个路径必须在 CraftAPI 上真实存在 ----
for (const [perm, paths] of listed) {
  for (const [n, method] of paths) {
    const set = n === null ? apiMembers.get(null) : apiMembers.get(n);
    if (!set || !set.has(method)) {
      fails.push(`${perm}: ['${n ?? '<top>'}', '${method}'] 在 CraftAPI interface 中不存在（表格过期）`);
    }
  }
}

// ---- 校验 2：全命名空间白名单方法分类（写 / 只读二选一，未分类即失败） ----
// perm 为 null 表示该命名空间没有写能力（全部只读）；blocks 走 OPAQUE 整段，
// register 由 scopeAPI 单独门禁，故跳过分类（见 scopeAPI 注释）。
const NAMESPACE_CLASSES = {
  events: { perm: null, write: [], readonly: ['scope', 'stats', 'onAny', 'waitFor'] },
  plugins: {
    perm: 'plugins:manage',
    write: ['register', 'enable', 'disable', 'unload', 'reload', 'enableAll', 'install'],
    readonly: ['list', 'get', 'stats', 'findByCapability'],
  },
  wasm: {
    perm: 'wasm:use',
    write: ['setEnabled', 'call', 'callModule', 'registerModule', 'unregisterModule'],
    readonly: ['status', 'stats', 'benchmark', 'listModules'],
  },
  extensions: { perm: null, write: [], readonly: ['points', 'stats', 'has', 'list'] },
  botany: {
    perm: 'botany:register',
    write: ['registerPlant', 'unregisterPlant', 'registerRule', 'unregisterRules', 'pollinate'],
    readonly: ['listRules', 'stats', 'nearestFlower', 'isFlower'],
  },
  diagnostics: { perm: null, write: [], readonly: ['run', 'last'] },
  world: {
    perm: 'world:write',
    write: ['setBlock', 'decorate'],
    readonly: [
      'seed',
      'getBlock',
      'getGenPayload',
      'surfaceHeight',
      'biomeAt',
      'terrain',
      'raycast',
      'info',
      'canonical',
      'distance',
      'latitude',
    ],
  },
  player: {
    perm: 'player:write',
    write: ['teleport', 'setFly', 'setCamera', 'break', 'place'],
    readonly: ['position', 'selectedBlock'],
  },
  time: { perm: 'time:write', write: ['set', 'setDayLength'], readonly: ['get', 'text'] },
  entities: { perm: 'world:write', write: ['spawn'], readonly: ['list'] },
  tnt: { perm: 'world:write', write: ['ignite'], readonly: [] },
  save: {
    perm: 'save:write',
    write: ['export', 'import', 'exportFile', 'importFile', 'setProvider'],
    readonly: [],
  },
  settings: {
    perm: 'settings:write',
    write: [
      'renderDistance',
      'sensitivity',
      'fov',
      'sound',
      'volume',
      'music',
      'musicVolume',
      'invertY',
      'quality',
      'particles',
      'viewBob',
      'autoJump',
      'touchSensitivity',
      'debugOverlay',
      'greedy',
      'mesherThreads',
      'autosaveInterval',
      'importOptions',
    ],
    readonly: ['exportOptions'],
  },
  input: {
    perm: 'settings:write',
    write: ['setBinding', 'resetBindings'],
    readonly: ['getBinding', 'gamepadConnected'],
  },
  survival: {
    perm: 'player:write',
    write: ['setMode', 'respawn', 'give', 'damage', 'heal'],
    readonly: ['mode', 'health', 'hunger', 'saturation', 'warmth', 'breath', 'count', 'inventory'],
  },
  engine: { perm: null, write: [], readonly: null }, // null = 动态取 ENGINE_VIEW_KEYS
};
for (const [n, cls] of Object.entries(NAMESPACE_CLASSES)) {
  // engine 是 `engine: EngineView` 顶层属性（非内联对象），成员以 ENGINE_VIEW_KEYS 为准
  const methods = n === 'engine' ? new Set(engineKeys) : apiMembers.get(n);
  if (!methods) {
    fails.push(`命名空间 ${n} 在 CraftAPI interface 中不存在`);
    continue;
  }
  const readonly = new Set(cls.readonly === null ? engineKeys : cls.readonly);
  const write = new Set(cls.write);
  const covered = cls.perm
    ? new Set((listed.get(cls.perm) ?? []).filter((p) => p[0] === n).map((p) => p[1]))
    : new Set();
  for (const name of methods) {
    if (write.has(name)) {
      if (cls.perm === null) fails.push(`${n}.${name} 归类为写能力但没有对应权限项`);
      else if (!covered.has(name)) fails.push(`${n}.${name} 是写入口但未列入 ${cls.perm}`);
    } else if (readonly.has(name)) {
      if (covered.has(name)) fails.push(`${n}.${name} 是只读能力但被误列入 ${cls.perm}`);
    } else {
      fails.push(`${n}.${name} 未在权限表校验中分类（写集合 / 只读集合二选一）`);
    }
  }
  // 分类清单不得包含白名单外的名字（防止分类过期后静默失效）
  for (const name of [...write, ...readonly]) {
    if (!methods.has(name)) fails.push(`${n}.${name} 在分类清单中但不在 CraftAPI interface 里`);
  }
}

// ---- 校验 3：顶层方法分类（挂权限或列入 SAFE_TOP_LEVEL） ----
const topCovered = new Set(
  [...listed.values()]
    .flat()
    .filter((p) => p[0] === null)
    .map((p) => p[1]),
);
for (const name of topLevel) {
  if (topCovered.has(name)) continue;
  if (safeTop.includes(name)) continue;
  fails.push(`顶层方法 ${name} 既不受 WRITE_CAPABILITIES 约束也不在 SAFE_TOP_LEVEL 中（顶层漏权）`);
}
for (const name of safeTop) {
  if (!topLevel.includes(name)) fails.push(`SAFE_TOP_LEVEL 的 ${name} 不在 API_TOP_LEVEL 中（清单漂移）`);
  if (topCovered.has(name)) fails.push(`SAFE_TOP_LEVEL 的 ${name} 同时被权限表覆盖（口径矛盾）`);
}
// 权限表里的顶层路径必须出现在 API_TOP_LEVEL 白名单内（否则挂了不可见方法）
for (const name of topCovered) {
  if (!topLevel.includes(name)) fails.push(`权限表的顶层路径 ${name} 不在 API_TOP_LEVEL 白名单中`);
}

// ---- 校验 4：engine 视图与 EngineView interface 双向一致 ----
const keySet = new Set(engineKeys);
for (const k of keySet) {
  if (!engineViewMembers.has(k)) fails.push(`ENGINE_VIEW_KEYS 的 ${k} 不在 CraftAPI.EngineView 中`);
}
for (const k of engineViewMembers) {
  if (!keySet.has(k)) fails.push(`EngineView.${k} 未列入 ENGINE_VIEW_KEYS（插件将看不到该字段）`);
}

if (fails.length) {
  console.error('权限表校验 FAIL：\n' + fails.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}
console.log(
  `权限表校验通过：${[...listed.values()].flat().length} 条权限路径 · ` +
    `${Object.keys(NAMESPACE_CLASSES).length} 个命名空间全量分类 · 顶层 ${topLevel.length} 项已分类`,
);
