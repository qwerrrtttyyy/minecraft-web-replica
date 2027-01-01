/**
 * 粒子池的结构端口：只暴露表现层真正会调用的成员。
 *
 * 为什么抽接口：真实 Particles 持有 THREE.Points 并向 scene 挂载，headless 侧
 * 没有渲染场景；把消费方类型从具体类放宽到本接口后，headless 注入 NullParticles
 * 即可。浏览器路径仍传 Particles，burst 随机与生命周期逻辑原样保留。
 *
 * 成员按调用面收敛（player / entity / droppedItem / projectile / fire 的爆发与
 * 每帧推进），`enabled` 是设置页开关的读写点，一并收入。
 */
export interface ParticlesLike {
  /** 设置页「粒子效果」开关：false 时不再产生新粒子 */
  enabled: boolean;
  /**
   * 发射一簇粒子。life 为可选的单粒子寿命（秒）；缺省沿用引擎既有的 0.45~0.95s。
   * color 为 0..1 RGB。
   */
  burst(
    x: number,
    y: number,
    z: number,
    color: [number, number, number],
    n: number,
    spread: number,
    speed: number,
    life?: number,
  ): void;
  /** 每帧推进存活粒子的运动与衰减 */
  update(dt: number): void;
}

/** headless 空粒子池：不建 Points、不随机、不累积状态，全部 no-op */
export class NullParticles implements ParticlesLike {
  enabled = true;

  burst(): void {}

  update(): void {}
}
