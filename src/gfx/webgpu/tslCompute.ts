// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * TSL compute 内核（WebGPU 技术更新 · 阶段 3，生产化性能优化）。
 *
 * 把 `initColumnLight` 的第 1 步「天空光列」搬上 GPU compute：
 *   - 256×chunks 个 invocation，各管一列（CHUNK_SIZE²），每列自上而下扫 WORLD_HEIGHT 层；
 *   - 三张 storage buffer：体素 id（u32）、遮光代价表（u32）、天空光输出（u32）；
 *   - `Fn(... )().compute(columns)` 生成 WGSL `@compute @workgroup_size(64)`，
 *     由 `renderer.computeAsync()` 派发；
 *   - `getArrayBufferAsync()` 可选读回，与 `cpuSkyColumns()` 逐字节比对。
 *
 * **上传量优化（生产化第 1 步）**：此前每轮 dispatch 上传 3×256KiB（data / opacity / sky 清零），
 * 其中 opacity 表在同一世界配置下恒定。生产路径按**引用相等**跳过 opacity 上传：
 * 零比对成本（避免上次「逐元素快照比对」被回退的问题），单区块 768KiB → 512KiB，
 * 批量时同样省 256KiB，且完全不改变内核与语义。
 *
 * 曾一并尝试「输出缓冲由内核逐层写零，省掉 sky 的 CPU fill + 上传」，但三轮交错同场
 * A/B 的端到端收益在 -0.6~+0.9ms 之间抖动（被 SwiftShader 的 getArrayBufferAsync 主导开销
 * 淹没），按「确保有价值」门槛判定不成立，已回退；保留为 `uploadMode: 'kernelZero'`
 * 实验对照档，供真实 GPU 环境再评估，不进入生产路径。
 *
 * `uploadMode` 三档：'cached'（生产，仅跳过 opacity）/ 'full'（优化前基准）/
 * 'kernelZero'（实验对照，内核写零）。
 *
 * 与阶段 1/2 一样：只依赖 `three/webgpu` 的 TSL，由虚拟 id `tsl-compute` 决定实验构建
 * 解析到本文件、默认构建解析到替身。默认构建不内联任何 WebGPU compute 代码。
 *
 * **边界**：这是 CPU 热点 GPU 化的可行性验证与 A/B 基线，尚未替换生成 Worker 里的
 * `initColumnLight`（后者还含种子扫描与边界 BFS），也不改变任何玩法 / 存档 / 光照语义。
 */

import {
  Break,
  Fn,
  float,
  floor,
  If,
  instanceIndex,
  int,
  Loop,
  MeshBasicNodeMaterial,
  StorageBufferAttribute,
  storage,
  uint,
  uv,
  vec3,
  vec4,
} from 'three/webgpu';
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

export interface ComputeOptions {
  /** 批量区块数：一次 dispatch 并行处理多个区块 */
  chunks?: number;
  /** 'cached'（生产）| 'full'（优化前基准）| 'kernelZero'（实验对照，内核写零） */
  uploadMode?: 'cached' | 'full' | 'kernelZero';
}

/**
 * 构造 GPU compute 管线：节点图与 storage buffer 只建一次，后续反复派发。
 * `chunks` 决定批量规模（一次 dispatch 并行处理多个区块）。
 */
export function createSkyColumnCompute(renderer: any, opts: ComputeOptions = {}): SkyColumnCompute {
  const chunks = Math.max(1, Math.floor(opts.chunks ?? 1));
  const fullUpload = opts.uploadMode === 'full';
  /** 实验对照档：内核逐层写零，CPU 不填零不上传 sky（三轮 A/B 收益不稳定，非生产路径） */
  const kernelZero = opts.uploadMode === 'kernelZero';
  const size = SKY_COLUMN_SIZE * chunks;
  const columns = SKY_COLUMN_COUNT * chunks;
  let alive = true;
  /** 遮光表按引用相等跳过上传：同一世界配置下 input.opacity 是同一个对象 */
  let uploadedOpacity: Uint8Array | null = null;

  // 构造期一次性创建：管线按 computeNode.id 缓存，复用可避免每次重编译 WGSL
  const dataAttr = u32Attr(size);
  const opacityAttr = u32Attr(BLOCK_ID_SPACE);
  const skyAttr = u32Attr(size);
  const dataBuf = storage(dataAttr, 'uint', size);
  const opacityBuf = storage(opacityAttr, 'uint', BLOCK_ID_SPACE);
  const skyBuf = storage(skyAttr, 'uint', size);
  // 渲染侧只读镜像：与 skyBuf 指向同一个 StorageBufferAttribute（后端按 attribute 复用同一 GPU buffer），
  // 但 access 独立为 read-only。不能在渲染工厂里对 skyBuf 调 toReadOnly()——那会把 compute 的
  // 可写节点一起改掉，导致 skyBuf.element(idx).assign() 生成非法 WGSL / 内核写不进去。
  const skyReadBuf = storage(skyAttr, 'uint', size).toReadOnly();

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
      // 仅 kernelZero 对照档由内核清上轮残留（构造期决定，不生成 TSL 分支）；
      // 生产档由 CPU 在上传前 fill(0)，语义与 CPU 真源「sky 初始全 0」一致
      if (kernelZero) skyBuf.element(idx).assign(uint(0));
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

  /** 把本轮输入写进已存在的 attribute 并标记上传；输出清零由内核负责 */
  const upload = (input: SkyColumnInput): void => {
    if (input.data.length !== size || input.opacity.length !== BLOCK_ID_SPACE) {
      throw new Error('[tsl-compute] 输入尺寸不匹配');
    }
    dataAttr.array.set(input.data);
    dataAttr.needsUpdate = true;
    if (fullUpload || uploadedOpacity !== input.opacity) {
      opacityAttr.array.set(input.opacity);
      opacityAttr.needsUpdate = true;
      uploadedOpacity = input.opacity;
    }
    // 生产 / full 档：CPU 填零后整块上传；kernelZero 对照档由内核写零，省掉这 256KiB×chunks
    if (!kernelZero) {
      skyAttr.array.fill(0);
      skyAttr.needsUpdate = true;
    }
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
    skyStorage() {
      return skyReadBuf;
    },
    dispose() {
      alive = false;
    },
  };
}

/**
 * 免读回直连渲染（阶段 3 · storage 参与渲染的首个闭环）。
 *
 * 复用 compute 内核写出的**同一个** skyBuf 节点：不 `getArrayBufferAsync`、不回 CPU、
 * 不上传纹理，节点材质在片元阶段以只读 storage 采样，把每列每层的天空光画成灰度图。
 * x = 列（0..SKY_COLUMN_COUNT-1），y = 全局层（0..SKY_COLUMN_LAYERS×chunks-1）：
 * storage 按 [chunk][layer][col] 平铺，全局层号可直接当索引用，一次呈现多区块批量结果。
 *
 * 边界：这是独立实验面板，不接入 ChunkManager 的主渲染链，也不替换生成 Worker；
 * 正确性由 `test:compute:render` 用 CPU 真源逐像素对照，性能价值由同场 A/B 判定。
 */
export function createSkyColumnRenderMaterial(compute: SkyColumnCompute, opts: { chunks?: number } = {}): any {
  const chunks = Math.max(1, Math.floor(opts.chunks ?? 1));
  if (typeof compute.skyStorage !== 'function') {
    throw new Error('[tsl-compute-render] compute 内核未暴露 skyStorage 节点');
  }
  // 只读镜像由内核构造期建好（与可写 skyBuf 共用 attribute），这里不能再改 access
  const readOnly = compute.skyStorage() as any;
  const coord = uv();
  const col = uint(floor(coord.x.mul(float(SKY_COLUMN_COUNT))));
  const globalLayer = uint(floor(coord.y.mul(float(SKY_COLUMN_LAYERS * chunks))));
  const idx = globalLayer.mul(uint(SKY_COLUMN_COUNT)).add(col);
  const level = float(readOnly.element(idx)).div(float(15.0));
  const material = new MeshBasicNodeMaterial();
  material.colorNode = vec4(vec3(level), 1.0);
  return material;
}
