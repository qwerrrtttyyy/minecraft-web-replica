// biome-ignore-all lint/suspicious/noExplicitAny: 节点计算管线由实验构建注入，注册处用宽松类型隔离轨道
/**
 * GPU compute 管线注册处（WebGPU 技术更新 · 阶段 3 首次落地）。
 *
 * 与阶段 1 的 `materialBackend.ts` / 阶段 2 的 `postFxBackend.ts` 同一套「唯一注册处」：
 * 启动决策选中 WebGPU 后由 `rendererFactory` 注册工厂；默认 WebGL 构建下注册处为空，
 * 任何 CPU 路径都不认识 compute 内核，构造与逐帧行为逐位不变。
 *
 * 本轮落地的是**区块天空光列预计算**（`initColumnLight` 的第 1 步）：每列自上而下扫描，
 * 256 列天然可并行，是 three 0.170 `compute()` + `storage()` 的典型用武之地。CPU 参考仍是
 * `src/world/lightColumn.ts` 的唯一真源，GPU 结果必须逐字节等价（见 `test:compute:webgpu`）。
 *
 * 纯数据模块，不 import three / three/webgpu，可在 Node / Vitest 直接测。
 */

import { CHUNK_SIZE, WORLD_HEIGHT } from '../core/types';

/** 每区块的列数（x×z） */
export const SKY_COLUMN_COUNT = CHUNK_SIZE * CHUNK_SIZE;
/** 每列的层数 */
export const SKY_COLUMN_LAYERS = WORLD_HEIGHT;
/** 区块体素总数 */
export const SKY_COLUMN_SIZE = SKY_COLUMN_COUNT * SKY_COLUMN_LAYERS;
/** 方块 id 空间（与 buildLightTables 的 65536 表一致） */
export const BLOCK_ID_SPACE = 65536;

/** GPU 侧输入：体素 id 与遮光代价表（u32 每元素一个值，避免跨 invocation 写冲突） */
export interface SkyColumnInput {
  /** 长度 = SKY_COLUMN_SIZE × chunks（多区块批量时按区块顺序平铺） */
  data: Uint16Array;
  /** 长度 = BLOCK_ID_SPACE */
  opacity: Uint8Array;
}

/** 一次 compute 的结果（含真机计时与等价性结论，供 L3 A/B 记录） */
export interface SkyColumnReport {
  /** GPU 读回的天空光，长度 = SKY_COLUMN_SIZE，值为 0~15 */
  sky: Uint32Array;
  /** 与 CPU 真源不一致的元素数（0 = 逐字节等价） */
  mismatches: number;
  /** compute + readback 墙钟（ms） */
  gpuMs: number;
  /** 同输入 CPU 参考墙钟（ms） */
  cpuMs: number;
  columns: number;
  size: number;
}

/** TSL compute 管线的对外契约（调用方只认这个形状） */
export interface SkyColumnCompute {
  /** 派发 + 读回（等价性验证 / A/B） */
  run(input: SkyColumnInput): Promise<Uint32Array>;
  /** 只派发、不读回：GPU 纯计算路径，供免读回直连渲染演进 */
  dispatch(input: SkyColumnInput): Promise<void>;
  dispose(): void;
}

/** 工厂参数用 unknown：默认构建不应认识 WebGPURenderer 类型 */
export type SkyColumnComputeFactory = (renderer: unknown) => SkyColumnCompute;

let factory: SkyColumnComputeFactory | null = null;

/** 只有实验构建 + 后端决策选 WebGPU 时才会调用 */
export function setSkyColumnComputeFactory(next: SkyColumnComputeFactory | null): void {
  factory = next;
}

export function getSkyColumnComputeFactory(): SkyColumnComputeFactory | null {
  return factory;
}

/** 测试隔离用：把注册处恢复为默认 WebGL 状态 */
export function resetSkyColumnComputeFactory(): void {
  factory = null;
}

export const hasSkyColumnComputeFactory = (): boolean => factory !== null;

/**
 * CPU 参考：与 `initColumnLight` 第 1 步逐位同式。
 * 抽到注册处的纯函数，让 GPU 对照脚本不必复制公式（避免"两边一起改错"）。
 */
/**
 * CPU 参考：与 `initColumnLight` 第 1 步逐位同式。
 * `chunks` 为批量区块数（GPU 一次 dispatch 可并行处理多区块，CPU 必须逐块串行）。
 */
export function cpuSkyColumns(input: SkyColumnInput, out?: Uint32Array, chunks = 1): Uint32Array {
  const { data, opacity } = input;
  const size = SKY_COLUMN_SIZE * chunks;
  const sky = out && out.length === size ? out : new Uint32Array(size);
  sky.fill(0);
  const layer = SKY_COLUMN_COUNT;
  for (let c = 0; c < chunks; c++) {
    const base = c * SKY_COLUMN_SIZE;
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        let level = 15;
        let i = base + (WORLD_HEIGHT - 1) * layer + lz * CHUNK_SIZE + lx;
        for (let y = WORLD_HEIGHT - 1; y >= 0; y--, i -= layer) {
          const id = data[i];
          const cost = id === 0 ? 0 : opacity[id];
          if (cost >= 16) break;
          level -= cost;
          if (level <= 0) break;
          sky[i] = level;
        }
      }
    }
  }
  return sky;
}

/** 逐元素比对 GPU 读回与 CPU 参考；返回不一致数量 */
export function countSkyMismatches(gpu: Uint32Array, cpu: Uint32Array): number {
  let n = 0;
  for (let i = 0; i < gpu.length; i++) if (gpu[i] !== cpu[i]) n++;
  return n;
}
