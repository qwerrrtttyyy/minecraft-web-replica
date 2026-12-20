#!/usr/bin/env node
/**
 * 构建期 mod 扫描器：`mods/<modid>/mod.json` → `src/plugins/generated.ts`。
 *
 * 为什么是构建期生成而不是运行时加载：产物必须是**单文件** `dist/index.html`
 * （`file://` 直接可开），运行时加载只能靠 eval / Blob URL，与 CSP 和单文件目标冲突。
 * 静态 import 数组还能让 tree-shaking 与类型检查覆盖到 mod 数据。
 *
 * 生成物**提交进仓库**：可 diff、可 review，CI 用 `check:mods` 校验它与源同步。
 * 幂等：同一输入跑两次输出逐字节相同（生成顺序按 mod id 升序，不依赖 `readdir` 顺序；
 * 运行时启用 / 方块 id 分配按 priority 降序、同优先级 id 升序，见 `src/plugins/codeMod.ts`）。
 *
 * 用法：
 *   node scripts/generate-mods.mjs      # = npm run generate:mods（build 前自动执行）
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectBuiltinNames, validateModManifest } from './mod-schema.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

export const MODS_DIR = path.join(root, 'mods');
export const GENERATED_FILE = path.join(root, 'src', 'plugins', 'generated.ts');

/**
 * 扫描 mod 目录并校验。
 *
 * @param {string} modsDir
 * @param {{ root?: string }} [options]
 * @returns {{ entries: { dir: string, manifest: any, entryPath?: string }[], errors: string[] }}
 */
export function scanMods(modsDir, options = {}) {
  const projectRoot = options.root ?? path.dirname(modsDir);
  const errors = [];
  const entries = [];
  if (!existsSync(modsDir)) return { entries, errors };

  const knownNames = collectBuiltinNames(projectRoot);
  const dirs = readdirSync(modsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dir of dirs) {
    const file = path.join(modsDir, dir, 'mod.json');
    if (!existsSync(file)) {
      errors.push(`mods/${dir}: 缺少 mod.json`);
      continue;
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      errors.push(`mods/${dir}/mod.json: JSON 解析失败（${e.message}）`);
      continue;
    }
    const manifestErrors = validateModManifest(manifest, { expectedId: dir, knownNames });
    for (const err of manifestErrors) {
      errors.push(`mods/${dir}/mod.json → ${err}`);
    }

    let entryPath;
    const rawEntry = manifest?.entry;
    // manifest 已校验过 entry 是合法相对路径时才做文件系统检查（非法路径已由上面报错拦截）
    if (typeof rawEntry === 'string' && rawEntry.length > 0 && !manifestErrors.some((e) => e.startsWith('entry:'))) {
      const modDirAbs = path.resolve(modsDir, dir);
      const resolved = path.resolve(modDirAbs, rawEntry);
      if (!resolved.startsWith(modDirAbs + path.sep)) {
        errors.push(`mods/${dir}/mod.json → entry: 路径逃逸出 mod 目录 "${rawEntry}"`);
      } else if (!existsSync(resolved)) {
        errors.push(`mods/${dir}/mod.json → entry: 入口文件不存在 "${rawEntry}"`);
      } else {
        let stat = null;
        try {
          stat = statSync(resolved);
        } catch (e) {
          errors.push(`mods/${dir}/mod.json → entry: 无法读取入口路径 "${rawEntry}"（${e.message}）`);
        }
        if (stat) {
          if (!stat.isFile()) {
            errors.push(`mods/${dir}/mod.json → entry: 入口路径不是文件 "${rawEntry}"`);
          } else {
            entryPath = rawEntry;
          }
        }
      }
    }
    entries.push(entryPath === undefined ? { dir, manifest } : { dir, manifest, entryPath });
  }

  // id 唯一 + 排序稳定（生成的顺序决定 mod 方块 id 的分配顺序，必须与目录枚举顺序无关）
  const seen = new Map();
  for (const entry of entries) {
    const id = entry.manifest?.id;
    if (typeof id !== 'string') continue;
    if (seen.has(id)) errors.push(`mod id 重复: ${id}（mods/${seen.get(id)} 与 mods/${entry.dir}）`);
    else seen.set(id, entry.dir);
  }
  entries.sort((a, b) => String(a.manifest?.id ?? a.dir).localeCompare(String(b.manifest?.id ?? b.dir), 'en'));

  // 跨 mod 的内容名冲突：同名方块 / 配方会让注册期抛错，构建期就该拦
  const blockOwners = new Map();
  const recipeOwners = new Map();
  const tileOwners = new Map();
  for (const { dir, manifest } of entries) {
    for (const name of Object.keys(manifest?.tiles ?? {})) claim(tileOwners, name, dir, errors, 'tile');
    for (const block of manifest?.blocks ?? []) claim(blockOwners, block?.name, dir, errors, '方块');
    for (const recipe of manifest?.recipes ?? []) claim(recipeOwners, recipe?.id, dir, errors, '配方');
  }

  return { entries, errors };
}

function claim(owners, name, dir, errors, kind) {
  if (typeof name !== 'string') return;
  const prev = owners.get(name);
  if (prev && prev !== dir) errors.push(`${kind}名冲突: ${name}（mods/${prev} 与 mods/${dir}）`);
  else owners.set(name, dir);
}

/** 把一份 manifest 缩进成数组元素（JSON 风格，保持作者书写顺序，不做键重排） */
function indent(manifest) {
  return JSON.stringify(manifest, null, 2)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
}

/** 渲染 generated.ts 全文（纯函数：同输入必然同输出） */
export function renderModsSource(entries) {
  const body =
    entries.length === 0
      ? 'export const modManifests: ModManifest[] = [];'
      : `export const modManifests: ModManifest[] = [\n${entries.map((e) => indent(e.manifest)).join(',\n')},\n];`;

  // 只有扫描阶段确认过入口文件合法的 mod 才生成静态 import；序号按 entries 中代码 mod 递增
  const codeBindings = [];
  for (const [index, entry] of entries.entries()) {
    if (typeof entry.entryPath !== 'string' || entry.entryPath.length === 0) continue;
    const entryWithoutExt = entry.entryPath.replace(/\.ts$/, '').split(/[\\/]/).join('/');
    const modDir = String(entry.dir).split(/[\\/]/).join('/');
    codeBindings.push({
      index,
      binding: `modEntry${codeBindings.length}`,
      specifier: `../../mods/${modDir}/${entryWithoutExt}`,
    });
  }

  const importLines = [
    "import type { ModManifest } from '../core/modManifest';",
    "import type { PluginDefinition } from '../services/plugins';",
    "import { compileDataMod } from './dataMod';",
  ];
  if (codeBindings.length > 0) importLines.push("import { compileCodeMod } from './codeMod';");
  for (const binding of codeBindings) {
    importLines.push(`import ${binding.binding} from '${binding.specifier}';`);
  }

  const modPlugins =
    codeBindings.length === 0
      ? 'export const modPlugins: PluginDefinition[] = modManifests.map((m) => compileDataMod(m));'
      : `export const modPlugins: PluginDefinition[] = modManifests.map((m, index) => {
  switch (index) {
${codeBindings
  .map((binding) => `    case ${binding.index}:\n      return compileCodeMod(m, ${binding.binding});`)
  .join('\n')}
    default:
      return compileDataMod(m);
  }
});`;

  return `/**
 * 此文件由 scripts/generate-mods.mjs 生成，请勿手工编辑。
 *
 * 源：mods/<modid>/mod.json（生成顺序按 mod id 升序；运行时启用 / 方块 id 分配按 priority 降序、同优先级 id 升序）
 * 重新生成：npm run generate:mods（npm run build 前由 prebuild 自动执行）
 * 校验：npm run check:mods（生成物与源不同步即失败）
 *
 * 本文件不参与 biome 格式检查：内容是 JSON 序列化结果，格式化只会让 diff 变噪声。
 */
${importLines.join('\n')}

/** 构建期扫描到的 mod 声明 */
${body}

/**
 * 供组装根注册的插件定义：代码 mod 由 compileCodeMod 合并声明数据与入口 setup，
 * 其余由 compileDataMod 按 tile → block → 配方 → 熔炼 → 燃料 → 食物 → 可燃表 的固定顺序合成。
 */
${modPlugins}
`;
}

/** 扫描 + 渲染（`check:mods` 用它判断生成物是否与源同步） */
export function generateModsSource(modsDir, options = {}) {
  const { entries, errors } = scanMods(modsDir, options);
  return { source: renderModsSource(entries), errors, entries };
}

function main() {
  const { source, errors, entries } = generateModsSource(MODS_DIR);
  if (errors.length > 0) {
    console.error(`[mods] 扫描失败（${errors.length} 项）：`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const tiles = entries.reduce((n, e) => n + Object.keys(e.manifest?.tiles ?? {}).length, 0);
  const blocks = entries.reduce((n, e) => n + (e.manifest?.blocks?.length ?? 0), 0);
  const prev = existsSync(GENERATED_FILE) ? readFileSync(GENERATED_FILE, 'utf8') : null;
  if (prev === source) {
    console.log(`[mods] ${entries.length} 个 mod（${blocks} 方块 / ${tiles} tile）· 生成物已是最新`);
    return;
  }
  writeFileSync(GENERATED_FILE, source, 'utf8');
  console.log(`[mods] ${entries.length} 个 mod（${blocks} 方块 / ${tiles} tile）→ src/plugins/generated.ts`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
