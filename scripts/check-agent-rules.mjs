/**
 * Agent 规则集门禁。
 *
 * 校验「规则条文（docs/agent/rules/*.md）」「机器可读清单（rules.json）」
 * 「索引页（rules/README.md）」三者一致，防止规则集腐化——本仓库的历史教训是
 * 文档一旦失去机器校验，几个月内就会与代码漂移。
 *
 * 用法：
 *   node scripts/check-agent-rules.mjs          校验（CI 用）
 *   node scripts/check-agent-rules.mjs --write  重生成 rules.json 与索引表
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const RULES_DIR = 'docs/agent/rules';
const INDEX_FILE = RULES_DIR + '/README.md';
const MANIFEST_FILE = RULES_DIR + '/rules.json';
const AGENTS_FILE = 'AGENTS.md';
const DOCS_INDEX = 'docs/README.md';

const GROUPS = [
  { prefix: 'WF', title: '工作流', file: 'workflow.md' },
  { prefix: 'ARC', title: '架构', file: 'architecture.md' },
  { prefix: 'DATA', title: '数据完整性', file: 'data-integrity.md' },
  { prefix: 'TST', title: '测试与门禁', file: 'testing.md' },
  { prefix: 'DOC', title: '文档纪律', file: 'documentation.md' },
  { prefix: 'GIT', title: '分支与发布', file: 'git-and-release.md' },
  { prefix: 'AGT', title: 'Agent 守则', file: 'agent-conduct.md' },
  { prefix: 'EXP', title: '实验与性能', file: 'experiment-and-performance.md' },
];

const SEVERITIES = ['MUST', 'SHOULD', 'MAY'];
const PUNCT =
  '!"#$%&\'()*+,./:;<=>?@[\\]^' + String.fromCharCode(96) + '{|}~' + '·—–‘’“”…、。，；：？！（）【】《》〈〉「」『』';

const read = (p) => readFileSync(p, 'utf8');

/** 列出目录下的 .md 文件（不递归） */
function readdirMd(dir) {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    return [];
  }
}

/** GitHub 风格锚点：小写 → 去标点 → 空格转连字符 */
function slug(title) {
  return title
    .toLowerCase()
    .trim()
    .split('')
    .filter((c) => PUNCT.indexOf(c) < 0)
    .join('')
    .split(' ')
    .join('-');
}

/** 解析一个规则文件：抽出每条规则的 id / 标题 / 级别 / 正文 */
function parseRules(file) {
  const text = read(RULES_DIR + '/' + file);
  const lines = text.split('\n');
  const rules = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith('### ')) {
      const head = line.slice(4).trim();
      const sp = head.indexOf(' ');
      const id = sp < 0 ? head : head.slice(0, sp);
      const title =
        sp < 0
          ? ''
          : head
              .slice(sp + 1)
              .replace(/^[·・]\s*/, '')
              .trim();
      current = { id, title, severity: '', body: '', file };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (current.severity === '' && line.startsWith('**级别**：')) {
      current.severity = line.slice('**级别**：'.length).trim();
    }
    current.body += line + '\n';
  }
  return rules;
}

function buildManifest() {
  const rules = [];
  for (const g of GROUPS) {
    for (const r of parseRules(g.file)) {
      rules.push({
        id: r.id,
        title: r.title,
        severity: r.severity,
        group: g.prefix,
        file: g.file,
        anchor: slug(r.id + ' · ' + r.title),
      });
    }
  }
  return { version: 1, generated_by: 'scripts/check-agent-rules.mjs', groups: GROUPS, rules };
}

/** 索引页里的规则表（生成器与校验器共用同一套渲染） */
function renderTable(manifest) {
  const rows = [];
  for (const g of GROUPS) {
    const own = manifest.rules.filter((r) => r.group === g.prefix);
    const must = own.filter((r) => r.severity === 'MUST').length;
    rows.push(
      '| ' +
        g.prefix +
        ' | [' +
        g.title +
        '](' +
        g.file +
        ') | ' +
        own.length +
        ' | ' +
        must +
        ' | ' +
        own.map((r) => r.id).join(' / ') +
        ' |',
    );
  }
  return rows.join('\n');
}

const manifest = buildManifest();
const write = process.argv.includes('--write');
const checks = [];
const add = (name, ok, hint) => checks.push([name, ok, hint]);

// 1) 规则文件齐全
for (const g of GROUPS) {
  add('规则文件存在：' + g.file, existsSync(RULES_DIR + '/' + g.file), '缺少 ' + RULES_DIR + '/' + g.file);
}

// 2) 规则文件之间不得再新增未登记的分册
const known = GROUPS.map((g) => g.file);
const onDisk = readdirMd(RULES_DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');
for (const f of onDisk) {
  add('规则分册已登记：' + f, known.includes(f), f + ' 未登记进 scripts/check-agent-rules.mjs 的 GROUPS');
}

// 3) 每册至少一条规则
for (const g of GROUPS) {
  const n = manifest.rules.filter((r) => r.file === g.file).length;
  add('规则分册非空：' + g.file, n > 0, g.file + ' 没有解析到任何规则');
}

// 4) ID 唯一 + 格式 + 前缀归属
const ids = manifest.rules.map((r) => r.id);
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
add('规则 ID 全局唯一', dupes.length === 0, '重复 ID：' + dupes.join(', '));
for (const r of manifest.rules) {
  add('规则 ID 格式合法：' + r.id, /^[A-Z]{2,4}-[0-9]{3}$/.test(r.id), r.id + ' 不符合 [A-Z]{2,4}-NNN');
  const g = GROUPS.find((x) => x.prefix === r.id.split('-')[0]);
  add('规则归属分组正确：' + r.id, !!g && g.file === r.file, r.id + ' 与所属分册不一致');
  add('规则标题非空：' + r.id, r.title.length > 0, r.id + ' 缺少标题');
  add('规则级别合法：' + r.id, SEVERITIES.includes(r.severity), r.id + ' 的级别是 ' + r.severity);
}

// 5) 锚点唯一
const anchors = manifest.rules.map((r) => r.anchor);
const dupAnchors = anchors.filter((a, i) => anchors.indexOf(a) !== i);
add('规则锚点唯一', dupAnchors.length === 0, '重复锚点：' + dupAnchors.join(', '));

// 6) 规则正文非空（防止「有标题没内容」的空规则）
for (const r of manifest.rules) {
  const parsed = parseRules(r.file).find((x) => x.id === r.id);
  const len = parsed ? parsed.body.trim().length : 0;
  add('规则正文非空：' + r.id, len >= 40, r.id + ' 正文过短（' + len + ' 字符）');
}

// 7) 每个分组至少一条 MUST
for (const g of GROUPS) {
  const must = manifest.rules.filter((r) => r.group === g.prefix && r.severity === 'MUST').length;
  add('分组含 MUST 规则：' + g.prefix, must > 0, g.prefix + ' 组没有 MUST 级规则');
}

// 8) rules.json 与规则文件一致（清单不过期）
let manifestOnDisk = null;
try {
  manifestOnDisk = JSON.parse(read(MANIFEST_FILE));
} catch (e) {
  add('rules.json 可解析', false, '解析失败：' + e.message);
}
if (manifestOnDisk) {
  add('rules.json 可解析', true, '');
  const a = JSON.stringify(manifestOnDisk.rules || []);
  const b = JSON.stringify(manifest.rules);
  add(
    'rules.json 与规则文件一致（清单未过期）',
    a === b,
    'rules.json 与 docs/agent/rules/*.md 不同步——执行 node scripts/check-agent-rules.mjs --write',
  );
  const gA = JSON.stringify(manifestOnDisk.groups || []);
  const gB = JSON.stringify(GROUPS);
  add('rules.json 分组登记一致', gA === gB, 'rules.json 的 groups 与脚本 GROUPS 不一致——执行 --write');
}

// 9) 索引页覆盖全部规则
const index = existsSync(INDEX_FILE) ? read(INDEX_FILE) : '';
const expectedTable = renderTable(manifest);
add(
  '索引页包含生成的规则总表',
  index.includes(expectedTable),
  'rules/README.md 的规则总表与实际规则不一致——执行 node scripts/check-agent-rules.mjs --write',
);
for (const r of manifest.rules) {
  add('索引页登记规则：' + r.id, index.includes(r.id), 'rules/README.md 未列出 ' + r.id);
}
for (const g of GROUPS) {
  add('索引页链接分册：' + g.file, index.includes('(' + g.file + ')'), 'rules/README.md 未链接 ' + g.file);
}

// 10) 交叉引用锚点可解析
const anchorToId = {};
for (const r of manifest.rules) anchorToId[r.anchor] = r.id;
for (const g of GROUPS) {
  const text = read(RULES_DIR + '/' + g.file);
  for (const m of text.matchAll(/\]\(#([^)]+)\)/g)) {
    add('交叉引用可解析：' + g.file + ' → #' + m[1], !!anchorToId[m[1]], '锚点 #' + m[1] + ' 不对应任何规则');
  }
}

// 11) 入口文档指向规则集
const agents = read(AGENTS_FILE);
add(
  'AGENTS.md 链接规则集索引',
  agents.includes('docs/agent/rules/README.md'),
  'AGENTS.md 应链接 docs/agent/rules/README.md',
);
const docsIndex = read(DOCS_INDEX);
add(
  'docs/README.md 链接规则集索引',
  docsIndex.includes('agent/rules/README.md'),
  'docs/README.md 应链接 agent/rules/README.md',
);

// 12) 规则集不与被取代的旧口径并存
add(
  '规则集取代 AGENTS.md 旧硬规则表',
  !agents.includes('## 3. 硬规则（摘要）'),
  'AGENTS.md 仍保留旧「硬规则（摘要）」章节，应改为指向 docs/agent/rules/',
);

if (write) {
  writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const start = index.indexOf('<!-- RULES:START -->');
  const end = index.indexOf('<!-- RULES:END -->');
  if (start >= 0 && end > start) {
    const head = index.slice(0, start + '<!-- RULES:START -->'.length);
    const tail = index.slice(end);
    writeFileSync(INDEX_FILE, head + '\n\n' + expectedTable + '\n\n' + tail, 'utf8');
  }
  console.log('[rules] 已重生成 ' + MANIFEST_FILE + '（' + manifest.rules.length + ' 条规则）');
  process.exit(0);
}

let failed = 0;
for (const [name, ok, hint] of checks) {
  if (ok) {
    console.log('PASS  ' + name);
  } else {
    console.error('FAIL  ' + name + ' — ' + hint);
    failed++;
  }
}
if (failed) {
  console.error('[rules] ' + failed + ' 项规则集检查失败（共 ' + checks.length + ' 项）');
  process.exit(1);
}
console.log('[rules] ' + checks.length + ' 项规则集检查通过（' + manifest.rules.length + ' 条规则）');
