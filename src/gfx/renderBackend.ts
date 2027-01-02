/**
 * 渲染后端决策（WebGPU 技术更新 · 阶段 0）。
 *
 * 纯逻辑模块：不 import three、不触碰 DOM，Node / Vitest 可直接吃。
 * 只回答三件事：URL 想用哪个后端、当前环境能不能用 WebGPU、最终该用哪个。
 *
 * 设计约束（与项目既有实验性功能同构）：
 * - 「实验性内容」总开关关闭时，URL 也不能打开 WebGPU（对照 ?wasm=0 的反向语义）；
 * - WebGPU 只在安全上下文且适配器可用时启用，否则静默回退 WebGL 并留下 reason；
 * - 默认构建 / 默认参数下恒为 WebGL，行为与改造前逐位一致。
 */

export type RendererKind = 'webgl' | 'webgpu';
/** URL 语义：auto = 按能力自动，webgl = 强制回退，webgpu = 显式请求 */
export type RendererRequest = 'auto' | RendererKind;

export const RENDERER_QUERY_PARAM = 'renderer';
export const RENDERER_REQUESTS: readonly RendererRequest[] = ['auto', 'webgl', 'webgpu'];

/** 运行期能力快照（静态特征 + 适配器探测结果由调用方合并写入） */
export interface RendererCapability {
  /** navigator.gpu 存在且 requestAdapter() 成功返回适配器 */
  webgpu: boolean;
  /** 安全上下文；WebGPU 的硬前置条件 */
  secureContext: boolean;
}

export type RendererReason =
  | 'webgpu-rollout'
  | 'forced-webgl'
  | 'experiment-off'
  | 'auto-webgl'
  | 'insecure-context'
  | 'webgpu-unavailable'
  | 'materials-pending'
  | 'webgpu';

/**
 * 灰度档位（生产化 L3 · 升格准备）。
 * - `off`：auto 恒 WebGL（实验性红线，当前唯一生效档）；
 * - `canary`：仅当 L2 全达成 + 能力探测齐备时，auto 才对灰度用户升格；
 * - `full`：同上但面向全量（仍需 L2 全达成）。
 * 档位由启动期选项给出，**运行期不可切换**，避免半途换后端。
 */
export type RolloutStage = 'off' | 'canary' | 'full';
export const ROLLOUT_STAGES: readonly RolloutStage[] = ['off', 'canary', 'full'];

export interface RendererResolution {
  kind: RendererKind;
  /** 决策依据，写入 F3 诊断与启动日志，便于真机排查「为什么没走 WebGPU」 */
  reason: RendererReason;
  /** 请求 WebGPU 但未满足前置条件 */
  fellBack: boolean;
}

/** 从 URL 查询串解析请求；实验开关关闭时把 webgpu 降级为 auto（总闸语义） */
export function parseRendererRequest(search: string, experimental: boolean): RendererRequest {
  const raw = new URLSearchParams(search).get(RENDERER_QUERY_PARAM);
  const request = RENDERER_REQUESTS.includes(raw as RendererRequest) ? (raw as RendererRequest) : 'auto';
  if (!experimental && request === 'webgpu') return 'auto';
  return request;
}

/** 结合能力快照做最终决策；WebGPU 仅显式请求时启用，任何不确定都倒向 WebGL */
export function resolveRenderer(request: RendererRequest, capability: RendererCapability): RendererResolution {
  if (request === 'webgl') return { kind: 'webgl', reason: 'forced-webgl', fellBack: false };
  const available = capability.secureContext && capability.webgpu;
  // WebGPU 始终是实验性能力：auto 档恒走 WebGL（与改造前一致），
  // 只有显式 ?renderer=webgpu 且实验总闸开启、能力齐备时才启用。
  if (request === 'auto') {
    return { kind: 'webgl', reason: 'auto-webgl', fellBack: false };
  }
  if (available) return { kind: 'webgpu', reason: 'webgpu', fellBack: false };
  return {
    kind: 'webgl',
    reason: capability.secureContext ? 'webgpu-unavailable' : 'insecure-context',
    fellBack: true,
  };
}

/**
 * 组合入口：URL + 实验开关 + 能力快照 → 最终决策。
 * 实验开关关闭却显式请求 WebGPU 时，单独给出 'experiment-off' 原因，
 * 便于真机区分「没开开关」与「开了开关但设备不支持」。
 */
export function resolveRendererFromUrl(
  search: string,
  experimental: boolean,
  capability: RendererCapability,
): RendererResolution {
  const raw = new URLSearchParams(search).get(RENDERER_QUERY_PARAM);
  if (!experimental && raw === 'webgpu') {
    return { kind: 'webgl', reason: 'experiment-off', fellBack: true };
  }
  return resolveRenderer(parseRendererRequest(search, experimental), capability);
}

/**
 * 异步适配器能力探测（L3 升格所需，当前不参与默认决策）。
 *
 * `detectStaticCapability` 只看 `navigator.gpu` 是否存在；真实升格必须确认
 * `requestAdapter()` 能返回适配器，否则在安全上下文里也会走到 WebGPU 后端然后
 * init 失败。探测失败 / 抛异常一律倒向 WebGL，与「任何不确定都倒向 WebGL」同纪律。
 * 注入 env 便于 Node / Vitest 直接测，不依赖全局 navigator。
 */
export async function probeWebGPUCapability(
  env: { gpu?: unknown; secureContext?: boolean } = {},
): Promise<RendererCapability> {
  const secureContext = env.secureContext !== false;
  const gpu = env.gpu as { requestAdapter?: () => Promise<unknown> } | null | undefined;
  if (!secureContext || !gpu || typeof gpu.requestAdapter !== 'function') {
    return { webgpu: false, secureContext };
  }
  try {
    const adapter = await gpu.requestAdapter();
    return { webgpu: adapter != null, secureContext };
  } catch {
    return { webgpu: false, secureContext };
  }
}

/**
 * 升格闸门：三道全过才允许 auto 升格 WebGPU。
 * 1. `l2Complete` —— L1/L2 全部达成（由分级门禁给出，当前恒 false）；
 * 2. 灰度档位不是 off；
 * 3. 能力探测确认安全上下文 + 适配器可用。
 * 任一不满足都保持 auto 恒 WebGL 红线的原决策。
 */
export function canAutoPromote(stage: RolloutStage, capability: RendererCapability, l2Complete: boolean): boolean {
  return l2Complete && stage !== 'off' && capability.secureContext && capability.webgpu;
}

/** 灰度决策入口：不改 `resolveRenderer` 的 auto 恒 WebGL 语义，只在闸门全开时升格 */
export function resolveWithRollout(
  request: RendererRequest,
  experimental: boolean,
  stage: RolloutStage,
  capability: RendererCapability,
  l2Complete: boolean,
): RendererResolution {
  // 实验总闸关闭时绝不升格：与项目既有实验性功能语义一致
  if (request === 'auto' && experimental && canAutoPromote(stage, capability, l2Complete)) {
    return { kind: 'webgpu', reason: 'webgpu-rollout', fellBack: false };
  }
  // 自检修复（代码审查 #2）：此前 fallback 直接走 resolveRenderer，公开导出函数
  // 可以绕过实验总闸（resolveWithRollout('webgpu', false, ...) 返回 webgpu）。
  // 实验开关关闭且显式请求 WebGPU 时，与组合入口一致给出 experiment-off 回退。
  if (!experimental && request === 'webgpu') {
    return { kind: 'webgl', reason: 'experiment-off', fellBack: true };
  }
  return resolveRenderer(request, capability);
}

/** 静态能力特征；适配器探测（异步）由 createWebGPURenderer 的调用方补入 */
export function detectStaticCapability(env: { gpu?: unknown; secureContext?: boolean }): RendererCapability {
  return {
    webgpu: env.gpu != null,
    secureContext: env.secureContext !== false,
  };
}

/** 一键回滚标记（生产化 L3）：写入后本次及后续加载都强制 WebGL 后端 */
export const WEBGPU_ROLLBACK_KEY = 'mc-ts-webgpu-rollback';

/** 只依赖 getItem / setItem / removeItem 的最小存储形状，便于 Node / Vitest 注入测试 */
export interface RollbackStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function isWebGPURollbackActive(storage: RollbackStorage | null): boolean {
  try {
    return storage?.getItem(WEBGPU_ROLLBACK_KEY) === '1';
  } catch {
    // 隐私模式 / 存储被禁用：按「未回滚」处理，不因此崩启动
    return false;
  }
}

export function setWebGPURollback(storage: RollbackStorage | null): void {
  try {
    storage?.setItem(WEBGPU_ROLLBACK_KEY, '1');
  } catch {
    /* 存储不可用时不阻断降级流程 */
  }
}

export function clearWebGPURollback(storage: RollbackStorage | null): void {
  try {
    storage?.removeItem(WEBGPU_ROLLBACK_KEY);
  } catch {
    /* 同上 */
  }
}

/** F3 / 控制台可读文案 */
export function describeRenderer(resolution: RendererResolution): string {
  switch (resolution.reason) {
    case 'webgpu':
      return 'WebGPU';
    case 'webgpu-rollout':
      return 'WebGPU（灰度升格 · 能力探测通过）';
    case 'forced-webgl':
      return 'WebGL（?renderer=webgl 强制）';
    case 'experiment-off':
      return 'WebGL（实验性内容未开启）';
    case 'insecure-context':
      return 'WebGL（非安全上下文，WebGPU 不可用）';
    case 'webgpu-unavailable':
      return 'WebGL（无 WebGPU 适配器，已回退）';
    case 'materials-pending':
      return 'WebGL（TSL 材质尚未就绪，已回退）';
    default:
      return 'WebGL（自动）';
  }
}
