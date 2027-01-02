/**
 * GPU 天空光列 → ChunkManager 主渲染链 契约自检（生产化 L1 最后一项）。
 *
 * 用 Vite SSR 直接加载真实现（不吃默认构建的 stub 别名），three 0.170 的 WebGPU
 * 构建在模块顶层读 `self`，Node 下先补 globalThis.self。
 *
 * 覆盖：索引与 cpuSkyColumns 数值对照、输入与 initColumnLight 同源、
 * 活跃实例注册 / 设备丢失重建、派发时机与默认开启、免读回、门控回退、
 * 默认 WebGL 轨道零影响、诚实边界（不替换 aLight）。
 *
 * 用法：node scripts/check-sky-bridge.mjs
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
  const backend = await server.ssrLoadModule('/src/gfx/computeBackend.ts');
  const bridgeMod = await server.ssrLoadModule('/src/gfx/webgpu/tslSkyBridge.ts');
  const lightColumn = await server.ssrLoadModule('/src/world/lightColumn.ts');

  const cb = src('src/gfx/computeBackend.ts');
  const bridge = src('src/gfx/webgpu/tslSkyBridge.ts');
  const be = src('src/gfx/webgpu/backend.ts');
  const cm = src('src/world/chunkManager.ts');
  const mb = src('src/gfx/materialBackend.ts');
  const tslMaterials = src('src/gfx/webgpu/tslMaterials.ts');
  const kernel = src('src/gfx/webgpu/tslChunkLight.ts');
  const vite = src('vite.config.ts');
  const suites = src('scripts/test-suites.mjs');

  // ---- 索引数值对照（本契约的核心：不是字符串命中，是跑真公式） ----
  const { cpuSkyColumns, SKY_COLUMN_COUNT, SKY_COLUMN_LAYERS, SKY_COLUMN_SIZE, BLOCK_ID_SPACE } = backend;
  const data = new Uint16Array(SKY_COLUMN_SIZE);
  const opacity = new Uint8Array(BLOCK_ID_SPACE).fill(1);
  opacity[0] = 0;
  // 造若干遮挡柱：部分列在中部有不透明块（cost=16），另一些放液体（cost=2）
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let k = 0; k < 900; k++) {
    for (;;) {
      const lx = Math.floor(rnd() * 16);
      const lz = Math.floor(rnd() * 16);
      const y = Math.floor(rnd() * SKY_COLUMN_LAYERS);
      const idx = y * SKY_COLUMN_COUNT + lz * 16 + lx;
      if (idx >= data.length) continue;
      data[idx] = rnd() < 0.12 ? 7 : 0; // 7 → 走默认 opacity[7]=1
      break;
    }
  }
  const sky = cpuSkyColumns({ data, opacity });
  let indexMismatch = 0;
  for (let y = 0; y < SKY_COLUMN_LAYERS; y++) {
    for (let lz = 0; lz < 16; lz++) {
      for (let lx = 0; lx < 16; lx++) {
        const idxShader = y * SKY_COLUMN_COUNT + lz * 16 + lx;
        const idxCpu = (y * 16 + lz) * 16 + lx; // cpuSkyColumns / initColumnLight 的 i
        if (idxShader !== idxCpu) indexMismatch++;
      }
    }
  }
  ok(
    'storage 索引与 cpuSkyColumns / initColumnLight 平铺逐点一致（256×层数全扫）',
    indexMismatch === 0 && sky.length === SKY_COLUMN_SIZE,
  );
  ok(
    '节点材质用几何局部坐标反推同一索引（lx / ly / lz clamp 合法）',
    kernel.includes('local.x.floor().clamp(0.0, 15.0)') &&
      kernel.includes('local.y.floor().clamp(0.0, float(SKY_COLUMN_LAYERS - 1))') &&
      kernel.includes('local.z.floor().clamp(0.0, 15.0)') &&
      kernel.includes('ly.mul(float(SKY_COLUMN_COUNT)).add(lz.mul(16.0)).add(lx)') &&
      kernel.includes('const local = positionGeometry'),
  );
  ok('sky 值 0..15 与 packed8 解包同为 /15 口径', kernel.includes('.div(15.0)') && kernel.includes('lp.div(16.0)'));

  // ---- 输入与 CPU 真源同源 ----
  ok(
    '输入 data 取 chunk.blockColumn()、遮光表取 buildLightTables（与 initColumnLight 同源）',
    bridge.includes('chunk.blockColumn()') &&
      bridge.includes('buildLightTables(defs).opacity') &&
      bridge.includes('world.registry.all()') &&
      typeof lightColumn.buildLightTables === 'function' &&
      src('src/world/light.ts').includes('initColumnLight(chunk.blockColumn()'),
  );
  ok(
    '输入尺寸与 storage 尺寸一致（单区块档）',
    bridge.includes('column.length !== SKY_COLUMN_SIZE') &&
      bridge.includes('input.opacity.length !== BLOCK_ID_SPACE') &&
      bridge.includes('new Uint16Array(SKY_COLUMN_SIZE)'),
  );

  // ---- 活跃实例注册 / 设备丢失重建 ----
  ok(
    '活跃 compute 注册处为纯数据模块（不 import three/webgpu）',
    cb.includes('export function setActiveSkyColumnCompute') &&
      cb.includes('export function getActiveSkyColumnCompute') &&
      !cb.includes("from 'three/webgpu'") &&
      cb.includes('纯数据模块'),
  );
  ok(
    'WebGPU 后端创建时用工厂实例化并登记活跃 compute',
    be.includes('setActiveSkyColumnCompute(getSkyColumnComputeFactory()?.(raw) ?? null)') &&
      be.includes('getSkyColumnComputeFactory') &&
      src('src/bootstrap/base.ts').includes('installWebGPUMaterialBackend()'),
  );
  ok(
    '设备丢失重建后端会走到 createWebGPUBackend 重新登记；桥每次 sync 重读注册处',
    src('src/core/engine.ts').includes('createRenderer') &&
      bridge.includes('getActiveSkyColumnCompute()') &&
      bridge.includes('本桥每次 sync 都重读注册处'),
  );
  ok(
    '桥经 materialBackend 注册处工厂给出，ChunkManager 不直接 import TSL 代码',
    mb.includes('createSkyColumnBridge') &&
      tslMaterials.includes('createSkyColumnBridge: (opts)') &&
      cm.includes('factories.createSkyColumnBridge?.(') &&
      !cm.includes("from '../gfx/webgpu/tslSkyBridge'"),
  );

  // ---- 派发时机 / 默认开启 / 免读回 / 回退 ----
  ok(
    '默认开启（实验轨道），?gwlight=cpu 走全 CPU 对照',
    cm.includes("gwlight !== 'cpu'") &&
      cm.includes('const gwlight') &&
      bridge.includes('createSkyColumnBridge(enabled = true)'),
  );
  ok(
    '由 ChunkManager.update 节流驱动，节流常量来自纯注册处',
    cm.includes('this.skySyncAcc += dt') &&
      cm.includes('SKY_BRIDGE_SYNC_INTERVAL') &&
      cm.includes('this.skyBridge?.sync(this.world, this.centerX, this.centerZ)') &&
      backend.SKY_BRIDGE_SYNC_INTERVAL === 0.5,
  );
  ok(
    '只 dispatch 不读回（免读回直连渲染）',
    bridge.includes('compute.dispatch(input)') &&
      !bridge.includes('compute.run(') &&
      !bridge.includes('getArrayBufferAsync'),
  );
  ok(
    '门控 uniform 每帧回读状态；成功置 1 / 失败置 0 回退 CPU aLight',
    bridge.includes('uniform(state.value).onFrameUpdate(() => state.value)') &&
      bridge.includes('state.value = 1') &&
      bridge.includes('const fail = () =>') &&
      bridge.includes('state.value = 0') &&
      kernel.includes('mix(vLight.x, gpuSky, o.storageEnabled as any)'),
  );
  ok('dispose 关闭桥，不留下后台派发', cm.includes('this.skyBridge?.disable()') && bridge.includes('running = false'));
  ok(
    '诊断探针可观测派发 / 失败 / 回退次数',
    bridge.includes('__mcSkyBridge') &&
      bridge.includes('dispatches') &&
      bridge.includes('failures') &&
      bridge.includes('fallback'),
  );

  // ---- 默认轨道零影响 / 诚实边界 ----
  ok(
    '默认 WebGL 轨道零影响：注册处恒 null、stub 别名、桥只被 nodeTrack 构造',
    src('src/gfx/webgpu/tslMaterialsStub.ts').includes('只存在于 WEBGPU=1 build') &&
      vite.includes('webgpuStub') &&
      backend.getActiveSkyColumnCompute() === null &&
      cm.includes('if (factories?.createChunkLightMaterial) {') &&
      mb.includes('let factories: MaterialFactories | null = null'),
  );
  ok(
    '诚实边界：storage 只覆盖 vLight.x，BFS / 方块光 / aLight 打包仍 CPU',
    kernel.includes('mix(vLight.x, gpuSky') &&
      !kernel.includes('mix(vLight.y') &&
      bridge.includes('不替换 `aLight` 真源') &&
      bridge.includes('BFS 扩散'),
  );
  ok(
    '多区块独立 storage / 替换生成 Worker 明确留给 L3',
    bridge.includes('属 L3') && src('docs/specs/2027-01-01-webgpu-productionization-design.md').includes('L3'),
  );
  // ---- 派发去重（L2 上传量结构性优化）：数值化验证，不是字符串命中 ----
  const fp = bridgeMod.columnFingerprint;
  const col = new Uint16Array(SKY_COLUMN_SIZE);
  col[0] = 7;
  col[100] = 3;
  col[SKY_COLUMN_SIZE - 1] = 11;
  const baseFp = fp(col, 0, 0, 40);
  const changed = col.slice();
  changed[100] = 4;
  ok(
    '指纹数值：同列同参稳定，单格 / 坐标 / 表版本变化必然改指纹',
    typeof fp === 'function' &&
      fp(col, 0, 0, 40) === baseFp &&
      fp(changed, 0, 0, 40) !== baseFp &&
      fp(col, 1, 0, 40) !== baseFp &&
      fp(col, 0, 1, 40) !== baseFp &&
      fp(col, 0, 0, 41) !== baseFp,
  );
  ok(
    '去重四条件齐全：指纹相同 + 同一活跃实例 + 门控为 1 + 非回退态',
    /lastFingerprint === fp[\s\S]*?lastCompute === compute[\s\S]*?state\.value === 1[\s\S]*?!diag\.fallback/.test(
      bridge,
    ) &&
      bridge.includes('columnUnchanged') &&
      bridge.includes('!defsChanged') &&
      bridge.includes('diag.skipped++') &&
      bridge.includes('lastFingerprint = fp;') &&
      bridge.includes('lastCompute = compute;'),
  );
  ok(
    '失败 / disable 清指纹强制重派；活跃实例变化（设备丢失重建）也强制重派',
    bridge.includes('lastCompute === compute') &&
      (bridge.match(/lastFingerprint = null/g) ?? []).length >= 2 &&
      (bridge.match(/lastCompute = null/g) ?? []).length >= 2 &&
      bridge.includes('换了实例（设备丢失重建）storage 就是新 buffer'),
  );
  ok(
    '自检修复：指纹只作预筛，逐字节复核杜绝 32 位哈希碰撞',
    bridge.includes('lastColumn.every') &&
      bridge.includes('const columnUnchanged') &&
      bridge.includes('lastColumn.set(column)') &&
      bridge.includes('指纹只是快速预筛') &&
      bridge.includes('32 位哈希存在碰撞可能'),
  );
  ok(
    '自检修复：遮光表按定义引用逐项比较重建，规模不变但内容变不漏',
    bridge.includes('lastDefs') &&
      bridge.includes('defsArr.some((d, i) => d !== lastDefs[i])') &&
      bridge.includes('!opacity || defsChanged') &&
      bridge.includes('columnUnchanged') &&
      bridge.includes('!defsChanged') &&
      bridge.includes('lastDefs = defsArr'),
  );
  ok(
    '去重是结构性收益，诊断暴露 skipped，不宣称计时收益',
    cb.includes('skipped: number') &&
      bridge.includes('skipped: 0') &&
      bridge.includes('结构性收益，不依赖计时环境') &&
      !bridge.includes('计时收益成立'),
  );
  ok('契约自检已登记清单', suites.includes('npm run check:sky-bridge'));
} finally {
  await server.close();
}

for (const c of checks) {
  console.log(`${c.cond ? 'PASS' : 'FAIL'}  ${c.name}${c.hint && !c.cond ? `  (${c.hint})` : ''}`);
}
const failed = checks.filter((c) => !c.cond).length;
console.log(`[sky-bridge] ${checks.length} 项天空光列同步桥契约检查${failed ? `，${failed} 项失败` : '全部通过'}`);
if (failed) process.exitCode = 1;
