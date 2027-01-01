import * as THREE from 'three';
import { itemDef } from '../player/survival';
import type { BlockRegistry } from '../world/blocks';
import { ITEM_FRAME_NORMALS, type ItemFrameStore, parseFrameItem } from '../world/itemFrames';
import type { TextureAtlas } from './atlas';

/**
 * 展示框渲染器：所有框（背板 + 框内物品）合成**一个 Mesh、一次 draw call**。
 *
 * 与画作渲染器同构的事件驱动口径：
 * - 结构缓冲按最大容量一次预分配，运行期只改内容；
 * - `ItemFrameStore.revision` 变化才重排顶点，物品换图才重绘对应图集槽；
 * - 光照（天空光 × 日照 / 方块光）每 0.5s 刷一次顶点色，与区块 shader 同一套公式。
 *
 * 动态图集：32×32 px 槽，槽 0 = 框背板纹理（皮革包边），槽 1..31 = 框内物品图标。
 * 图标直接用 `TextureAtlas.itemIcon / icon` 的 16×16 画布缩放落槽，不再维护第二套像素。
 */

/** 每边槽位数（32 × 16px = 512px 见方） */
const SLOTS = 32;
const ATLAS_PX = SLOTS * 16;
/** 最多同时渲染的展示框数（容量与画一致；超出部分只渲染背板） */
export const MAX_ITEM_FRAMES = 255;
const MAX_QUADS = MAX_ITEM_FRAMES * 2;
const VERTS_PER_QUAD = 4;
const INDICES_PER_QUAD = 6;
/** 背板离墙距离 / 物品离墙距离（避免 z-fighting） */
const PLATE_OFFSET = 0.02;
const ITEM_OFFSET = 0.05;
/** 物品半宽（相对整格）：比背板小一圈，露出皮革边框 */
const ITEM_HALF = 0.34;
const LIGHT_INTERVAL = 0.5;

export interface ItemFrameLightSource {
  getSkyLight(x: number, y: number, z: number): number;
  getBlockLight(x: number, y: number, z: number): number;
}

export interface ItemFrameRendererOptions {
  scene: THREE.Scene;
  store: ItemFrameStore;
  world: ItemFrameLightSource;
  registry: BlockRegistry;
  atlas: TextureAtlas;
  /** 当前日照强度 0~1 */
  daylight: () => number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

interface ItemSlot {
  /** 框内存储键（`b:12` / `i:apple`） */
  key: string;
  tile: string;
}

export class ItemFrameRenderer {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 3);
  private readonly uvs = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 2);
  private readonly colors = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 3);
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  /** 槽位占用：槽号 → 物品键；槽 0 恒为背板纹理 */
  private readonly slots = new Map<number, ItemSlot>();
  private lastRevision = -1;
  private lightAcc = LIGHT_INTERVAL;
  private lightDirty = true;
  private quadCount = 0;
  /** 当前参与渲染的框（按四边形顺序），光照刷新时直接复用 */
  private active: {
    key: string;
    at: { x: number; y: number; z: number; face: number };
    /** 该框第一个四边形在顶点缓冲里的序号 */
    quadStart: number;
    quads: number;
  }[] = [];

  constructor(private readonly opts: ItemFrameRendererOptions) {
    const index = new Uint16Array(MAX_QUADS * INDICES_PER_QUAD);
    for (let q = 0; q < MAX_QUADS; q++) {
      const v = q * VERTS_PER_QUAD;
      index.set([v, v + 1, v + 2, v, v + 2, v + 3], q * INDICES_PER_QUAD);
    }
    this.posAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('color', this.colorAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setDrawRange(0, 0);
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);

    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_PX;
    this.canvas.height = ATLAS_PX;
    this.ctx = this.canvas.getContext('2d')!;
    this.paintPlateTile();

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;

    this.material = new THREE.MeshBasicMaterial({ map: this.texture, vertexColors: true });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    opts.scene.add(this.mesh);
    this.sync();
  }

  /** 槽 0：框背板（皮革包边 + 中间深色底，物品从底上透出来） */
  private paintPlateTile(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, 16, 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const edge = x === 0 || y === 0 || x === 15 || y === 15;
        let hex = 0x6b4a2b;
        if (!edge) hex = 0x3a2c1c;
        else if (x === 0 || y === 0) hex = 0x8a5f38;
        else if (x === 15 || y === 15) hex = 0x4a321c;
        ctx.fillStyle = `#${hex.toString(16).padStart(6, '0')}`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
    // 四角铆钉：背板的固定点提示
    ctx.fillStyle = '#c9b48a';
    for (const [x, y] of [
      [1, 1],
      [14, 1],
      [1, 14],
      [14, 14],
    ]) {
      ctx.fillRect(x, y, 1, 1);
    }
  }

  /** 把框内物品键解析成图集 tile；无法解析（坏档条目 / 未注册方块）返回 null */
  private tileOf(itemKey: string): { key: string; tile: string } | null {
    const item = parseFrameItem(itemKey);
    if (!item) return null;
    if (item.kind === 'block') {
      const def = this.opts.registry.get(item.id as number);
      if (!def || def.name === 'air') return null;
      return { key: itemKey, tile: def.tiles.side };
    }
    const def = itemDef(item.id as string);
    return def ? { key: itemKey, tile: def.tile } : null;
  }

  /** 分配 / 复用槽位；返回槽号，槽位用尽返回 null（该框只渲染背板） */
  private slotFor(entry: ItemSlot): number | null {
    for (const [slot, s] of this.slots) {
      if (slot !== 0 && s.key === entry.key) return slot;
    }
    for (let slot = 1; slot < SLOTS; slot++) {
      if (!this.slots.has(slot)) {
        this.slots.set(slot, entry);
        this.drawSlot(slot, entry.tile);
        return slot;
      }
    }
    return null;
  }

  /** 把某个 tile 的 16×16 图标画进槽位 */
  private drawSlot(slot: number, tile: string): void {
    const col = slot % 16;
    const row = (slot / 16) | 0;
    const canvas = this.opts.atlas.itemIcon(tile, 16);
    this.ctx.clearRect(col * 16, row * 16, 16, 16);
    this.ctx.drawImage(canvas, col * 16, row * 16);
    this.texture.needsUpdate = true;
  }

  /**
   * 槽位 → UV 矩形。图集边长 ATLAS_PX（512px = 32 个 16px 槽位见方），
   * 32 个槽按 16 列 × 2 行排布；CanvasTexture 默认 flipY，v 向上。
   */
  private slotUv(slot: number): [number, number, number, number] {
    const COLS = 16;
    const tilesPerRow = ATLAS_PX / 16;
    const col = slot % COLS;
    const row = (slot / COLS) | 0;
    const u0 = col / tilesPerRow;
    const u1 = (col + 1) / tilesPerRow;
    const v1 = 1 - row / tilesPerRow;
    const v0 = 1 - (row + 1) / tilesPerRow;
    return [u0, v0, u1, v1];
  }

  /**
   * 写一个四边形：中心 c、面内右向量 r、旋转角 rot（弧度）、半宽 hs。
   * 旋转按「绕框面法线」在面内进行：局部 u/v 轴分别取 r、up 旋转后的方向。
   */
  private writeQuad(
    q: number,
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    rz: number,
    rot: number,
    hs: number,
    uv: [number, number, number, number],
  ): void {
    const p = this.positions;
    const t = this.uvs;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    // 局部轴：u = r*cos + up*sin，v = -r*sin + up*cos（up = (0,1,0)）
    const ux = rx * cos;
    const uy = sin;
    const uz = rz * cos;
    const vx = -rx * sin;
    const vy = cos;
    const vz = -rz * sin;
    const corners = [
      [-hs, -hs, uv[0], uv[1]],
      [hs, -hs, uv[2], uv[1]],
      [hs, hs, uv[2], uv[3]],
      [-hs, hs, uv[0], uv[3]],
    ];
    for (let k = 0; k < VERTS_PER_QUAD; k++) {
      const [sx, sy, u, w] = corners[k];
      const o = (q * VERTS_PER_QUAD + k) * 3;
      p[o] = cx + ux * sx * hs + vx * sy * hs;
      p[o + 1] = cy + uy * sx * hs + vy * sy * hs;
      p[o + 2] = cz + uz * sx * hs + vz * sy * hs;
      t[(q * VERTS_PER_QUAD + k) * 2] = u;
      t[(q * VERTS_PER_QUAD + k) * 2 + 1] = w;
    }
  }

  /** 结构变化（增删 / 换物 / 旋转）时重排全部顶点 */
  private rebuild(): void {
    // 槽位回收：先清空物品槽（槽 0 保留背板纹理），再按当前仓库重新占用
    for (const slot of [...this.slots.keys()]) {
      if (slot !== 0) this.slots.delete(slot);
    }
    const frames = this.opts.store.all();
    this.active = [];
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let q = 0;
    for (const f of frames) {
      const n = ITEM_FRAME_NORMALS[f.at.face];
      // 观察者看向 -n 时的右手方向：(-n) × up = (nz, 0, -nx)
      const rx = n[2];
      const rz = -n[0];
      this.writeQuad(
        q++,
        f.at.x + 0.5 + n[0] * (0.5 - PLATE_OFFSET),
        f.at.y + 0.5,
        f.at.z + 0.5 + n[2] * (0.5 - PLATE_OFFSET),
        rx,
        rz,
        0,
        0.5,
        this.slotUv(0),
      );
      let quads = 1;
      if (f.item !== null) {
        const entry = this.tileOf(f.item);
        const slot = entry ? this.slotFor(entry) : null;
        if (slot !== null) {
          this.writeQuad(
            q++,
            f.at.x + 0.5 + n[0] * (0.5 - ITEM_OFFSET),
            f.at.y + 0.5,
            f.at.z + 0.5 + n[2] * (0.5 - ITEM_OFFSET),
            rx,
            rz,
            (f.rot * Math.PI) / 4,
            ITEM_HALF,
            this.slotUv(slot),
          );
          quads = 2;
        }
      }
      this.active.push({
        key: f.key,
        at: { x: f.at.x, y: f.at.y, z: f.at.z, face: f.at.face },
        quadStart: q - quads,
        quads,
      });
      minX = Math.min(minX, f.at.x);
      minY = Math.min(minY, f.at.y);
      minZ = Math.min(minZ, f.at.z);
      maxX = Math.max(maxX, f.at.x + 1);
      maxY = Math.max(maxY, f.at.y + 1);
      maxZ = Math.max(maxZ, f.at.z + 1);
    }
    this.quadCount = q;
    this.geometry.setDrawRange(0, this.quadCount * INDICES_PER_QUAD);
    if (frames.length > 0) {
      this.posAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
      const sphere = this.geometry.boundingSphere!;
      sphere.center.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
      sphere.radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2;
      this.mesh.visible = true;
    } else {
      this.mesh.visible = false;
    }
    this.lightDirty = true;
  }

  /** 只重算顶点色：与 chunkManager.injectLight 的 skyTint / blockLit 口径一致 */
  private refreshLight(): void {
    const daylight = clamp01(this.opts.daylight());
    const world = this.opts.world;
    const c = this.colors;
    const skyR = 0.56 + (1 - 0.56) * clamp01(daylight * 1.35);
    const skyG = 0.65 + (1 - 0.65) * clamp01(daylight * 1.35);
    const skyB = 0.94 + (1 - 0.94) * clamp01(daylight * 1.35);
    for (let i = 0; i < this.active.length; i++) {
      const a = this.active[i].at;
      const sky = (world.getSkyLight(a.x, a.y, a.z) / 15) * daylight;
      const block = world.getBlockLight(a.x, a.y, a.z) / 15;
      const lit = Math.max(sky, block);
      const blockLit = smoothstep(0, 0.08, block - sky);
      const b = 0.07 + 0.93 * lit;
      const r = b * (skyR + (1 - skyR) * blockLit);
      const g = b * (skyG + (1 - skyG) * blockLit);
      const bl = b * (skyB + (1 - skyB) * blockLit);
      for (let q = 0; q < this.active[i].quads; q++) {
        const v = (this.active[i].quadStart + q) * VERTS_PER_QUAD;
        for (let k = 0; k < VERTS_PER_QUAD; k++) {
          const o = (v + k) * 3;
          c[o] = r;
          c[o + 1] = g;
          c[o + 2] = bl;
        }
      }
    }
    if (this.active.length > 0) this.colorAttr.needsUpdate = true;
    this.lightDirty = false;
  }

  /** 立即同步到当前仓库状态（载入存档 / 放入物品后调用，不必等下一帧） */
  sync(): void {
    const rev = this.opts.store.revision;
    if (rev === this.lastRevision) return;
    this.lastRevision = rev;
    this.rebuild();
    if (this.quadCount > 0) this.refreshLight();
  }

  /** 每帧调用：没有变化时只有一次整数比较 */
  update(dt: number): void {
    this.sync();
    if (this.quadCount === 0) return;
    this.lightAcc += dt;
    if (this.lightDirty || this.lightAcc >= LIGHT_INTERVAL) {
      this.lightAcc = 0;
      this.refreshLight();
    }
  }

  dispose(): void {
    this.opts.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
