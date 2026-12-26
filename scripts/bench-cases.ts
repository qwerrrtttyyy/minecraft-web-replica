/**
 * 统一微基准套件的用例清单（基准体系 L0）。
 *
 * 每个 case 只做一件事：把项目里可复现的 CPU 热点变成固定输入 + 固定迭代次数的
 * 纯函数调用。setup() 由运行器用 Vite SSR 加载器喂入 `load()`，构造开销不计入计时；
 * 返回的 fn 必须无参数、无分配抖动以外的副作用（数据可复用，但不得缓存结果）。
 *
 * 分组约定：
 * - backend/  WebGPU 更新引入的后端决策路径；
 * - perf/     观测层（本轮 quickselect 提速的对象）；
 * - scheduler/ 帧调度热路径；
 * - world/    地形 / 光照 / 网格化，供阶段 3 compute 方案做 CPU 对照；
 * - benchStats/ 真机基准的统计层。
 *
 * 主指标是 min-of-rounds 的 ns/op：取最小值可压掉宿主负载抖动，跨机器不可比，
 * 同机 A/B 与「数量级退化」判定才有效（见 docs/BENCHMARKS.md）。
 */

/** 固定 seed 的确定性随机（不依赖 Math.random，保证同一输入跨进程一致） */
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @type {{id:string,label:string,iters:number,rounds?:number,warmupRounds?:number,setup:(load:(p:string)=>Promise<any>)=>Promise<Function>}[]} */
export const CASES = [
  {
    id: 'backend/select',
    label: '后端决策 resolveRendererFromUrl（6 组 URL×能力）',
    iters: 2000,
    setup: async (load) => {
      const { resolveRendererFromUrl } = await load('/src/gfx/renderBackend.ts');
      const capable = { webgpu: true, secureContext: true };
      const incapable = { webgpu: false, secureContext: true };
      const queries = [
        '',
        '?renderer=webgl',
        '?renderer=webgpu',
        '?renderer=vulkan',
        '?perf=off&renderer=webgpu',
        '?bench=1',
      ];
      let i = 0;
      return () =>
        resolveRendererFromUrl(queries[i++ % queries.length], i % 2 === 0, i % 3 === 0 ? capable : incapable);
    },
  },
  {
    id: 'perf/quantiles',
    label: 'quantiles.ts quickselect（120 样本窗口）',
    iters: 4000,
    setup: async (load) => {
      const { selectQuantiles } = await load('/src/services/perf/quantiles.ts');
      const ring = new Float32Array(120);
      const scratch = new Float32Array(120);
      const out = { p50: 0, p95: 0, max: 0 };
      const rnd = mulberry32(20261219);
      for (let i = 0; i < 120; i++) ring[i] = rnd() * 20;
      return () => selectQuantiles(ring, 120, scratch, out);
    },
  },
  {
    id: 'perf/quantiles-sort',
    label: '对照：旧 subarray().sort() 路径（同窗口）',
    iters: 4000,
    setup: async (load) => {
      void load;
      const ring = new Float32Array(120);
      const scratch = new Float32Array(120);
      const rnd = mulberry32(20261219);
      for (let i = 0; i < 120; i++) ring[i] = rnd() * 20;
      let sink = 0;
      return () => {
        for (let i = 0; i < 120; i++) scratch[i] = ring[i];
        const view = scratch.subarray(0, 120);
        view.sort();
        sink += view[114];
        return sink;
      };
    },
  },
  {
    id: 'perf/report',
    label: 'PerfService.report()（20 系统 × 120 帧）',
    iters: 300,
    setup: async (load) => {
      const { PerfService } = await load('/src/services/perf/PerfService.ts');
      const p = new PerfService();
      const rnd = mulberry32(77);
      for (let f = 0; f < 120; f++) for (let s = 0; s < 20; s++) p.record(`sys-${s}`, rnd() * 4);
      return () => p.report();
    },
  },
  {
    id: 'scheduler/frame',
    label: 'FrameScheduler.update()（20 系统 + 软预算）',
    iters: 3000,
    setup: async (load) => {
      const { FrameScheduler } = await load('/src/services/perf/FrameScheduler.ts');
      const s = new FrameScheduler({ budgetMs: 12 });
      for (let i = 0; i < 20; i++) {
        s.add({ name: `s${i}`, tier: i % 4 === 0 ? 'background' : 'critical', update: () => {} });
      }
      let t = 0;
      return () => {
        t += 1 / 60;
        return s.update(1 / 60, t);
      };
    },
  },
  {
    id: 'benchStats/frames',
    label: 'summarizeFrames（1000 帧样本）',
    iters: 600,
    setup: async (load) => {
      const { summarizeFrames } = await load('/src/diagnostics/benchStats.ts');
      const samples = new Array(1000);
      const rnd = mulberry32(5);
      for (let i = 0; i < samples.length; i++) samples[i] = 14 + rnd() * 8;
      return () => summarizeFrames(samples);
    },
  },
  {
    id: 'benchStats/frames-sort',
    label: '对照：旧 filter + 展开 + sort 路径（1000 帧样本）',
    iters: 600,
    setup: async (load) => {
      const { summarizeFramesSorted } = await load('/src/diagnostics/benchStats.ts');
      const samples = new Array(1000);
      const rnd = mulberry32(5);
      for (let i = 0; i < samples.length; i++) samples[i] = 14 + rnd() * 8;
      return () => summarizeFramesSorted(samples);
    },
  },
  {
    id: 'world/light-packing',
    label: '顶点光照打包往返（512 顶点）',
    iters: 4000,
    setup: async (load) => {
      const { packVertexLights, unpackVertexLights } = await load('/src/world/lightPacking.ts');
      const lights = new Float32Array(1024);
      const rnd = mulberry32(11);
      for (let i = 0; i < lights.length; i++) lights[i] = rnd();
      let sink = 0;
      return () => {
        const packed = packVertexLights(lights);
        sink += unpackVertexLights(packed)[0];
        return sink;
      };
    },
  },
  {
    id: 'world/noise-fbm',
    label: 'Noise.fbm2（3 octaves，地形列采样）',
    iters: 6000,
    setup: async (load) => {
      const { Noise } = await load('/src/world/noise.ts');
      const n = new Noise(20261219);
      let x = 0;
      return () => {
        x += 0.37;
        return n.fbm2(x * 0.02, x * 0.011, 3);
      };
    },
  },
  {
    id: 'world/mesher',
    label: 'meshChunk（固定 fixture 前 4 个 section）',
    iters: 120,
    setup: async (load) => {
      const [{ makeMeshSet }, { SnapshotMeshSource }, { meshChunk }] = await Promise.all([
        load('/test/mesher-fixture.ts'),
        load('/src/world/snapshotSource.ts'),
        load('/src/world/mesher.ts'),
      ]);
      const set = makeMeshSet();
      const sources = [];
      for (const item of set) {
        for (let sy = 0; sy < item.snapshots.length && sources.length < 4; sy++) {
          sources.push({
            src: new SnapshotMeshSource(item.config, item.snapshots[sy]),
            yBase: sy * item.sectionHeight,
            yCount: item.sectionHeight,
          });
        }
        if (sources.length >= 4) break;
      }
      let i = 0;
      return () => {
        const { src, yBase, yCount } = sources[i++ % sources.length];
        return meshChunk(src, yBase, yCount);
      };
    },
  },
];

/** 内部对照断言：quickselect 必须快于旧排序路径（同机同轮次，抗机器差异） */
export const CONTRASTS = [
  { faster: 'perf/quantiles', slower: 'perf/quantiles-sort', maxRatio: 0.9, label: 'quickselect < 旧 sort' },
  {
    faster: 'benchStats/frames',
    slower: 'benchStats/frames-sort',
    maxRatio: 0.9,
    label: '多顺序统计量选择 < 旧排序统计',
  },
];
