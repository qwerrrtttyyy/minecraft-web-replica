/**
 * 文档一致性门禁（评估报告 P2「文档与代码系统性漂移，且没有门禁」）。
 *
 * 只检查「能从唯一真源推导、且文档必须写对」的硬事实：
 * 版本号、方块 / 群系 / 植物数量、id 分配、测试清单与 CHANGELOG 落款。
 * 语气、篇幅、排版不在检查范围内——那是人的判断，不是机器该管的。
 *
 * 运行：npm run check:docs（verify 的 gate 阶段）
 */
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(p, 'utf8');
const pkg = JSON.parse(read('package.json'));
const versionSrc = read('src/core/version.ts');
const VERSION = versionSrc.match(/export const VERSION\s*=\s*'([^']+)'/)?.[1];
const RELEASE = versionSrc.match(/export const RELEASE\s*=\s*'([^']+)'/)?.[1];
const readme = read('README.md');
const agents = read('AGENTS.md');
const testing = read('docs/TESTING.md');
const changelog = read('CHANGELOG.md');
const suites = read('scripts/test-suites.mjs');

/** [说明, 条件, 失败提示] */
const checks = [
  [
    'README 当前非正式版与 version.ts 一致',
    !!VERSION && readme.includes(`当前非正式版：${VERSION}`),
    `README 应包含「当前非正式版：${VERSION}」`,
  ],
  [
    'README 当前正式版与 version.ts 一致',
    !!RELEASE && readme.includes(`当前正式版：${RELEASE}`),
    `README 应包含「当前正式版：${RELEASE}」`,
  ],
  ['README 写明 22 种插件植物', /22 种植物/.test(readme), 'README 应写明「22 种植物」'],
  ['README 写明 16 条生态规则（不含凋落物循环）', /16 条规则/.test(readme), 'README 应写明「16 条规则」'],
  ['README 写明 24 个群系', /24 个群系|24 群系/.test(readme), 'README 应写明 24 个群系'],
  ['README 写明内置方块 201 种', /\*\*201\*\*|201 种|共 201/.test(readme), 'README 应写明内置方块 201 种'],
  ['README 写明最大方块 id 229', /最大 id 229/.test(readme), 'README 应写明最大 id 229'],
  ['README 已登记 test:wind', readme.includes('test:wind'), 'README 测试表应包含 test:wind'],
  ['README 已登记 test:bee', readme.includes('test:bee'), 'README 测试表应包含 test:bee'],
  ['README 已登记 test:ocean', readme.includes('test:ocean'), 'README 测试表应包含 test:ocean'],
  ['AGENTS 写明 22 种植物', /22 种/.test(agents), 'AGENTS 应写明 22 种植物'],
  ['AGENTS 写明新花卉 id 190~197', /190~197/.test(agents), 'AGENTS 应写明新花卉 id 190~197'],
  ['AGENTS 写明深邃之海段 id 201~229', /201~229/.test(agents), 'AGENTS 应写明深邃之海 id 段'],
  ['AGENTS 写明下一个内置 id 从 230 起', /从 230 起|从 \*\*230\*\* 起/.test(agents), 'AGENTS 应写明新内置从 230 起'],
  ['TESTING 已登记 test:wind', testing.includes('test:wind'), 'docs/TESTING.md 应包含 test:wind'],
  ['TESTING 已登记 test:bee', testing.includes('test:bee'), 'docs/TESTING.md 应包含 test:bee'],
  ['TESTING 已登记 test:ids', testing.includes('test:ids'), 'docs/TESTING.md 应包含 test:ids'],
  ['TESTING 已登记 test:ocean', testing.includes('test:ocean'), 'docs/TESTING.md 应包含 test:ocean'],
  ['CHANGELOG 已记录愿春风永续', changelog.includes('愿春风永续'), 'CHANGELOG 应记录「愿春风永续」'],
  ['CHANGELOG 已记录深邃之海', changelog.includes('深邃之海'), 'CHANGELOG 应记录「深邃之海」'],
  ['CHANGELOG 已记录当前版本', !!VERSION && changelog.includes(`[${VERSION}]`), `CHANGELOG 应包含 [${VERSION}]`],
  ['verify 链包含 test:wind', pkg.scripts.verify.includes('test:wind'), 'package.json verify 应包含 test:wind'],
  ['verify 链包含 test:bee', pkg.scripts.verify.includes('test:bee'), 'package.json verify 应包含 test:bee'],
  ['verify 链包含 test:ids', pkg.scripts.verify.includes('test:ids'), 'package.json verify 应包含 test:ids'],
  ['verify 链包含 test:ocean', pkg.scripts.verify.includes('test:ocean'), 'package.json verify 应包含 test:ocean'],
  [
    '测试清单包含 wind / bee / ocean / block-id-budget',
    suites.includes("id: 'wind'") &&
      suites.includes("id: 'bee'") &&
      suites.includes("id: 'ocean'") &&
      suites.includes("id: 'block-id-budget'"),
    'scripts/test-suites.mjs 应登记四组测试',
  ],
];

let failed = 0;
for (const [name, cond, hint] of checks) {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    console.error(`FAIL  ${name} — ${hint}`);
    failed++;
  }
}
if (failed) {
  console.error(`[docs] ${failed} 项文档一致性检查失败`);
  process.exit(1);
}
console.log(`[docs] ${checks.length} 项文档一致性检查通过`);
