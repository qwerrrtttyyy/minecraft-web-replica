#!/usr/bin/env node
/**
 * CI / GitHub Actions 一致性守卫。
 *
 * 背景：2026-12-05 的合并事故（453806f）把 `.github/workflows/verify.yml` 的阶段 6
 * 整段丢了 15 个套件，本地毫无症状，只有 CI 少跑。重构后 workflow 不再复制命令链：
 * 每个阶段只调用统一执行器 `node scripts/run-verify.mjs --group <分组>`，分组内容只在
 * `scripts/test-suites.mjs` 维护一份。本守卫校验「CI 阶段 ↔ 清单分组」一一对应。
 *
 * 断言分两层（任一不满足即 exit 1）：
 * A. 阶段 ↔ 清单（checkCiSuites）：
 *   1. 清单的每个分组（GROUPS 顺序）都在 CI 占一个阶段，阶段号 `阶段 N/M` 连续且 M = 分组数；
 *   2. 每个阶段只执行一条命令：统一执行器 + 该阶段对应的分组；
 *   3. 不允许在阶段里绕过执行器直接 `npm run ...` 复制命令链；
 *   4. 分组不得重复、不得引用清单外的分组；
 *   5. `--coverage` 只能挂在含 test:vitest 的分组上，且 test:coverage 必须登记在 MANUAL；
 *   6. 未知参数一律 FAIL。
 * B. Actions 结构与安全策略（checkWorkflowPolicies）：
 *   1. 官方 JS Action 主版本不得低于 node24 运行时版本（消除 Node 20 弃用告警）；
 *   2. 引用的本地复合 action 目录必须存在；三个 workflow 统一走 `setup-node-deps`；
 *   3. main push 的 verify 并发策略必须按 sha 分组且不取消在途运行（GIT-002）；
 *   4. Pages 遵守 GIT-006：无 workflow_dispatch 绕过、只接 push→main 的 verify 成功事件、
 *      固定 checkout 被验证 sha、带 main 最新 sha 防乱序回滚守卫且 deploy 受 deploy 输出门控。
 *
 * 注释行（`#` 开头）不参与解析，否则「注释里提了一句」就能骗过守卫。
 * 每次运行都会先跑自检：喂合成 yml，删阶段 / 绕过执行器 / 破坏 Pages 或并发策略都必须报错。
 *
 * 运行：npm run check:ci（= npm run test:ci-suites，verify 链 gate 阶段）
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, MANUAL, SUITES } from './test-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YML_FILE = '.github/workflows/verify.yml';
const RUNNER = 'node scripts/run-verify.mjs';
const ALLOWED_FLAGS = new Set(['--coverage']);

/** 阶段 run 的合法形态：可选的 xvfb-run 前缀 + 统一执行器 + --group <id> + 允许的参数。 */
const RUN_RE = /^(?:xvfb-run [^&|;]*? )?node scripts\/run-verify\.mjs (--group [a-z-]+(?: --[a-z-]+)*)$/;

/** node24 运行时的官方 Action 最低主版本（低于此版本会触发 runner 的 Node 20 弃用告警）。 */
const MIN_ACTION_MAJOR = {
  'actions/checkout': 7,
  'actions/setup-node': 7,
  'actions/upload-artifact': 7,
  'actions/configure-pages': 6,
  'actions/upload-pages-artifact': 5,
  'actions/deploy-pages': 5,
};

/** 解析 yml：抽出全部「阶段 N/M」步骤（注释行不计）。 */
export function parseCiStages(ymlText) {
  const stages = [];
  let current = null;
  for (const raw of ymlText.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const name = line.match(/^-\s*name:\s*阶段 (\d+)\/(\d+)\s*·\s*(.*)$/);
    if (name) {
      current = { stage: Number(name[1]), total: Number(name[2]), title: name[3].trim(), runs: [] };
      stages.push(current);
      continue;
    }
    if (!current) continue;
    if (/^-\s/.test(line)) {
      current = null;
      continue;
    }
    const run = line.match(/^run:\s*(.+)$/);
    if (run) current.runs.push(run[1].trim());
  }
  return stages;
}

/** 纯函数入口：喂文本即可检查，供自检与调用方复用。 */
export function checkCiSuites({ ymlText, groups = GROUPS, suites = SUITES, manual = MANUAL, scripts }) {
  const problems = [];
  const parsed = parseCiStages(ymlText);
  const total = groups.length;
  const groupIds = groups.map((g) => g.id);
  const suitesIn = (groupId) => suites.filter((s) => s.group === groupId).length;
  const coverageCapable = new Set(suites.filter((s) => s.cmd === 'npm run test:vitest').map((s) => s.group));

  if (!parsed.length) {
    problems.push(`未找到任何「阶段 N/M」步骤：CI 必须按阶段调用 ${RUNNER} --group <分组>`);
    return { problems, stages: new Map() };
  }

  const hitsByGroup = new Map(); // groupId → [{ stage, flags }]
  const seenStageNos = new Map(); // stageNo → 次数

  for (const st of parsed) {
    seenStageNos.set(st.stage, (seenStageNos.get(st.stage) ?? 0) + 1);
    if (st.total !== total) {
      problems.push(`阶段 ${st.stage}/${st.total}：阶段总数应为 ${total}（等于清单分组数）`);
    }
    if (st.stage < 1 || st.stage > total) {
      problems.push(`阶段 ${st.stage}：阶段号超出 1..${total}`);
    }
    if (st.runs.length !== 1) {
      problems.push(`阶段 ${st.stage}：应只包含 1 条 run 调用统一执行器，实际 ${st.runs.length} 条`);
    }
    for (const runText of st.runs) {
      if (/npm run|npx |&&|\|\|/.test(runText)) {
        problems.push(
          `阶段 ${st.stage} 绕过了统一执行器（不许直接 npm run / 串联命令）：${runText}；应写成 ${RUNNER} --group <分组>`,
        );
        continue;
      }
      const m = runText.match(RUN_RE);
      if (!m) {
        problems.push(`阶段 ${st.stage} 的 run 不是合法的统一执行器调用（${RUNNER} --group <分组>）：${runText}`);
        continue;
      }
      const tokens = m[1].split(/\s+/);
      let group = null;
      const flags = [];
      for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] === '--group') {
          group = tokens[++i] ?? null;
        } else {
          flags.push(tokens[i]);
        }
      }
      if (!group) {
        problems.push(`阶段 ${st.stage} 缺少 --group <分组>：${runText}`);
        continue;
      }
      if (!groupIds.includes(group)) {
        problems.push(`阶段 ${st.stage} 引用了清单外的分组「${group}」：可用分组 ${groupIds.join(' / ')}`);
        continue;
      }
      if (!hitsByGroup.has(group)) hitsByGroup.set(group, []);
      hitsByGroup.get(group).push({ stage: st.stage, flags });
      for (const flag of flags) {
        if (!ALLOWED_FLAGS.has(flag)) {
          problems.push(
            `阶段 ${st.stage} 使用了未知参数「${flag}」：只允许 ${[...ALLOWED_FLAGS].join(' / ') || '（无）'}`,
          );
        } else if (flag === '--coverage') {
          if (!coverageCapable.has(group)) {
            problems.push(
              `阶段 ${st.stage}：--coverage 只能用于含 test:vitest 的分组（${[...coverageCapable].join(' / ')}），不能用于「${group}」`,
            );
          }
          if (!scripts['test:coverage']) {
            problems.push(`阶段 ${st.stage}：--coverage 依赖的 test:coverage 不在 package.json`);
          } else if (!manual['test:coverage']) {
            problems.push(`阶段 ${st.stage}：--coverage 依赖的 test:coverage 未登记进 MANUAL`);
          }
        }
      }
    }
  }

  for (const [stageNo, count] of seenStageNos) {
    if (count > 1) problems.push(`阶段号 ${stageNo} 重复出现 ${count} 次：每个分组只应有一个阶段`);
  }

  groups.forEach((g, i) => {
    const expectedStage = i + 1;
    const hits = hitsByGroup.get(g.id) ?? [];
    if (hits.length === 0) {
      problems.push(
        `缺少分组「${g.id}」（${g.label}，${suitesIn(g.id)} 个套件）：应在阶段 ${expectedStage} 执行 ${RUNNER} --group ${g.id}`,
      );
      return;
    }
    if (hits.length > 1) {
      problems.push(`分组「${g.id}」在阶段 ${hits.map((h) => h.stage).join(' / ')} 重复执行：去掉多余阶段`);
    }
    for (const h of hits) {
      if (h.stage !== expectedStage) {
        problems.push(`分组「${g.id}」应在阶段 ${expectedStage}（GROUPS 顺序），实际写在阶段 ${h.stage}`);
      }
    }
  });

  return { problems, stages: hitsByGroup };
}

function codeText(ymlText) {
  return ymlText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .join('\n');
}

/** 抽取顶格顶层键（如 concurrency:）到下一个顶格键之间的文本。 */
function topBlock(ymlText, key) {
  const lines = ymlText.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
  if (start < 0) return '';
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^[^\s#]/.test(lines[i])) break;
    out.push(lines[i].trim());
  }
  return out.join(' ');
}

/** 拼接 GitHub ${{ expr }} 字面量，避免 Biome noTemplateCurlyInString 把 Actions 表达式误判为模板占位符。 */
const ghExpr = (expr) => '$' + '{{ ' + expr + ' }}';

/** Actions 结构与安全策略纯检查：喂文本即可自检，不依赖真实仓库文件。 */
export function checkWorkflowPolicies({ verifyText, pagesText, showcaseText, composites = {}, localActions = [] }) {
  const problems = [];
  const localSet = new Set(localActions);
  const allFiles = {
    'verify.yml': verifyText,
    'pages.yml': pagesText,
    'showcase.yml': showcaseText,
    ...composites,
  };

  // 1) 官方 Action 最低主版本（node24 运行时）与本地复合 action 引用存在性
  for (const [label, text] of Object.entries(allFiles)) {
    const code = codeText(text);
    for (const m of code.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)@v(\d+)/g)) {
      const min = MIN_ACTION_MAJOR[m[1]];
      if (min && Number(m[2]) < min) {
        problems.push(`${label} 使用了 ${m[1]}@v${m[2]}，低于 node24 运行时要求的 v${min}`);
      }
    }
    for (const m of code.matchAll(/uses:\s*\.\/\.github\/actions\/([\w-]+)/g)) {
      if (!localSet.has(m[1])) problems.push(`${label} 引用了不存在的本地复合 action：./.github/actions/${m[1]}`);
    }
  }

  // 2) 三个 workflow 统一通过 setup-node-deps 安装 Node 与依赖
  for (const [label, text] of [
    ['verify.yml', verifyText],
    ['pages.yml', pagesText],
    ['showcase.yml', showcaseText],
  ]) {
    if (!codeText(text).includes('uses: ./.github/actions/setup-node-deps')) {
      problems.push(`${label} 必须通过本地复合 action setup-node-deps 统一安装 Node / 执行 npm ci`);
    }
  }

  // 3) main push 的 verify 不被后续 push 取消（GIT-002 / Pages workflow_run 触发链）
  const conc = topBlock(verifyText, 'concurrency').replace(/\s+/g, ' ');
  const concGroup = `group: verify-${ghExpr("github.event_name == 'push' && github.sha || github.ref")}`;
  const concCancel = `cancel-in-progress: ${ghExpr("github.event_name != 'push'")}`;
  if (!conc.includes(concGroup)) {
    problems.push(
      'verify.yml concurrency.group 必须区分 main push 的 github.sha（避免多个 main push 共用一组互相取消）',
    );
  }
  if (!conc.includes(concCancel)) {
    problems.push(`verify.yml concurrency.cancel-in-progress 必须为 ${concCancel}（PR 取消旧跑，main 不取消）`);
  }

  // 4) Pages 只在 main push 的 verify 全绿后部署（GIT-006）且不回滚线上版本
  const pagesCode = codeText(pagesText);
  if (/^workflow_dispatch:/m.test(pagesCode)) {
    problems.push('pages.yml 不允许保留 workflow_dispatch 手动绕过入口（重发应重跑对应 main verify）');
  }
  if (!/workflows:\s*\[['"]verify['"]\]/.test(pagesCode)) {
    problems.push('pages.yml 必须通过 workflow_run 监听 workflows: ["verify"]（GIT-006）');
  }
  const pageIfLines = pagesCode.split('\n').filter((l) => l.startsWith('if:') && l.includes('github.event.'));
  const buildIf = pageIfLines.find((l) => l.includes('workflow_run.conclusion')) ?? '';
  for (const cond of [
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event == 'push'",
    "github.event.workflow_run.head_branch == 'main'",
  ]) {
    if (!buildIf.includes(cond)) problems.push(`pages.yml build.if 缺少必要条件：${cond}`);
  }
  const pinnedRef = `ref: ${ghExpr('github.event.workflow_run.head_sha')}`;
  if (/ref:\s*\$\{\{[^}]*\|\|/.test(pagesCode) || !pagesCode.includes(pinnedRef)) {
    problems.push(`pages.yml 必须把 checkout ref 固定为 ${pinnedRef}，不带回退 sha`);
  }
  if (!pagesCode.includes('git ls-remote origin refs/heads/main')) {
    problems.push('pages.yml 缺少「目标 sha 必须等于 origin/main 最新 sha」防乱序回滚检查');
  }
  if (!pagesCode.includes("needs.build.outputs.deploy == 'true'")) {
    problems.push('pages.yml deploy job 必须由 build.outputs.deploy 门控（过期构建结果不得部署）');
  }

  return { problems };
}

/** 按分组顺序生成一份「完整正确」的合成 yml：自检样本不依赖真实文件。 */
function syntheticYml(groups, { coverageGroup } = {}) {
  return (
    groups
      .map((g, i) => {
        const cov = coverageGroup === g.id ? ' --coverage' : '';
        const cmd = g.browser
          ? `xvfb-run -a -s "-screen 0 1280x760x24" ${RUNNER} --group ${g.id}${cov}`
          : `${RUNNER} --group ${g.id}${cov}`;
        return [`      - name: 阶段 ${i + 1}/${groups.length} · 自检合成 ${g.id}`, `        run: ${cmd}`].join('\n');
      })
      .join('\n') + '\n'
  );
}

/** 删掉整个「阶段 N/M」步骤（name + run 行），模拟合并事故里整段丢失。 */
function dropStage(ymlText, stage) {
  const lines = ymlText.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^-\\s*name:\\s*阶段 ${stage}/`).test(l.trim()));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^\s*-\s/.test(lines[end])) end++;
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
}

function syntheticPolicyInput() {
  const verifyText = [
    'name: verify',
    'concurrency:',
    `  group: verify-${ghExpr("github.event_name == 'push' && github.sha || github.ref")}`,
    `  cancel-in-progress: ${ghExpr("github.event_name != 'push'")}`,
    'jobs:',
    '  verify:',
    '    steps:',
    '      - uses: actions/checkout@v7',
    '      - uses: ./.github/actions/setup-node-deps',
  ].join('\n');
  const pagesText = [
    'name: pages',
    'on:',
    '  workflow_run:',
    '    workflows: ["verify"]',
    '    types: [completed]',
    '    branches: [main]',
    'jobs:',
    '  build:',
    `    if: ${ghExpr("github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'main'")}`,
    '    steps:',
    '      - uses: actions/checkout@v7',
    '        with:',
    `          ref: ${ghExpr('github.event.workflow_run.head_sha')}`,
    '      - name: freshness',
    '        run: git ls-remote origin refs/heads/main',
    '      - uses: ./.github/actions/setup-node-deps',
    '      - uses: actions/configure-pages@v6',
    '      - uses: actions/upload-pages-artifact@v5',
    '  deploy:',
    "    if: needs.build.result == 'success' && needs.build.outputs.deploy == 'true'",
    '    steps:',
    '      - uses: actions/deploy-pages@v5',
  ].join('\n');
  const showcaseText = [
    'name: showcase',
    'on:',
    '  workflow_dispatch:',
    'jobs:',
    '  capture:',
    '    steps:',
    '      - uses: actions/checkout@v7',
    '      - uses: ./.github/actions/setup-node-deps',
    '      - uses: ./.github/actions/prepare-browser-env',
  ].join('\n');
  return {
    verifyText,
    pagesText,
    showcaseText,
    localActions: ['setup-node-deps', 'prepare-browser-env'],
  };
}

/** 自检：守卫本身不能静默失效（样本全部合成，真实 yml 已坏时也能跑完）。 */
function selfTest(scripts, groups, suites) {
  const coverageGroup = groups.find((g) => suites.some((s) => s.group === g.id && s.cmd === 'npm run test:vitest'))?.id;
  const yml = syntheticYml(groups, { coverageGroup });
  const swap = (text, a, b) => text.replace(a, b);
  const stageLine = (n) => new RegExp(`run: .*--group ${groups[n - 1].id}`).exec(yml)[0];
  const policyCases = [
    { label: '完整 Actions 策略不误报', mutate: (p) => p, expect: (ps) => ps.length === 0 },
    {
      label: 'Pages 恢复 workflow_dispatch 绕过能报出',
      mutate: (p) => ({ ...p, pagesText: p.pagesText.replace('on:\n', 'on:\n  workflow_dispatch:\n') }),
      expect: (ps) => ps.some((x) => x.includes('workflow_dispatch')),
    },
    {
      label: 'Pages 漏掉 push 事件限制（PR sha 可能上线）能报出',
      mutate: (p) => ({ ...p, pagesText: p.pagesText.replace(" && github.event.workflow_run.event == 'push'", '') }),
      expect: (ps) => ps.some((x) => x.includes("github.event.workflow_run.event == 'push'")),
    },
    {
      label: 'Pages 去掉防乱序回滚检查能报出',
      mutate: (p) => ({ ...p, pagesText: p.pagesText.replace('git ls-remote origin refs/heads/main', 'echo skip') }),
      expect: (ps) => ps.some((x) => x.includes('防乱序回滚')),
    },
    {
      label: 'main push 恢复 cancel-in-progress 能报出',
      mutate: (p) => ({
        ...p,
        verifyText: p.verifyText.replace(
          `cancel-in-progress: ${ghExpr("github.event_name != 'push'")}`,
          'cancel-in-progress: true',
        ),
      }),
      expect: (ps) => ps.some((x) => x.includes('cancel-in-progress')),
    },
    {
      label: '回退到 Node 20 的 checkout@v4 能报出',
      mutate: (p) => ({ ...p, verifyText: p.verifyText.replace('actions/checkout@v7', 'actions/checkout@v4') }),
      expect: (ps) => ps.some((x) => x.includes('actions/checkout@v4')),
    },
    {
      label: '引用不存在的本地复合 action 能报出',
      mutate: (p) => ({
        ...p,
        showcaseText: p.showcaseText.replace('./.github/actions/prepare-browser-env', './.github/actions/not-exists'),
      }),
      expect: (ps) => ps.some((x) => x.includes('不存在的本地复合 action')),
    },
    {
      label: '绕过 setup-node-deps 直接写 npm ci 能报出',
      mutate: (p) => ({
        ...p,
        showcaseText: p.showcaseText.replace('uses: ./.github/actions/setup-node-deps', 'run: npm ci'),
      }),
      expect: (ps) => ps.some((x) => x.includes('setup-node-deps')),
    },
  ];
  const cases = [
    { label: '完整 yml 不误报', ymlText: yml, expect: (p) => p.length === 0 },
    {
      label: '整段删除阶段 6 能报出缺失分组',
      ymlText: dropStage(yml, 6),
      expect: (p) => p.some((x) => x.includes(groups[5].id) && x.includes('缺少分组') && x.includes('阶段 6')),
    },
    {
      label: '阶段里绕过执行器直接 npm run 能报出',
      ymlText: swap(yml, `run: ${RUNNER} --group ${groups[0].id}`, 'run: npm run check:version && npm run check:docs'),
      expect: (p) => p.some((x) => x.includes('绕过了统一执行器')),
    },
    {
      label: '分组与阶段错位能报出',
      ymlText: swap(yml, stageLine(2), `run: ${RUNNER} --group ${groups[2].id}`),
      expect: (p) => p.some((x) => x.includes(`分组「${groups[2].id}」`) && x.includes('重复')),
    },
    {
      label: '引用清单外的分组能报出',
      ymlText: swap(yml, `--group ${groups[6].id}`, '--group no-such-group'),
      expect: (p) => p.some((x) => x.includes('清单外的分组')),
    },
    {
      label: '缺分组能报出',
      ymlText: swap(yml, `--group ${groups[5].id}`, `--group ${groups[4].id}`),
      expect: (p) => p.some((x) => x.includes(`缺少分组「${groups[5].id}」`)),
    },
  ];
  const failed = [];
  let total = 0;
  for (const c of cases) {
    total++;
    const { problems } = checkCiSuites({ ymlText: c.ymlText, groups, suites, scripts });
    if (!c.expect(problems)) failed.push(c.label);
  }
  for (const c of policyCases) {
    total++;
    const problems = checkWorkflowPolicies(c.mutate(syntheticPolicyInput())).problems;
    if (!c.expect(problems)) failed.push(c.label);
  }
  return { failed, total };
}

const readScripts = () => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
const readRel = (rel) => readFileSync(path.join(root, rel), 'utf8');

/** 只在作为入口执行时跑检查，被 import 时保持纯函数语义。 */
function main() {
  console.log('CI 阶段 ↔ 清单分组 & GitHub Actions 策略一致性守卫');
  const self = selfTest(readScripts(), GROUPS, SUITES);
  for (const label of self.failed) console.error(`  ✗ 自检未通过：${label}`);
  if (self.failed.length) {
    console.error(`FAIL 守卫自检失败（${self.failed.length} 项）：检查逻辑已失效，先修 scripts/check-ci-suites.mjs`);
    process.exit(1);
  }
  console.log(`  ✓ 自检通过（${self.total} 项合成样本全部按预期判定）`);

  const actionsDir = path.join(root, '.github/actions');
  const localActions = readdirSync(actionsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const composites = {};
  for (const name of localActions) {
    const rel = `.github/actions/${name}/action.yml`;
    if (existsSync(path.join(root, rel))) composites[rel] = readRel(rel);
  }

  const { problems, stages } = checkCiSuites({ ymlText: readRel(YML_FILE), scripts: readScripts() });
  const { problems: policyProblems } = checkWorkflowPolicies({
    verifyText: readRel('.github/workflows/verify.yml'),
    pagesText: readRel('.github/workflows/pages.yml'),
    showcaseText: readRel('.github/workflows/showcase.yml'),
    composites,
    localActions,
  });
  const allProblems = [...problems, ...policyProblems];
  const covered = [...stages.keys()];
  console.log(
    `  ${covered.length}/${GROUPS.length} 个分组已被 CI 阶段执行（${covered.join(' → ')}） · 清单 ${SUITES.length} 个套件 · 本地复合 action ${localActions.length} 个`,
  );

  if (allProblems.length) {
    console.error(`FAIL CI / Actions 配置不一致（${allProblems.length} 项）：`);
    for (const p of allProblems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('PASS CI 阶段与清单分组一一对应，Pages / 并发 / Action 版本与本地复合 action 策略全部通过');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
