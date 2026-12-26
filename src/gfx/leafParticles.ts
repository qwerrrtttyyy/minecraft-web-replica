import * as THREE from 'three';
import type { System } from '../core/types';

/**
 * 秋风落叶粒子（感官沉浸层）。
 *
 * 与 `Particles`（方块碎屑 / 爆炸火花）、`FlowerParticles`（花粉 / 花瓣）分开：
 * - 仅在季相秋权重 > 0.05 时活跃；
 * - 玩家周围随机列探针找到阔叶树冠（季相叶方块），在树冠顶生成落叶；
 * - 下落 + 随风漂移 + 左右摇摆；阵风（wind.gust）一来落叶爆发一簇并顺风打旋；
 * - 落地（floorY）或寿命结束即回收；受「粒子效果」开关与容量降级门控。
 *
 * 只依赖注入的探针与风场，不 import World，可单独关闭。
 */

export interface LeafCanopy {
  /** 树冠顶叶方块高度（取枝冠上层） */
  y: number;
  /** 该列地面高度：落叶低于此高度即回收 */
  floorY: number;
}

/** 探针：返回某一列最近的阔叶树冠顶与地面高度；无树返回 null */
export type LeafProbe = (x: number, z: number) => LeafCanopy | null;

export interface LeafParticleOptions {
  scene: THREE.Scene;
  /** 粒子上限；移动端建议更小 */
  capacity?: number;
  probe: LeafProbe;
  /** 采样半径（格） */
  radius?: number;
  isMobile?: boolean;
}

const ORANGE: [number, number, number] = [0.85, 0.39, 0.16];
const GOLD: [number, number, number] = [0.91, 0.7, 0.23];

export class LeafParticles implements System {
  readonly name = 'leaf-particles';
  /** 设置页「粒子效果」开关：关闭时立即清空并停止采样 */
  enabled = true;
  wind = { dx: 1, dz: 0, strength: 0.3, gust: 0 };

  private readonly capacity: number;
  private readonly probe: LeafProbe;
  private readonly radius: number;
  private readonly sampleInterval: number;
  private readonly samplesPerTick: number;
  private autumn = 0;
  private count = 0;
  private positions: Float32Array;
  private colors: Float32Array;
  private vels: Float32Array;
  private sway: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private floorY: Float32Array;
  private geo: THREE.BufferGeometry;
  private points: THREE.Points;
  private mat: THREE.PointsMaterial;
  private daylight = 1;
  private focus = { x: 0, y: 0, z: 0 };
  private sampleAcc = 0;

  constructor(opts: LeafParticleOptions) {
    this.capacity = opts.capacity ?? 140;
    this.probe = opts.probe;
    this.radius = opts.radius ?? 16;
    this.sampleInterval = opts.isMobile ? 0.18 : 0.09;
    this.samplesPerTick = opts.isMobile ? 2 : 3;

    this.positions = new Float32Array(this.capacity * 3);
    this.colors = new Float32Array(this.capacity * 3);
    this.vels = new Float32Array(this.capacity * 3);
    this.sway = new Float32Array(this.capacity);
    this.life = new Float32Array(this.capacity);
    this.maxLife = new Float32Array(this.capacity);
    this.floorY = new Float32Array(this.capacity);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({
      size: 0.16,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.mat = mat;
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    opts.scene.add(this.points);
  }

  setFocus(x: number, y: number, z: number): void {
    this.focus.x = x;
    this.focus.y = y;
    this.focus.z = z;
  }

  setWind(sample: { dx: number; dz: number; strength: number; gust: number }): void {
    const len = Math.hypot(sample.dx, sample.dz) || 1;
    this.wind.dx = sample.dx / len;
    this.wind.dz = sample.dz / len;
    this.wind.strength = Math.max(0, Math.min(1, sample.strength));
    this.wind.gust = Math.max(0, Math.min(1, sample.gust));
  }

  /** 秋季季相权重 0~1（来自 AtmosphereSnapshot.seasonMix.autumn） */
  setAutumn(weight: number): void {
    this.autumn = Math.max(0, Math.min(1, weight));
  }

  /** 白昼亮度 0~1：粒子用顶点色（无光照），夜里随天光压暗，避免落叶发光 */
  setDaylight(daylight: number): void {
    this.daylight = Math.max(0, Math.min(1, daylight));
    // 与其它粒子一致：夜间保留一点微光轮廓，但明显暗于白天
    this.mat.color.setScalar(0.25 + 0.75 * this.daylight);
  }

  private spawn(x: number, y: number, z: number, floor: number, life: number): void {
    if (this.count >= this.capacity) return;
    const idx = this.count++;
    const i3 = idx * 3;
    this.positions[i3] = x;
    this.positions[i3 + 1] = y;
    this.positions[i3 + 2] = z;
    const c = Math.random() < 0.55 ? ORANGE : GOLD;
    const shade = 0.8 + Math.random() * 0.35;
    this.colors[i3] = Math.min(1, c[0] * shade);
    this.colors[i3 + 1] = Math.min(1, c[1] * shade);
    this.colors[i3 + 2] = Math.min(1, c[2] * shade);
    this.life[idx] = this.maxLife[idx] = life;
    this.floorY[idx] = floor;
    this.sway[idx] = Math.random() * Math.PI * 2;
    const windSpeed = 0.2 + this.wind.strength * 0.7 + this.wind.gust * 0.9;
    this.vels[i3] = this.wind.dx * windSpeed * 0.6 + (Math.random() - 0.5) * 0.25;
    this.vels[i3 + 1] = -0.35 - Math.random() * 0.3;
    this.vels[i3 + 2] = this.wind.dz * windSpeed * 0.6 + (Math.random() - 0.5) * 0.25;
  }

  update(dt: number): void {
    if (!this.enabled || this.autumn <= 0.05) {
      if (this.count > 0) {
        this.count = 0;
        this.geo.setDrawRange(0, 0);
      }
      return;
    }
    this.sampleAcc += dt;
    const interval = this.sampleInterval / (0.35 + this.autumn + this.wind.gust * 0.9);
    if (this.sampleAcc >= interval) {
      this.sampleAcc = 0;
      const samples = this.samplesPerTick + (this.wind.gust > 0.6 ? 2 : 0);
      for (let i = 0; i < samples; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.sqrt(Math.random()) * this.radius;
        const x = Math.floor(this.focus.x + Math.cos(angle) * dist);
        const z = Math.floor(this.focus.z + Math.sin(angle) * dist);
        const hit = this.probe(x, z);
        if (!hit) continue;
        this.spawn(
          x + 0.5 + (Math.random() - 0.5) * 0.8,
          hit.y + 0.15 + Math.random() * 0.35,
          z + 0.5 + (Math.random() - 0.5) * 0.8,
          hit.floorY + 0.05,
          3.2 + Math.random() * 2.4,
        );
      }
    }

    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      const i3 = i * 3;
      if (this.life[i] <= 0 || this.positions[i3 + 1] <= this.floorY[i]) {
        const last = --this.count;
        if (i !== last) {
          const l3 = last * 3;
          for (let k = 0; k < 3; k++) {
            this.positions[i3 + k] = this.positions[l3 + k];
            this.colors[i3 + k] = this.colors[l3 + k];
            this.vels[i3 + k] = this.vels[l3 + k];
          }
          this.life[i] = this.life[last];
          this.maxLife[i] = this.maxLife[last];
          this.sway[i] = this.sway[last];
          this.floorY[i] = this.floorY[last];
        }
        continue;
      }
      const age = this.maxLife[i] - this.life[i];
      const windSpeed = 0.25 + this.wind.strength * 0.9 + this.wind.gust * 1.1;
      const k = 1 - Math.exp(-1.4 * dt);
      const swayX = Math.sin(age * 3.1 + this.sway[i]) * 0.35;
      const swayZ = Math.cos(age * 2.7 + this.sway[i] * 1.3) * 0.35;
      this.vels[i3] += (this.wind.dx * windSpeed + swayX - this.vels[i3]) * k;
      this.vels[i3 + 2] += (this.wind.dz * windSpeed + swayZ - this.vels[i3 + 2]) * k;
      this.vels[i3 + 1] += (-0.72 - this.vels[i3 + 1]) * k;
      this.positions[i3] += this.vels[i3] * dt;
      this.positions[i3 + 1] += this.vels[i3 + 1] * dt;
      this.positions[i3 + 2] += this.vels[i3 + 2] * dt;

      const fade = this.life[i] / this.maxLife[i];
      if (fade < 0.35) {
        const f = fade / 0.35;
        const kk = (0.88 + f * 0.12) ** (dt * 60);
        this.colors[i3] *= kk;
        this.colors[i3 + 1] *= kk;
        this.colors[i3 + 2] *= kk;
      }
      i++;
    }
    this.geo.setDrawRange(0, this.count);
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.count = 0;
    this.geo.setDrawRange(0, 0);
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
    this.points.parent?.remove(this.points);
  }
}
