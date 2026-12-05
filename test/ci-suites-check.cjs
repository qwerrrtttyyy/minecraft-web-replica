/**
 * CI 链一致性守卫：`npm run verify` 的验收入口必须在 .github/workflows/verify.yml
 * 的 7 阶段里真实执行，否则本地绿而 CI 漏检（id 预算守卫曾因此不在 CI 跑）。
 */
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const yml = readFileSync(path.join(root, '.github/workflows/verify.yml'), 'utf8');

const REQUIRED = [
  'npm run test:ids',
  'npm run test:litter',
  'npm run test:wind',
  'npm run test:bee',
  'npm run test:options-closure',
  'npm run test:gen-hash',
  'npm run test:cold-wave',
  'npm run test:experiments3d',
];

let failed = 0;
console.log('CI 链覆盖守卫');
for (const suite of REQUIRED) {
  const ok = yml.includes(suite);
  console.log(`  ${ok ? '✓' : '✗'} ${suite}`);
  if (!ok) failed++;
}
if (failed) {
  console.error(`FAIL CI 链缺少 ${failed} 个 verify 入口`);
  process.exit(1);
}
console.log(`PASS CI 链覆盖 ${REQUIRED.length} 个 verify 入口`);
