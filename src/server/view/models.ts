import * as THREE from 'three';
import type { MobModel } from '../../entity/models';
import type { PlayerModelLike } from '../../player/player';

/**
 * headless 占位模型工厂：几何 / 姿态全部 no-op。
 *
 * 为什么不是「不建模型」：Entity 的推进链路（位置同步、受击缩放、篮球自旋、村民在岗
 * 动画）都会读写 `model.group` 与 `animate()`。用真实 THREE.Group 占位可以让逻辑代码
 * 零改动地跑在 Node 里——three 的场景图对象不依赖 DOM / WebGL，只有渲染器才需要 GPU。
 */
export function createNullMobModel(): MobModel {
  const group = new THREE.Group();
  return {
    group,
    animate(): void {},
    setWorking(): void {},
  };
}

/** headless 占位玩家模型：第三人称摆动全部 no-op（第一人称不可见，逻辑无感） */
export function createNullPlayerModel(): PlayerModelLike {
  const group = new THREE.Group();
  return {
    group,
    update(): void {},
  };
}
