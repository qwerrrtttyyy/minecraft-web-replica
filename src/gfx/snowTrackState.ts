/**
 * P5-13 踩踏留痕 · 短时贴花状态机（纯逻辑，无渲染依赖）。
 *
 * 设计取舍：不做持久脚印。持久化需要 per-cell 状态通道，而 Chunk.data 只有 Uint16
 * block id、没有 meta；硬上等于改存储 / Worker 快照 / 存档协议，风险与改动面都远超
 * 「踩踏反馈」本身。因此采用「限时消退的贴花」：环形池 + 随 tick 老化，
 * 淡出后槽位循环复用，视觉上「随时间恢复」，且完全不进存档。
 *
 * 确定性：池号由内部计数器递增，左右脚交替与位置偏移全部由计数决定，不用 Math.random。
 */

import { SNOW_LAYER } from '../core/tuning';

export interface TrackSlot {
  active: boolean;
  /** 已存活秒数 */
  age: number;
  x: number;
  y: number;
  z: number;
  /** 朝向（yaw，弧度）：决定脚印长轴方向 */
  yaw: number;
  /** 左右脚：0 左、1 右（由计数器交替） */
  side: 0 | 1;
}

export class SnowTrackPool {
  readonly slots: TrackSlot[];
  private cursor = 0;
  private seq = 0;

  constructor(
    readonly poolSize: number = SNOW_LAYER.trackPool,
    readonly life: number = SNOW_LAYER.trackLife,
  ) {
    this.slots = Array.from({ length: poolSize }, () => ({
      active: false,
      age: 0,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      side: 0 as const,
    }));
  }

  /**
   * 写入一枚脚印。池满时覆盖最旧（游标环形推进），保证热区不越界、不分配。
   * 返回写入的槽位下标（测试 / 渲染层用）。
   */
  add(x: number, y: number, z: number, yaw: number): number {
    const i = this.cursor;
    const s = this.slots[i];
    s.active = true;
    s.age = 0;
    s.x = x;
    s.y = y;
    s.z = z;
    s.yaw = yaw;
    s.side = (this.seq++ & 1) as 0 | 1;
    this.cursor = (this.cursor + 1) % this.poolSize;
    return i;
  }

  /** 推进老化；寿命到期即停用（alpha 归零，槽位可被下次 add 复用）。 */
  update(dt: number): void {
    for (const s of this.slots) {
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= this.life) s.active = false;
    }
  }

  /** 当前可见数量（调试 / 测试断言池容量上限） */
  get activeCount(): number {
    let n = 0;
    for (const s of this.slots) if (s.active) n++;
    return n;
  }

  /**
   * 该槽位当前不透明度（0~trackAlpha）。
   * 前 60% 寿命保持全透明，之后线性淡出——存在感稳定、消失不突兀。
   */
  alphaOf(i: number): number {
    const s = this.slots[i];
    if (!s.active) return 0;
    const fadeStart = this.life * 0.6;
    if (s.age <= fadeStart) return SNOW_LAYER.trackAlpha;
    return SNOW_LAYER.trackAlpha * Math.max(0, (this.life - s.age) / (this.life - fadeStart));
  }

  /** 左右脚侧向偏移（米）：让连续脚印呈行走步态而非重叠单线。 */
  sideOffset(side: 0 | 1): number {
    return side === 0 ? -SNOW_LAYER.trackWidth * 0.75 : SNOW_LAYER.trackWidth * 0.75;
  }
}
