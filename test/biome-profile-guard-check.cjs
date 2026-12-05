/**
 * #58 负向守卫：故意漏字段的 BiomeProfile 必须被类型检查拒绝。
 * 若编译通过，说明类型守卫已失效（字段变成可选或 Record 约束丢失）。
 *
 * 编译器用仓库锁定的 tsgo（@typescript/native-preview）：typescript 已从
 * devDependencies 移除，node_modules/.bin/tsc 在 fresh install 下不存在，
 * 旧写法会让守卫自身在 npm ci 后直接失效（spawnSync ENOENT、输出为空，
 * 报「tsc 报错但不是缺字段」误导排查方向）。
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const compiler = path.join(root, 'node_modules', '.bin', 'tsgo');
const run = spawnSync(compiler, ['-p', path.join(root, 'test/types/tsconfig.json')], {
  cwd: root,
  encoding: 'utf8',
});
const output = (run.stdout || '') + (run.stderr || '');

console.log('BIOME_PROFILES 类型守卫（负向）');
if (run.error && run.error.code === 'ENOENT') {
  console.error(`FAIL 找不到编译器 ${compiler}（请先 npm ci）`);
  process.exit(1);
}
if (run.status === 0) {
  console.error('FAIL 故意漏 caneChance 的 BiomeProfile 竟然编译通过，类型守卫失效');
  process.exit(1);
}
if (!output.includes('caneChance')) {
  console.error(`FAIL tsgo 报错但不是缺字段：${output.slice(0, 400)}`);
  process.exit(1);
}
console.log('PASS 漏字段被 tsgo 拒绝（TS2741），类型守卫有效');
