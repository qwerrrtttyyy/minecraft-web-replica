// biome-ignore-all lint/suspicious/noExplicitAny: three 0.170 无 TSL 上游类型，节点图由图构建器运行期校验
/**
 * GPU 天空光列 → ChunkManager 主渲染链的同步桥（生产化 L1 最后一项）。
 *
 * 此前的 `?gwlight=storage` 只是诊断覆盖层：用屏幕 UV 近似列 / 层索引，
 * 既不派发本帧真实数据，也不与 CPU `initColumnLight` 的坐标对齐，因此不能算
 * 生产级接入。本桥补齐三件事：
 *
 * 1. **坐标对齐**：compute 的 sky storage 按 `[layer][col]` 平铺
 *    （`idx = y*SKY_COLUMN_COUNT + lz*CHUNK_SIZE + lx`），与 `cpuSkyColumns` /
 *    `initColumnLight` 第 1 步的 `i = (y*CS + lz)*CS + lx` 完全一致。节点材质
 *    用几何局部坐标 `positionGeometry` 反推同一索引（见 `tslChunkLight.ts`）。
 * 2. **派发时机**：由 ChunkManager 的 `update()` 节流驱动，输入取自
 *    `chunk.blockColumn()` 与 `buildLightTables(world.registry.all()).opacity`
 *    ——与 CPU 真源同一份数据、同一个建表函数，不复制公式；只 `dispatch` 不读回。
 * 3. **默认开启 + 能力回退**：实验轨道默认启用，失败（设备丢失 / 适配器不稳）
 *    时把门控 uniform 置 0，节点材质退回 CPU `aLight` 的天空光分量，画面不崩。
 *    `?gwlight=cpu` 可显式走全 CPU 对照。
 * 4. **派发去重（生产化 L2 · 上传量结构性优化）**：0.5s 节流是上限而非义务。
 *    中心区块列数据、遮光表版本与活跃 compute 实例都没变时，storage 内容与上轮
 *    逐字节相同，直接跳过上传 + dispatch；任一变化时立即重派。指纹用 FNV-1a
 *    扫 65536 个 uint16（约 0.1ms），远小于每轮 512KiB 上传与一次 compute 派发。
 *
 * **诚实边界**：compute 只产出 `initColumnLight` 第 1 步的天空光列；BFS 扩散、
 * 方块光与完整的 `aLight` 打包仍由 CPU 负责，storage 只覆盖天空光分量
 * （`vLight.x`），不替换 `aLight` 真源。且活跃实例是单区块档（chunks=1），
 * 同步的是玩家中心区块；多区块每块独立 storage / 替换生成 Worker 属 L3。
 */

import { uniform } from 'three/webgpu';
import { buildLightTables } from '../../world/lightColumn';
import type { World } from '../../world/world';
import {
  BLOCK_ID_SPACE,
  getActiveSkyColumnCompute,
  SKY_BRIDGE_SYNC_INTERVAL,
  SKY_COLUMN_SIZE,
  type SkyColumnBridgeHandle,
  type SkyColumnCompute,
  type SkyColumnInput,
} from '../computeBackend';

export { SKY_BRIDGE_SYNC_INTERVAL };

export interface SkyBridgeDiagnostics {
  /** 已成功派发次数 */
  dispatches: number;
  /** 列数据未变而跳过的派发次数（结构性上传量优化） */
  skipped: number;
  /** 派发失败次数（触发回退） */
  failures: number;
  /** 当前是否处于 CPU 回退态 */
  fallback: boolean;
  /** 最近一次同步的区块 key（world 的内部 key） */
  lastChunk: string | null;
  /** 最近一次同步的区块坐标 */
  center: readonly [number, number] | null;
}

/** FNV-1a 32 位：扫整列 + 中心坐标 + 遮光表版本；变化必然重派 */
export const columnFingerprint = (column: Uint16Array, cx: number, cz: number, defsSize: number): number => {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
  };
  for (let i = 0; i < column.length; i++) mix(column[i]);
  mix(cx);
  mix(cz);
  mix(defsSize);
  return h >>> 0;
};

export interface SkyColumnBridge {
  /** 只读 storage 节点，交给节点材质在片元阶段采样；null = 未接上 */
  storageNode(): unknown | null;
  /** 门控 uniform 节点：dispatch 成功为 1，回退 / 未启用为 0 */
  enabledNode(): unknown;
  /** 主链节流同步；返回是否真的派发了一次 */
  sync(world: World, cx: number, cz: number): void;
  /** 设备丢失 / 显式对照时关闭 GPU 路径 */
  disable(): void;
  diagnostics(): SkyBridgeDiagnostics;
}

/**
 * 创建同步桥。不在此处实例化 compute：活跃实例由 WebGPU 后端创建时登记，
 * 本桥每次 sync 都重读注册处，设备丢失重建后端后自动跟随新实例。
 */
export function createSkyColumnBridge(enabled = true): SkyColumnBridgeHandle {
  // uniform(0) 捕获原始值，用 onFrameUpdate 每帧回读状态对象（与 daylight 同一个坑）
  const state = { value: 0 };
  const gate = uniform(state.value).onFrameUpdate(() => state.value);
  const diag: SkyBridgeDiagnostics = {
    dispatches: 0,
    skipped: 0,
    failures: 0,
    fallback: !enabled,
    lastChunk: null,
    center: null,
  };
  let running = enabled;
  let busy = false;
  /** 遮光表按 registry 定义引用缓存，避免每次同步都重建 65536 表 */
  let opacity: Uint8Array | null = null;
  let lastDefs: unknown[] = [];
  /** 复用的输入缓冲，避免每 0.5s 分配 256KiB */
  let dataBuf: Uint16Array | null = null;
  /** 上一次成功派发对应的指纹；null = 必须重派 */
  let lastFingerprint: number | null = null;
  /** 上一次成功派发的列副本：指纹只是快速预筛，最终用逐字节复核杜绝哈希碰撞 */
  let lastColumn: Uint16Array | null = null;
  /** 上一次派发用的活跃 compute 实例：换了实例（设备丢失重建）storage 就是新 buffer */
  let lastCompute: SkyColumnCompute | null = null;

  const fail = () => {
    state.value = 0;
    diag.failures++;
    diag.fallback = true;
    // 不清空 diag.skipped（累计诊断），但强制下一轮重新上传 + 派发
    lastFingerprint = null;
    lastCompute = null;
    lastColumn = null;
  };

  const sync = (source: unknown, cx: number, cz: number): void => {
    if (!running || busy) return;
    const compute = getActiveSkyColumnCompute();
    if (!compute || typeof compute.skyStorage !== 'function') return;
    const world = source as World;
    const chunk = world.getChunk(cx, cz);
    if (!chunk?.generated) return;
    const column = chunk.blockColumn();
    if (column.length !== SKY_COLUMN_SIZE) return;

    const defs = world.registry.all();
    const defsArr = Array.isArray(defs) ? [...defs] : [...defs];
    const defsSize = defsArr.length;
    // 自检修复（代码审查 #4）：定义对象是稳定引用，规模不变但内容变（mod 注册 /
    // 替换方块）时必须重建遮光表；逐项引用比较只有几十项，远小于重建 65536 表。
    const defsChanged = lastDefs.length !== defsSize || defsArr.some((d, i) => d !== lastDefs[i]);
    if (!opacity || defsChanged) {
      opacity = buildLightTables(defs).opacity;
      lastDefs = defsArr;
    }
    // 派发去重：指纹作快速预筛，再用上列副本逐字节复核（32 位哈希存在碰撞可能）；
    // 加上活跃实例 / 门控 / 非回退态条件成立时，storage 内容才确定逐字节相同，
    // 跳过 512KiB 上传与一次 compute dispatch（结构性收益，不依赖计时环境）
    const fp = columnFingerprint(column, cx, cz, defsSize);
    const columnUnchanged =
      !!lastColumn && lastColumn.length === column.length && lastColumn.every((v, i) => v === column[i]);
    if (
      lastFingerprint === fp &&
      columnUnchanged &&
      !defsChanged &&
      lastCompute === compute &&
      state.value === 1 &&
      !diag.fallback
    ) {
      diag.skipped++;
      return;
    }
    if (!dataBuf) dataBuf = new Uint16Array(SKY_COLUMN_SIZE);
    dataBuf.set(column);
    const input: SkyColumnInput = { data: dataBuf, opacity };
    if (input.opacity.length !== BLOCK_ID_SPACE) return;

    busy = true;
    diag.center = [cx, cz];
    diag.lastChunk = `${cx},${cz}`;
    // 免读回：只派发，GPU 写出的 storage 直接由节点材质读；失败静默回退 CPU aLight
    compute.dispatch(input).then(
      () => {
        busy = false;
        diag.dispatches++;
        state.value = 1;
        diag.fallback = false;
        lastFingerprint = fp;
        lastCompute = compute;
        if (!lastColumn) lastColumn = new Uint16Array(SKY_COLUMN_SIZE);
        lastColumn.set(column);
      },
      () => {
        busy = false;
        fail();
      },
    );
  };

  const bridge: SkyColumnBridgeHandle = {
    storageNode: () => {
      const c = getActiveSkyColumnCompute();
      return c && typeof c.skyStorage === 'function' ? c.skyStorage() : null;
    },
    enabledNode: () => gate,
    sync,
    disable: () => {
      running = false;
      state.value = 0;
      diag.fallback = true;
      lastFingerprint = null;
      lastCompute = null;
      lastColumn = null;
    },
    diagnostics: () => ({ ...diag, center: diag.center ? [...diag.center] : null }),
  };

  // 实验轨道诊断探针：真机脚本可读取派发 / 回退状态；默认构建不内联本文件
  if (typeof globalThis !== 'undefined') {
    (globalThis as unknown as Record<string, unknown>).__mcSkyBridge = bridge;
  }
  return bridge;
}
