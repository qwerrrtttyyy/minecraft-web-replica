#!/usr/bin/env node
/**
 * mod 分发层静态校验（P2）。照 `scripts/check-ci-suites.mjs` 的写法：
 * 纯函数入口 + 自检 + 只在作为入口执行时跑 `main()`。
 *
 * 校验项（任一不满足即 exit 1）：
 *   1. `mods/<dir>/mod.json` 合法 JSON、必填字段齐全（`validateModManifest`）
 *   2. id 格式合法、与目录名一致、全局不重复
 *   3. 所有内容名带 `<modid>:` 前缀（override 目标除外）
 *   4. permissions 全部在 13 项白名单内
 *   5. blocks 引用的 tile 都在本 mod 的 tiles 里；tile 本身要过 `TileSpec` 校验
 *   6. overrides 的字段名合法、目标存在于内置 / 其它 mod 的内容名中
 *   7. `src/plugins/generated.ts` 与重新生成的结果逐字节一致（防手改生成物）
 *   8. 图集容量预检：已用 + 全部 mod tile + 最低余量 ≤ ATLAS_CAPACITY
 *   9. 代码 mod 的 `entry`：文件存在且是普通文件，入口只能 `import type` 自 `src/plugins/modApi`
 *
 * 自检会喂 11 组合成样本，确认校验逻辑本身没有静默失效。
 *
 * 注意：`validateModEntryImports` 是 lint 风格的源码扫描，不是安全边界
 * （正则字面量 / 模板字符串插值未做完整分析）；隔离依赖构建期静态打包与运行时权限。
 *
 * 运行：npm run check:mods（verify 与 CI 阶段 1 的 gate）
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODS_DIR, renderModsSource, scanMods } from './generate-mods.mjs';
import { ATLAS_CAPACITY, ATLAS_MIN_FREE_TILES, ATLAS_USED_TILES_BASELINE } from './mod-schema.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 统一模块路径：`/` 分隔，去掉可选 `.ts` / `.tsx` 后缀（只用于入口 import 边界比较） */
function normalizeModulePath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/\.(?:ts|tsx)$/, '');
}

/**
 * 入口源码的最小词法切分（只服务于 import 边界检查，不是完整 TS AST）：
 * 剔除 `//` / `/* *\/` 注释，字符串 / 模板字符串整体保留为 token，供提取 `from` 说明符；
 * 其余代码位置才能检测动态 `import(` 与 `require(`。
 */
function tokenizeEntrySource(source) {
  const tokens = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let value = '';
      while (i < n && source[i] !== quote) {
        if (source[i] === '\\') {
          value += source[i + 1] ?? '';
          i += 2;
        } else {
          value += source[i];
          i++;
        }
      }
      i++;
      tokens.push({ type: 'string', value });
      continue;
    }
    if (ch === '`') {
      i++;
      let value = '';
      while (i < n && source[i] !== '`') {
        if (source[i] === '\\') {
          value += source[i + 1] ?? '';
          i += 2;
        } else {
          value += source[i];
          i++;
        }
      }
      i++;
      tokens.push({ type: 'template', value });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++;
      tokens.push({ type: 'ident', value: source.slice(i, j) });
      i = j;
      continue;
    }
    tokens.push({ type: 'punct', value: ch });
    i++;
  }
  return tokens;
}

/** 在 import / export 声明里找 `from '...'` 的字符串说明符（跳过 { ... } 内部） */
function findFromSpecifier(tokens, start) {
  let braceDepth = 0;
  for (let j = start; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.type === 'punct' && t.value === ';') return null;
    if (t.type === 'punct' && t.value === '{') {
      braceDepth++;
      continue;
    }
    if (t.type === 'punct' && t.value === '}') {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (braceDepth === 0 && t.type === 'ident' && t.value === 'from' && tokens[j + 1]?.type === 'string') {
      return tokens[j + 1].value;
    }
    if (j > start && t.type === 'ident' && (t.value === 'import' || t.value === 'export')) return null;
  }
  return null;
}

/**
 * 校验单个代码 mod 入口的静态 import 边界，返回错误列表（空数组 = 通过）。
 *
 * 规则：入口只能 `import type ... from '<相对路径>'`，且该相对路径按**入口文件所在目录**
 * 解析后必须指向 `<projectRoot>/src/plugins/modApi`（允许省略或带 `.ts` / `.tsx` 后缀）。
 * 其余 `import` / `export ... from` / 动态 `import(` / `require(` 一律报错。
 *
 * @param {string} entryFile 入口文件绝对路径
 * @param {string} projectRoot 工程根绝对路径
 * @returns {string[]}
 */
export function validateModEntryImports(entryFile, projectRoot) {
  let source;
  try {
    source = readFileSync(entryFile, 'utf8');
  } catch (e) {
    return [`读取入口文件失败：${e.message}`];
  }
  const tokens = tokenizeEntrySource(source);
  const errors = [];
  const expected = normalizeModulePath(path.resolve(projectRoot, 'src/plugins/modApi'));
  const entryDir = path.dirname(entryFile);

  const checkTypeImportSpecifier = (specifier) => {
    if (!specifier.startsWith('.')) {
      errors.push(`只允许 import type 自 src/plugins/modApi（相对路径），收到 "${specifier}"`);
      return;
    }
    const resolved = normalizeModulePath(path.resolve(entryDir, specifier));
    if (resolved !== expected) {
      errors.push(`只允许 import type 自 src/plugins/modApi，收到解析到其它路径的 "${specifier}"`);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'ident') continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (prev?.type === 'punct' && prev.value === '.') continue;

    if (token.value === 'import') {
      if (next?.type === 'punct' && next.value === '.') continue; // import.meta
      if (next?.type === 'punct' && next.value === '(') {
        errors.push('不允许动态 import(...)');
        continue;
      }
      if (next?.type === 'string') {
        errors.push(`不允许副作用导入 "${next.value}"（入口只能 import type）`);
        continue;
      }
      const specifier = findFromSpecifier(tokens, i + 1);
      if (specifier === null) {
        errors.push('无法解析的 import 语句（入口只能 import type ... from ...）');
        continue;
      }
      if (!(next?.type === 'ident' && next.value === 'type')) {
        errors.push(`只允许 import type 语句，收到 "${specifier}"`);
        continue;
      }
      checkTypeImportSpecifier(specifier);
      continue;
    }

    if (token.value === 'require') {
      if (next?.type === 'punct' && next.value === '(') errors.push('不允许 require(...)');
      continue;
    }

    if (token.value === 'export') {
      const specifier = findFromSpecifier(tokens, i + 1);
      if (specifier !== null) errors.push(`不允许 export ... from "${specifier}"`);
    }
  }

  return errors;
}

/**
 * 校验 `modsDir` 下的全部 mod，返回错误列表（空数组 = 通过）。
 *
 * @param {string} modsDir
 * @param {{ root?: string, generatedPath?: string, usedTiles?: number }} [options]
 *   - `generatedPath` / `usedTiles` 可注入，自检用合成场景替换真实环境；
 *     `generatedPath` 缺省为 `<root>/src/plugins/generated.ts`
 * @returns {string[]}
 */
export function validateMods(modsDir, options = {}) {
  const projectRoot = options.root ?? path.dirname(modsDir);
  const generatedPath = options.generatedPath ?? path.join(projectRoot, 'src', 'plugins', 'generated.ts');
  const usedTiles = options.usedTiles ?? ATLAS_USED_TILES_BASELINE;
  const errors = [];

  const { entries, errors: scanErrors } = scanMods(modsDir, { root: projectRoot });
  errors.push(...scanErrors);

  // ---- 代码 mod 入口静态 import 边界 ----
  for (const entry of entries) {
    if (!entry.entryPath) continue;
    const entryFile = path.resolve(modsDir, entry.dir, entry.entryPath);
    for (const err of validateModEntryImports(entryFile, projectRoot)) {
      errors.push(`mods/${entry.dir}/${entry.entryPath}: ${err}`);
    }
  }

  // ---- 生成物同步 ----
  const expected = renderModsSource(entries);
  let actual = null;
  try {
    actual = readFileSync(generatedPath, 'utf8');
  } catch {
    actual = null;
  }
  const rel = path.relative(projectRoot, generatedPath).split(path.sep).join('/');
  if (actual === null) errors.push(`生成物缺失：${rel}（跑 npm run generate:mods）`);
  else if (actual !== expected) {
    errors.push(`生成物与源不同步：${rel} 被手改，或新增 / 修改 mod 后没有重新生成（跑 npm run generate:mods）`);
  }

  // ---- 图集容量预检 ----
  const modTiles = entries.reduce((n, e) => n + Object.keys(e.manifest?.tiles ?? {}).length, 0);
  if (usedTiles + modTiles + ATLAS_MIN_FREE_TILES > ATLAS_CAPACITY) {
    errors.push(
      `图集容量不足：已用 ${usedTiles} + mod ${modTiles} + 最低余量 ${ATLAS_MIN_FREE_TILES} > 容量 ${ATLAS_CAPACITY}（图集是 mod 内容的真天花板）`,
    );
  }

  return errors;
}

/** 在临时目录里搭一个最小工程：mods/<dir>/mod.json + src/plugins/generated.ts + 可选文件 */
function makeFixture(mods, generated, files = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-check-mods-'));
  for (const [name, manifest] of Object.entries(mods)) {
    const target = path.join(dir, 'mods', name);
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'mod.json'), JSON.stringify(manifest, null, 2), 'utf8');
  }
  if (generated !== undefined) {
    const file = path.join(dir, 'src', 'plugins', 'generated.ts');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, generated, 'utf8');
  }
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  return dir;
}

/** 一份最小的合法 mod（自检的基准样本） */
function validMod(overrides = {}) {
  return {
    id: 'probe',
    name: 'Probe',
    version: '1.0.0',
    permissions: ['blocks:register'],
    tiles: { 'probe:block': { base: '#808080' } },
    blocks: [{ name: 'probe:block', tiles: { top: 'probe:block' } }],
    ...overrides,
  };
}

/**
 * 自检：守卫本身不能静默失效。
 * 每组样本都在临时目录里真实落盘，跑的是与 `main()` 完全相同的 `validateMods`。
 */
export function selfTest() {
  /** 合成样本：只给 manifest，生成物由 renderModsSource 直接渲染（与 scanMods 的产出一致） */
  const sample = (manifest, extra = {}) => ({
    mods: { probe: manifest },
    generated: renderModsSource([{ dir: 'probe', manifest }]),
    ...extra,
  });
  const entryManifest = validMod({ entry: 'src/index.ts' });
  const entryPath = 'src/index.ts';
  const entryGenerated = renderModsSource([{ dir: 'probe', manifest: entryManifest, entryPath }]);
  const cases = [
    {
      label: '合法 mod 不误报',
      build: () => sample(validMod()),
      expect: (errors) => errors.length === 0,
    },
    {
      label: '缺 id 能报出',
      build: () => sample(validMod({ id: undefined })),
      expect: (errors) => errors.some((e) => e.includes('id:')),
    },
    {
      label: '未知权限能报出',
      build: () => sample(validMod({ permissions: ['blocks:register', 'world:destroy'] })),
      expect: (errors) => errors.some((e) => e.includes('未知权限')),
    },
    {
      label: '引用未定义 tile 能报出',
      build: () => sample(validMod({ blocks: [{ name: 'probe:block', tiles: { top: 'probe:ghost' } }] })),
      expect: (errors) => errors.some((e) => e.includes('未定义的 tile')),
    },
    {
      label: 'override 目标不存在能报出',
      build: () => sample(validMod({ overrides: ['minecraft:definitely_not_a_block#food_value'] })),
      expect: (errors) => errors.some((e) => e.includes('目标不存在')),
    },
    {
      label: '生成物不同步能报出',
      build: () => ({ ...sample(validMod()), generated: '// 手改过的生成物\n' }),
      expect: (errors) => errors.some((e) => e.includes('不同步')),
    },
    {
      label: '图集超限能报出',
      build: () => sample(validMod(), { usedTiles: ATLAS_CAPACITY }),
      expect: (errors) => errors.some((e) => e.includes('图集容量不足')),
    },
    {
      label: '缺失 entry 能报出',
      build: () => sample(validMod({ entry: 'src/index.ts' })),
      expect: (errors) => errors.some((e) => e.includes('入口文件不存在')),
    },
    {
      label: 'entry 路径逃逸能报出',
      build: () => sample(validMod({ entry: '../escape.ts' })),
      expect: (errors) => errors.some((e) => e.includes('entry:')),
    },
    {
      label: '合法 entry import 不误报',
      build: () => ({
        mods: { probe: entryManifest },
        generated: entryGenerated,
        files: {
          'mods/probe/src/index.ts':
            "import type { ModCode } from '../../../src/plugins/modApi';\nexport default { setup() {} } satisfies ModCode;\n",
          'src/plugins/modApi.ts': 'export interface ModCode { setup(): void | (() => void) }\n',
        },
      }),
      expect: (errors) => errors.length === 0,
    },
    {
      label: '非法 entry import 能报出',
      build: () => ({
        mods: { probe: entryManifest },
        generated: entryGenerated,
        files: {
          'mods/probe/src/index.ts': "import { x } from '../../../src/world/blocks';\n",
          'src/plugins/modApi.ts': 'export interface ModCode { setup(): void | (() => void) }\n',
        },
      }),
      expect: (errors) => errors.some((e) => e.includes('mods/probe/src/index.ts:')),
    },
  ];

  const failed = [];
  for (const c of cases) {
    const fixture = c.build();
    const dir = makeFixture(fixture.mods, fixture.generated, fixture.files);
    let errors;
    try {
      errors = validateMods(path.join(dir, 'mods'), {
        root: dir,
        generatedPath: path.join(dir, 'src', 'plugins', 'generated.ts'),
        usedTiles: fixture.usedTiles,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    if (!c.expect(errors)) failed.push(c.label);
  }
  return failed;
}

function main() {
  console.log('mod 分发层静态校验');
  const selfFailed = selfTest();
  for (const label of selfFailed) console.error(`  ✗ 自检未通过：${label}`);
  if (selfFailed.length > 0) {
    console.error(`FAIL 守卫自检失败（${selfFailed.length} 项）：检查逻辑已失效，先修 scripts/check-mods.mjs`);
    process.exit(1);
  }
  console.log(
    '  ✓ 自检通过（11 项：合法样本 / 缺 id / 未知权限 / 未定义 tile / override 目标 / 生成物同步 / 图集超限 / 缺失 entry / entry 路径逃逸 / 合法 entry import / 非法 entry import）',
  );

  const { entries } = scanMods(MODS_DIR, { root });
  const errors = validateMods(MODS_DIR, { root });
  const modTiles = entries.reduce((n, e) => n + Object.keys(e.manifest?.tiles ?? {}).length, 0);
  console.log(
    `  ${entries.length} 个 mod · ${modTiles} tile · 图集余量 ${ATLAS_CAPACITY - ATLAS_USED_TILES_BASELINE - modTiles}/${ATLAS_CAPACITY}`,
  );
  if (errors.length > 0) {
    console.error(`FAIL mod 静态校验未通过（${errors.length} 项）：`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log('PASS mod 声明合法、生成物与源同步、图集容量充足');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
