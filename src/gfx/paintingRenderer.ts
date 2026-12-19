import * as THREE from 'three';
import {
  PAINTING_FACE_NORMALS,
  PAINTING_PALETTE,
  PAINTING_SIZE,
  type Painting,
  type PaintingStore,
} from '../world/paintings';

/**
 * 挂墙画的渲染器。
 *
 * 性能口径（画是「一张贴图 + 一次 draw call」，不碰区块网格 / Worker / 共享图集）：
 * - **单 Mesh 合批**：所有画（含画框）合成一个 BufferGeometry，一次 draw call；
 * - **预分配缓冲**：顶点 / UV / 颜色 / 索引按最大容量一次分配，运行期只改内容、不重建几何；
 * - **事件驱动重建**：`PaintingStore.revision` 变化才重排顶点，`Painting.rev` 变化才重传对应 tile，
 *   静止时每帧开销只有一次整数比较；
 * - **光照节流**：顶点色每 0.5 秒（或结构变化时）刷新一次，画越多越省；
 * - **纹理按需上传**：动态图集 256×256，只有画作提交才整张置 `needsUpdate`。
 */

const SLOTS = 16;
/** 动态图集边长（像素）：16×16 个 16px 槽，槽 0 = 画框，槽 1..255 = 画 id */
const ATLAS_PX = SLOTS * PAINTING_SIZE;
/** 每幅画两个四边形：画框（贴墙）+ 画面（略靠外） */
const QUADS_PER_PAINTING = 2;
const VERTS_PER_QUAD = 4;
const INDICES_PER_QUAD = 6;
const MAX_QUADS = 255 * QUADS_PER_PAINTING;
/** 画框离墙距离 / 画面离墙距离（方块单位）：画面略靠外，避免与画框 z-fighting */
const FRAME_OFFSET = 0.02;
const ART_OFFSET = 0.035;
/** 画面比整格每边缩进 1 像素（画框正好占这一圈） */
const ART_INSET = 1 / PAINTING_SIZE;
/** 光照刷新间隔（秒） */
const LIGHT_INTERVAL = 0.5;

export interface PaintingLightSource {
  getSkyLight(x: number, y: number, z: number): number;
  getBlockLight(x: number, y: number, z: number): number;
}

export interface PaintingRendererOptions {
  scene: THREE.Scene;
  store: PaintingStore;
  world: PaintingLightSource;
  /** 当前日照强度 0~1（组装根从天空系统读取） */
  daylight: () => number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smoothstep = (e0: number, e1: number, v: number): number => {
  const t = clamp01((v - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export class PaintingRenderer {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 3);
  private readonly uvs = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 2);
  private readonly colors = new Float32Array(MAX_QUADS * VERTS_PER_QUAD * 3);
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  /** 复用的 16×16 ImageData：上传 tile 时不再逐次分配 */
  private readonly tileImage: ImageData;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  /** 已上传到动态图集的像素版本：id → rev */
  private readonly uploaded = new Map<number, number>();
  private lastRevision = -1;
  private lightAcc = LIGHT_INTERVAL;
  private lightDirty = true;
  private quadCount = 0;
  /** 当前参与渲染的画（按四边形顺序），光照刷新时直接复用 */
  private active: Painting[] = [];

  constructor(private readonly opts: PaintingRendererOptions) {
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
    this.tileImage = this.ctx.createImageData(PAINTING_SIZE, PAINTING_SIZE);
    this.paintFrameTile();

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;

    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      vertexColors: true,
      alphaTest: 0.5,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = true;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
    opts.scene.add(this.mesh);
    this.sync();
  }

  /** 槽 0：木画框（1 像素边框 + 中间透明，画面四边形从框里透出来） */
  private paintFrameTile(): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, PAINTING_SIZE, PAINTING_SIZE);
    for (let y = 0; y < PAINTING_SIZE; y++) {
      for (let x = 0; x < PAINTING_SIZE; x++) {
        const border = x === 0 || y === 0 || x === PAINTING_SIZE - 1 || y === PAINTING_SIZE - 1;
        if (!border) continue;
        const light = x === 0 || y === 0;
        const dark = x === PAINTING_SIZE - 1 || y === PAINTING_SIZE - 1;
        ctx.fillStyle = `#${(light ? 0x9a6f42 : dark ? 0x5a3d22 : 0x7a5433).toString(16).padStart(6, '0')}`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  /** 把一幅画的像素写进动态图集的对应槽；只有像素版本变了才写 */
  private uploadTile(p: Painting): void {
    if (this.uploaded.get(p.id) === p.rev) return;
    const data = this.tileImage.data;
    for (let i = 0; i < p.pixels.length; i++) {
      const hex = PAINTING_PALETTE[p.pixels[i]] ?? 0;
      const o = i * 4;
      data[o] = (hex >> 16) & 255;
      data[o + 1] = (hex >> 8) & 255;
      data[o + 2] = hex & 255;
      // 0 号位 = 透明：alphaTest 会把它镂空，露出后面的墙
      data[o + 3] = p.pixels[i] === 0 ? 0 : 255;
    }
    const col = p.id % SLOTS;
    const row = (p.id / SLOTS) | 0;
    this.ctx.putImageData(this.tileImage, col * PAINTING_SIZE, row * PAINTING_SIZE);
    this.uploaded.set(p.id, p.rev);
    this.texture.needsUpdate = true;
  }

  /** 槽位 → UV 矩形（CanvasTexture 默认 flipY：v 向上） */
  private slotUv(slot: number): [number, number, number, number] {
    const col = slot % SLOTS;
    const row = (slot / SLOTS) | 0;
    const u0 = col / SLOTS;
    const u1 = (col + 1) / SLOTS;
    const v1 = 1 - row / SLOTS;
    const v0 = 1 - (row + 1) / SLOTS;
    return [u0, v0, u1, v1];
  }

  /** 写一个四边形：中心 c、右向量 r、半宽 hs，UV 取自槽位 */
  private writeQuad(
    q: number,
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    rz: number,
    hs: number,
    uv: [number, number, number, number],
  ): void {
    const p = this.positions;
    const t = this.uvs;
    const v = q * VERTS_PER_QUAD;
    // 角点顺序：左下 → 右下 → 右上 → 左上（从正面看逆时针）
    const corners = [
      [-hs, -hs, uv[0], uv[1]],
      [hs, -hs, uv[2], uv[1]],
      [hs, hs, uv[2], uv[3]],
      [-hs, hs, uv[0], uv[3]],
    ];
    for (let k = 0; k < VERTS_PER_QUAD; k++) {
      const [sx, sy, u, w] = corners[k];
      const o = (v + k) * 3;
      p[o] = cx + rx * sx;
      p[o + 1] = cy + sy;
      p[o + 2] = cz + rz * sx;
      t[(v + k) * 2] = u;
      t[(v + k) * 2 + 1] = w;
    }
  }

  /** 结构变化（增删 / 摆放 / 像素）时重排全部顶点 */
  private rebuild(): void {
    const placed = this.opts.store.placed();
    this.active = placed;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const pl = p.place!;
      this.uploadTile(p);
      const n = PAINTING_FACE_NORMALS[pl.face];
      // 观察者看向 -n 时的右手方向：(-n) × up = (nz, 0, -nx)
      const rx = n[2];
      const rz = -n[0];
      const cx = pl.x + 0.5 + n[0] * (0.5 - FRAME_OFFSET);
      const cy = pl.y + 0.5;
      const cz = pl.z + 0.5 + n[2] * (0.5 - FRAME_OFFSET);
      this.writeQuad(i * QUADS_PER_PAINTING, cx, cy, cz, rx, rz, 0.5, this.slotUv(0));
      this.writeQuad(
        i * QUADS_PER_PAINTING + 1,
        pl.x + 0.5 + n[0] * (0.5 - ART_OFFSET),
        cy,
        pl.z + 0.5 + n[2] * (0.5 - ART_OFFSET),
        rx,
        rz,
        0.5 - ART_INSET,
        this.slotUv(p.id),
      );
      minX = Math.min(minX, pl.x);
      minY = Math.min(minY, pl.y);
      minZ = Math.min(minZ, pl.z);
      maxX = Math.max(maxX, pl.x + 1);
      maxY = Math.max(maxY, pl.y + 1);
      maxZ = Math.max(maxZ, pl.z + 1);
    }
    this.quadCount = placed.length * QUADS_PER_PAINTING;
    this.geometry.setDrawRange(0, this.quadCount * INDICES_PER_QUAD);
    if (placed.length > 0) {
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

  /** 只重算顶点色：光照（天空光 × 日照 / 方块光）与区块 shader 同一套公式 */
  private refreshLight(): void {
    const daylight = clamp01(this.opts.daylight());
    const world = this.opts.world;
    const c = this.colors;
    // 与 chunkManager.injectLight 的 skyTint / blockLit 口径保持一致
    const skyR = 0.56 + (1 - 0.56) * clamp01(daylight * 1.35);
    const skyG = 0.65 + (1 - 0.65) * clamp01(daylight * 1.35);
    const skyB = 0.94 + (1 - 0.94) * clamp01(daylight * 1.35);
    for (let i = 0; i < this.active.length; i++) {
      const pl = this.active[i].place!;
      const sky = (world.getSkyLight(pl.x, pl.y, pl.z) / 15) * daylight;
      const block = world.getBlockLight(pl.x, pl.y, pl.z) / 15;
      const lit = Math.max(sky, block);
      const blockLit = smoothstep(0, 0.08, block - sky);
      const b = 0.07 + 0.93 * lit;
      const r = b * (skyR + (1 - skyR) * blockLit);
      const g = b * (skyG + (1 - skyG) * blockLit);
      const bl = b * (skyB + (1 - skyB) * blockLit);
      for (let q = 0; q < QUADS_PER_PAINTING; q++) {
        const v = (i * QUADS_PER_PAINTING + q) * VERTS_PER_QUAD;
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

  /** 立即同步到当前仓库状态（载入存档 / 提交画作后调用，不必等下一帧） */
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
