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
  | 'forced-webgl'
  | 'experiment-off'
  | 'auto-webgl'
  | 'insecure-context'
  | 'webgpu-unavailable'
  | 'materials-pending'
  | 'webgpu';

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

/** 静态能力特征；适配器探测（异步）由 createWebGPURenderer 的调用方补入 */
export function detectStaticCapability(env: { gpu?: unknown; secureContext?: boolean }): RendererCapability {
  return {
    webgpu: env.gpu != null,
    secureContext: env.secureContext !== false,
  };
}

/** F3 / 控制台可读文案 */
export function describeRenderer(resolution: RendererResolution): string {
  switch (resolution.reason) {
    case 'webgpu':
      return 'WebGPU';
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
