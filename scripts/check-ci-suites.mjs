#!/usr/bin/env node
/**
 * CI 阶段 ↔ 测试清单一致性守卫。
 *
 * 背景：`npm run verify:node` 读的是 package.json，所以本地全绿不代表 CI 真跑。
 * 2026-12-05 的合并事故（453806f）把 `.github/workflows/verify.yml` 的阶段 6 整段
 * 丢了 15 个套件，本地毫无症状，只有 CI 少跑。此守卫把「清单登记的套件」与
 * 「CI 阶段实际执行的脚本」做集合比对，缺一即 FAIL。
 *
 * 断言（任一不满足即 exit 1）：
 *   1. `scripts/test-suites.mjs` 的每个套件都至少在一个 CI 阶段里被执行；
 *   2. CI 阶段不引用 package.json 里不存在的脚本，也不引用未登记的脚本；
 *   3. 同一脚本不在多个阶段重复执行（重复 = 双倍耗时 + 覆盖假象）。
 *
 * 注释行（`#` 开头）不参与解析，否则「注释里提了一句」就能骗过守卫。
 * 每次运行都会先跑自检：喂一份删掉阶段 6 的假 yml，断言能报出缺失套件。
 *
 * 运行：npm run check:ci（= npm run test:ci-suites，verify 链 gate 阶段）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANUAL, SUITES } from './test-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YML_FILE = '.github/workflows/verify.yml';

/** 清单分组 → CI 阶段号：仅用于失败时提示「应该出现在哪个阶段」。 */
const GROUP_STAGE = {
  gate: 1,
  build: 3,
  kernel: 4,
  engine: 5,
  content: 5,
  gameplay: 6,
  browser: 7,
};

/**
 * 被同一批用例的另一个 CI 入口等价执行的套件（值 = 替代入口）。
 * 替代入口自己不在 CI 时同样判为缺失，所以这不是豁免名单。
 */
const SUBSUMED = {
  vitest: 'test:coverage', // 阶段 5：同集 vitest + 覆盖率，MANUAL 已登记
  'ai-cjs': 'test:ai:vitest', // 同为 test/ai.test.ts
  'crafting-cjs': 'test:crafting:vitest', // 同为 test/crafting.test.ts
  'suites-check': 'test:ci-suites', // 阶段 1 的 test:ci-suites 即本守卫（含 run-verify --check）
};

const scriptOf = (cmd) => cmd.match(/^npm run ([\w:.@/-]+)/)?.[1];

/** 解析 yml：阶段号 → 该阶段执行的 npm script 集合（注释行不计）。 */
export function parseCiStages(ymlText) {
  const stages = new Map();
  let current = null;
  for (const raw of ymlText.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const name = line.match(/^-\s*name:\s*阶段 (\d+)\/\d+/);
    if (name) {
      current = Number(name[1]);
      if (!stages.has(current)) stages.set(current, new Set());
    }
    if (current === null) continue;
    for (const m of line.matchAll(/npm run ([\w:.@/-]+)/g)) stages.get(current).add(m[1]);
  }
  return stages;
}

/** 纯函数入口：喂文本即可检查，供自检与调用方复用。 */
export function checkCiSuites({ ymlText, suites = SUITES, manual = MANUAL, scripts }) {
  const stages = parseCiStages(ymlText);
  const where = new Map(); // script → 出现的阶段号数组
  for (const [stage, set] of stages) for (const s of set) where.set(s, [...(where.get(s) ?? []), stage]);

  const problems = [];

  for (const suite of suites) {
    const name = scriptOf(suite.cmd);
    if (name && where.has(name)) continue;
    const alias = SUBSUMED[suite.id];
    if (alias && where.has(alias)) continue;
    const stage = GROUP_STAGE[suite.group];
    const hint = alias ? `，等价入口 ${alias} 也不在 CI` : '';
    problems.push(
      `缺少套件 ${suite.id}${name ? `（npm run ${name}）` : ''}：应在阶段 ${stage}（${suite.group} 组）${hint}`,
    );
  }

  const registered = new Set();
  for (const suite of suites) {
    const name = scriptOf(suite.cmd);
    if (name) registered.add(name);
  }
  for (const name of Object.keys(manual)) registered.add(name);

  for (const [name, at] of where) {
    if (!scripts[name]) problems.push(`CI 阶段 ${at.join('/')} 引用了 package.json 不存在的脚本「${name}」`);
    else if (!registered.has(name))
      problems.push(`CI 阶段 ${at.join('/')} 引用了未登记脚本「${name}」：补进 SUITES 或 MANUAL`);
  }

  for (const [name, at] of where) {
    if (at.length > 1) problems.push(`「${name}」在阶段 ${at.join(' / ')} 重复执行：去掉一处`);
  }

  return { problems, stages, where };
}

const readScripts = () => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
const readYml = () => readFileSync(path.join(root, YML_FILE), 'utf8');

/** 按分组映射生成一份「完整正确」的合成 yml：自检样本不依赖真实文件。 */
function syntheticYml(suites) {
  const byStage = new Map();
  for (const suite of suites) {
    const name = scriptOf(suite.cmd);
    if (!name) continue;
    const stage = GROUP_STAGE[suite.group];
    byStage.set(stage, [...(byStage.get(stage) ?? []), name]);
  }
  return [...byStage.keys()]
    .sort((a, b) => a - b)
    .map((stage) =>
      [
        `      - name: 阶段 ${stage}/7 · 自检合成`,
        `        run: ${byStage
          .get(stage)
          .map((n) => `npm run ${n}`)
          .join(' && ')}`,
      ].join('\n'),
    )
    .join('\n');
}

/** 删掉整个「阶段 N/7」步骤（name + run 行），模拟合并事故里整段丢失。 */
function dropStage(ymlText, stage) {
  const lines = ymlText.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^-\\s*name:\\s*阶段 ${stage}/`).test(l.trim()));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^\s*-\s/.test(lines[end])) end++;
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
}

/** 自检：守卫本身不能静默失效（样本全部合成，真实 yml 已坏时也能跑完）。 */
function selfTest(scripts, suites) {
  const yml = syntheticYml(suites);
  const cases = [
    { label: '完整 yml 不误报', ymlText: yml, expect: (p) => p.length === 0 },
    {
      label: '整段删除阶段 6 能报出缺失套件',
      ymlText: dropStage(yml, 6),
      expect: (p) => p.some((x) => x.includes('botany') && x.includes('阶段 6')),
    },
    {
      label: '引用不存在的脚本能报出',
      ymlText: yml.replace('npm run test:botany', 'npm run test:botany-typo'),
      expect: (p) => p.some((x) => x.includes('test:botany-typo')),
    },
    {
      label: '跨阶段重复执行能报出',
      ymlText: `${yml}\n      - name: 阶段 2/7 · 自检重复\n        run: npm run test:botany`,
      expect: (p) => p.some((x) => x.includes('test:botany') && x.includes('重复')),
    },
  ];
  const failed = [];
  for (const c of cases) {
    const { problems } = checkCiSuites({ ymlText: c.ymlText, suites, scripts });
    if (!c.expect(problems)) failed.push(c.label);
  }
  return failed;
}

const scripts = readScripts();

/** 只在作为入口执行时跑检查，被 import 时保持纯函数语义。 */
function main() {
  console.log('CI 阶段 ↔ 清单一致性守卫');
  const selfFailed = selfTest(scripts, SUITES);
  for (const label of selfFailed) console.error(`  ✗ 自检未通过：${label}`);
  if (selfFailed.length) {
    console.error(`FAIL 守卫自检失败（${selfFailed.length} 项）：检查逻辑已失效，先修 scripts/check-ci-suites.mjs`);
    process.exit(1);
  }
  console.log('  ✓ 自检通过（4 项：不误报 / 缺阶段 / 引用不存在的脚本 / 跨阶段重复）');

  const { problems, stages } = checkCiSuites({ ymlText: readYml(), scripts });
  const stageIds = [...stages.keys()].sort((a, b) => a - b);
  const scriptCount = new Set([...stages.values()].flatMap((s) => [...s])).size;
  console.log(`  阶段 ${stageIds.join(',')} · CI 执行 ${scriptCount} 个脚本 · 清单 ${SUITES.length} 个套件`);

  if (problems.length) {
    console.error(`FAIL CI 阶段与测试清单不一致（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('PASS 清单套件全部在 CI 执行，且 CI 未引用未登记脚本');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
