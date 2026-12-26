import type { LinkRole } from '../../services/replay/linkup';

/** 命中检测用的最小向量面（避免测试依赖 three） */
export interface AimVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface RemoteAimInput {
  readonly role: LinkRole;
  readonly isActive: boolean;
  /** 眼睛位置与视线方向（方向需归一化，与 Player.viewDirection 一致） */
  readonly eye: AimVec3;
  readonly dir: AimVec3;
  /** 远端玩家：peerId → 脚底位置 */
  readonly players: ReadonlyMap<string, AimVec3>;
  /**
   * 远端实体遍历（netId + 目标点）：用回调而非 Map，避免按住攻击键时每帧造垃圾。
   * 真实实现由 `RemoteEntityPool.eachTarget` 提供。
   */
  readonly forEachMob: (fn: (id: string, pos: AimVec3) => void) => void;
}

export interface RemoteAttackTarget {
  readonly kind: 'mob' | 'player';
  readonly id: string;
  readonly x: number;
  readonly z: number;
}

/** 近战触及距离与命中半径：比本地 ENTITY_REACH(4.2) 略宽，容纳网络位置抖动 */
const REACH = 4.5;
const RADIUS_SQ = 1.2 * 1.2;

/**
 * 联机访客的准星目标解析：在远端玩家与远端实体的**目标点**里挑沿视线最近的一个。
 *
 * 只在访客且链路活跃时生效；命中判定在本地做，宿主收到意图后仍会按 netId
 * 复核并结算（权威仍在宿主）。纯函数，便于离线单测。
 */
export function pickRemoteTarget(input: RemoteAimInput): RemoteAttackTarget | null {
  if (input.role !== 'guest' || !input.isActive) return null;
  let best: RemoteAttackTarget | null = null;
  let bestAlong = Infinity;
  const consider = (kind: 'mob' | 'player', id: string, px: number, py: number, pz: number): void => {
    const dx = px - input.eye.x;
    const dy = py - input.eye.y;
    const dz = pz - input.eye.z;
    const along = dx * input.dir.x + dy * input.dir.y + dz * input.dir.z;
    if (along <= 0 || along > REACH || along >= bestAlong) return;
    const perpSq = dx * dx + dy * dy + dz * dz - along * along;
    if (perpSq > RADIUS_SQ) return;
    bestAlong = along;
    best = { kind, id, x: px, z: pz };
  };
  for (const [id, pos] of input.players) consider('player', id, pos.x, pos.y + 1.2, pos.z);
  input.forEachMob((id, pos) => consider('mob', id, pos.x, pos.y + 0.8, pos.z));
  return best;
}
