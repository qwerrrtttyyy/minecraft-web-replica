/**
 * #54 淘汰验收：CJS 快照脚本 / 目录 / verify 入口全部移除，
 * 且剩余检查脚本（*-check.cjs / *-check.mjs）不再 require test/logic 或 test/terrain-logic。
 */
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const yml = readFileSync(path.join(root, '.github/workflows/verify.yml'), 'utf8');
const checks = [
  ['build-test-snapshot.mjs 已删除', !existsSync(path.join(root, 'scripts/build-test-snapshot.mjs'))],
  ['test/logic 快照目录已删除', !existsSync(path.join(root, 'test/logic'))],
  ['test/terrain-logic 快照目录已删除', !existsSync(path.join(root, 'test/terrain-logic'))],
  ['test:snapshot 脚本已移除', !('test:snapshot' in pkg.scripts)],
  ['verify 链无 test:snapshot', !pkg.scripts.verify.includes('npm run test:snapshot &&')],
  ['verify:node 链无 test:snapshot', !pkg.scripts['verify:node'].includes('npm run test:snapshot &&')],
  // 词边界判定：test:snapshot-retired 等带后缀的合法入口不得被误判为快照入口复活
  ['CI 链无 test:snapshot', !/npm run test:snapshot(?![-\w])/.test(yml)],
  [
    '剩余检查脚本（*-check.cjs / *-check.mjs）不依赖快照目录',
    readdirSync(path.join(root, 'test'))
      .filter((f) => /-check\.(cjs|mjs)$/.test(f))
      .every((f) => {
        const t = readFileSync(path.join(root, 'test', f), 'utf8');
        return (
          !/\.\/(logic|terrain-logic)\//.test(t) &&
          !/path\.join\(__dirname,\s*'terrain-logic'\)/.test(t) &&
          !/path\.join\(__dirname,\s*'logic'\)/.test(t)
        );
      }),
  ],
];

let failed = 0;
console.log('CJS 快照淘汰守卫');
for (const [name, ok] of checks) {
  console.log(`  ${ok ? '✓' : '✗'} ${name}`);
  if (!ok) failed++;
}
if (failed) {
  console.error(`FAIL 快照机制尚未淘汰干净（${failed} 项）`);
  process.exit(1);
}
console.log(`PASS 快照机制已淘汰（${checks.length} 项）`);
