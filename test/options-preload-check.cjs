/**
 * 移动端首屏预载语义守卫：证明我们没有通过放宽阈值来掩盖 residentCount 异常。
 * 只做源码/测试契约断言，不启动浏览器。
 */
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const main = read('src/main.ts');
const chunks = read('src/world/chunkManager.ts');
const options = read('test/options-check.mjs');

const checks = [
  ['移动端 startupRadius 仍为 2 / 桌面 3', main.includes('const startupRadius = isMobile ? 2 : 3;')],
  ['首屏加载仍以 startupRadius 为半径', main.includes('Math.min(settings.renderDistance, startupRadius)')],
  ['residentCount 统计 world.chunks.size', chunks.includes('return this.world.chunks.size;')],
  ['initialLoad 用螺旋半径加载', chunks.includes('const list = this.spiral(radius);')],
  ['预载阈值仍为 < 49（未放宽）', options.includes('mobUi.startupRadius === 2 && mobUi.residents < 49')],
  ['移动端段先归一化渲染距离到默认 3', options.includes("await setSlider(mob, '渲染距离', 3);")],
  ['读取 residentCount 前等待驻留回落到阈值内', options.includes('window.__mc.chunks.residentCount < 49')],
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
