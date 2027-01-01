#!/usr/bin/env node
/**
 * 全量验收执行器：按 scripts/test-suites.mjs 的分组顺序串行执行。
 *
 *   node scripts/run-verify.mjs                      # 全量（= npm run verify）
 *   node scripts/run-verify.mjs --profile node       # 不含浏览器实景
 *   node scripts/run-verify.mjs --group engine       # 只跑一组（CI 阶段）
 *   node scripts/run-verify.mjs --group engine --coverage  # 覆盖率模式（vitest → test:coverage）
 *   node scripts/run-verify.mjs --only services      # 只跑一个用例
 *   node scripts/run-verify.mjs --list [--json]      # 打印清单
 *   node scripts/run-verify.mjs --check              # 清单 / package.json / 测试文件一致性自检
 *   node scripts/run-verify.mjs --dry-run            # 只打印命令
 *   node scripts/run-verify.mjs --keep-going         # 失败后继续跑完并汇总
 *
 * 结果写入 test/artifacts/verify-results.json；失败即非零退出。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, MANUAL, PROFILES, RESULTS_FILE, SUITES, TOOLS } from './test-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const val = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

const USAGE = [
  '用法：node scripts/run-verify.mjs [选项]',
  '  --profile <all|node|browser|logic>  选择分组集合（默认 all）',
  '  --group <id>                       只跑一个分组（覆盖 profile）',
  '  --only <suite-id>                  只跑一个用例',
  '  --coverage                         覆盖率模式：test:vitest 改用 test:coverage',
  '  --list [--json]                    打印清单',
  '  --check                            清单一致性自检',
  '  --dry-run                          只打印命令，不执行',
  '  --keep-going                       失败后继续执行剩余用例',
].join('\n');

const scriptsOf = () => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
const filesOf = (cmd) => [...cmd.matchAll(/node (test\/[\w./-]+\.(?:cjs|mjs))/g)].map((m) => m[1]);

/** 覆盖率模式：同一批用例改用 test:coverage 入口，额外采集覆盖率。 */
const COVERAGE_SUBSTITUTE = { 'npm run test:vitest': 'npm run test:coverage' };

function fail(message) {
  console.error(`[verify] ${message}`);
  process.exit(2);
}

/** 自检：清单引用的 script / 文件存在；所有单组入口与测试脚本都有归属。 */
function check() {
  const scripts = scriptsOf();
  const problems = [];
  const ids = new Set();
  const groupIds = new Set(GROUPS.map((g) => g.id));
  const usedScripts = new Set();
  const usedFiles = new Set();

  for (const s of SUITES) {
    if (ids.has(s.id)) problems.push(`重复 suite id：${s.id}`);
    ids.add(s.id);
    if (!groupIds.has(s.group)) problems.push(`${s.id}：未知分组 ${s.group}`);
    const npm = s.cmd.match(/^npm run ([\w:.-]+)/);
    if (npm) {
      usedScripts.add(npm[1]);
      if (!scripts[npm[1]]) problems.push(`${s.id}：package.json 缺少 script「${npm[1]}」`);
    }
    for (const f of filesOf(s.cmd)) {
      usedFiles.add(f);
      if (!existsSync(path.join(root, f))) problems.push(`${s.id}：测试文件不存在 ${f}`);
    }
  }

  for (const [name, why] of Object.entries(MANUAL)) {
    if (!scripts[name]) problems.push(`MANUAL 登记了不存在的 script「${name}」`);
    if (!why) problems.push(`MANUAL 的「${name}」缺少说明`);
  }
  for (const target of Object.values(COVERAGE_SUBSTITUTE)) {
    const script = target.replace(/^npm run /, '');
    if (!scripts[script]) problems.push(`--coverage 的替代入口「${script}」不在 package.json`);
    if (!MANUAL[script]) problems.push(`--coverage 的替代入口「${script}」未登记进 MANUAL`);
  }
  // 被引用 / 手动入口的命令内部还会再调若干 node 脚本，一并算作已登记
  for (const name of [...usedScripts, ...Object.keys(MANUAL)]) {
    for (const f of filesOf(scripts[name] ?? '')) usedFiles.add(f);
  }
  for (const name of Object.keys(scripts)) {
    if (!name.startsWith('test:')) continue;
    if (!usedScripts.has(name) && !MANUAL[name]) problems.push(`未登记的单组入口「${name}」：补进 SUITES 或 MANUAL`);
  }

  const covered = new Set([...usedFiles, ...TOOLS]);
  for (const f of readdirSync(path.join(root, 'test'))) {
    if (!/\.(?:cjs|mjs)$/.test(f) || /\.test\.(?:cjs|mjs)$/.test(f)) continue;
    if (!covered.has(`test/${f}`)) problems.push(`孤儿测试脚本 test/${f}：补进 SUITES / MANUAL / TOOLS`);
  }

  if (problems.length) {
    console.error(`[verify] 清单自检失败（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `[verify] 清单自检通过：${SUITES.length} 个用例 / ${GROUPS.length} 个分组 / ${Object.keys(MANUAL).length} 个手动入口`,
  );
}

function list(asJson) {
  const groups = GROUPS.map((g) => ({ ...g, suites: SUITES.filter((s) => s.group === g.id) }));
  if (asJson) {
    console.log(JSON.stringify({ profiles: PROFILES, groups, manual: MANUAL }, null, 2));
    return;
  }
  for (const g of groups) {
    console.log(`\n${g.id.padEnd(9)} ${g.label}${g.browser ? '  [Xvfb]' : ''}`);
    for (const s of g.suites) console.log(`  ${s.id.padEnd(24)} ${s.cmd.padEnd(48)} ${s.label}`);
  }
  console.log(
    `\nprofile：${Object.entries(PROFILES)
      .map(([k, v]) => `${k}=${v.join('+')}`)
      .join('  ')}`,
  );
  console.log(`手动入口（不进全量链）：${Object.keys(MANUAL).join(', ')}`);
}

function run() {
  const profile = val('profile') ?? 'all';
  const group = val('group');
  const only = val('only');
  const keepGoing = has('keep-going');
  const dryRun = has('dry-run');
  const coverage = has('coverage');
  let groupIds;
  if (group) {
    if (!GROUPS.some((g) => g.id === group)) fail(`未知分组：${group}\n${USAGE}`);
    groupIds = [group];
  } else {
    if (!PROFILES[profile]) fail(`未知 profile：${profile}\n${USAGE}`);
    groupIds = PROFILES[profile];
  }
  const order = new Map(GROUPS.map((g, i) => [g.id, i]));
  const suites = SUITES.filter((s) => groupIds.includes(s.group) && (!only || s.id === only))
    .sort((a, b) => order.get(a.group) - order.get(b.group))
    .map((s) => (coverage && COVERAGE_SUBSTITUTE[s.cmd] ? { ...s, cmd: COVERAGE_SUBSTITUTE[s.cmd] } : s));
  if (!suites.length) fail(`没有匹配的用例（profile=${profile} group=${group ?? '-'} only=${only ?? '-'}）`);
  if (coverage && !suites.some((s) => Object.values(COVERAGE_SUBSTITUTE).includes(s.cmd))) {
    fail(`--coverage 只能用于包含 test:vitest 的分组（当前选择：${group ?? profile}）`);
  }

  console.log(`[verify] profile=${profile} · ${suites.length} 个用例 · ${groupIds.join(' → ')}`);
  const results = [];
  let failed = 0;
  for (const s of suites) {
    console.log(`\n──── ${s.group} / ${s.id} · ${s.label}\n$ ${s.cmd}`);
    if (dryRun) {
      results.push({ ...s, status: 'dry-run' });
      continue;
    }
    const started = Date.now();
    const r = spawnSync(s.cmd, { cwd: root, shell: true, stdio: 'inherit' });
    const pass = r.status === 0;
    results.push({
      id: s.id,
      group: s.group,
      label: s.label,
      cmd: s.cmd,
      status: pass ? 'pass' : 'fail',
      exitCode: r.status,
      ms: Date.now() - started,
    });
    if (!pass) {
      failed++;
      console.error(`[verify] 失败：${s.id}（exit ${r.status ?? 'signal'}）`);
      if (!keepGoing) break;
    }
  }

  if (!dryRun) {
    // CI 按 8 个分组分别调用，结果文件名必须带分组 / profile：
    // 全写 verify-results.json 会让后一组覆盖前一组，最后只剩 browser 的 4 条。
    const suffix = group ? `group-${group}` : only ? `only-${only}` : profile === 'all' ? 'all' : `profile-${profile}`;
    const rel = suffix === 'all' ? RESULTS_FILE : RESULTS_FILE.replace(/\.json$/, `-${suffix}.json`);
    const out = path.join(root, rel);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(
      out,
      `${JSON.stringify({ at: new Date().toISOString(), profile, groups: groupIds, only: only ?? null, results }, null, 2)}\n`,
    );
    console.log(`\n[verify] 结果写入 ${rel}`);
  }
  const passed = results.filter((r) => r.status === 'pass').length;
  console.log(`[verify] ${passed} PASS / ${failed} FAIL / ${results.length - passed - failed} DRY-RUN`);
  if (failed) process.exit(1);
}

const known = new Set([
  '--check',
  '--list',
  '--json',
  '--dry-run',
  '--keep-going',
  '--profile',
  '--group',
  '--only',
  '--coverage',
]);
for (const a of argv) {
  if (a.startsWith('--') && !known.has(a)) fail(`未知参数 ${a}\n${USAGE}`);
}

if (has('check')) check();
else if (has('list')) list(has('json'));
else run();
