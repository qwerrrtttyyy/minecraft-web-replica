/**
 * #58 负向守卫：故意漏字段的 BiomeProfile 必须被 tsc 拒绝。
 * 若编译通过，说明类型守卫已失效（字段变成可选或 Record 约束丢失）。
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const tsc = path.join(root, 'node_modules', '.bin', 'tsc');
const run = spawnSync(tsc, ['-p', path.join(root, 'test/types/tsconfig.json')], {
  cwd: root,
  encoding: 'utf8',
});
const output = (run.stdout || '') + (run.stderr || '');

console.log('BIOME_PROFILES 类型守卫（负向）');
if (run.status === 0) {
  console.error('FAIL 故意漏 caneChance 的 BiomeProfile 竟然编译通过，类型守卫失效');
  process.exit(1);
}
if (!output.includes('caneChance')) {
  console.error(`FAIL tsc 报错但不是缺字段：${output.slice(0, 400)}`);
  process.exit(1);
}
console.log('PASS 漏字段被 tsc 拒绝（TS2741），类型守卫有效');
