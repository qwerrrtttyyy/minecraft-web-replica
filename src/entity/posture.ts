import type * as THREE from 'three';

/**
 * 姿态状态机（P4-B）：把「受击 = 整体缩放 1.14」的单一表现拆成分状态的程序化姿态。
 *
 * 约束：
 * - 状态只由实体层既有信号驱动（移动 / 攻击计时 / 受击计时 / 在岗），时间一律 dt 积分，
 *   不引入新的随机源（全文件无 Math.random）。
 * - 模型层以「叠加层」接入：先跑既有腿摆动画，再按姿态叠加 limb 变换；
 *   未接入姿态的 builder 完全不受影响（回落到原有腿摆）。
 */

export type PostureState = 'idle' | 'move' | 'attack' | 'hurt' | 'work';

/** 一次姿态采样：当前状态 + 已进入该状态的秒数（dt 积分） */
export interface PostureSample {
  readonly state: PostureState;
  readonly t: number;
}

/** 驱动信号：全部来自实体层既有计时与标记，状态机本身不持有事件监听 */
export interface PostureSignals {
  /** 正在移动（沿用既有 animating 口径） */
  readonly moving: boolean;
  /** 攻击姿态剩余秒数（前摇 + 挥击窗口） */
  readonly attack: number;
  /** 受击姿态剩余秒数（复用既有 hurtFlash 计时） */
  readonly hurt: number;
  /** 在岗（村民工作站判定） */
  readonly working: boolean;
}

/** 姿态时长：纯表现层参数，不参与冷却 / 伤害等机制数值 */
export const POSTURE_SECONDS = {
  /** 攻击姿态总时长：前摇 40%，挥击 25%，回位 35% */
  attack: 0.5,
  hurt: 0.35,
} as const;

/**
 * 确定性状态机：同一信号序列得到同一状态序列。
 * 优先级固定（受击 > 攻击 > 在岗 > 移动 > 待机），不设迟滞阈值——迟滞会引入隐藏状态，
 * 让「为什么不动」变得不可证伪。
 */
export class PostureMachine {
  private state: PostureState = 'idle';
  private elapsed = 0;

  reset(): void {
    this.state = 'idle';
    this.elapsed = 0;
  }

  update(dt: number, sig: PostureSignals): PostureSample {
    const next = pickPosture(sig);
    if (next === this.state) {
      this.elapsed += dt;
    } else {
      this.state = next;
      this.elapsed = 0;
    }
    return { state: this.state, t: this.elapsed };
  }
}

function pickPosture(sig: PostureSignals): PostureState {
  if (sig.hurt > 0) return 'hurt';
  if (sig.attack > 0) return 'attack';
  if (sig.working) return 'work';
  if (sig.moving) return 'move';
  return 'idle';
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** 平滑阶梯，保证包络端点处速度连续（视觉上不抽帧） */
const smooth = (u: number): number => u * u * (3 - 2 * u);

/**
 * 攻击包络：-1（前摇抬臂）→ +1（劈下）→ 0（回位）。
 * 首尾都是 0，切入 / 切出攻击姿态时与相邻姿态连续，不产生跳变。
 */
export function attackRaise(t: number): number {
  const u = clamp01(t / POSTURE_SECONDS.attack);
  // `|| 0` 归一化 -0：包络起点必须是精确的 +0（Object.is 口径）
  if (u < 0.4) return -smooth(u / 0.4) || 0;
  if (u < 0.65) return -1 + 2 * smooth((u - 0.4) / 0.25);
  return 1 - smooth((u - 0.65) / 0.35);
}

/** 受击权重：入场即峰值 1，线性衰减到 0；离场连续 */
export function hurtWeight(t: number): number {
  return 1 - clamp01(t / POSTURE_SECONDS.hurt);
}

/** 在岗权重：0.12s 淡入；离岗由状态切回自然归零 */
export function workWeight(t: number): number {
  return clamp01(t / 0.12);
}

/**
 * 姿态叠加骨架：只暴露 builder 已有的盒装部件，不新增任何几何。
 * 缺省字段即表示「该部位不参与此姿态」。
 */
export interface PostureRig {
  legs?: THREE.Object3D[];
  arms?: THREE.Object3D[];
  /** 每只手臂的静置 rotation.x（缺省 0）；攻击 / 在岗以此为基准 */
  armRestX?: number[];
  head?: THREE.Object3D;
  body?: THREE.Object3D;
  wings?: THREE.Object3D[];
  /** 受击时额外抖动的部件（尾 / 触须 / 钳 / 鳍），按索引交替方向 */
  extras?: THREE.Object3D[];
  /** 四足腿序的摆动符号（缺省 [1,-1,-1,1]，与既有 builder 的腿序一致） */
  legSigns?: number[];
}

const DEFAULT_LEG_SIGNS = [1, -1, -1, 1];

/**
 * 把姿态叠加到既有动画之上（调用时机：builder 写完本轮腿摆之后）。
 *
 * idle / move 不做任何叠加——腿摆由既有 animate 负责，避免两套步态互相打架；
 * attack / hurt / work 才会改写 limb 变换。所有写入都是「绝对赋值或在本帧既有值上加减」，
 * 下一帧既有 animate 会重置基准，叠加不会跨帧残留。
 */
export function applyPostureLayer(pose: PostureSample | undefined, rig: PostureRig): void {
  if (!pose) return;
  switch (pose.state) {
    case 'attack': {
      const a = attackRaise(pose.t);
      const raise = Math.max(0, -a);
      const strike = Math.max(0, a);
      if (rig.arms) {
        rig.arms.forEach((arm, i) => {
          const rest = rig.armRestX?.[i] ?? 0;
          arm.rotation.x = rest - raise * 1.1 + strike * 0.7;
        });
      }
      if (rig.body) rig.body.rotation.x += 0.16 * strike - 0.1 * raise;
      if (rig.head) rig.head.rotation.x += 0.1 * strike;
      break;
    }
    case 'hurt': {
      const h = hurtWeight(pose.t);
      if (rig.body) rig.body.rotation.x -= 0.22 * h;
      if (rig.head) rig.head.rotation.x -= 0.3 * h;
      if (rig.legs) {
        const signs = rig.legSigns ?? DEFAULT_LEG_SIGNS;
        rig.legs.forEach((leg, i) => {
          leg.rotation.x += (signs[i % signs.length] ?? 1) * 0.26 * h;
        });
      }
      if (rig.arms) {
        rig.arms.forEach((arm, i) => {
          arm.rotation.x -= (i % 2 === 0 ? 0.9 : -0.9) * h;
        });
      }
      if (rig.wings) {
        rig.wings.forEach((wing, i) => {
          wing.rotation.z += (i % 2 === 0 ? 1 : -1) * 0.35 * h;
        });
      }
      if (rig.extras) {
        rig.extras.forEach((part, i) => {
          part.rotation.x += (i % 2 === 0 ? 1 : -1) * 0.18 * h;
        });
      }
      break;
    }
    case 'work': {
      const w = workWeight(pose.t);
      const s = Math.sin(pose.t * 7);
      if (rig.arms) {
        rig.arms.forEach((arm, i) => {
          const rest = rig.armRestX?.[i] ?? 0;
          const up = Math.max(0, i % 2 === 0 ? s : -s);
          arm.rotation.x = rest - up * 0.8 * w;
        });
      }
      if (rig.body) rig.body.rotation.x += Math.abs(s) * 0.05 * w;
      break;
    }
    default:
      break;
  }
}
