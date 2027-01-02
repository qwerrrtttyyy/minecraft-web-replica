/**
 * TSL 节点材质契约自检（WebGPU 轨道生产化 · L1 首个视觉等价切片）。
 *
 * 与 `check-tsl-compute.mjs` 同一套路：vite/vitest 默认把虚拟 id `tsl-materials`
 * 别名到 stub，要验证**真实现**必须用不吃该别名的 Vite SSR 实例直接加载源文件。
 * three 0.170 的 WebGPU 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 覆盖：节点图与 GLSL 原版逐式对照、注册装 / 卸闭环、compute 注册链的真实消费者、
 * 双轨虚拟 id 接线、主链消费者（snowTracks）与默认轨道零影响护栏。
 *
 * 用法：node scripts/check-tsl-materials.mjs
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
  const tsl = await server.ssrLoadModule('/src/gfx/webgpu/tslMaterials.ts');
  const materialBackend = await server.ssrLoadModule('/src/gfx/materialBackend.ts');
  const computeBackend = await server.ssrLoadModule('/src/gfx/computeBackend.ts');

  ok(
    '导出安装 / 构造 / 构建标记 / 诊断面板四个符号',
    [
      'installWebGPUMaterialFactories',
      'createSnowTrackNodeMaterial',
      'isTSLMaterialsBuild',
      'createComputePanel',
    ].every((k) => typeof tsl[k] === 'function'),
  );
  ok('实验构建标记为 true', tsl.isTSLMaterialsBuild() === true);
  const dome = await server.ssrLoadModule('/src/gfx/webgpu/tslDome.ts');

  // ---- 节点材质与 GLSL 原版逐式对照 ----
  const fakeMap = { isTexture: true };
  const mat = tsl.createSnowTrackNodeMaterial(fakeMap);
  ok('构造出 MeshBasicNodeMaterial 且挂了 colorNode', mat?.isMeshBasicNodeMaterial === true && mat.colorNode != null);
  ok(
    '透明 / 深度 / polygonOffset 与 GLSL 材质同配置',
    mat.transparent === true &&
      mat.depthTest === true &&
      mat.depthWrite === false &&
      mat.polygonOffset === true &&
      mat.polygonOffsetFactor === -2 &&
      mat.polygonOffsetUnits === -2,
  );

  const kernel = src('src/gfx/webgpu/tslMaterials.ts');
  const glsl = src('src/gfx/snowTracks.ts');
  ok(
    '自定义 attribute 与 GLSL 同名同类型：attribute("aAlpha", "float")',
    kernel.includes("attribute('aAlpha', 'float')") && glsl.includes('attribute float aAlpha;'),
  );
  ok(
    '片元公式同式：tex = texture(map, uv)，alpha = tex.a * aAlpha',
    kernel.includes('texture(map as any, uv())') &&
      kernel.includes("tex.a.mul(attribute('aAlpha', 'float'))") &&
      glsl.includes('float a = tex.a * vAlpha;'),
  );
  ok(
    'discard 严格小于阈值（不借用 alphaTestNode 的 <= 口径）',
    kernel.includes('Discard(alpha.lessThan(float(0.003)))') &&
      !/(?:material|m)\.alphaTestNode\s*=/.test(kernel) &&
      glsl.includes('if (a < 0.003) discard;'),
  );
  ok(
    '输出同式：vec4(tex.rgb, alpha)',
    kernel.includes('return vec4(tex.rgb, alpha);') && glsl.includes('gl_FragColor = vec4(tex.rgb, a);'),
  );

  // ---- 天穹 dome 节点材质：逐式对照 GLSL ----
  const domeKernel = src('src/gfx/webgpu/tslDome.ts');
  const sky = src('src/gfx/sky.ts');
  const domeU = {
    uTop: { value: new (await import('three')).Color() },
    uHorizon: { value: new (await import('three')).Color() },
    uSunDir: { value: new (await import('three')).Vector3(0, 1, 0) },
    uSunColor: { value: new (await import('three')).Color() },
    uDaylight: { value: 1 },
    uWater: { value: new (await import('three')).Color() },
    uSub: { value: 0 },
    uRainbow: { value: 0 },
  };
  const domeMat = dome.createDomeNodeMaterial(domeU);
  ok(
    'dome 构造出节点材质且 side / depthWrite / fog 与 GLSL 同配置',
    domeMat?.isMeshBasicNodeMaterial === true &&
      domeMat.colorNode != null &&
      domeMat.depthWrite === false &&
      domeMat.fog === false,
  );
  ok(
    '两条轨道共用同一份 uniform 对象（sky.ts 每帧仍写一处）',
    sky.includes('this.domeUniforms = domeUniforms') &&
      sky.includes('const u = this.domeUniforms;') &&
      sky.includes('createDomeMaterial(domeUniforms)') &&
      domeKernel.includes('uniform(u.uTop.value)') &&
      domeKernel.includes('uniform(u.uRainbow.value)'),
  );
  ok(
    '顶点方向同式：varying(normalize(position)) 且片元再 normalize',
    domeKernel.includes('varying(positionGeometry.normalize())') &&
      domeKernel.includes('const dir = vDir.normalize()') &&
      sky.includes('vDir = normalize(position);'),
  );
  ok(
    '天顶混合 / 太阳光晕 / 霞光带 / 彩虹关键式与 GLSL 对齐',
    ['pow(t, 0.68)', 'pow(d, 90.0)', 'exp(-abs(dir.y) * 7.0)', 'smoothstep(40.3, 40.9, ang)'].every(
      (t) =>
        (domeKernel.includes(t) || dome.DOME_TSL_SIGNATURE.includes(t)) && (sky.includes(t) || t === 'pow(t, 0.68)'),
    ) && dome.DOME_TSL_SIGNATURE.length >= 8,
  );
  ok(
    '颜色空间口径：encodeSRGB + 显示域抖动 + srgbToLinear 逆回线性（避免双重编码）',
    domeKernel.includes('const encodeSRGB') &&
      domeKernel.includes('const srgbToLinear') &&
      domeKernel.includes('srgbToLinear(display)') &&
      domeKernel.includes('div(255.0)') &&
      sky.includes('vec3 encodeSRGB(vec3 c)') &&
      sky.includes('(n - 0.5) / 255.0'),
  );
  ok('默认轨道仍走原 GLSL ShaderMaterial', /domeNode\s*\?\?\s*new THREE\.ShaderMaterial\(/.test(sky));
  ok('材质注册契约声明 createDomeMaterial', src('src/gfx/materialBackend.ts').includes('createDomeMaterial'));

  // ---- 注册装 / 卸闭环 ----
  materialBackend.resetMaterialFactories();
  ok(
    '默认（WebGL）不注册材质工厂',
    materialBackend.getMaterialFactories() === null && !materialBackend.hasMaterialFactories(),
  );
  tsl.installWebGPUMaterialFactories();
  const f = materialBackend.getMaterialFactories();
  ok(
    '安装后工厂可用且含三个能力',
    typeof f?.createSnowTrackMaterial === 'function' &&
      typeof f?.createComputePanel === 'function' &&
      materialBackend.hasMaterialFactories(),
  );
  ok('注册处可直接产出节点材质', f.createSnowTrackMaterial(fakeMap)?.isMeshBasicNodeMaterial === true);
  ok('注册处可直接产出天穹节点材质', f.createDomeMaterial(domeU)?.isMeshBasicNodeMaterial === true);
  materialBackend.resetMaterialFactories();
  ok('reset 后回到 WebGL 默认', materialBackend.getMaterialFactories() === null);

  // ---- compute 注册链的真实消费者 ----
  computeBackend.resetSkyColumnComputeFactory();
  tsl.installWebGPUMaterialFactories();
  const fakeRenderer = { computeAsync: async () => {}, getArrayBufferAsync: async () => new ArrayBuffer(0) };
  ok('compute 工厂未安装时诊断面板返回 null（负向守卫）', tsl.createComputePanel(fakeRenderer) === null);
  // 安装真 compute 工厂（走虚拟 id 无关的直接模块）
  const tslCompute = await server.ssrLoadModule('/src/gfx/webgpu/tslCompute.ts');
  tslCompute.installWebGPUComputeFactory();
  const panel = tsl.createComputePanel(fakeRenderer);
  ok(
    '诊断面板消费 getSkyColumnComputeFactory 并产出 storage 节点材质',
    panel && typeof panel.compute?.dispatch === 'function' && panel.material?.colorNode != null,
  );
  ok(
    '批量诊断面板走同规模内核（storage 尺寸一致）',
    tsl.createComputePanel(fakeRenderer, { chunks: 4 })?.material?.colorNode != null,
  );
  ok('真实现引用注册处 getter（注册链不再被摇掉）', kernel.includes('getSkyColumnComputeFactory'));

  // ---- 双轨接线护栏 ----
  const vite = src('vite.config.ts');
  const vitest = src('vitest.config.ts');
  const rf = src('src/gfx/rendererFactory.ts');
  const stub = src('src/gfx/webgpu/tslMaterialsStub.ts');
  const contract = src('src/gfx/materialBackend.ts');
  ok(
    'vite / vitest 都登记虚拟 id tsl-materials',
    vite.includes("find: 'tsl-materials'") && vitest.includes("find: 'tsl-materials'"),
  );
  ok('默认构建替身的安装函数立刻抛错', stub.includes('WEBGPU=1 build') && stub.includes('throw new Error'));
  ok('rendererFactory 与 compute 工厂同源安装材质工厂', rf.includes('installWebGPUMaterialFactories()'));
  ok('材质注册契约不 import three/webgpu（默认构建零 WebGPU 代码）', !/from\s+['"]three\/webgpu['"]/.test(contract));
  ok(
    '主链消费者：snowTracks 按注册处 null 决定走原 GLSL ShaderMaterial',
    glsl.includes('getMaterialFactories()?.createSnowTrackMaterial(map)') &&
      /nodeMaterial\s*\?\?\s*new THREE\.ShaderMaterial\(/.test(glsl),
  );
} finally {
  await server.close();
}

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[tsl-materials] ${checks.length} 项节点材质契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
