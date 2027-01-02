/**
 * P5-13 踩踏留痕 · 渲染层：环形池贴花，单次 draw call。
 *
 * 纯表现层：不进存档、不改 Chunk 主存储；数据来自 snowTrackState 的纯逻辑池。
 * 每个槽位是一枚脚印 quad（位置 / UV / 不透明度烘焙进 BufferAttribute），
 * 淡出只更新 alpha 数组，热路径零分配、无逐帧几何重建。
 */

import * as THREE from 'three';
import { SNOW_LAYER } from '../core/tuning';
import { getMaterialFactories } from './materialBackend';
import { SnowTrackPool } from './snowTrackState';

const TEX = 64;

/** 程序化脚印纹理：鞋底前掌 + 后跟两块，带轻微横向防滑纹（零外部资源） */
function buildFootprintTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = TEX;
  canvas.height = TEX;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, TEX, TEX);
    ctx.fillStyle = 'rgba(226, 233, 246, 0.92)';
    // 前掌（上）：圆角矩形
    roundRect(ctx, TEX * 0.22, TEX * 0.08, TEX * 0.56, TEX * 0.4, TEX * 0.16);
    // 后跟（下）：略窄
    roundRect(ctx, TEX * 0.28, TEX * 0.58, TEX * 0.44, TEX * 0.3, TEX * 0.14);
    // 防滑纹：低对比度暗线，避免纯白块感
    ctx.fillStyle = 'rgba(180, 192, 214, 0.35)';
    for (let i = 1; i <= 3; i++) {
      const y = TEX * (0.12 + i * 0.09);
      ctx.fillRect(TEX * 0.26, y, TEX * 0.48, TEX * 0.025);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fill();
}

export class SnowTracks {
  readonly pool = new SnowTrackPool();
  private readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly material: THREE.Material;

  constructor(scene: THREE.Scene) {
    const n = this.pool.poolSize;
    const positions = new Float32Array(n * 4 * 3);
    const uvs = new Float32Array(n * 4 * 2);
    const alphas = new Float32Array(n * 4);
    const indices = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) {
      const v = i * 4;
      // UV 固定为整张脚印纹理四角
      uvs.set([0, 0, 1, 0, 0, 1, 1, 1], v * 2);
      const q = i * 6;
      indices[q] = v;
      indices[q + 1] = v + 1;
      indices[q + 2] = v + 2;
      indices[q + 3] = v + 2;
      indices[q + 4] = v + 1;
      indices[q + 5] = v + 3;
    }
    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.alphaAttr = new THREE.BufferAttribute(alphas, 1);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setAttribute('aAlpha', this.alphaAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    // 占位包围球：顶点由 CPU 每槽写入，关闭剔除避免整批被误剔
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);

    const map = buildFootprintTexture();
    // 实验轨道（WEBGPU=1）：注册处提供 TSL 节点材质等价切片；默认轨道恒为原 GLSL ShaderMaterial
    const nodeMaterial = getMaterialFactories()?.createSnowTrackMaterial(map) as THREE.Material | undefined;
    this.material =
      nodeMaterial ??
      new THREE.ShaderMaterial({
        uniforms: { map: { value: map } },
        vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
        fragmentShader: /* glsl */ `
        uniform sampler2D map;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(map, vUv);
          float a = tex.a * vAlpha;
          if (a < 0.003) discard;
          gl_FragColor = vec4(tex.rgb, a);
        }
      `,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  /** 写入一枚脚印：世界坐标 + 朝向 + 雪面层级高度（贴花落在薄壳顶面）。 */
  add(x: number, surfaceY: number, z: number, yaw: number): void {
    const i = this.pool.add(x, surfaceY + 0.004, z, yaw);
    this.writeQuad(i);
    this.alphaAttr.array[i * 4] = this.pool.alphaOf(i);
    this.alphaAttr.array[i * 4 + 1] = this.pool.alphaOf(i);
    this.alphaAttr.array[i * 4 + 2] = this.pool.alphaOf(i);
    this.alphaAttr.array[i * 4 + 3] = this.pool.alphaOf(i);
    this.alphaAttr.needsUpdate = true;
  }

  /** 推进老化并刷新全部可见槽位的不透明度（单次数组遍历，无分配）。 */
  update(dt: number): void {
    this.pool.update(dt);
    let dirty = false;
    for (let i = 0; i < this.pool.poolSize; i++) {
      const a = this.pool.alphaOf(i);
      const base = i * 4;
      const arr = this.alphaAttr.array as Float32Array;
      if (arr[base] !== a) {
        arr[base] = a;
        arr[base + 1] = a;
        arr[base + 2] = a;
        arr[base + 3] = a;
        dirty = true;
      }
    }
    if (dirty) this.alphaAttr.needsUpdate = true;
  }

  get activeCount(): number {
    return this.pool.activeCount;
  }

  /** 把槽位的脚印 quad 按池内步态（左右脚交替）烘焙到顶点缓冲。 */
  private writeQuad(i: number): void {
    const s = this.pool.slots[i];
    const len = SNOW_LAYER.trackLength;
    const wid = SNOW_LAYER.trackWidth;
    // 朝向：与玩家视线同向（viewDirection 的 xz 分量）
    const fx = -Math.sin(s.yaw);
    const fz = -Math.cos(s.yaw);
    // 右侧向量 = 朝向前旋 90°
    const rx = -fz;
    const rz = fx;
    const off = this.pool.sideOffset(s.side);
    const cx = s.x + rx * off;
    const cz = s.z + rz * off;
    const hx = fx * len * 0.5;
    const hz = fz * len * 0.5;
    const wx = rx * wid * 0.5;
    const wz = rz * wid * 0.5;
    const p = this.posAttr.array as Float32Array;
    const v = i * 12;
    // 四角：-hx-wx, +hx-wx, -hx+wx, +hx+wx（UV 顺序与之对应）
    p[v] = cx - hx - wx;
    p[v + 1] = s.y;
    p[v + 2] = cz - hz - wz;
    p[v + 3] = cx + hx - wx;
    p[v + 4] = s.y;
    p[v + 5] = cz + hz - wz;
    p[v + 6] = cx - hx + wx;
    p[v + 7] = s.y;
    p[v + 8] = cz - hz + wz;
    p[v + 9] = cx + hx + wx;
    p[v + 10] = s.y;
    p[v + 11] = cz + hz + wz;
    this.posAttr.needsUpdate = true;
  }
}
