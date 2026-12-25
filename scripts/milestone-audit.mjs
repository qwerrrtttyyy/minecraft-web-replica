/**
 * 正式里程碑就绪审计（只读）。
 *
 * 用法：
 *   node scripts/milestone-audit.mjs --milestone v2 --brief [--strict]
 *
 * 真源：docs/specs/V<N>-DEFINITION.md 中的 JSON 判据块 + 现役代码 / git / npm 门禁。
 * 硬约束：绝不写文件、不执行任何 git 写命令或发版命令、不调用 AI；
 *         命令白名单之外的 DoD 命令一律拒绝执行。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 仅允许只读门禁命令进入 shell；新增判据必须先在此登记 */
const ALLOWED_COMMANDS = new Set([
  'npm run check:version',
  'npm run check:tasks',
  'npm run check:docs',
  'npm run check:rules',
  'npm run check:mods',
  'npm run test:ci-suites',
  'npm run lint',
  'npm run check',
  'npm run typecheck',
  'npm audit',
]);

const args = process.argv.slice(2);
const milestone = args[args.indexOf('--milestone') + 1] ?? 'v2';
const strict = args.includes('--strict');
if (!/^v\d+$/.test(milestone)) {
  console.error(`[audit] 非法里程碑名称：${milestone}（应为 vN）`);
  process.exit(2);
}

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const runRO = (cmd) =>
  execFileSync('bash', ['-lc', cmd], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tryRO = (cmd) => {
  try {
    runRO(cmd);
    return { ok: true, detail: '' };
  } catch (e) {
    const text = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .find((l) => /error|FAIL|vulnerabilit|not found|no such/i.test(l));
    return { ok: false, detail: (text ?? `exit ${e.status}`).slice(0, 120) };
  }
};

const dodRel = `docs/specs/${milestone.toUpperCase()}-DEFINITION.md`;
if (!existsSync(path.join(ROOT, dodRel))) {
  console.error(`[audit] 缺少书面 DoD：${dodRel}`);
  process.exit(2);
}
const jsonMatch = read(dodRel).match(/```json\s*([\s\S]*?)```/);
if (!jsonMatch) {
  console.error(`[audit] ${dodRel} 缺少 JSON 判据块`);
  process.exit(2);
}
const dod = JSON.parse(jsonMatch[1]);
if (dod.milestone !== milestone) {
  console.error(`[audit] DoD 里程碑不一致：${dod.milestone} != ${milestone}`);
  process.exit(2);
}

const versionSrc = read('src/core/version.ts');
const versionOf = (field) => versionSrc.match(new RegExp(`export const ${field}\\s*=\\s*'([^']+)'`))?.[1] ?? '(缺失)';

/** 单个机械判据；返回 { ok, detail } */
function checkOne(check) {
  switch (check.type) {
    case 'version': {
      const actual = versionOf(check.field);
      if (check.equals !== undefined) return { ok: actual === check.equals, detail: actual };
      if (check.noPrerelease) return { ok: /^\d+\.\d+\.\d+$/.test(actual), detail: actual };
      return { ok: false, detail: `未支持的 version 条件：${JSON.stringify(check)}` };
    }
    case 'file-contains': {
      const full = path.join(ROOT, check.path);
      if (!existsSync(full)) return { ok: false, detail: '文件不存在' };
      const ok = new RegExp(check.pattern).test(readFileSync(full, 'utf8'));
      return { ok, detail: ok ? check.path : `${check.path} 未命中 /${check.pattern}/` };
    }
    case 'git-tag-matches-remote': {
      const local = tryRO(`git tag -l ${check.tag}`).ok ? runRO(`git tag -l ${check.tag}`).trim() : '';
      const remote = tryRO(`git ls-remote origin refs/tags/${check.tag}`).ok
        ? (runRO(`git ls-remote origin refs/tags/${check.tag}`).trim().split(/\s+/)[0] ?? '')
        : '';
      const localSha = local ? runRO(`git rev-list -n 1 ${check.tag}`).trim() : '';
      return {
        ok: Boolean(local && remote && localSha === remote),
        detail: local
          ? localSha === remote
            ? `${check.tag} -> ${localSha.slice(0, 7)}`
            : '本地/远端不一致'
          : '标签不存在',
      };
    }
    case 'command': {
      if (!ALLOWED_COMMANDS.has(check.cmd)) {
        throw new Error(`拒绝执行白名单外命令：${check.cmd}`);
      }
      return tryRO(check.cmd);
    }
    default:
      throw new Error(`未知判据类型：${check.type}`);
  }
}

const results = [];
for (const gate of dod.gates) {
  const details = [];
  let ok = true;
  for (const check of gate.checks) {
    const r = checkOne(check);
    if (!r.ok) ok = false;
    if (!r.ok || check.type === 'version') details.push(r.detail);
  }
  results.push({ id: gate.id, title: gate.title, ok, detail: details.join(' | ') });
}

/** 历史计划复选框漂移审计：只读分类，不作为进度真源 */
function listMd(dir) {
  const full = path.join(ROOT, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return listMd(rel);
    return e.name.endsWith('.md') && !e.name.startsWith('README') ? [rel] : [];
  });
}
const planFiles = [...listMd('docs/plans'), ...listMd('docs/superpowers/plans')];
const commitLines = runRO('git log --format=%s -n 400')
  .split('\n')
  .map((s) => s.toLowerCase());
const drift = { landed: [], missing: [], manual: [] };
for (const rel of planFiles) {
  const lines = read(rel).split('\n');
  lines.forEach((line, idx) => {
    if (!/^\s*- \[ \]/.test(line)) return;
    const title = line.replace(/^\s*- \[ \]\s*/, '').slice(0, 90);
    const paths = [...line.matchAll(/`((?:src|test|scripts|docs|\.github)\/[^`\s]+|package\.json)`/g)].map((m) => m[1]);
    const existing = paths.filter((p) => existsSync(path.join(ROOT, p)));
    const absent = paths.filter((p) => !existsSync(path.join(ROOT, p)));
    const row = `${rel}:${idx + 1} ${title}`;
    if (existing.length > 0) drift.landed.push(row);
    else if (absent.length > 0 && !commitLines.some((c) => title.toLowerCase().slice(0, 18).includes(c.slice(0, 18))))
      drift.missing.push(row);
    else drift.manual.push(row);
  });
}

const branch = runRO('git branch --show-current').trim();
const head = runRO('git rev-parse HEAD').trim().slice(0, 7);
const status = runRO('git status --porcelain').trim().split('\n').filter(Boolean);
const remoteHead = tryRO(`git ls-remote origin refs/heads/${branch}`).ok
  ? (runRO(`git ls-remote origin refs/heads/${branch}`).trim().split(/\s+/)[0] ?? '')
  : '';

const tag = (s) => (s ? 'PASS' : 'FAIL');
console.log(`== 里程碑 ${milestone} 就绪简报 (只读) ==`);
console.log(`版本真源: VERSION=${versionOf('VERSION')}  RELEASE=${versionOf('RELEASE')}`);
console.log(
  `分支/HEAD: ${branch}@${head}  远端同步: ${tag(remoteHead === runRO('git rev-parse HEAD').trim())}  工作区干净: ${tag(status.length === 0)}`,
);
console.log('');
console.log('[DoD 逐条]');
for (const r of results) console.log(`  ${tag(r.ok)}  ${r.id} ${r.title}${r.ok ? '' : `  — ${r.detail}`}`);
console.log(`  合计: ${results.filter((r) => r.ok).length}/${results.length} PASS`);
console.log('');
console.log('[复选框漂移审计（只读线索，非进度真源）]');
console.log(
  `  已落地-漏勾(候选) ${drift.landed.length}  ·  未落地线索 ${drift.missing.length}  ·  需人工判定 ${drift.manual.length}  ·  共 ${planFiles.length} 份计划`,
);
for (const row of [...drift.landed, ...drift.missing].slice(0, 6)) console.log(`    - ${row}`);
console.log('');
console.log('[待执行命令块] (脚本不执行；人工确认后逐条运行)');
for (const cmd of dod.manualGates) console.log(`  ${cmd}`);
console.log('');
console.log(`[审计脚本] ${path.relative(ROOT, fileURLToPath(import.meta.url))} · 只读 · 无 AI`);

if (strict && results.some((r) => !r.ok)) process.exit(1);
