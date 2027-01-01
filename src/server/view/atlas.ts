import * as THREE from 'three';
import { TILE_UV_SIZE } from '../../gfx/atlas';
import type { BlockDefinition } from '../../world/blocks';

/**
 * 图集的结构端口：只暴露渲染 / 表现层真正会调用的成员。
 *
 * 为什么抽接口：真实 TextureAtlas 构造时就要 `document.createElement('canvas')`
 * 逐像素绘制，Node CLI（headless 服务端）没有 DOM，无法实例化。把消费方的类型从
 * 具体类放宽到本接口后，headless 侧注入 HeadlessAtlas 占位实现即可；浏览器路径
 * 仍传 TextureAtlas（CanvasTexture 是 Texture 的子类，天然满足本接口）。
 *
 * 成员按调用面收敛（player / droppedItem / projectile / falling / chunkManager），
 * 不收录只服务 canvas 的内部方法（icon / tileImageData 等）。
 */
export interface AtlasLike {
  /** three 材质贴图槽位；headless 用空 Texture 占位（不生成任何像素） */
  readonly texture: THREE.Texture;
  /** 单个 tile 的 UV 尺寸 [du, dv]；直接复用 atlas.ts 的同一常量，保证 shader uniform 口径一致 */
  readonly tileUvSize: readonly [number, number];
  /** tile 平均色（0..1 RGB）；headless 无像素可读，固定白色 */
  avgColor(name: string): [number, number, number];
  /** 单个方块的小几何体（手持 / 下落 / TNT 实体用） */
  makeBlockGeometry(def: BlockDefinition): THREE.BufferGeometry;
  /** 扁平物品几何（前后双面片） */
  makeItemGeometry(tile: string): THREE.BufferGeometry;
  /** tile 是否已注册；headless 没有 tile 表，一律 false */
  hasTile(name: string): boolean;
  /** tile 的 UV 矩形 [u0, v0, u1, v1]；headless 返回整图范围 */
  uv(name: string): [number, number, number, number];
}

/**
 * headless 占位图集：不画布、不像素、不建 scene，只满足 AtlasLike 的结构契约。
 *
 * 几何返回空 BufferGeometry（three 对象本身在 Node 可安全 new），调用方拿到后
 * 照常做 mesh / translate / dispose，行为链路与浏览器一致，只是没有顶点数据。
 */
export class HeadlessAtlas implements AtlasLike {
  readonly texture = new THREE.Texture();
  readonly tileUvSize = TILE_UV_SIZE;

  avgColor(): [number, number, number] {
    return [1, 1, 1];
  }

  makeBlockGeometry(): THREE.BufferGeometry {
    return new THREE.BufferGeometry();
  }

  makeItemGeometry(): THREE.BufferGeometry {
    return new THREE.BufferGeometry();
  }

  hasTile(): boolean {
    return false;
  }

  uv(): [number, number, number, number] {
    return [0, 0, 1, 1];
  }
}
