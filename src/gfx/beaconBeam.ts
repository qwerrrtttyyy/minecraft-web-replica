import * as THREE from 'three';
import { sharedBoxGeometry } from '../entity/modelResources';
import { type BeaconInfo, type BeaconStore, beaconKey } from '../world/beacon';

/**
 * 信标光束渲染器：每枚激活信标一道竖直光柱（外层柔光 + 内层亮芯），
 * 从方块顶面延伸到头顶净空上限（`BeaconInfo.topY`，无遮挡即到建筑高度）。
 *
 * 口径：
 * - 纯几何 + 透明混合，不用后处理 / 泛光（vanilla-max 红线：画面恒直出）。
 * - 事件驱动：仓库 revision 变化时全量重建；静止时每帧只有整数比较与一次透明度写入。
 * - 未激活（金字塔不完整 / 头顶被遮）的信标不绘制光柱。
 */

export interface BeaconBeamRendererOptions {
  scene: THREE.Scene;
  store: BeaconStore;
}

const OUTER_SIZE = 0.92;
const INNER_SIZE = 0.46;

export class BeaconBeamRenderer {
  private readonly groups = new Map<string, THREE.Group>();
  private readonly outerMaterial = new THREE.MeshBasicMaterial({
    color: 0x8fd8ff,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
  });
  private readonly innerMaterial = new THREE.MeshBasicMaterial({
    color: 0xeafcff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  private readonly unit = sharedBoxGeometry(1, 1, 1);
  private elapsed = 0;
  private lastRevision = -1;

  constructor(private readonly opts: BeaconBeamRendererOptions) {
    this.sync();
  }

  /** 场景里当前的光柱数（测试 / 调试口径） */
  get count(): number {
    return this.groups.size;
  }

  update(dt: number): void {
    this.elapsed += dt;
    this.sync();
    // 呼吸式微闪：整组共享材质，一次写入影响所有光柱
    this.outerMaterial.opacity = 0.28 + 0.05 * Math.sin(this.elapsed * 1.4);
    this.innerMaterial.opacity = 0.52 + 0.06 * Math.sin(this.elapsed * 1.4 + 0.9);
  }

  private build(info: BeaconInfo): THREE.Group {
    const group = new THREE.Group();
    const bottom = info.y + 1;
    const top = info.topY;
    const height = Math.max(1, top - bottom + 1);
    // 单位盒以原点为中心：想让光柱占据 [bottom, bottom+height)，中心即 bottom + height/2
    const mid = bottom + height / 2;
    const outer = new THREE.Mesh(this.unit, this.outerMaterial);
    outer.scale.set(OUTER_SIZE, height, OUTER_SIZE);
    outer.position.set(info.x + 0.5, mid, info.z + 0.5);
    const inner = new THREE.Mesh(this.unit, this.innerMaterial);
    inner.scale.set(INNER_SIZE, height, INNER_SIZE);
    inner.position.copy(outer.position);
    group.add(outer, inner);
    return group;
  }

  private rebuild(): void {
    for (const g of this.groups.values()) this.opts.scene.remove(g);
    this.groups.clear();
    for (const info of this.opts.store.all()) {
      if (!info.active) continue;
      const key = beaconKey(info.x, info.y, info.z);
      const group = this.build(info);
      this.opts.scene.add(group);
      this.groups.set(key, group);
    }
  }

  /** 立即同步（放置 / 破坏信标后调用，不必等下一帧） */
  sync(): void {
    const rev = this.opts.store.revision;
    if (rev === this.lastRevision) return;
    this.lastRevision = rev;
    this.rebuild();
  }

  dispose(): void {
    for (const g of this.groups.values()) this.opts.scene.remove(g);
    this.groups.clear();
    this.outerMaterial.dispose();
    this.innerMaterial.dispose();
  }
}
