#!/usr/bin/env node
/**
 * 依赖方向 / 插件边界 / 装配根体量 机检门禁（对应 ARC-001 / ARC-003 / ARC-005）。
 *
 * 背景：这三条 MUST 此前只是散文条文，违反与否全靠人肉 review——`npm run verify`
 * 全绿也可能是错的。本脚本把其中「能用相对导入机械判定」的部分钉死，作为回归护栏。
 *
 * 检查项：
 *  1. 插件边界（ARC-003）
 *     - 外部插件（`src/plugins/` 下非 `builtin/`：example / rustV2 / dataMod / generated）
 *       不得**值**依赖引擎业务模块，只能依赖 `services`（契约层）与 `core`（内核）。
 *     - 内置插件（`builtin/`）是随引擎分发的默认特性、属引擎代码，其内部依赖面
 *       冻结在 `BUILTIN_INTERNAL_BASELINE`：改动即 FAIL（新增 = 泄漏，不再用 = 基线过期）。
 *     - 任何插件都不得依赖装配根（`bootstrap` / `main`）。
 *  2. 依赖方向（ARC-001）
 *     - 装配根是顶层：只有 `src/bootstrap/` 内部可互相 import，其它源码不得反向
 *       import `bootstrap`（含类型导入），也不得 import `main`。
 *     - `services` 是装配根之下的一层，不得**值**依赖其上的 `api`（只允许类型导入，
 *       因为 `CraftAPI` 是插件契约的一部分）。
 *  3. 装配根体量（ARC-005）
 *     - `src/main.ts` 与 `src/bootstrap/*.ts` 只做装配，设行数预算；超预算即 FAIL
 *       （把业务逻辑 / 数值表往装配根塞会先撞这条线）。
 *
 * 判定口径：`import type …` 与 `import { type X, Y }` 里的纯类型成员在编译期被擦除，
 * 不产生运行时耦合，一律不计入「依赖」。只统计会产生运行时代码依赖的导入与再导出。
 *
 * 运行：npm run check:imports（verify / CI 的 gate 阶段）
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'src');

/** 业务模块根目录（相对 src/）：插件不得值依赖它们 */
const BUSINESS_ROOTS = [
  'world',
  'player',
  'entity',
  'gfx',
  'ui',
  'audio',
  'save',
  'ai',
  'input',
  'photo',
  'diagnostics',
];

/** 外部插件（非内置）允许值依赖的根目录 */
const PLUGIN_ALLOWED_ROOTS = ['core', 'services'];

/**
 * 内置插件内部依赖面基线：文件（相对 builtin/）→ 允许值依赖的业务模块根。
 * 内置插件是引擎自带特性，允许触达内部实现；此表把「当前已经存在的耦合」冻结，
 * 任何新增都必须在 review 里显式讨论（改这条基线）——而不是悄悄长出来。
 * 值依赖落空（基线登记了却不再用）同样 FAIL，保证基线与代码同步收缩。
 */
const BUILTIN_INTERNAL_BASELINE = {
  'armor.ts': ['player'],
  'armorPanel.ts': ['player'],
  'autosave.ts': ['world'],
  'botanyContent.ts': ['world'],
  'botanyExpansion.ts': ['world'],
  'hudFeedback.ts': ['player', 'world'],
  'multiplayer.ts': ['entity', 'player', 'ui'],
  'tools.ts': ['player'],
};

/** 装配根体量预算（ARC-005）：只做装配，业务逻辑应下沉 */
const MAIN_BUDGET = 30;
const BOOTSTRAP_FILE_BUDGET = 2000;
const BOOTSTRAP_TOTAL_BUDGET = 6000;

// ---------------------------------------------------------------------------
// 静态分析
// ---------------------------------------------------------------------------

/** `{ type A, B }` / `{ A }` / `* as ns` / default 绑定里是否含运行时常量 */
function hasValueBinding(bindings) {
  const text = bindings.trim();
  if (!text.startsWith('{')) return true; // default / namespace / `*` 绑定
  const inner = text.slice(1, text.lastIndexOf('}'));
  return inner.split(',').some((part) => {
    const p = part.trim();
    return p.length > 0 && !p.startsWith('type ');
  });
}

/** 抽取值导入 / 值再导出的模块说明符（`import type` 与 `type` 成员不计） */
export function valueImportSpecifiers(text) {
  const specs = [];
  for (const m of text.matchAll(/(?:^|\n)[ \t]*import\s+'([^']+)'/g)) specs.push(m[1]);
  const fromImport = /(?:^|\n)[ \t]*import\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)'/g;
  for (const m of text.matchAll(fromImport)) {
    if (m[1]) continue;
    if (hasValueBinding(m[2])) specs.push(m[3]);
  }
  const fromExport = /(?:^|\n)[ \t]*export\s+(type\s+)?([\s\S]*?)\s+from\s+'([^']+)'/g;
  for (const m of text.matchAll(fromExport)) {
    if (m[1]) continue;
    if (hasValueBinding(m[2])) specs.push(m[3]);
  }
  return specs;
}

/** 说明符 → src 下的顶层根目录名（`../../bootstrap/x` → `bootstrap`）；越界返回 null */
function rootOf(spec, rel) {
  if (!spec.startsWith('.')) return null;
  const abs = path.resolve(root, path.dirname(rel), spec);
  const inside = path.relative(SRC, abs).replace(/\\/g, '/');
  if (inside.startsWith('..')) return null;
  return inside.split('/')[0];
}

/** 递归收集 src 下的 .ts 文件 */
function tsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * 纯函数入口：喂 [{ rel, text, lines }] 返回问题列表（供真实扫描与自检共用）。
 * rel 形如 `src/plugins/builtin/armor.ts`。
 */
export function checkImports(entries) {
  const problems = [];

  for (const { rel, text, lines } of entries) {
    const imports = valueImportSpecifiers(text);
    const roots = new Set(imports.map((s) => rootOf(s, rel)).filter(Boolean));

    // 装配根是顶层：只有入口 main.ts 与装配根内部可 import bootstrap（类型导入同样禁止）
    if (!rel.startsWith('src/bootstrap/') && rel !== 'src/main.ts') {
      for (const spec of imports) {
        if (rootOf(spec, rel) === 'bootstrap') {
          problems.push(`${rel} 反向 import 装配根：'${spec}'（ARC-001）`);
        }
        if (path.resolve(root, path.dirname(rel), spec) === path.join(SRC, 'main.ts')) {
          problems.push(`${rel} import 入口 main.ts（ARC-001）`);
        }
      }
    }

    // services 不得值依赖其上的 api
    if (rel.startsWith('src/services/') && roots.has('api')) {
      problems.push(`${rel} 值依赖 api/（ARC-001：services 只能类型导入 CraftAPI 契约）`);
    }

    // 插件边界
    if (rel.startsWith('src/plugins/')) {
      const business = [...roots].filter((r) => BUSINESS_ROOTS.includes(r));
      if (rel.startsWith('src/plugins/builtin/')) {
        const name = path.basename(rel);
        const allowed = BUILTIN_INTERNAL_BASELINE[name] ?? [];
        for (const r of business) {
          if (!allowed.includes(r)) {
            problems.push(
              `${rel} 新触达内置插件依赖面 '${r}'（ARC-003）：改代码走 PluginContext，或显式扩基线`,
            );
          }
        }
        for (const r of allowed) {
          if (!business.includes(r)) {
            problems.push(`${rel} 基线登记了 '${r}' 但已不再使用（ARC-003）：从基线删除以保持同步`);
          }
        }
      } else {
        for (const r of business) {
          problems.push(
            `${rel}（外部插件）值依赖引擎内部模块 '${r}'（ARC-003）：只允许 ${PLUGIN_ALLOWED_ROOTS.join(' / ')}`,
          );
        }
      }
    }
  }

  // 装配根体量预算
  const bootstrap = entries.filter((e) => /^src\/bootstrap\/[^/]+\.ts$/.test(e.rel));
  const main = entries.find((e) => e.rel === 'src/main.ts');
  if (main && main.lines > MAIN_BUDGET) {
    problems.push(`src/main.ts 有 ${main.lines} 行，超出入口预算 ${MAIN_BUDGET} 行（ARC-005）`);
  }
  let total = 0;
  for (const e of bootstrap) {
    total += e.lines;
    if (e.lines > BOOTSTRAP_FILE_BUDGET) {
      problems.push(`${e.rel} 有 ${e.lines} 行，超出单文件预算 ${BOOTSTRAP_FILE_BUDGET} 行（ARC-005）`);
    }
  }
  if (total > BOOTSTRAP_TOTAL_BUDGET) {
    problems.push(`src/bootstrap/ 合计 ${total} 行，超出总预算 ${BOOTSTRAP_TOTAL_BUDGET} 行（ARC-005）`);
  }

  return problems;
}

/** 基线引用的文件必须存在（相对静态表，只对真实仓库有意义，不进 checkImports 纯函数） */
function baselineFilesExist(entries) {
  return Object.keys(BUILTIN_INTERNAL_BASELINE)
    .filter((name) => !entries.some((e) => e.rel === `src/plugins/builtin/${name}`))
    .map((name) => `依赖面基线引用了不存在的内置插件 ${name}（ARC-003）：同步删掉该条`);
}

// ---------------------------------------------------------------------------
// 自检：门禁本身不能静默失效
// ---------------------------------------------------------------------------
function selfTest() {
  const cases = [
    {
      label: '外部插件值依赖世界模块能报出',
      entries: [
        {
          rel: 'src/plugins/example/bad.ts',
          text: "import { World } from '../../world/world';\n",
          lines: 5,
        },
      ],
      expect: (p) => p.some((x) => x.includes('外部插件') && x.includes('world')),
    },
    {
      label: '纯类型导入不误报',
      entries: [
        {
          rel: 'src/plugins/example/ok.ts',
          text: "import type { World } from '../../world/world';\n",
          lines: 5,
        },
      ],
      expect: (p) => p.length === 0,
    },
    {
      label: '内置插件新依赖面能报出',
      entries: [
        {
          rel: 'src/plugins/builtin/armor.ts',
          text: "import { AIR } from '../../world/blocks';\n",
          lines: 5,
        },
      ],
      expect: (p) => p.some((x) => x.includes('armor.ts') && x.includes('world')),
    },
    {
      label: 'services 值依赖 api 能报出',
      entries: [
        {
          rel: 'src/services/x/y.ts',
          text: "import { createCraftAPI } from '../../api/CraftAPI';\n",
          lines: 5,
        },
      ],
      expect: (p) => p.some((x) => x.includes('api/')),
    },
    {
      label: '装配根超预算能报出',
      entries: [{ rel: 'src/main.ts', text: '', lines: MAIN_BUDGET + 1 }],
      expect: (p) => p.some((x) => x.includes('main.ts')),
    },
  ];
  return cases.filter((c) => !c.expect(checkImports(c.entries))).map((c) => c.label);
}

function main() {
  console.log('依赖方向 / 插件边界 / 装配根体量 机检门禁');
  const selfFailed = selfTest();
  for (const label of selfFailed) console.error(`  ✗ 自检未通过：${label}`);
  if (selfFailed.length) {
    console.error(`FAIL 门禁自检失败（${selfFailed.length} 项）：检查逻辑已失效，先修 scripts/check-imports.mjs`);
    process.exit(1);
  }
  console.log('  ✓ 自检通过（外部插件 / 类型免报 / 内置基线 / services 分层 / 体量预算）');

  const entries = tsFiles(SRC).map((file) => {
    const text = readFileSync(file, 'utf8');
    return { rel: path.relative(root, file).replace(/\\/g, '/'), text, lines: text.split('\n').length };
  });
  const problems = [...checkImports(entries), ...baselineFilesExist(entries)];
  if (problems.length) {
    console.error(`FAIL 依赖约束被破坏（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  const builtinCount = Object.keys(BUILTIN_INTERNAL_BASELINE).length;
  console.log(
    `PASS 扫描 ${entries.length} 个 TS 文件：外部插件边界干净，内置依赖面冻结 ${builtinCount} 文件，装配根在预算内`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
