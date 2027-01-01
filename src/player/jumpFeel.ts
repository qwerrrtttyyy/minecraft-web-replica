/**
 * 跳跃手感纯逻辑（P5-11）：落地缓冲 + 土狼时间。
 *
 * Minecraft Java 原版没有这两个机制，属社区通行的平台跳跃改进（Celeste 等）。
 * 本模块只决定「何时允许起跳」，不触碰 JUMP_VEL / GRAVITY / 疾跑跳距离等数值契约；
 * 窗口参数见 core/tuning 的 FEEL 区块，置 0 即关闭对应机制。
 */

/** 单帧起跳判定输入 */
export interface JumpFrame {
  /** 物理积分前的着地状态（上一帧 moveBody 的结果） */
  onGround: boolean;
  /** 剩余土狼时间（秒），由 tickCoyote 维护 */
  coyote: number;
  /** 输入采样：Input.sampleJump()，含落地前 jumpBufferSeconds 的提前输入 */
  jumpSampled: boolean;
  /** 非地面可控状态：飞行 / 水（含气泡柱、水草占据格）等一律不起跳 */
  suspended: boolean;
}

/** 起跳判定结果 */
export interface JumpResolution {
  /** 本帧是否起跳 */
  jump: boolean;
  /** 判定后的土狼时间：起跳成功清零，避免同一次输入连跳多次 */
  coyote: number;
}

/**
 * 起跳判定：
 * - 非地面可控状态（飞行 / 水中 / 气泡柱）直接排除；
 * - 地面上或土狼窗口内，且输入有效才起跳；
 * - 起跳成功即清空土狼，防止同一次按键反复起跳。
 */
export function resolveJump(f: JumpFrame): JumpResolution {
  if (f.suspended) return { jump: false, coyote: f.coyote };
  if (!f.jumpSampled) return { jump: false, coyote: f.coyote };
  if (!f.onGround && f.coyote <= 0) return { jump: false, coyote: f.coyote };
  return { jump: true, coyote: 0 };
}

/**
 * 土狼时间推进：着地立即回满；离地按 dt 衰减；coyoteSeconds<=0 时恒为 0（开关语义）。
 */
export function tickCoyote(onGround: boolean, coyote: number, dt: number, coyoteSeconds: number): number {
  if (coyoteSeconds <= 0) return 0;
  if (onGround) return coyoteSeconds;
  return Math.max(0, coyote - dt);
}

/**
 * 跳跃缓冲窗口（Input 使用）：按下沿记录时间戳，落地前 windowSeconds 内的提前输入仍算；
 * 持续按住恒为 true（保留「按住连跳」行为）。windowSeconds<=0 时仅当帧按住有效。
 */
export function jumpBufferActive(down: boolean, pressedAtMs: number, nowMs: number, windowSeconds: number): boolean {
  if (down) return true;
  if (windowSeconds <= 0) return false;
  return nowMs - pressedAtMs <= windowSeconds * 1000;
}
