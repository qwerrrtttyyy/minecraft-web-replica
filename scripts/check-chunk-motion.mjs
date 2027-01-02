/**
 * 区块顶点位移 TSL 等价契约自检（生产化 L1 · injectSway / injectWaterWave）。
 *
 * 用 Vite SSR 直接加载真实现（不吃默认构建的 stub 别名），three 0.170 的 WebGPU
 * 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 覆盖：positionNode 与 GLSL begin_vertex 注入的坐标系 / 时机一致、风摆与浪形
 * 关键公式逐式对照、number 型 uniform 帧同步、5 频展开、按通道分发、
 * 默认（WebGL）轨道零影响护栏。
 *
 * 用法：node scripts/check-chunk-motion.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond, hint = '') => checks.push({ name, cond: !!cond, hint });

globalThis.self = globalThis;
const server = await createServer({
  configFile: false,
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const motion = await server.ssrLoadModule('/src/gfx/webgpu/tslChunkMotion.ts');
  const THREE = await import('three');

  const kernel = src('src/gfx/webgpu/tslChunkMotion.ts');
  const chunkLight = src('src/gfx/webgpu/tslChunkLight.ts');
  const cm = src('src/world/chunkManager.ts');
  const suites = src('scripts/test-suites.mjs');

  // GLSL 注入原文
  // 文件里 injectWaterWave 在 injectSway 之前，按实际出现顺序切
  const waveGlsl = cm.slice(cm.indexOf('function injectWaterWave('), cm.indexOf('function injectSway('));
  const swayGlsl = cm.slice(cm.indexOf('function injectSway('), cm.indexOf('interface DirtyEntry'));
  ok(
    'sway / wave 两段 GLSL 注入都在主链里',
    swayGlsl.includes('transformed.x +=') && waveGlsl.includes('transformed.y +='),
  );

  const u = {
    waterTime: { value: 0 },
    windDir: { value: new THREE.Vector2(1, 0) },
    windStrength: { value: 0.3 },
    windGust: { value: 0 },
    tide: { value: 0 },
    waveAmp: { value: 1 },
  };
  const swayNode = motion.createChunkMotionPositionNode('sway', u);
  const waveNode = motion.createChunkMotionPositionNode('wave', u);
  ok('两档都能构建出 positionNode', swayNode != null && waveNode != null && swayNode !== waveNode);
  ok('导出签名常量（9 条）', motion.CHUNK_MOTION_TSL_SIGNATURE.length === 9);

  // ---- 坐标系 / 时机 ----
  ok(
    '世界坐标与 GLSL 同式：modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz',
    kernel.includes('modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz') &&
      swayGlsl.includes('(modelMatrix * vec4(position, 1.0)).xyz') &&
      waveGlsl.includes('(modelMatrix * vec4(position, 1.0)).xyz'),
  );
  ok(
    'delta 基于 positionGeometry 避免自引用，且返回 positionGeometry + delta',
    kernel.includes('positionGeometry.add(') && !kernel.includes('positionLocal.assign('),
  );
  ok(
    'positionNode 由 createChunkLightNodeMaterial 按选项挂到材质',
    chunkLight.includes('materialAny.positionNode = createChunkMotionPositionNode(o.motion, o.motionUniforms)') &&
      chunkLight.includes("'sway'（不透明 / 半透明）"),
  );
  ok(
    'GLSL 注入时机是 begin_vertex 之后的 transformed（局部坐标）',
    swayGlsl.includes('#include <begin_vertex>') && waveGlsl.includes('#include <begin_vertex>'),
  );

  // ---- 风摆逐式 ----
  ok(
    '相位 / 每株哈希同式',
    kernel.includes('wPos.x.mul(0.63).add(wPos.z.mul(0.71))') &&
      kernel.includes('wPos.xz.floor().dot(vec2(127.1, 311.7))') &&
      kernel.includes('43758.5453') &&
      swayGlsl.includes('swayPos.x * 0.63 + swayPos.z * 0.71') &&
      swayGlsl.includes('vec2(127.1, 311.7)'),
  );
  ok(
    'amp / gustWave / wind / bend / flutter 常量同式',
    ['0.58', '0.42', '0.62', '0.38', '0.55', '0.45', '0.03', '0.05', '3.1', '1.9', '3.3'].every(
      (t) => kernel.includes(t) && swayGlsl.includes(t),
    ) && kernel.includes('float(0.03).add(wind.mul(0.05)).mul(amp)'),
  );
  ok(
    '风向弯曲 + 抖动 + 无风呼吸三项都沿 x / z 且门控 aSway > 0',
    kernel.includes('uWindDir.x') &&
      kernel.includes('uWindDir.y') &&
      kernel.includes('flutter.mul(0.85)') &&
      kernel.includes('flutter.mul(0.65)') &&
      kernel.includes('mul(0.018)') &&
      kernel.includes('mul(0.014)') &&
      kernel.includes('select(aSway.greaterThan(0.0)') &&
      swayGlsl.includes('if (aSway > 0.0)'),
  );

  // ---- 浪形逐式 ----
  ok(
    '开阔度 / 风向归一化 / 振幅同式',
    kernel.includes('aSway.clamp(0.0, 1.0)') &&
      kernel.includes('uWindDir.add(vec2(1e-5, 0.0)).normalize()') &&
      waveGlsl.includes('normalize(uWindDir + vec2(1e-5, 0.0))'),
  );
  ok(
    '5 频在构图期展开，与 OCEAN.WAVE_BANDS 同源',
    kernel.includes('i < OCEAN.WAVE_BANDS') &&
      kernel.includes("import { OCEAN } from '../../core/oceanTuning'") &&
      src('src/core/oceanTuning.ts').includes('WAVE_BANDS: 5') &&
      waveGlsl.includes('OCEAN.WAVE_BANDS'),
  );
  ok(
    '黄金角 / 波数 / 相位 / falloff 常量同式',
    ['2.39996', '0.55', '0.73', '0.45', '1.1', '0.27', '0.65', '1.37', '0.35'].every(
      (t) => kernel.includes(t) && waveGlsl.includes(t),
    ),
  );
  ok(
    '潮位 / 夹取 / 只改 y 同式',
    kernel.includes('clamp(-0.12, 0.5)') &&
      kernel.includes('uTide.mul(open)') &&
      kernel.includes('positionGeometry.add(vec3(float(0.0), disp, float(0.0))') &&
      waveGlsl.includes('clamp(h * 0.085 * amp + uTide * open, -0.12, 0.5)') &&
      waveGlsl.includes('transformed.y += disp'),
  );

  // ---- uniform 帧同步与通道分发 ----
  ok(
    'number 型 uniform 全部用 onFrameUpdate 回读主链（避免时间 / 风场脱钩）',
    kernel.includes('uniform(ref.value).onFrameUpdate(() => ref.value)') &&
      (kernel.match(/frameUniform\(u\./g) ?? []).length >= 5 &&
      kernel.includes('const uWindDir = uniform(u.windDir.value)'),
  );
  ok(
    'ChunkManager 传同一份每帧 uniform 集合，按通道分发 sway / wave',
    cm.includes('const motionUniforms = {') &&
      cm.includes('waterTime: this.waterTime') &&
      cm.includes('waveAmp: this.waterUniforms.uWaveAmp') &&
      (cm.match(/motion: 'sway'/g) ?? []).length === 2 &&
      (cm.match(/motion: 'wave'/g) ?? []).length === 1,
  );
  ok(
    '默认轨道零影响：GLSL 注入链仍由 !nodeTrack 包裹',
    cm.includes('if (!nodeTrack) {') &&
      cm.includes('injectSway(shader, this.waterTime') &&
      cm.includes('injectWaterWave(shader, {') &&
      chunkLight.includes('if (o.motion && o.motionUniforms)'),
  );
  ok('契约自检已登记清单', suites.includes('npm run check:chunk-motion'));
} finally {
  await server.close();
}

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[chunk-motion] ${checks.length} 项区块顶点位移契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
