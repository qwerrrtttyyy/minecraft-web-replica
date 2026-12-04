import * as THREE from 'three';
import type { System } from '../core/types';

/**
 * 花粉 / 花瓣粒子场（「愿春风永续」内容更新）。
 *
 * 与 `Particles`（方块碎屑 / 爆炸火花，受重力、短命）分开：
 * - 花粉：从玩家附近的花朵顶部逸出，随风漂移、缓慢上浮，寿命 2~4 秒；
 * - 花瓣：破坏花朵 / 开花时爆出，带一点重力与风阻，飘落更慢。
 *
 * 只依赖注入的「花在哪儿」探针与风场采样，不 import World / Botany，
 * 因此可以单独替换 / 关闭，也不会把生态系统的引用带进渲染层。
 */

export interface FlowerProbeResult {
  y: number;
  color: [number, number, number];
}

/** 探针：返回某一列地表附近第一朵花的高度与平均色；无花返回 null */
export type FlowerProbe = (x: number, z: number) => FlowerProbeResult | null;

export interface FlowerParticleOptions {
  scene: THREE.Scene;
  /** 粒子上限；移动端建议 120，桌面 260 */
  capacity?: number;
  /** 花朵探针（组装根注入 botany.isFlowerAt + atlas.avgColor） */
  probe: FlowerProbe;
  /** 采样半径（格） */
  radius?: number;
  /** 移动端降频 */
  isMobile?: boolean;
}

export class FlowerParticles implements System {
  readonly name = 'flower-particles';
  /** 设置页「粒子效果」开关：关闭时不再产生新粒子，已有粒子立即清空 */
  enabled = true;
  /** 当前风场采样：方向决定漂移，强度 / 阵风决定速度与脉动 */
  wind = { dx: 1, dz: 0, strength: 0.3, gust: 0 };
  /** 日照强度 0~1：花粉只在白天逸出，夜晚只保留花瓣 / 授粉反馈 */
  daylight = 1;

  private readonly capacity: number;
  private readonly probe: FlowerProbe;
  private readonly radius: number;
  private readonly sampleInterval: number;
  private readonly samplesPerTick: number;
  private count = 0;
  private positions: Float32Array;
  private colors: Float32Array;
  private vels: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  /** 0 = 花粉（上浮）；1 = 花瓣（下落） */
  private kinds: Uint8Array;
  private geo: THREE.BufferGeometry;
  private points: THREE.Points;
  private focus = { x: 0, y: 0, z: 0 };
  private sampleAcc = 0;

  constructor(opts: FlowerParticleOptions) {
    this.capacity = opts.capacity ?? 260;
    this.probe = opts.probe;
    this.radius = opts.radius ?? 14;
    this.sampleInterval = opts.isMobile ? 0.22 : 0.12;
    this.samplesPerTick = opts.isMobile ? 2 : 3;

    this.positions = new Float32Array(this.capacity * 3);
    this.colors = new Float32Array(this.capacity * 3);
    this.vels = new Float32Array(this.capacity * 3);
    this.life = new Float32Array(this.capacity);
    this.maxLife = new Float32Array(this.capacity);
    this.kinds = new Uint8Array(this.capacity);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({
      size: 0.085,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    opts.scene.add(this.points);
  }

  /** 玩家焦点：只在这个范围附近采样花朵 */
  setFocus(x: number, y: number, z: number): void {
    this.focus.x = x;
    this.focus.y = y;
    this.focus.z = z;
  }

  /** 写入风场采样（与区块 shader 共用同一份 WindSystem.current） */
  setWind(sample: { dx: number; dz: number; strength: number; gust: number }): void {
    const len = Math.hypot(sample.dx, sample.dz) || 1;
    this.wind.dx = sample.dx / len;
    this.wind.dz = sample.dz / len;
    this.wind.strength = Math.max(0, Math.min(1, sample.strength));
    this.wind.gust = Math.max(0, Math.min(1, sample.gust));
  }

  private spawn(x: number, y: number, z: number, color: [number, number, number], kind: 0 | 1, life: number): void {
    if (this.count >= this.capacity) return;
    const idx = this.count++;
    const i3 = idx * 3;
    this.positions[i3] = x;
    this.positions[i3 + 1] = y;
    this.positions[i3 + 2] = z;
    const shade = 0.82 + Math.random() * 0.32;
    this.colors[i3] = Math.min(1, color[0] * shade);
    this.colors[i3 + 1] = Math.min(1, color[1] * shade);
    this.colors[i3 + 2] = Math.min(1, color[2] * shade);
    this.life[idx] = this.maxLife[idx] = life;
    this.kinds[idx] = kind;
    const windSpeed = 0.35 + this.wind.strength * 0.95 + this.wind.gust * 0.35;
    if (kind === 0) {
      // 花粉：沿风向漂，带一点随机横向与缓慢上浮
      this.vels[i3] = this.wind.dx * windSpeed + (Math.random() - 0.5) * 0.18;
      this.vels[i3 + 1] = 0.05 + Math.random() * 0.16;
      this.vels[i3 + 2] = this.wind.dz * windSpeed + (Math.random() - 0.5) * 0.18;
    } else {
      // 花瓣：先向上弹，再被风带走
      this.vels[i3] = this.wind.dx * windSpeed * 0.5 + (Math.random() - 0.5) * 0.9;
      this.vels[i3 + 1] = 0.9 + Math.random() * 0.9;
      this.vels[i3 + 2] = this.wind.dz * windSpeed * 0.5 + (Math.random() - 0.5) * 0.9;
    }
  }

  /** 花瓣爆裂：破坏花朵 / 开花反馈。颜色取自图集平均色 */
  burstPetals(x: number, y: number, z: number, color: [number, number, number], count = 12): void {
    if (!this.enabled) return;
    for (let i = 0; i < count; i++) {
      if (this.count >= this.capacity) return;
      const px = x + (Math.random() - 0.5) * 0.6;
      const py = y + 0.4 + Math.random() * 0.5;
      const pz = z + (Math.random() - 0.5) * 0.6;
      this.spawn(px, py, pz, color, 1, 1.4 + Math.random() * 1.2);
    }
  }

  update(dt: number): void {
    if (!this.enabled) {
      if (this.count > 0) {
        this.count = 0;
        this.geo.setDrawRange(0, 0);
      }
      return;
    }
    this.sampleAcc += dt;
    if (this.daylight > 0.45 && this.sampleAcc >= this.sampleInterval) {
      this.sampleAcc = 0;
      // 只在焦点附近随机抽列，不遍历区块；每次 2~3 个样本足够营造「空气里有花粉」
      for (let i = 0; i < this.samplesPerTick; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.sqrt(Math.random()) * this.radius;
        const x = Math.floor(this.focus.x + Math.cos(angle) * dist);
        const z = Math.floor(this.focus.z + Math.sin(angle) * dist);
        const hit = this.probe(x, z);
        if (!hit) continue;
        this.spawn(
          x + 0.5 + (Math.random() - 0.5) * 0.7,
          hit.y + 0.35 + Math.random() * 0.45,
          z + 0.5 + (Math.random() - 0.5) * 0.7,
          hit.color,
          0,
          2.2 + Math.random() * 2.0,
        );
      }
    }

    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.count;
        if (i !== last) {
          const i3 = i * 3;
          const l3 = last * 3;
          for (let k = 0; k < 3; k++) {
            this.positions[i3 + k] = this.positions[l3 + k];
            this.colors[i3 + k] = this.colors[l3 + k];
            this.vels[i3 + k] = this.vels[l3 + k];
          }
          this.life[i] = this.life[last];
          this.maxLife[i] = this.maxLife[last];
          this.kinds[i] = this.kinds[last];
        }
        continue;
      }
      const i3 = i * 3;
      const isPetal = this.kinds[i] === 1;
      // 风漂移：花粉几乎完全被风带走，花瓣只被风推动一半
      const windSpeed = (0.35 + this.wind.strength * 0.95 + this.wind.gust * 0.35) * (isPetal ? 0.45 : 1);
      const k = 1 - Math.exp(-(isPetal ? 1.6 : 2.6) * dt);
      this.vels[i3] += (this.wind.dx * windSpeed - this.vels[i3]) * k;
      this.vels[i3 + 2] += (this.wind.dz * windSpeed - this.vels[i3 + 2]) * k;
      if (isPetal) {
        this.vels[i3 + 1] -= 1.35 * dt;
        this.vels[i3] *= 1 - Math.min(0.9, 0.8 * dt);
        this.vels[i3 + 2] *= 1 - Math.min(0.9, 0.8 * dt);
      } else {
        // 花粉缓慢上浮，越接近寿命末端越轻
        this.vels[i3 + 1] += (0.1 - this.vels[i3 + 1]) * Math.min(1, 0.9 * dt);
      }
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
