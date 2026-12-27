/**
 * 深岩之脉 P8：纯逻辑 → 粒子池的桥接（唯一碰 three / Particles 的一层）。
 *
 * `moteEmissionInto` 只决定"发不发、发几簇、什么参数"；本模块把结果交给
 * 既有 `Particles.ambientMotes`，位置 jitter / 视觉随机仍由粒子池负责。
 * 帧层持有一个 `DeepstoneMoteBuffer` + `MoteEmission` 复用对象，逐帧零分配。
 */

import type { DeepstoneSense } from '../world/deepstoneSense';
import {
  type DeepstoneMoteBuffer,
  moteEmissionInto,
  type MoteEmission,
} from '../world/deepstoneMotes';
import type { Particles } from './particles';

/** 把一帧发射决策落成粒子池调用；返回发射簇数（供调试 / 实验计数） */
export function emitDeepstoneMotes(
  buf: DeepstoneMoteBuffer,
  out: MoteEmission,
  sense: DeepstoneSense,
  seed: number,
  x: number,
  y: number,
  z: number,
  dt: number,
  particles: Particles,
): number {
  moteEmissionInto(buf, out, sense, seed, x, y, z, dt);
  if (!out.emit) return 0;
  const { def, x: px, y: py, z: pz, colorTuple, bursts } = out;
  for (let i = 0; i < bursts; i++) {
    particles.ambientMotes(px, py, pz, colorTuple, def.count, def.spread, def.driftY, def.life);
  }
  return bursts;
}
