#!/usr/bin/env node
/**
 * CI 阶段 ↔ 测试清单一致性守卫。
 *
 * 背景：2026-12-05 的合并事故（453806f）把 `.github/workflows/verify.yml` 的阶段 6
 * 整段丢了 15 个套件，本地毫无症状，只有 CI 少跑。重构后 workflow 不再复制命令链：
 * 每个阶段只调用统一执行器 `node scripts/run-verify.mjs --group <分组>`，分组内容只在
 * `scripts/test-suites.mjs` 维护一份。本守卫校验「CI 阶段 ↔ 清单分组」一一对应。
 *
 * 断言（任一不满足即 exit 1）：
 *   1. 清单的每个分组（GROUPS 顺序）都在 CI 占一个阶段，阶段号 `阶段 N/M` 连续且 M = 分组数；
 *   2. 每个阶段只执行一条命令：统一执行器 + 该阶段对应的分组；
 *   3. 不允许在阶段里绕过执行器直接 `npm run ...` 复制命令链；
 *   4. 分组不得重复、不得引用清单外的分组；
 *   5. `--coverage` 只能挂在含 test:vitest 的分组上，且 test:coverage 必须登记在 MANUAL；
 *   6. 未知参数一律 FAIL。
 *
 * 注释行（`#` 开头）不参与解析，否则「注释里提了一句」就能骗过守卫。
 * 每次运行都会先跑自检：喂合成 yml，删阶段 / 换分组 / 直接 npm run 都必须报错。
 *
 * 运行：npm run check:ci（= npm run test:ci-suites，verify 链 gate 阶段）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GROUPS, MANUAL, SUITES } from './test-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YML_FILE = '.github/workflows/verify.yml';
const RUNNER = 'node scripts/run-verify.mjs';
const ALLOWED_FLAGS = new Set(['--coverage']);

/** 阶段 run 的合法形态：可选的 xvfb-run 前缀 + 统一执行器 + --group <id> + 允许的参数。 */
const RUN_RE = /^(?:xvfb-run [^&|;]*? )?node scripts\/run-verify\.mjs (--group [a-z-]+(?: --[a-z-]+)*)$/;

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

const readScripts = () => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
const readYml = () => readFileSync(path.join(root, YML_FILE), 'utf8');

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

/** 自检：守卫本身不能静默失效（样本全部合成，真实 yml 已坏时也能跑完）。 */
function selfTest(scripts, groups, suites) {
  const coverageGroup = groups.find((g) => suites.some((s) => s.group === g.id && s.cmd === 'npm run test:vitest'))?.id;
  const yml = syntheticYml(groups, { coverageGroup });
  const swap = (text, a, b) => text.replace(a, b);
  const stageLine = (n) => new RegExp(`run: .*--group ${groups[n - 1].id}`).exec(yml)[0];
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
  for (const c of cases) {
    const { problems } = checkCiSuites({ ymlText: c.ymlText, groups, suites, scripts });
    if (!c.expect(problems)) failed.push(c.label);
  }
  return failed;
}

const scripts = readScripts();

/** 只在作为入口执行时跑检查，被 import 时保持纯函数语义。 */
function main() {
  console.log('CI 阶段 ↔ 清单分组一致性守卫');
  const selfFailed = selfTest(scripts, GROUPS, SUITES);
  for (const label of selfFailed) console.error(`  ✗ 自检未通过：${label}`);
  if (selfFailed.length) {
    console.error(`FAIL 守卫自检失败（${selfFailed.length} 项）：检查逻辑已失效，先修 scripts/check-ci-suites.mjs`);
    process.exit(1);
  }
  console.log('  ✓ 自检通过（6 项：不误报 / 缺阶段 / 绕过执行器 / 错位 / 分组不存在 / 缺分组）');

  const { problems, stages } = checkCiSuites({ ymlText: readYml(), scripts });
  const covered = [...stages.keys()];
  console.log(
    `  ${covered.length}/${GROUPS.length} 个分组已被 CI 阶段执行（${covered.join(' → ')}） · 清单 ${SUITES.length} 个套件`,
  );

  if (problems.length) {
    console.error(`FAIL CI 阶段与测试清单不一致（${problems.length} 项）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('PASS CI 阶段与清单分组一一对应，且每段只调用统一执行器');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
