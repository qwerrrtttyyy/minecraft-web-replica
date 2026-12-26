// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * TSL compute 内核（WebGPU 技术更新 · 阶段 3）。
 *
 * 把 `initColumnLight` 的第 1 步「天空光列」搬上 GPU compute：
 *   - 256×chunks 个 invocation，各管一列（CHUNK_SIZE²），每列自上而下扫 WORLD_HEIGHT 层；
 *   - 三张 storage buffer：体素 id（u32）、遮光代价表（u32）、天空光输出（u32）；
 *   - `Fn(... )().compute(columns)` 生成 WGSL `@compute @workgroup_size(64)`，
 *     由 `renderer.computeAsync()` 派发；
 *   - `getArrayBufferAsync()` 可选读回，与 `cpuSkyColumns()` 逐字节比对。
 *
 * **阶段 3 性能更新**：内核、storage attribute 与 WGSL 管线在构造期一次性建好，
 * `run()` / `dispatch()` 只做「输入上传 + 派发」。此前每次 run 都重建三个 StorageBufferAttribute
 * 与 ComputeNode，导致 three 按 computeNode.id 缓存的管线每次失效、重复编译 WGSL。
 * 曾尝试「遮光表快照比对、未变则跳过上传」，同场 A/B 显示收益不稳定（0~1.4ms 抖动）
 * 且引入 65536 次逐元素比对，判定不值得，已回退；详见 `test:compute:ab` 报告。
 * 新增 `dispatch()` 免读回路径：`getArrayBufferAsync` 是 SwiftShader 上的主要瓶颈，
 * 只派发不读回可给出「GPU 纯计算」的真实耗时，也是后续 storage 直连渲染的入口。
 *
 * 与阶段 1/2 一样：只依赖 `three/webgpu` 的 TSL，由虚拟 id `tsl-compute` 决定实验构建
 * 解析到本文件、默认构建解析到替身。默认构建不内联任何 WebGPU compute 代码。
 *
 * **边界**：这是 CPU 热点 GPU 化的可行性验证与 A/B 基线，尚未替换生成 Worker 里的
 * `initColumnLight`（后者还含种子扫描与边界 BFS），也不改变任何玩法 / 存档 / 光照语义。
 */

import { Break, Fn, If, instanceIndex, int, Loop, StorageBufferAttribute, storage, uint } from 'three/webgpu';
import {
  BLOCK_ID_SPACE,
  SKY_COLUMN_COUNT,
  SKY_COLUMN_LAYERS,
  SKY_COLUMN_SIZE,
  type SkyColumnCompute,
  type SkyColumnInput,
  setSkyColumnComputeFactory,
} from '../computeBackend';

/** 注册到 `computeBackend`；由 rendererFactory 在选中 WebGPU 后调用 */
export function installWebGPUComputeFactory(): void {
  setSkyColumnComputeFactory((renderer) => createSkyColumnCompute(renderer as any));
}

/** 供契约自检使用：实验构建恒为 true */
export function isTSLComputeBuild(): boolean {
  return true;
}

/** u32 每元素一个值，避免同 workgroup 内不同 invocation 写同一 u32 造成竞态 */
const u32Attr = (n: number) => new StorageBufferAttribute(new Uint32Array(n), 1);

/**
 * 构造 GPU compute 管线：节点图与 storage buffer 只建一次，后续反复派发。
 * `chunks` 决定批量规模（一次 dispatch 并行处理多个区块）。
 */
export function createSkyColumnCompute(renderer: any, opts: { chunks?: number } = {}): SkyColumnCompute {
  const chunks = Math.max(1, Math.floor(opts.chunks ?? 1));
  const size = SKY_COLUMN_SIZE * chunks;
  const columns = SKY_COLUMN_COUNT * chunks;
  let alive = true;

  // 构造期一次性创建：管线按 computeNode.id 缓存，复用可避免每次重编译 WGSL
  const dataAttr = u32Attr(size);
  const opacityAttr = u32Attr(BLOCK_ID_SPACE);
  const skyAttr = u32Attr(size);
  const dataBuf = storage(dataAttr, 'uint', size);
  const opacityBuf = storage(opacityAttr, 'uint', BLOCK_ID_SPACE);
  const skyBuf = storage(skyAttr, 'uint', size);

  const kernel = Fn(() => {
    // 一次 dispatch 并行处理 chunks 个区块：低 8 位是列号，高位是区块号
    const col = instanceIndex.bitAnd(uint(SKY_COLUMN_COUNT - 1));
    const chunk = instanceIndex.shiftRight(uint(8));
    const base = chunk.mul(uint(SKY_COLUMN_SIZE));
    const level = int(15).toVar();
    const idx = base
      .add(uint((SKY_COLUMN_LAYERS - 1) * SKY_COLUMN_COUNT))
      .add(col)
      .toVar();

    Loop(SKY_COLUMN_LAYERS, () => {
      const id = dataBuf.element(idx);
      const cost = int(0).toVar();
      // CPU 同式：cost = id === 0 ? 0 : opacity[id]
      If(id.equal(uint(0)).not(), () => {
        cost.assign(int(opacityBuf.element(id)));
      });
      // cost >= 16（不透明）→ 整列终止
      If(cost.greaterThanEqual(int(16)), () => {
        Break();
      });
      level.assign(level.sub(cost));
      If(level.lessThanEqual(int(0)), () => {
        Break();
      });
      skyBuf.element(idx).assign(uint(level));
      idx.assign(idx.sub(uint(SKY_COLUMN_COUNT)));
    });
  })().compute(columns);

  /** 把本轮输入写进已存在的 attribute 并标记上传；输出缓冲清零避免上轮残留 */
  const upload = (input: SkyColumnInput): void => {
    if (input.data.length !== size || input.opacity.length !== BLOCK_ID_SPACE) {
      throw new Error('[tsl-compute] 输入尺寸不匹配');
    }
    dataAttr.array.set(input.data);
    opacityAttr.array.set(input.opacity);
    skyAttr.array.fill(0);
    dataAttr.needsUpdate = true;
    opacityAttr.needsUpdate = true;
    skyAttr.needsUpdate = true;
  };

  /** 只派发、不读回：GPU 纯计算耗时 / storage 直连渲染的入口 */
  const dispatch = async (input: SkyColumnInput): Promise<void> => {
    if (!alive) throw new Error('[tsl-compute] pipeline disposed');
    upload(input);
    await renderer.computeAsync(kernel);
  };

  /** 派发 + 读回（等价性验证用）；读回是 SwiftShader 上的主要开销 */
  const run = async (input: SkyColumnInput): Promise<Uint32Array> => {
    if (!alive) throw new Error('[tsl-compute] pipeline disposed');
    upload(input);
    await renderer.computeAsync(kernel);
    const buf = await renderer.getArrayBufferAsync(skyAttr);
    return new Uint32Array(buf);
  };

  return {
    run,
    dispatch,
    dispose() {
      alive = false;
    },
  };
}
