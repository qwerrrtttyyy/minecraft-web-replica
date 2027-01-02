/**
 * 世界身份比对（HELLO / RESUME 握手用，v10）。
 *
 * 抽出成独立模块是为了让浏览器联机宿主（`services/replay/session.ts`）与 headless
 * CLI 服务端（`server/net/serverSession.ts`）共用**同一份判定口径**：
 *  - 字段缺失 = 旧对端未提供 → 按旧版兼容（放行）；
 *  - 字段损坏 = null → 拒绝该次握手（只拒绝这一方，不误伤房间其他人）；
 *  - 两端都提供 → 必须完全一致，否则拒绝。
 *
 * 纯逻辑，无 DOM / Node 依赖，可整块离线单测。
 */

import { isPlanetSize, type WorldDescriptor } from '../../world/planet';
import type { WorldIdentity } from './protocol';

/** 可提取身份的世界最小面（World 天然满足；测试可用存根） */
export interface WorldIdentitySource {
  readonly generator?: { readonly seed?: number } | undefined;
  readonly planet?: { readonly descriptor: WorldDescriptor } | undefined;
}

/** 从世界运行时提取身份；缺少 seed 的旧测试存根不发送，缺少 planet 时按 infinite 处理。 */
export function identityOf(world: WorldIdentitySource | undefined): WorldIdentity | undefined {
  const seed = world?.generator?.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return undefined;
  const descriptor = world?.planet?.descriptor ?? { type: 'infinite' as const };
  if (descriptor.type === 'infinite') return { seed, type: 'infinite' };
  if (descriptor.type === 'planet' && isPlanetSize(descriptor.size)) {
    return { seed, type: 'planet', size: descriptor.size };
  }
  return undefined;
}

/** 远端字段存在时严格解析；undefined 表示旧对端未提供，null 表示字段损坏。 */
export function parseRemoteIdentity(value: unknown): WorldIdentity | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const w = value as Record<string, unknown>;
  if (typeof w.seed !== 'number' || !Number.isFinite(w.seed)) return null;
  if (w.type === 'infinite') return { seed: w.seed, type: 'infinite' };
  if (w.type === 'planet' && typeof w.size === 'number' && isPlanetSize(w.size)) {
    return { seed: w.seed, type: 'planet', size: w.size };
  }
  return null;
}

/** 两个世界身份是否指同一个世界（种子 + 类型 + 行星尺寸全同） */
export function sameWorldIdentity(a: WorldIdentity, b: WorldIdentity): boolean {
  return a.seed === b.seed && a.type === b.type && (a.type === 'infinite' || a.size === b.size);
}

/** 身份的可读描述（诊断日志用） */
export function identityText(w: WorldIdentity | undefined | null): string {
  if (!w) return '未知';
  return w.type === 'planet' ? `planet:${w.size}@${w.seed}` : `infinite@${w.seed}`;
}
