/** 远端玩家（宿主视角）：只用位置与标识 */
export interface RemoteVictim {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 一次待广播的生物→远端玩家攻击 */
export interface MobAttack {
  /** 生物 netId（便于诊断 / 后续做表现同步） */
  readonly netId: string;
  readonly target: string;
  readonly amount: number;
  readonly source: string;
}

/** 判定所需的最小的生物面（真实实体远超此结构，测试可用小对象） */
export interface ThreatMob {
  readonly netId: string;
  readonly hostile: boolean;
  readonly pos: { readonly x: number; readonly y: number; readonly z: number };
  readonly type: {
    readonly id: string;
    readonly label: string;
    readonly damage?: number;
    readonly attackRange?: number;
  };
}

/**
 * 生物对远端玩家的威胁扫描（v6 联机补完）。
 *
 * 背景：实体 AI 的目标选择目前只认本地玩家（`EntityContext.playerPos`），改造它要动
 * 整个生物行为树。本模块用「宿主侧周期扫描」补上同一件事：对每个有攻击力的敌对生物，
 * 找攻击范围内的远端玩家，产出一次待广播的攻击。权威仍在宿主（伤害值由宿主决定），
 * 伤害经 `DAMAGE` 帧送达访客后就地落账，护甲减伤 / 扣耐久自动生效。
 *
 * 冷却按「生物 netId + 目标 id」记账，避免每帧重复结算；纯函数，便于离线单测。
 */
export function collectMobAttacks(
  mobs: readonly ThreatMob[],
  victims: readonly RemoteVictim[],
  cooldowns: ReadonlyMap<string, number>,
  now: number,
  opts: { readonly verticalTolerance?: number } = {},
): { readonly attacks: readonly MobAttack[]; readonly touched: readonly string[] } {
  const verticalTolerance = opts.verticalTolerance ?? 1.9;
  const attacks: MobAttack[] = [];
  const touched: string[] = [];
  for (const mob of mobs) {
    if (!mob.hostile || !(mob.type.damage ?? 0)) continue;
    const range = mob.type.attackRange ?? 1.8;
    let best: RemoteVictim | null = null;
    let bestDist = Infinity;
    for (const v of victims) {
      const dx = v.x - mob.pos.x;
      const dy = Math.abs(v.y - mob.pos.y);
      const dz = v.z - mob.pos.z;
      if (dy > verticalTolerance) continue;
      const dist = Math.hypot(dx, dz);
      if (dist >= range || dist >= bestDist) continue;
      bestDist = dist;
      best = v;
    }
    if (!best) continue;
    const key = `${mob.netId}:${best.id}`;
    const ready = cooldowns.get(key) ?? 0;
    if (ready > now) continue;
    touched.push(key);
    attacks.push({
      netId: mob.netId,
      target: best.id,
      amount: mob.type.damage ?? 3,
      source: `${mob.type.label}的攻击`,
    });
  }
  return { attacks, touched };
}
