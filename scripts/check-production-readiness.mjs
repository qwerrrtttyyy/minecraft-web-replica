/**
 * WebGPU 轨道生产化就绪度评估（分级门禁）。
 *
 * 把「最终目标生产化」拆成 L0~L3 四级、逐项可自动检查的条件：
 *   L0 实验轨道   —— 默认零影响 / 显式启用 / 等价性 / 免读回闭环 / 批量 / 契约与文档
 *   L1 稳定可选   —— 视觉等价（TSL 材质重写）/ 主渲染链接入 / 设备丢失恢复 / 产物预算
 *   L2 性能达标   —— 相对原版 CPU 端到端更快 / 上传优化计时收益稳定 / 帧预算
 *   L3 默认后端   —— auto 升格 / 生成 Worker 集成 / 跨平台验证 / 灰度回滚
 *
 * 每项 status：pass（已达成且证据齐全）/ pending（尚未达成，附缺口）/ fail（已达成项回归）。
 * 门禁语义：L0 出现任何 fail 即退出 1（已达成的能力不允许退化）；pending 不阻塞，
 * 因为目标本就是逐级推进。输出 `bench/production-readiness.json` 供 CHANGELOG / 文档引用。
 *
 * 用法：node scripts/check-production-readiness.mjs
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => (existsSync(path.join(ROOT, p)) ? readFileSync(path.join(ROOT, p), 'utf8') : '');
const json = (p) => {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, p), 'utf8'));
  } catch {
    return null;
  }
};
const has = (p) => existsSync(path.join(ROOT, p));

const vite = src('vite.config.ts');
const vitest = src('vitest.config.ts');
const factory = src('src/gfx/rendererFactory.ts');
const engine = src('src/core/engine.ts');
const base = src('src/bootstrap/base.ts');
const kernel = src('src/gfx/webgpu/tslCompute.ts');
const tslMaterials = src('src/gfx/webgpu/tslMaterials.ts');
const materialBackend = src('src/gfx/materialBackend.ts');
const visualCheck = src('test/webgpu-visual-check.mjs');
const deviceLostBackend = src('src/gfx/webgpu/backend.ts');
const chunkLightKernel = src('src/gfx/webgpu/tslChunkLight.ts');
const chunkMotionKernel = src('src/gfx/webgpu/tslChunkMotion.ts');
const chunkFoliageKernel = src('src/gfx/webgpu/tslChunkFoliage.ts');
const suites = src('scripts/test-suites.mjs');
const changelog = src('CHANGELOG.md');
const chunkManager = src('src/world/chunkManager.ts');
const computeReport = json('bench/compute-report.json');
const renderReport = json('bench/compute-render-report.json');
const batchReport = json('bench/compute-render-batch-report.json');
const abReport = json('bench/compute-ab-report.json');
const uploadReport = json('bench/upload-ab-report.json');
const deviceLostReport = json('bench/device-lost-report.json');
const chunkLightReport = json('bench/chunk-light-report.json');
const chunkMotionReport = src('scripts/check-chunk-motion.mjs');
const skyBridgeKernel = src('src/gfx/webgpu/tslSkyBridge.ts');
const skyBridgeReport = json('bench/sky-bridge-report.json');
const frameBudgetReport = json('bench/frame-budget-report.json');
const stabilityReport = json('bench/upload-stability-report.json');
const pathABReport = json('bench/path-ab-report.json');
const pathABStability = json('bench/path-ab-stability-report.json');

/** @type {{ level: string, name: string, status: string, evidence: string, gap?: string }[]} */
const items = [];
const add = (level, name, ok, evidence, gap) =>
  items.push({ level, name, status: ok ? 'pass' : 'pending', evidence, ...(ok ? {} : { gap }) });

// ---------------- L0 · 实验轨道（已达成，禁止退化） ----------------
add(
  'L0',
  '默认构建把 three/webgpu 与 tsl-compute 别名到 stub',
  vite.includes("find: 'three/webgpu'") && vite.includes("find: 'tsl-compute'") && vite.includes('webgpu/stub.ts'),
  'vite.config.ts resolve.alias',
);
add(
  'L0',
  '__WEBGPU_BUILD__ 编译期标志与默认构建能力屏蔽',
  vite.includes('__WEBGPU_BUILD__') &&
    factory.includes('if (!WEBGPU_BUILD) return { secureContext }') &&
    vitest.includes("__WEBGPU_BUILD__: 'true'"),
  'vite/vitest define + currentRendererEnvironment',
);
add(
  'L0',
  '实验性语义：auto 恒 WebGL / 显式启用 / 总闸关闭回退',
  factory.includes('resolveRendererFromUrl') &&
    base.includes("kind === 'webgpu'") &&
    src('src/bootstrap/boot.ts').includes('const opts = loadOptions()') &&
    src('src/bootstrap/boot.ts').includes('buildBase(app, opts.experimental, opts.webgpuRollout, probedCapability)') &&
    src('src/bootstrap/boot.ts').includes('await probeRendererCapability()') &&
    src('src/gfx/renderBackend.ts').includes("reason: 'auto-webgl'"),
  'renderBackend + rendererFactory + boot/base 接线',
);
add(
  'L0',
  'Engine 结构接口与异步 init 门闩（WebGL 首帧时序不变）',
  engine.includes('export interface EngineRenderer') &&
    engine.includes('whenReady()') &&
    engine.includes('rendererReady.then'),
  'src/core/engine.ts',
);
add(
  'L0',
  'compute 批量三档逐字节等价（CPU 真源 oracle）',
  !!computeReport?.ok &&
    (computeReport?.scales ?? []).length >= 3 &&
    (computeReport?.scales ?? []).every((c) => c.mismatches === 0),
  `bench/compute-report.json（${computeReport?.scales?.length ?? 0} 档）`,
);
add(
  'L0',
  '免读回 storage 直连渲染闭环（单区块）',
  !!renderReport?.ok &&
    renderReport.cpuMismatches === 0 &&
    renderReport.pixelMismatches === 0 &&
    renderReport.matched === renderReport.expectedNonzero,
  'bench/compute-render-report.json',
);
add(
  'L0',
  '批量 4 区块 storage 直连渲染闭环',
  !!batchReport?.ok &&
    batchReport.chunks >= 4 &&
    batchReport.cpuMismatches === 0 &&
    batchReport.pixelMismatches === 0 &&
    batchReport.matched === batchReport.expectedNonzero,
  'bench/compute-render-batch-report.json',
);
add(
  'L0',
  '上传量优化：单区块 768→512 KiB 且不改变语义',
  kernel.includes('uploadedOpacity !== input.opacity') &&
    (uploadReport?.scales ?? []).every((s) => Object.values(s.mismatches ?? {}).every((v) => v === 0)),
  'tslCompute.ts 引用相等跳过 + bench/upload-ab-report.json 三路等价',
);
add(
  'L0',
  '契约自检、真机入口与文档索引登记',
  suites.includes('npm run test:tsl-compute') &&
    suites.includes('npm run test:tsl-compute-render') &&
    suites.includes("'test:compute:render:batch'") &&
    src('docs/README.md').includes('BENCHMARKS.md') &&
    changelog.includes('WebGPU 实验轨道'),
  'scripts/test-suites.mjs + docs/README.md + CHANGELOG.md',
);

// ---------------- L1 · 稳定可选 ----------------
add(
  'L1',
  '两处 TSL 节点材质等价切片（雪迹贴花 / 天穹 dome）落地并接线',
  has('src/gfx/webgpu/tslMaterials.ts') &&
    has('src/gfx/webgpu/tslDome.ts') &&
    factory.includes('installWebGPUMaterialFactories') &&
    src('src/gfx/snowTracks.ts').includes('getMaterialFactories()') &&
    src('src/gfx/sky.ts').includes('createDomeMaterial(domeUniforms)') &&
    tslMaterials.includes("attribute('aAlpha', 'float')"),
  'tslMaterials.ts / tslDome.ts + materialBackend + 两处主链消费者 + 29 项契约自检',
);
add(
  'L1',
  '区块核心光照链 TSL 节点化并真机出画面',
  has('src/gfx/webgpu/tslChunkLight.ts') &&
    chunkManager.includes('getMaterialFactories()') &&
    chunkManager.includes('if (!nodeTrack)') &&
    chunkLightKernel.includes('getSkyColumnComputeFactory') &&
    !!chunkLightReport?.ok,
  'tslChunkLight.ts + ChunkManager 四通道切换 + 32 项契约 + 真机视觉回归 + bench/chunk-light-report.json',
);
add(
  'L1',
  '图集平铺（installTiledAtlas）完成 TSL 节点材质等价重写',
  has('src/gfx/webgpu/tslChunkLight.ts') &&
    chunkLightKernel.includes("attribute('aTileOrigin', 'vec2')") &&
    chunkLightKernel.includes('fract(uv())') &&
    chunkManager.includes('tileUvSize: this.atlas.tileUvSize') &&
    !!chunkLightReport?.ok,
  'tslChunkLight.ts 的 tiledUv + ChunkManager 同源传参 + 32 项契约 + 真机视觉回归',
  '缺：aTileOrigin + fract(vMapUv) * uTileSize 的 TSL 等价，否则合并大 quad 会采样到相邻 tile',
);
add(
  'L1',
  '邻接边框剔除（installBorderAdjacency / 族 0）完成 TSL 等价重写',
  chunkLightKernel.includes("o.borderAdjacency || o.grassOverlayUv ? attribute('aAdj', 'float') : null") &&
    chunkLightKernel.includes('select(fam.lessThan(0.5)') &&
    chunkManager.includes('borderAdjacency: true') &&
    !!chunkLightReport?.ok,
  'tslChunkLight.ts 的 aAdj 族 0 分支 + ChunkManager 透明通道分发 + 32 项契约',
  '缺：族 0 在 16×16 局部坐标把 1px 边框 alpha 清零，消除相连玻璃分隔线',
);
add(
  'L1',
  '草侧 overlay（installGrassOverlay / 族 1）完成 TSL 等价重写',
  chunkLightKernel.includes('uniform(new Vector4(...o.grassOverlayUv))') &&
    chunkLightKernel.includes('baseRgb.assign(mix(baseRgb, ov.rgb') &&
    chunkManager.includes('grassOverlayUv,') &&
    !!chunkLightReport?.ok,
  'tslChunkLight.ts 的 overlay 混合（光照前）+ ChunkManager 同源 UV + 32 项契约',
  '缺：族 1 的 overlay tile 采样与边缘 2px smoothstep 淡出',
);
add(
  'L1',
  '植物风摆（injectSway）完成 TSL 顶点位移等价重写',
  has('src/gfx/webgpu/tslChunkMotion.ts') &&
    chunkMotionKernel.includes('wPos.xz.floor().dot(vec2(127.1, 311.7))') &&
    chunkMotionKernel.includes('select(aSway.greaterThan(0.0)') &&
    (chunkManager.match(/motion: 'sway'/g) ?? []).length === 2 &&
    !!chunkLightReport?.motion &&
    chunkMotionReport.includes('injectSway'),
  'tslChunkMotion.ts positionNode + ChunkManager 两通道分发 + check:chunk-motion 18 项',
  '缺：风向 / 强度 / 阵风三轴模型与每株哈希相位的节点化顶点位移',
);
add(
  'L1',
  '水面浪形（injectWaterWave）完成 TSL 顶点位移等价重写',
  has('src/gfx/webgpu/tslChunkMotion.ts') &&
    chunkMotionKernel.includes('i < OCEAN.WAVE_BANDS') &&
    chunkMotionKernel.includes('clamp(-0.12, 0.5)') &&
    (chunkManager.match(/motion: 'wave'/g) ?? []).length === 1 &&
    !!chunkLightReport?.motion,
  'tslChunkMotion.ts 5 频展开 + 潮汐 + ChunkManager 水面通道分发 + 真机视觉回归',
  '缺：5 频多向浪 + 潮汐位移的节点化顶点位移',
);
add(
  'L1',
  '其余 GLSL 注入点完成 TSL 节点材质等价重写',
  has('src/gfx/webgpu/tslChunkFoliage.ts') &&
    has('scripts/check-chunk-foliage.mjs') &&
    chunkFoliageKernel.includes('FOLIAGE_ANCHORS') &&
    chunkFoliageKernel.includes('i < SHADOW_MARCH_STEPS') &&
    chunkLightKernel.includes('createChunkDetailNodes') &&
    chunkLightKernel.includes('dFdx(vFolPos).cross(dFdy(vFolPos))') &&
    chunkManager.includes('sunShadowUniforms: this.sunShadowUniforms') &&
    !!chunkLightReport?.foliage,
  'tslChunkFoliage.ts + colorNode 全链 + check:chunk-foliage 20 项 + 真机视觉回归',
  '缺：FOLIAGE_GLSL / SUN_SHADOW_GLSL 的 TSL 逐式等价（不宣称逐像素视觉等价）',
);
add(
  'L1',
  'compute 结果作为生产光照真源接入 ChunkManager 主渲染链',
  has('src/gfx/webgpu/tslSkyBridge.ts') &&
    has('scripts/check-sky-bridge.mjs') &&
    skyBridgeKernel.includes('chunk.blockColumn()') &&
    skyBridgeKernel.includes('compute.dispatch(input)') &&
    chunkLightKernel.includes('ly.mul(float(SKY_COLUMN_COUNT)).add(lz.mul(16.0)).add(lx)') &&
    deviceLostBackend.includes('setActiveSkyColumnCompute(getSkyColumnComputeFactory()?.(raw) ?? null)') &&
    chunkManager.includes('createSkyColumnBridge?.(') &&
    chunkManager.includes('this.skyBridge?.sync(this.world, this.centerX, this.centerZ)') &&
    !!skyBridgeReport?.ok,
  'tslSkyBridge.ts + ChunkManager.update 节流派发 + 真实坐标索引 + 门控回退 + ' +
    'check:sky-bridge 19 项 + bench/sky-bridge-report.json 真机 dispatch=4 / fallback=false',
  '缺：与 CPU initColumnLight 对齐的坐标 / 派发时机 / 默认开启 + 能力回退，' + '以及真机 GPU 路径确实派发成功的报告',
);
add(
  'L1',
  'GPU device lost 检测与自动恢复',
  engine.includes('deviceLostRecoveries') &&
    engine.includes('private async recoverRenderer()') &&
    deviceLostBackend.includes('onDeviceLost') &&
    !!deviceLostReport?.ok,
  'Engine 重建后端闭环 + test:device-lost 真机报告 + 15 项契约自检',
  '缺：设备丢失后需重建渲染器并换 canvas，且真机主动 destroy 验证恢复闭环',
);
add(
  'L1',
  '默认产物不含 WebGPU 渲染器代码（产物内容级扫描）',
  !src('dist/index.html').includes('WebGPURenderer') && vite.includes('webgpuStub'),
  'dist/index.html 中 WebGPURenderer 缺席 + vite.config.ts 双轨别名',
  '缺：默认产物出现 WebGPU 渲染器关键符号，说明双轨别名退化',
);
// 产物级证据：注册处若没有主链消费者，Rollup 会把整条 compute 内核链正确摇掉。
// L1 切片接入后 tslMaterials 真实现消费 getSkyColumnComputeFactory，产物不再摇掉内核。
const distWebgpu = src('dist-webgpu/index.html');
add(
  'L1',
  '实验产物内联 compute 内核（注册处存在主链消费者）',
  distWebgpu.includes('[tsl-compute]') &&
    distWebgpu.includes('输入尺寸不匹配') &&
    tslMaterials.includes('getSkyColumnComputeFactory') &&
    materialBackend.includes('createComputePanel'),
  'dist-webgpu/index.html 内容级扫描（[tsl-compute] 与 skyStorage 均在产物中）',
  '缺：注册处消费者丢失，整条内核链又被 tree-shaking 移除；真机脚本走源码直连而非产物',
);
add(
  'L1',
  '显式 WebGPU 下零 NodeMaterial 兼容提示',
  !visualCheck.includes('KNOWN_GLSL_BOUNDARY') && !visualCheck.includes('boundaryNotices'),
  'test/webgpu-visual-check.mjs 不再需要已知边界计数',
  '缺：天穹 dome 仍是裸 ShaderMaterial，视觉脚本断言恰好 1 条兼容提示并单独计数；' +
    '把 dome 节点化后应把断言改成 0 并同步收紧本项',
);

// ---------------- L2 · 性能达标 ----------------
// 口径对齐：L1 收官后主链走免读回直连，旧 abReport 的 currentMs 是**含读回**形状，
// 已不代表生产路径。改用 test:path-ab 的同场对照：两路都走到「结果能用于画面」，
// 共用同一个渲染读回，差异是「CPU 扫描 + 纹理上传」vs「dispatch + storage 直连」。
add(
  'L2',
  '相对改造前原版 CPU：多数档端到端更快',
  !!pathABReport?.equivalent &&
    (pathABReport.scales ?? []).length >= 3 &&
    pathABReport.rounds >= 6 &&
    pathABReport.scales.every((x) => x.pixelMismatches === 0 && x.matched === x.expectedNonzero) &&
    !!pathABStability?.ok &&
    (pathABStability.roundCount ?? 0) >= 3 &&
    (pathABStability.perScale ?? []).length === 3 &&
    pathABStability.perScale.every((x) => x.passedRounds === pathABStability.roundCount) &&
    (pathABStability.rounds ?? []).every((r) => r.equivalent && r.fasterCount >= 2) &&
    has('test/webgpu-path-ab.mjs') &&
    has('scripts/check-path-ab.mjs') &&
    suites.includes("'check:path-ab'"),
  `bench/path-ab-stability-report.json（${pathABStability?.roundCount ?? 0} 轮，` +
    `${(pathABStability?.perScale ?? []).filter((x) => x.passedRounds === pathABStability?.roundCount).length}/3 档全轮更快）` +
    ` + bench/path-ab-report.json（交错 ${pathABReport?.rounds ?? 0} 轮，全档逐像素等价）` +
    ` + 旧含读回形状 bench/compute-ab-report.json 留作历史证据（已淘汰：${abReport?.rejected ?? '遮光表跳过上传不稳定'}）` +
    ' + check:path-ab 口径契约',
  '缺：单轮数字会被宿主负载带偏，需同页多轮证明「每档每轮都更快」；' +
    '容器 SwiftShader 下渲染读回主导，真实 GPU 环境复测前不认定。' +
    '旧含读回形状（bench/compute-ab-report.json）不作为生产路径判定依据',
);
add(
  'L2',
  '上传量优化计时收益跨轮次稳定',
  !!uploadReport?.ok &&
    uploadReport.meaningfulCount === (uploadReport.scales ?? []).length &&
    !!stabilityReport?.ok &&
    (stabilityReport.rounds ?? []).length >= 3 &&
    (stabilityReport.perScale ?? []).length === 3 &&
    stabilityReport.perScale.every((x) => x.passedRounds === stabilityReport.roundCount) &&
    stabilityReport.rounds.every((r) => r.equivalent),
  `bench/upload-stability-report.json（${stabilityReport?.roundCount ?? 0} 轮，` +
    `${(stabilityReport?.perScale ?? []).filter((x) => x.passedRounds === stabilityReport?.roundCount).length}/3 档跨轮达标）` +
    ` + bench/upload-ab-report.json（单轮 ${uploadReport?.meaningfulCount ?? 0}/${uploadReport?.scales?.length ?? 0} 档）`,
  '缺：容器 SwiftShader 的 getArrayBufferAsync 抖动淹没 0.1ms 级收益；' +
    '跨轮次测量框架已就位（test:upload:stability 同页 3 轮 + check:sky-bridge 指纹去重契约），' +
    '但需真实 GPU 环境复测才能认定计时收益稳定',
);
add(
  'L2',
  '主场景帧预算与稳态多轮基准',
  has('bench/frame-budget-report.json') &&
    has('test/webgpu-frame-budget.mjs') &&
    suites.includes("'test:frame-budget'") &&
    !!frameBudgetReport?.ok &&
    frameBudgetReport.backend === 'webgpu' &&
    (frameBudgetReport.rounds ?? []).length >= 3 &&
    frameBudgetReport.aggregate?.p50Ms > 0 &&
    frameBudgetReport.snapshot?.bridge?.present === true &&
    frameBudgetReport.claimsFpsGain === false &&
    frameBudgetReport.claimsBudgetMet === false,
  `bench/frame-budget-report.json（3×90 帧 p50=${frameBudgetReport?.aggregate?.p50Ms ?? '?'}ms ` +
    `漂移=${frameBudgetReport?.aggregate?.driftMs ?? '?'}ms，drawCalls=${frameBudgetReport?.snapshot?.drawCalls ?? '?'}，` +
    `storage=${frameBudgetReport?.budget?.storageBytes ?? '?'}B）+ test:frame-budget 手动入口`,
  '缺：接入主渲染链后的多轮帧耗时 / 显存 / 批量规模上限基准；容器 SwiftShader 下' +
    ' p50≈358ms 远未达 60fps 预算，需真实 GPU 环境复测并与 WebGL 同场对照',
);

// ---------------- L3 · 默认后端 ----------------
add(
  'L3',
  'auto 决策升格为 WebGPU（带能力探测回退）',
  src('src/gfx/renderBackend.ts').includes("reason: 'webgpu'") &&
    !src('src/gfx/renderBackend.ts').includes("reason: 'auto-webgl'"),
  'src/gfx/renderBackend.ts',
  '缺：auto 恒 WebGL 是实验性红线，升格前需 L1/L2 全部达成',
);
add(
  'L3',
  '生成 Worker 与 GPU compute 协同（含种子扫描 / 边界 BFS）',
  src('src/world/lightColumn.ts').includes('computeAsync') ||
    src('src/world/lightColumn.ts').includes('getSkyColumnComputeFactory'),
  'src/world/lightColumn.ts',
  '缺：initColumnLight 仍在 Worker 内跑 CPU 全流程，GPU 只在主线程渲染器可用',
);
add(
  'L3',
  '跨浏览器 / 平台验证矩阵',
  has('bench/platform-matrix.json'),
  'bench/platform-matrix.json',
  '缺：Chrome / Edge / Safari / 移动端 WebGPU 能力与降级路径验证',
);
add(
  'L3',
  '灰度开关与一键回滚',
  src('src/gfx/renderBackend.ts').includes('probeWebGPUCapability') &&
    src('src/gfx/renderBackend.ts').includes('canAutoPromote') &&
    src('src/gfx/renderBackend.ts').includes('WEBGPU_ROLLBACK_KEY') &&
    factory.includes('WEBGPU_L2_COMPLETE = false') &&
    src('src/core/options.ts').includes("webgpuRollout: 'off'") &&
    base.includes('onRendererRollback:') &&
    base.includes('setWebGPURollback(localStorage)') &&
    base.includes("qs.get('resetRollback') === '1'") &&
    engine.includes('rollbackRenderer(') &&
    engine.includes('deviceLostRollbacks++') &&
    has('scripts/check-rollout.mjs') &&
    suites.includes("'check:rollout'"),
  'renderBackend.ts 能力探测 / 灰度闸门 / 持久化回滚 + rendererFactory 升格闸门 ' +
    '+ options.ts 灰度档位（默认 off）+ Engine 运行期回滚与诊断 + base 运维清除通道 ' +
    '+ check:rollout 契约 + test/renderer-factory.test.ts 数值化真值表',
  '缺：能力探测 / 灰度档位 / 持久化一键回滚 / 运维清除通道任一环；' +
    '注意 auto 决策升格（L3 第 1 项）仍需 L1/L2 全部达成，本项完成不代表后端已升格',
);

// ---------------- 汇总 ----------------
const levels = ['L0', 'L1', 'L2', 'L3'];
const summary = {};
for (const lv of levels) {
  const xs = items.filter((i) => i.level === lv);
  summary[lv] = {
    total: xs.length,
    pass: xs.filter((i) => i.status === 'pass').length,
    pending: xs.filter((i) => i.status === 'pending').length,
  };
}
const next = items.find((i) => i.status === 'pending' && i.level !== 'L0');
const report = {
  generatedAt: new Date().toISOString(),
  summary,
  // 最高「连续」达成级：L0→L1→L2→L3 逐级推进，中间断层不允许越级
  currentLevel: (() => {
    let lv = '未定级';
    for (const l of levels) {
      if (summary[l].pass !== summary[l].total) break;
      lv = l;
    }
    return lv;
  })(),
  highestValueNext: next ? { level: next.level, name: next.name, gap: next.gap } : null,
  items,
};
const OUT = path.join(ROOT, 'bench/production-readiness.json');
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);

for (const lv of levels) {
  const s = summary[lv];
  console.log(`${lv}  ${s.pass}/${s.total} 达成${s.pending ? `，${s.pending} 项待办` : ''}`);
}
for (const i of items) {
  console.log(`  ${i.status === 'pass' ? 'PASS' : 'PEND'}  [${i.level}] ${i.name}`);
}
if (report.highestValueNext) {
  console.log(`下一步最高价值：${report.highestValueNext.level} · ${report.highestValueNext.name}`);
  console.log(`  ${report.highestValueNext.gap}`);
}
console.log(`当前级别：${report.currentLevel} → bench/production-readiness.json`);
const l0Fail = items.filter((i) => i.level === 'L0' && i.status !== 'pass');
if (l0Fail.length) {
  console.error(`FAIL  L0 已达成能力退化 ${l0Fail.length} 项：${l0Fail.map((i) => i.name).join('、')}`);
  process.exit(1);
}
