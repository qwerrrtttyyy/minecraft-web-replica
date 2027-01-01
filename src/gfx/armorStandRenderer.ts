import * as THREE from 'three';
import { sharedBoxGeometry, sharedLambert } from '../entity/modelResources';
import { itemDef } from '../player/survival';
import { type ArmorStandStore, parseArmorStandItem } from '../world/armorStands';
import type { BlockRegistry } from '../world/blocks';
import type { TextureAtlas } from './atlas';

/**
 * 盔甲架渲染器：每个架子一个 Group（底座 / 双腿 / 躯干 / 双臂 / 头 + 右手持物片）。
 *
 * 口径与实体模型一致（`entity/modelResources` 的共享几何 / Lambert 材质，场景灯光自然着色），
 * 不额外烘焙顶点光。结构变化（增删 / 换物 / 转向）时按 `revision` 全量重建——
 * 盔甲架是低频装饰物，数量级在几十以内，重建成本可忽略；静止时每帧只有一次整数比较。
 */

/** 各部件尺寸（局部坐标，单位格） */
const PARTS = {
  base: { w: 0.5, h: 0.08, d: 0.5, x: 0, y: 0.04, z: 0, color: 0x8d8d8d },
  legL: { w: 0.13, h: 0.6, d: 0.13, x: -0.12, y: 0.38, z: 0, color: 0xb08a56 },
  legR: { w: 0.13, h: 0.6, d: 0.13, x: 0.12, y: 0.38, z: 0, color: 0xb08a56 },
  torso: { w: 0.46, h: 0.5, d: 0.24, x: 0, y: 0.93, z: 0, color: 0xc9a26a },
  armL: { w: 0.1, h: 0.5, d: 0.1, x: -0.29, y: 1.0, z: 0, color: 0xc9a26a, tilt: 0.12 },
  armR: { w: 0.1, h: 0.5, d: 0.1, x: 0.29, y: 1.0, z: 0, color: 0xc9a26a, tilt: -0.12 },
  head: { w: 0.26, h: 0.26, d: 0.26, x: 0, y: 1.31, z: 0, color: 0xd8b078 },
} as const;

/** 持物片尺寸与悬挂点（右手前方） */
const ITEM_QUAD = 0.4;
const ITEM_POS: readonly [number, number, number] = [0.29, 0.95, 0.2];

interface PartSpec {
  w: number;
  h: number;
  d: number;
  x: number;
  y: number;
  z: number;
  color: number;
  tilt?: number;
}

export interface ArmorStandRendererOptions {
  scene: THREE.Scene;
  store: ArmorStandStore;
  registry: BlockRegistry;
  atlas: TextureAtlas;
}

export class ArmorStandRenderer {
  private readonly groups = new Map<string, THREE.Group>();
  /** 持物贴图 / 材质按 tile 复用，避免逐架重复创建 */
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly materials = new Map<string, THREE.MeshBasicMaterial>();
  private lastRevision = -1;

  constructor(private readonly opts: ArmorStandRendererOptions) {
    this.sync();
  }

  /** 框内物品键 → tile；无法解析返回 null（坏档条目只渲染架子本身） */
  private tileOf(itemKey: string): string | null {
    const item = parseArmorStandItem(itemKey);
    if (!item) return null;
    if (item.kind === 'block') {
      const def = this.opts.registry.get(item.id as number);
      return def && def.name !== 'air' ? def.tiles.side : null;
    }
    const def = itemDef(item.id as string);
    return def ? def.tile : null;
  }

  private textureFor(tile: string): { map: THREE.Texture; mat: THREE.MeshBasicMaterial } {
    let map = this.textures.get(tile);
    if (!map) {
      const canvas = this.opts.atlas.itemIcon(tile, 32);
      map = new THREE.CanvasTexture(canvas);
      map.magFilter = THREE.NearestFilter;
      map.minFilter = THREE.NearestFilter;
      map.colorSpace = THREE.SRGBColorSpace;
      this.textures.set(tile, map);
    }
    let mat = this.materials.get(tile);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ map, alphaTest: 0.5, side: THREE.DoubleSide });
      this.materials.set(tile, mat);
    }
    return { map, mat };
  }

  private buildStand(item: { yaw: number; item: string | null }): THREE.Group {
    const group = new THREE.Group();
    for (const part of Object.values(PARTS) as PartSpec[]) {
      const mesh = new THREE.Mesh(sharedBoxGeometry(part.w, part.h, part.d), sharedLambert(part.color));
      mesh.position.set(part.x, part.y, part.z);
      if (part.tilt) mesh.rotation.z = part.tilt;
      group.add(mesh);
    }
    if (item.item !== null) {
      const tile = this.tileOf(item.item);
      if (tile) {
        const { mat } = this.textureFor(tile);
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(ITEM_QUAD, ITEM_QUAD), mat);
        quad.position.set(...ITEM_POS);
        group.add(quad);
      }
    }
    group.rotation.y = (-item.yaw * Math.PI) / 4;
    return group;
  }

  /** 结构变化时全量重建（架子数量少，差分维护不划算） */
  private rebuild(): void {
    for (const g of this.groups.values()) this.opts.scene.remove(g);
    this.groups.clear();
    for (const s of this.opts.store.all()) {
      const group = this.buildStand(s);
      group.position.set(s.at.x + 0.5, s.at.y, s.at.z + 0.5);
      this.opts.scene.add(group);
      this.groups.set(s.key, group);
    }
  }

  /** 当前场景里的架子数（测试 / 调试口径，避免脚本去摸私有 groups） */
  get count(): number {
    return this.groups.size;
  }

  /** 立即同步（载入存档 / 交互后调用，不必等下一帧） */
  sync(): void {
    const rev = this.opts.store.revision;
    if (rev === this.lastRevision) return;
    this.lastRevision = rev;
    this.rebuild();
  }

  /** 每帧调用：没有变化时只有一次整数比较 */
  update(_dt: number): void {
    this.sync();
  }

  dispose(): void {
    for (const g of this.groups.values()) this.opts.scene.remove(g);
    this.groups.clear();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
  }
}
