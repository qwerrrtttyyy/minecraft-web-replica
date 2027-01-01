/**
 * 无 DOM 合成输入源（Node headless / CLI / 自动化协议专用）。
 *
 * 为什么另写一份而不复用 Input：真实 Input 的构造函数直接给 window / canvas 挂事件，
 * 并读取 document.pointerLockElement、navigator.getGamepads、localStorage——无头进程里
 * 这些对象都不存在，也没有真人按键。这里实现同一组**被外部消费**的成员（见 InputLike），
 * 全部状态由宿主通过 setKey / pushEdge / addLook / setTouchButtons / setGamepadState
 * 写入，默认空输入。
 *
 * 与 src/input/input.ts 的行为对齐点（改这里之前先对照源码）：
 * - 移动 / 跳跃 / 蹲 / 冲刺 / 格挡 / 放置都由「绑定表 + 按键集合 + 触控 + 手柄」合并；
 * - consumeLook 会清零本帧累积量并乘 sensitivity（invertY 翻转 Y）；
 * - enabled=false（暂停 / 菜单）时只放行 pause / jei 边沿，这是面板关闭键；
 * - 280ms 内双击跳跃键产生 fly 边沿、双击前进键触发 sprintLatch，时钟用内部虚拟钟
 *   （advanceClock / pollGamepad 推进），不读墙钟，保证多次模拟逐位可复现；
 * - reset 不清 edges 与绑定表，与真实 Input 一致（待消费的边沿由调用方自己处理）。
 */

import type { InputEdge, InputLike } from '../input/input';

// InputLike（输入源结构端口）统一维护在 src/input/input.ts，此处再导出保持 server 模块的导入面。
export type { InputLike } from '../input/input';

import {
  ACTION_KEYS,
  DEFAULT_BINDINGS,
  emitsEdgeWhileDisabled,
  type GameAction,
  type KeyBindings,
} from '../input/keybindings';

/** 标准映射手柄快照：axes 为摇杆 [-1,1]，buttons 按下 / 模拟量缺一不可时按 0 处理 */
export interface SyntheticGamepadSnapshot {
  axes?: readonly number[];
  buttons?: readonly SyntheticGamepadButton[];
}

export interface SyntheticGamepadButton {
  pressed?: boolean;
  value?: number;
}

export class SyntheticInput implements InputLike {
  enabled = false;
  sensitivity = 1;
  invertY = false;
  touchMoveX = 0;
  touchMoveZ = 0;
  touchSprint = false;
  jumpHeld = false;
  sneakHeld = false;
  breakHeld = false;
  placeHeld = false;
  /** 触控按钮：真实 Input 为 private，这里开放写入以便协议通道直接注入 */
  touchJump = false;
  touchSneak = false;
  touchBreak = false;
  touchPlace = false;
  touchBlock = false;
  onGamepadConnected: ((label: string) => void) | null = null;

  private bindings: KeyBindings = { ...DEFAULT_BINDINGS };
  private readonly keys = new Set<string>();
  private lookX = 0;
  private lookY = 0;
  private edges: InputEdge[] = [];

  // ---- 手柄状态（与真实 Input 同构，但来源是宿主注入的快照而非 navigator）----
  private gamepadIndex = -1;
  private gamepadSnapshot: SyntheticGamepadSnapshot | null = null;
  private padPrevButtons: boolean[] = [];
  private padLookX = 0;
  private padLookY = 0;
  private padMoveX = 0;
  private padMoveZ = 0;
  private padJump = false;
  private padSneak = false;
  private padSprint = false;
  private padBreak = false;
  private padPlace = false;
  private padBlock = false;
  private gamepadNotified = false;

  // ---- 双击与跳跃缓冲 ----
  /** 内部虚拟时钟（毫秒）：只由 advanceClock / pollGamepad 推进，不读 performance.now */
  private virtualClockMs = 0;
  private jumpPressedAt = Number.NEGATIVE_INFINITY;
  private jumpPrev = false;
  private lastSpace = Number.NEGATIVE_INFINITY;
  private lastW = Number.NEGATIVE_INFINITY;
  private sprintLatch = false;

  /**
   * 写入一个键盘按键状态（供 CLI / 协议 COMMAND 通道注入）。
   * down 时按真实 Input 的口径处理：拦截禁用态非放行动作、记录按键、派生边沿。
   */
  setKey(code: string, down: boolean): void {
    const action = this.actionOf(code);
    if (down) {
      if (!this.enabled) {
        // 面板打开时 pause / jei 必须照常上报，否则打不开也关不上
        if (emitsEdgeWhileDisabled(action)) {
          this.edges.push(action === 'pause' ? { type: 'pause', source: 'key' } : { type: 'jei', source: 'key' });
        }
        return;
      }
      this.keys.add(code);
      this.noteKeyPress(code, action);
      return;
    }
    // keyup 无条件处理：暂停期间松开的 W / Shift 不能永远留在按键集合里
    this.keys.delete(code);
    if (code === this.bindings.forward) this.sprintLatch = false;
  }

  /** 反查某个 code 当前绑定到哪个动作（边缘事件用） */
  private actionOf(code: string): GameAction | null {
    for (const a of ACTION_KEYS) if (this.bindings[a] === code) return a;
    return null;
  }

  /** 按下瞬间的派生边沿：双击跳跃 / 双击冲刺 / 数字键切槽 / 绑定动作键 */
  private noteKeyPress(code: string, action: GameAction | null): void {
    const now = this.virtualClockMs;
    if (code === this.bindings.jump) {
      if (now - this.lastSpace < 280) this.edges.push({ type: 'fly' });
      this.lastSpace = now;
    }
    if (code === this.bindings.forward) {
      if (now - this.lastW < 280) this.sprintLatch = true;
      this.lastW = now;
    }
    if (code.startsWith('Digit')) {
      const n = Number(code.slice(5));
      if (n >= 1 && n <= 9) this.edges.push({ type: 'slot', value: n - 1, absolute: true });
    }
    switch (action) {
      case 'camera':
      case 'debug':
      case 'palette':
      case 'jei':
      case 'fly':
      case 'hud':
      case 'photo':
        this.edges.push({ type: action });
        break;
      default:
        break;
    }
  }

  /** 推进内部虚拟时钟（秒）：保证跳跃缓冲窗口在多次模拟里也可复现 */
  advanceClock(dtSeconds: number): void {
    if (Number.isFinite(dtSeconds) && dtSeconds > 0) this.virtualClockMs += dtSeconds * 1000;
  }

  /** 注入 / 断开手柄快照；断开后 pollGamepad 只做时钟推进 */
  setGamepadState(snapshot: SyntheticGamepadSnapshot | null): void {
    this.gamepadSnapshot = snapshot;
    this.gamepadIndex = snapshot ? 0 : -1;
    if (!snapshot) {
      this.padPrevButtons = [];
      this.clearPadState();
      return;
    }
    if (!this.gamepadNotified) {
      this.gamepadNotified = true;
      this.onGamepadConnected?.('synthetic-gamepad');
    }
  }

  reset() {
    this.keys.clear();
    this.sprintLatch = false;
    this.jumpPressedAt = Number.NEGATIVE_INFINITY;
    this.jumpPrev = false;
    this.breakHeld = false;
    this.placeHeld = false;
    this.lookX = 0;
    this.lookY = 0;
    this.touchMoveX = 0;
    this.touchMoveZ = 0;
    this.touchSprint = false;
    this.touchJump = false;
    this.touchSneak = false;
    this.touchBreak = false;
    this.touchPlace = false;
    this.touchBlock = false;
    this.clearPadState();
  }

  /** 运行时诊断：当前仍处于按下状态的键盘按键 */
  get pressedKeys(): string[] {
    return [...this.keys];
  }

  addLook(dx: number, dy: number) {
    this.lookX += dx;
    this.lookY += dy;
  }

  setTouchButtons(opts: { jump?: boolean; sneak?: boolean; break?: boolean; place?: boolean; block?: boolean }) {
    if (opts.jump !== undefined) this.touchJump = opts.jump;
    if (opts.sneak !== undefined) this.touchSneak = opts.sneak;
    if (opts.break !== undefined) this.touchBreak = opts.break;
    if (opts.place !== undefined) this.touchPlace = opts.place;
    if (opts.block !== undefined) this.touchBlock = opts.block;
  }

  pushEdge(e: InputEdge) {
    this.edges.push(e);
  }

  consumeLook(): [number, number] {
    const dy = this.invertY ? -(this.lookY + this.padLookY) : this.lookY + this.padLookY;
    const v: [number, number] = [(this.lookX + this.padLookX) * this.sensitivity, dy * this.sensitivity];
    this.lookX = 0;
    this.lookY = 0;
    this.padLookX = 0;
    this.padLookY = 0;
    return v;
  }

  consumeEdges(): InputEdge[] {
    const out = this.edges;
    this.edges = [];
    return out;
  }

  get moveX(): number {
    const kb =
      (this.keys.has(this.bindings.right) || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has(this.bindings.left) || this.keys.has('ArrowLeft') ? 1 : 0);
    return Math.max(-1, Math.min(1, kb + this.touchMoveX + this.padMoveX));
  }

  get moveZ(): number {
    const kb =
      (this.keys.has(this.bindings.forward) || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has(this.bindings.back) || this.keys.has('ArrowDown') ? 1 : 0);
    return Math.max(-1, Math.min(1, kb + this.touchMoveZ + this.padMoveZ));
  }

  get jump(): boolean {
    return this.keys.has(this.bindings.jump) || this.touchJump || this.padJump;
  }

  /**
   * 每帧帧首采样一次跳跃：按下沿记录时间戳，落地前 ≤120ms 的提前输入仍算数。
   * 持续按住依旧返回 true（保留原版「按住连跳」行为），缓冲只补提前量。
   * now 缺省用内部虚拟钟，宿主也可传入自己的确定性时钟。
   */
  sampleJump(now = this.virtualClockMs): boolean {
    const down = this.jump;
    if (down && !this.jumpPrev) this.jumpPressedAt = now;
    this.jumpPrev = down;
    return down || now - this.jumpPressedAt <= 120;
  }

  /** 起跳成功后清掉缓冲，避免一次提前按键在落地瞬间连跳多次 */
  consumeJumpBuffer() {
    this.jumpPressedAt = Number.NEGATIVE_INFINITY;
  }

  get sneak(): boolean {
    // 右 Shift 恒为蹲 / 下降备用键（与是否重绑定左 Shift 无关）
    return this.keys.has(this.bindings.sneak) || this.keys.has('ShiftRight') || this.touchSneak || this.padSneak;
  }

  get sprint(): boolean {
    // 右 Ctrl 恒为冲刺备用键
    return (
      this.keys.has(this.bindings.sprint) ||
      this.keys.has('ControlRight') ||
      this.sprintLatch ||
      this.touchSprint ||
      this.padSprint
    );
  }

  get breaking(): boolean {
    return this.breakHeld || this.touchBreak || this.padBreak;
  }

  get placing(): boolean {
    return this.placeHeld || this.touchPlace || this.padPlace;
  }

  /** 格挡按住：键盘 block 绑定 / 触控按钮 / 手柄 */
  get block(): boolean {
    return this.keys.has(this.bindings.block) || this.touchBlock || this.padBlock;
  }

  get pointerLockFailed(): boolean {
    return false;
  }

  /** 无头环境没有指针锁定：保留空实现，避免调用方面板流程报错 */
  requestLock() {}

  exitLock() {}

  /** 清空所有手柄 derived 状态（断开连接 / reset 时） */
  private clearPadState() {
    this.padLookX = this.padLookY = 0;
    this.padMoveX = this.padMoveZ = 0;
    this.padJump = this.padSneak = this.padSprint = false;
    this.padBreak = this.padPlace = this.padBlock = false;
  }

  /**
   * 每帧轮询手柄（映射与真实 Input 一致，数据源换成注入快照）：
   *   左摇杆 → 移动；右摇杆 → 视角；A 跳 / B 蹲 / RB 冲刺 / RT 破坏 / LT 放置；
   *   边沿按钮只在按下瞬间产生一次 slot / pause / debug / palette / camera / fly / pick。
   * 同时推进内部虚拟时钟，让双击与跳跃缓冲在无墙钟环境下也有确定时序。
   */
  pollGamepad(dt: number) {
    this.advanceClock(dt);
    if (this.gamepadIndex < 0) return;
    const pad = this.gamepadSnapshot;
    if (!pad) return;

    const dead = (v: number, t = 0.18) => (Math.abs(v) < t ? 0 : v);
    this.padMoveX = dead(pad.axes?.[0] ?? 0);
    this.padMoveZ = -dead(pad.axes?.[1] ?? 0); // 摇杆上前推为负 → 前进为正
    const lookScale = 900 * dt; // 满摇杆每秒约转 900 像素当量
    this.padLookX = dead(pad.axes?.[2] ?? 0) * lookScale;
    this.padLookY = dead(pad.axes?.[3] ?? 0) * lookScale;

    const b = (i: number) => !!pad.buttons?.[i]?.pressed;
    const analog = (i: number) => pad.buttons?.[i]?.value ?? 0;
    this.padJump = b(0);
    this.padSneak = b(1) || b(11); // B 或右摇杆按下
    this.padSprint = b(5) || analog(10) > 0.5; // RB 或左摇杆按下
    this.padBreak = b(7) || analog(7) > 0.5; // RT
    this.padPlace = b(6) || analog(6) > 0.5; // LT

    // 边沿事件无条件 push：暂停时 Start 也要能恢复，由 processEdges 按 mode 判断
    const prev = this.padPrevButtons;
    const pressed = (i: number) => b(i) && !prev[i];
    if (pressed(4)) this.edges.push({ type: 'slot', value: -1 }); // LB 上一槽
    if (pressed(9)) this.edges.push({ type: 'pause', source: 'gamepad' }); // Start 菜单
    if (pressed(8)) this.edges.push({ type: 'debug' }); // Back 调试
    if (pressed(3)) this.edges.push({ type: 'palette' }); // Y 方块库
    if (pressed(12)) this.edges.push({ type: 'camera' }); // 十字键上 视角
    if (pressed(13)) this.edges.push({ type: 'fly' }); // 十字键下 飞行
    if (pressed(14)) this.edges.push({ type: 'slot', value: -1 }); // 十字键左 上一槽
    if (pressed(15)) this.edges.push({ type: 'slot', value: 1 }); // 十字键右 下一槽
    if (pressed(2)) this.edges.push({ type: 'pick' }); // X 取方块
    // 记录当前按钮状态供下一帧边沿检测（复用数组，避免每帧分配）
    const count = pad.buttons?.length ?? 0;
    if (prev.length !== count) prev.length = count;
    for (let i = 0; i < count; i++) prev[i] = !!pad.buttons?.[i]?.pressed;
  }

  // ---- 可重绑定 API（HUD 设置面板 / CraftAPI 调用；无 localStorage，仅会话内生效）----

  getBindings(): KeyBindings {
    return { ...this.bindings };
  }

  getBinding(action: GameAction): string {
    return this.bindings[action];
  }

  /**
   * 重绑定某动作。若新键已被其他动作占用则与之交换（避免重复绑定导致的歧义）。
   * 无头环境不持久化；同时清空当前按键状态防止卡键。
   */
  setBinding(action: GameAction, code: string): void {
    if (!code || code.length > 40) return;
    const conflict = ACTION_KEYS.find((a) => a !== action && this.bindings[a] === code);
    if (conflict) this.bindings[conflict] = this.bindings[action];
    this.bindings[action] = code;
    this.keys.clear();
    this.sprintLatch = false;
  }

  resetBindings(): void {
    this.bindings = { ...DEFAULT_BINDINGS };
    this.keys.clear();
    this.sprintLatch = false;
  }

  get gamepadConnected(): boolean {
    return this.gamepadIndex >= 0;
  }
}
