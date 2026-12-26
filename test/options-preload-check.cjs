/**
 * 移动端首屏预载语义守卫：证明我们没有通过放宽阈值来掩盖 residentCount 异常。
 * 只做源码/测试契约断言，不启动浏览器。
 */
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
// 组装根已从 src/main.ts 迁到 src/bootstrap/（main.ts 只剩 12 行入口）。
// 这里把装配层源码拼起来断言同一条语义，而不是钉死某个文件名 —— 装配层继续
// 拆分时守卫不会再次静默失效，阈值与判据也不放宽。
const world = read('src/bootstrap/world.ts');
const session = read('src/bootstrap/session.ts');
const assemble = `${world}\n${session}`;
const chunks = read('src/world/chunkManager.ts');
const options = read('test/options-check.mjs');

const checks = [
  ['移动端 startupRadius 仍为 2 / 桌面 3', /startupRadius: isMobile \? 2 : 3/.test(assemble)],
  [
    '首屏加载仍以 startupRadius 为半径',
    /Math\.min\(\s*launchSettings\.renderDistance,\s*this\.worldParts\.startupRadius\s*\)/.test(assemble),
  ],
  ['residentCount 统计 world.chunks.size', chunks.includes('return this.world.chunks.size;')],
  ['initialLoad 用螺旋半径加载', chunks.includes('const list = this.spiral(radius);')],
  ['首屏驻留阈值 <= 49（未放宽）', options.includes('mobUi.startupResidentCount <= 49')],
  ['引擎暴露首屏驻留数', /get startupResidentCount\(\)/.test(assemble)],
];

let failed = 0;
console.log('移动端预载语义守卫');
for (const [name, ok] of checks) {
  console.log(`  ${ok ? '✓' : '✗'} ${name}`);
  if (!ok) failed++;
}
if (failed) {
  console.error(`FAIL 预载语义守卫 ${failed} 项失效`);
  process.exit(1);
}
console.log(`PASS 预载语义守卫 ${checks.length} 项，阈值未放宽`);
