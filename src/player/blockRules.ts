import { COMBAT } from '../core/tuning';

/**
 * 盾牌格挡基础规则（P5-2；P5-5 收紧为需持盾并补斧破防）。
 *
 * - BlockGuard 管理按住 → 抬起 → 松手收盾的状态与时间（dt 积分，无随机）；
 * - 只有玩家确实手持盾牌时才能举起（空手 / 持其他物品一律无效）；
 * - 斧类攻击命中举盾者时调用 disable()，盾牌失效 COMBAT.blockDisableTime 秒；
 * - 正面来袭伤害按 `blockReduction` 削减，背面 / 侧后方绕开举盾；
 * - 系数与抬起时长取自 COMBAT（wiki 盾牌正面免伤 + 策划案 PR-2「约 0.25s 抬起」）。
 * 盾牌耐久由 Player + EquipmentState 负责，不在本文件。
 */

/** 攻击来源是否位于玩家面向的前半球（水平面判定；点积 ≥ arcCos 为正面） */
export function isFrontalDirection(
  playerX: number,
  playerZ: number,
  yaw: number,
  fromX: number,
  fromZ: number,
  arcCos: number = COMBAT.blockArcCos,
): boolean {
  // 与 Player.viewDirection 同口径：yaw=0 朝 -Z
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const dx = fromX - playerX;
  const dz = fromZ - playerZ;
  const len = Math.hypot(dx, dz);
  if (len <= 1e-9) return false; // 没有来源方向时保守处理：不算正面
  return (dx * fx + dz * fz) / len >= arcCos - 1e-9;
}

export interface BlockResult {
  /** 是否触发了格挡（用于表现反馈） */
  readonly blocked: boolean;
  /** 格挡后实际落账的伤害（未格挡时等于入参） */
  readonly amount: number;
}

export interface BlockGuardOptions {
  /** 抬起所需秒数，默认 COMBAT.blockRaiseTime */
  readonly raiseTime?: number;
  /** 正面减伤比例 0~1，默认 COMBAT.blockReduction（1 = 全免） */
  readonly reduction?: number;
  /** 正面半弧阈值 cos，默认 COMBAT.blockArcCos */
  readonly arcCos?: number;
}

export class BlockGuard {
  private readonly raiseTime: number;
  private readonly reduction: number;
  private readonly arcCos: number;
  private held = false;
  /** 已抬起秒数（封顶到 raiseTime） */
  private raised = 0;
  /**
   * 是否装备了可用盾牌。默认 true 保持 P5-2 纯逻辑测试的旧行为；
   * 生产环境 Player 每帧用 hasHeldShield() 同步。
   */
  private shieldEquipped = true;
  /** 斧破防剩余秒数（> 0 期间无法举盾） */
  private disabledRemaining = 0;

  constructor(opts: BlockGuardOptions = {}) {
    this.raiseTime = Math.max(0, opts.raiseTime ?? COMBAT.blockRaiseTime);
    this.reduction = Math.min(1, Math.max(0, opts.reduction ?? COMBAT.blockReduction));
    this.arcCos = opts.arcCos ?? COMBAT.blockArcCos;
  }

  /**
   * 同步「当前是否持盾」。未持盾时清空举起进度——盾牌不在手上不能格挡；
   * 再次持盾需要重新抬起，避免切物品的瞬间白嫖一次满额格挡。
   */
  setShieldEquipped(v: boolean): void {
    this.shieldEquipped = v;
    if (!v) this.raised = 0;
  }

  get isShieldEquipped(): boolean {
    return this.shieldEquipped;
  }

  /** 按住 / 松开；松开立即收盾（再次按下需重新抬起） */
  setHeld(held: boolean): void {
    this.held = held;
    if (!held) this.raised = 0;
  }

  get isHeld(): boolean {
    return this.held;
  }

  /** 斧类攻击造成的破防：立即收盾并禁用数秒（取较大值，不叠加刷新） */
  disable(seconds: number): void {
    const s = Math.max(0, seconds);
    this.disabledRemaining = Math.max(this.disabledRemaining, s);
    this.raised = 0;
  }

  get isDisabled(): boolean {
    return this.disabledRemaining > 0;
  }

  /** 破防剩余秒数（表现层可显示冷却） */
  get disabledRemainingTime(): number {
    return this.disabledRemaining;
  }

  /** 持盾、未破防且抬起完成时才参与格挡结算 */
  get isActive(): boolean {
    return this.shieldEquipped && this.held && !this.isDisabled && this.raised >= this.raiseTime - 1e-9;
  }

  /** 每帧推进抬起进度与破防计时；由 Player.update 调用 */
  update(dt: number): void {
    if (this.disabledRemaining > 0) {
      this.disabledRemaining = Math.max(0, this.disabledRemaining - Math.max(0, dt));
      if (this.disabledRemaining === 0) this.raised = 0;
    }
    if (!this.held || !this.shieldEquipped || this.isDisabled) {
      this.raised = 0;
      return;
    }
    this.raised = Math.min(this.raiseTime, this.raised + Math.max(0, dt));
  }

  /**
   * 结算一次来袭伤害。未举盾、来源方向未知或非正面一律原样通过；
   * 正面且抬起完成时返回削减后的伤害。`blocked=true` 表示本次确实触发格挡。
   */
  resolve(amount: number, playerX: number, playerZ: number, yaw: number, fromX?: number, fromZ?: number): BlockResult {
    if (!this.isActive || amount <= 0) return { blocked: false, amount };
    if (fromX === undefined || fromZ === undefined) return { blocked: false, amount };
    if (!isFrontalDirection(playerX, playerZ, yaw, fromX, fromZ, this.arcCos)) {
      return { blocked: false, amount };
    }
    const reduced = Math.max(0, amount * (1 - this.reduction));
    return { blocked: reduced < amount, amount: reduced };
  }
}
